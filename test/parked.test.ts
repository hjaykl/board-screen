// Parked work in the runner (DEV-17906): with pr.open=manual an approval parks the issue (nothing
// pushed, no PR, its agent's tab closed, its worktree kept, its task open so Linear, which follows the
// PR, doesn't move), and O opens it later: its agent comes back to write the description, then the
// branch is rebased onto the latest main, tested and checked for the board before the draft opens. A
// conflict goes to the agent first, and its fix's approval opens the PR rather than parking it again.
// Real git with a real remote in a temporary folder, as test/pr.test.ts; the board, Rex and gh faked.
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
  readdirSync,
  readFileSync,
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
import {
  Actions,
  type Eyes,
} from "../src/actions"
import {
  keeperFacts,
  whereOf,
} from "../src/keeper"
import {
  columnOf,
  countsAs,
  family,
  hisReview,
  type Milestone,
  milestoneRows,
  needsYou,
  parentCantMove,
  passes,
  projectRows,
  subIssues,
  toProject,
} from "../src/model"
import {
  cantOpen,
  doneMark,
  opensLater,
  parkedMark,
} from "../src/parked"
import {
  enqueue,
  pending,
} from "../src/requests"
import { onWrite } from "../src/resurrect"
import { Runner } from "../src/runner"
import { familySummary } from "../src/sub-issues"
import { familyMark } from "../src/ui/board"
import { Watcher } from "../src/watch"
import { ensure } from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  issue,
  type Labels,
  project,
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
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-parked-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string, origin: string, other: string
const BRANCH = "eng-482-add-a-retry"
const URL = "git@github.com:acme/app.git"

// origin has main; the branch adds `retry`; a teammate (`other`) pushes to main later, in each test.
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
})

/** The teammate merges to main while it's parked: `file` with `text`. */
const mainMoves = (file = "b", text = "teammate's\n") => {
  commit(other, file, text)
  git(other, "push", "-q", "origin", "main")
}

type Pr = { headRefName: string; headRefOid: string; isDraft: boolean; number: number; state: string; title: string; url: string }

/** A gh that keeps the PRs it opened, as GitHub does. */
function fakeGh() {
  const prs: Pr[] = []
  const calls: { args: string[]; input?: string }[] = []
  const run: GhRun = async (args, o = {}) => {
    calls.push({ args, ...(o.input !== undefined ? { input: o.input } : {}) })
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "pr" && args[1] === "list") return { code: 0, stdout: JSON.stringify(prs.filter((p) => p.headRefName === args[args.indexOf("--head") + 1])), stderr: "" }
    if (args[0] === "pr" && args[1] === "create") {
      const number = 14 + prs.length
      const head = args[args.indexOf("--head") + 1]!
      prs.push({ number, url: `https://github.com/acme/app/pull/${number}`, title: args[args.indexOf("--title") + 1]!, state: "OPEN", isDraft: true, headRefName: head, headRefOid: git(origin, "rev-parse", head) })
      return { code: 0, stdout: `https://github.com/acme/app/pull/${number}\n`, stderr: "" }
    }
    if (args[0] === "api" && args[1] === "graphql" && args.some((a) => a.includes("pullRequests("))) return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } } }), stderr: "" }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return { run, calls, prCalls: () => calls.filter((c) => c.args[0] === "pr"), creates: () => calls.filter((c) => c.args[1] === "create") }
}

const later = () => new Date(Date.now() + 1000).toISOString()
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(10)
  expect(ok()).toBe(true)
}

/** DEV-9 in Jacob's review, its worker idle in block:w, in a project with pull requests on, opened by
 *  hand (pr.open=manual), its project's tests `test` (none unless it says); a runner over it with a fake
 *  gh and a fake Rex, whose resurrection opens block:back. */
