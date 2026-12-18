// The Watcher (src/watch.ts) and Jacob's actions (`Actions`, src/actions.ts), over the fake board. The
// Watcher takes its listing of panes as `WatcherDeps`: its tests drive `look()` with a fake one, or take
// the panes with `see(rows)` (the look's second half).

import {
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import { writeStatus } from "../src/requests"
import { Runner } from "../src/runner"
import {
  Actions,
  changesForWorker,
  questionForWorker,
} from "../src/actions"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

/** DEV-15, waiting on DEV-12, with a watcher; `did`: what the watcher wrote on the board, in order. */
function world(labels: Labels) {
  const store = new FakeStore([task("12"), task("15", labels, { task: { needs: ["12"] } }), task("901")])
  const did = () =>
    store.board.writes.map((w) => {
      if (w.kind === "reply") return `reply${w.labels?.kind ? ` (${w.labels.kind})` : ""}: ${w.text}`
      if (w.kind === "label") return `label: ${JSON.stringify(w.set)} -${w.unset.join(",")}`
      return w.kind === "needs" ? `needs: ${w.needs.join(",") || "none"}` : w.kind
    })
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher), issue: store.issue("15"), did }
}

test("Done asks first while the issue still waits on others", async () => {
  const { watcher, actions, issue } = world({ status: "review" })
  expect(await actions.beforeDone(issue, "/nowhere")).toEqual({ question: "DEV-15 still waits on DEV-12: Done anyway?", drop: ["12"] })
})

test("Done on an issue whose repo isn't there says its branch can't be checked, not nothing (DEV-9967)", async () => {
  const { watcher, actions, issue } = world({ status: "review", branch: "issue-15" })
  expect(await actions.beforeDone(issue, "/nowhere", "the config has no repo `nope`: it has alpha")).toEqual({
    question: "DEV-15 still waits on DEV-12, and couldn't tell whether issue-15 is on main (the config has no repo `nope`: it has alpha): Done anyway?",
    drop: ["12"],
  })
})

// DEV-12755: with pull requests on, Done asks about commits not on origin/main, fetched first, so a
// PR that merged a moment ago isn't asked about; a fetch that fails falls back to the last one, said.
test("with pull requests on, Done fetches first: a branch merged on the remote isn't asked about", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "board-screen-done-"))
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim()
  const origin = join(tmp, "origin.git"), repo = join(tmp, "proj")
  git(tmp, "init", "-q", "--bare", "-b", "main", origin)
  git(tmp, "clone", "-q", origin, repo)
  git(repo, "commit", "-q", "--allow-empty", "-m", "first")
  git(repo, "push", "-q", "origin", "main")
  git(repo, "checkout", "-q", "-b", "issue-15")
  git(repo, "commit", "-q", "--allow-empty", "-m", "the work")
  git(repo, "checkout", "-q", "main")
  const store = new FakeStore([project("1", "p", { prs: "on" }), task("15", { status: "review", project: "p", branch: "issue-15" })])
  const actions = new Actions(store, new Watcher(store))
  const issue = store.issue("15")
  expect(await actions.beforeDone(issue, repo)).toEqual({ question: "issue-15 has 1 commit not on origin/main: Done anyway?", drop: [] })
  git(repo, "push", "-q", "origin", "issue-15:main") // its PR merged, on GitHub
  expect(await actions.beforeDone(issue, repo)).toBeNull()
  git(repo, "checkout", "-q", "-b", "issue-16", "issue-15")
  git(repo, "commit", "-q", "--allow-empty", "-m", "more")
  git(repo, "remote", "set-url", "origin", join(tmp, "gone.git"))
  store.relabel("15", { branch: "issue-16" })
  expect((await actions.beforeDone(store.issue("15"), repo))?.question).toBe("issue-16 has 1 commit not on origin/main as last fetched: Done anyway?")
})

test("a yes drops the needs, says which in the thread, then moves it", async () => {
  const { watcher, actions, issue, did } = world({ status: "review" })
  await actions.move(issue, "done", "/nowhere", ["12"])
  expect(did().slice(0, 2)).toEqual(["needs: none", "reply: Moved to Done while it still waited on DEV-12: that need was dropped, so its task completes."])
  expect(did()[2]).toStartWith('label: {"status":"done"}')
})

