// The runner's PR poll (DEV-12691): pr.state follows GitHub (draft ⇄ ready, an event naming who),
// merged is Done with the usual clear-up and main caught up in the main checkout, closed is Jacob's
// with nothing moved, UNKNOWN is asked again sooner, every event once across a restart, and GitHub's
// SSO 403 or rate limit said once. Real git with a real remote in a temporary folder (named as a
// GitHub URL by insteadOf, so gh's repo is read from it); the board, Rex and gh faked.
import {
  afterAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { toItem } from "../src/events"
import {
  type GhRun,
  GitHub,
  movesOf,
  prOf,
} from "../src/github"
import { needsYou } from "../src/model"
import {
  nextPoll,
  PR_POLL,
  prChange,
} from "../src/pr-state"
import { Runner } from "../src/runner"
import { pollSoon } from "../src/runner/pr-poll"
import { Watcher } from "../src/watch"
import { ensure } from "../src/worktrees"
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
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-poll-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string, origin: string, other: string
const BRANCH = "eng-482-add-a-retry"
const URL = "git@github.com:acme/app.git"
const PR_URL = "https://github.com/acme/app/pull/14"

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
  wt = (await ensure(repo, BRANCH, null, root))!.path
  commit(wt, "retry", "retry()\n", "Retry the fetch")
  git(dir, "clone", "-q", origin, other)
})

/** PR #14 as the tracked query gives it: a draft, nothing moved yet. */
const node = (o: object = {}) => ({
  number: 14, url: PR_URL, title: "ENG-482 Add a retry", body: "", state: "OPEN", isDraft: true, headRefName: BRANCH, headRefOid: "abc", baseRefName: "main", mergeable: "MERGEABLE",
  updatedAt: "2026-12-15T10:00:00Z", author: { login: "hjaykl" }, mergedBy: null, latestReviews: { nodes: [] }, commits: { nodes: [] }, comments: { nodes: [] }, reviews: { nodes: [] },
  timelineItems: { nodes: [] }, allCommits: { totalCount: 3 }, ...o,
})
const move = (type: string, id: string, by: string, at = "2026-12-15T11:00:00Z") => ({ __typename: type, id, actor: { login: by }, createdAt: at })

/** A gh whose PR #14 is `pr` (change it between reads), or that fails reads with `fail`. */
function fakeGh() {
  const g = { pr: node() as any, fail: null as { code: number; stderr: string } | null, reads: 0 }
  const run: GhRun = async (args) => {
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    // The look for PRs to link (DEV-12726, test/pr-links.test.ts): none here, and not a read.
    if (args[0] === "api" && args[1] === "graphql" && args.some((a) => a.includes("pullRequests("))) {
      if (g.fail) return { code: g.fail.code, stdout: "", stderr: g.fail.stderr }
      return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } } }), stderr: "" }
    }
    if (args[0] === "api" && args[1] === "graphql") {
      g.reads++
      if (g.fail) return { code: g.fail.code, stdout: "", stderr: g.fail.stderr }
      return { code: 0, stdout: JSON.stringify({ data: { repository: { p14: g.pr } } }), stderr: "" }
    }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run })
}

