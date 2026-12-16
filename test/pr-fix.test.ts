// An open pull request's failing checks, conflicts and pushes (DEV-12697): what it needs (src/pr-fix.ts,
// plain values), and the runner doing it (src/runner/pr-fix.ts) through its PR poll. Failing checks go
// to the worker once per head commit, Jacob's approval standing; a conflict is rebased (or merged, by
// pr.update) and pushed with the lease, or goes to the worker; someone else's push is fetched, never
// pushed over; the worker's fix is pushed to the same PR. Real git with a real remote in a temporary
// folder (named as a GitHub URL by insteadOf); the board, Rex and gh faked.
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { toItem } from "../src/events"
import {
  type GhRun,
  GitHub,
  prOf,
} from "../src/github"
import { needsYou } from "../src/model"
import {
  checksOutput,
  prDue,
  updateHow,
} from "../src/pr-fix"
import { PR_POLL } from "../src/pr-state"
import { Runner } from "../src/runner"
import { onward } from "../src/runner/reviews"
import {
  ensure,
} from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string, message = file) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", message)
}
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-fix-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string, origin: string, other: string, head: string
const BRANCH = "eng-482-add-a-retry"
const URL = "git@github.com:acme/app.git"
const PR_URL = "https://github.com/acme/app/pull/14"

// origin has main and the PR's branch, at `head`, which the runner pushed (pr.head); a teammate
// (`other`, a clone) can move main or push to the branch.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "app")
  root = join(dir, "wt")
  state = join(dir, "state")
  origin = join(dir, "origin.git")
  other = join(dir, "other")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  git(dir, "init", "-q", "--bare", "-b", "main", origin)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "remote", "add", "origin", URL)
  git(repo, "config", `url.${origin}.insteadOf`, URL)
  commit(repo, "a", "1\n")
  git(repo, "push", "-q", "origin", "main")
  git(repo, "fetch", "-q", "origin")
  wt = (await ensure(repo, BRANCH, null, root))!.path
  commit(wt, "retry", "retry()\n", "Retry the fetch")
  git(wt, "push", "-q", "origin", BRANCH)
  head = git(wt, "rev-parse", "HEAD")
  git(dir, "clone", "-q", origin, other)
})

// ---- the PR as GitHub gives it

const check = (name: string, conclusion: string | null, run = 42) => ({
  __typename: "CheckRun",
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  startedAt: "2026-12-15T10:00:00Z",
  detailsUrl: `https://github.com/acme/app/actions/runs/${run}/job/1`,
  checkSuite: { workflowRun: { databaseId: run, workflow: { name: "CI" } } },
})

/** PR #14 as the tracked query gives it: ready, at `sha`, mergeable, its checks `checks`. */
const node = (o: { sha?: string; checks?: object[]; mergeable?: string; mergeStateStatus?: string; by?: string } = {}) => ({
  number: 14,
  url: PR_URL,
  title: "ENG-482 Add a retry",
  body: "",
  state: "OPEN",
  isDraft: false,
  headRefName: BRANCH,
  headRefOid: o.sha ?? head,
  baseRefName: "main",
  mergeable: o.mergeable ?? "MERGEABLE",
  mergeStateStatus: o.mergeStateStatus ?? "CLEAN",
  updatedAt: "2026-12-15T10:00:00Z",
  author: { login: "hjaykl" },
  mergedBy: null,
  latestReviews: { nodes: [] },
  commits: { nodes: [{ commit: { author: { name: o.by ?? "t", user: o.by ? { login: o.by } : null }, statusCheckRollup: { contexts: { nodes: o.checks ?? [] } } } }] },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  timelineItems: { nodes: [] },
  allCommits: { totalCount: 1 },
})

/** A gh whose PR #14 is `pr` (change it between reads), whose main requires `required` (none: GitHub
 *  says there's nothing to read, as on a free private repo), and whose runs' failed logs are `logs`. */
function fakeGh() {
  const g = { pr: node() as any, required: [] as string[], logs: {} as Record<string, string>, calls: [] as string[][] }
  const run: GhRun = async (args) => {
    g.calls.push(args)
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "api" && args[1] === "graphql") return { code: 0, stdout: JSON.stringify({ data: { repository: { p14: g.pr } } }), stderr: "" }
    if (args[0] === "api" && args.at(-1)!.includes("/rules/branches/")) {
      if (!g.required.length) return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
      return { code: 0, stdout: JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: g.required.map((context) => ({ context })) } }]), stderr: "" }
    }
    if (args[0] === "api" && args.at(-1)!.includes("/branches/")) return { code: 1, stdout: "", stderr: "gh: Branch not protected (HTTP 404)" }
    if (args[0] === "run" && args[1] === "view") return { code: 0, stdout: g.logs[args[2]!] ?? "", stderr: "" }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run })
}

