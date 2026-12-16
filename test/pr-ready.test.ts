// `a` on a draft pull request (DEV-12700; DEV-12564's proposal, "The draft is Jacob's"): the screen
// queues a request, never an approval; the runner runs `gh pr ready` and reads the repo again at once,
// and its poll says the move as for one marked ready on GitHub. A failure goes in the thread and the
// PR stays his draft; one that isn't a draft any more is let be. A git repo whose origin names a
// GitHub repo (nothing is pushed); the board, Rex and gh faked.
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
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { toItem } from "../src/events"
import {
  type GhRun,
  GitHub,
} from "../src/github"
import {
  hisReview,
  needsYou,
} from "../src/model"
import { PR_POLL } from "../src/pr-state"
import {
  done,
  pending,
  takeAnswer,
} from "../src/requests"
import { Runner } from "../src/runner"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-ready-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, state: string, root: string
const PR_URL = "https://github.com/acme/app/pull/14"

beforeEach(() => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "app")
  state = join(dir, "state")
  root = join(dir, "wt")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } })
  execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/app.git"], { cwd: repo })
  for (const q of pending()) done(q)
})

/** PR #14 as the tracked query gives it: a draft, or (once gh pr ready ran) ready, marked by hjaykl. */
const node = (draft: boolean) => ({
  number: 14, url: PR_URL, title: "ENG-482 Add a retry", body: "", state: "OPEN", isDraft: draft, headRefName: "eng-482-add-a-retry", headRefOid: "abc", baseRefName: "main", mergeable: "MERGEABLE",
  updatedAt: "2026-12-16T10:00:00Z", author: { login: "hjaykl" }, mergedBy: null, latestReviews: { nodes: [] }, commits: { nodes: [] }, comments: { nodes: [] }, reviews: { nodes: [] },
  timelineItems: { nodes: draft ? [] : [{ __typename: "ReadyForReviewEvent", id: "RFR_1", actor: { login: "hjaykl" }, createdAt: "2026-12-16T10:05:00Z" }] }, allCommits: { totalCount: 3 },
})

/** A gh whose PR #14 is a draft until `pr ready` runs (or fails with `fail`, or waits for `hold`);
 *  `calls` are its args. */
function fakeGh() {
  const g = { draft: true, fail: null as string | null, hold: null as Promise<void> | null, calls: [] as string[][] }
  const run: GhRun = async (args) => {
    g.calls.push(args)
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "pr" && args[1] === "ready") {
      if (g.hold) await g.hold
      if (g.fail) return { code: 1, stdout: "", stderr: g.fail }
      g.draft = false
      return { code: 0, stdout: "", stderr: "✓ Pull request acme/app#14 is marked as \"ready for review\"" }
    }
    if (args[0] === "api" && args[1] === "graphql") return { code: 0, stdout: JSON.stringify({ data: { repository: { p14: node(g.draft) } } }), stderr: "" }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run, readies: () => g.calls.filter((a) => a[0] === "pr" && a[1] === "ready") })
}

/** DEV-9 at review=pr with its draft PR #14, and a runner over it (`store`: a board a runner before
 *  it left, as after a restart). */
function board(extra: Labels = {}, gh = fakeGh(), had?: FakeStore) {
  const store =
    had ??
    new FakeStore([
      project("1", "p", { test: "none", prs: "on" }),
      task("9", { project: "p", status: "review", review: "pr", agent: "claude", "rex.block": "block:w", branch: "eng-482-add-a-retry", pr: "14", "pr.state": "draft", "pr.head": "abc", ...extra }, { text: "Add a retry" }),
    ])
  const rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async () => "",
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async () => {},
    github: new GitHub(gh.run),
    waits: [],
  })
  const watcher = new Watcher(store)
  watcher.see(rows)
  let t = Date.parse("2026-12-16T12:00:00Z")
  const c = (runner as any).c
  const fails: string[] = []
  const fail = c.fail.bind(c)
  c.fail = (m: string) => (fails.push(m), fail(m))
  return {
    store, runner, gh, actions: new Actions(store, watcher), watcher, fails,
    prEvents: () => store.posted.filter((p) => p.labels?.kind === "pr"),
    /** Jacob's `a` as the runner gets it, and its gh settled. */
    async ready(id = "r1") {
      await runner.handle({ kind: "prReady", issue: "9", id })
      await runner.readied()
    },
    /** A look `after` ms later (none by default: not the poll's usual turn), its reads settled. The
     *  first waits for GitHub's start check to find the repo. */
    async look(after = 0) {
      t += after
      if (!c.ghRepos.size) {
        await runner.look(rows, t)
        for (let i = 0; i < 500 && !c.ghRepos.size; i++) await Bun.sleep(10)
      }
      await runner.look(rows, t)
      await runner.polled()
      await runner.readied()
    },
  }
}

test("a on a draft queues the runner's prReady, not an approval: nothing is posted, nothing to land", async () => {
  const b = board()
  const issue = b.store.issue("9")
  expect(hisReview(issue)).toBe(true) // his review: writing asks the worker, x asks for changes
  expect(await b.actions.approve(issue, repo)).toBe(true)
  expect(pending().map((q) => q.req)).toMatchObject([{ kind: "prReady", issue: "9" }])
  expect(b.store.posted).toEqual([]) // no ✓ you approved: the PR's own event is the record

  // Ready, or closed, it isn't his draft: nothing queued.
  for (const q of pending()) done(q)
  const ready = board({ "pr.state": "ready" })
  expect(hisReview(ready.store.issue("9"))).toBe(false)
  expect(ready.actions.markReady(ready.store.issue("9"))).toBe(false)
  expect(pending()).toEqual([])
})

