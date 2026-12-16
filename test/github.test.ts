// GitHub through gh (DEV-12611): what is read from gh's stdout (checks per name, latest run only;
// reviews per reviewer; mergeable UNKNOWN as "ask again"; the poll), the required checks read once,
// the back-off from an SSO 403 or a rate limit, and the runner's start check of gh's login. Every gh
// here is a fake GhRun: test/preload.ts puts a gh on the PATH that fails.

import {
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BACK_OFF,
  checksSay,
  GhError,
  type GhRun,
  ghRunner,
  GitHub,
  latestChecks,
  latestReviews,
  parseRemote,
  prOf,
  type Repo,
  repoArg,
  runGh,
} from "../src/github"
import { readStatus } from "../src/requests"
import { Runner } from "../src/runner"
import { GH_AGAIN } from "../src/runner/github"
import {
  FakeStore,
  project,
  task,
} from "./fakes"

const REPO: Repo = { host: "github.com", owner: "hjaykl", name: "board-pr-sandbox" }

/** Whether every brace and parenthesis in a query closes, in order. */
function balanced(q: string) {
  const open: string[] = []
  for (const ch of q) {
    if (ch === "{" || ch === "(") open.push(ch)
    else if (ch === "}" || ch === ")") if (open.pop() !== (ch === "}" ? "{" : "(")) return false
  }
  return open.length === 0
}

/** A fake gh: each call is answered by the first rule whose pattern the joined args match (a
 *  string or a function's result: stdout, code 0), and recorded. */
function fakeGh(rules: [RegExp, string | ((args: string[], input?: string) => Partial<Awaited<ReturnType<GhRun>>>)][]) {
  const calls: { args: string[]; input?: string }[] = []
  const run: GhRun = async (args, o = {}) => {
    calls.push({ args, input: o.input })
    const query = args.find((a) => a.startsWith("query="))
    if (query) expect(balanced(query)).toBe(true) // a fake can't parse it: the real gh refused a brace short
    const rule = rules.find(([re]) => re.test(args.join(" ")))
    if (!rule) return { code: 1, stdout: "", stderr: `no fake for gh ${args.join(" ")}` }
    const r = typeof rule[1] === "string" ? { stdout: rule[1] } : rule[1](args, o.input)
    return { code: 0, stdout: "", stderr: "", ...r }
  }
  return { run, calls }
}

test("a remote's URL names its host, owner and repo; one with no owner/name path names none", () => {
  for (const url of ["git@github.com:hjaykl/board-pr-sandbox.git", "https://github.com/hjaykl/board-pr-sandbox", "https://github.com/hjaykl/board-pr-sandbox.git/", "ssh://git@github.com/hjaykl/board-pr-sandbox.git", "https://jacob@GitHub.com/hjaykl/board-pr-sandbox.git"])
    expect(parseRemote(url)).toEqual(REPO)
  expect(parseRemote("ssh://git@ghe.acme.com:2222/eng/api.git")).toEqual({ host: "ghe.acme.com", owner: "eng", name: "api" })
  expect(parseRemote("/Users/jacob/Dev/board-screen")).toBeNull()
  expect(repoArg(REPO)).toBe("hjaykl/board-pr-sandbox")
  expect(repoArg({ host: "ghe.acme.com", owner: "eng", name: "api" })).toBe("ghe.acme.com/eng/api")
})

// The sandbox: marking ready and adding a label each started another run on the same commit, so the
// rollup held four `test` with old passes and new failures mixed.
const run = (name: string, startedAt: string | null, conclusion: string | null, status = "COMPLETED", id = 1) => ({ __typename: "CheckRun", name, status, conclusion, startedAt, detailsUrl: `https://github.com/hjaykl/board-pr-sandbox/actions/runs/${id}/job/9`, workflowName: "CI" })