function board(o: { extra?: Labels; test?: string; store?: FakeStore; resume?: () => Promise<{ block_id: string; session_id: string }>; spawn?: () => Promise<{ block_id: string; session_id: string }> } = {}) {
  const store =
    o.store ??
    new FakeStore([
      project("1", "p", { test: o.test ?? "none", prs: "on", "pr.open": "manual" }),
      task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: BRANCH, linear: "ENG-482", resume: JSON.stringify(["claude", "--resume", "conv-9"]), ...o.extra }, { text: "Add a retry" }),
    ])
  const gh = fakeGh()
  const sent: string[] = []
  const resumed: string[] = []
  let rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  let closed: string[] = []
  const answers: Record<string, string> = {}
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async (b) => answers[b] ?? "",
    spawn: async () => (o.spawn ? await o.spawn() : { block_id: "block:rev", session_id: "s" }),
    closeTab: async (b) => (closed.push(b), (rows = rows.filter((r) => r.block_id !== b)), true),
    paneExists: async () => true,
    deliver: async (_row, text) => void sent.push(text),
    resume: async (r) => (resumed.push(r.cwd), o.resume ? await o.resume() : { block_id: "block:back", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
    github: new GitHub(gh.run),
    waits: [],
  })
  const s = store
  const pane = () => s.labels("9")["rex.block"]
  return {
    store: s,
    sent,
    runner,
    gh,
    resumed,
    closed: () => closed,
    get labels() {
      return s.labels("9")
    },
    /** Rex lists these panes (a turn ending, a tab closed by hand). */
    rows(r: any[]) {
      rows = r
    },
    /** Rex lists the agent's pane now (one brought back). */
    listed() {
      rows = [{ block_id: pane()!, session_id: "s", state: "idle", agent: "claude" }]
    },
    /** Jacob's `a`. */
    async approve() {
      await runner.tick()
      await runner.approve(s.issue("9"), repo)
      await until(() => runner.idle())
    },
    /** Jacob's `O` (or `issue pr`), queued and taken by the runner, its agent brought back and listed. */
    async openIt() {
      await runner.handle({ kind: "openPr", issue: "9", repo })
      await runner.started()
      this.listed()
      await runner.tick()
      await until(() => runner.idle())
    },
    /** The file the worker was told to write its description to. */
    file: () => sent.at(-1)!.match(/Write it to `([^`]+)`/)![1]!,
    /** The worker writes its description and its turn ends; the opening settles. */
    async writes(text: string) {
      writeFileSync(this.file(), text)
      rows = [{ block_id: pane()!, session_id: "s", state: "done", agent: "claude", since: later() }]
      answers[pane()!] = "Written."
      await runner.tick()
      await until(() => runner.idle())
      await runner.landed()
      rows = [{ block_id: pane()!, session_id: "s", state: "idle", agent: "claude" }]
    },
  }
}

const TEXT = "Retries the fetch three times before giving up.\n\nTested: a unit test for the retry."

test("approving under pr.open=manual parks it: nothing pushed, no PR, its tab closed, its worktree kept, its task open", async () => {
  const b = board()
  await b.approve()
  expect(b.labels.parked).toBeDefined()
  expect(b.labels.status).toBe("review")
  for (const k of ["review", "review.by", "approved", "waiting", "rex.block", "pr", "pr.text", "turn.at", "merge"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.closed()).toEqual(["block:w"])
  expect(b.sent).toEqual([]) // nobody asked for a description
  expect(b.gh.prCalls()).toEqual([])
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(existsSync(wt)).toBe(true)
  expect(git(wt, "log", "--format=%s", "-1")).toBe("Retry the fetch")
  const event = b.store.posted.at(-1)!
  expect(event.labels).toMatchObject({ author: "runner", kind: "parked" })
  expect(event.text).toContain("**Approved, and parked**")
  expect(event.text).toContain(`${BRANCH} is kept as it is`)
  // Parked, not a Needs-you row, and its resume kept for O.
  const issue = b.store.issue("9")
  expect(issue.parked).toBe(b.labels.parked!)
  expect(needsYou([issue])).toEqual([])
  expect(b.labels.resume).toBeDefined()
  // Linear follows the merge, not the board: the task stays open (Done would complete it) and the
  // runner's looks leave it where it is.
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.store.completed).toEqual([])
  expect(b.labels["done.at"]).toBeUndefined()
  expect(b.store.issue("9").status).toBe("review")
  expect(b.labels.linear).toBe("ENG-482")
}, GIT_TIMEOUT)

test("O brings its agent back for the description, then rebases onto the latest main, tests, checks and opens the draft", async () => {
  // The tests pass only with the teammate's commit under the branch: they run after the rebase.
  const b = board({ test: "test -f b && test -f retry" })
  await b.approve()
  mainMoves()
  await b.openIt()
  expect(b.resumed).toHaveLength(1) // its conversation, in its worktree
  expect(b.labels["parked.open"]).toBeDefined()
  expect(b.labels.parked).toBeUndefined() // the opening has started: no longer parked
  expect(b.labels).toMatchObject({ review: "pr", "rex.block": "block:back", approved: "jacob" })
  expect(b.sent.at(-1)).toContain("write the pull request's description")
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  await b.writes(TEXT)
  const head = git(wt, "rev-parse", "HEAD")
  expect(git(origin, "rev-parse", BRANCH)).toBe(head)
  expect(git(wt, "log", "--format=%s", "-3").split("\n")).toEqual(["Retry the fetch", "b", "a"])
  expect(b.gh.creates()).toHaveLength(1)
  expect(b.gh.creates()[0]!.args).toContain("--draft")
  expect(b.labels).toMatchObject({ status: "review", review: "pr", pr: "14", "pr.state": "draft" })
  expect(b.labels["parked.open"]).toBeUndefined()
  const texts = b.store.posted.map((p) => p.text)
  expect(texts.some((t) => t.startsWith("**Opening its pull request**: claude comes back to write the description"))).toBe(true)
}, GIT_TIMEOUT)

test("a commit made while parked isn't opened on the old approval: O sends it to his review, and his a checks it, so the leak check finds it", async () => {
  const b = board()
  await b.approve()
  const approved = b.labels["parked.head"]
  expect(approved).toBe(git(wt, "rev-parse", "HEAD"))
  commit(wt, "c", "// DEV-31\n", "A small change while parked")
  await b.openIt()
  // Not resurrected for a description, nothing pushed: his review, saying why.
  expect(b.resumed).toEqual([])
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(b.gh.prCalls()).toEqual([])
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  for (const k of ["parked", "parked.head", "parked.block"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.labels["parked.open"]).toBeDefined() // his a opens it rather than parking it again
  expect(b.store.posted.at(-1)!.text).toContain("**Its branch moved since you approved it**")
  expect(b.store.issue("9").parked).toBeNull()
  // His a: the leak check of its commits finds the later one, and it's the agent's (its tab closed at
  // parking: A starts one, as for any stopped agent).
  await b.approve()
  expect(b.gh.prCalls()).toEqual([])
  expect(b.store.posted.at(-1)!.text).toContain("it names the board: DEV-31")
  expect(b.labels.status).toBe("progress")
  expect(b.labels["parked.open"]).toBeDefined()
}, GIT_TIMEOUT)

test("writing to a parked issue brings its agent back for a small change, and keeps that tab; O then sends the unreviewed commit to his review, and his a opens it", async () => {
  const b = board()
  await b.approve()
  expect(b.labels["rex.block"]).toBeUndefined()
  const watcher = new Watcher(b.store)
  watcher.see([])
  const eyes: Eyes = { say: () => {}, listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const was = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = state
  try {
    expect(await new Actions(b.store, eyes).message(b.store.issue("9"), "Rename the flag to --retries", repo)).toBe("resurrected")
  } finally {
    process.env.BOARD_SCREEN_STATE = was
  }
  const asked = pending(state).map((q) => q.req)
  expect(asked).toEqual([{ kind: "resurrect", issue: "9", repo }])
  await b.runner.handle(asked[0]!)
  await b.runner.started()
  expect(b.resumed).toHaveLength(1)
  expect(b.labels["rex.block"]).toBe("block:back")
  b.listed()
  await b.runner.tick()
  await until(() => b.runner.idle())
  const prompts = join(state, "prompts")
  expect(readdirSync(prompts).map((f) => readFileSync(join(prompts, f), "utf8")).join("\n")).toContain("Rename the flag to --retries")
  // It makes the change and its turn ends: it's still parked, and the tab it came back in stays.
  commit(wt, "retry", "retry(retries)\n", "Rename the flag")
  b.rows([{ block_id: "block:back", session_id: "s", state: "done", agent: "claude", since: later() }])
  await b.runner.tick()
  await until(() => b.runner.idle())
  b.rows([{ block_id: "block:back", session_id: "s", state: "idle", agent: "claude" }])
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.closed()).toEqual(["block:w"])
  expect(b.labels["rex.block"]).toBe("block:back")
  expect(b.store.issue("9").parked).toBe(b.labels.parked!)
  // O: the branch moved since the approval, so no PR on it.
  await b.runner.handle({ kind: "openPr", issue: "9", repo })
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.gh.prCalls()).toEqual([])
  expect(b.labels).toMatchObject({ status: "review", review: "you" })
  // His a: the description, then the draft, with the change on it.
  await b.approve()
  await b.writes(TEXT)
  expect(b.gh.creates()).toHaveLength(1)
  expect(git(origin, "log", "--format=%s", "-1", BRANCH)).toBe("Rename the flag")
}, GIT_TIMEOUT)

/** Parked, then Jacob writes and its agent comes back (block:back), commits a change and hands it off. */
async function handsOffWhileParked(b: ReturnType<typeof board>) {
  await b.approve()
  await b.runner.handle({ kind: "resurrect", issue: "9", repo })
  await b.runner.started()
  b.listed()
  await b.runner.tick()
  await until(() => b.runner.idle())
  commit(wt, "retry", "retry(retries)\n", "Rename the flag")
  enqueue({ kind: "ready", issue: "", block: "block:back", text: "Renamed the flag.", id: "h1" }, state)
  await b.runner.tick()
  await until(() => b.runner.idle())
}

test("a hand-off while parked ends parking: its reviewer reviews it afresh, and it's no longer drawn as approved", async () => {
  const b = board()
  await handsOffWhileParked(b)
  for (const k of ["parked", "parked.head", "parked.block"] as const) expect(b.labels[k]).toBeUndefined()
  expect(b.labels).toMatchObject({ status: "review", review: "agent" })
  const i = b.store.issue("9")
  expect(i.parked).toBeNull()
  expect(columnOf(i, new Map())).toBe("review")
}, GIT_TIMEOUT)

test("a hand-off while parked whose reviewer doesn't start is Jacob's review, which a approves", async () => {
  const b = board({ spawn: async () => Promise.reject(new Error("Rex is down")) })
  await handsOffWhileParked(b)
  for (const k of ["parked", "parked.head", "parked.block"] as const) expect(b.labels[k]).toBeUndefined()
  const i = b.store.issue("9")
  expect(i.parked).toBeNull()
  expect(b.labels).toMatchObject({ status: "review", review: "you" })
  expect(hisReview(i)).toBe(true)
  expect(needsYou([i]).map((n) => n.kind)).toEqual(["review"])
}, GIT_TIMEOUT)

test("asking for changes on, or a move of, an issue with parked labels left takes them off", async () => {
  const left = { parked: "2026-12-14T10:00:00Z", "parked.head": "abc", "parked.block": "block:old" }
  const b = board({ extra: left })
  const watcher = new Watcher(b.store)
  watcher.see([])
  const eyes: Eyes = { say: () => {}, listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const was = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = state
  try {
    const actions = new Actions(b.store, eyes)
    // In his review (review=you) with parked labels left over: x.
    await actions.requestChanges(b.store.issue("9"), "Name it --retries", repo)
    for (const k of ["parked", "parked.head", "parked.block"] as const) expect(b.labels[k]).toBeUndefined()
    expect(b.labels.status).toBe("progress")
    // Left over again, then moved back into review by hand (>): not read as parked.
    b.store.relabel("9", left)
    await actions.move(b.store.issue("9"), "review", repo)
    for (const k of ["parked", "parked.head", "parked.block"] as const) expect(b.labels[k]).toBeUndefined()
    expect(b.store.issue("9").parked).toBeNull()
  } finally {
    process.env.BOARD_SCREEN_STATE = was
  }
}, GIT_TIMEOUT)

test("an agent resurrected by hand while parked, with nothing to say, isn't closed by the next look", async () => {
  const b = board()
  await b.approve()
  await b.runner.handle({ kind: "resurrect", issue: "9", repo })
  await b.runner.started()
  b.listed()
  await b.runner.tick()
  await until(() => b.runner.idle())
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.closed()).toEqual(["block:w"])
  expect(b.labels["rex.block"]).toBe("block:back")
  expect(onWrite({ status: "review", block: null, running: false, resume: true, parked: true })).toBe("resurrect")
  expect(onWrite({ status: "review", block: null, running: false, resume: false, parked: true })).toBe("post")
  expect(onWrite({ status: "review", block: null, running: false, resume: true })).toBe("post")
}, GIT_TIMEOUT)

test("a conflict on O goes to the agent before any PR opens; the fix's approval opens it rather than parking again", async () => {
  const b = board()
  await b.approve()
  mainMoves("retry", "the teammate's own retry\n") // the same file: the rebase conflicts
  await b.openIt()
  await b.writes(TEXT)
  expect(b.gh.creates()).toHaveLength(0)
  expect(git(origin, "branch", "--list", BRANCH)).toBe("")
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob" })
  expect(b.sent.at(-1)).toContain("conflict")
  expect(b.labels["parked.open"]).toBeDefined()
  // The agent rebases and resolves it; Jacob approves its hand-off.
  git(wt, "fetch", "-q", "origin")
  git(wt, "reset", "-q", "--hard", "origin/main")
  commit(wt, "retry", "retry() three times\n", "Retry the fetch, after the teammate's")
  b.store.relabel("9", { status: "review", review: "you", waiting: "you", "turn.at": undefined })
  await b.approve()
  expect(b.labels.parked).toBeUndefined()
  expect(b.labels.review).toBe("pr")
  await b.writes(TEXT)
  expect(b.gh.creates()).toHaveLength(1)
  expect(git(origin, "rev-parse", BRANCH)).toBe(git(wt, "rev-parse", "HEAD"))
  expect(b.labels).toMatchObject({ pr: "14", "pr.state": "draft" })
  expect(b.labels["parked.open"]).toBeUndefined()
}, GIT_TIMEOUT)

test("uncommitted work at the approval isn't parked: it's the agent's, as an opening's would be", async () => {
  const b = board()
  writeFileSync(join(wt, "half"), "not committed\n")
  await b.approve()
  expect(b.labels.parked).toBeUndefined()
  expect(b.labels.status).toBe("progress")
  expect(b.sent.at(-1)).toContain("uncommitted changes")
  expect(b.closed()).toEqual([])
}, GIT_TIMEOUT)

test("a parked agent's tab a stop left open is closed on the next look", async () => {
  const b = board({ extra: { parked: "2026-12-14T10:00:00Z", "parked.block": "block:w" } })
  b.store.relabel("9", { review: undefined, waiting: undefined })
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.closed()).toEqual(["block:w"])
  expect(b.labels["rex.block"]).toBeUndefined()
  expect(b.labels["parked.block"]).toBeUndefined()
  expect(b.labels.parked).toBe("2026-12-14T10:00:00Z")
}, GIT_TIMEOUT)

test("an agent that can't come back gives O up, saying so: still parked, O tries again", async () => {
  const b = board({ resume: async () => Promise.reject(new Error("Rex is down")) })
  await b.approve()
  await b.runner.handle({ kind: "openPr", issue: "9", repo })
  await b.runner.started()
  await b.runner.tick()
  await until(() => b.runner.idle())
  expect(b.labels["parked.open"]).toBeUndefined()
  expect(b.labels.parked).toBeDefined()
  expect(b.store.posted.at(-1)!.text).toContain("**Its pull request isn't opened**: claude didn't come back")
  expect(b.gh.prCalls()).toEqual([])
  // O again tries again: its agent is brought back afresh.
  await b.runner.handle({ kind: "openPr", issue: "9", repo })
  await b.runner.started()
  expect(b.resumed).toHaveLength(2)
}, GIT_TIMEOUT)

test("O on an issue that isn't parked, or whose PR is being opened already, is refused", async () => {
  const b = board()
  await expect(b.runner.handle({ kind: "openPr", issue: "9", repo })).rejects.toThrow("DEV-9 isn't parked")
  await b.approve()
  await b.runner.handle({ kind: "openPr", issue: "9", repo })
  await expect(b.runner.handle({ kind: "openPr", issue: "9", repo })).rejects.toThrow("DEV-9's pull request is already being opened")
  await b.runner.started()
}, GIT_TIMEOUT)

test("the rules and words: manual only when it says, the marks of parked and done work, what O refuses", () => {
  expect(opensLater("manual")).toBe(true)
  expect(opensLater(" Manual ")).toBe(true)
  for (const v of [null, "auto", "", "manaul"]) expect(opensLater(v)).toBe(false)
  const now = Date.parse("2026-12-17T12:00:00Z")
  expect(parkedMark("2026-12-14T12:00:00Z", now)).toEqual({ s: "⏸ parked · branch · 3d", short: "⏸ parked 3d", his: false })
  expect(doneMark({ merged: 14, landed: null, pushed: false })).toEqual({ s: "◇ merged #14", short: "◇ #14", his: false })
  expect(doneMark({ merged: null, landed: "main", pushed: false })).toEqual({ s: "● main (not pushed)", short: "● not pushed", his: true })
  expect(doneMark({ merged: null, landed: "main", pushed: true })).toBeNull()
  expect(doneMark({ merged: null, landed: null, pushed: false })).toBeNull()
  expect(cantOpen({ key: "DEV-9", parked: false, asked: false, merging: false })).toContain("isn't parked")
  expect(cantOpen({ key: "DEV-9", parked: true, asked: true, merging: false })).toContain("already being opened")
  expect(cantOpen({ key: "DEV-9", parked: true, asked: false, merging: false })).toBeNull()
})

test("a parked issue is in Done though In Review, not his review, and the state filter finds it; a label a move left means nothing", () => {
  const parked = issue("9", { status: "review", review: null, parked: "2026-12-16T09:00:00Z" })
  const other = issue("10", { status: "review", review: "you" })
  expect(columnOf(parked, new Map())).toBe("done")
  expect(hisReview(parked)).toBe(false)
  expect(whereOf(parked)).toStartWith("Parked")
  const f = { team: null, project: null, repo: null, query: "", state: "parked" }
  expect(passes(parked, f)).toBe(true)
  expect(passes(other, f)).toBe(false)
  // Read from its labels: only In Review with no review stage.
  const moved = new FakeStore([task("11", { status: "progress", parked: "2026-12-16T09:00:00Z" }), task("12", { status: "review", review: "pr", parked: "2026-12-16T09:00:00Z" })])
  expect(moved.issue("11").parked).toBeNull()
  expect(moved.issue("12").parked).toBeNull()
  // Its agent's answer to something Jacob wrote still reaches him, as a reply.
  expect(needsYou([parked])).toEqual([])
  expect(needsYou([{ ...parked, waitingYou: true, waitingSince: "2026-12-16T10:00:00Z" }]).map((n) => n.kind)).toEqual(["reply"])
})

test("parked work is drawn in Done but counts as In Review: a milestone isn't finished, a project still has work, a parent says 3/4 · 1 parked", () => {
  const at = "2026-12-16T09:00:00Z"
  const p = (id: string, o: Parameters<typeof issue>[1] = {}) => issue(id, { project: "board", milestone: "laptop", ...o })
  const parked = p("4", { status: "review", review: null, parked: at })
  const done = [p("1", { status: "done" }), p("2", { status: "done" }), p("3", { status: "done" })]
  const issues = [...done, parked]
  const kids = subIssues(issues)
  expect(columnOf(parked, kids)).toBe("done") // where it's drawn
  expect(countsAs(parked, kids)).toBe("review") // what it counts as
  // The milestone: 3/4, not finished, so it stays current and its issues still start first.
  const ms: Milestone = { id: "m", project: "board", slug: "laptop", name: "Laptop", doneWhen: "", order: 1, target: null, createdAt: at }
  expect(milestoneRows("board", [ms], issues)[0]).toMatchObject({ done: 3, total: 4, finished: false, current: true })
  // Home: the project still has work in flight, 3 of 4 done; all parked, it stays too.
  const board = toProject(project("100", "board"), null)!
  expect(projectRows({ projects: [board], issues, working: new Set() }).map((r) => [r.done, r.total])).toEqual([[3, 4]])
  expect(projectRows({ projects: [board], issues: [parked], working: new Set() }).map((r) => [r.done, r.total])).toEqual([[0, 1]])
  // The keeper's (and so the lead's) count.
  expect(keeperFacts({ issues, since: null, slug: "board" })).toMatchObject({ done: 3, total: 4 })
  // A parent whose last open sub-issue is parked: drawn in Done, as its sub-issues are, but not done.
  const parent = p("10", { status: "progress", milestone: null })
  const subs = issues.map((i) => ({ ...i, parent: "10", milestone: null }))
  const fam = subIssues([parent, ...subs])
  expect(columnOf({ ...parent, status: "todo" }, fam)).toBe("done")
  expect(countsAs({ ...parent, status: "todo" }, fam)).toBe("review")
  expect(parentCantMove({ ...parent, status: "todo" }, "done", fam)).toContain("has open sub-issues")
  const f = family(parent, fam, new Set())!
  expect(f).toMatchObject({ done: 3, total: 4, parked: 1 })
  expect(familyMark({ s: "", c: "" } as any, f)).toMatchObject({ s: "3/4 · 1 parked", short: "3/4 ⏸1" })
  expect(familySummary(parent, fam)).toEqual({ s: "3/4 · 1 parked", short: "3/4 ⏸1" })
  // With none parked, as before.
  const plain = family(parent, subIssues([parent, ...done.map((i) => ({ ...i, parent: "10" }))]), new Set())!
  expect(familyMark({ s: "", c: "" } as any, plain).s).toBe("3/3")
})
