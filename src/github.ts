// GitHub, through the gh CLI (DEV-12611): the base of the pull-request flow (DEV-12564's proposal,
// "GitHub access" and "What the sandbox showed"). `gh` and not the API directly: it is installed, does
// the login for github.com and Enterprise (in the keychain), and `gh api graphql` covers the poll, so
// there is no new dependency and no token in our config. PRs are opened as Jacob, as if by him.
//
// The runner takes a GitHub through its deps (RunnerDeps.github), as it takes Rex, and tests pass one
// over a fake `gh` (GhRun); test/preload.ts puts a `gh` that fails on the PATH, so a stray call fails.
//
// What the sandbox taught, and this module keeps to:
// - Only stdout is parsed: gh prints its hints on stderr. stderr only says why a call failed.
// - Checks are read per name, the latest run only: one commit's statusCheckRollup holds a run per
//   event (opened, ready, labeled), old passes and new failures mixed, and the rollup's own state
//   says FAILURE while the latest run of each check passed.
// - Reviews come from latestReviews, per reviewer: reviewDecision is null without required reviews.
// - mergeable UNKNOWN means GitHub hasn't worked it out yet (for a few seconds after the base moves):
//   ask again, it isn't a conflict.
// - Required checks come from the branch's rules, read once per repo and branch and kept in memory:
//   isRequired can't be asked in a list of PRs. A repo with none (a free private one can't have
//   any) counts every check.
// - PRs the runner tracks are read by number (`track`, aliases in one query), never as a page of the
//   most recently updated: in a busy repo its PR would drop off that page and its merge go unseen,
//   and a check finishing doesn't move `updatedAt`. New PRs are found apart (`openPrs`, paged to the
//   end, and `mergedSince`). DEV-12564 review 1.
// - An SSO 403 is said once and backed off from per org (host and owner: SSO is an org's), a rate
//   limit per host: calls in the meantime throw at once without running gh, and the first after
//   the wait tries again. Never a loop of retries.
// - gh prints an unset time as 0001-01-01T00:00:00Z, not null: read as no time.
//
// Nothing here is kept on disk: a restart costs one full read (what the runner must not redo is on the
// board, as with everything else).

import { withoutBoard } from "./hooks"

/** A GitHub repo: its host (github.com, or an Enterprise one), owner and name. */
export type Repo = { host: string; owner: string; name: string }

