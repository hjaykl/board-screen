// Linear, read through its GraphQL API (DEV-13108, from DEV-12679's proposal, docs/proposals/linear.md
// sections 1, 4, 5 and 6): one `fetch` to api.linear.app/graphql, no new dependency, and only reads.
// The key is a personal API key made with Read only, kept in the macOS keychain (service
// board-screen-linear, docs/setup.md), never in the config: the config's `linear` entry only turns
// Linear on (src/config.ts), and without it nothing calls this.
//
// The runner takes a Linear through its deps (RunnerDeps.linear), as it takes GitHub, and `issue` makes
// its own; tests pass one over a fake fetch (test/fake-linear.ts). test/preload.ts points the keychain
// read at $BOARD_LINEAR_KEY and the API at $BOARD_LINEAR_API, an address nothing listens on, so a
// stray call fails; the defaults below throw under test (src/guard.ts) if a test unsets them.
//
// What this module keeps to:
// - `issue(ref)` takes the identifier (ENG-482), a Linear link, or the UUID, and reads every page of
//   the issue's comments, children and relations.
// - `look(ids, since)` reads the issues it is given as a filtered list, `issues(filter: { id: { in }
//   })`, never as aliased `issue(id:)` calls: `issue` is non-null in Linear's schema, so one issue that
//   can't be read (deleted, or out of the key's teams) would null the whole answer. Each issue's
//   history is read newest first (by `updatedAt`, since an entry grows), and paged on while a whole
//   page is newer than `since`. The comments since are asked directly, with a filter on their issue.
//   The histories are read before the comments, so the look also says up to when it is whole
//   (`asOf`, DEV-14179): Linear's clock (its Date header) at the first answer, less LOOK_MARGIN. A
//   history entry made after that and before the comments were read isn't in it, and a later comment
//   that is must not carry `linear.at` past the entry.
// - An issue's project milestone comes with it, in `issue` and in `look` (DEV-16779); `milestones(id)`
//   reads a project's, every page, and `projects(name)` finds a project by the name the config's map
//   gives it.
// - Every list pages on `pageInfo.hasNextPage` to the end (Linear gives 50 by default), and an answer
//   is returned only once every page is read: a page that fails fails the call, so a caller never acts
//   on half an answer. An issue missing from a complete answer is `missing`, not an error.
// - A key that's missing or refused (401) is backed off from, and so is a rate limit (429, its
//   Retry-After or the window's reset): calls in the meantime throw at once without reaching Linear,
//   the first after the wait tries again, and `problems()` says it for the heartbeat. `first` on the
//   error says whether this call is the one that found it, so a caller says it once. Never a loop of
//   retries. A Linear that can't be reached (offline, a 5xx) isn't backed off from: it throws, and
//   the caller's next turn asks again.
//
// Every query was checked against Linear's live API, which validates a query before it asks for a
// key; what it answers with a key (the comment filter on the issue above all) is untried.
//
// Nothing here is kept on disk; only the key, once read, is kept in memory.

import { execFile } from "node:child_process"
import { notUnderTest } from "./guard"

/** The keychain service the key is stored under (docs/setup.md). */
const LINEAR_SERVICE = "board-screen-linear"
const API = "https://api.linear.app/graphql"
/** How long one request may take before it counts as Linear not answering. */
const TIMEOUT = 30_000
/** How far before Linear's Date header a look counts as whole: the header is to the second and
 *  stamped after the read, and the edge's clock may be a little off Linear's. What falls in it is
 *  read again at the next look, where its keys stop a second post. */
export const LOOK_MARGIN = 60_000

export type LinearPerson = { id: string | null; name: string }
export type LinearState = { id: string; name: string; type: string }
export type LinearTeam = { id: string; key: string; name: string }
/** A comment: who wrote it (a person's display name, someone outside the workspace's through an
 *  integration, or else the integration's), oldest first wherever this module gives a list of them. */
export type LinearComment = { id: string; issueId: string; body: string; createdAt: string; by: LinearPerson | null }
export type LinearIssueRef = { id: string; identifier: string; title: string; state: LinearState | null }
/** A milestone of a Linear project (DEV-16779): what a board milestone is made from. `sortOrder` is
 *  Linear's place for it among the project's (lowest first), `targetDate` YYYY-MM-DD or null. */
export type LinearMilestone = { id: string; name: string; description: string; sortOrder: number; targetDate: string | null }