// DEV-10671: the needs are gone by then, so it still moves; the missing note is said, not lost.
test("a yes whose note the board refuses still moves it, and the screen says the thread lacks the note", async () => {
  const { store, watcher, actions, issue, did } = world({ status: "review" })
  store.board.refuse("reply", "not now")
  expect(await actions.move(issue, "done", "/nowhere", ["12"])).toBe(true)
  expect(did()[0]).toBe("needs: none")
  expect(did()[1]).toStartWith('label: {"status":"done"}')
  expect(watcher.error).toBe("couldn't note in DEV-15's thread what was dropped: not now")
})

// DEV-830: writing during Jacob's review is a question; asking for changes is explicit.
function talking(labels: Labels) {
  const state = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  process.env.BOARD_SCREEN_STATE = state
  const w = world({ "rex.block": "b1", ...labels })
  w.watcher.see([{ block_id: "b1", session_id: "s", state: "idle", agent: "claude" }])
  const sent = () => {
    const q = join(state, "queue")
    if (!existsSync(q)) return []
    return readdirSync(q).sort().map((f) => JSON.parse(readFileSync(join(q, f), "utf8")).text as string)
  }
  return { ...w, sent }
}
const IN_REVIEW = { status: "review", review: "you", waiting: "you" }

test("a question during Jacob's review reaches the worker and leaves the issue in review", async () => {
  const { watcher, actions, issue, did, sent } = talking(IN_REVIEW)
  expect(await actions.message(issue, "what needs to happen in dotfiles?")).toBe("sent")
  expect(did()).toEqual(["reply: what needs to happen in dotfiles?", "label: {} -waiting,waiting.at"])
  expect(did().join()).not.toContain("progress")
  expect(sent()).toEqual([questionForWorker("what needs to happen in dotfiles?")])
  expect(sent()[0]).toContain("not a request for changes")
})

test("asking for changes during Jacob's review sends it back to In Progress, to the same agent", async () => {
  const { watcher, actions, issue, did, sent } = talking(IN_REVIEW)
  expect(await actions.requestChanges(issue, "keep the old flag too")).toBe("sent")
  expect(did()).toEqual(['reply (changes): keep the old flag too', 'label: {"status":"progress"} -review,review.fix,waiting,waiting.at'])
  expect(sent()).toEqual([changesForWorker("keep the old flag too")])
})

test("outside Jacob's review, writing and asking for changes are both plain messages", async () => {
  const working = talking({ status: "progress" })
  await working.actions.message(working.issue, "how's it going?")
  expect(working.did()).toEqual(["reply: how's it going?"])
  expect(working.sent()).toEqual(["how's it going?"])
  const reviewed = talking({ status: "review", review: "agent" })
  await reviewed.actions.requestChanges(reviewed.issue, "also this")
  expect(reviewed.did()).toEqual(["reply: also this"])
  expect(reviewed.sent()).toEqual(["also this"])
})

test("a message the board refuses changes nothing: no label, nothing to the agent (DEV-10164)", async () => {
  for (const ask of ["message", "requestChanges"] as const) {
    const { store, watcher, actions, issue, did, sent } = talking(IN_REVIEW)
    store.board.refuse("reply", "not now")
    expect(await actions[ask](issue, "keep the old flag too")).toEqual({ refused: "not now" }) // why, for the screen to say
    expect(did()).toEqual([])
    expect(sent()).toEqual([])
  }
})

// DEV-828: writing in a Done issue's thread brings its agent back, with no question.
function doneWorld(labels: Labels) {
  const state = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  process.env.BOARD_SCREEN_STATE = state
  const queued = () => {
    const q = join(state, "queue")
    try {
      return readdirSync(q).sort().map((f) => JSON.parse(readFileSync(join(q, f), "utf8")))
    } catch {
      return []
    }
  }
  return { ...world({ status: "done", agent: "claude", ...labels }), queued }
}
const resume = JSON.stringify(["claude", "--resume", "c1"])