test("checks are read per name, the latest run only, whatever order the rollup gives them in", () => {
  const rollup = [run("test", "2026-12-15T10:00:00Z", "SUCCESS"), run("test", "2026-12-15T10:05:00Z", "FAILURE", "COMPLETED", 7), run("lint", "2026-12-15T10:05:00Z", "SUCCESS"), run("test", "2026-12-15T10:02:00Z", "SUCCESS"), run("lint", "2026-12-15T10:00:00Z", "FAILURE")]
  const checks = latestChecks(rollup)
  expect(checks.map((c) => [c.name, c.state, c.runId])).toEqual([
    ["test", "fail", 7],
    ["lint", "pass", 1],
  ])
  // A new run queued after a failure hasn't started: it's the newest, and pending. gh's --json prints
  // the unset time as the year 1, not null.
  expect(latestChecks([run("test", "2026-12-15T10:05:00Z", "FAILURE"), run("test", null, null, "QUEUED")])[0]!.state).toBe("pending")
  expect(latestChecks([run("test", "2026-12-15T10:05:00Z", "FAILURE"), run("test", "0001-01-01T00:00:00Z", null, "QUEUED")])[0]).toMatchObject({ state: "pending", at: null })
  // A conclusion wins over a status that didn't catch up (the sandbox's PR #3: IN_PROGRESS, SUCCESS).
  expect(latestChecks([run("lint", "2026-12-15T10:00:00Z", "SUCCESS", "IN_PROGRESS")])[0]!.state).toBe("pass")
  // Skipped and neutral are not failures; a cancelled or timed-out run is.
  expect(latestChecks([run("a", null, "SKIPPED"), run("b", null, "NEUTRAL"), run("c", null, "CANCELLED"), run("d", null, "TIMED_OUT")]).map((c) => c.state)).toEqual(["skipped", "skipped", "fail", "fail"])
  // Commit statuses (StatusContext), as gh --json and GraphQL each give them.
  expect(latestChecks([{ __typename: "StatusContext", context: "ci/old", state: "PENDING", startedAt: "2026-12-15T10:00:00Z" }, { context: "ci/old", state: "ERROR", createdAt: "2026-12-15T10:01:00Z" }])).toEqual([{ name: "ci/old", workflow: null, state: "fail", at: "2026-12-15T10:01:00Z", url: null, runId: null }])
})

test("required checks are all that count; without any, every check counts", () => {
  const checks = latestChecks([run("test", null, "FAILURE"), run("lint", null, "SUCCESS"), run("deploy-preview", null, null, "IN_PROGRESS")])
  const none = checksSay(checks, new Set())
  expect([none.failed.map((c) => c.name), none.pending.map((c) => c.name), none.missing]).toEqual([["test"], ["deploy-preview"], []])
  const some = checksSay(checks, new Set(["lint", "build"]))
  expect([some.failed, some.pending, some.missing]).toEqual([[], [], ["build"]])
  // DEV-12697: a check that isn't required and failed is shown, never sent.
  expect([none.others, some.others.map((c) => c.name)]).toEqual([[], ["test"]])
})

test("a PR behind a base that must be up to date, and who made its head commit (DEV-12697)", () => {
  const author = (a: object) => ({ commits: { nodes: [{ commit: { author: a, statusCheckRollup: { contexts: { nodes: [] } } } }] } })
  expect(prOf({ ...viewJson, mergeStateStatus: "BEHIND", ...author({ name: "Sam Lee", user: { login: "sam" } }) })).toMatchObject({ behind: true, headBy: "sam" })
  // No GitHub account for the commit's author: the name git has.
  expect(prOf({ ...viewJson, mergeStateStatus: "CLEAN", ...author({ name: "Sam Lee", user: null }) })).toMatchObject({ behind: false, headBy: "Sam Lee" })
  // gh's --json has no head commit's author.
  expect(prOf({ ...viewJson, mergeStateStatus: "DIRTY" })).toMatchObject({ behind: false, headBy: null })
})

test("reviews are each reviewer's latest, from latestReviews; reviewDecision isn't read", () => {
  const reviews = latestReviews([
    { id: "r1", author: { login: "sam" }, state: "CHANGES_REQUESTED", submittedAt: "2026-12-15T10:00:00Z" },
    { id: "r2", author: { login: "lee" }, state: "COMMENTED", submittedAt: "2026-12-15T10:01:00Z" },
    { id: "r3", author: { login: "sam" }, state: "APPROVED", submittedAt: "2026-12-15T11:00:00Z" },
    { id: "r4", author: { login: "kim" }, state: "PENDING", submittedAt: null },
  ])
  expect(reviews).toEqual([
    { id: "r3", by: "sam", state: "approved", at: "2026-12-15T11:00:00Z" },
    { id: "r2", by: "lee", state: "commented", at: "2026-12-15T10:01:00Z" },
  ])
})

const viewJson = {
  number: 14,
  url: "https://github.com/hjaykl/board-pr-sandbox/pull/14",
  title: "DEV-31: Add a retry",
  body: "Closes DEV-31",
  state: "OPEN",
  isDraft: true,
  headRefName: "issue-31",
  headRefOid: "abc123",
  baseRefName: "main",
  mergeable: "UNKNOWN",
  reviewDecision: null,
  updatedAt: "2026-12-15T10:00:00Z",
  author: { login: "hjaykl" },
  mergedBy: null,
  latestReviews: [{ id: "", author: { login: "sam" }, state: "APPROVED", submittedAt: "2026-12-15T10:00:00Z" }], // gh's --json: "id": "" (seen on cli/cli)
  statusCheckRollup: [run("test", "2026-12-15T10:00:00Z", "FAILURE"), run("test", "2026-12-15T10:01:00Z", "SUCCESS")],
}