export type LinearIssue = {
  id: string
  identifier: string
  title: string
  description: string
  url: string
  /** Linear's suggested branch name, in the workspace's format. */
  branchName: string
  state: LinearState
  assignee: LinearPerson | null
  parent: LinearIssueRef | null
  children: LinearIssueRef[]
  team: LinearTeam
  project: { id: string; name: string } | null
  /** The milestone of its project it is in (DEV-16779), or null. */
  milestone: LinearMilestone | null
  updatedAt: string
  comments: LinearComment[]
  /** The issues that block it and that it blocks (Linear's `blocks` relations), by UUID: what an
   *  import turns into the board's needs between issues both on it (DEV-13111). */
  blockedBy: string[]
  blocks: string[]
}

/** One entry of an issue's history: who, when, and what changed, from and to. */
export type LinearHistory = {
  id: string
  createdAt: string
  updatedAt: string
  actor: LinearPerson | null
  fromState: LinearState | null
  toState: LinearState | null
  fromAssignee: LinearPerson | null
  toAssignee: LinearPerson | null
  fromTitle: string | null
  toTitle: string | null
  fromTeam: LinearTeam | null
  toTeam: LinearTeam | null
  updatedDescription: boolean
}

/** An issue as the look reads it: where it is now (its description too, whose change a history entry
 *  only flags), and its history newer than `since`, newest first. */
export type LinearLooked = {
  assignee: LinearPerson | null
  description: string
  history: LinearHistory[]
  id: string
  identifier: string
  /** Its project's milestone it is in now (DEV-16779): the look follows a move by this, not by history. */
  milestone: LinearMilestone | null
  project: { id: string; name: string } | null
  state: LinearState
  title: string
}
/** What a look found: the issues by UUID, the UUIDs asked for that weren't in the answer, the
 *  comments since, oldest first, and the time (ISO) up to which all of it is whole: nothing made
 *  before `asOf` is missing from it, while something made after may be (DEV-14179). */
export type LinearLook = { issues: Map<string, LinearLooked>; missing: string[]; comments: LinearComment[]; asOf: string }

/** Why a call failed. `key`: no key, or Linear refused it; `rate`: its rate limit; `notFound`: no
 *  such issue the key can see; `bad`: not something that names an issue; `unreachable`: Linear didn't
 *  answer, or failed on its side; `failed`: anything else it said. */
export type LinearTrouble = "key" | "rate" | "notFound" | "bad" | "unreachable" | "failed"

export class LinearError extends Error {
  constructor(
    readonly trouble: LinearTrouble,
    message: string,
    /** Whether this call is the one that found a back-off's cause (said once by whoever made it). */
    readonly first = false,
  ) {
    super(message)
  }
}

/** The UUID or identifier `ref` names, for `issue(id:)`: a UUID as it is, an identifier (ENG-482,
 *  any case) upper-cased, or the identifier in a Linear link (…/issue/ENG-482/slug); null otherwise. */