/** DEV-9 at review=pr with its draft PR #14, its worker idle in block:w, and a runner over it. */
function board(extra: Labels = {}, gh = fakeGh(), store?: FakeStore) {
  store ??= new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "review", review: "pr", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482", pr: "14", "pr.state": "draft", "pr.head": "abc", ...extra }, { text: "Add a retry" }),
  ])
  let closed = 0
  const rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async () => "",
    closeTab: async () => (closed++, true),
    paneExists: async () => true,
    deliver: async () => {},
    github: new GitHub(gh.run),
    waits: [],
  })
  const s = store
  let t = Date.parse("2026-12-15T12:00:00Z")
  return {
    store: s, runner, gh,
    now: () => t,
    closed: () => closed,
    get labels() {
      return s.labels("9")
    },
    prEvents: () => s.posted.filter((p) => p.labels?.kind === "pr" || p.labels?.kind === "merged"),
    /** A look at `at` ms after the last (the poll's turn, by default), its reads settled. The first
     *  waits for GitHub's start check to find the repo. */
    async look(after: number = PR_POLL.every + 1) {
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

test("pr.state follows GitHub: ready is the team's, a draft again is Jacob's, each said once and naming who", async () => {
  const b = board()
  // A draft is his: a Needs-you row.
  expect(needsYou([b.store.issue("9")]).map((r) => [r.kind, r.msg])).toEqual([["pr", "draft PR #14: mark it ready"]])
  await b.look()
  expect(b.prEvents()).toHaveLength(0) // nothing changed

  b.gh.pr = node({ isDraft: false, timelineItems: { nodes: [move("ReadyForReviewEvent", "RFR_1", "sam")] } })
  await b.look()
  expect(b.labels["pr.state"]).toBe("ready")
  expect(b.labels["pr.at"]).toBe("2026-12-15T11:00:00Z") // when it moved, as GitHub says
  const ready = b.prEvents().at(-1)!
  expect(ready.key).toBe("pr:9:14:ready:RFR_1")
  expect(ready.labels).toMatchObject({ kind: "pr", event: "ready", pr: "14", by: "sam", url: PR_URL })
  expect(toItem(reply("e", ready.text, ready.labels))).toMatchObject({ type: "event", icon: "◇", line: "PR #14 marked ready for review by sam: the team's" })
  expect(needsYou([b.store.issue("9")])).toEqual([]) // the team's
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })

  await b.look()
  expect(b.prEvents()).toHaveLength(1) // nothing new

  b.gh.pr = node({ isDraft: true, timelineItems: { nodes: [move("ReadyForReviewEvent", "RFR_1", "sam"), move("ConvertToDraftEvent", "CTD_1", "lee")] } })
  await b.look()
  expect(b.labels["pr.state"]).toBe("draft")
  const draft = b.prEvents().at(-1)!
  expect(draft.key).toBe("pr:9:14:draft:CTD_1")
  expect(toItem(reply("e", draft.text, draft.labels))).toMatchObject({ icon: "●", line: "PR #14 is a draft again (lee): yours" })
  // His again, and his row names who made it a draft (pr.by, DEV-12700).
  expect(b.labels["pr.by"]).toBe("lee")
  expect(needsYou([b.store.issue("9")]).map((r) => [r.kind, r.msg])).toEqual([["pr", "lee made PR #14 a draft: mark it ready"]])

  // Marked ready a second time: a new event, by its own timeline ID.
  b.gh.pr = node({ isDraft: false, timelineItems: { nodes: [move("ConvertToDraftEvent", "CTD_1", "lee"), move("ReadyForReviewEvent", "RFR_2", "hjaykl")] } })
  await b.look()
  expect(b.prEvents().map((e) => e.key)).toEqual(["pr:9:14:ready:RFR_1", "pr:9:14:draft:CTD_1", "pr:9:14:ready:RFR_2"])
  expect(b.labels["pr.by"]).toBeUndefined() // the team's: who made it a draft is old news
}, GIT_TIMEOUT)

test("a restart between an event and its label says nothing twice", async () => {
  const gh = fakeGh()
  const first = board({}, gh)
  first.store.board.refuse("label", "the board is down", 502)
  gh.pr = node({ isDraft: false, timelineItems: { nodes: [move("ReadyForReviewEvent", "RFR_1", "sam")] } })
  await first.look()
  expect(first.prEvents()).toHaveLength(1)
  expect(first.labels["pr.state"]).toBe("draft") // its label refused
  first.store.board.refuse("label", null)

  const again = board({}, gh, first.store) // the restarted runner, its memory empty
  await again.look()
  expect(again.labels["pr.state"]).toBe("ready")
  expect(again.prEvents()).toHaveLength(1)
  await again.look()
  expect(again.prEvents()).toHaveLength(1)
}, GIT_TIMEOUT)