test("pr view reads stdout only (gh's hints are on stderr); mergeable UNKNOWN is 'ask again'", async () => {
  const { run: gh, calls } = fakeGh([[/^pr view 14/, () => ({ stdout: JSON.stringify(viewJson), stderr: "! A new release of gh is available\nhint: try --web\n" })]])
  const pr = await new GitHub(gh).prView(REPO, 14)
  expect(calls[0]!.args).toEqual(["pr", "view", "14", "--repo", "hjaykl/board-pr-sandbox", "--json", expect.stringContaining("statusCheckRollup")])
  expect(pr).toMatchObject({ number: 14, state: "open", draft: true, head: "issue-31", headSha: "abc123", base: "main", mergeable: null, author: "hjaykl", mergedBy: null })
  expect(pr.checks.map((c) => [c.name, c.state])).toEqual([["test", "pass"]])
  expect(pr.reviews).toEqual([{ id: "sam:2026-12-15T10:00:00Z", by: "sam", state: "approved", at: "2026-12-15T10:00:00Z" }])
  expect((await new GitHub(fakeGh([[/^pr view/, JSON.stringify({ ...viewJson, mergeable: "CONFLICTING" })]]).run).prView(REPO, 14)).mergeable).toBe("conflict")
})

const graphqlNode = (n: number, o: object = {}) => ({
  ...viewJson,
  number: n,
  statusCheckRollup: undefined,
  latestReviews: { nodes: [{ databaseId: 900, author: { login: "sam" }, state: "APPROVED", submittedAt: "2026-12-15T10:00:00Z" }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ ...run("test", "2026-12-15T10:00:00Z", "SUCCESS"), workflowName: undefined, detailsUrl: null, checkSuite: { workflowRun: { databaseId: 42, workflow: { name: "CI" } } } }] } } } }] },
  ...o,
})

test("tracked PRs are read by number, one alias each in one query, whatever their age; one not there is left out", async () => {
  // The sandbox: gh exits 1 when an alias names no PR, and its stdout still holds the rest.
  const tracked = {
    ...graphqlNode(14, { state: "MERGED", mergeable: "MERGEABLE", mergedBy: { login: "sam" } }),
    comments: { nodes: [{ databaseId: 7734897761 }] },
    reviews: { nodes: [{ databaseId: 6350958224, state: "COMMENTED", submittedAt: "2026-12-15T12:24:25Z" }, { databaseId: 6350958300, state: "APPROVED", submittedAt: "2026-12-15T12:20:00Z" }, { databaseId: 6350958400, state: "PENDING", submittedAt: null }] },
  }
  const { run: gh, calls } = fakeGh([
    [/^api graphql/, () => ({ code: 1, stdout: JSON.stringify({ data: { repository: { p14: tracked, p999: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "p999"], message: "Could not resolve to a PullRequest with the number of 999." }] }), stderr: "gh: Could not resolve to a PullRequest with the number of 999.\n" })],
  ])
  const prs = await new GitHub(gh).track(REPO, [14, 999, 14])
  expect(calls).toHaveLength(1)
  expect(calls[0]!.args.slice(0, 4)).toEqual(["api", "graphql", "--hostname", "github.com"])
  expect(calls[0]!.args).toContain("owner=hjaykl")
  expect(calls[0]!.args.find((a) => a.startsWith("query="))).toMatch(/p14: pullRequest\(number: 14\)[\s\S]*p999: pullRequest\(number: 999\)/)
  expect([...prs.keys()]).toEqual([14])
  expect(prs.get(14)).toMatchObject({ state: "merged", mergeable: "clean", mergedBy: "sam" })
  expect(prs.get(14)!.checks).toEqual([{ name: "test", workflow: "CI", state: "pass", at: "2026-12-15T10:00:00Z", url: null, runId: 42 }])
  expect(prs.get(14)!.reviews).toEqual([{ id: "900", by: "sam", state: "approved", at: "2026-12-15T10:00:00Z" }])
  // The newest review by when it was sent, not by its number (DEV-12718, review 1: one started first and
  // sent last has the lower number); a PENDING review is its author's unsent draft, unseen.
  expect(prs.get(14)!.newest).toEqual({ review: { at: "2026-12-15T12:24:25Z", ids: [6350958224] }, comment: 7734897761 })

  // More than 100 is more than one query; none is none.
  const many = fakeGh([[/^api graphql/, (args) => ({ stdout: JSON.stringify({ data: { repository: Object.fromEntries([...args.find((a) => a.startsWith("query="))!.matchAll(/p(\d+):/g)].map((m) => [`p${m[1]}`, graphqlNode(Number(m[1]))])) } }) })]])
  expect((await new GitHub(many.run).track(REPO, Array.from({ length: 150 }, (_, i) => i + 1))).size).toBe(150)
  expect(many.calls).toHaveLength(2)
  const none = fakeGh([])
  expect((await new GitHub(none.run).track(REPO, [])).size).toBe(0)
  expect(none.calls).toHaveLength(0)

  // Any other error isn't taken as partial; no such repo is notFound.
  await expect(new GitHub(fakeGh([[/./, () => ({ code: 1, stdout: JSON.stringify({ data: null, errors: [{ type: "FORBIDDEN" }] }), stderr: "gh: Resource not accessible by integration (HTTP 403)" })]]).run).track(REPO, [1])).rejects.toMatchObject({ trouble: "forbidden" })
  await expect(new GitHub(fakeGh([[/./, JSON.stringify({ data: { repository: null } })]]).run).track(REPO, [1])).rejects.toMatchObject({ trouble: "notFound" })
})

