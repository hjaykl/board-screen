// Opening a draft pull request on approval, with pull requests on (DEV-12682): the worker's description,
// rebase onto origin/main, tests, the leak check, the push with its lease, and finding or creating the
// PR. Real git with a real remote in a temporary folder (named as a GitHub URL by insteadOf, so gh's
// repo can be read from it); the board, Rex and gh faked: no network, no panes.
import {
  afterAll,
  beforeEach,
  expect,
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
import {
  type GhRun,
  GitHub,
} from "../src/github"
import { pushBranch } from "../src/land"
import {
  prBody,
  prTextForWorker,
  prTitle,
} from "../src/notes"
import {
  enqueue,
  takeAnswer,
} from "../src/requests"
import { Runner } from "../src/runner"
import { ensure } from "../src/worktrees"
import { toItem } from "../src/events"
import { needsYou } from "../src/model"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  message,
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
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string, origin: string, other: string
const BRANCH = "eng-482-add-a-retry"
const URL = "git@github.com:acme/app.git"

// origin has main; a teammate (`other`, a clone) has merged something since the branch was cut, so
// the branch is rebased onto origin/main, not local main.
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
  git(dir, "clone", "-q", origin, other)
  commit(other, "b", "teammate's\n")
  git(other, "push", "-q", "origin", "main")
})

type Pr = {
  headRefName: string
  headRefOid: string
  isDraft: boolean
  number: number
  state: string
  title: string
  url: string
}

/** A gh that keeps the PRs it opened, as GitHub does: `pr list` finds them by branch. */
function fakeGh() {
  const prs: Pr[] = []
  const calls: { args: string[]; input?: string }[] = []
  let onCreate = () => {}
  const run: GhRun = async (args, o = {}) => {
    calls.push({ args, ...(o.input !== undefined ? { input: o.input } : {}) })
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "pr" && args[1] === "list") return { code: 0, stdout: JSON.stringify(prs.filter((p) => p.headRefName === args[args.indexOf("--head") + 1])), stderr: "" }
    if (args[0] === "pr" && args[1] === "create") {
      const number = 14 + prs.length
      const head = args[args.indexOf("--head") + 1]!
      prs.push({ number, url: `https://github.com/acme/app/pull/${number}`, title: args[args.indexOf("--title") + 1]!, state: "OPEN", isDraft: true, headRefName: head, headRefOid: git(origin, "rev-parse", head) })
      onCreate()
      return { code: 0, stdout: `https://github.com/acme/app/pull/${number}\n`, stderr: "" }
    }
    // The look for PRs to link (DEV-12726): none.
    if (args[0] === "api" && args[1] === "graphql" && args.some((a) => a.includes("pullRequests("))) return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } } }), stderr: "" }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return { run, prs, calls, prCalls: () => calls.filter((c) => c.args[0] === "pr"), creates: () => calls.filter((c) => c.args[1] === "create"), set onCreate(f: () => void) { onCreate = f } }
}

const later = () => new Date(Date.now() + 1000).toISOString()
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(10)
  expect(ok()).toBe(true)
}

/** DEV-9 in Jacob's review, its worker idle in block:w, in a project with pull requests on, and a
 *  runner over it with a fake gh (`gh`, shared by a restarted runner). */