test("writing to a Done issue (cleared up: no rex.block) queues its agent's resurrect", async () => {
  const { watcher, actions, issue: done, queued } = doneWorld({ resume })
  expect(watcher.afterDone(done)?.line).toBe("✓ done · writing brings claude back (it stays Done)")
  expect(await actions.message(done, "merged now do the follow up dotfiles steps", "/repo")).toBe("resurrected")
  expect(queued()).toEqual([{ kind: "resurrect", issue: "15", repo: "/repo" }])
})

test("a Done issue with no conversation, or whose agent moved to a follow-up, only takes the reply", async () => {
  for (const labels of [{}, { resume, followed: "901" }] as Labels[]) {
    const { watcher, actions, issue: done, queued } = doneWorld(labels)
    expect(await actions.message(done, "thanks", "/repo")).toBeNull()
    expect(queued()).toEqual([])
  }
  const moved = doneWorld({ resume, followed: "901" })
  expect(moved.watcher.afterDone(moved.issue)?.line).toBe("✓ done · claude carries on in DEV-901: write there")
})

/** A real repo: main, `empty` (nothing main hasn't) and `branch`, one commit ahead. */
function repoWith(branch: string): string {
  const repo = mkdtempSync(join(tmpdir(), "watch-repo-"))
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  git("branch", "empty")
  git("checkout", "-q", "-b", branch)
  git("commit", "-q", "--allow-empty", "-m", "the work")
  git("checkout", "-q", "main")
  return repo
}

// DEV-10841: whatever Jacob does takes back an approval standing through a fix.
test("a message, a move or R takes back an approval that stands through a fix", async () => {
  const gone = "approved,approved.at,approved.base,approved.drop,approved.fails,approved.head"
  const fixing = { status: "progress", approved: "jacob", "approved.at": "2026-12-15T10:00:00.000Z" }
  const said = talking(fixing)
  await said.actions.message(said.issue, "also rename it")
  expect(said.did()).toEqual(["reply: also rename it", `label: {} -${gone}`])
  const refused = talking(fixing) // not on the board, so nothing changed
  refused.store.board.refuse("reply", "not now")
  await refused.actions.message(refused.issue, "also rename it")
  expect(refused.did()).toEqual([])
  const moved = talking(fixing)
  await moved.actions.move(moved.issue, "todo", "/nowhere")
  expect(moved.did()).toEqual([`label: {"status":"todo"} -start,start.at,start.why,${gone}`])
  const asked = talking(fixing)
  expect(await asked.actions.review(asked.issue, repoWith("issue-15"))).toBe(true)
  expect(asked.did()).toEqual([`label: {} -${gone}`])
  const nothing = talking(fixing) // refused: still taken back, and it says so (DEV-10450)
  expect(await nothing.actions.review(nothing.issue, repoWith("worked"))).toBe(false)
  expect(nothing.did()).toEqual([`label: {} -${gone}`])
  expect(nothing.watcher.error).toBe("DEV-15 has nothing to review yet (no commits on issue-15); your approval no longer stands")
})

// DEV-14231: what a failed rebase kept of the reviewer's approval, for a lighter review, goes the same way.
test("a message or a move takes back what a failed rebase kept for a lighter review", async () => {
  const gone = "approved,approved.at,approved.base,approved.drop,approved.fails,approved.head"
  const rebasing = { status: "progress", "approved.head": "abc", "approved.base": "def", "approved.fails": "1" }
  const said = talking(rebasing)
  await said.actions.message(said.issue, "also rename it")
  expect(said.did()).toEqual(["reply: also rename it", `label: {} -${gone}`])
  const moved = talking(rebasing)
  await moved.actions.move(moved.issue, "todo", "/nowhere")
  expect(moved.did()).toEqual([`label: {"status":"todo"} -start,start.at,start.why,${gone}`])
})

// DEV-10450: approving with nothing to land, against the reviewer's verdict, asks before Done.
function approving(o: { verdict?: string; branch?: string; prs?: string; handedOff?: boolean; needs?: string[] }) {
  const store = new FakeStore([
    project("1", "screen", o.prs ? { prs: o.prs } : {}),
    task("12"),
    task("15", { ...IN_REVIEW, project: "screen", ...(o.branch ? { branch: o.branch } : {}) }, { task: { needs: o.needs ?? [] } }),
    ...(o.verdict ? [message("20", "15", "", { author: "pi", kind: "review", verdict: o.verdict })] : []),
    ...(o.handedOff ? [message("21", "15", "", { author: "claude", kind: "summary" })] : []),
  ])
  return new Actions(store, new Watcher(store)).beforeApprove(store.issue("15"), repoWith("worked"))
}