test("merged on GitHub: the event, Done, cleared up, and main fast-forwarded in the main checkout", async () => {
  const b = board({ "pr.state": "ready" })
  b.gh.pr = node({ isDraft: false })
  await b.look()
  // GitHub merged it (a rebase merge: new commits, so git ancestry wouldn't say so).
  commit(other, "retry", "retry()\n", "Retry the fetch (#14)")
  git(other, "push", "-q", "origin", "main")
  b.gh.pr = node({ state: "MERGED", isDraft: false, mergedBy: { login: "sam" } })
  await b.look()

  const merged = b.prEvents().at(-1)!
  expect(merged.key).toBe("pr:9:14:merged")
  expect(merged.labels).toMatchObject({ kind: "merged", into: "main", by: "sam", pr: "14", commits: "3", url: PR_URL })
  expect(toItem(reply("e", merged.text, merged.labels))).toMatchObject({ icon: "✓", line: "PR #14 merged by sam into main · 3 commits" })
  expect(b.labels).toMatchObject({ status: "done", pr: "14", "pr.state": "merged" })
  for (const k of ["review", "rex.block", "turn.at"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.closed()).toBe(1)
  expect(existsSync(wt)).toBe(false) // the worktree went; the branch stays
  expect(git(repo, "branch", "--list", BRANCH)).toContain(BRANCH)
  expect(git(repo, "rev-parse", "main")).toBe(git(origin, "rev-parse", "main"))

  // Done: not read again.
  const reads = b.gh.reads
  await b.look()
  expect(b.gh.reads).toBe(reads)
  expect(b.prEvents()).toHaveLength(1)
}, GIT_TIMEOUT)

test("a merge leaves main alone when the main checkout isn't clean on main, never forced", async () => {
  const b = board({ "pr.state": "ready" })
  commit(other, "b", "theirs\n")
  git(other, "push", "-q", "origin", "main")
  const before = git(repo, "rev-parse", "main")
  writeFileSync(join(repo, "a"), "edited\n") // uncommitted
  b.gh.pr = node({ state: "MERGED", isDraft: false, mergedBy: { login: "sam" } })
  await b.look()
  expect(b.labels.status).toBe("done")
  expect(git(repo, "rev-parse", "main")).toBe(before)
  expect(git(repo, "rev-parse", "origin/main")).toBe(git(origin, "rev-parse", "main")) // fetched all the same
}, GIT_TIMEOUT)

test("closed without merging: Jacob's, nothing moves; reopened, it follows again", async () => {
  const b = board({ "pr.state": "ready" })
  b.gh.pr = node({ state: "CLOSED", isDraft: false, timelineItems: { nodes: [move("ClosedEvent", "CE_1", "sam")] } })
  await b.look()
  expect(b.labels).toMatchObject({ status: "review", review: "pr", pr: "14", "pr.state": "closed", "rex.block": "block:w" })
  const closed = b.prEvents().at(-1)!
  expect(closed.key).toBe("pr:9:14:closed:CE_1")
  expect(closed.text).toContain("Nothing moves")
  expect(toItem(reply("e", closed.text, closed.labels))).toMatchObject({ icon: "✕", line: "PR #14 closed without merging by sam" })
  // Who closed it, on his row (pr.by, DEV-12700).
  expect(b.labels["pr.by"]).toBe("sam")
  expect(needsYou([b.store.issue("9")]).map((r) => [r.kind, r.msg])).toEqual([["pr", "PR #14 closed without merging (by sam)"]])
  expect(b.closed()).toBe(0)
  expect(existsSync(wt)).toBe(true)

  b.gh.pr = node({ isDraft: false, timelineItems: { nodes: [move("ClosedEvent", "CE_1", "sam"), move("ReopenedEvent", "RE_1", "sam")] } })
  await b.look()
  expect(b.labels["pr.state"]).toBe("ready")
  expect(b.labels["pr.by"]).toBeUndefined() // reopened: nobody's doing his row needs
  expect(b.prEvents().at(-1)!.key).toBe("pr:9:14:reopened:RE_1")
}, GIT_TIMEOUT)

test("once a minute; UNKNOWN is asked again 15 s later; a PR the runner just opened is read at once, then every 15 s for a minute", async () => {
  const b = board()
  await b.look()
  expect(b.gh.reads).toBe(1)
  await b.look(30_000)
  expect(b.gh.reads).toBe(1) // not before a minute
  await b.look(31_000)
  expect(b.gh.reads).toBe(2)

  b.gh.pr = node({ mergeable: "UNKNOWN" })
  await b.look()
  expect(b.gh.reads).toBe(3)
  await b.look(PR_POLL.fast + 1)
  expect(b.gh.reads).toBe(4) // asked again soon, nothing said
  expect(b.prEvents()).toHaveLength(0)

  // The runner opens a PR in the repo: read at once, then every 15 s for a minute, then once a minute.
  const c = (b.runner as any).c
  pollSoon(c, repo, b.now())
  await b.look(1000)
  expect(b.gh.reads).toBe(5)
  b.gh.pr = node()
  await b.look(PR_POLL.fast + 1)
  expect(b.gh.reads).toBe(6)
  await b.look(PR_POLL.fast + 1)
  expect(b.gh.reads).toBe(7)
  await b.look(PR_POLL.fastFor) // its minute over
  expect(b.gh.reads).toBe(8)
  await b.look(PR_POLL.fast + 1)
  expect(b.gh.reads).toBe(8)

  expect(nextPoll(0, 0, false)).toBe(PR_POLL.every)
  expect(nextPoll(0, 1, false)).toBe(PR_POLL.fast)
  expect(nextPoll(0, 0, true)).toBe(PR_POLL.fast)
}, GIT_TIMEOUT)

test("a rate limit or an SSO 403 is said once, not each read", async () => {
  const said: string[] = []
  const spy = spyOn(console, "error").mockImplementation((s: string) => void said.push(String(s)))
  try {
    const b = board()
    b.gh.fail = { code: 1, stderr: "gh: API rate limit exceeded for user ID 1. (HTTP 403)" }
    for (let i = 0; i < 4; i++) await b.look(31 * 60_000) // past each back-off, met again each time
    expect(said.filter((s) => /rate limit/.test(s))).toHaveLength(1)
    expect(b.runner.lastError).toBeNull() // not the runner's error

    said.length = 0
    const s = board()
    s.gh.fail = { code: 1, stderr: "gh: Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization. (HTTP 403)" }
    for (let i = 0; i < 3; i++) await s.look(61 * 60_000)
    expect(said.filter((x) => /SSO needs you/.test(x))).toHaveLength(1)

    // Anything else: once, until a read works.
    said.length = 0
    const u = board()
    u.gh.fail = { code: 1, stderr: "gh: error connecting to api.github.com" }
    await u.look()
    await u.look()
    expect(said.filter((x) => /couldn't read acme\/app's pull requests/.test(x))).toHaveLength(1)
    u.gh.fail = null
    await u.look()
    expect(u.prEvents()).toHaveLength(0)
  } finally {
    spy.mockRestore()
  }
}, GIT_TIMEOUT)

test("an issue in a project with pull requests off, or Done, isn't read", async () => {
  const b = board({}, fakeGh(), new FakeStore([
    project("1", "p", { test: "none" }),
    task("9", { project: "p", status: "review", review: "you", branch: BRANCH, pr: "14", "pr.state": "draft" }),
  ]))
  await b.runner.look([], Date.now())
  await Bun.sleep(50)
  await b.runner.polled()
  expect(b.gh.reads).toBe(0)
}, GIT_TIMEOUT)

test("> on an issue whose PR is still open asks first; a closed or merged one doesn't", async () => {
  const store = new FakeStore([project("1", "p", { prs: "on" }), task("9", { project: "p", status: "review", review: "pr", pr: "14", "pr.state": "draft" })])
  const actions = new Actions(store, new Watcher(store))
  expect(await actions.beforeDone(store.issue("9"), "/nowhere")).toEqual({ question: "PR #14 is still open (it stays open on GitHub): Done anyway?", drop: [] })
  store.relabel("9", { "pr.state": "ready" })
  expect((await actions.beforeDone(store.issue("9"), "/nowhere"))?.question).toContain("PR #14 is still open")
  store.relabel("9", { "pr.state": "closed" })
  expect(await actions.beforeDone(store.issue("9"), "/nowhere")).toBeNull()
})

test("what changed, from the board's pr.state and GitHub's PR", () => {
  const pr = (o: object) => prOf(node(o))
  expect(prChange("9", "draft", pr({}))).toBeNull()
  expect(prChange("9", null, pr({}))).toEqual({ to: "draft", move: null, by: null, at: null, key: "pr:9:14:draft" })
  expect(prChange("9", "draft", pr({ isDraft: false }))).toMatchObject({ to: "ready", move: "ready", by: null, key: "pr:9:14:ready:2026-12-15T10:00:00Z" })
  expect(prChange("9", "ready", pr({ state: "MERGED", mergedBy: { login: "sam" } }))).toEqual({ to: "merged", move: "merged", by: "sam", at: null, key: "pr:9:14:merged" })
  expect(prChange("9", "draft", pr({ state: "CLOSED" }))).toMatchObject({ to: "closed", move: "closed" })
  expect(prChange("9", "closed", pr({ isDraft: true }))).toMatchObject({ to: "draft", move: "reopened" })
  expect(prChange("9", "merged", pr({ state: "OPEN" }))).toBeNull()
  // No state the board knows: an open PR is written down; merged and closed are still told and acted on.
  expect(prChange("9", null, pr({ state: "MERGED", mergedBy: { login: "sam" } }))).toMatchObject({ to: "merged", move: "merged" })
  expect(prChange("9", null, pr({ state: "CLOSED" }))).toMatchObject({ to: "closed", move: "closed" })
  expect(movesOf([move("ReadyForReviewEvent", "a", "x"), move("ReadyForReviewEvent", "b", "y"), { __typename: "LabeledEvent", id: "c" }])).toEqual({ ready: { id: "b", by: "y", at: "2026-12-15T11:00:00Z" } })
  expect(pr({}).commits).toBe(3)
})