function board(extra: Labels = {}, gh = fakeGh(), store?: FakeStore) {
  store ??= new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482", ...extra }, { text: "Add a retry" }),
  ])
  const sent: string[] = []
  let rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  let spawned = 0
  let closed = 0
  const answers: Record<string, string> = {}
  let held: Promise<void> = Promise.resolve()
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async (b) => answers[b] ?? "",
    spawn: async () => (spawned++, { block_id: "block:rev", session_id: "s" }),
    closeTab: async () => (closed++, true),
    paneExists: async () => true,
    deliver: async (_row, text) => {
      sent.push(text)
      await held
    },
    github: new GitHub(gh.run),
    waits: [],
  })
  const s = store
  return {
    store: s, sent, runner, gh,
    spawned: () => spawned,
    /** From now on, deliveries wait for `p` (someone typing in the worker's prompt). */
    hold: (p: Promise<void>) => void (held = p),
    /** Another landing in the repo, queued ahead of whatever comes next, until `p` settles. */
    ahead: (p: Promise<void>) => void (runner as any).c.landings.set(repo, p),
    closed: () => closed,
    /** Its worker mid-turn: working, a turn open since a moment ago. */
    working() {
      rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
      s.relabel("9", { "turn.at": new Date(Date.now() - 1000).toISOString() })
    },
    get labels() {
      return s.labels("9")
    },
    /** Jacob's `a`. */
    async approve(drop: string[] = []) {
      await runner.tick()
      await runner.approve(s.issue("9"), repo, drop)
    },
    /** Its worker's tab closes with no reply to read; what follows settles. */
    async gone() {
      rows = []
      await runner.tick()
      await until(() => runner.idle())
      await runner.landed()
    },
    /** The file the worker was told to write its description to. */
    file: () => sent.at(-1)!.match(/Write it to `([^`]+)`/)![1]!,
    /** The worker writes its description (or not: null) and its turn ends; the opening settles. */
    async writes(text: string | null, settled = () => runner.idle(), land = true) {
      if (text !== null) writeFileSync(this.file(), text)
      rows = [{ block_id: "block:w", session_id: "s", state: "done", agent: "claude", since: later() }]
      answers["block:w"] = "Written."
      await runner.tick()
      await until(settled)
      if (land) await runner.landed()
      rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
    },
  }
}

const TEXT = "Retries the fetch three times before giving up.\n\nTested: a unit test for the retry."

test("on approval the worker writes the description, then the branch is rebased, pushed and opened as a draft", async () => {
  const b = board()
  await b.approve()
  // Its turn of writing: marked, so it isn't more work or a hand-off, and nothing pushed yet.
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "review.by": "you", approved: "jacob" })
  expect(b.labels["pr.text"]).toBe(b.labels["turn.at"]!)
  expect(b.labels.waiting).toBeUndefined()
  expect(b.sent.at(-1)).toContain("write the pull request's description")
  expect(b.sent.at(-1)).toContain("`ENG-482 Add a retry`")
  expect(b.sent.at(-1)).toContain("Closes ENG-482")
  expect(b.file()).toEndWith("/board-pr.md")
  expect(b.file()).toContain(".git/worktrees/")
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")

  await b.writes(TEXT)
  const head = git(wt, "rev-parse", "HEAD")
  expect(git(origin, "rev-parse", BRANCH)).toBe(head) // pushed, rebased onto the teammate's commit
  expect(git(wt, "log", "--format=%s", "-3").split("\n")).toEqual(["Retry the fetch", "b", "a"])
  expect(git(origin, "log", "--format=%s", "-1", "main")).toBe("b") // main isn't touched
  expect(git(repo, "log", "--format=%s", "-1", "main")).toBe("a")
  const create = b.gh.creates()
  expect(create).toHaveLength(1)
  expect(create[0]!.args).toEqual(["pr", "create", "--repo", "acme/app", "--draft", "--head", BRANCH, "--base", "main", "--title", "ENG-482 Add a retry", "--body-file", "-"])
  expect(create[0]!.input).toBe(`${TEXT}\n\nCloses ENG-482`)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", pr: "14", "pr.state": "draft", "pr.head": head })
  for (const k of ["pr.text", "turn.at", "merge", "review.by", "waiting", "approved"] as const) expect(b.labels[k]).toBeUndefined()
  const event = b.store.posted.at(-1)!
  expect(event.key).toBe("pr:9:14")
  expect(event.labels).toMatchObject({ kind: "pr", event: "opened", pr: "14", commits: "1", url: "https://github.com/acme/app/pull/14" })
  expect(event.text).toContain("https://github.com/acme/app/pull/14")
  const item = toItem(reply("e", event.text, event.labels))
  expect(item).toMatchObject({ type: "event", icon: "◇", line: "draft PR #14 opened · 1 commit" })
  expect(b.store.posted.some((p) => p.text === "Written.")).toBe(true) // its reply is in the thread
}, GIT_TIMEOUT)

test("a runner stopped between opening the PR and labelling finds it on GitHub, and opens no second one", async () => {
  const gh = fakeGh()
  const first = board({}, gh)
  gh.onCreate = () => first.store.board.refuse("label", "the board is down", 502)
  await first.approve()
  await first.writes(TEXT, () => gh.creates().length === 1)
  await Bun.sleep(50) // the label after it, refused
  expect(gh.creates()).toHaveLength(1)
  expect(first.labels.pr).toBeUndefined()
  expect(first.labels.merge).toBe("running") // cut off mid-opening, as a restart leaves it
  first.store.board.refuse("label", null)

  const again = board({}, gh, first.store) // the restarted runner
  await again.runner.tick() // frees the cut-off opening: his review again
  await until(() => again.labels.merge === undefined)
  expect(again.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  await again.approve()
  await again.writes(TEXT)
  expect(gh.creates()).toHaveLength(1)
  expect(again.labels).toMatchObject({ review: "pr", pr: "14", "pr.state": "draft", "pr.head": git(origin, "rev-parse", BRANCH) })
  // The event went up before the labels the first time (keyed pr:9:14), so it's there once.
  expect(again.store.posted.filter((p) => p.labels?.kind === "pr")).toHaveLength(1)
}, GIT_TIMEOUT)

test("after its PR closed and its branch was deleted on GitHub, approving again opens a new PR", async () => {
  // Its first PR (#13) was pushed, then closed, and GitHub deleted the branch: pr.head names a commit
  // on a ref that's gone.
  git(wt, "push", "-q", "origin", BRANCH)
  const old = git(wt, "rev-parse", "HEAD")
  git(repo, "push", "-q", "origin", `:refs/heads/${BRANCH}`)
  const b = board({ pr: "13", "pr.state": "closed", "pr.at": "2026-12-15T09:00:00Z", "pr.head": old })
  await b.approve()
  // The closed PR is over: its row goes while the new description is written.
  for (const k of ["pr", "pr.state", "pr.at"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.labels).toMatchObject({ review: "pr", "pr.head": old })
  expect(needsYou([b.store.issue("9")])).toEqual([])
  await b.writes(TEXT)
  const head = git(wt, "rev-parse", "HEAD")
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(b.gh.creates()).toHaveLength(1)
  expect(b.labels).toMatchObject({ review: "pr", pr: "14", "pr.state": "draft", "pr.head": head })
  expect(b.labels["pr.at"]).toBeDefined()
}, GIT_TIMEOUT)

test("a push the remote refuses (someone else pushed to the branch) opens nothing and is Jacob's", async () => {
  // The runner pushed before (pr.head); a teammate has pushed over it since.
  git(other, "fetch", "-q", "origin")
  git(other, "checkout", "-q", "-b", BRANCH, "origin/main")
  commit(other, "theirs", "x\n")
  git(other, "push", "-q", "origin", BRANCH)
  const theirs = git(other, "rev-parse", "HEAD")
  const b = board({ "pr.head": git(repo, "rev-parse", "main") })
  await b.approve()
  await b.writes(TEXT)
  expect(git(origin, "rev-parse", BRANCH)).toBe(theirs) // never forced over it
  expect(b.gh.creates()).toHaveLength(0)
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels.merge).toBeUndefined()
  const note = b.store.posted.at(-1)!
  expect(note.labels).toMatchObject({ kind: "merge-failed" })
  expect(note.text).toContain("**Approved, but it can't go to a pull request**")
  expect(note.text).toContain("someone else pushed to it")
  expect(note.text).toContain("It stays in your review")
}, GIT_TIMEOUT)

test("a description that names the board is asked for again, nothing pushed; then it's Jacob's", async () => {
  const b = board()
  await b.approve()
  await b.writes("Fixes DEV-9 on the board.")
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(b.gh.prCalls()).toHaveLength(0)
  expect(b.sent.at(-1)).toStartWith("The description you wrote for this work's pull request names the board, so it wasn't opened: the PR's body, line 1: DEV-9")
  expect(b.labels).toMatchObject({ review: "pr", "pr.tries": "1", approved: "jacob" })
  expect(b.labels["pr.text"]).toBeDefined()
  await b.writes("Fixes DEV-9 again.")
  await b.writes("And DEV-9.")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["pr.tries"]).toBeUndefined()
  expect(b.store.posted.at(-1)!.text).toContain("**Approved, but it can't go to a pull request**: it names the board: DEV-9 in the PR's body, line 1")
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
}, GIT_TIMEOUT)

test("commits that name the board go back to the worker before it's asked for anything, his approval standing", async () => {
  commit(wt, "c", "// DEV-31\n", "More")
  const b = board()
  await b.approve()
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1" })
  expect(b.sent.at(-1)).toStartWith("Jacob approved your work on DEV-9, but it can't go to a pull request: it names the board: DEV-31")
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
}, GIT_TIMEOUT)

test("tests that fail on origin/main go back to the worker, nothing pushed, his approval standing", async () => {
  const b = board()
  b.store.relabel("1", { test: "test -f b && exit 1 || exit 0" }) // fail only with the teammate's commit
  await b.approve()
  await b.writes(TEXT)
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1" })
  for (const k of ["pr.text", "review.by", "merge"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.store.posted.at(-1)!.text).toContain("**Approved, but it can't go to a pull request**: the tests failed on eng-482-add-a-retry rebased onto origin/main")
  expect(b.sent.at(-1)).toContain("rebased onto origin/main")
  expect(b.sent.at(-1)).toContain("goes on to its pull request")
  // Not landed again by itself (DEV-14988): an opening's tests are the worker's to hand off again.
  for (const k of ["merge.head", "merge.by", "merge.turn"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.sent.at(-1)).not.toContain("the runner lands it again by itself")
  expect(b.sent.at(-1)).toContain("Then commit and hand off again")
}, GIT_TIMEOUT)

test("a worker that writes nothing leaves it in Jacob's review; one that isn't running isn't asked", async () => {
  const b = board()
  await b.approve()
  await b.writes(null)
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.store.posted.at(-1)!.text).toContain("its agent didn't write the pull request's description")
  expect(b.gh.prCalls()).toHaveLength(0)

  const c = board({ "rex.block": "block:gone" })
  await c.approve()
  expect(c.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(c.store.posted.at(-1)!.text).toContain("its agent isn't running")
}, GIT_TIMEOUT)

test("approving again while the description is written is the same approval", async () => {
  const b = board()
  await b.approve()
  const sent = b.sent.length
  await b.runner.approve(b.store.issue("9"), repo)
  expect(b.sent.length).toBe(sent)
}, GIT_TIMEOUT)

test("Jacob writing to the worker while it writes the description takes it back: no PR, his review", async () => {
  const b = board()
  await b.approve()
  b.store.relabel("9", { "turn.at": new Date(Date.now() + 50).toISOString() }) // his message opened a turn of its own
  await b.writes(TEXT)
  expect(b.gh.prCalls()).toHaveLength(0)
  expect(b.labels["pr.text"]).toBeUndefined()
  expect(b.labels).toMatchObject({ review: "you", waiting: "you" })
}, GIT_TIMEOUT)

test("a sub-issue lands on its parent's branch, never main, with pull requests on", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("8", { project: "p", status: "progress", branch: BRANCH }, { text: "Parent" }),
    task("9", { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "sub", parent: "8" }, { text: "Sub" }),
  ])
  git(repo, "branch", "sub", BRANCH)
  const sub = (await ensure(repo, "sub", null, root))!.path
  commit(sub, "s", "sub\n", "Sub's work")
  const b = board({}, fakeGh(), store)
  await b.approve()
  await b.runner.landed()
  expect(git(repo, "log", "--format=%s", "-1", BRANCH)).toBe("Sub's work")
  expect(git(repo, "log", "--format=%s", "-1", "main")).toBe("a")
  expect(b.gh.prCalls()).toHaveLength(0)
  expect(b.labels.status).toBe("done")
}, GIT_TIMEOUT)

test("an issue Jacob moves out of review while the description is written opens no PR", async () => {
  const b = board()
  await b.approve()
  b.store.relabel("9", { status: "done" })
  await b.writes(TEXT)
  expect(b.gh.prCalls()).toHaveLength(0)
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  for (const k of ["pr.text", "review.by", "merge"] as const) expect(b.labels[k]).toBeUndefined()
}, GIT_TIMEOUT)

// ---- review 1: Jacob's approval mid-turn, sub-issues mid-turn, restarts, `issue ready` meanwhile

test("Jacob's a mid-turn waits for the turn; a message or x meanwhile takes it back, whatever the approval setting", async () => {
  for (const approval of [undefined, "each-time"]) {
    const b = board()
    b.store.relabel("1", { approval })
    b.working()
    await b.approve()
    expect(b.labels).toMatchObject({ review: "handoff", "review.by": "you", approved: "jacob" }) // kept even with each-time, to be seen taken back
    b.store.relabel("9", { approved: undefined, "approved.at": undefined }) // his message (or x) takes it off
    commit(wt, "rename", `renamed ${approval}\n`, "Rename it") // what the worker does about it: unreviewed
    await b.writes(null)
    expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
    for (const k of ["pr.text", "review.by"] as const) expect(b.labels[k]).toBeUndefined()
    expect(b.sent.some((t) => t.includes("write the pull request's description"))).toBe(false)
    expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  }
}, GIT_TIMEOUT)

test("Jacob's a mid-turn, left alone, asks for the description once the turn ends; each-time keeps no approval after", async () => {
  const b = board()
  b.store.relabel("1", { approval: "each-time" })
  b.working()
  await b.approve()
  expect(b.sent).toHaveLength(0)
  await b.writes(null) // the turn it was in ends
  expect(b.labels).toMatchObject({ review: "pr", "review.by": "you" })
  expect(b.labels["pr.text"]).toBe(b.labels["turn.at"]!)
  expect(b.labels.approved).toBeUndefined()
  expect(b.sent.at(-1)).toContain("write the pull request's description")
}, GIT_TIMEOUT)

test("a sub-issue approved mid-turn lands on its parent's branch only once the turn ends, its reply posted first", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("8", { project: "p", status: "progress", branch: BRANCH }, { text: "Parent" }),
    task("9", { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "sub", parent: "8" }, { text: "Sub" }),
  ])
  git(repo, "branch", "sub", BRANCH)
  const sub = (await ensure(repo, "sub", null, root))!.path
  commit(sub, "s", "sub\n", "Sub's work")
  const b = board({}, fakeGh(), store)
  b.working()
  await b.approve()
  await b.runner.landed()
  expect(b.labels).toMatchObject({ status: "review", review: "handoff" })
  expect(b.closed()).toBe(0)
  expect(git(repo, "log", "--format=%s", "-1", BRANCH)).toBe("Retry the fetch")
  await b.writes(null)
  expect(b.store.posted.some((p) => p.text === "Written.")).toBe(true)
  expect(b.labels.status).toBe("done")
  expect(git(repo, "log", "--format=%s", "-1", BRANCH)).toBe("Sub's work")
}, GIT_TIMEOUT)

test("a runner stopped between the turn's end and asking for the description leaves the turn open: the next look asks", async () => {
  const b = board({ review: "handoff", "review.by": "agent", waiting: undefined })
  b.working()
  // The runner stops just before it asks: the write that marks the description's turn never happens.
  const label = b.store.label.bind(b.store)
  let stopped = false
  b.store.label = (id, set, unset) => (set["pr.text"] && !stopped ? ((stopped = true), Promise.reject(new Error("stopped"))) : label(id, set, unset))
  await b.writes(null)
  expect(stopped).toBe(true)
  expect(b.labels["turn.at"]).toBeDefined() // still open, so the next look does it all again
  expect(b.labels.review).toBe("handoff")
  expect(b.sent).toHaveLength(0)
  await b.writes(null)
  expect(b.labels).toMatchObject({ review: "pr", "review.by": "agent" })
  expect(b.labels["pr.text"]).toBe(b.labels["turn.at"]!)
  expect(b.sent.at(-1)).toContain("write the pull request's description")
}, GIT_TIMEOUT)

test("issue ready during the description turn isn't a hand-off: no review, the description still awaited", async () => {
  const b = board()
  await b.approve()
  await until(() => b.labels["pr.sent"] !== undefined) // its message arrived
  const before = { ...b.labels }
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Wrote it.", id: "r1" }, state)
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(takeAnswer("r1", state)).toMatchObject({ ok: false, error: expect.stringContaining("isn't handed off") })
  expect(b.spawned()).toBe(0)
  expect(b.labels).toEqual(before)
  expect(b.store.posted.some((p) => p.labels?.kind === "summary")).toBe(false)
  await b.writes(TEXT)
  expect(b.labels.pr).toBe("14")
}, GIT_TIMEOUT)

test("approved with its PR open already, by the reviewer once its worker's turn ends, is a fix pushed to that PR (DEV-12697)", async () => {
  const b = board({ review: "handoff", "review.by": "agent", waiting: undefined, pr: "14", "pr.state": "draft" })
  b.working()
  await b.writes(null)
  const head = git(wt, "rev-parse", "HEAD")
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.head": head, "pr.state": "draft" })
  expect(b.labels["turn.at"]).toBeUndefined()
  expect(b.store.posted.at(-1)!.text).toContain("pushed to PR #14")
  expect(b.gh.creates()).toHaveLength(0) // the same PR, not a new one
  await expect(b.runner.approve(b.store.issue("9"), repo)).rejects.toThrow("its PR #14 is open already, with nothing new to push")
}, GIT_TIMEOUT)

// ---- review 2

test("after Jacob writes during the description turn, issue ready is a real hand-off: reviewed, the opening over", async () => {
  const b = board()
  await b.approve()
  b.store.relabel("9", { "turn.at": new Date(Date.now() + 50).toISOString() }) // his "also rename it" opened a turn
  commit(wt, "rename", "renamed\n", "Rename it")
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Renamed it.", id: "r2" }, state)
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(takeAnswer("r2", state)).toMatchObject({ ok: true })
  expect(b.spawned()).toBe(1) // its reviewer
  expect(b.store.posted.some((p) => p.labels?.kind === "summary" && p.text === "Renamed it.")).toBe(true)
  for (const k of ["pr.text", "pr.tries", "review.by"] as const) expect(b.labels[k]).toBeUndefined()
}, GIT_TIMEOUT)

test("after Jacob writes during the description turn, a tab that closes with no reply leaves it his, not stranded", async () => {
  const b = board()
  await b.approve()
  // His message's turn, opened long enough ago that a pane gone now has ended it (TURN_ENDS_AFTER_GONE).
  b.store.relabel("9", { "turn.at": new Date(Date.now() - 60_000).toISOString() })
  await b.gone()
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  for (const k of ["pr.text", "review.by", "turn.at"] as const) expect(b.labels[k]).toBeUndefined()
}, GIT_TIMEOUT)

test("a sub-issue approved mid-turn drops the needs Jacob said to drop when it lands", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("8", { project: "p", status: "progress", branch: BRANCH }, { text: "Parent" }),
    task("9", { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "sub", parent: "8" }, { text: "Sub", task: { needs: ["7"] } }),
  ])
  git(repo, "branch", "sub", BRANCH)
  const sub = (await ensure(repo, "sub", null, root))!.path
  commit(sub, "s", "sub\n", "Sub's work")
  const b = board({}, fakeGh(), store)
  b.working()
  await b.approve(["7"])
  expect(b.labels["approved.drop"]).toBe('["7"]')
  await b.writes(null)
  expect(b.labels.status).toBe("done")
  expect(b.store.board.wrote("needs")).toEqual([{ id: "9", needs: [] }])
  expect(b.store.posted.some((p) => p.text.includes("dropped"))).toBe(true)
}, GIT_TIMEOUT)

// ---- review 3

test("Jacob's a doesn't wait for the description's message to arrive: the runner's looks go on", async () => {
  const b = board()
  let arrive!: () => void
  let fail!: (e: Error) => void
  b.hold(new Promise<void>((y, n) => ((arrive = y), (fail = n))))
  await b.approve() // returns with the message still on its way
  expect(b.labels["pr.text"]).toBeDefined()
  await b.runner.tick() // a look isn't held up either
  arrive()
  await until(() => b.runner.idle())
  expect(b.labels["pr.text"]).toBeDefined()

  const c = board()
  c.hold(new Promise<void>((_, n) => (fail = n)))
  await c.approve()
  fail(new Error("the prompt never cleared"))
  await until(() => c.labels.review === "you")
  expect(c.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(c.labels["pr.text"]).toBeUndefined()
}, GIT_TIMEOUT)

test("an opening withdrawn while it waits behind another landing pushes nothing, and keeps the status Jacob gave", async () => {
  for (const change of [{ status: "done" }, { status: "progress" }, { approved: undefined, "approved.at": undefined }] as Labels[]) {
    const b = board()
    let go!: () => void
    await b.approve()
    b.ahead(new Promise<void>((y) => (go = y)))
    await b.writes(TEXT, () => b.labels.merge === "running", false)
    b.store.relabel("9", change)
    go()
    await until(() => b.runner.idle())
    await b.runner.landed()
    expect(git(origin, "branch", "--list", BRANCH)).toBe("")
    expect(b.gh.prCalls()).toHaveLength(0)
    expect(b.labels.merge).toBeUndefined()
    expect(b.labels.status).toBe(change.status ?? "review")
    if (!change.status) expect(b.labels).toMatchObject({ review: "you", waiting: "you" })
  }
}, GIT_TIMEOUT)

test("an opening withdrawn while its tests run pushes nothing", async () => {
  const b = board()
  const started = join(tmp, `started-${n}`)
  const go = join(tmp, `go-${n}`)
  b.store.relabel("1", { test: `touch ${started}; while [ ! -f ${go} ]; do sleep 0.05; done` })
  await b.approve()
  await b.writes(TEXT, () => existsSync(started), false)
  b.store.relabel("9", { status: "done" })
  writeFileSync(go, "")
  await until(() => b.runner.idle())
  await b.runner.landed()
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(b.gh.prCalls()).toHaveLength(0)
  expect(b.labels.status).toBe("done")
}, GIT_TIMEOUT)

test("a sub-issue's failed landing tells its worker the rule, and says it didn't merge, not that nothing was pushed", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("8", { project: "p", status: "progress", branch: BRANCH }, { text: "Parent" }),
    task("9", { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "sub", parent: "8" }, { text: "Sub" }),
  ])
  git(repo, "branch", "sub", BRANCH)
  const sub = (await ensure(repo, "sub", null, root))!.path
  commit(sub, "s", "sub\n", "Sub's work")
  writeFileSync(join(sub, "loose"), "uncommitted\n")
  const b = board({}, fakeGh(), store)
  await b.approve()
  await b.runner.landed()
  expect(b.store.posted.at(-1)!.text).toContain("but it didn't merge")
  expect(b.store.posted.at(-1)!.text).toContain("Nothing landed.")
  expect(b.sent.at(-1)).toContain("but it didn't merge")
  expect(b.sent.at(-1)).toContain("This repo is shared with a team, and the board is private.")
}, GIT_TIMEOUT)

test("a sub-issue's landing whose tests fail keeps the chance to land again with pull requests on (DEV-14988)", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "exit 1", prs: "on" }),
    task("8", { project: "p", status: "progress", branch: BRANCH }, { text: "Parent" }),
    task("9", { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "sub", parent: "8" }, { text: "Sub" }),
  ])
  git(repo, "branch", "sub", BRANCH)
  const sub = (await ensure(repo, "sub", null, root))!.path
  commit(sub, "s", "sub\n", "Sub's work")
  const b = board({}, fakeGh(), store)
  await b.approve()
  await b.runner.landed()
  expect(b.labels["merge.head"]).toBe(git(sub, "rev-parse", "HEAD"))
  expect(b.sent.at(-1)).toContain("but it didn't merge")
  expect(b.sent.at(-1)).toContain("the runner lands it again by itself")
}, GIT_TIMEOUT)

test("a runner stopped between the push and pr.head knows its push again, even once origin/main has moved", async () => {
  const gh = fakeGh()
  const first = board({}, gh)
  const label = first.store.label.bind(first.store)
  first.store.label = (id, set, unset) => (set["pr.head"] ? Promise.reject(new Error("stopped")) : label(id, set, unset))
  await first.approve()
  await first.writes(TEXT, () => git(origin, "branch", "--list", BRANCH) !== "")
  await until(() => first.runner.idle() || first.labels.merge === "running")
  await first.runner.landed()
  const pushed = git(origin, "rev-parse", BRANCH)
  expect(first.labels["pr.head"]).toBeUndefined()
  expect(first.labels["pr.push"]).toBe(pushed)
  first.store.label = label
  commit(other, "c", "another teammate's\n")
  git(other, "push", "-q", "origin", "main") // so the rebase makes a new commit

  const again = board({}, gh, first.store)
  await again.runner.tick() // frees the cut-off opening
  await until(() => again.labels.merge === undefined)
  await again.approve()
  await again.writes(TEXT)
  expect(git(origin, "rev-parse", BRANCH)).not.toBe(pushed)
  expect(again.labels).toMatchObject({ pr: "14", "pr.head": git(origin, "rev-parse", BRANCH) })
  expect(again.labels["pr.push"]).toBeUndefined()
}, GIT_TIMEOUT)

test("an open PR from a branch of the same name that the runner didn't push (a fork's) isn't taken for its own", async () => {
  const gh = fakeGh()
  gh.prs.push({ number: 3, url: "https://github.com/acme/app/pull/3", title: "Theirs", state: "OPEN", isDraft: false, headRefName: BRANCH, headRefOid: "f".repeat(40) })
  const b = board({}, gh)
  await b.approve()
  await b.writes(TEXT)
  expect(gh.creates()).toHaveLength(1)
  expect(b.labels.pr).toBe("15")
}, GIT_TIMEOUT)

test("the opened event is posted before the labels, so a stop between them keeps the PR's address", async () => {
  const b = board()
  const label = b.store.label.bind(b.store)
  b.store.label = (id, set, unset) => (set.pr ? Promise.reject(new Error("stopped")) : label(id, set, unset))
  await b.approve()
  await b.writes(TEXT, () => b.gh.creates().length === 1)
  await until(() => b.store.posted.some((p) => p.labels?.kind === "pr"))
}, GIT_TIMEOUT)

// ---- review 4

/** DEV-9 approved, its description written, and its tests started and held until Jacob has moved it
 *  to Done: they then end with `code`. What it's left as, once all settles. */
async function doneDuringTests(text: string, code: number, settings: Labels = {}) {
  const b = board()
  const started = join(tmp, `started-${n}`)
  const go = join(tmp, `go-${n}`)
  b.store.relabel("1", { test: `touch ${started}; while [ ! -f ${go} ]; do sleep 0.05; done; exit ${code}`, ...settings })
  await b.approve()
  const sent = b.sent.length
  await b.writes(text, () => existsSync(started), false)
  b.store.relabel("9", { status: "done" })
  writeFileSync(go, "")
  await until(() => b.runner.idle())
  await b.runner.landed()
  return { b, sentSince: b.sent.slice(sent) }
}

test("moved to Done while its tests run, a description that names the board isn't asked for again, nor its status undone", async () => {
  for (const settings of [{}, { approval: "each-time" }] as Labels[]) {
    const { b, sentSince } = await doneDuringTests("Fixes DEV-9.", 0, settings)
    expect(b.labels.status).toBe("done")
    expect(b.labels["pr.text"]).toBeUndefined()
    expect(sentSince).toEqual([])
    expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  }
}, GIT_TIMEOUT)

test("moved to Done while its tests run, tests that then fail aren't sent to the worker, nor its status undone", async () => {
  const { b, sentSince } = await doneDuringTests(TEXT, 1)
  expect(b.labels.status).toBe("done")
  expect(sentSince).toEqual([])
  expect(b.store.posted.some((p) => p.labels?.kind === "merge-failed")).toBe(false)
}, GIT_TIMEOUT)

test("two failures in a row after a stop between push and pr.head still know the first push as the runner's", async () => {
  const gh = fakeGh()
  const first = board({}, gh)
  const label = first.store.label.bind(first.store)
  first.store.label = (id, set, unset) => (set["pr.head"] && !set["pr.state"] ? Promise.reject(new Error("stopped")) : label(id, set, unset))
  await first.approve()
  await first.writes(TEXT, () => git(origin, "branch", "--list", BRANCH) !== "")
  await until(() => first.labels.merge === "running")
  await first.runner.landed()
  const a = git(origin, "rev-parse", BRANCH)
  first.store.label = label
  commit(other, "c", "another teammate's\n")
  git(other, "push", "-q", "origin", "main")
  // origin refuses the next push once (a hook), as a network or a hook might
  const flag = join(tmp, `refuse-${n}`)
  writeFileSync(flag, "")
  writeFileSync(join(origin, "hooks", "pre-receive"), `#!/bin/sh\nif [ -f ${flag} ]; then rm ${flag}; echo refused >&2; exit 1; fi\n`, { mode: 0o755 })

  const again = board({}, gh, first.store)
  await again.runner.tick()
  await until(() => again.labels.merge === undefined)
  await again.approve()
  await again.writes(TEXT)
  expect(git(origin, "rev-parse", BRANCH)).toBe(a) // refused
  expect(again.labels["pr.head"]).toBe(a) // but the first push is known as the runner's
  await again.approve()
  await again.writes(TEXT)
  expect(git(origin, "rev-parse", BRANCH)).not.toBe(a)
  expect(again.labels).toMatchObject({ pr: "14", "pr.head": git(origin, "rev-parse", BRANCH) })
}, GIT_TIMEOUT)