/** DEV-9 at review=pr with its ready PR #14 at `head`, its worker idle in block:w, and a runner over it. */
function board(extra: Labels = {}, gh = fakeGh(), store?: FakeStore, root_: Labels = {}) {
  store ??= new FakeStore([
    project("1", "p", { test: "none", prs: "on", ...root_ }),
    task("9", { project: "p", status: "review", review: "pr", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482", pr: "14", "pr.state": "ready", "pr.head": head, ...extra }, { text: "Add a retry" }),
  ])
  const sent: string[] = []
  const rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async () => "",
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async (_row, text) => {
      sent.push(text)
    },
    github: new GitHub(gh.run),
    waits: [],
  })
  const s = store
  let t = Date.parse("2026-12-15T12:00:00Z")
  return {
    store: s,
    runner,
    gh,
    sent,
    get labels() {
      return s.labels("9")
    },
    prEvents: () => s.posted.filter((p) => p.labels?.kind === "pr"),
    /** A look at the poll's next turn, its reads, and any update or push they started, settled. */
    async look() {
      t += PR_POLL.every + 1
      const c = (runner as any).c
      if (!c.ghRepos.size) {
        await runner.look(rows, t)
        for (let i = 0; i < 500 && !c.ghRepos.size; i++) await Bun.sleep(10)
      }
      await runner.look(rows, t)
      await runner.polled()
      await runner.landed()
    },
  }
}

// ---- what an open PR needs (src/pr-fix.ts)

test("what an open PR needs, in order: its own push, someone else's, a conflict, behind, failing checks", () => {
  const facts = (o: Parameters<typeof node>[0], f: { head?: string | null; push?: string | null; required?: string[]; sent?: string | null } = {}) =>
    prDue({ head: f.head === undefined ? "abc" : f.head, pr: prOf(node({ sha: "abc", ...o })), push: f.push ?? null, required: new Set(f.required ?? []), sent: f.sent ?? null })
  expect(facts({})).toBeNull()
  expect(facts({ sha: "def", by: "sam" })).toEqual({ what: "theirs", sha: "def", by: "sam" })
  expect(facts({ sha: "def" }, { push: "def" })).toEqual({ what: "ours", sha: "def" }) // its own, not labelled before a stop
  expect(facts({ sha: "def" }, { head: null })).toBeNull() // nothing it pushed: nothing to compare
  expect(facts({ mergeable: "CONFLICTING", checks: [check("test", "FAILURE")] })).toEqual({ what: "update", why: "conflict" })
  expect(facts({ mergeStateStatus: "BEHIND" })).toEqual({ what: "update", why: "behind" })
  expect(facts({ mergeable: "UNKNOWN" })).toBeNull() // not a conflict: asked again
  // Failing checks: once every check that counts has finished.
  expect(facts({ checks: [check("test", "FAILURE"), check("lint", null, 43)] })).toBeNull()
  expect(facts({ checks: [check("test", "FAILURE"), check("lint", "SUCCESS", 43)] })).toMatchObject({ what: "checks", failed: [{ name: "test" }], others: [] })
  // Required ones only: one that isn't is shown, never sent; one required but not reported yet waits.
  expect(facts({ checks: [check("test", "FAILURE"), check("lint", "SUCCESS", 43)] }, { required: ["lint"] })).toBeNull()
  expect(facts({ checks: [check("test", "FAILURE"), check("lint", "FAILURE", 43), check("preview", null, 44)] }, { required: ["test", "lint"] })).toMatchObject({ what: "checks", failed: [{ name: "test" }, { name: "lint" }] })
  expect(facts({ checks: [check("test", "FAILURE")] }, { required: ["test", "build"] })).toBeNull()
  expect(facts({ checks: [check("test", "FAILURE"), check("preview", "FAILURE", 44)] }, { required: ["test"] })).toMatchObject({ failed: [{ name: "test" }], others: [{ name: "preview" }] })
  // Sent for this head already: not again, whatever a re-run says.
  expect(facts({ checks: [check("test", "FAILURE")] }, { sent: "abc" })).toBeNull()
  expect(facts({ checks: [] })).toBeNull()
  expect(updateHow(null)).toBe("rebase")
  expect(updateHow(" Merge ")).toBe("merge")
  expect(updateHow("squash")).toBe("rebase")
})