test("approving nothing after the reviewer asked for changes asks first; real work, or no objection, doesn't", async () => {
  const asks = { question: "nothing to land, and the reviewer asked for changes: Done anyway?", drop: [] }
  expect(await approving({ verdict: "changes", branch: "empty" })).toEqual(asks)
  expect(await approving({ verdict: "changes" })).toEqual(asks) // no branch at all
  expect(await approving({ verdict: "changes", branch: "worked" })).toBeNull()
  expect(await approving({ verdict: "approve", branch: "empty" })).toBeNull() // already on main (DEV-510)
  expect(await approving({ branch: "empty" })).toBeNull()
  expect(await approving({ verdict: "changes", branch: "empty", handedOff: true })).toBeNull() // an old verdict
  expect(await approving({ verdict: "changes", branch: "empty", prs: "on" })).toBeNull() // to a pull request, not Done
  expect(await approving({ verdict: "changes", branch: "empty", needs: ["12"] })).toEqual({ question: "DEV-15 still waits on DEV-12, there's nothing to land, and the reviewer asked for changes: Done anyway?", drop: ["12"] })
  expect(await approving({ branch: "worked", needs: ["12"] })).toEqual({ question: "DEV-15 still waits on DEV-12: approve and merge anyway?", drop: ["12"] })
}, GIT_TIMEOUT)

// DEV-10120: a Done issue's answer is something to read: seeing it takes it out of Needs you.
test("seeing a Done issue's answer clears waiting and says when; any other issue's turn stays his", async () => {
  const answered = talking({ status: "done", back: "yes", waiting: "you" })
  await answered.actions.seen(answered.issue)
  expect(answered.did().length).toBe(1)
  expect(answered.did()[0]).toMatch(/^label: {"seen\.at":"\d{4}-[^"]+"} -waiting,waiting\.at$/)
  for (const labels of [{ status: "progress", waiting: "you" }, { status: "done", back: "yes" }] as Labels[]) {
    const other = talking(labels)
    await other.actions.seen(other.issue)
    expect(other.did()).toEqual([])
  }
})

test("writing again to a Done issue's agent counts as being there, so its tab doesn't go meanwhile", async () => {
  const { watcher, actions, issue, did, sent } = talking({ status: "done", back: "yes" })
  expect(await actions.message(issue, "and the tests?")).toBe("sent")
  expect(did()[1]).toMatch(/^label: {"seen\.at":/)
  expect(sent()).toEqual(["and the tests?"])
})

// The runner and the screen over one board: a turn that ends leaves the issue not working. The case
// is an agent that finished while the runner was listing the agents (Rex still said working when it
// looked): its turn used to be dated after that done, so it never ended (DEV-260).
test("a turn that ends leaves the issue not working", async () => {
  const store = new FakeStore([task("9", { status: "progress", agent: "claude", "rex.block": "block:w" })])
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
  // What the look that saw it working read: working since 5s ago. It finished 2s ago, during that look.
  let rows: AgentRow[] = [{ block_id: "block:w", session_id: "s", state: "working", since: ago(5000), agent: "claude" }]
  const runner = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }, mkdtempSync(join(tmpdir(), "runner-state-")), undefined, {
    listAgents: async () => rows,
    answer: async () => "Done: the fix is in.",
  })
  const watcher = new Watcher(store, { listAgents: async () => rows }) // the same panes the runner lists
  const see = () => watcher.look()
  await runner.tick()
  await see()
  expect(watcher.working().has("9")).toBe(true)
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: ago(2000), agent: "claude" }]
  await runner.tick()
  for (let i = 0; i < 200 && store.labels("9")["turn.at"]; i++) await Bun.sleep(5)
  await see()
  expect(store.posted.map((p) => p.text)).toEqual(["Done: the fix is in."])
  expect(store.issue("9").waitingYou).toBe(true)
  expect(watcher.live(store.issue("9"))?.state).toBe("done")
  expect(watcher.working().has("9")).toBe(false)
})

