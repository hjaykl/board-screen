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
// - An SSO 403 or a rate limit is said once and backed off from (per host): calls in the meantime
//   throw at once without running gh, and the first after it tries again. Never a loop of retries.
//
// Nothing here is kept on disk: a restart costs one full poll (what the runner must not redo is on the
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
export type Check = { name: string; workflow: string | null; state: "pass" | "fail" | "pending" | "skipped"; at: string | null; url: string | null; runId: number | null }
/** One reviewer's latest review. */
export type Review = { id: string; by: string; state: "approved" | "changes" | "commented" | "dismissed"; at: string | null }
export type PrState = "open" | "merged" | "closed"
/** What a list by branch gives: enough to find the PR a branch has. */
export type PrHead = { number: number; url: string; title: string; state: PrState; draft: boolean; head: string; headSha: string }
export type Pr = PrHead & {
  body: string
  base: string
  /** Null while GitHub works it out (UNKNOWN): ask again. */
  mergeable: "clean" | "conflict" | null
  checks: Check[]
  reviews: Review[]
  author: string | null
  mergedBy: string | null
  updatedAt: string | null
}

const STATES: Record<string, PrState> = { OPEN: "open", MERGED: "merged", CLOSED: "closed" }
const prState = (s: unknown): PrState => STATES[String(s)] ?? "open"
const login = (a: any): string | null => (a && typeof a.login === "string" ? a.login : null)

/** One entry of a statusCheckRollup, in gh's `--json` shape (workflowName, startedAt) or the
 *  GraphQL one (checkSuite.workflowRun, createdAt): a CheckRun (Actions and other apps) or a
 *  StatusContext (the older commit statuses). */
function checkOf(n: any): Check {
  if (n.__typename === "StatusContext" || (n.context !== undefined && n.name === undefined)) {
    const s = String(n.state)
    const state = s === "SUCCESS" ? "pass" : s === "FAILURE" || s === "ERROR" ? "fail" : "pending"
    return { name: String(n.context), workflow: null, state, at: n.startedAt ?? n.createdAt ?? null, url: n.targetUrl ?? null, runId: null }
  }
  const url: string | null = n.detailsUrl ?? null
  const run = n.checkSuite?.workflowRun
  const runId = typeof run?.databaseId === "number" ? run.databaseId : Number(url?.match(/\/actions\/runs\/(\d+)/)?.[1]) || null
  // Its conclusion, once it has one: the sandbox's PR #3 holds a run IN_PROGRESS with conclusion
  // SUCCESS and a completedAt, long after it ended.
  const c = String(n.conclusion ?? "")
  const state = !c ? "pending" : c === "SUCCESS" ? "pass" : c === "NEUTRAL" || c === "SKIPPED" ? "skipped" : "fail"
  return { name: String(n.name), workflow: n.workflowName ?? run?.workflow?.name ?? null, state, at: n.startedAt ?? null, url, runId }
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
 *  `missing`, as good as pending); without, every check. Skipped ones count as passed. */
export function checksSay(checks: readonly Check[], required: ReadonlySet<string>): { failed: Check[]; pending: Check[]; missing: string[] } {
  const counts = required.size ? checks.filter((c) => required.has(c.name)) : checks
  const named = new Set(counts.map((c) => c.name))
  return { failed: counts.filter((c) => c.state === "fail"), pending: counts.filter((c) => c.state === "pending"), missing: [...required].filter((n) => !named.has(n)) }
}

const REVIEWS: Record<string, Review["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", COMMENTED: "commented", DISMISSED: "dismissed" }

/** Each reviewer's latest submitted review (a PENDING one is its author's unsent draft). */
export function latestReviews(nodes: readonly any[]): Review[] {
  const by = new Map<string, Review>()
  for (const n of nodes) {
    const state = REVIEWS[String(n.state)]
    const who = login(n.author)
    if (!state || !who) continue
    const r: Review = { id: String(n.id ?? `${who}:${n.submittedAt ?? ""}`), by: who, state, at: n.submittedAt ?? null }
    const had = by.get(who)
    if (!had || (r.at ?? "") >= (had.at ?? "")) by.set(who, r)
  }
  return [...by.values()]
}

const mergeableOf = (m: unknown): Pr["mergeable"] => (m === "MERGEABLE" ? "clean" : m === "CONFLICTING" ? "conflict" : null)
const nodes = (x: any): any[] => (Array.isArray(x) ? x : Array.isArray(x?.nodes) ? x.nodes : [])

function headOf(p: any): PrHead {
  return { number: Number(p.number), url: String(p.url ?? ""), title: String(p.title ?? ""), state: prState(p.state), draft: !!p.isDraft, head: String(p.headRefName ?? ""), headSha: String(p.headRefOid ?? "") }
}