test("the checks' output: each failing check with its address and its run's log once, those not required named last", () => {
  const checks = prOf(node({ checks: [check("test", "FAILURE"), check("lint", "FAILURE"), check("deploy", "FAILURE", 50)] })).checks
  const out = checksOutput(checks.slice(0, 2), checks.slice(2), new Map([[42, "FAIL retry.test.ts\nexpected 3, got 2"]]))
  expect(out).toContain("── test (https://github.com/acme/app/actions/runs/42/job/1)\nFAIL retry.test.ts\nexpected 3, got 2")
  expect(out).toContain("── lint (https://github.com/acme/app/actions/runs/42/job/1)\n(its log is above: the same run)")
  expect(out).toEndWith("Also failing, but not required, so not yours to fix here: deploy.")
})

// ---- failing checks

test("failing checks go to the worker once all have finished, once per head commit, Jacob's approval standing", async () => {
  const b = board()
  b.gh.logs["42"] = "test\tRun bun test\nFAIL retry.test.ts > retries three times\nexpected 3, got 2"
  b.gh.pr = node({ checks: [check("test", "FAILURE"), check("lint", null, 43)] })
  await b.look()
  expect(b.sent).toHaveLength(0) // lint is still running
  expect(b.labels.status).toBe("review")

  b.gh.pr = node({ checks: [check("test", "FAILURE"), check("lint", "SUCCESS", 43)] })
  await b.look()
  expect(b.labels).toMatchObject({ status: "progress", "pr.ci": head, approved: "jacob", "approved.fails": "1", pr: "14", "pr.state": "ready", "pr.head": head })
  expect(b.labels.review).toBeUndefined()
  expect(b.labels["turn.at"]).toBeDefined()
  expect(b.sent).toHaveLength(1)
  expect(b.sent[0]).toContain(`The checks on your pull request for DEV-9 (PR #14) failed on ${head.slice(0, 7)}: test.`)
  expect(b.sent[0]).toContain("expected 3, got 2")
  expect(b.sent[0]).toContain("in new commits on top")
  expect(b.sent[0]).toContain("is pushed to the same pull request (Jacob's approval stands)")
  expect(b.sent[0]).toContain("Never write the board") // the team's rule, since it asks for commits
  const note = b.prEvents().at(-1)!
  expect(note.key).toBe(`ci:9:${head}`)
  expect(note.labels).toMatchObject({ kind: "pr", event: "checks", pr: "14", url: PR_URL })
  expect(note.text).toContain("once the reviewer passes the fix, it's pushed to the same pull request without asking you again")
  expect(toItem(reply("e", note.text, note.labels))).toMatchObject({ icon: "✕", line: `PR #14: checks failed on ${head.slice(0, 7)}: test: to its agent` })

  // The same failure re-run on the same head, with the issue back at its PR (its fix had nothing to
  // push): not sent twice.
  b.store.relabel("9", { status: "review", review: "pr", "turn.at": undefined })
  b.gh.pr = node({ checks: [{ ...check("test", "FAILURE", 45), startedAt: "2026-12-15T11:00:00Z" }, check("lint", "SUCCESS", 43)] })
  await b.look()
  expect(b.sent).toHaveLength(1)
  expect(b.labels.status).toBe("review")
}, GIT_TIMEOUT)

test("a check that isn't required is shown, not sent; without required checks every check counts", async () => {
  const b = board()
  b.gh.required = ["test"]
  b.gh.pr = node({ checks: [check("test", "SUCCESS"), check("preview", "FAILURE", 44)] })
  await b.look()
  expect(b.sent).toHaveLength(0)
  expect(b.labels.status).toBe("review")
  // With test failing too, only test is the worker's: preview is named as not required.
  b.gh.logs["42"] = "the test log"
  b.gh.logs["44"] = "the preview log"
  b.gh.pr = node({ checks: [check("test", "FAILURE"), check("preview", "FAILURE", 44)] })
  await b.look()
  expect(b.sent).toHaveLength(1)
  expect(b.sent[0]).toContain("the test log")
  expect(b.sent[0]).not.toContain("the preview log")
  expect(b.sent[0]).toContain("Also failing, but not required, so not yours to fix here: preview.")
  expect(b.gh.calls.filter((a) => a[0] === "run").map((a) => a[2])).toEqual(["42"])
}, GIT_TIMEOUT)

test("failing checks while the worker has it, or in Jacob's review, wait: sent once the PR has it again", async () => {
  const b = board({ status: "progress", review: undefined })
  b.gh.pr = node({ checks: [check("test", "FAILURE")] })
  await b.look()
  expect(b.sent).toHaveLength(0)
  b.store.relabel("9", { status: "review", review: "you" })
  await b.look()
  expect(b.sent).toHaveLength(0)
  b.store.relabel("9", { review: "pr" })
  await b.look()
  expect(b.sent).toHaveLength(1)
}, GIT_TIMEOUT)

// ---- conflicts

