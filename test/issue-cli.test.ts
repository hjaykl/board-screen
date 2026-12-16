// bin/issue as an agent runs it: a process of its own, with only its pane ($REX_BLOCK) or its branch to
// say which issue it's on, talking through the queue to a runner over the fake board here.
import {
  afterEach,
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  lock,
  pending,
  unlock,
} from "../src/requests"
import { Runner } from "../src/runner"
import {
  FakeStore,
  message,
  project,
  task,
} from "./fakes"

const CLI = join(import.meta.dir, "../bin/issue")
const temp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`))

/** `issue …` run to its end: in `cwd`, in the pane `block` when given, with `stdin` to read. */
async function issue(dir: string, args: string[], o: { block?: string; cwd?: string; stdin?: string; env?: Record<string, string> } = {}) {
  const p = Bun.spawn([CLI, ...args], { cwd: o.cwd ?? dir, env: { ...process.env, BOARD_SCREEN_STATE: dir, REX_BLOCK: o.block ?? "", ...o.env }, stdin: new Blob([o.stdin ?? ""]), stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { out: out.trim(), err: err.trim(), code }
}

const closing: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closing.splice(0)) await close()
})

/** A runner looking at DEV-7 (claude in block:a, on branch add-a-retry), DEV-8 (in review) and DEV-9 (done, pi in
 *  block:c, at work, so the runner doesn't clear up after it), in a project with no agent review, so a hand-off is Jacob's at once. It holds the lock
 *  as a running one does. The next message on the board is #100. `log`: it keeps a daily log. */
function board(log = false) {
  const dir = temp("issue-cli")
  const store = new FakeStore(
    [
      project("1", "screen", { "review.agent": "off" }),
      task("7", { status: "progress", agent: "claude", project: "screen", "rex.block": "block:a", branch: "add-a-retry" }, { text: "Do it\nThe details." }),
      message("20", "7", "Please file a follow-up."),
      task("8", { status: "review", review: "you", project: "screen" }),
      task("9", { status: "done", agent: "pi", project: "screen", "rex.block": "block:c" }),
    ],
    { nextId: 100 },
  )
  const row = (block_id: string, agent: string, state: string) => ({ block_id, session_id: "s", state, agent })
  const runner = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir, ...(log ? { log: { channel: "log", export: null } } : {}) }, dir, temp("issue-cli-worktrees"), { listAgents: async () => [row("block:a", "claude", "idle"), row("block:c", "pi", "working")] })
  expect(lock(dir)).toBe(true)
  // Its looks, as Runner.run has them, but without the second between.
  let open = true
  const looking = (async () => {
    while (open) {
      await runner.tick()
      await Bun.sleep(20)
    }
  })()
  closing.push(async () => {
    open = false
    await looking
    unlock(dir)
  })
  return { dir, store }
}

test("an agent reads its thread, files an issue and hands off, each through the runner", async () => {
  const { dir, store } = board()
  const me = { block: "block:a" }

  const thread = await issue(dir, ["thread"], me)
  expect(thread).toMatchObject({ code: 0, err: "" })
  expect(thread.out).toStartWith("# DEV-7: Do it\n\nStatus: progress\n\nThe details.\n\n## jacob · 2026-12-14 10:00 UTC · #20\n\nPlease file a follow-up.")

  const filed = await issue(dir, ["new", "A", "follow-up", "--body", "-", "--needs", "DEV-8"], { ...me, stdin: "Why it matters.\n" })
  expect(filed).toEqual({ code: 0, err: "", out: "filed DEV-100: A follow-up (Backlog, project screen)" })
  expect(store.created).toMatchObject([{ text: "A follow-up\n\nWhy it matters.", labels: { status: "backlog", from: "DEV-7", project: "screen" }, needs: ["8"] }])
  expect((await issue(dir, ["thread", "--since", "20"], me)).out).toContain("filed DEV-100: A follow-up")

  const ready = await issue(dir, ["ready", "-"], { ...me, stdin: "Did it.\n\nTests pass.\n" })
  expect(ready).toEqual({ code: 0, err: "", out: "issue: handed off; it is In Review with your summary on its thread" })
  expect(store.posted.at(-1)).toMatchObject({ id: "7", text: "Did it.\n\nTests pass.", labels: { author: "claude", kind: "summary" } })
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(pending(dir)).toEqual([])
}, 30000)

test("an agent logs a decision in today's log through the runner (DEV-12640)", async () => {
  const { dir, store } = board(true)
  const logged = await issue(dir, ["log", "--decision", "-"], { block: "block:a", stdin: "Kept the old key.\n" })
  expect(logged).toEqual({ code: 0, err: "", out: "logged in today's log, as a decision of DEV-7 (project screen)" })
  expect(store.posted.filter((p) => p.labels?.entry === "decision")).toMatchObject([{ text: "DEV-7 Do it: Kept the old key.", labels: { entry: "decision", project: "screen", author: "claude" } }])
  expect(await issue(dir, ["log", "--meeting", "x"], { block: "block:a" })).toMatchObject({ code: 2, err: expect.stringContaining("no option --meeting") })
}, 30000)

test("a refusal is the agent's to see: said on stderr, with a failing exit", async () => {
  const { dir, store } = board()
  const done = { block: "block:c" }
  expect(await issue(dir, ["ready", "Again."], done)).toMatchObject({ code: 1, out: "", err: expect.stringContaining("the runner couldn't hand it off: DEV-9 is already done") })
  expect(await issue(dir, ["new", "Late"], done)).toEqual({ code: 1, out: "", err: "issue: DEV-9 is done, so nothing is filed from it" })
  expect([store.posted, store.created]).toEqual([[], []])
}, 30000)

test("outside an agent's pane the issue is its branch's, issue-<n> or another name; with neither, it says it can't tell", async () => {
  const { dir } = board()
  const repo = temp("issue-cli-repo")
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "issue-8")
  git("commit", "-q", "--allow-empty", "-m", "first")
  expect((await issue(dir, ["thread"], { cwd: repo })).out).toStartWith("# DEV-8: #8")
  // A branch named from the title (pull requests on, DEV-13335): the issue whose branch label it is.
  git("checkout", "-q", "-b", "add-a-retry")
  expect((await issue(dir, ["thread"], { cwd: repo })).out).toStartWith("# DEV-7: Do it")
  git("checkout", "-q", "-b", "elsewhere")
  expect(await issue(dir, ["thread"], { cwd: repo })).toMatchObject({ code: 1, err: "issue: no issue is on branch elsewhere" })
  git("checkout", "-q", "--detach")
  expect(await issue(dir, ["thread"], { cwd: repo })).toMatchObject({ code: 1, err: expect.stringContaining("can't tell which issue this is") })
}, 30000)

test("with no runner, a hand-off, a new issue and a log entry wait in the queue for it; a thread can't be read", async () => {
  const dir = temp("issue-cli")
  const me = { block: "block:a" }
  expect(await issue(dir, ["ready", "Did", "it."], me)).toMatchObject({ code: 0, out: expect.stringContaining("queued; the board's runner isn't running") })
  expect(await issue(dir, ["new", "More", "--status", "todo"], me)).toMatchObject({ code: 0, out: expect.stringContaining("it's filed when it starts") })
  expect(await issue(dir, ["thread"], me)).toMatchObject({ code: 1, err: expect.stringContaining("the board's runner isn't running") })
  expect(await issue(dir, ["log", "Noted."], me)).toEqual({ code: 0, err: "", out: "issue: queued; the board's runner isn't running, so it's logged when it starts" })
  expect(pending(dir).map((q) => q.req)).toMatchObject([
    { kind: "ready", block: "block:a", text: "Did it." },
    { kind: "file", block: "block:a", title: "More", status: "todo" },
    { kind: "log", block: "block:a", text: "Noted.", entry: "note" },
  ])
}, 30000)

test("asked wrongly, it says how to ask and queues nothing", async () => {
  const dir = temp("issue-cli")
  for (const args of [[], ["reday"], ["ready"], ["new"], ["thread", "all"], ["log"], ["runner", "stop"]]) {
    const r = await issue(dir, args, { block: "block:a" })
    expect([args, r.code]).toEqual([args, 2])
    expect(r.err).toContain('usage: issue ready "what changed"')
  }
  expect(await issue(dir, ["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("issue thread [--since <id>]") })
  expect(existsSync(join(dir, "queue"))).toBe(false)
}, 30000)

// DEV-334: Jacob's commands read the board as the screen does, with credentials bin/issue finds in
// ~/.config/vb (VB_SETTINGS, none under test); without them they say so and touch nothing.
test("Jacob's commands with no board to reach say so; an agent's new still goes to the runner", async () => {
  const dir = temp("issue-cli")
  const none = { env: { BOARD_URL: "", BOARD_TOKEN: "" } }
  for (const args of [["list"], ["move", "DEV-1", "done"]]) expect(await issue(dir, args, none)).toMatchObject({ code: 1, err: expect.stringContaining("issue: no board to reach") })
  expect(await issue(dir, ["new", "More"], { ...none, block: "block:a" })).toMatchObject({ code: 0, out: expect.stringContaining("it's filed when it starts") })
  expect(await issue(dir, ["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("issue move DEV-n backlog|todo|progress|review|done [--yes]") })
}, 30000)

// Review: a board that can't be read made `issue new` the agent's, which then said only that it
// couldn't tell the issue; the board's own error is said too.
test("new where the board can't be read and no issue is known says why the board couldn't be read", async () => {
  const dir = temp("issue-cli")
  const r = await issue(dir, ["new", "More"]) // the tests' board address: nothing listens
  expect(r.code).toBe(1)
  expect(r.err).toStartWith("issue: can't tell which issue this is: not in an agent's Rex pane, nor on an issue's branch; and as Jacob's, the board couldn't be read: ")
}, 30000)