test("new PRs are found apart: every open PR, paged to the end; merged ones back to the last look", async () => {
  const page = (prs: object[], next: string | null) => JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes: prs } } } })
  const { run: gh, calls } = fakeGh([
    [/states: \[OPEN\][\s\S]* after=c1$/, page([graphqlNode(3)], null)],
    [/states: \[OPEN\]/, page([graphqlNode(1), graphqlNode(2)], "c1")],
    [/states: \[MERGED\][\s\S]* after=m1$/, page([graphqlNode(5, { state: "MERGED", updatedAt: "2026-12-15T08:00:00Z" })], "m2")],
    [/states: \[MERGED\]/, page([graphqlNode(7, { state: "MERGED", updatedAt: "2026-12-15T11:00:00Z" }), graphqlNode(6, { state: "MERGED", updatedAt: "2026-12-15T10:30:00Z" })], "m1")],
  ])
  const g = new GitHub(gh)
  expect((await g.openPrs(REPO)).map((p) => p.number)).toEqual([1, 2, 3])
  expect(calls).toHaveLength(2)
  // It stops at the first page that reaches back past the last look (m2 isn't read).
  expect((await g.mergedSince(REPO, "2026-12-15T10:00:00Z")).map((p) => p.number)).toEqual([7, 6])
  expect(calls).toHaveLength(4)
})

test("pr list, create (a draft, the body on stdin), ready and its undo, re-run and the failed log", async () => {
  const { run: gh, calls } = fakeGh([
    [/^pr list/, JSON.stringify([{ number: 3, url: "u", title: "t", state: "CLOSED", isDraft: false, headRefName: "issue-31", headRefOid: "s" }])],
    [/^pr create/, () => ({ stdout: "https://github.com/hjaykl/board-pr-sandbox/pull/15\n", stderr: "Creating draft pull request for issue-31 into main\n" })],
    [/^pr ready/, ""],
    [/^run rerun/, ""],
    [/^run view/, Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join("\n") + "\n"],
  ])
  const g = new GitHub(gh)
  expect(await g.prList(REPO, "issue-31")).toEqual([{ number: 3, url: "u", title: "t", state: "closed", draft: false, head: "issue-31", headSha: "s" }])
  expect(calls[0]!.args).toEqual(["pr", "list", "--repo", "hjaykl/board-pr-sandbox", "--head", "issue-31", "--state", "all", "--json", "number,url,title,state,isDraft,headRefName,headRefOid"])
  expect(await g.prCreate(REPO, { head: "issue-31", base: "main", title: "DEV-31: Add a retry", body: "Closes DEV-31\n\n`code`" })).toEqual({ number: 15, url: "https://github.com/hjaykl/board-pr-sandbox/pull/15" })
  expect(calls[1]).toEqual({ args: ["pr", "create", "--repo", "hjaykl/board-pr-sandbox", "--draft", "--head", "issue-31", "--base", "main", "--title", "DEV-31: Add a retry", "--body-file", "-"], input: "Closes DEV-31\n\n`code`" })
  await g.prReady(REPO, 15)
  await g.prReady(REPO, 15, { undo: true })
  expect(calls.slice(2).map((c) => c.args.join(" "))).toEqual(["pr ready 15 --repo hjaykl/board-pr-sandbox", "pr ready 15 --repo hjaykl/board-pr-sandbox --undo"])
  await g.rerunFailed(REPO, 42)
  expect(calls[4]!.args).toEqual(["run", "rerun", "42", "--failed", "--repo", "hjaykl/board-pr-sandbox"])
  const log = await g.failedLog(REPO, 42)
  expect(calls[5]!.args).toEqual(["run", "view", "42", "--log-failed", "--repo", "hjaykl/board-pr-sandbox"])
  expect(log.split("\n")).toHaveLength(100)
  expect(log.endsWith("line 150")).toBe(true)
})

test("a failure says why from gh's first line of complaint, and what kind it is", async () => {
  const fails = (stderr: string, code = 1) => new GitHub(async () => ({ code, stdout: "", stderr })).prReady(REPO, 1).catch((e: GhError) => e)
  expect(await fails("GraphQL: Could not resolve to a PullRequest with the number of 1. (repository.pullRequest)\n")).toMatchObject({ trouble: "notFound", message: "Could not resolve to a PullRequest with the number of 1. (repository.pullRequest)" })
  expect(await fails("To get started with GitHub CLI, please run:  gh auth login\n")).toMatchObject({ trouble: "auth" })
  expect(await fails("", 127)).toMatchObject({ trouble: "missing", message: "gh isn't on the PATH" })
  expect(await fails("pull request #1 is already \"ready for review\"\n")).toMatchObject({ trouble: "failed", first: false })
  expect(await fails('error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n')).toMatchObject({ trouble: "unreachable" })
  expect(await fails("gh: Server Error (HTTP 502)\n")).toMatchObject({ trouble: "unreachable" })
  expect(await fails("gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n")).toMatchObject({ trouble: "forbidden" })
})