export function linearRef(ref: string): string | null {
  const s = ref.trim()
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return s.toLowerCase()
  const key = s.match(/^https?:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)(?:[/?#]|$)/)?.[1] ?? (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(s) ? s : null)
  return key ? key.toUpperCase() : null
}

// ---- the queries (each checked against the live API's validation)

const PAGE = "pageInfo { hasNextPage endCursor }"
const PERSON = "id name displayName"
const STATE = "id name type"
const TEAM = "id key name"
const COMMENT = `id body createdAt user { ${PERSON} } externalUser { ${PERSON} } botActor { id name }`
const REF = `id identifier title state { ${STATE} }`
const RELATION = "id type relatedIssue { id } issue { id }"
const MILESTONE = "id name description sortOrder targetDate"
const HISTORY = `id createdAt updatedAt actor { ${PERSON} } botActor { id name } fromState { ${STATE} } toState { ${STATE} } fromAssignee { ${PERSON} } toAssignee { ${PERSON} } fromTitle toTitle fromTeam { ${TEAM} } toTeam { ${TEAM} } updatedDescription`

const QUERIES = {
  LinearIssue: `query LinearIssue($id: String!) { issue(id: $id) { id identifier title description url branchName state { ${STATE} } assignee { ${PERSON} } parent { ${REF} } team { ${TEAM} } project { id name } projectMilestone { ${MILESTONE} } updatedAt comments(first: 50) { nodes { ${COMMENT} } ${PAGE} } children(first: 50) { nodes { ${REF} } ${PAGE} } relations(first: 50) { nodes { ${RELATION} } ${PAGE} } inverseRelations(first: 50) { nodes { ${RELATION} } ${PAGE} } } }`,
  LinearIssueComments: `query LinearIssueComments($id: String!, $after: String) { issue(id: $id) { comments(first: 50, after: $after) { nodes { ${COMMENT} } ${PAGE} } } }`,
  LinearIssueChildren: `query LinearIssueChildren($id: String!, $after: String) { issue(id: $id) { children(first: 50, after: $after) { nodes { ${REF} } ${PAGE} } } }`,
  LinearIssueRelations: `query LinearIssueRelations($id: String!, $after: String) { issue(id: $id) { relations(first: 50, after: $after) { nodes { ${RELATION} } ${PAGE} } } }`,
  LinearIssueInverseRelations: `query LinearIssueInverseRelations($id: String!, $after: String) { issue(id: $id) { inverseRelations(first: 50, after: $after) { nodes { ${RELATION} } ${PAGE} } } }`,
  LinearLook: `query LinearLook($ids: [ID!], $after: String) { issues(filter: { id: { in: $ids } }, first: 50, after: $after) { nodes { id identifier title description state { ${STATE} } assignee { ${PERSON} } project { id name } projectMilestone { ${MILESTONE} } history(first: 10, orderBy: updatedAt) { nodes { ${HISTORY} } ${PAGE} } } ${PAGE} } }`,
  LinearProjectMilestones: `query LinearProjectMilestones($id: String!, $after: String) { project(id: $id) { projectMilestones(first: 50, after: $after) { nodes { ${MILESTONE} } ${PAGE} } } }`,
  LinearProjects: `query LinearProjects($name: String!, $after: String) { projects(filter: { name: { eq: $name } }, first: 50, after: $after) { nodes { id name } ${PAGE} } }`,
  LinearViewer: `query LinearViewer { viewer { ${PERSON} } }`,
  LinearHistory: `query LinearHistory($id: String!, $after: String) { issue(id: $id) { history(first: 10, orderBy: updatedAt, after: $after) { nodes { ${HISTORY} } ${PAGE} } } }`,
  LinearComments: `query LinearComments($ids: [ID!], $since: DateTimeOrDuration, $after: String) { comments(filter: { issue: { id: { in: $ids } }, createdAt: { gt: $since } }, first: 50, after: $after) { nodes { ${COMMENT} issue { id } } ${PAGE} } }`,
} as const
type QueryName = keyof typeof QUERIES

// ---- Linear's JSON into the repo's own types

const str = (x: unknown) => (typeof x === "string" ? x : "")
const person = (u: any): LinearPerson | null => (u && (u.displayName || u.name) ? { id: typeof u.id === "string" ? u.id : null, name: str(u.displayName) || str(u.name) } : null)
const stateOf = (s: any): LinearState | null => (s?.id ? { id: str(s.id), name: str(s.name), type: str(s.type) } : null)
const teamOf = (t: any): LinearTeam | null => (t?.id ? { id: str(t.id), key: str(t.key), name: str(t.name) } : null)
const refOf = (r: any): LinearIssueRef => ({ id: str(r.id), identifier: str(r.identifier), title: str(r.title), state: stateOf(r.state) })
const commentOf = (c: any, issueId: string): LinearComment => ({ id: str(c.id), issueId: str(c.issue?.id) || issueId, body: str(c.body), createdAt: str(c.createdAt), by: person(c.user) ?? person(c.externalUser) ?? person(c.botActor) })
const historyOf = (h: any): LinearHistory => ({
  id: str(h.id),
  createdAt: str(h.createdAt),
  updatedAt: str(h.updatedAt),
  actor: person(h.actor) ?? person(h.botActor),
  fromState: stateOf(h.fromState),
  toState: stateOf(h.toState),
  fromAssignee: person(h.fromAssignee),
  toAssignee: person(h.toAssignee),
  fromTitle: typeof h.fromTitle === "string" ? h.fromTitle : null,
  toTitle: typeof h.toTitle === "string" ? h.toTitle : null,
  fromTeam: teamOf(h.fromTeam),
  toTeam: teamOf(h.toTeam),
  updatedDescription: h.updatedDescription === true,
})
const milestoneOf = (m: any): LinearMilestone | null =>
  m?.id ? { id: str(m.id), name: str(m.name), description: str(m.description), sortOrder: Number.isFinite(m.sortOrder) ? m.sortOrder : 0, targetDate: /^\d{4}-\d{2}-\d{2}$/.test(str(m.targetDate)) ? str(m.targetDate) : null } : null
const projectOf = (p: any): { id: string; name: string } | null => (p?.id ? { id: str(p.id), name: str(p.name) } : null)
const nodes = (conn: any): any[] => (Array.isArray(conn?.nodes) ? conn.nodes : [])
const ms = (t: string) => Date.parse(t) || 0
const oldestFirst = (a: LinearComment, b: LinearComment) => ms(a.createdAt) - ms(b.createdAt)

// ---- reaching it

/** What Linear needs from outside: the fetch, the key (null: none stored), the API's address, the clock. */
export type LinearDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  readKey: () => Promise<string | null>
  url: () => string
  now: () => number
}

/** The key from the keychain (`security find-generic-password`), or $BOARD_LINEAR_KEY when set (what
 *  test/preload.ts sets; empty: no key). Null when none is stored. */
export function keychainKey(): Promise<string | null> {
  const env = process.env.BOARD_LINEAR_KEY
  if (env !== undefined) return Promise.resolve(env.trim() || null)
  notUnderTest(`the keychain's ${LINEAR_SERVICE}`, "BOARD_LINEAR_KEY")
  return new Promise((resolve) => execFile("security", ["find-generic-password", "-s", LINEAR_SERVICE, "-w"], { timeout: 10_000 }, (err, out) => resolve(err ? null : out.trim() || null)))
}

const apiUrl = () => process.env.BOARD_LINEAR_API ?? notUnderTest(API, "BOARD_LINEAR_API")

/** How long it leaves Linear alone after a key that's missing or refused, or a rate limit whose end it
 *  couldn't learn: the first wait, doubled each time it's met again in a row, up to the last. */
export const LINEAR_BACK_OFF = { key: { first: 5 * 60_000, most: 60 * 60_000 }, rate: { first: 60_000, most: 30 * 60_000 } } as const

type Block = { trouble: "key" | "rate"; until: number; text: string; times: number }

const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)