test("a conflict with main is rebased onto origin/main and pushed with the lease; behind but clean isn't touched", async () => {
  const b = board()
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  await b.look()
  expect(git(origin, "rev-parse", BRANCH)).toBe(head) // behind, but GitHub doesn't need it updated

  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  const now = git(origin, "rev-parse", BRANCH)
  expect(now).not.toBe(head)
  expect(git(origin, "log", "--format=%s", "-3", BRANCH).split("\n")).toEqual(["Retry the fetch", "b", "a"])
  expect(git(wt, "rev-parse", "HEAD")).toBe(now)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": now })
  expect(b.labels["pr.push"]).toBeUndefined()
  const ev = b.prEvents().at(-1)!
  expect(ev.key).toBe(`pr:9:14:updated:${now}`)
  expect(toItem(reply("e", ev.text, ev.labels))).toMatchObject({ icon: "◇", line: "PR #14 rebased onto main and pushed" })
  expect(b.sent).toHaveLength(0)
}, GIT_TIMEOUT)

test("behind a main that must be up to date, with pr.update=merge: main merged in and pushed, no force", async () => {
  const b = board({}, fakeGh(), undefined, { "pr.update": "merge" })
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeStateStatus: "BEHIND" })
  await b.look()
  const now = git(origin, "rev-parse", BRANCH)
  expect(git(origin, "rev-list", "--parents", "-n", "1", BRANCH).split(" ")).toHaveLength(3) // a merge commit
  expect(git(origin, "merge-base", "--is-ancestor", head, BRANCH)).toBe("") // nothing rewritten
  expect(b.labels["pr.head"]).toBe(now)
  const ev = b.prEvents().at(-1)!
  expect(toItem(reply("e", ev.text, ev.labels))).toMatchObject({ line: "PR #14 main merged in and pushed" })
}, GIT_TIMEOUT)

test("a conflict that doesn't rebase cleanly goes to the worker as a conflicted landing, told to update the project's way", async () => {
  const b = board({}, fakeGh(), undefined, { "pr.update": "merge" })
  commit(other, "retry", "theirs()\n", "A retry of their own")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  expect(git(origin, "rev-parse", BRANCH)).toBe(head) // nothing pushed
  expect(git(wt, "rev-parse", "HEAD")).toBe(head) // the merge undone
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob" })
  expect(b.sent.at(-1)).toContain("Your pull request for DEV-9 (PR #14) couldn't be updated")
  expect(b.sent.at(-1)).toContain("conflicts in retry")
  expect(b.sent.at(-1)).toContain("git merge origin/main")
  expect(b.prEvents().at(-1)!.labels).toMatchObject({ event: "failed", pr: "14" })
}, GIT_TIMEOUT)

// ---- someone else's push

test("someone else's push is never pushed over: fetched when the worker is idle, the worker told, a Needs-you row", async () => {
  const b = board({ "turn.at": new Date().toISOString() })
  git(other, "fetch", "-q", "origin", BRANCH)
  git(other, "checkout", "-q", BRANCH)
  commit(other, "tweak", "tweak\n", "Sam's tweak")
  git(other, "push", "-q", "origin", BRANCH)
  const theirs = git(other, "rev-parse", "HEAD")
  b.gh.pr = node({ sha: theirs, by: "sam", mergeable: "CONFLICTING" })
  await b.look()
  expect(b.sent).toHaveLength(0) // its worker is mid-turn: once it's idle
  expect(b.labels["pr.head"]).toBe(head)

  b.store.relabel("9", { "turn.at": undefined })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(theirs) // fast-forwarded: nothing of its own lost
  expect(git(origin, "rev-parse", BRANCH)).toBe(theirs) // nothing pushed over it, nor rebased
  expect(b.labels).toMatchObject({ "pr.head": theirs, "pr.theirs": "sam", waiting: "you", status: "review", review: "pr" })
  expect(b.sent).toHaveLength(1)
  expect(b.sent[0]).toContain(`sam pushed to ${BRANCH}, the branch of your pull request (PR #14)`)
  expect(b.sent[0]).toContain("don't push")
  const ev = b.prEvents().at(-1)!
  expect(ev.key).toBe(`pr:9:14:theirs:${theirs}`)
  expect(toItem(reply("e", ev.text, ev.labels))).toMatchObject({ icon: "●", line: "sam pushed to PR #14: its agent has it" })
  expect(needsYou([b.store.issue("9")]).map((r) => [r.kind, r.msg])).toEqual([["pr", "sam pushed to PR #14: its agent has it"]])
}, GIT_TIMEOUT)