test("an SSO 403 is said once and backed off from: gh isn't run again until the wait is over", async () => {
  let now = 1_000_000
  let sso = true
  const { run: gh, calls } = fakeGh([[/^pr view/, () => (sso ? { code: 1, stderr: "GraphQL: Resource protected by organization SAML enforcement. You must grant your Personal Access token access to this organization. (HTTP 403)\n" } : { stdout: JSON.stringify(viewJson) })]])
  const g = new GitHub(gh, () => now)
  const first = await g.prView(REPO, 14).catch((e: GhError) => e)
  expect(first).toMatchObject({ trouble: "sso", first: true, message: "gh can't reach hjaykl: SSO needs you · gh auth refresh" })
  expect(g.problems()).toEqual(["gh can't reach hjaykl: SSO needs you · gh auth refresh"])
  // In the back-off: not run, and not "first" (its caller says nothing new).
  expect(await g.prView(REPO, 14).catch((e: GhError) => e)).toMatchObject({ trouble: "sso", first: false })
  expect(calls).toHaveLength(1)
  // After it, tried again; still refused, so it waits twice as long, still said only the once.
  now += BACK_OFF.sso.first
  expect(await g.prView(REPO, 14).catch((e: GhError) => e)).toMatchObject({ trouble: "sso", first: false })
  expect(calls).toHaveLength(2)
  now += BACK_OFF.sso.first
  await g.prView(REPO, 14).catch(() => {})
  expect(calls).toHaveLength(2)
  // Once it works, the block is gone.
  now += BACK_OFF.sso.first
  sso = false
  expect((await g.prView(REPO, 14)).number).toBe(14)
  expect(g.problems()).toEqual([])
})

test("SSO is an org's: a block on one org leaves the others alone, and their successes don't end it", async () => {
  let now = 1_000_000
  const ACME: Repo = { host: "github.com", owner: "acme", name: "api" }
  const { run: gh, calls } = fakeGh([
    [/--repo acme\//, () => ({ code: 1, stderr: "Resource protected by organization SAML enforcement. (HTTP 403)" })],
    [/^pr view/, JSON.stringify(viewJson)],
  ])
  const g = new GitHub(gh, () => now)
  expect(await g.prView(ACME, 1).catch((e: GhError) => e)).toMatchObject({ trouble: "sso", first: true })
  expect((await g.prView(REPO, 14)).number).toBe(14) // Jacob's own repos on the same host go on
  now += BACK_OFF.sso.first
  expect((await g.prView(REPO, 14)).number).toBe(14) // ... and their success doesn't clear acme's block
  expect(g.problems()).toEqual(["gh can't reach acme: SSO needs you · gh auth refresh"]) // still said, past the wait
  expect(await g.prView(ACME, 1).catch((e: GhError) => e)).toMatchObject({ trouble: "sso", first: false })
  // The wait doubled: not tried again after one more first wait.
  now += BACK_OFF.sso.first
  await g.prView(ACME, 1).catch(() => {})
  expect(calls.filter((c) => c.args.includes("acme/api"))).toHaveLength(2)
  // Within given repos: only their orgs' blocks.
  expect(g.problems([REPO])).toEqual([])
  expect(g.problems([REPO, ACME])).toEqual(["gh can't reach acme: SSO needs you · gh auth refresh"])
})

test("two calls refused together: one says it", async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const g = new GitHub(async () => (await gate, { code: 1, stdout: "", stderr: "SAML enforcement (HTTP 403)" }))
  const both = Promise.all([g.prView(REPO, 1).catch((e: GhError) => e.first), g.prView(REPO, 2).catch((e: GhError) => e.first)])
  release()
  expect((await both).filter(Boolean)).toHaveLength(1)
})

