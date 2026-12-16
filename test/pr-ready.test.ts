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

/** A gh whose PR #14 is a draft until `pr ready` runs (or fails with `fail`); `calls` are its args. */
function fakeGh() {
  const g = { draft: true, fail: null as string | null, calls: [] as string[][] }
  const run: GhRun = async (args) => {
    g.calls.push(args)
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "pr" && args[1] === "ready") {
      if (g.fail) return { code: 1, stdout: "", stderr: g.fail }
      g.draft = false
      return { code: 0, stdout: "", stderr: "✓ Pull request acme/app#14 is marked as \"ready for review\"" }
    }
    if (args[0] === "api" && args[1] === "graphql") return { code: 0, stdout: JSON.stringify({ data: { repository: { p14: node(g.draft) } } }), stderr: "" }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run, readies: () => g.calls.filter((a) => a[0] === "pr" && a[1] === "ready") })
}

/** DEV-9 at review=pr with its draft PR #14, and a runner over it. */
function board(extra: Labels = {}) {
  const gh = fakeGh()
  const store = new FakeStore([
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
  return {
    store, runner, gh, actions: new Actions(store, watcher), watcher,
    prEvents: () => store.posted.filter((p) => p.labels?.kind === "pr"),
    /** A look `after` ms later (none by default: not the poll's usual turn), its reads settled. The
     *  first waits for GitHub's start check to find the repo. */
    async look(after = 0) {
      t += after
      const c = (runner as any).c
      if (!c.ghRepos.size) {
        await runner.look(rows, t)
        for (let i = 0; i < 500 && !c.ghRepos.size; i++) await Bun.sleep(10)
      }
      await runner.look(rows, t)
      await runner.polled()
    },
  }
}

test("a on a draft queues the runner's prReady, not an approval: nothing is posted, nothing to land", async () => {
  const b = board()
  const issue = b.store.issue("9")
  expect(hisReview(issue)).toBe(true) // his review: writing asks the worker, x asks for changes
  expect(await b.actions.approve(issue, repo)).toBe(true)
  expect(pending().map((q) => q.req)).toEqual([{ kind: "prReady", issue: "9" }])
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
  await b.runner.handle({ kind: "prReady", issue: "9" })
  expect(b.gh.readies()).toEqual([["pr", "ready", "14", "--repo", "acme/app"]])
  await b.look(1) // not a minute later: pollSoon made the repo due now
  expect(b.store.labels("9")["pr.state"]).toBe("ready")
  const ready = b.prEvents().at(-1)!
  expect(toItem(reply("e", ready.text, ready.labels))).toMatchObject({ icon: "◇", line: "PR #14 marked ready for review by hjaykl: the team's" })
  expect(needsYou([b.store.issue("9")])).toEqual([])

  // Asked again (a restart before its request was deleted): it isn't a draft now, so gh isn't run.
  await b.runner.handle({ kind: "prReady", issue: "9" })
  expect(b.gh.readies()).toHaveLength(1)
}, GIT_TIMEOUT)

test("gh refusing goes in the thread and the runner's tab: the PR stays his draft", async () => {
  const b = board()
  b.gh.fail = "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)"
  const fails: string[] = []
  const c = (b.runner as any).c
  const fail = c.fail.bind(c)
  c.fail = (m: string) => (fails.push(m), fail(m))
  await b.runner.handle({ kind: "prReady", issue: "9" })
  expect(fails).toEqual(["couldn't mark DEV-9's PR #14 ready for review: Resource not accessible by integration (markPullRequestReadyForReview)"])
  const note = b.store.posted.at(-1)!
  expect(note.text).toStartWith("**Couldn't mark PR #14 ready for review**: Resource not accessible")
  expect(note.text).toContain("`a` tries again, or mark it ready on GitHub")
  expect(b.store.labels("9")).toMatchObject({ "pr.state": "draft", review: "pr" })
  expect(needsYou([b.store.issue("9")]).map((r) => r.msg)).toEqual(["draft PR #14: mark it ready"])
})