// ---- review 5

test("a runner stopped before the description's message arrived gives the issue back, and a new a asks again", async () => {
  const gh = fakeGh()
  const first = board({}, gh)
  first.hold(new Promise<void>(() => {})) // text in the worker's prompt: it never arrives
  await first.approve()
  expect(first.labels["pr.text"]).toBeDefined()
  expect(first.labels["pr.sent"]).toBeUndefined()
  await first.runner.tick()
  expect(first.labels.review).toBe("pr") // this runner still has it on its way

  const again = board({}, gh, first.store)
  await again.runner.tick()
  await until(() => again.labels.review === "you")
  expect(again.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(again.labels["pr.text"]).toBeUndefined()
  expect(again.store.posted.at(-1)!.text).toContain("approve again")
  await again.approve()
  expect(again.sent.at(-1)).toContain("write the pull request's description")
  await until(() => again.labels["pr.sent"] === again.labels["pr.text"])
  await again.runner.tick()
  expect(again.labels.review).toBe("pr") // asked: nothing to give back
}, GIT_TIMEOUT)

test("moved back to In Progress during the opening, it drops review=pr, so its worker's next turn reaches Jacob", async () => {
  // during the description's turn
  const b = board()
  await b.approve()
  b.store.relabel("9", { status: "progress" })
  await b.writes(TEXT)
  expect(b.labels.status).toBe("progress")
  expect(b.labels.review).toBeUndefined()
  expect(b.gh.prCalls()).toHaveLength(0)
  b.store.relabel("9", { "turn.at": new Date().toISOString() })
  await b.writes(null)
  expect(b.labels.waiting).toBe("you")

  // queued behind another landing
  const q = board()
  let go!: () => void
  await q.approve()
  q.ahead(new Promise<void>((y) => (go = y)))
  await q.writes(TEXT, () => q.labels.merge === "running", false)
  q.store.relabel("9", { status: "progress" })
  go()
  await until(() => q.runner.idle())
  await q.runner.landed()
  expect(q.labels.status).toBe("progress")
  expect(q.labels.review).toBeUndefined()
}, GIT_TIMEOUT)

test("Jacob's a after his message took the first one back is a new approval: the description is asked for once that turn ends", async () => {
  const b = board()
  await b.approve()
  b.store.relabel("9", { "turn.at": new Date(Date.now() + 50).toISOString() }) // his message opened a turn of its own
  const sent = b.sent.length
  await b.runner.approve(b.store.issue("9"), repo)
  expect(b.labels).toMatchObject({ review: "handoff", "review.by": "you" })
  expect(b.labels["pr.text"]).toBeUndefined()
  await b.writes(null) // his message's turn ends
  expect(b.sent.length).toBe(sent + 1)
  expect(b.labels.review).toBe("pr")
  await b.writes(TEXT)
  expect(b.labels.pr).toBe("14")
}, GIT_TIMEOUT)

test("Closes names a Done sub-issue only when it landed on the branch, not one moved to Done with >", async () => {
  const b = board({}, fakeGh(), new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482" }, { text: "Add a retry" }),
    task("20", { parent: "9", status: "done", linear: "ENG-490" }, { text: "Landed" }),
    message("21", "20", "Merged.", { author: "runner", kind: "merged", into: BRANCH }),
    task("22", { parent: "9", status: "done", linear: "ENG-491" }, { text: "Moved with >" }),
  ]))
  await b.approve()
  expect(b.sent.at(-1)).toContain("Closes ENG-482, ENG-490")
  await b.writes(TEXT)
  expect(b.gh.creates()[0]!.input).toBe(`${TEXT}\n\nCloses ENG-482, ENG-490`)
  // The landed sub-issue is in the PR too (DEV-12726); the one moved with > isn't.
  expect(b.store.labels("20").pr).toBe("14")
  expect(b.store.labels("22").pr).toBeUndefined()
}, GIT_TIMEOUT)