test("a rate limit waits for its reset, which rate_limit tells (not counted against it)", async () => {
  let now = Date.parse("2026-12-15T10:00:00Z")
  const reset = Date.parse("2026-12-15T10:20:00Z")
  const { run: gh, calls } = fakeGh([
    [/rate_limit/, JSON.stringify({ resources: { core: { remaining: 4000, reset: 0 }, graphql: { remaining: 0, reset: reset / 1000 } } })],
    [/^api graphql/, () => ({ code: 1, stderr: "gh: API rate limit exceeded for user ID 1. (HTTP 403)\n" })],
  ])
  const g = new GitHub(gh, () => now)
  expect(await g.track(REPO, [1]).catch((e: GhError) => e)).toMatchObject({ trouble: "rate", first: true })
  expect(g.problems()[0]).toMatch(/^GitHub's rate limit on github\.com · back \d\d:\d\d$/)
  // A rate limit is the host's: another org there waits too.
  now = reset - 1000
  await g.track({ ...REPO, owner: "acme" }, [1]).catch(() => {})
  expect(calls.filter((c) => c.args[1] === "graphql")).toHaveLength(1)
  now = reset
  await g.track(REPO, [1]).catch(() => {})
  expect(calls.filter((c) => c.args[1] === "graphql")).toHaveLength(2)
})

test("required checks come from the branch's rules and protection, read once; none read as none", async () => {
  const { run: gh, calls } = fakeGh([
    [/rules\/branches\/main/, JSON.stringify([{ type: "pull_request" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }] } }])],
    [/branches\/main$/, JSON.stringify({ protection: { required_status_checks: { enforcement_level: "everyone", contexts: ["lint"], checks: [{ context: "lint" }, { context: "build" }] } } })],
  ])
  const g = new GitHub(gh)
  expect([...(await g.requiredChecks(REPO, "main"))].sort()).toEqual(["build", "lint", "test"])
  await g.requiredChecks(REPO, "main")
  expect(calls).toHaveLength(2)

  // A free private repo can't have rules (the sandbox): refused or 404, every check counts.
  const free = new GitHub(fakeGh([[/./, () => ({ code: 1, stderr: "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n" })]]).run)
  expect(await free.requiredChecks(REPO, "main")).toEqual(new Set())
  const off = new GitHub(fakeGh([[/rules/, "[]"], [/branches/, JSON.stringify({ protection: { enabled: false, required_status_checks: { enforcement_level: "off", contexts: ["old"] } } })]]).run)
  expect(await off.requiredChecks(REPO, "main")).toEqual(new Set())

  // GitHub out of reach isn't "none" either: thrown, not kept, read again once it's back.
  let down = true
  const { run: flaky, calls: flakyCalls } = fakeGh([[/./, () => (down ? { code: 1, stderr: "error connecting to api.github.com\n" } : { stdout: JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }] } }]) })]])
  const net = new GitHub(flaky)
  await expect(net.requiredChecks(REPO, "main")).rejects.toMatchObject({ trouble: "unreachable" })
  down = false
  expect([...(await net.requiredChecks(REPO, "main"))]).toEqual(["test"])
  expect(flakyCalls.length).toBe(3)

  // An SSO block isn't "none": it throws, and nothing is kept, so it's read again later.
  let now = 0
  let sso = true
  const { run: ssoGh, calls: ssoCalls } = fakeGh([[/./, () => (sso ? { code: 1, stderr: "Resource protected by organization SAML enforcement (HTTP 403)" } : { stdout: "[]" })]])
  const blocked = new GitHub(ssoGh, () => now)
  await expect(blocked.requiredChecks(REPO, "main")).rejects.toMatchObject({ trouble: "sso" })
  now += BACK_OFF.sso.first
  sso = false
  expect(await blocked.requiredChecks(REPO, "main")).toEqual(new Set())
  expect(ssoCalls.length).toBe(3)
})

test("gh auth status: logged in with repo, without it, not logged in, no gh", async () => {
  const status = (code: number, stdout = "") => new GitHub(async () => ({ code, stdout, stderr: "" }))
  const ok = "github.com\n  ✓ Logged in to github.com account hjaykl (keyring)\n  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'\n"
  expect(await status(0, ok).authStatus("github.com")).toBeNull()
  expect(await status(0, ok.replace("'repo', ", "")).authStatus("github.com")).toBe("gh's token for github.com lacks repo · gh auth refresh -s repo")
  expect(await status(0, "ghe.acme.com\n  ✓ Logged in to ghe.acme.com account j (GH_TOKEN)\n").authStatus("ghe.acme.com")).toBeNull() // a fine-grained token lists no scopes
  expect(await status(1).authStatus("ghe.acme.com")).toBe("gh isn't logged in to ghe.acme.com · gh auth login -h ghe.acme.com")
  expect(await status(127).authStatus("github.com")).toBe("gh isn't on the PATH")
  // Offline, gh calls the token invalid, and only a later line says why: nothing is known.
  const offline = "github.com\n  X Failed to log in to github.com account hjaykl (keyring)\n  - Active account: true\n  - The token in keyring is invalid.\n  - error connecting to api.github.com\n"
  await expect(status(1, offline).authStatus("github.com")).rejects.toMatchObject({ trouble: "unreachable" })
})

test("under test, the real gh is test/preload.ts's, which fails", async () => {
  const r = await runGh(["auth", "status"])
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain("isn't reachable from tests")
})