/** The repo a git remote's URL names, or null when it isn't one gh can reach (no owner/name path). */
export function parseRemote(url: string): Repo | null {
  const u = url.trim()
  const m = u.match(/^(?:[\w.+-]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  if (!m || m[1] === undefined || m[2] === undefined || m[3] === undefined) return null
  return { host: m[1].toLowerCase(), owner: m[2], name: m[3] }
}

/** What `--repo` takes: OWNER/NAME on github.com, HOST/OWNER/NAME elsewhere. */
export const repoArg = (r: Repo) => (r.host === "github.com" ? `${r.owner}/${r.name}` : `${r.host}/${r.owner}/${r.name}`)

// ---- what a PR is, read from gh's JSON

/** One check's latest run. `runId`: its workflow run (Actions), for re-running and reading the log. */
export type Check = {
  at: string | null
  name: string
  runId: number | null
  state: "pass" | "fail" | "pending" | "skipped"
  url: string | null
  workflow: string | null
}
/** One reviewer's latest review. */
export type Review = { id: string; by: string; state: "approved" | "changes" | "commented" | "dismissed"; at: string | null }
export type PrState = "open" | "merged" | "closed"
/** What a list by branch gives: enough to find the PR a branch has. */
export type PrHead = {
  draft: boolean
  head: string
  headSha: string
  number: number
  state: PrState
  title: string
  url: string
}
export type Pr = PrHead & {
  body: string
  base: string
  /** Null while GitHub works it out (UNKNOWN): ask again. */
  mergeable: "clean" | "conflict" | null
  /** Behind its base where the branch's protection wants it up to date before a merge
   *  (mergeStateStatus BEHIND, which GitHub reports only then): the runner updates it (DEV-12697). */
  behind: boolean
  /** Who made its head commit: their login, else the name git has for them; null when the read didn't
   *  ask (only GraphQL reads do). Names who pushed to its branch when the runner didn't (DEV-12697). */
  headBy: string | null
  checks: Check[]
  reviews: Review[]
  author: string | null
  mergedBy: string | null
  updatedAt: string | null
  /** The newest submitted review (by when it was submitted) and the newest PR comment (by GitHub's
   *  number). Only a tracked read (`track`) asks for them; null where there's none. */
  newest?: Newest
  /** Who last marked it ready, made it a draft again, closed it and reopened it, and when: the newest
   *  of each, from its timeline. Only a tracked read asks (DEV-12691: the poll's events name who). */
  moved?: Moved
  /** How many commits it has, where the read asked (a tracked one). */
  commits?: number
  /** When it was opened, and who is asked to review it (users' logins), where the read
   *  asked: the open PRs' (`openPrs`), which the PRs tab shows (DEV-12729). */
  createdAt?: string | null
  requested?: string[]
}
export type Newest = { review: Submitted | null; comment: number | null }
/** The newest time a review was submitted, and the reviews submitted then (DEV-12718, review 1). Not
 *  the newest review's number: GitHub numbers a review, and its line comments, when its author starts
 *  it, not when they submit it, so a review started before another and sent after it has the lower
 *  number. A PR's comments aren't drafted: their numbers grow as they come. */
export type Submitted = { at: string; ids: number[] }
/** Who wrote a piece of feedback, and whether GitHub calls them a bot (an app's comment isn't a
 *  teammate's feedback, DEV-12718). */
export type Author = { login: string; bot: boolean }
/** A line comment, in the review it was sent with. `line`: where it sits in the file now, else
 *  where it sat when written (null for one on the whole file). */
export type LineComment = {
  at: string | null
  body: string
  by: Author
  id: number
  line: number | null
  path: string
}
/** A submitted review: its text and its line comments. */
export type FeedbackReview = {
  at: string | null
  body: string
  by: Author
  id: number
  lines: LineComment[]
  state: Review["state"]
}
/** A comment on the PR itself (GitHub's conversation tab). */
export type PrComment = { id: number; by: Author; body: string; at: string | null }
/** A PR's feedback, as `feedback` reads it: its latest submitted reviews with their line comments,
 *  and its latest comments, oldest first. */
export type Feedback = { reviews: FeedbackReview[]; comments: PrComment[] }
/** One move on a PR's timeline: its node ID (unique, so it keys the event it makes), who, when. */
export type Move = { id: string; by: string | null; at: string | null }
export type Moved = Partial<Record<"ready" | "draft" | "closed" | "reopened", Move>>

const STATES: Record<string, PrState> = { OPEN: "open", MERGED: "merged", CLOSED: "closed" }
const prState = (s: unknown): PrState => STATES[String(s)] ?? "open"
const login = (a: any): string | null => (a && typeof a.login === "string" ? a.login : null)
/** A time, or null when unset: gh's `--json` prints an unset one as the year 1 (seen on completedAt). */
const time = (t: unknown): string | null => (typeof t === "string" && t && !t.startsWith("0001-") ? t : null)

/** One entry of a statusCheckRollup, in gh's `--json` shape (workflowName, startedAt) or the
 *  GraphQL one (checkSuite.workflowRun, createdAt): a CheckRun (Actions and other apps) or a
 *  StatusContext (the older commit statuses). */
function checkOf(n: any): Check {
  if (n.__typename === "StatusContext" || (n.context !== undefined && n.name === undefined)) {
    const s = String(n.state)
    const state = s === "SUCCESS" ? "pass" : s === "FAILURE" || s === "ERROR" ? "fail" : "pending"
    return { name: String(n.context), workflow: null, state, at: time(n.startedAt) ?? time(n.createdAt), url: n.targetUrl ?? null, runId: null }
  }
  const url: string | null = n.detailsUrl ?? null
  const run = n.checkSuite?.workflowRun
  const runId = typeof run?.databaseId === "number" ? run.databaseId : Number(url?.match(/\/actions\/runs\/(\d+)/)?.[1]) || null
  // Its conclusion, once it has one: the sandbox's PR #3 holds a run IN_PROGRESS with conclusion
  // SUCCESS and a completedAt, long after it ended.
  const c = String(n.conclusion ?? "")
  const state = !c ? "pending" : c === "SUCCESS" ? "pass" : c === "NEUTRAL" || c === "SKIPPED" ? "skipped" : "fail"
  return { name: String(n.name), workflow: n.workflowName ?? run?.workflow?.name ?? null, state, at: time(n.startedAt), url, runId }
}

/** Each check's latest run, by workflow and name, in the order they first appear. A run that hasn't
 *  started (no time yet) is the newest: it was queued after every run that has. Equal times: the
 *  later in the list. */
export function latestChecks(nodes: readonly any[]): Check[] {
  const rank = (c: Check) => (c.at ? Date.parse(c.at) : Infinity)
  const by = new Map<string, Check>()
  for (const c of nodes.map(checkOf)) {
    const k = `${c.workflow ?? ""}\0${c.name}`
    const had = by.get(k)
    if (!had || rank(c) >= rank(had)) by.set(k, c)
  }
  return [...by.values()]
}

/** What the checks that count say: with required checks, only those (one not reported yet is
 *  `missing`, as good as pending); without, every check. Skipped ones count as passed. `others`: the
 *  checks that don't count (not required) and failed, which are shown, never sent (DEV-12697). */
export function checksSay(checks: readonly Check[], required: ReadonlySet<string>): { failed: Check[]; pending: Check[]; missing: string[]; others: Check[] } {
  const counts = required.size ? checks.filter((c) => required.has(c.name)) : checks
  const named = new Set(counts.map((c) => c.name))
  return {
    failed: counts.filter((c) => c.state === "fail"),
    missing: [...required].filter((n) => !named.has(n)),
    others: checks.filter((c) => !counts.includes(c) && c.state === "fail"),
    pending: counts.filter((c) => c.state === "pending"),
  }
}

const REVIEWS: Record<string, Review["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", COMMENTED: "commented", DISMISSED: "dismissed" }

/** Each reviewer's latest submitted review (a PENDING one is its author's unsent draft). */
export function latestReviews(nodes: readonly any[]): Review[] {
  const by = new Map<string, Review>()
  for (const n of nodes) {
    const state = REVIEWS[String(n.state)]
    const who = login(n.author)
    if (!state || !who) continue
    // gh's `--json` gives every review `"id": ""`: hence ||, not ??.
    const r: Review = { id: String(n.databaseId || n.id || `${who}:${n.submittedAt ?? ""}`), by: who, state, at: time(n.submittedAt) }
    const had = by.get(who)
    if (!had || (r.at ?? "") >= (had.at ?? "")) by.set(who, r)
  }
  return [...by.values()]
}

const authorOf = (a: any): Author => ({ login: login(a) ?? "ghost", bot: a?.__typename === "Bot" })

/** A PR's feedback from a GraphQL read (FEEDBACK_QUERY): submitted reviews only (a PENDING one is
 *  its author's unsent draft, line comments and all), oldest first. */
export function feedbackOf(p: any): Feedback {
  const reviews = nodes(p?.reviews)
    .filter((r) => REVIEWS[String(r.state)] && typeof r.databaseId === "number")
    .map((r): FeedbackReview => ({
      id: r.databaseId,
      by: authorOf(r.author),
      state: REVIEWS[String(r.state)]!,
      body: String(r.body ?? "").trim(),
      at: time(r.submittedAt),
      lines: nodes(r.comments)
        .filter((c) => typeof c.databaseId === "number")
        .map((c) => ({ id: c.databaseId, by: authorOf(c.author), body: String(c.body ?? "").trim(), path: String(c.path ?? ""), line: typeof c.line === "number" ? c.line : typeof c.originalLine === "number" ? c.originalLine : null, at: time(c.createdAt) })),
    }))
  const comments = nodes(p?.comments)
    .filter((c) => typeof c.databaseId === "number")
    .map((c): PrComment => ({ id: c.databaseId, by: authorOf(c.author), body: String(c.body ?? "").trim(), at: time(c.createdAt) }))
  return { reviews, comments }
}

const mergeableOf = (m: unknown): Pr["mergeable"] => (m === "MERGEABLE" ? "clean" : m === "CONFLICTING" ? "conflict" : null)
const nodes = (x: any): any[] => (Array.isArray(x) ? x : Array.isArray(x?.nodes) ? x.nodes : [])

function headOf(p: any): PrHead {
  return { number: Number(p.number), url: String(p.url ?? ""), title: String(p.title ?? ""), state: prState(p.state), draft: !!p.isDraft, head: String(p.headRefName ?? ""), headSha: String(p.headRefOid ?? "") }
}

const MOVES: Record<string, keyof Moved> = { ReadyForReviewEvent: "ready", ConvertToDraftEvent: "draft", ClosedEvent: "closed", ReopenedEvent: "reopened" }

/** The newest move of each kind on a timeline (oldest first, as GitHub lists it). */
export function movesOf(items: readonly any[]): Moved {
  const out: Moved = {}
  for (const n of items) {
    const kind = MOVES[String(n?.__typename)]
    if (kind && n.id) out[kind] = { id: String(n.id), by: login(n.actor), at: time(n.createdAt) }
  }
  return out
}

/** The newest submission among `reviews` and the reviews submitted then; null with none. */
export function newestSubmitted(reviews: readonly { id: unknown; at: string | null }[]): Submitted | null {
  const sent = reviews.filter((r): r is { id: number; at: string } => typeof r.id === "number" && !!r.at)
  if (!sent.length) return null
  const at = sent.map((r) => r.at).reduce((a, b) => (b > a ? b : a))
  return { at, ids: sent.filter((r) => r.at === at).map((r) => r.id).sort((a, b) => a - b) }
}

const maxId = (ids: unknown[]): number | null => {
  const n = ids.filter((x): x is number => typeof x === "number")
  return n.length ? Math.max(...n) : null
}

/** A PR from gh's `--json` or a GraphQL read: the same names, but GraphQL nests lists in `nodes`
 *  and keeps the checks on the head commit. */
export function prOf(p: any): Pr {
  const head = nodes(p.commits)[0]?.commit
  const rollup = p.statusCheckRollup ?? head?.statusCheckRollup?.contexts
  const pr: Pr = {
    ...headOf(p),
    body: String(p.body ?? ""),
    base: String(p.baseRefName ?? ""),
    mergeable: mergeableOf(p.mergeable),
    behind: p.mergeStateStatus === "BEHIND",
    headBy: login(head?.author?.user) ?? (typeof head?.author?.name === "string" && head.author.name ? head.author.name : null),
    checks: latestChecks(nodes(rollup)),
    reviews: latestReviews(nodes(p.latestReviews)),
    author: login(p.author),
    mergedBy: login(p.mergedBy),
    updatedAt: time(p.updatedAt),
  }
  // A PENDING review is its author's unsent draft, line comments and all: it has no submittedAt. A line
  // comment is always in a review (a reply makes a review of its own), so it comes with its review.
  if (p.reviews !== undefined) {
    pr.newest = {
      review: newestSubmitted(nodes(p.reviews).filter((r) => r.state !== "PENDING").map((r) => ({ id: r.databaseId, at: time(r.submittedAt) }))),
      comment: maxId(nodes(p.comments).map((c) => c.databaseId)),
    }
  }
  if (p.timelineItems !== undefined) pr.moved = movesOf(nodes(p.timelineItems))
  if (typeof p.allCommits?.totalCount === "number") pr.commits = p.allCommits.totalCount
  if (p.createdAt !== undefined) pr.createdAt = time(p.createdAt)
  if (p.reviewRequests !== undefined) pr.requested = nodes(p.reviewRequests).map((r) => login(r?.requestedReviewer)).filter((x): x is string => !!x)
  return pr
}

const CHECKS = `commits(last: 1) { nodes { commit { author { name user { login } } statusCheckRollup { contexts(first: 100) { nodes {
      __typename
      ... on CheckRun { name status conclusion startedAt detailsUrl checkSuite { workflowRun { databaseId workflow { name } } } }
      ... on StatusContext { context state createdAt targetUrl }
    } } } } } }`
/** What a read of a PR asks for: what gh's `pr view --json` gives (PR_FIELDS). */
const PR_GRAPHQL = `number url title body state isDraft headRefName headRefOid baseRefName mergeable mergeStateStatus updatedAt
    author { login }
    mergedBy { login }
    latestReviews(first: 20) { nodes { databaseId author { login } state submittedAt } }
    ${CHECKS}`
/** And a tracked PR's, the newest feedback of each kind too, its last moves (who marked it ready or
 *  a draft, closed or reopened it) and how many commits it has. */
const MOVE = "id createdAt actor { login }"
const TRACKED_GRAPHQL = `${PR_GRAPHQL}
    comments(last: 1) { nodes { databaseId } }
    reviews(last: 20) { nodes { databaseId state submittedAt } }
    timelineItems(last: 20, itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, CLOSED_EVENT, REOPENED_EVENT]) { nodes {
      __typename
      ... on ReadyForReviewEvent { ${MOVE} }
      ... on ConvertToDraftEvent { ${MOVE} }
      ... on ClosedEvent { ${MOVE} }
      ... on ReopenedEvent { ${MOVE} }
    } }
    allCommits: commits { totalCount }`

/** The PRs `numbers` name, one alias each (`p14: pullRequest(number: 14)`), in one query. Not one point:
 *  the nested reviews and their comments cost more (GitHub charged 25 for 100 numbers, 1 for four). */
const trackQuery = (numbers: readonly number[]) => `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
${numbers.map((n) => `    p${n}: pullRequest(number: ${n}) { ${TRACKED_GRAPHQL} }`).join("\n")}
  }
}`
/** A page of the open PRs, oldest first so a new one lands on the last page; with when each was opened
 *  and who is asked to review it, which the PRs tab shows (DEV-12729). Users only: a team's name needs
 *  the token's read:org, which the start check doesn't ask for, and the runner's linking reads this
 *  query too (DEV-12729 review 1). A PR waiting on a team shows `◇ team` all the same. */
const OPEN_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [OPEN], first: 50, after: $after, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PR_GRAPHQL}
        createdAt
        reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } } } } }
    }
  }
}`
/** A page of the merged PRs, the most recently updated first (merging moves updatedAt). */
const MERGED_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: [MERGED], first: 50, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number url title body state isDraft headRefName headRefOid baseRefName updatedAt author { login } mergedBy { login } }
    }
  }
}`
/** A PR's latest feedback (DEV-12718): the last 50 submitted reviews with up to 100 line comments
 *  each, and the last 100 comments. Feedback older than that is older than anything the worker
 *  hasn't given its view on, unless 50 reviews come between two polls. */