// ---- review 6

test("a board read that fails while the description is asked for leaves it as it was: the error is his, nothing stranded", async () => {
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482" }, { text: "Add a retry" }),
    task("20", { parent: "9", status: "done", linear: "ENG-490" }, { text: "Landed" }),
    message("21", "20", "Merged.", { author: "runner", kind: "merged", into: BRANCH }),
  ])
  const b = board({}, fakeGh(), store)
  const thread = store.thread.bind(store)
  let fails = 1
  store.thread = (id: string) => (fails-- > 0 ? Promise.reject(new Error("the board didn't answer")) : thread(id))
  await b.runner.tick()
  await expect(b.runner.approve(store.issue("9"), repo)).rejects.toThrow("the board didn't answer")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["pr.text"]).toBeUndefined()
  await b.runner.tick()
  await b.runner.polled() // the look for PRs to link
  expect(b.runner.idle()).toBe(true)
  await b.approve()
  expect(b.sent.at(-1)).toContain("Closes ENG-482, ENG-490")
  await b.writes(TEXT)
  expect(b.labels.pr).toBe("14")
}, GIT_TIMEOUT)

// ---- the pieces

test("the push's lease names what was pushed last: a fetch can't fool it", async () => {
  const head = git(wt, "rev-parse", "HEAD")
  expect(await pushBranch({ repo, branch: BRANCH, head, lease: null })).toBe("pushed")
  expect(await pushBranch({ repo, branch: BRANCH, head, lease: null })).toBe("already") // a runner stopped after pushing
  git(other, "fetch", "-q", "origin")
  git(other, "checkout", "-q", BRANCH)
  commit(other, "theirs", "x\n")
  git(other, "push", "-q", "origin", BRANCH)
  git(repo, "fetch", "-q", "origin") // the remote-tracking ref moves: a plain lease would pass now
  commit(wt, "more", "y\n")
  await expect(pushBranch({ repo, branch: BRANCH, head: git(wt, "rev-parse", "HEAD"), lease: head })).rejects.toThrow("someone else pushed to it")
  await expect(pushBranch({ repo, branch: "new-one", head, lease: null }).then(() => pushBranch({ repo, branch: "new-one", head: git(wt, "rev-parse", "HEAD"), lease: null }))).rejects.toThrow("is on origin already")
}, GIT_TIMEOUT)

test("the PR's text: the Linear key in the title, Closes for it and the sub-issues', the rule told", () => {
  expect(prTitle("Add a retry", "ENG-482")).toBe("ENG-482 Add a retry")
  expect(prTitle("Add a retry", null)).toBe("Add a retry")
  expect(prBody(" Text.\n", ["ENG-482", "ENG-490"])).toBe("Text.\n\nCloses ENG-482, ENG-490")
  expect(prBody("Text.", [])).toBe("Text.")
  const ask = prTextForWorker({ file: "/r/.git/worktrees/x/board-pr.md", title: "Add a retry", template: ".github/pull_request_template.md", closes: [], priv: { keys: ["DEV"], linear: null } })
  expect(ask).toContain("`.github/pull_request_template.md`: follow it")
  expect(ask).toContain("Never write the board, its keys (DEV-…)")
  expect(ask).toContain("don't run `issue ready`")
  expect(ask).not.toContain("Closes")
})