test("the runner runs gh pr ready, then reads at once: the poll says it, naming who, and it's the team's", async () => {
  const b = board()
  await b.look(PR_POLL.every + 1) // the start check, and the usual read: still a draft
  expect(b.prEvents()).toEqual([])
  await b.ready()
  expect(b.gh.readies()).toEqual([["pr", "ready", "14", "--repo", "acme/app"]])
  expect(b.store.labels("9")["pr.ready"]).toBeUndefined() // gh answered
  await b.look(1) // not a minute later: pollSoon made the repo due now
  expect(b.store.labels("9")["pr.state"]).toBe("ready")
  const ready = b.prEvents().at(-1)!
  expect(toItem(reply("e", ready.text, ready.labels))).toMatchObject({ icon: "◇", line: "PR #14 marked ready for review by hjaykl: the team's" })
  expect(needsYou([b.store.issue("9")])).toEqual([])

  // Asked again (a restart before its request was deleted): it isn't a draft now, so gh isn't run.
  await b.ready("r2")
  expect(b.gh.readies()).toHaveLength(1)
}, GIT_TIMEOUT)

test("a look doesn't wait for gh; a restart while it runs does it again from the label", async () => {
  const gh = fakeGh()
  let release = () => {}
  gh.hold = new Promise<void>((r) => (release = r))
  const b = board({}, gh)
  await b.runner.handle({ kind: "prReady", issue: "9", id: "r1" }) // returns with gh still running
  expect(b.store.labels("9")["pr.ready"]).toBe("r1")
  for (let i = 0; i < 500 && !b.gh.readies().length; i++) await Bun.sleep(10) // its origin read, then gh
  expect(b.gh.readies()).toHaveLength(1)
  expect(b.runner.idle()).toBe(false) // no move to a new version under it

  // The runner stops here; the next one finds pr.ready with nothing on it, and runs it.
  gh.hold = null
  const again = board({}, gh, b.store)
  await again.look()
  expect(gh.readies()).toHaveLength(2)
  expect(again.store.labels("9")["pr.ready"]).toBeUndefined()
  release()
  await b.runner.readied()
}, GIT_TIMEOUT)

test("each failure goes in the thread with its own reason, and the runner's tab: the PR stays his draft", async () => {
  const b = board()
  b.gh.fail = "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)"
  await b.ready("r1")
  expect(b.fails).toEqual(["couldn't mark DEV-9's PR #14 ready for review: Resource not accessible by integration (markPullRequestReadyForReview)"])
  const note = b.store.posted.at(-1)!
  expect(note.text).toStartWith("**Couldn't mark PR #14 ready for review**: Resource not accessible")
  expect(note.text).toContain("`a` tries again, or mark it ready on GitHub")
  expect(b.store.labels("9")).toMatchObject({ "pr.state": "draft", review: "pr" })
  expect(b.store.labels("9")["pr.ready"]).toBeUndefined()
  expect(needsYou([b.store.issue("9")]).map((r) => r.msg)).toEqual(["draft PR #14: mark it ready"])

  // a again, failing for another reason: said again, with that reason.
  b.gh.fail = "HTTP 502: Bad Gateway"
  await b.ready("r2")
  const notes = b.store.posted.filter((p) => p.text.startsWith("**Couldn't mark PR #14"))
  expect(notes.map((p) => p.text.split("\n")[0])).toEqual(["**Couldn't mark PR #14 ready for review**: Resource not accessible by integration (markPullRequestReadyForReview)", "**Couldn't mark PR #14 ready for review**: HTTP 502: Bad Gateway"])
})

test("handed off again with nothing new after a question on a draft, it stays his draft", async () => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "start"], { cwd: repo, env })
  execFileSync("git", ["branch", "eng-482-add-a-retry"], { cwd: repo, env })
  // Opening the PR rebased the branch: its tip is what was pushed (pr.head), not what was reviewed.
  const pushed = execFileSync("git", ["rev-parse", "eng-482-add-a-retry"], { cwd: repo, encoding: "utf8" }).trim()
  const b = board({ "pr.head": pushed, "review.head": "0000000000000000000000000000000000000000" })
  await b.runner.handle({ kind: "ready", issue: "9", block: "block:w", text: "Answered: the retry backs off.", id: "h1" })
  // Not a new hand-off: no review started (here it would fail for want of origin/main, and wait for him).
  expect(takeAnswer("h1", state)).toEqual({ ok: true, text: "nothing changed since its review, so it stays his draft pull request, with your summary on its thread" })
  expect(b.store.labels("9")).toMatchObject({ status: "review", review: "pr", "pr.state": "draft" })
  expect(b.store.labels("9").waiting).toBeUndefined()
  expect(b.store.posted.at(-1)!.labels).toMatchObject({ kind: "summary" })
  expect(needsYou([b.store.issue("9")]).map((r) => r.msg)).toEqual(["draft PR #14: mark it ready"])
}, GIT_TIMEOUT)