const FEEDBACK_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(last: 50) { nodes { databaseId state body submittedAt author { __typename login }
        comments(first: 100) { nodes { databaseId body path line originalLine createdAt author { __typename login } } } } }
      comments(last: 100) { nodes { databaseId body createdAt author { __typename login } } }
    }
  }
}`
/** How many PRs one tracked read names at most, as GitHub's connections take at most 100. */
const TRACK_MOST = 100

const PR_FIELDS = "number,url,title,body,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,updatedAt,author,mergedBy,latestReviews,statusCheckRollup"
const HEAD_FIELDS = "number,url,title,state,isDraft,headRefName,headRefOid"

// ---- running gh

/** Runs `gh <args>` (with `input` on stdin): its exit code and both streams. Fakes stand in for it
 *  in tests. */
export type GhRun = (args: string[], o?: { input?: string }) => Promise<{ code: number; stdout: string; stderr: string }>

const GH_TIMEOUT = 60000

/** A gh run with `timeout` (ms), from `bin` (tests point it at a script). No prompts (it runs with no
 *  one at the keyboard), no update notice, no colour. Code 127 when it isn't on the PATH. One killed
 *  by the timeout exits 143 with nothing said, so it's given stderr that says it timed out, which
 *  reads as `unreachable`, not as logged out. */
export function ghRunner(timeout = GH_TIMEOUT, bin = "gh"): GhRun {
  return async (args, o = {}) => {
    let p
    try {
      p = Bun.spawn([bin, ...args], {
        stdin: o.input === undefined ? "ignore" : new Blob([o.input]),
        stdout: "pipe",
        stderr: "pipe",
        timeout,
        env: { ...withoutBoard(process.env), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_SPINNER_DISABLED: "1", NO_COLOR: "1", CLICOLOR: "0" },
      })
    } catch {
      return { code: 127, stdout: "", stderr: "gh isn't on the PATH" }
    }
    const said = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
    const code = await p.exited
    // Only signalCode: Bun sets `killed` after any exit, a plain `exit 0` too.
    if (p.signalCode) {
      // A child it left may hold its output open: what it said by now, or nothing.
      const [stdout, stderr] = await Promise.race([said, Bun.sleep(500).then(() => ["", ""])])
      return { code, stdout, stderr: `gh timed out after ${timeout / 1000}s\n${stderr}` }
    }
    const [stdout, stderr] = await said
    return { code, stdout, stderr }
  }
}

/** The real gh, killed after a minute. */
export const runGh: GhRun = ghRunner()

/** Why a call failed. `missing`: no gh; `unreachable`: GitHub couldn't be reached or failed (the
 *  network, a timeout, a 5xx): nothing is known, ask later; `auth`: not logged in (or the login
 *  lapsed); `sso`: the org's SAML SSO wants the token authorised again; `rate`: a rate limit;
 *  `notFound`: GitHub said 404; `forbidden`: another 403 (the plan, a permission); `failed`: anything
 *  else. `first`: this call is the one that found an SSO or rate block, so its
 *  caller says it (once); later calls in the back-off throw with it false, without running gh. */
export type Trouble = "missing" | "unreachable" | "auth" | "sso" | "rate" | "notFound" | "forbidden" | "failed"
export class GhError extends Error {
  constructor(
    readonly trouble: Trouble,
    message: string,
    readonly first = false,
  ) {
    super(message)
  }
}

/** What says GitHub wasn't reached, or failed on its side: gh's own words for a network that's down
 *  (offline, `gh auth status` says the token is invalid, with this on a later line), a timeout, a 5xx. */
const UNREACHABLE = /error connecting to|dial tcp|no such host|i\/o timeout|connection (refused|reset)|network is unreachable|TLS handshake timeout|context deadline exceeded|timed out|HTTP 5\d\d/i

/** A gh ended by a signal (143 is the timeout's SIGTERM) without a word: nothing is known. */
const killed = (code: number, said: string) => code > 128 && !said.trim()

/** What kind of failure gh's stderr describes. */
function troubleOf(code: number, stderr: string): Trouble {
  if (code === 127) return "missing"
  if (killed(code, stderr)) return "unreachable"
  if (/SAML|single sign-on|\bSSO\b/i.test(stderr)) return "sso"
  if (/rate limit|HTTP 429/i.test(stderr)) return "rate"
  if (UNREACHABLE.test(stderr)) return "unreachable"
  if (/gh auth login|HTTP 401|Bad credentials|not logged in/i.test(stderr)) return "auth"
  if (/HTTP 404|Not Found|Could not resolve to/i.test(stderr)) return "notFound"
  if (/HTTP 403/i.test(stderr)) return "forbidden"
  return "failed"
}

/** gh's first line of complaint, without its `gh: ` or `GraphQL: `. */
const firstLine = (stderr: string) => (stderr.split("\n").find((l) => l.trim()) ?? "gh failed").trim().replace(/^(gh|GraphQL|error):\s*/i, "")

/** How long it leaves an org alone after an SSO 403, or a host after a rate limit it couldn't learn the
 *  end of: the first wait, doubled each time it's met again in a row, up to the last. */
export const BACK_OFF = { sso: { first: 5 * 60_000, most: 60 * 60_000 }, rate: { first: 60_000, most: 30 * 60_000 } } as const

type Block = { trouble: "sso" | "rate"; until: number; text: string; times: number }

const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

/** What an SSO block is kept by (an org: host and owner) and a rate limit (a host). */
const ssoKey = (r: Repo) => `${r.host}/${r.owner}`

/** GitHub as the runner (and later the screen) uses it. One per runner: it keeps, in memory, the
 *  required checks of each repo's branch and the back-offs (SSO per org, rate limits per host).
 *  `now`: the clock, for tests. */
export class GitHub {
  private blocks = new Map<string, Block>()
  private required = new Map<string, Set<string>>()

  constructor(
    private run: GhRun = runGh,
    private now: () => number = Date.now,
  ) {}

  /** What stops gh now, one line each, as the top line says it: an org whose SSO refused it, until a
   *  call there works again (the wait ending doesn't fix it); a host's rate limit while it lasts.
   *  `within`: only those of these repos' orgs and hosts (what the runner still asks about). */
  problems(within?: readonly Repo[]): string[] {
    const keys = within && new Set(within.flatMap((r) => [ssoKey(r), r.host]))
    return [...this.blocks]
      .filter(([key, b]) => (!keys || keys.has(key)) && (b.trouble === "sso" || b.until > this.now()))
      .map(([, b]) => b.text)
  }

  /** What `gh auth status` says is missing for `host`, with what fixes it; null when it's fine. The
   *  runner's start check (DEV-12611). The token must carry `repo` (gh lists the scopes of an OAuth
   *  token; a fine-grained one has none to list, and is taken as it is). Only the active account is
   *  asked about (`--active`): gh fails the host if any account on it has a problem. Throws a GhError
   *  (`unreachable`) when GitHub couldn't be reached, since then nothing is known: offline, gh says
   *  the token is invalid, and only a later line says why. */
  async authStatus(host: string): Promise<string | null> {
    const h = host === "github.com" ? "" : ` -h ${host}`
    const r = await this.run(["auth", "status", "--active", "--hostname", host])
    if (r.code === 127) return "gh isn't on the PATH"
    if (r.code !== 0 && (UNREACHABLE.test(`${r.stdout}\n${r.stderr}`) || killed(r.code, r.stdout + r.stderr))) throw new GhError("unreachable", `couldn't reach ${host}: ${r.stderr.trim() || r.stdout.trim() ? firstLine(r.stderr || r.stdout) : `gh ended with ${r.code}`}`)
    if (r.code !== 0) return `gh isn't logged in to ${host} · gh auth login${h}`
    const scopes = r.stdout.match(/Token scopes:\s*(.*)/)?.[1]
    if (scopes !== undefined && !/'repo'/.test(scopes)) return `gh's token for ${host} lacks repo · gh auth refresh${h} -s repo`
    return null
  }

  /** Runs gh for `repo`: its stdout. Throws a GhError when it fails, at once while its org (SSO) or
   *  host (a rate limit) is backed off from. `partial`: a failure whose stdout it takes all the same
   *  (a GraphQL answer with some of it not found). */
  private async gh(repo: Repo, args: string[], o: { input?: string; partial?: (stdout: string) => boolean } = {}): Promise<string> {
    for (const key of [ssoKey(repo), repo.host]) {
      const b = this.blocks.get(key)
      if (b && b.until > this.now()) throw new GhError(b.trouble, b.text)
    }
    const r = await this.run(args, o.input === undefined ? {} : { input: o.input })
    if (r.code === 0 || o.partial?.(r.stdout)) {
      this.blocks.delete(ssoKey(repo)) // it reached the org: its SSO is fine again
      this.blocks.delete(repo.host)
      return r.stdout
    }
    const trouble = troubleOf(r.code, r.stderr)
    if (trouble === "sso" || trouble === "rate") return this.block(repo, trouble)
    throw new GhError(trouble, trouble === "missing" ? "gh isn't on the PATH" : firstLine(r.stderr))
  }

  /** Backs off from `repo`'s org (SSO) or host (a rate limit) and throws why. `first` only when it
   *  wasn't backed off already, read when the block is set: of two calls refused together, one says
   *  it, and a block whose wait has ended is still the same one (its wait doubles). */
  private async block(repo: Repo, trouble: "sso" | "rate"): Promise<never> {
    const key = trouble === "sso" ? ssoKey(repo) : repo.host
    const reset = trouble === "rate" ? await this.resetAt(repo) : null
    const had = this.blocks.get(key)
    if (had && had.until > this.now()) throw new GhError(trouble, had.text) // another call set it meanwhile
    const times = (had?.times ?? 0) + 1
    const wait = Math.min(BACK_OFF[trouble].first * 2 ** (times - 1), BACK_OFF[trouble].most)
    const until = reset && reset > this.now() ? reset : this.now() + wait
    const h = repo.host === "github.com" ? "" : ` -h ${repo.host}`
    const text = trouble === "sso" ? `gh can't reach ${repo.owner}: SSO needs you · gh auth refresh${h}` : `GitHub's rate limit on ${repo.host} · back ${hhmm(until)}`
    this.blocks.set(key, { trouble, until, text, times })
    throw new GhError(trouble, text, !had)
  }

  /** When the host's rate limit resets (the latest of its spent resources), asked of `rate_limit`,
   *  which doesn't count against it; null when it can't say. */
  private async resetAt(repo: Repo): Promise<number | null> {
    const r = await this.run(["api", "--hostname", repo.host, "rate_limit"]).catch(() => null)
    if (!r || r.code !== 0) return null
    try {
      const res = Object.values((JSON.parse(r.stdout) as { resources?: Record<string, { remaining: number; reset: number }> }).resources ?? {})
      const spent = res.filter((x) => x.remaining === 0).map((x) => x.reset * 1000)
      return spent.length ? Math.max(...spent) : null
    } catch {
      return null
    }
  }

  private json = async (repo: Repo, args: string[]) => JSON.parse(await this.gh(repo, args)) as unknown

  /** A GraphQL query of `repo` with its owner and name (and `vars`): its `data.repository`. Throws
   *  `notFound` when there's no such repo. `partial`: an answer whose only errors are things not
   *  found (a PR number that isn't there) is taken, with those null. */
  private async graphql(repo: Repo, query: string, vars: Record<string, string | number> = {}, partial = false): Promise<any> {
    // A number goes with -F, which gh sends as one (an Int!); a string with -f, always a string.
    const args = ["api", "graphql", "--hostname", repo.host, "-f", `query=${query}`, "-f", `owner=${repo.owner}`, "-f", `name=${repo.name}`, ...Object.entries(vars).flatMap(([k, v]) => [typeof v === "number" ? "-F" : "-f", `${k}=${v}`])]
    const onlyNotFound = (out: string) => {
      try {
        const j = JSON.parse(out) as { data?: { repository?: unknown }; errors?: { type?: string; path?: unknown[] }[] }
        return !!j.data?.repository && !!j.errors?.length && j.errors.every((e) => e.type === "NOT_FOUND" && (e.path?.length ?? 0) > 1)
      } catch {
        return false
      }
    }
    const out = JSON.parse(await this.gh(repo, args, partial ? { partial: onlyNotFound } : {})) as any
    if (!out?.data?.repository) throw new GhError("notFound", `GitHub has no ${repoArg(repo)}`)
    return out.data.repository
  }

  /** Every page of a `pullRequests` query, while `more` says to read on. */
  private async pages(repo: Repo, query: string, more: (page: any[]) => boolean = () => true): Promise<any[]> {
    const all: any[] = []
    let after: string | null = null
    for (;;) {
      const prs: any = (await this.graphql(repo, query, after ? { after } : {})).pullRequests
      all.push(...nodes(prs))
      if (!prs?.pageInfo?.hasNextPage || !more(nodes(prs))) return all
      after = String(prs.pageInfo.endCursor)
    }
  }

  /** The PRs whose branch is `head`, in every state, newest first. */
  async prList(repo: Repo, head: string): Promise<PrHead[]> {
    const out = await this.json(repo, ["pr", "list", "--repo", repoArg(repo), "--head", head, "--state", "all", "--json", HEAD_FIELDS])
    return nodes(out).map(headOf)
  }

  /** Opens a draft PR of `head` onto `base`: its number and address. The body goes on stdin. */
  async prCreate(repo: Repo, o: { head: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    const out = await this.gh(repo, ["pr", "create", "--repo", repoArg(repo), "--draft", "--head", o.head, "--base", o.base, "--title", o.title, "--body-file", "-"], { input: o.body })
    const url = out.trim().split("\n").reverse().find((l) => /\/pull\/\d+/.test(l))
    const number = Number(url?.match(/\/pull\/(\d+)/)?.[1])
    if (!url || !number) throw new GhError("failed", `gh pr create didn't say which PR it opened: ${out.trim().slice(0, 200)}`)
    return { number, url: url.trim() }
  }

  /** Marks a draft ready for review, or (`undo`) a ready PR back to a draft. */
  async prReady(repo: Repo, n: number, o: { undo?: boolean } = {}): Promise<void> {
    await this.gh(repo, ["pr", "ready", String(n), "--repo", repoArg(repo), ...(o.undo ? ["--undo"] : [])])
  }

  /** One PR, all of it. */
  async prView(repo: Repo, n: number): Promise<Pr> {
    return prOf(await this.json(repo, ["pr", "view", String(n), "--repo", repoArg(repo), "--json", PR_FIELDS]))
  }

  /** The PRs the runner tracks, by number, whatever their age or state: the runner's poll (DEV-12564),
   *  one query for up to 100 (about 25 points for 100, 1 for a few), with the newest feedback of each kind, its last moves
   *  (who marked it ready or a draft, closed or reopened it, DEV-12691) and its commit count. A number with no PR
   *  is left out. By number. */
  async track(repo: Repo, numbers: readonly number[]): Promise<Map<number, Pr>> {
    const out = new Map<number, Pr>()
    const wanted = [...new Set(numbers)].filter((n) => Number.isInteger(n) && n > 0)
    for (let i = 0; i < wanted.length; i += TRACK_MOST) {
      const r = await this.graphql(repo, trackQuery(wanted.slice(i, i + TRACK_MOST)), {}, true)
      for (const p of Object.values(r)) if (p) out.set(Number((p as any).number), prOf(p))
    }
    return out
  }

  /** PR `n`'s latest feedback: its submitted reviews with their line comments, and its comments
   *  (DEV-12718). Read only when the tracked read's newest IDs say something is newer than the
   *  worker has given its view on, and again when its view comes, to fold the feedback under it. */
  async feedback(repo: Repo, n: number): Promise<Feedback> {
    const r = await this.graphql(repo, FEEDBACK_QUERY, { number: n })
    if (!r.pullRequest) throw new GhError("notFound", `${repoArg(repo)} has no PR #${n}`)
    return feedbackOf(r.pullRequest)
  }

  /** Every open PR, paged to the end: how PRs it doesn't track yet are found, and the PRs tab's rows. */
  async openPrs(repo: Repo): Promise<Pr[]> {
    return (await this.pages(repo, OPEN_QUERY)).map(prOf)
  }

  /** The PRs merged and updated since `since` (an ISO time), newest first: so a PR opened and merged
   *  between two looks for new ones is still seen. */
  async mergedSince(repo: Repo, since: string): Promise<Pr[]> {
    const after = (p: any) => (time(p.updatedAt) ?? "") >= since
    return (await this.pages(repo, MERGED_QUERY, (page) => page.every(after))).filter(after).map(prOf)
  }

  /** The checks `branch` requires before a merge, by name: from its rulesets and its classic
   *  protection, read once (for this runner's life) and kept. Empty when it requires none, or
   *  GitHub says there's nothing to read (404) or won't let it (a 403: a free private repo can't have
   *  rules): then every check counts (checksSay). Anything else (the network, a 5xx, SSO, a rate
   *  limit) throws and isn't kept, so it's read again next time rather than taken as "none". */
  async requiredChecks(repo: Repo, branch: string): Promise<ReadonlySet<string>> {
    const key = `${repo.host}/${repo.owner}/${repo.name}#${branch}`
    const had = this.required.get(key)
    if (had) return had
    const names = new Set<string>()
    const path = `repos/${repo.owner}/${repo.name}`
    const read = async (endpoint: string): Promise<any> => {
      try {
        return await this.json(repo, ["api", "--hostname", repo.host, endpoint])
      } catch (err) {
        if (err instanceof GhError && (err.trouble === "notFound" || err.trouble === "forbidden")) return null
        throw err
      }
    }
    const branchPath = encodeURIComponent(branch)
    for (const rule of nodes(await read(`${path}/rules/branches/${branchPath}`)))
      if (rule?.type === "required_status_checks") for (const c of nodes(rule.parameters?.required_status_checks)) if (c?.context) names.add(String(c.context))
    const checks = (await read(`${path}/branches/${branchPath}`))?.protection?.required_status_checks
    if (checks?.enforcement_level !== "off") {
      for (const c of nodes(checks?.contexts)) names.add(String(c))
      for (const c of nodes(checks?.checks)) if (c?.context) names.add(String(c.context))
    }
    this.required.set(key, names)
    return names
  }

  /** Re-runs a workflow run's failed jobs. (It replays the run's event: a failure that a label or the
   *  PR's state caused fails again.) */
  async rerunFailed(repo: Repo, runId: number): Promise<void> {
    await this.gh(repo, ["run", "rerun", String(runId), "--failed", "--repo", repoArg(repo)])
  }

  /** The last `lines` of a run's failed jobs' log: its tail names the cause. */
  async failedLog(repo: Repo, runId: number, lines = 100): Promise<string> {
    const out = await this.gh(repo, ["run", "view", String(runId), "--log-failed", "--repo", repoArg(repo)])
    return out.trimEnd().split("\n").slice(-lines).join("\n")
  }
}