// DEV-11213: the Watcher's look lists the panes through its deps, so a test drives the look itself.
test("a look takes the panes Rex lists; one that fails says so until a listing works again", async () => {
  const store = new FakeStore([task("9", { status: "progress", agent: "claude", "rex.block": "block:w" })])
  let listing: () => Promise<AgentRow[]> = async () => [{ block_id: "block:w", session_id: "s", state: "blocked", msg: "Allow edit?", agent: "claude" }]
  const watcher = new Watcher(store, { listAgents: () => listing() })
  let changes = 0
  watcher.subscribe(() => changes++)
  await watcher.look()
  expect(watcher.live(store.issue("9"))).toMatchObject({ state: "blocked", msg: "Allow edit?" })
  expect(watcher.listed("block:w")).toBe(true)
  expect(changes).toBe(1)
  listing = async () => { throw new Error("no Rex server") }
  await watcher.look()
  expect(watcher.error).toBe("couldn't list agents: no Rex server")
  expect(watcher.live(store.issue("9"))?.state).toBe("blocked") // the last listing's, until a new one
  listing = async () => []
  await watcher.look()
  expect(watcher.error).toBeNull()
  expect(watcher.live(store.issue("9"))?.state).toBe("gone")
  expect(changes).toBe(3)
})

test("two screens approving the same review post one approval (DEV-10160)", async () => {
  const review = doneWorld({ status: "review", review: "you" })
  expect(await review.actions.approve(review.issue, "/repo")).toBe(true)
  expect(await review.actions.approve(review.issue, "/repo")).toBe(true) // the other screen, the issue as it saw it
  expect(review.store.posted.filter((p) => p.labels?.kind === "approval").length).toBe(1)
})

// DEV-10484: what the board refuses isn't shown as done, and the runner isn't asked to act on it.
test("an approval, a move or an assignment the board refuses changes nothing, and the screen says why", async () => {
  const review = doneWorld({ status: "review", review: "you" })
  review.store.board.refuse("reply", "not now")
  expect(await review.actions.approve(review.issue, "/repo")).toBe(false)
  expect(review.watcher.error).toBe("DEV-15 isn't approved: not now")
  review.store.board.refuse("label", "not now")
  expect(await review.actions.move(review.issue, "done", "/repo")).toBe(false)
  expect(review.watcher.error).toBe("DEV-15 stays where it is: not now")
  expect(review.store.labels("15")).toMatchObject({ status: "review", review: "you" })
  expect(review.queued()).toEqual([])

  const todo = doneWorld({ status: "todo" })
  todo.store.board.refuse("label", "not now")
  expect(await todo.actions.assign(todo.issue, "pi", "/repo")).toBeNull()
  expect(todo.watcher.error).toBe("pi isn't assigned to DEV-15: not now")
  expect(todo.store.labels("15").agent).toBe("claude")
})

test("R that can't take back a standing approval asks for no review", async () => {
  const w = doneWorld({ status: "progress", approved: "jacob", "approved.at": "2026-12-15T10:00:00.000Z" })
  w.store.board.refuse("label", "not now")
  expect(await w.actions.review(w.issue, "/repo")).toBe(false)
  expect(w.watcher.error).toBe("couldn't take back your approval of DEV-15, so no review was asked for: not now")
  expect(w.queued()).toEqual([])
})

test("a message whose labels are refused still reaches the agent, and the screen says what didn't change", async () => {
  const { store, watcher, actions, issue, sent } = talking(IN_REVIEW)
  store.board.refuse("label", "not now")
  expect(await actions.requestChanges(issue, "keep the flag")).toBe("sent")
  expect(sent()).toHaveLength(1)
  expect(store.labels("15").status).toBe("review")
  expect(watcher.error).toBe("your message is on the board, but DEV-15's labels didn't change: not now")
})