test("someone else's push over work of the worker's own is only fetched; a fix without their commits isn't pushed", async () => {
  const b = board()
  git(other, "fetch", "-q", "origin", BRANCH)
  git(other, "checkout", "-q", BRANCH)
  commit(other, "tweak", "tweak\n", "Sam's tweak")
  git(other, "push", "-q", "origin", BRANCH)
  const theirs = git(other, "rev-parse", "HEAD")
  commit(wt, "fix", "fix\n", "A fix of its own")
  const mine = git(wt, "rev-parse", "HEAD")
  b.gh.pr = node({ sha: theirs, by: "sam" })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(mine) // left as it was
  expect(git(repo, "rev-parse", `origin/${BRANCH}`)).toBe(theirs)
  expect(b.sent[0]).toContain(`git rebase origin/${BRANCH}`)

  // Its fix, approved by Jacob, without their commits: not pushed, back to the worker to rebase.
  b.store.relabel("9", { review: "you", waiting: "you", "turn.at": undefined })
  await b.runner.tick()
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(theirs)
  expect(b.labels.status).toBe("progress")
  expect(b.sent.at(-1)).toContain("doesn't have the commits someone else pushed to it")
  expect(b.sent.at(-1)).toContain(`git rebase origin/${BRANCH}`)
}, GIT_TIMEOUT)

// ---- the worker's fix

test("the worker's fix, passed by the reviewer with Jacob's approval standing, is pushed to the same PR and back to it", async () => {
  const b = board({ status: "review", review: "agent", approved: "jacob", "approved.at": "2026-12-15T09:00:00Z", "approved.fails": "1", "pr.ci": head })
  commit(wt, "fix", "fix\n", "Count the retries from one")
  const fix = git(wt, "rev-parse", "HEAD")
  await b.runner.tick()
  await onward((b.runner as any).c, b.store.issue("9"), "agent")
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(fix)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": fix, "pr.state": "ready", "approved.fails": "1" })
  expect(b.labels.approved).toBeUndefined()
  expect(b.labels.merge).toBeUndefined()
  const ev = b.prEvents().at(-1)!
  expect(ev.key).toBe(`pr:9:14:pushed:${fix}`)
  expect(ev.text).toContain("Your approval from")
  expect(toItem(reply("e", ev.text, ev.labels))).toMatchObject({ icon: "◇", line: "fix pushed to PR #14 · 2 commits" })
}, GIT_TIMEOUT)

test("without his approval standing it waits in his review, and his `a` pushes it", async () => {
  const b = board({ status: "review", review: "you", waiting: "you" })
  await b.runner.tick()
  commit(wt, "fix", "fix\n", "Count the retries from one")
  const fix = git(wt, "rev-parse", "HEAD")
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(fix)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": fix })
  expect(b.labels.waiting).toBeUndefined()
  expect(b.prEvents().at(-1)!.text).toContain("**Approved: pushed to PR #14**")
}, GIT_TIMEOUT)

test("his `a` on a fix whose repo isn't there is refused, his review, without the review.due it waited with (DEV-13870)", async () => {
  const b = board({ status: "review", review: "agent", "review.due": "2026-12-01T10:00:00.000Z", repo: "gone" })
  commit(wt, "fix", "fix\n", "Count the retries from one")
  await expect(b.runner.approve(b.store.issue("9"), repo)).rejects.toThrow("the config has no repo `gone`")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["review.due"]).toBeUndefined()
}, GIT_TIMEOUT)

test("a fix whose lease is refused (someone pushed meanwhile) is never forced: Jacob's review, origin as they left it", async () => {
  const b = board({ status: "review", review: "you", waiting: "you" })
  git(other, "fetch", "-q", "origin", BRANCH)
  git(other, "checkout", "-q", BRANCH)
  commit(other, "tweak", "tweak\n", "Sam's tweak")
  git(other, "push", "-q", "origin", BRANCH)
  const theirs = git(other, "rev-parse", "HEAD")
  commit(wt, "fix", "fix\n", "Count the retries from one")
  await b.runner.tick()
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(theirs)
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you", "pr.head": head })
  const ev = b.prEvents().at(-1)!
  expect(ev.labels).toMatchObject({ event: "failed", pr: "14" })
  expect(ev.text).toContain("someone else pushed to it")
  expect(ev.text).toContain("It stays in your review")
}, GIT_TIMEOUT)

test("a push a stop kept from its label is taken as the runner's own, not someone else's", async () => {
  const b = board()
  commit(wt, "fix", "fix\n", "Count the retries from one")
  const fix = git(wt, "rev-parse", "HEAD")
  git(wt, "push", "-q", "origin", BRANCH)
  b.store.relabel("9", { "pr.push": fix })
  b.gh.pr = node({ sha: fix, by: "t" })
  await b.look()
  expect(b.labels["pr.head"]).toBe(fix)
  expect(b.labels["pr.push"]).toBeUndefined()
  expect(b.labels["pr.theirs"]).toBeUndefined()
  expect(b.sent).toHaveLength(0)
}, GIT_TIMEOUT)