/** The words for a key Linear hasn't got or refused, as the top line says them. */
export const KEY_MISSING = `no Linear key in the keychain · docs/setup.md`
export const KEY_REFUSED = `Linear refused its key: revoked? · docs/setup.md`

/** Linear, read only. One per runner (and per `issue` run): it keeps the key and the back-off in
 *  memory. Nothing is read (the key, the address) until the first call. */
export class Linear {
  private deps: LinearDeps
  private block: Block | null = null
  private key: string | null = null
  private me: LinearPerson | null = null

  constructor(deps: Partial<LinearDeps> = {}) {
    this.deps = { fetch: (url, init) => fetch(url, init), readKey: keychainKey, url: apiUrl, now: Date.now, ...deps }
  }

  /** What stops Linear now, as the top line says it: a key missing or refused until Linear answers
   *  without refusing it (the wait ending doesn't fix it), a rate limit while it lasts. */
  problems(): string[] {
    const b = this.block
    return b && (b.trouble === "key" || b.until > this.deps.now()) ? [b.text] : []
  }

  /** One issue, by identifier, link or UUID, with every comment (oldest first), child and blocking
   *  relation. Throws
   *  `notFound` when Linear has none the key can see, `bad` when `ref` names none. */
  async issue(ref: string): Promise<LinearIssue> {
    const id = linearRef(ref)
    if (!id) throw new LinearError("bad", `${ref.trim() || "that"} isn't a Linear issue's key, link or ID`)
    const i = (await this.query("LinearIssue", { id }, ref.trim())).issue
    const uuid = str(i.id)
    const rest = async (name: "LinearIssueComments" | "LinearIssueChildren" | "LinearIssueRelations" | "LinearIssueInverseRelations", field: "comments" | "children" | "relations" | "inverseRelations") => {
      const all = nodes(i[field])
      let page = i[field]
      while (page?.pageInfo?.hasNextPage) {
        page = (await this.query(name, { id: uuid, after: page.pageInfo.endCursor }, ref.trim())).issue?.[field]
        all.push(...nodes(page))
      }
      return all
    }
    const comments = (await rest("LinearIssueComments", "comments")).map((c) => commentOf(c, uuid)).sort(oldestFirst)
    const children = (await rest("LinearIssueChildren", "children")).map(refOf)
    // `relations` are those this issue is the `issue` of (it blocks the related one); `inverseRelations`
    // those it is the related one of (the `issue` blocks it).
    const blocks = (await rest("LinearIssueRelations", "relations")).filter((r) => r?.type === "blocks").map((r) => str(r.relatedIssue?.id)).filter(Boolean)
    const blockedBy = (await rest("LinearIssueInverseRelations", "inverseRelations")).filter((r) => r?.type === "blocks").map((r) => str(r.issue?.id)).filter(Boolean)
    return {
      id: uuid,
      identifier: str(i.identifier),
      title: str(i.title),
      description: str(i.description),
      url: str(i.url),
      branchName: str(i.branchName),
      state: stateOf(i.state) ?? { id: "", name: "", type: "" },
      assignee: person(i.assignee),
      parent: i.parent ? refOf(i.parent) : null,
      children,
      team: teamOf(i.team) ?? { id: "", key: "", name: "" },
      project: projectOf(i.project),
      milestone: milestoneOf(i.projectMilestone),
      updatedAt: str(i.updatedAt),
      comments,
      blockedBy,
      blocks,
    }
  }