// DEV-11109: the look asks `ps` about the runner's lock without waiting on it. A `ps` that hangs holds
// back neither the agents' rows nor later looks, later looks start no second `ps` meanwhile, and its
// answer, when it comes, is drawn without putting back older rows.
test("a look's rows don't wait on a slow check of the runner's lock, and one check is out at a time", async () => {
  const state = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  const bin = mkdtempSync(join(tmpdir(), "slow-ps-"))
  const ps = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim()
  // ps waits for `go`, after logging that it was asked.
  writeFileSync(join(bin, "ps"), `#!/bin/sh\necho asked >> ${bin}/ps.log\nwhile [ ! -f ${bin}/go ]; do sleep 0.02; done\nexec ${ps} "$@"\n`)
  chmodSync(join(bin, "ps"), 0o755)
  let listed: AgentRow[] = []
  const rows = (block: string) => void (listed = [{ block_id: block, session_id: "s", state: "idle", agent: "claude" }])
  const runner = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"])
  const saved = { path: process.env.PATH, state: process.env.BOARD_SCREEN_STATE }
  try {
    process.env.BOARD_SCREEN_STATE = state
    process.env.PATH = `${bin}:${saved.path}`
    writeFileSync(join(state, "runner.lock"), String(runner.pid))
    const watcher = new Watcher(new FakeStore([]), { listAgents: async () => listed })
    const tick = () => watcher["tick"]()
    let drawn = 0
    watcher.subscribe(() => drawn++)
    rows("a")
    await tick() // its ps still waits
    for (let i = 0; i < 250 && !existsSync(join(bin, "ps.log")); i++) await Bun.sleep(20) // once it has started
    expect(watcher.listed("a")).toBe(true)
    expect(watcher.runner).toBe("starting")
    rows("b")
    await tick()
    expect(watcher.listed("b")).toBe(true)
    expect(readFileSync(join(bin, "ps.log"), "utf8")).toBe("asked\n") // the second look asked no ps
    const before = drawn
    writeFileSync(join(bin, "go"), "")
    for (let i = 0; i < 250 && watcher.runner !== "running"; i++) await Bun.sleep(20)
    expect(watcher.runner).toBe("running")
    expect(drawn).toBeGreaterThan(before) // drawn when its answer came, not at the next look
    expect(watcher.listed("b")).toBe(true) // the first look's rows weren't put back
    expect(watcher.listed("a")).toBe(false)
  } finally {
    writeFileSync(join(bin, "go"), "") // a ps still waiting ends
    process.env.PATH = saved.path
    process.env.BOARD_SCREEN_STATE = saved.state
    runner.kill("SIGKILL")
  }
})

// DEV-10490 (DEV-12516): what the dotfiles lack is on the top line, so a heartbeat whose `missing`
// changes redraws the screen when it's read, not at the next look that changes something else.
test("a heartbeat whose missing dotfiles change is drawn when it's read", async () => {
  const state = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  const runner = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"])
  const saved = process.env.BOARD_SCREEN_STATE
  try {
    process.env.BOARD_SCREEN_STATE = state
    writeFileSync(join(state, "runner.lock"), String(runner.pid))
    const since = Date.now() // the same in every beat: only `missing` changes
    const beat = (missing: string[], github: string[] = []) => writeStatus({ pid: runner.pid, beat: Date.now(), error: null, errorAt: null, since, okAt: Date.now(), block: null, missing, github }, state)
    const watcher = new Watcher(new FakeStore([]), { listAgents: async () => [] })
    const keep = () => watcher["keepRunner"]()
    let drawn = 0
    watcher.subscribe(() => drawn++)
    beat([])
    await keep()
    expect(watcher.runner).toBe("running")
    const before = drawn
    beat(["lib.spawn"])
    await keep()
    expect(watcher.runnerMissing).toEqual(["lib.spawn"])
    expect(drawn).toBeGreaterThan(before)
    // What stops gh (DEV-12611), the same way.
    const then = drawn
    beat(["lib.spawn"], ["gh isn't logged in to github.com · gh auth login"])
    await keep()
    expect(watcher.runnerGitHub).toEqual(["gh isn't logged in to github.com · gh auth login"])
    expect(drawn).toBeGreaterThan(then)
  } finally {
    process.env.BOARD_SCREEN_STATE = saved
    runner.kill("SIGKILL")
  }
})