// ---- review 1

test("a stale read after the runner's own push isn't taken for someone else's: origin is asked first", async () => {
  // After a fix: GitHub still names the PR's old head.
  const b = board({ status: "review", review: "you", waiting: "you" })
  commit(wt, "fix", "fix\n", "Count the retries from one")
  const fix = git(wt, "rev-parse", "HEAD")
  await b.runner.tick()
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(b.labels["pr.head"]).toBe(fix)
  b.gh.pr = node({ sha: head }) // stale
  await b.look()
  expect(b.labels).toMatchObject({ "pr.head": fix, status: "review", review: "pr" })
  expect(b.labels["pr.theirs"]).toBeUndefined()
  expect(b.prEvents().some((e) => e.labels?.event === "theirs")).toBe(false)
  expect(b.sent).toHaveLength(0)

  // After an update: the same.
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ sha: fix, mergeable: "CONFLICTING" })
  await b.look()
  const updated = git(origin, "rev-parse", BRANCH)
  expect(b.labels["pr.head"]).toBe(updated)
  b.gh.pr = node({ sha: fix, mergeable: "CONFLICTING" }) // stale: GitHub hasn't caught up
  await b.look()
  expect(b.labels["pr.head"]).toBe(updated)
  expect(b.labels["pr.theirs"]).toBeUndefined()
  expect(git(origin, "rev-parse", BRANCH)).toBe(updated)
  expect(b.sent).toHaveLength(0)
}, GIT_TIMEOUT)

test("his `a` with nothing new gives it back to its PR, which tries again: after the fourth checks failure", async () => {
  const b = board({ "approved.fails": "3", approved: "jacob", "approved.at": "2026-12-15T09:00:00Z" })
  b.gh.pr = node({ checks: [check("test", "FAILURE")] })
  await b.look()
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you", "pr.ci": head }) // too often: his
  expect(b.sent).toHaveLength(0)

  // The check passes on a re-run; his `a` hands it back to the PR.
  b.gh.pr = node({ checks: [{ ...check("test", "SUCCESS", 45), startedAt: "2026-12-15T11:00:00Z" }] })
  await b.runner.tick()
  await b.runner.approve(b.store.issue("9"), repo)
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })
  expect(b.labels.waiting).toBeUndefined()
  expect(b.labels["pr.ci"]).toBeUndefined()
  expect(b.labels["approved.fails"]).toBeUndefined()
  const ev = b.prEvents().at(-1)!
  expect(toItem(reply("e", ev.text, ev.labels))).toMatchObject({ line: "back with PR #14: nothing new to push" })
  await b.look()
  expect(b.sent).toHaveLength(0)
  // At its PR already, `a` has nothing to do.
  await expect(b.runner.approve(b.store.issue("9"), repo)).rejects.toThrow("its PR #14 is open already, with nothing new to push")
}, GIT_TIMEOUT)

test("origin unreachable during an update waits for the next read: not Jacob's, and the branch as the PR has it", async () => {
  const b = board()
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  const away = `${origin}.away`
  execFileSync("mv", [origin, away])
  await b.look()
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": head })
  expect(b.labels.waiting).toBeUndefined()
  expect(b.labels["pr.updating"]).toBeUndefined()
  expect(git(wt, "rev-parse", "HEAD")).toBe(head)
  execFileSync("mv", [away, origin])
  await b.look()
  expect(git(origin, "log", "--format=%s", "-2", BRANCH).split("\n")).toEqual(["Retry the fetch", "b"])
}, GIT_TIMEOUT)

test("an update a stop cut off between its rebase and its push is undone, then done afresh", async () => {
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  // What the stopped runner left: the branch rebased here, never pushed, and what it made recorded.
  git(wt, "fetch", "-q", "origin")
  git(wt, "rebase", "-q", "origin/main")
  const made = git(wt, "rev-parse", "HEAD")
  expect(made).not.toBe(head)
  const b = board({ "pr.updating": `${head} ${made}` })
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  const now = git(origin, "rev-parse", BRANCH)
  expect(now).not.toBe(head)
  expect(git(origin, "log", "--format=%s", "-3", BRANCH).split("\n")).toEqual(["Retry the fetch", "b", "a"])
  expect(b.labels["pr.head"]).toBe(now)
  expect(b.labels["pr.updating"]).toBeUndefined()
}, GIT_TIMEOUT)