  /** The look (DEV-12679 section 4): the issues `ids` (UUIDs) name, each with its state, assignee and
   *  the history entries updated after `since` (an ISO time), and every comment on them created after
   *  it. Every page of each list is read before it answers; a page that fails fails the look. `asOf`:
   *  Linear's time at its first answer, less LOOK_MARGIN (`since` when no issue is asked for). */
  async look(ids: readonly string[], since: string): Promise<LinearLook> {
    const wanted = [...new Set(ids)]
    if (!wanted.length) return { issues: new Map(), missing: [], comments: [], asOf: since }
    const newer = (h: LinearHistory) => ms(h.updatedAt) > ms(since)
    const issues = new Map<string, LinearLooked>()
    let first = 0
    for (const n of await this.pages("LinearLook", { ids: wanted }, (d) => d.issues, (t) => (first ||= t))) {
      const id = str(n.id)
      let page = n.history
      const history = nodes(page).map(historyOf)
      // Newest first: while a whole page is newer than `since`, the next may be too.
      while (page?.pageInfo?.hasNextPage && nodes(page).map(historyOf).every(newer)) {
        page = (await this.query("LinearHistory", { id, after: page.pageInfo.endCursor })).issue?.history
        history.push(...nodes(page).map(historyOf))
      }
      issues.set(id, { id, identifier: str(n.identifier), title: str(n.title), description: str(n.description), state: stateOf(n.state) ?? { id: "", name: "", type: "" }, assignee: person(n.assignee), project: projectOf(n.project), milestone: milestoneOf(n.projectMilestone), history: history.filter(newer) })
    }
    const comments = (await this.pages("LinearComments", { ids: wanted, since }, (d) => d.comments)).map((c) => commentOf(c, "")).sort(oldestFirst)
    return { issues, missing: wanted.filter((id) => !issues.has(id)), comments, asOf: new Date(first - LOOK_MARGIN).toISOString() }
  }