test("a gh killed by its timeout is unreachable, not logged out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board-gh-slow-"))
  const slow = join(dir, "gh")
  writeFileSync(slow, "#!/bin/sh\nsleep 5\n")
  chmodSync(slow, 0o755)
  const run = ghRunner(100, slow)
  const r = await run(["auth", "status"])
  expect(r.code).not.toBe(0)
  expect(r.stderr).toContain("gh timed out after 0.1s")
  await expect(new GitHub(run).authStatus("github.com")).rejects.toMatchObject({ trouble: "unreachable" })
  await expect(new GitHub(run).prView(REPO, 1)).rejects.toMatchObject({ trouble: "unreachable" })
  // A fake's bare 143, with nothing said, reads the same.
  // A gh that exits by itself, failing or not, is read as it is: not as timed out.
  const say = (code: number, stderr: string) => {
    const bin = join(dir, `gh-${code}-${stderr.length}`)
    writeFileSync(bin, `#!/bin/sh\necho '${stderr}' >&2\nexit ${code}\n`)
    chmodSync(bin, 0o755)
    return ghRunner(1000, bin)
  }
  expect(await say(1, "HTTP 404: Not Found")(["pr", "view"])).toEqual({ code: 1, stdout: "", stderr: "HTTP 404: Not Found\n" })
  await expect(new GitHub(say(1, "HTTP 404: Not Found")).prView(REPO, 999)).rejects.toMatchObject({ trouble: "notFound" })
  await expect(new GitHub(say(1, "HTTP 403: Upgrade to GitHub Pro")).prView(REPO, 1)).rejects.toMatchObject({ trouble: "forbidden" })
  expect(await new GitHub(say(1, "You are not logged into any GitHub hosts. To log in, run: gh auth login")).authStatus("github.com")).toBe("gh isn't logged in to github.com · gh auth login")
  expect((await say(0, "")(["auth", "status"])).stderr).toBe("\n")
  const killed: GhRun = async () => ({ code: 143, stdout: "", stderr: "" })
  await expect(new GitHub(killed).authStatus("github.com")).rejects.toMatchObject({ trouble: "unreachable" })
  await expect(new GitHub(killed).prView(REPO, 1)).rejects.toMatchObject({ trouble: "unreachable" })
})

// ---- the runner's start check

function gitRepo(origin: string | null) {
  const dir = mkdtempSync(join(tmpdir(), "board-gh-repo-"))
  execFileSync("git", ["init", "-q", dir])
  if (origin) execFileSync("git", ["-C", dir, "remote", "add", "origin", origin])
  return dir
}

/** Looks until `ok` (the check runs in the background, so a later look writes what it found). */
const looks = async (r: Runner, ok: () => boolean) => {
  for (let i = 0; i < 100; i++) {
    await r.tick()
    if (ok()) return
    await Bun.sleep(10)
  }
}

function prRunner(
  repos: Record<string, string>,
  auth: (host: string) => { code: number; stdout?: string },
  settings: Record<string, string> = { prs: "on" },
  other: (args: string[]) => { code: number; stdout?: string; stderr?: string } = () => ({ code: 1 }),
) {
  const state = mkdtempSync(join(tmpdir(), "board-gh-state-"))
  const store = new FakeStore([project("p1", "sandbox", settings), task("10", { project: "sandbox", repo: "app" }), task("11", { project: "sandbox", repo: "lib", status: "done" })])
  const asked: string[] = []
  const github = new GitHub(async (args) => {
    asked.push(args.join(" "))
    return { stdout: "", stderr: "", ...(args[0] === "auth" ? auth(args.at(-1)!) : other(args)) }
  })
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", repos, cwd: state }, state, join(state, "wt"), { listAgents: async () => [], waits: [], dotfiles: async () => [], github })
  return { r, state, asked, store }
}

test("the runner checks gh's login once for each host of an open issue's repo in a project with pull requests on", async () => {
  const app = gitRepo("git@github.com:hjaykl/app.git")
  const { r, state, asked } = prRunner({ app, lib: gitRepo("git@ghe.acme.com:eng/lib.git") }, () => ({ code: 1 }))
  const said: string[] = []
  const err = console.error
  console.error = (line: string) => void said.push(line)
  try {
    await looks(r, () => readStatus(state)?.github?.length === 1)
    await r.tick()
    await r.tick()
  } finally {
    console.error = err
  }
  // The done issue's repo (lib, on another host) isn't asked about.
  expect(asked).toEqual(["auth status --active --hostname github.com"])
  expect(readStatus(state)).toMatchObject({ error: null, github: ["gh isn't logged in to github.com · gh auth login"] })
  expect(said.filter((l) => l.includes("GitHub: gh isn't logged in to github.com"))).toHaveLength(1)
  expect(r.lastError).toBeNull() // not its error: a trial fails a new version on any
})