test("an update waits while its worker is in a turn, and checks again once its turn in the queue comes", async () => {
  const b = board({ "turn.at": new Date().toISOString() })
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(head) // not rebased under it
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)

  // Its turn ends; a new one opens after the update is queued and before it runs: nothing done.
  b.store.relabel("9", { "turn.at": undefined })
  const c = (b.runner as any).c
  c.landings.set(repo, Promise.resolve().then(() => b.store.relabel("9", { "turn.at": new Date().toISOString() })))
  // The turn opens after the update is queued and before it runs: re-checked after the queue.
  await b.look()
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(git(wt, "rev-parse", "HEAD")).toBe(head)
  expect(b.labels["pr.updating"]).toBeUndefined()
}, GIT_TIMEOUT)

test("a turn that begins while an update tests: nothing pushed, nothing reset under it; once it's over the update is undone and done afresh", async () => {
  const b = board({}, fakeGh(), undefined, { test: "sleep 1" })
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  const looking = b.look()
  for (let i = 0; i < 500 && !b.labels["pr.updating"]?.includes(" "); i++) await Bun.sleep(10)
  const made = b.labels["pr.updating"]!.split(" ")[1]!
  b.store.relabel("9", { "turn.at": new Date().toISOString() }) // Jacob wrote to its worker
  await looking
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(git(wt, "rev-parse", "HEAD")).toBe(made) // left as it is under the turn
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": head, "pr.updating": `${head} ${made}` })
  b.store.relabel("9", { "turn.at": undefined }) // its turn is over, nothing committed
  await b.look()
  const now = git(origin, "rev-parse", BRANCH)
  expect(git(origin, "log", "--format=%s", "-3", BRANCH).split("\n")).toEqual(["Retry the fetch", "b", "a"])
  expect(b.labels["pr.head"]).toBe(now)
  expect(b.labels["pr.updating"]).toBeUndefined()
}, GIT_TIMEOUT)

// ---- review 2

/** The branch rebased onto a moved main here, as an update of the runner's leaves it: what it made. */
function rebasedHere(): string {
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  git(wt, "fetch", "-q", "origin")
  git(wt, "rebase", "-q", "origin/main")
  return git(wt, "rev-parse", "HEAD")
}

test("after a stop, a commit of the worker's on top of the runner's update is never undone: Jacob's, the branch as it is", async () => {
  const made = rebasedHere()
  commit(wt, "more", "more\n", "The worker's commit")
  const mine = git(wt, "rev-parse", "HEAD")
  const b = board({ "pr.updating": `${head} ${made}` })
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(mine)
  expect(git(origin, "rev-parse", BRANCH)).toBe(head) // nothing pushed
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["pr.updating"]).toBeUndefined()
  expect(b.prEvents().at(-1)!.text).toContain("branch has work that isn't on the PR")
  // His `a` pushes it as it is, with the lease.
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(git(origin, "rev-parse", BRANCH)).toBe(mine)
}, GIT_TIMEOUT)

test("an undo uncommitted changes refuse waits, and a commit made since is never undone", async () => {
  const made = rebasedHere()
  writeFileSync(join(wt, "b"), "the worker's edit of b\n") // b is the update's: in the way of putting it back
  const b = board({ "pr.updating": `${head} ${made}` })
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(made) // refused: left as it is
  expect(b.labels["pr.updating"]).toBe(`${head} ${made}`)
  expect(b.labels.review).toBe("pr")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "The worker's commit")
  const mine = git(wt, "rev-parse", "HEAD")
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(mine)
  expect(b.labels).toMatchObject({ review: "you", waiting: "you" })
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
}, GIT_TIMEOUT)

test("a commit the worker makes while an update tests is never undone: settled once its turn is over, Jacob's", async () => {
  const b = board({}, fakeGh(), undefined, { test: "sleep 1" })
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  const looking = b.look()
  for (let i = 0; i < 500 && !b.labels["pr.updating"]?.includes(" "); i++) await Bun.sleep(10)
  const made = b.labels["pr.updating"]!.split(" ")[1]!
  b.store.relabel("9", { "turn.at": new Date().toISOString() }) // Jacob wrote to its worker
  commit(wt, "more", "more\n", "The worker's commit")
  const mine = git(wt, "rev-parse", "HEAD")
  await looking
  await b.runner.landed()
  expect(git(wt, "rev-parse", "HEAD")).toBe(mine) // not reset under its turn
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(b.labels["pr.updating"]).toBe(`${head} ${made}`)
  b.store.relabel("9", { "turn.at": undefined }) // its turn is over
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(mine)
  expect(b.labels).toMatchObject({ review: "you", waiting: "you" })
  expect(b.labels["pr.updating"]).toBeUndefined()
}, GIT_TIMEOUT)