/** A PR from gh's `--json` or the GraphQL poll: the same names, but GraphQL nests lists in `nodes`
 *  and keeps the checks on the head commit. */
export function prOf(p: any): Pr {
  const rollup = p.statusCheckRollup ?? nodes(p.commits)[0]?.commit?.statusCheckRollup?.contexts
  return {
    ...headOf(p),
    body: String(p.body ?? ""),
    base: String(p.baseRefName ?? ""),
    mergeable: mergeableOf(p.mergeable),
    checks: latestChecks(nodes(rollup)),
    reviews: latestReviews(nodes(p.latestReviews)),
    author: login(p.author),
    mergedBy: login(p.mergedBy),
    updatedAt: p.updatedAt ?? null,
  }
}

/** The runner's poll of a repo's PRs: one query, one point (tried in the sandbox), newest first. */
export const POLL_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 30, orderBy: {field: UPDATED_AT, direction: DESC}, states: [OPEN, MERGED, CLOSED]) {
      nodes {
        number url title body state isDraft headRefName headRefOid baseRefName mergeable updatedAt
        author { login }
        mergedBy { login }
        latestReviews(first: 20) { nodes { id author { login } state submittedAt } }
        commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
          __typename
          ... on CheckRun { name status conclusion startedAt detailsUrl checkSuite { workflowRun { databaseId workflow { name } } } }
          ... on StatusContext { context state createdAt targetUrl }
        } } } } } }
      }
    }
  }
}`

const PR_FIELDS = "number,url,title,body,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,updatedAt,author,mergedBy,latestReviews,statusCheckRollup"
const HEAD_FIELDS = "number,url,title,state,isDraft,headRefName,headRefOid"

// ---- running gh

/** Runs `gh <args>` (with `input` on stdin): its exit code and both streams. Fakes stand in for it
 *  in tests. */
export type GhRun = (args: string[], o?: { input?: string }) => Promise<{ code: number; stdout: string; stderr: string }>

const GH_TIMEOUT = 60000

/** The real gh: no prompts (it runs with no one at the keyboard), no update notice, no colour. Code
 *  127 when it isn't on the PATH. */
export const runGh: GhRun = async (args, o = {}) => {
  let p
  try {
    p = Bun.spawn(["gh", ...args], {
      stdin: o.input === undefined ? "ignore" : new Blob([o.input]),
      stdout: "pipe",
      stderr: "pipe",
      timeout: GH_TIMEOUT,
      env: { ...withoutBoard(process.env), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_SPINNER_DISABLED: "1", NO_COLOR: "1", CLICOLOR: "0" },
    })
  } catch {
    return { code: 127, stdout: "", stderr: "gh isn't on the PATH" }
  }
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { code, stdout, stderr }
}

/** Why a call failed. `missing`: no gh; `auth`: not logged in (or the login lapsed); `sso`: the org's
 *  SAML SSO wants the token authorised again; `rate`: a rate limit; `notFound`: GitHub said 404;
 *  `failed`: anything else. `first`: this call is the one that found an SSO or rate block, so its
 *  caller says it (once); later calls in the back-off throw with it false, without running gh. */
export type Trouble = "missing" | "auth" | "sso" | "rate" | "notFound" | "failed"
export class GhError extends Error {
  constructor(
    readonly trouble: Trouble,
    message: string,
    readonly first = false,
  ) {
    super(message)
  }
}

/** What kind of failure gh's stderr describes. */
function troubleOf(code: number, stderr: string): Trouble {
  if (code === 127) return "missing"
  if (/SAML|single sign-on|\bSSO\b/i.test(stderr)) return "sso"
  if (/rate limit|HTTP 429/i.test(stderr)) return "rate"
  if (/gh auth login|HTTP 401|Bad credentials|not logged in/i.test(stderr)) return "auth"
  if (/HTTP 404|Not Found|Could not resolve to/i.test(stderr)) return "notFound"
  return "failed"
}

/** gh's first line of complaint, without its `gh: ` or `GraphQL: `. */
const firstLine = (stderr: string) => (stderr.split("\n").find((l) => l.trim()) ?? "gh failed").trim().replace(/^(gh|GraphQL|error):\s*/i, "")

/** How long it leaves a host alone after an SSO 403 or a rate limit it couldn't learn the end of: the
 *  first wait, doubled each time it's met again in a row, up to the last. */
export const BACK_OFF = { sso: { first: 5 * 60_000, most: 60 * 60_000 }, rate: { first: 60_000, most: 30 * 60_000 } } as const

type Block = { trouble: "sso" | "rate"; until: number; text: string; times: number }

const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

/** GitHub as the runner (and later the screen) uses it. One per runner: it keeps, in memory, the
 *  required checks of each repo's branch and the back-off per host. `now`: the clock, for tests. */
export class GitHub {
  private blocks = new Map<string, Block>()
  private required = new Map<string, Set<string>>()

  constructor(
    private run: GhRun = runGh,
    private now: () => number = Date.now,
  ) {}

  /** What stops gh now, one line each, as the top line says it: hosts backed off from. */
  problems(): string[] {
    return [...this.blocks.values()].filter((b) => b.until > this.now()).map((b) => b.text)
  }

  /** What `gh auth status` says is missing for `host`, with what fixes it; null when it's fine. The
   *  runner's start check (DEV-12611). The token must carry `repo` (gh lists the scopes of an OAuth
   *  token; a fine-grained one has none to list, and is taken as it is). */
  async authStatus(host: string): Promise<string | null> {
    const h = host === "github.com" ? "" : ` -h ${host}`
    const r = await this.run(["auth", "status", "--hostname", host])
    if (r.code === 127) return "gh isn't on the PATH"
    if (r.code !== 0) return `gh isn't logged in to ${host} · gh auth login${h}`
    const scopes = r.stdout.match(/Token scopes:\s*(.*)/)?.[1]
    if (scopes !== undefined && !/'repo'/.test(scopes)) return `gh's token for ${host} lacks repo · gh auth refresh${h} -s repo`
    return null
  }

  /** Runs gh for `repo`'s host: its stdout. Throws a GhError when it fails, at once while that host
   *  is backed off from. */
  private async gh(repo: Repo, args: string[], input?: string): Promise<string> {
    const b = this.blocks.get(repo.host)
    if (b && b.until > this.now()) throw new GhError(b.trouble, b.text)
    const r = await this.run(args, input === undefined ? {} : { input })
    if (r.code === 0) {
      this.blocks.delete(repo.host)
      return r.stdout
    }
    const trouble = troubleOf(r.code, r.stderr)
    if (trouble === "sso" || trouble === "rate") return this.block(repo, trouble, b)
    throw new GhError(trouble, trouble === "missing" ? "gh isn't on the PATH" : firstLine(r.stderr))
  }

  /** Backs off from `repo`'s host and throws why; `first` only when it wasn't backed off already. */
  private async block(repo: Repo, trouble: "sso" | "rate", had: Block | undefined): Promise<never> {
    const times = (had?.trouble === trouble ? had.times : 0) + 1
    const wait = Math.min(BACK_OFF[trouble].first * 2 ** (times - 1), BACK_OFF[trouble].most)
    const reset = trouble === "rate" ? await this.resetAt(repo) : null
    const until = reset && reset > this.now() ? reset : this.now() + wait
    const h = repo.host === "github.com" ? "" : ` -h ${repo.host}`
    const text = trouble === "sso" ? `gh can't reach ${repo.owner}: SSO needs you · gh auth refresh${h}` : `GitHub's rate limit on ${repo.host} · back ${hhmm(until)}`
    this.blocks.set(repo.host, { trouble, until, text, times })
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

  /** The PRs whose branch is `head`, in every state, newest first. */
  async prList(repo: Repo, head: string): Promise<PrHead[]> {
    const out = await this.json(repo, ["pr", "list", "--repo", repoArg(repo), "--head", head, "--state", "all", "--json", HEAD_FIELDS])
    return nodes(out).map(headOf)
  }

  /** Opens a draft PR of `head` onto `base`: its number and address. The body goes on stdin. */
  async prCreate(repo: Repo, o: { head: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    const out = await this.gh(repo, ["pr", "create", "--repo", repoArg(repo), "--draft", "--head", o.head, "--base", o.base, "--title", o.title, "--body-file", "-"], o.body)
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

  /** The repo's 30 most recently updated PRs, in every state: the runner's poll, one query. */
  async poll(repo: Repo): Promise<Pr[]> {
    const out = (await this.json(repo, ["api", "graphql", "--hostname", repo.host, "-f", `query=${POLL_QUERY}`, "-f", `owner=${repo.owner}`, "-f", `name=${repo.name}`])) as any
    if (!out?.data?.repository) throw new GhError("notFound", `GitHub has no ${repoArg(repo)}`)
    return nodes(out.data.repository.pullRequests).map(prOf)
  }

  /** The checks `branch` requires before a merge, by name: from its rulesets and its classic
   *  protection, read once (for this runner's life) and kept. Empty when it requires none, or
   *  GitHub won't say (a free private repo can't have rules; reading them may be refused): then every
   *  check counts (checksSay). An SSO or rate block throws, and isn't kept. */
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
        if (err instanceof GhError && (err.trouble === "notFound" || err.trouble === "failed")) return null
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