test("with pull requests off, gh isn't asked; a repo with no GitHub origin is said", async () => {
  const off = prRunner({ app: gitRepo("git@github.com:hjaykl/app.git") }, () => ({ code: 0 }), {})
  await off.r.tick()
  await Bun.sleep(50)
  await off.r.tick()
  expect(off.asked).toEqual([])
  expect(readStatus(off.state)?.github).toEqual([])

  const none = prRunner({ app: gitRepo(null) }, () => ({ code: 0 }))
  const err = console.error
  console.error = () => {}
  try {
    await looks(none.r, () => readStatus(none.state)?.github?.length === 1)
  } finally {
    console.error = err
  }
  expect(readStatus(none.state)?.github).toEqual(["app has no GitHub origin, so no pull requests"])
  expect(none.asked).toEqual([])
})

test("logged in, the heartbeat says nothing of GitHub", async () => {
  const { r, state, asked } = prRunner({ app: gitRepo("https://github.com/hjaykl/app") }, () => ({ code: 0, stdout: "  - Token scopes: 'repo'\n" }))
  await looks(r, () => asked.length > 0)
  await Bun.sleep(20)
  await r.tick()
  expect(asked).toEqual(["auth status --active --hostname github.com"])
  expect(readStatus(state)?.github).toEqual([])
})

test("gh that can't answer (offline at start) isn't called logged out: it's asked again shortly", async () => {
  let offline = true
  const { r, state, asked } = prRunner({ app: gitRepo("git@github.com:hjaykl/app.git") }, () => (offline ? { code: 1, stdout: "  X Failed to log in to github.com\n  - error connecting to api.github.com\n" } : { code: 0, stdout: "  - Token scopes: 'repo'\n" }))
  const said: string[] = []
  const log = console.log
  console.log = (line: string) => void said.push(line)
  try {
    await looks(r, () => asked.length === 1)
    await Bun.sleep(20)
    await r.tick()
    expect(readStatus(state)?.github).toEqual([])
    expect(r.lastError).toBeNull()
    expect(said.some((l) => l.includes("couldn't check gh's login to github.com yet"))).toBe(true)
    await r.look([], Date.now() + GH_AGAIN.unreachable - 1000)
    expect(asked).toHaveLength(1)
    offline = false
    await r.look([], Date.now() + GH_AGAIN.unreachable + 1000)
    expect(asked).toHaveLength(2)
  } finally {
    console.log = log
  }
})

test("a login made after the runner started clears the top line by itself, a few minutes later", async () => {
  let loggedIn = false
  const { r, state, asked } = prRunner({ app: gitRepo("git@github.com:hjaykl/app.git") }, () => (loggedIn ? { code: 0 } : { code: 1 }))
  const err = console.error
  const log = console.log
  console.error = console.log = () => {}
  try {
    await looks(r, () => readStatus(state)?.github?.length === 1)
    loggedIn = true
    await r.look([], Date.now() + 1000)
    expect(asked).toHaveLength(1) // not before its time
    await r.look([], Date.now() + GH_AGAIN.missing + 1000)
    await looks(r, () => readStatus(state)?.github?.length === 0)
  } finally {
    console.error = err
    console.log = log
  }
  expect(asked).toHaveLength(2)
  expect(readStatus(state)?.github).toEqual([])
  // Fine now: not asked again.
  await r.look([], Date.now() + 10 * GH_AGAIN.missing)
  await Bun.sleep(20)
  expect(asked).toHaveLength(2)
})

test("what's missing is said only while an open issue of a project with pull requests on names its repo", async () => {
  const { r, state, store } = prRunner({ app: gitRepo("git@github.com:hjaykl/app.git") }, () => ({ code: 1 }))
  const err = console.error
  console.error = () => {}
  try {
    await looks(r, () => readStatus(state)?.github?.length === 1)
  } finally {
    console.error = err
  }
  store.relabel("10", { status: "done" })
  await r.tick()
  expect(readStatus(state)?.github).toEqual([])
})

test("a repo with no GitHub origin drops out of the heartbeat with its project's pull requests turned off", async () => {
  const { r, state, store } = prRunner({ app: gitRepo(null) }, () => ({ code: 0 }))
  const err = console.error
  console.error = () => {}
  try {
    await looks(r, () => readStatus(state)?.github?.length === 1)
  } finally {
    console.error = err
  }
  store.put(project("p1", "sandbox", {}))
  await r.tick()
  expect(readStatus(state)?.github).toEqual([])
})

test("an SSO block leaves the top line once no open issue with pull requests on names a repo of that org", async () => {
  const sso = { code: 1, stderr: "Resource protected by organization SAML enforcement. (HTTP 403)" }
  const { r, state, store } = prRunner({ app: gitRepo("git@github.com:acme/app.git") }, () => ({ code: 0 }), { prs: "on" }, () => sso)
  await looks(r, () => r["c"].ghHosts.has("github.com"))
  await r["c"].deps.github.prView({ host: "github.com", owner: "acme", name: "app" }, 1).catch(() => {})
  await r.tick()
  expect(readStatus(state)?.github).toEqual(["gh can't reach acme: SSO needs you · gh auth refresh"])
  store.relabel("10", { status: "done" })
  await r.tick()
  expect(readStatus(state)?.github).toEqual([])
})