test("the runner's own rebase still under way after a stop is aborted, and the update done afresh", async () => {
  commit(other, "retry", "theirs()\n", "A retry of their own") // conflicts with the branch
  git(other, "push", "-q", "origin", "main")
  git(wt, "fetch", "-q", "origin")
  try {
    execFileSync("git", ["-c", "core.editor=true", "rebase", "origin/main"], { cwd: wt, env: { ...env, GIT_REFLOG_ACTION: "board-update" }, stdio: "ignore" })
  } catch {} // stopped at the conflict: what a stop mid-rebase leaves
  const b = board({ "pr.updating": head })
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  await b.look()
  expect(git(wt, "rev-parse", "HEAD")).toBe(head) // aborted, then tried again, conflicting, and undone
  expect(b.labels).toMatchObject({ status: "progress" })
  expect(b.sent.at(-1)).toContain("couldn't be updated")
}, GIT_TIMEOUT)

for (const state of ["ready", "draft"] as const)
  test(`a fix's push to a ${state} PR cut off by a stop is Jacob's review, saying so, and his \`a\` pushes it`, async () => {
    const b = board({ "pr.state": state, merge: "running", "merge.at": "2026-12-15T11:00:00Z", approved: "jacob", "approved.at": "2026-12-15T09:00:00Z" })
    b.gh.pr = { ...node(), isDraft: state === "draft" }
    commit(wt, "fix", "fix\n", "Count the retries from one")
    const fix = git(wt, "rev-parse", "HEAD")
    await b.look()
    expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
    expect(b.labels.merge).toBeUndefined()
    expect(needsYou([b.store.issue("9")]).map((r) => r.kind)).toEqual(["review"])
    expect(b.store.posted.some((p) => p.text.includes("The push of its fix to PR #14 was cut off"))).toBe(true)
    await b.runner.approve(b.store.issue("9"), repo)
    await b.runner.landed()
    expect(git(origin, "rev-parse", BRANCH)).toBe(fix)
    expect(b.labels).toMatchObject({ review: "pr", "pr.head": fix, "pr.state": state })
  }, GIT_TIMEOUT)

// ---- review 3

/** An update started on a conflict, run to the point its tests are running (pr.updating names what it
 *  made), with `test` as the project's tests. */
async function updateTesting(test: string) {
  const b = board({}, fakeGh(), undefined, { test })
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ mergeable: "CONFLICTING" })
  const looking = b.look()
  for (let i = 0; i < 500 && !b.labels["pr.updating"]?.includes(" "); i++) await Bun.sleep(10)
  return { b, looking }
}

const moves = {
  "his x": { status: "progress", review: undefined, "turn.at": "2026-12-16T15:00:00Z", waiting: undefined },
  "a message to its worker": { "turn.at": "2026-12-16T15:00:00Z" },
  "a cancel": { status: "canceled" },
} as const

for (const [move, labels] of Object.entries(moves))
  test(`an update whose tests fail after ${move} writes no approval, moves nothing and tells nobody`, async () => {
    const { b, looking } = await updateTesting("sleep 1; exit 1")
    b.store.relabel("9", labels)
    const before = { ...b.labels }
    const sentBefore = b.sent.length
    const postedBefore = b.store.posted.length
    await looking
    await b.runner.landed()
    expect(b.labels.approved).toBeUndefined()
    expect(b.labels.status).toBe(before.status)
    expect(b.labels.review).toBe(before.review)
    expect(b.labels["turn.at"]).toBe(before["turn.at"])
    expect(b.sent.length).toBe(sentBefore)
    expect(b.store.posted.length).toBe(postedBefore)
    expect(git(origin, "rev-parse", BRANCH)).toBe(head)
    if (move === "a cancel") {
      expect(git(wt, "rev-parse", "HEAD")).toBe(head) // no turn: the update undone
      expect(b.labels["pr.updating"]).toBeUndefined()
    }
  }, GIT_TIMEOUT)

for (const [move, labels] of [
  ["handed off to the reviewer", { review: "agent" }],
  ["canceled", { status: "canceled" }],
] as const)
  test(`a worker's commit on an update not pushed, the issue ${move}: its status, review and branch are left alone`, async () => {
    const { b, looking } = await updateTesting("sleep 1")
    b.store.relabel("9", labels)
    commit(wt, "more", "more\n", "The worker's commit")
    const mine = git(wt, "rev-parse", "HEAD")
    const postedBefore = b.store.posted.length
    await looking
    await b.runner.landed()
    expect(git(wt, "rev-parse", "HEAD")).toBe(mine)
    expect(git(origin, "rev-parse", BRANCH)).toBe(head)
    expect(b.labels).toMatchObject({ ...labels })
    expect(b.labels.status).toBe(labels.status ?? "review")
    expect(b.labels.review).toBe(labels.review ?? "pr")
    expect(b.labels.waiting).toBeUndefined()
    expect(b.store.posted.length).toBe(postedBefore)
  }, GIT_TIMEOUT)