  /** A Linear project's milestones (DEV-16779), in Linear's order, every page read. `project`: its
   *  UUID. Throws `notFound` when the key can't see it. */
  async milestones(project: string): Promise<LinearMilestone[]> {
    const all = await this.pages("LinearProjectMilestones", { id: project }, (d) => d.project?.projectMilestones, undefined, "project")
    return all
      .map(milestoneOf)
      .filter((m): m is LinearMilestone => m !== null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
  }

  /** The Linear projects named `name` exactly (DEV-16779: the config's map names them), every page. */
  async projects(name: string): Promise<{ id: string; name: string }[]> {
    return (await this.pages("LinearProjects", { name }, (d) => d.projects)).map(projectOf).filter((p): p is { id: string; name: string } => p !== null)
  }

  /** Whom the key belongs to (Jacob: a personal key), read once and kept: the look tells his own
   *  comments and his assignment from the team's by it (DEV-13125). */
  async viewer(): Promise<LinearPerson> {
    if (this.me) return this.me
    const me = person((await this.query("LinearViewer", {})).viewer)
    if (!me?.id) throw new LinearError("failed", "Linear didn't say whose key it is")
    return (this.me = me)
  }

  /** Every node of a list, `at` finding it in each answer, paged to the end. `answered`: told each
   *  page's time by Linear's clock (answeredAt); `ref`, what a not-found names. */
  private async pages(name: QueryName, vars: Record<string, unknown>, at: (data: any) => any, answered?: (t: number) => void, ref?: string): Promise<any[]> {
    const all: any[] = []
    let after: string | null = null
    for (;;) {
      const conn: any = at(await this.query(name, after ? { ...vars, after } : vars, ref, answered))
      all.push(...nodes(conn))
      if (!conn?.pageInfo?.hasNextPage) return all
      after = String(conn.pageInfo.endCursor)
    }
  }

  /** One query: its `data`. Throws a LinearError when it fails, at once while backed off. `ref`: what
   *  the caller asked for, for a not-found's words; `answered`: told the answer's time by Linear's clock
   *  (answeredAt). */
  private async query(name: QueryName, variables: Record<string, unknown>, ref?: string, answered?: (t: number) => void): Promise<any> {
    const b = this.block
    if (b && b.until > this.deps.now()) throw new LinearError(b.trouble, b.text)
    if (this.key === null) this.key = await this.deps.readKey().catch(() => null)
    if (this.key === null) return this.backOff("key", KEY_MISSING)
    let res: Response
    let body: any
    try {
      res = await this.deps.fetch(this.deps.url(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: this.key },
        body: JSON.stringify({ query: QUERIES[name], variables, operationName: name }),
        signal: AbortSignal.timeout(TIMEOUT),
      })
      const text = await res.text()
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
    } catch (err) {
      throw new LinearError("unreachable", `couldn't reach Linear: ${(err as Error).message}`)
    }
    const errors: any[] = Array.isArray(body?.errors) ? body.errors : []
    const codes = errors.map((e) => String(e?.extensions?.code ?? ""))
    if (res.status === 429 || codes.includes("RATELIMITED")) return this.backOff("rate", "", resetOf(res.headers, this.deps.now()))
    if (res.status === 401 || codes.includes("AUTHENTICATION_ERROR")) {
      this.key = null // read it again once the wait is over: a new one may be stored by then
      return this.backOff("key", KEY_REFUSED)
    }
    if (res.status >= 500) throw new LinearError("unreachable", `Linear failed on its side (${res.status})`)
    // An answer that is neither a refusal nor a rate limit, data or not (an issue not found, a GraphQL
    // error), shows the key was taken and the limit has gone: whatever stopped Linear has gone with
    // them, so the top line stops saying it and the next trouble is a first again (DEV-14314). A 5xx
    // shows neither: a proxy or Linear failing before it looked at the key.
    this.block = null
    if (errors.length) {
      const said = errors.map((e) => `${e?.message ?? ""} ${e?.extensions?.userPresentableMessage ?? ""}`).join(" ")
      if (codes.includes("FORBIDDEN") || /not found|could not find/i.test(said)) throw new LinearError("notFound", `Linear has no ${ref ?? "such issue"}, or its key can't see that team`)
      throw new LinearError("failed", `Linear said: ${String(errors[0]?.extensions?.userPresentableMessage ?? errors[0]?.message ?? "an error").trim()}`)
    }
    if (!res.ok || !body?.data) throw new LinearError("failed", `Linear answered ${res.status} without data`)
    answered?.(answeredAt(res.headers, this.deps.now()))
    return body.data
  }

  /** Backs off and throws why. `until`: when a rate limit ends, when Linear said. The wait doubles
   *  while the same trouble is met again in a row; a block whose wait ended is still the same one. */
  private backOff(trouble: "key" | "rate", text: string, until: number | null = null): never {
    const had = this.block?.trouble === trouble ? this.block : null
    const times = (had?.times ?? 0) + 1
    const now = this.deps.now()
    const end = until && until > now ? until : now + Math.min(LINEAR_BACK_OFF[trouble].first * 2 ** (times - 1), LINEAR_BACK_OFF[trouble].most)
    const words = trouble === "rate" ? `Linear's rate limit · back ${hhmm(end)}` : text
    this.block = { trouble, until: end, text: words, times }
    throw new LinearError(trouble, words, !had)
  }
}

/** When Linear answered, by its own clock (the Date header, to the second), the times it stamps
 *  being by that clock and not this machine's; `now` when it gives none. */
function answeredAt(headers: Headers, now: number): number {
  return Date.parse(headers.get("date") ?? "") || now
}

/** When a rate limit ends, from Linear's answer: Retry-After (seconds), else the window's reset
 *  (epoch milliseconds); null when it says neither. */
function resetOf(headers: Headers, now: number): number | null {
  const after = Number(headers.get("retry-after"))
  if (Number.isFinite(after) && after > 0) return now + after * 1000
  const reset = Number(headers.get("x-ratelimit-requests-reset"))
  return Number.isFinite(reset) && reset > now ? reset : null
}
