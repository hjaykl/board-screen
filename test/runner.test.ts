// The runner over the fake board and fake Rex: turns, the queue, the lock, picking a Rex session. Runner
// tests, here and in the other files, drive a look with `look(rows, now)` (or take the agents with
// `see(rows)` and call one step), never the runner's privates.

import {
  expect,
  test,
} from "bun:test"
import { BoardError } from "@vercel/board"
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type AgentRow,
  pickSession,
  sessionOf,
} from "../src/agents"
import { Undelivered } from "../src/deliver"
import {
  done,
  enqueue,
  failing,
  FAILING_AFTER,
  lock,
  pending,
  readStatus,
  runnerPid,
  takeAnswer,
  unlock,
} from "../src/requests"
import { Runner } from "../src/runner"
import {
  ERROR_SETTLES,
  judge,
  openedAt,
  replyKey,
} from "../src/turns"
import {
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"
import { toStart } from "../src/starting"

// No reviewer profile, so a hand-off's review can't start here (test/review.test.ts covers it).
const CONFIG = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }

const at = "2026-12-14T10:00:00.000Z"
const t = Date.parse(at)
const after = (ms: number) => new Date(t + ms).toISOString()

test("an agent working with no turn open opens one", () => {
  expect(judge({ turnAt: null, state: "working", now: t })).toBe("start")
  expect(judge({ turnAt: null, state: "done", since: after(5), now: t })).toBeNull()
  expect(judge({ turnAt: null, state: "blocked", now: t })).toBeNull()
})

test("a turn ends at done or error set after it started", () => {
  expect(judge({ turnAt: at, state: "done", since: after(1000), now: t + 2000 })).toBe("end")
  expect(judge({ turnAt: at, state: "error", since: after(1000), now: t + 1000 + ERROR_SETTLES })).toBe("end")
  // the last turn's done, before this one began: still waiting
  expect(judge({ turnAt: at, state: "done", since: after(-1000), now: t + 2000 })).toBeNull()
  expect(judge({ turnAt: at, state: "working", since: after(500), now: t + 2000 })).toBeNull()
  // a question in its tab doesn't end it
  expect(judge({ turnAt: at, state: "blocked", since: after(500), now: t + 2000 })).toBeNull()
})

test("an error ends a turn only once it has lasted: pi says error before it retries (DEV-11777)", () => {
  expect(judge({ turnAt: at, state: "error", since: after(1000), now: t + 2000 })).toBeNull()
  expect(judge({ turnAt: at, state: "error", since: after(1000), now: t + 1000 + ERROR_SETTLES - 1 })).toBeNull()
  // the last turn's error, before this one began, never ends it
  expect(judge({ turnAt: at, state: "error", since: after(-1000), now: t + ERROR_SETTLES * 2 })).toBeNull()
  expect(judge({ turnAt: at, state: "error", now: t + ERROR_SETTLES * 2 })).toBeNull()
})

test("a turn that ended while the runner was down still ends when it comes back", () => {
  expect(judge({ turnAt: at, state: "done", since: after(60_000), now: t + 3_600_000 })).toBe("end")
})

test("a turn whose pane is gone ends after a grace period", () => {
  expect(judge({ turnAt: at, state: "gone", now: t + 5000 })).toBeNull()
  expect(judge({ turnAt: at, state: "gone", now: t + 16000 })).toBe("end")
})

test("a turn opened on seeing the agent work starts when Rex saw it start, not when the runner looked", () => {
  expect(openedAt(after(-3000), t)).toBe(after(-3000))
  expect(openedAt(undefined, t)).toBe(at)
  expect(openedAt("not a time", t)).toBe(at)
  expect(openedAt(after(5000), t)).toBe(at) // Rex's clock ahead of this one
  // it finished during the look that saw it working: that done is after the turn's start, so it ends
  expect(judge({ turnAt: openedAt(after(-3000), t), state: "done", since: after(-1000), now: t + 1000 })).toBe("end")
})

test("a turn's reply key is the same for the same turn", () => {
  expect(replyKey("block:1", at)).toBe(replyKey("block:1", at))
  expect(replyKey("block:1", at)).not.toBe(replyKey("block:1", after(1)))
})

test("the queue keeps requests in order until done", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-q-"))
  expect(pending(dir)).toEqual([])
  enqueue({ kind: "send", issue: "1", text: "a" }, dir)
  enqueue({ kind: "command", issue: "1", text: "/b" }, dir)
  const q = pending(dir)
  expect(q.map((x) => x.req)).toEqual([
    { kind: "send", issue: "1", text: "a" },
    { kind: "command", issue: "1", text: "/b" },
  ])
  done(q[0]!)
  expect(pending(dir).map((x) => x.req.kind)).toEqual(["command"])
})

test("one runner at a time; a dead runner's lock is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-lock-"))
  expect(lock(dir)).toBe(true)
  expect(runnerPid(dir)).toBe(process.pid)
  expect(lock(dir, process.ppid)).toBe(false) // another process, while this one lives
  unlock(dir)
  expect(runnerPid(dir)).toBeNull()
  writeFileSync(join(dir, "runner.lock"), "999999") // no such process
  expect(lock(dir)).toBe(true)
  unlock(dir)
})

test("completing a done issue's task leaves what needs it where it is", async () => {
  const store = new FakeStore([task("1", { status: "done" }), task("2", { status: "backlog" }, { task: { needs: ["1"] } })])
  await new Runner(store, CONFIG).complete(store.issue("1"))
  expect(store.completed).toEqual(["1"])
  expect(store.taskState("2")).toBe("ready")
  expect(store.issue("2").status).toBe("backlog") // nothing leaves it by itself
  // Labelled only with when it was done (DEV-100), before its task completed: none on what needs it.
  expect(store.labelled.map((w) => [w.id, Object.keys(w.set)])).toEqual([["1", ["done.at"]]])
  expect(store.issue("1").doneAt).not.toBeNull()
})

test("an issue already labelled done.at keeps its time when its task completes", async () => {
  const store = new FakeStore([task("1", { status: "done", "done.at": "2026-12-14T09:00:00.000Z" })])
  await new Runner(store, CONFIG).complete(store.issue("1"))
  expect(store.completed).toEqual(["1"])
  expect(store.labelled).toEqual([])
  expect(store.issue("1").doneAt).toBe("2026-12-14T09:00:00.000Z")
})

test("a done issue whose task still waits is left open, and its thread told once", async () => {
  const store = new FakeStore([task("12"), task("15", { status: "done" }, { task: { needs: ["12"] } })])
  const runner = new Runner(store, CONFIG, stateDir())
  await runner.look([])
  await runner.look([])
  await Bun.sleep(0)
  expect(store.completed).toEqual([])
  expect(store.posted).toHaveLength(1)
  expect(store.posted[0]!.text).toContain("still waits on DEV-12")
  expect(store.posted[0]!.key).toBe("waits-15:12")
})

// ---- issue ready: the agent hands its issue to review

test("ready posts the summary and moves the agent's issue to In Review", async () => {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a" }), task("8", { status: "progress", agent: "pi", "rex.block": "block:b" })])
  const r = new Runner(store, CONFIG)
  const req = { kind: "ready" as const, issue: "", block: "block:b", text: " Added X; tests pass. ", id: "r1" }
  await r.handle(req)
  await r.handle(req) // tried again: posted once
  expect(store.posted).toEqual([{ id: "8", text: "Added X; tests pass.", labels: { author: "pi", kind: "summary" }, key: "ready:r1" }])
  expect(store.issues().map((i) => i.status)).toEqual(["progress", "review"])
})

// DEV-11390: a retry is a new request, so a summary already on the thread from the same turn, in the same
// words, isn't posted again.
test("a hand-off the board didn't take, tried again, posts its summary once", async () => {
  const store = new FakeStore([task("8", { status: "progress", agent: "pi", "rex.block": "block:b", "turn.at": at })])
  const dir = stateDir()
  const r = new Runner(store, CONFIG, dir)
  const ready = async (id: string, text: string) => (await r.handle({ kind: "ready", issue: "", block: "block:b", text, id }), takeAnswer(id, dir))
  store.board.refuse("label", "no labels today")
  expect(await ready("r1", "Added X.")).toMatchObject({ ok: false, error: expect.stringContaining("no labels today") })
  expect(store.issue("8").status).toBe("progress")
  store.board.refuse("label", null)
  expect(await ready("r2", "Added X.")).toMatchObject({ ok: true })
  expect(store.issue("8").status).toBe("review")
  expect(store.posted.map((p) => p.text)).toEqual(["Added X."])
  // another summary, or the same one in a later turn, is posted
  await ready("r3", "Added X and Y.")
  store.relabel("8", { "turn.at": after(60_000) })
  await ready("r4", "Added X.")
  expect(store.posted.map((p) => p.text)).toEqual(["Added X.", "Added X and Y.", "Added X."])
})

test("a hand-off replayed after a restart posts its summary once, though its turn has closed or moved on since", async () => {
  for (const later of [undefined, after(60_000)]) {
    const store = new FakeStore([task("8", { status: "progress", agent: "pi", "rex.block": "block:b", "turn.at": at })])
    const req = { kind: "ready" as const, issue: "", block: "block:b", text: "Added X.", id: "r1" }
    await new Runner(store, CONFIG, stateDir()).handle(req)
    expect(store.posted).toEqual([{ id: "8", text: "Added X.", labels: { author: "pi", kind: "summary", turn: at }, key: "ready:r1" }])
    store.relabel("8", { status: "progress", "turn.at": later }) // stopped before its queue file went
    await new Runner(store, CONFIG, stateDir()).handle(req)
    expect(store.posted.map((p) => p.text)).toEqual(["Added X."])
  }
})

test("a hand-off whose landing is refused is still handed off, and the agent is told not to hand off again", async () => {
  const store = new FakeStore([
    project("1", "screen", { "review.agent": "off", "review.you": "off" }),
    task("8", { status: "progress", agent: "pi", project: "screen", repo: "nope", "rex.block": "block:b" }),
  ])
  const dir = stateDir()
  const r = new Runner(store, { ...CONFIG, repos: { alpha: tmpdir() } }, dir)
  await r.handle({ kind: "ready", issue: "", block: "block:b", text: "Added X.", id: "r1" })
  const answer = takeAnswer("r1", dir)
  const said = answer?.ok ? answer.text : ""
  expect(said).toStartWith("handed off; it is In Review")
  expect(said).toContain("don't hand off again")
  expect(said).toContain("the config has no repo `nope`")
  expect(store.labels("8")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.posted.map((p) => p.labels?.kind)).toEqual(["summary", "repo-missing"])
  expect(r.lastError).toContain("DEV-8 is In Review, but what comes after its hand-off didn't work")
})

test("ready finds the issue by its branch when not in an agent's pane, and refuses a done one", async () => {
  const store = new FakeStore([task("7", { status: "progress" })])
  const dir = stateDir()
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "ready", issue: "7", text: "done", id: "r2" })
  expect(store.issue("7").status).toBe("review")
  store.relabel("7", { status: "done" })
  const refused = async (id: string, o: { issue: string; block?: string; text: string }) => (await r.handle({ kind: "ready", id, ...o }), takeAnswer(id, dir))
  expect(await refused("r3", { issue: "7", text: "again" })).toMatchObject({ ok: false, error: expect.stringContaining("already done") })
  expect(await refused("r4", { issue: "9", block: "block:x", text: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("no issue has the agent") })
  expect(await refused("r5", { issue: "7", text: "  " })).toMatchObject({ ok: false })
})

// ---- DEV-96: a stopped agent's conversation is kept on its issue, to resurrect it

test("the runner copies a running agent's resume record onto its issue, once", async () => {
  const running = (id: string, block: string) => task(id, { status: "progress", agent: "claude", "rex.block": block })
  const store = new FakeStore([running("7", "block:a"), running("8", "block:b"), running("9", "block:gone")])
  const r = new Runner(store, CONFIG, stateDir())
  const rows = [
    { block_id: "block:a", session_id: "s", state: "idle", agent: "claude", resume: { command: ["claude", "--resume", "conv-a", "--model", "opus", "--allowedTools", "Bash"], trusted: true } },
    { block_id: "block:b", session_id: "s", state: "idle", agent: "claude", resume: { command: ["claude"] } }, // no conversation yet
  ]
  await r.look(rows)
  await r.look(rows)
  await Bun.sleep(0)
  expect(store.labels("7").resume).toBe(JSON.stringify(["claude", "--resume", "conv-a", "--model", "opus"]))
  expect(store.labels("8").resume).toBeUndefined()
  expect(store.labels("9").resume).toBeUndefined()
  expect(store.labelled).toHaveLength(1)
})

test("a resume command too long for a label is said once in the thread, and an older one dropped (DEV-11367)", async () => {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", resume: JSON.stringify(["claude", "--resume", "old-conv"]) })])
  const r = new Runner(store, CONFIG, stateDir())
  const rows = [{ block_id: "block:a", session_id: "s", state: "idle", agent: "claude", resume: { command: ["claude", "--resume", "c".repeat(300)] } }]
  await r.look(rows)
  await r.look(rows)
  await Bun.sleep(0)
  expect(store.labels("7").resume).toBeUndefined()
  expect(store.posted.map((p) => [p.text, p.labels?.kind])).toEqual([["Couldn't keep how DEV-7's agent is resumed: its command is longer than a label holds. If its tab closes it can't be resurrected, only re-assigned.", "refused"]])
})

test("a long model name is dropped from the resume label rather than the label refused (DEV-11367)", async () => {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a" })])
  const r = new Runner(store, CONFIG, stateDir())
  await r.look([{ block_id: "block:a", session_id: "s", state: "idle", agent: "claude", resume: { command: ["claude", "--resume", "conv-a", "--model", "m".repeat(300)] } }])
  await Bun.sleep(0)
  expect(store.labels("7").resume).toBe(JSON.stringify(["claude", "--resume", "conv-a"]))
  expect(store.posted).toEqual([])
})

test("resurrecting an agent with no conversation to resume fails, saying re-assign", async () => {
  const store = new FakeStore([task("7", { status: "progress", agent: "pi", "rex.block": "block:gone" })])
  const r = new Runner(store, CONFIG, stateDir(), undefined, { paneExists: async () => false })
  await r.handle({ kind: "resurrect", issue: "7", repo: tmpdir() })
  await r.started()
  expect(r.lastError).toBe("couldn't resurrect DEV-7's agent: it has no conversation to resume (A re-assigns it)")
  expect(store.labels("7")["rex.block"]).toBe("block:gone")
})

// A resurrect's world: DEV-7 (no branch, so no worktree) whose agent's tab closed, with a thread
// where Jacob wrote twice after the last message it got (sent.upto 2).
function resurrecting(labels: Labels = {}) {
  const store = new FakeStore([
    task("7", { status: "progress", project: "screen", agent: "claude", "rex.block": "block:old", resume: JSON.stringify(["claude", "--resume", "conv-7"]), "sent.upto": "2", waiting: "you", ...labels }),
    message("1", "7", "go"),
    message("2", "7", "and this"),
    message("3", "7", "done", { author: "claude" }),
    message("4", "7", "are you there?"),
    message("5", "7", "and then that"),
  ])
  const calls = { resume: [] as { agent: string; cwd: string; label: string; line: string; session: string }[], typed: [] as [string, string][], focused: [] as string[] }
  return { store, calls }
}

test("resurrect opens the conversation in a new tab, told what Jacob wrote meanwhile (DEV-96)", async () => {
  const { store, calls } = resurrecting()
  const dir = stateDir()
  const r = new Runner(store, CONFIG, dir, undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null, // its pane is gone
    typeInto: async (b, t) => (calls.typed.push([b, t]), false),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  await r.handle({ kind: "resurrect", issue: "7", repo: tmpdir() })
  await r.started()
  expect(r.lastError).toBeNull()
  expect(calls.resume.length).toBe(1)
  const o = calls.resume[0]!
  expect({ agent: o.agent, cwd: o.cwd, label: o.label, session: o.session }).toEqual({ agent: "claude", cwd: tmpdir(), label: "DEV-7", session: "screen" })
  const file = o.line.match(/cat (\S+) &&/)![1]!
  expect(o.line).toBe(`claude --resume conv-7 --settings ${join(dir, "agent-settings.json")} "$(cat ${file} && rm -f ${file})"`)
  expect(readFileSync(file, "utf8")).toBe("While your tab was closed Jacob wrote these in the issue's thread:\n\nare you there?\n\nand then that")
  expect(store.labels("7")["rex.block"]).toBe("block:new")
  expect(store.labels("7")["turn.at"]).toBeString()
  expect(store.labels("7")["sent.upto"]).toBe("5")
  expect(store.labels("7").waiting).toBeUndefined()
  expect(calls.focused).toEqual([])
})

test("resurrect types the resume line into its pane when that's open at a shell", async () => {
  const { store, calls } = resurrecting({ "sent.upto": "5" }) // nothing missed
  const dir = stateDir()
  const r = new Runner(store, CONFIG, dir, undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => ({ name: "zsh", argv0: "-zsh" }),
    typeInto: async (b, t) => (calls.typed.push([b, t]), true),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  await r.handle({ kind: "resurrect", issue: "7", repo: "/w/issue 7" })
  await r.started()
  expect(calls.typed).toEqual([["block:old", `\x15cd '/w/issue 7' && claude --resume conv-7 --settings ${join(dir, "agent-settings.json")}\r`]])
  expect(calls.resume).toEqual([])
  expect(store.labels("7")["rex.block"]).toBe("block:old")
  expect(store.labels("7")["turn.at"]).toBeUndefined() // no first message: it waits for Jacob
})

test("an open pane with anything but a shell in front, or that Rex can't tell, is left alone: a new tab opens", async () => {
  for (const fg of [
    async () => ({ name: "2.1.347", argv0: "claude" }), // claude, missed by Rex's agent list
    async () => ({ name: "nvim", argv0: "nvim" }),
    async () => ({}), // Rex can't say what runs there
    async () => Promise.reject(new Error("rex: timeout")),
  ]) {
    const { store, calls } = resurrecting()
    const r = new Runner(store, CONFIG, stateDir(), undefined, {
      resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
      foreground: fg,
      typeInto: async (b, t) => (calls.typed.push([b, t]), true),
      focusBlock: async (b) => (calls.focused.push(b), true),
    })
    await r.handle({ kind: "resurrect", issue: "7", repo: tmpdir() })
    await r.started()
    expect(calls.typed).toEqual([])
    expect(calls.resume.length).toBe(1)
    expect(store.labels("7")["rex.block"]).toBe("block:new")
  }
})

test("resurrecting an agent that's still running only brings it into view", async () => {
  const { store, calls } = resurrecting()
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => ({ name: "zsh" }),
    typeInto: async (b, t) => (calls.typed.push([b, t]), true),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  await r.look([{ block_id: "block:old", session_id: "s", state: "idle", agent: "claude" }])
  await r.handle({ kind: "resurrect", issue: "7", repo: tmpdir() })
  await r.started()
  expect(calls).toEqual({ resume: [], typed: [], focused: ["block:old"] })
  expect(store.labels("7")["sent.upto"]).toBe("2")
})

// ---- DEV-449: a runner whose pane is gone stops; one that's alive but failing counts as down

const stateDir = () => mkdtempSync(join(tmpdir(), "runner-state-"))

test("a runner whose pane is gone stops", async () => {
  const asked: string[] = []
  let listed = 0
  const r = new Runner(new FakeStore(), CONFIG, stateDir(), undefined, {
    pane: "block:gone",
    paneExists: async (b) => (asked.push(b), false),
    listAgents: async () => (listed++, []),
  })
  await r.run() // returns: no one has to stop it
  expect(r.orphaned).toBe(true)
  expect(asked).toEqual(["block:gone"])
  expect(listed).toBe(0)
})

test("a runner keeps going while its pane is open, or Rex can't say, or it has no pane", async () => {
  for (const deps of [
    { pane: "block:here", paneExists: async () => true },
    { pane: "block:here", paneExists: async () => Promise.reject(new Error("rex: connection refused")) },
    { pane: null, paneExists: async () => Promise.reject(new Error("never asked")) },
  ]) {
    const dir = stateDir()
    const r = new Runner(new FakeStore(), CONFIG, dir, undefined, { ...deps, listAgents: async () => [] })
    await r.tick()
    expect(r.orphaned).toBe(false)
    expect(readStatus(dir)?.okAt).toBeNumber()
    expect(readStatus(dir)?.block).toBe(deps.pane)
  }
})

test("a live runner whose every look fails counts as down after 30 s, with its error", async () => {
  const dir = stateDir()
  const r = new Runner(new FakeStore(), CONFIG, dir, undefined, { listAgents: async () => Promise.reject(new Error("block target default is ambiguous")) })
  await r.tick()
  const s = readStatus(dir)!
  expect(s.okAt).toBeNull()
  expect(failing(s, process.pid, s.since! + FAILING_AFTER - 1)).toBeNull()
  expect(failing(s, process.pid, s.since! + FAILING_AFTER)).toBe("couldn't list agents: block target default is ambiguous")
  // the process holding the lock isn't the one that wrote it (it died, another started)
  expect(failing(s, process.pid + 1, s.since! + FAILING_AFTER)).toBeNull()
  // a runner from before DEV-449 says neither when it started nor when it last did well
  expect(failing({ pid: process.pid, beat: 0, error: "x", errorAt: 0 }, process.pid, Date.now())).toBeNull()
})

test("a runner that fails now and then isn't down: only one whose every look fails", () => {
  const now = Date.now()
  const s = { pid: 1, beat: now, error: "couldn't send DEV-1 a message", errorAt: now, since: now - 600_000, okAt: now - 1000 }
  expect(failing(s, 1, now)).toBeNull()
  expect(failing({ ...s, okAt: now - FAILING_AFTER }, 1, now)).toBe("couldn't send DEV-1 a message")
})

test("rex do runs in an open session: its own when it's open, else the first", () => {
  const sessions = [{ session_id: "session:a", label: "agents" }, { session_id: "session:b", label: "board-screen" }]
  expect(pickSession(sessions, "session:b")).toBe("session:b")
  expect(pickSession(sessions, "board-screen")).toBe("session:b")
  expect(pickSession(sessions, "session:closed")).toBe("session:a")
  expect(pickSession(sessions)).toBe("session:a")
  expect(pickSession([])).toBeNull()
})

test("a process's own Rex session comes from its pane when Rex gives it only $REX_BLOCK (DEV-10181)", async () => {
  const asked: string[] = []
  const inspect = async (b: string) => (asked.push(b), b === "block:screen" ? "session:board" : Promise.reject(new Error("block not found")))
  expect(await sessionOf({ REX_BLOCK: "block:screen" }, inspect)).toBe("session:board")
  expect(await sessionOf({ REX_SESSION: "session:set", REX_BLOCK: "block:screen" }, inspect)).toBe("session:set")
  expect(await sessionOf({ REX_BLOCK: "block:gone" }, inspect)).toBeNull()
  expect(await sessionOf({}, inspect)).toBeNull() // outside Rex: gd says so instead of running hunk inline
  expect(await sessionOf({ REX_BLOCK: "" }, inspect)).toBeNull() // the runner start.ts detaches
  expect(asked).toEqual(["block:screen", "block:gone"])
})

// DEV-832: a message from the thread that hadn't reached the agent (it waited behind text typed in
// its prompt) left a turn open and sent.upto moved on, as if it had.
async function messaging(deliver: (row: AgentRow, text: string, o?: { check?: boolean }) => Promise<void>) {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", "sent.upto": "1" })])
  const r = new Runner(store, CONFIG, stateDir(), undefined, { deliver })
  const row: AgentRow = { block_id: "block:a", session_id: "s", state: "done", agent: "claude" }
  await r.look([row])
  return { r, store }
}

test("a message that arrives opens a turn and moves sent.upto", async () => {
  const sent: string[] = []
  const { r, store } = await messaging(async (_row, text) => void sent.push(text))
  await r.handle({ kind: "send", issue: "7", text: "what do you need from me? an approval?", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  expect(sent).toEqual(["what do you need from me? an approval?"])
  expect(store.labels("7")["turn.at"]).toBeString()
  expect(store.labels("7")["sent.upto"]).toBe("2")
  expect(store.posted).toEqual([])
})

test("a message that doesn't arrive opens no turn, waits for Jacob, keeps sent.upto, and says why on the thread (DEV-832)", async () => {
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation")
  })
  await r.handle({ kind: "send", issue: "7", text: "what do you need from me? an approval?", upto: "2" })
  await r.delivered()
  await Bun.sleep(0) // it says so once the send has failed
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you") // DEV-12333: the agent was idle, so it's Jacob's move again
  expect(store.labels("7")["sent.upto"]).toBe("1")
  expect(store.posted.map((p) => [p.text, p.labels])).toEqual([
    ["Couldn't deliver your message: it was pasted, but never showed up in the agent's conversation. Send it again.", { author: "runner", kind: "undelivered" }],
  ])
})

test("a message called undelivered that shows up later gets its turn back, and the thread says it arrived (DEV-13936)", async () => {
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((r) => (arrive = r))
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
  })
  await r.handle({ kind: "send", issue: "7", text: "what do you need from me? an approval?", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  const sentAt = new Date().toISOString()
  expect(store.labels("7").waiting).toBe("you")
  expect(store.labels("7").undelivered).toMatch(/^message@.+@2$/)
  await Bun.sleep(5)
  arrive(true)
  for (let i = 0; i < 100 && store.posted.length < 2; i++) await Bun.sleep(5)
  // its turn is the one the send opened (so a done since then closes it), and sent.upto moves on
  expect(store.labels("7")["turn.at"]! <= sentAt).toBe(true)
  expect(store.labels("7")["sent.upto"]).toBe("2")
  expect(store.labels("7").waiting).toBeUndefined()
  expect(store.labels("7").undelivered).toBeUndefined()
  expect(store.posted.at(-1)).toMatchObject({ text: "Your message reached the agent after all, a little late: no need to send it again.", labels: { author: "runner" } })
})

test("an undelivered message the agent starts on gets its turn when it opens; the note and sent.upto wait for its transcript (DEV-13936)", async () => {
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((res) => (arrive = res))
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
  })
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  await r.look([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  const notes = () => store.posted.filter((p) => p.text.startsWith("Your message reached the agent after all"))
  for (let i = 0; i < 100 && store.labels("7")["turn.at"] === undefined; i++) await Bun.sleep(5)
  await Bun.sleep(10)
  expect(store.labels("7")["turn.at"]).toBeString()
  expect(store.labels("7").waiting).toBeUndefined()
  // working may be on something else (review 5): not told it arrived, not counted as sent
  expect(store.labels("7")["sent.upto"]).toBe("1")
  expect(notes()).toHaveLength(0)
  expect(store.labels("7").undelivered).toStartWith("message-started@")
  arrive(true) // its transcript shows it: now it's delivered
  for (let i = 0; i < 100 && !notes().length; i++) await Bun.sleep(5)
  expect(notes()).toHaveLength(1)
  expect(store.labels("7")["sent.upto"]).toBe("2")
  expect(store.labels("7").undelivered).toBeUndefined()
})

test("an undelivered message whose agent starts on something else is never said to have arrived (review 5)", async () => {
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but the agent's prompt still holds text and the message never showed up in its conversation", true, Promise.resolve(false))
  })
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "2" })
  await r.delivered()
  await Bun.sleep(5) // the watch has said no
  await r.look([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  for (let i = 0; i < 100 && store.labels("7")["turn.at"] === undefined; i++) await Bun.sleep(5)
  await Bun.sleep(10)
  expect(store.labels("7").waiting).toBeUndefined() // never both
  expect(store.labels("7")["sent.upto"]).toBe("1")
  expect(store.posted.filter((p) => p.text.startsWith("Your message reached"))).toEqual([])
})

test("a message sent after one that failed takes the failure's waiting=you off: never both (review 5)", async () => {
  let n = 0
  const { r, store } = await messaging(async () => {
    if (n++ === 0) throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, new Promise(() => {}))
  })
  await r.handle({ kind: "send", issue: "7", text: "first", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  expect(store.labels("7").waiting).toBe("you") // the screen took it off when he wrote the second, before this
  await r.handle({ kind: "send", issue: "7", text: "second", upto: "3" })
  await r.delivered()
  await Bun.sleep(0)
  expect(store.labels("7")["turn.at"]).toBeString()
  expect(store.labels("7").waiting).toBeUndefined()
  expect(store.labels("7").undelivered).toBeUndefined()
})

test("a late message replaces the turn its failure put back with its own, so its answer isn't dropped (review 3)", async () => {
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((res) => (arrive = res))
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
  })
  const before = new Date(Date.now() - 60_000).toISOString()
  store.relabel("7", { "turn.at": before }) // a turn open when he wrote
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  expect(store.labels("7")["turn.at"]).toBe(before) // given back
  const opened = store.labels("7").undelivered!.split("@")[1]
  arrive(true)
  for (let i = 0; i < 100 && store.labels("7")["turn.at"] === before; i++) await Bun.sleep(5)
  expect(store.labels("7")["turn.at"]).toBe(opened)
})

test("a message never pasted isn't watched, but a turn opening still takes Jacob's move away: never both (DEV-13936)", async () => {
  const { r, store } = await messaging(async () => {
    throw new Undelivered("something stayed typed in the agent's prompt for 10 minutes, so it was never pasted")
  })
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  expect(store.labels("7")).toMatchObject({ waiting: "you", undelivered: "unpasted" })
  // he submits what he'd typed in its prompt, and the agent works on that
  await r.look([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  for (let i = 0; i < 100 && store.labels("7")["turn.at"] === undefined; i++) await Bun.sleep(5)
  expect(store.labels("7")["turn.at"]).toBeString()
  expect(store.labels("7").waiting).toBeUndefined()
  expect(store.labels("7").undelivered).toBeUndefined()
  expect(store.labels("7")["sent.upto"]).toBe("1") // his message never got there
})

test("Jacob's late message the agent starts on in his review keeps it his review, as one that arrived in time (review 2)", async () => {
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, new Promise(() => {}))
  })
  store.relabel("7", { status: "review", review: "you" })
  await r.handle({ kind: "send", issue: "7", text: "why this name?", upto: "2" })
  await r.delivered()
  await Bun.sleep(0)
  expect(store.labels("7").waiting).toBe("you")
  await r.look([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  for (let i = 0; i < 100 && store.labels("7")["turn.at"] === undefined; i++) await Bun.sleep(5)
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", "sent.upto": "1" }) // sent once its transcript shows it
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a resend of the same words isn't taken for the first, late: no false note (DEV-13936)", async () => {
  const lates: ((ok: boolean) => void)[] = []
  const { r, store } = await messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, new Promise<boolean>((res) => lates.push(res)))
  })
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "2" })
  await r.delivered()
  await Bun.sleep(5)
  await r.handle({ kind: "send", issue: "7", text: "hello", upto: "3" }) // "Send it again."
  await r.delivered()
  await Bun.sleep(0)
  const second = store.labels("7").undelivered
  expect(second).toMatch(/@3$/)
  lates[0]!(true) // the first one's watch sees the resend's words
  await Bun.sleep(10)
  expect(store.labels("7").undelivered).toBe(second)
  expect(store.labels("7").waiting).toBe("you")
  expect(store.posted.filter((p) => p.text.startsWith("Your message reached"))).toEqual([])
  lates[1]!(true) // the resend's own: that one did arrive
  for (let i = 0; i < 100 && !store.posted.some((p) => p.text.startsWith("Your message reached")); i++) await Bun.sleep(5)
  expect(store.posted.filter((p) => p.text.startsWith("Your message reached"))).toHaveLength(1)
  expect(store.labels("7")["sent.upto"]).toBe("3")
})

test("messages to one agent go one at a time, in order", async () => {
  const log: string[] = []
  const { r } = await messaging(async (_row, text) => {
    log.push(`start ${text}`)
    await Bun.sleep(text === "a" ? 20 : 0)
    log.push(`end ${text}`)
  })
  await r.handle({ kind: "send", issue: "7", text: "a" })
  await r.handle({ kind: "send", issue: "7", text: "b" })
  await r.delivered()
  expect(log).toEqual(["start a", "end a", "start b", "end b"])
})

test("a /command waits behind a message to the same agent, and isn't checked", async () => {
  const log: string[] = []
  const { r } = await messaging(async (_row, text, o) => {
    log.push(`start ${text} check=${o?.check ?? true}`)
    await Bun.sleep(text === "a" ? 20 : 0)
    log.push(`end ${text}`)
  })
  await r.handle({ kind: "send", issue: "7", text: "a" })
  await r.handle({ kind: "command", issue: "7", text: "/compact" })
  await r.delivered()
  expect(log).toEqual(["start a check=true", "end a", "start /compact check=false", "end /compact"])
})

// ---- DEV-10385: agents' tabs open one at a time

// A Rex whose tabs take a moment to open, and which can tell how many were opening at once. With
// `failFirst` the first one fails, whichever issue's it is: their order isn't fixed.
function slowRex(failFirst = false) {
  const seen = { most: 0, opened: [] as string[], failed: [] as string[] }
  let opening = 0
  const open = async (o: { label: string }) => {
    seen.most = Math.max(seen.most, ++opening)
    await Bun.sleep(5)
    opening--
    if (failFirst && (!seen.failed.length || seen.failed[0] === o.label)) { // both its tries (DEV-18131)
      seen.failed.push(o.label)
      throw new Error("rex: timeout")
    }
    seen.opened.push(o.label)
    return { block_id: `block:${o.label}`, session_id: "s" }
  }
  return { seen, deps: { listAgents: async () => [], paneExists: async () => true, foreground: async () => null, spawn: open, resume: open } }
}

// Four assigned issues in Todo, each in a project of its own, so the start rule starts all at once.
// A start reads its issue's thread just before it opens a tab: each read waits for all four, so the
// four get there together however long each took (without the queue, four tabs open at once).
function fourReady() {
  const store = new FakeStore(["1", "2", "3", "4"].map((id) => task(id, { status: "todo", agent: "claude", project: `p${id}` })))
  const all = Promise.withResolvers<void>()
  const thread = store.board.thread.bind(store.board)
  let reads = 0
  store.board.thread = async (id) => {
    if (++reads === 4) all.resolve()
    await all.promise
    return thread(id)
  }
  return store
}
const WITH_CLAUDE = { ...CONFIG, profiles: { claude: { agent: "claude" } } }

test("agents started in the same look open their tabs one at a time, so none loses its folder's trust", async () => {
  const store = fourReady()
  const rex = slowRex()
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.tick()
  await r.started()
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"])
  expect(rex.seen.most).toBe(1)
  for (const id of ["1", "2", "3", "4"]) expect(store.labels(id)).toMatchObject({ "rex.block": `block:DEV-${id}`, status: "progress" })
})

test("a started worker's brief hands off through its runner's own state folder, which the agent's pane lacks (DEV-1258)", async () => {
  const store = new FakeStore([task("1", { status: "todo", agent: "claude" })])
  const briefs: string[] = []
  const spawn = async (o: { label: string; brief: string }) => (briefs.push(o.brief), { block_id: "block:w", session_id: "s" })
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, { listAgents: async () => [], paneExists: async () => true, foreground: async () => null, spawn })
  await r.tick()
  await r.started()
  expect(briefs).toHaveLength(1)
  expect(briefs[0]).toMatch(/BOARD_SCREEN_STATE=\S+ (\w+=\S+ )*\/\S+\/bin\/issue ready/)
})

test("a tab that fails to open is that issue's failure only: the ones queued behind it still open", async () => {
  const store = fourReady()
  const rex = slowRex(true)
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.tick()
  await r.started()
  const [key] = rex.seen.failed as [string]
  expect(rex.seen.failed).toEqual([key, key])
  const id = key.replace("DEV-", "")
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"].filter((k) => k !== key))
  expect(store.labels(id)).toEqual({ status: "todo", agent: "claude", project: `p${id}`, start: "failed", "start.at": expect.any(String), "start.why": "rex: timeout" })
  expect(r.lastError).toBe(`couldn't start claude on ${key}: rex: timeout`)
})

test("a resurrected agent waits its turn with the ones starting", async () => {
  const store = fourReady()
  store.relabel("4", { status: "progress", resume: JSON.stringify(["claude", "--resume", "conv-4"]) })
  const rex = slowRex()
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.handle({ kind: "resurrect", issue: "4", repo: tmpdir() })
  await r.tick()
  await r.started()
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"])
  expect(rex.seen.most).toBe(1)
})

test("a runner that has just taken over counts the agents the last one opened, listed or not (DEV-10532)", () => {
  // six started by the old runner (In Progress, a pane each), four waiting in Todo; Rex lists none yet
  const at = (id: string) => ({ createdAt: `2026-12-15T10:00:${id.padStart(2, "0")}.000Z` })
  const store = new FakeStore([
    project("90", "board-screen", { agents: "6" }),
    ...["1", "2", "3", "4", "5", "6"].map((id) => task(id, { status: "progress", agent: "fable", project: "board-screen", "rex.block": `block:${id}` }, at(id))),
    ...["7", "8", "9", "10"].map((id) => task(id, { status: "todo", agent: "fable", project: "board-screen" }, at(id))),
  ])
  const runner = new Runner(store, CONFIG)
  expect(store.issues().filter((i) => i.status === "todo")).toHaveLength(4)
  expect(toStart(store.issues(), runner.startFacts())).toEqual([])
})

test("the runner starts the current milestone's issue before an older loose one, and says why (DEV-13974)", async () => {
  // One place free in board-screen (agents=1): an older loose fix, and a newer issue in the
  // milestone its thread defines.
  const at = (s: string) => ({ createdAt: `2026-12-15T10:00:${s}.000Z` })
  const store = new FakeStore([
    project("90", "board-screen", { agents: "1" }),
    message("91", "90", "Work laptop\nDone when: the PR flow runs there", { kind: "milestone", milestone: "work-laptop", order: "1" }),
    task("1", { status: "todo", agent: "claude", project: "board-screen" }, at("01")),
    task("2", { status: "todo", agent: "claude", project: "board-screen", milestone: "work-laptop" }, at("02")),
  ])
  expect(store.milestones().map((m) => m.slug)).toEqual(["work-laptop"])
  const rex = slowRex()
  const logged: string[] = []
  const log = console.log
  console.log = (s: string) => void logged.push(s)
  try {
    const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
    await r.tick()
    await r.started()
  } finally {
    console.log = log
  }
  expect(rex.seen.opened).toEqual(["DEV-2"])
  expect(logged.find((l) => l.includes("starting claude on DEV-2"))).toEndWith("nothing blocks it; it goes before older DEV-1, since it's in the current milestone, Work laptop")
})

// ---- DEV-10484: each failure is its own

const ended = () => {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", "turn.at": at })])
  const dir = stateDir()
  const row: AgentRow = { block_id: "block:a", session_id: "s", state: "done", since: after(1000), agent: "claude" }
  const r = new Runner(store, CONFIG, dir, undefined, { listAgents: async () => [row], answer: async () => "All done.", waits: [] })
  const look = async () => (await r.tick(), await Bun.sleep(5))
  return { store, dir, r, look }
}

test("a reply the board will never take is said once in the thread, and the turn ends (DEV-1247)", async () => {
  const { store, look } = ended()
  const reply = store.board.reply.bind(store.board)
  let tries = 0
  store.board.reply = async (id, o) => {
    if (typeof o !== "string" && o.labels?.author === "claude") {
      tries++
      throw new BoardError("text_too_long", "A message's text is at most 10,000 characters.", 400, { origin: "board" })
    }
    return reply(id, o)
  }
  for (let i = 0; i < 3; i++) await look()
  expect(tries).toBe(1)
  expect(store.posted.map((p) => [p.text, p.labels?.kind])).toEqual([["claude replied, but not here: the board refused it (A message's text is at most 10,000 characters). The reply is only in its tab (`gt`).", "refused"]])
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you")
})

test("a reply the board couldn't take just then keeps its turn open, and the next look posts it", async () => {
  const { store, look } = ended()
  store.board.refuse("reply", "no answer", 502)
  await look()
  expect(store.labels("7")["turn.at"]).toBe(at)
  store.board.refuse("reply", null)
  await look()
  expect(store.posted.map((p) => p.text)).toEqual(["All done."])
  expect(store.labels("7")["turn.at"]).toBeUndefined()
})

// DEV-98: pi's own screen marks each message as a shell prompt (OSC 133), and Rex drops a `working`
// status at a new prompt, so a pi without the dotfiles' fix (DEV-11712, until a /reload) is listed
// with no state at all while it works, then `done` when it finishes. The turn the runner opened is
// what says it works, and pi's done still ends it.
test("a pi turn ends at pi's done, though Rex shows no state while it works", async () => {
  const store = new FakeStore([task("8", { status: "progress", agent: "pi", "rex.block": "block:p", "turn.at": at })])
  let row: AgentRow = { block_id: "block:p", session_id: "s", agent: "pi" }
  const r = new Runner(store, CONFIG, stateDir(), undefined, { listAgents: async () => [row], answer: async () => "DONE 2", waits: [] })
  await r.tick()
  expect(store.posted).toEqual([])
  expect(store.labels("8")["turn.at"]).toBe(at)
  row = { ...row, state: "done", since: after(1000) }
  await r.tick()
  expect(store.posted.map((p) => [p.text, p.labels?.author])).toEqual([["DONE 2", "pi"]])
  expect(store.labels("8")["turn.at"]).toBeUndefined()
})

// DEV-11777: at an overloaded or rate-limited reply pi says error, waits a few seconds, and says
// working again for its retry. The turn goes on, and only the retry's reply is posted.
test("a pi that retries after an error keeps its turn, and posts the retry's reply once", async () => {
  const store = new FakeStore([task("8", { status: "progress", agent: "pi", "rex.block": "block:p", "turn.at": at })])
  const now = () => new Date().toISOString()
  let row: AgentRow = { block_id: "block:p", session_id: "s", agent: "pi", state: "error", since: now() }
  const r = new Runner(store, CONFIG, stateDir(), undefined, { listAgents: async () => [row], answer: async () => "The real answer.", waits: [] })
  const look = async () => (await r.tick(), await Bun.sleep(5))
  await look()
  expect(store.posted).toEqual([])
  expect(store.labels("8")["turn.at"]).toBe(at)
  row = { ...row, state: "working", since: now() }
  await look()
  expect(store.labels("8")["turn.at"]).toBe(at)
  row = { ...row, state: "done", since: now() }
  await look()
  expect(store.posted.map((p) => p.text)).toEqual(["The real answer."])
  expect(store.labels("8")["turn.at"]).toBeUndefined()
})

test("an error that lasts still ends the turn, with its tab named for the details", async () => {
  const store = new FakeStore([task("8", { status: "progress", agent: "pi", "rex.block": "block:p", "turn.at": at })])
  const row: AgentRow = { block_id: "block:p", session_id: "s", agent: "pi", state: "error", since: after(1000) }
  const r = new Runner(store, CONFIG, stateDir(), undefined, { listAgents: async () => [row], answer: async () => "", waits: [] })
  await r.tick()
  await Bun.sleep(5)
  expect(store.posted.map((p) => p.text)).toEqual(["(the agent stopped with an error; its tab has the details)"])
  expect(store.labels("8")["turn.at"]).toBeUndefined()
})

test("an agent waiting at a long question in its tab is marked stuck, the question on one line that fits (DEV-11367)", async () => {
  const store = new FakeStore([task("8", { status: "progress", agent: "claude", "rex.block": "block:q", "turn.at": at })])
  const question = "Do you want to run this command?\n\n  " + "npm test ".repeat(60) + "\n\n❯ 1. Yes\n  2. No"
  const row: AgentRow = { block_id: "block:q", session_id: "s", agent: "claude", state: "blocked", since: new Date(Date.now() - 10 * 60_000).toISOString(), msg: question }
  const r = new Runner(store, CONFIG, stateDir(), undefined, { listAgents: async () => [row], waits: [] })
  await r.tick()
  await Bun.sleep(0)
  const msg = store.labels("8")["stuck.msg"]!
  expect(store.labels("8").stuck).toBe("blocked")
  expect(msg.startsWith("Do you want to run this command? npm test npm test")).toBe(true)
  expect(msg.length).toBeLessThanOrEqual(256)
  expect(store.posted).toEqual([])
})

test("a step of the look that fails is named, and the steps after it still run", async () => {
  const { store, dir, r } = ended()
  const projectLabel = store.projectLabel.bind(store)
  store.projectLabel = (p, k) => {
    if (k === "working.limit") throw new Error("boom") // only judging whether an agent is stuck reads it
    return projectLabel(p, k)
  }
  enqueue({ kind: "thread", issue: "7", id: "t" }, dir)
  await r.tick()
  expect(readStatus(dir)).toMatchObject({ error: "couldn't tell which agents are stuck: boom", okAt: expect.any(Number) })
  expect(takeAnswer("t", dir)).toMatchObject({ ok: true })
  expect(pending(dir)).toEqual([])
  expect(store.issue("7").status).toBe("progress")
})

// ---- DEV-10480: a worker that starts on its own during Jacob's review asks for changes

test("a worker that starts working on its own in Jacob's review goes back to In Progress; not where another has it or it lands", async () => {
  const inReview = (id: string, labels: Labels) => task(id, { status: "review", agent: "claude", "rex.block": `block:${id}`, ...labels })
  const store = new FakeStore([
    inReview("1", {}),
    inReview("2", { review: "you" }),
    inReview("3", { review: "later" }), // a stage this runner doesn't know: Needs you shows it as his, and so is it here
    inReview("4", { review: "agent" }),
    inReview("5", { review: "pr" }),
    inReview("8", { review: "team" }), // pr before DEV-12608, read as pr
    inReview("6", { review: "handoff" }),
    inReview("7", { review: "you", merge: "running" }),
  ])
  const r = new Runner(store, CONFIG, stateDir())
  await r.look(["1", "2", "3", "4", "5", "6", "7", "8"].map((id) => ({ block_id: `block:${id}`, session_id: "s", state: "working", agent: "claude" })))
  await Bun.sleep(0)
  expect(store.issues().map((i) => [i.key, i.status])).toEqual([
    ["DEV-1", "progress"],
    ["DEV-2", "progress"],
    ["DEV-3", "progress"],
    ["DEV-4", "review"],
    ["DEV-5", "review"],
    ["DEV-6", "review"],
    ["DEV-7", "review"],
    ["DEV-8", "review"],
  ])
  expect(store.issues().every((i) => store.labelOf(i.id, "turn.at"))).toBe(true)
})

// ---- DEV-11059: closing a turn closes only that turn

// DEV-7's turn (opened at `at`) has ended in block:a: done, or its pane gone. Reading the agent's
// reply waits for `release`, so whatever a test does meanwhile happens while the turn is closing.
function closing(o: { gone?: boolean; labels?: Labels; thread?: ReturnType<typeof message>[]; deps?: Partial<ConstructorParameters<typeof Runner>[4]> } = {}) {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", "turn.at": at, "sent.upto": "1", ...o.labels }), ...(o.thread ?? [])])
  const reading = Promise.withResolvers<void>()
  const read = Promise.withResolvers<void>()
  const answer = async () => (reading.resolve(), await read.promise, "All done.")
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, { answer, deliver: async () => {}, waits: [], ...o.deps })
  const rows: AgentRow[] = o.gone ? [] : [{ block_id: "block:a", session_id: "s", state: "done", since: after(1000), agent: "claude" }]
  const begin = async () => (await r.look(rows), await reading.promise)
  const release = async () => {
    read.resolve()
    for (let i = 0; i < 50 && !store.posted.some((p) => p.text === "All done."); i++) await Bun.sleep(2)
    await Bun.sleep(5)
  }
  return { store, r, begin, release }
}

test("Jacob's message sent while a turn closes opens a turn that stays open", async () => {
  const { store, r, begin, release } = closing()
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  const opened = store.labels("7")["turn.at"]
  expect(opened).not.toBe(at)
  await release()
  expect(store.posted.map((p) => p.text)).toEqual(["All done."]) // the turn that ended still has its reply
  expect(store.labels("7")["turn.at"]).toBe(opened)
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a resurrect into a new block while the old turn closes keeps the new block's turn open", async () => {
  const { store, r, begin, release } = closing({
    gone: true,
    labels: { resume: JSON.stringify(["claude", "--resume", "conv-7"]) },
    thread: [message("1", "7", "go"), message("2", "7", "are you there?")], // something to tell it: the resurrect opens a turn
    deps: { resume: async () => ({ block_id: "block:new", session_id: "s" }), foreground: async () => null, paneExists: async () => false },
  })
  await begin()
  await r.handle({ kind: "resurrect", issue: "7", repo: tmpdir() })
  await r.started()
  expect(store.labels("7")["rex.block"]).toBe("block:new")
  const opened = store.labels("7")["turn.at"]
  expect(opened).toBeString()
  await release()
  expect(store.labels("7")["turn.at"]).toBe(opened)
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a re-assign while the old turn closes keeps the new agent's turn open", async () => {
  const { store, r, begin, release } = closing({
    gone: true,
    deps: { spawn: async () => ({ block_id: "block:new", session_id: "s" }), listAgents: async () => [], paneExists: async () => true, foreground: async () => null },
  })
  await begin()
  await r.handle({ kind: "assign", issue: "7", profile: "claude", repo: tmpdir() })
  await r.started()
  expect(store.labels("7")["rex.block"]).toBe("block:new")
  const opened = store.labels("7")["turn.at"]
  expect(opened).toBeString()
  await release()
  expect(store.labels("7")["turn.at"]).toBe(opened)
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a turn that ends with nothing else opened still closes and waits for Jacob", async () => {
  const { store, begin, release } = closing()
  await begin()
  await release()
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you")
})

// DEV-12333: Jacob's message opened a turn while the old one closed, so that close closed nothing
// (DEV-11059); then the message didn't arrive, and the issue was left with no turn and nobody's move.
// `arrives` says, message by message, which ones get there (by default none).
function undeliveredWhileClosing(labels?: Labels, arrives: boolean[] = []) {
  const gate = Promise.withResolvers<void>()
  let n = 0
  const deliver = async () => {
    const ok = arrives[n++] ?? false
    await gate.promise
    if (!ok) throw new Undelivered("it was pasted, but never showed up in the agent's conversation")
  }
  const c = closing({ labels, deps: { deliver } })
  const rows: AgentRow[] = [{ block_id: "block:a", session_id: "s", state: "done", since: after(1000), agent: "claude" }]
  const fail = async () => (gate.resolve(), await c.r.delivered(), await Bun.sleep(5))
  const look = async () => (await c.r.look(rows), await Bun.sleep(5))
  return { ...c, fail, look }
}

test("a message that doesn't arrive while the old turn closes opens that turn again, and the next look closes it (DEV-12333)", async () => {
  const { store, r, begin, release, fail, look } = undeliveredWhileClosing()
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await release()
  expect(store.labels("7")["turn.at"]).not.toBe(at) // the message's turn: the old one's close closed nothing
  await fail()
  expect(store.labels("7")["turn.at"]).toBe(at)
  expect(store.labels("7").waiting).toBeUndefined()
  await look()
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you")
  expect(store.labels("7")["sent.upto"]).toBe("1")
  expect(store.posted.map((p) => p.text)).toEqual([
    "All done.", // once: the turn's reply key stops a second post
    "Couldn't deliver your message: it was pasted, but never showed up in the agent's conversation. Send it again.",
  ])
})

test("a hand-off whose turn closes while an undelivered message's turn is open still reaches Jacob's review (DEV-12333)", async () => {
  const { store, r, begin, release, fail, look } = undeliveredWhileClosing({ review: "handoff", "review.by": "jacob" })
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await release()
  expect(store.labels("7").review).toBe("handoff") // nothing landed: the message's turn was open
  await fail()
  await look()
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").review).toBe("you")
  expect(store.labels("7").waiting).toBe("you")
})

test("a message that doesn't arrive after a newer turn opened leaves that turn alone (DEV-12333)", async () => {
  const { store, r, begin, release, fail } = undeliveredWhileClosing()
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await release()
  const newer = after(5000)
  await store.label("7", { "turn.at": newer }) // say, a reviewer's findings sent meanwhile
  await fail()
  expect(store.labels("7")["turn.at"]).toBe(newer)
  expect(store.labels("7").waiting).toBeUndefined()
})

const UNDELIVERED = "Couldn't deliver your message: it was pasted, but never showed up in the agent's conversation. Send it again."

test("two messages that don't arrive while the old turn closes give back the turn before both, and the next look closes it (DEV-12333)", async () => {
  const { store, r, begin, release, fail, look } = undeliveredWhileClosing()
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await Bun.sleep(2) // a turn of its own
  await r.handle({ kind: "send", issue: "7", text: "and this", upto: "3" })
  await release()
  await fail()
  expect(store.labels("7")["turn.at"]).toBe(at)
  await look()
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you")
  expect(store.posted.map((p) => p.text)).toEqual(["All done.", UNDELIVERED, UNDELIVERED])
})

test("two messages that don't arrive while a handed-off turn closes still take it to Jacob's review (DEV-12333)", async () => {
  const { store, r, begin, release, fail, look } = undeliveredWhileClosing({ review: "handoff", "review.by": "jacob" })
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await Bun.sleep(2)
  await r.handle({ kind: "send", issue: "7", text: "and this", upto: "3" })
  await release()
  await fail()
  await look()
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").review).toBe("you")
})

test("of two messages, a first that doesn't arrive leaves the second's turn open when that one does (DEV-12333)", async () => {
  const { store, r, begin, release, fail } = undeliveredWhileClosing(undefined, [false, true])
  await begin()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  await Bun.sleep(2)
  await r.handle({ kind: "send", issue: "7", text: "and this", upto: "3" })
  const second = store.labels("7")["turn.at"]
  await release()
  await fail()
  expect(store.labels("7")["turn.at"]).toBe(second)
  expect(store.labels("7")["sent.upto"]).toBe("3")
  expect(store.labels("7").waiting).toBeUndefined()
})

test("two messages to an idle agent that don't arrive leave it waiting for Jacob, with no turn (DEV-12333)", async () => {
  const gate = Promise.withResolvers<void>()
  const { r, store } = await messaging(async () => {
    await gate.promise
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation")
  })
  await r.handle({ kind: "send", issue: "7", text: "a", upto: "2" })
  await Bun.sleep(2)
  await r.handle({ kind: "send", issue: "7", text: "b", upto: "3" })
  gate.resolve()
  await r.delivered()
  await Bun.sleep(5)
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").waiting).toBe("you")
})

test("a message that doesn't arrive at an idle worker whose review a reviewer has doesn't make it Jacob's (DEV-12333)", async () => {
  const store = new FakeStore([task("7", { status: "review", agent: "claude", "rex.block": "block:a", review: "agent" })])
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    deliver: async () => {
      throw new Undelivered("it was pasted, but never showed up in the agent's conversation")
    },
  })
  await r.look([{ block_id: "block:a", session_id: "s", state: "done", agent: "claude" }])
  await r.handle({ kind: "send", issue: "7", text: "how's it going?", upto: "2" })
  await r.delivered()
  await Bun.sleep(5)
  expect(store.labels("7")["turn.at"]).toBeUndefined()
  expect(store.labels("7").review).toBe("agent")
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a turn start the board refuses is said once and not tried again that turn, though Rex's since moves; a later turn is its own (DEV-11393)", async () => {
  const store = new FakeStore([task("1", { status: "progress", agent: "claude", "rex.block": "block:a" })])
  const label = store.board.label.bind(store.board)
  let tries = 0
  store.board.label = async (...a) => (tries++, label(...a))
  const r = new Runner(store, CONFIG, stateDir())
  const row = (state: string, ms: number): AgentRow[] => [{ block_id: "block:a", session_id: "s", state, since: after(ms), agent: "claude" }]
  const look = async (rows: AgentRow[], ms: number) => (await r.look(rows, t + ms), await Bun.sleep(5))
  const notes = () => store.posted.filter((p) => p.labels?.kind === "refused").length
  store.board.refuse("label", "no such label")
  // One turn: Rex's since moves while it works (its updated_at), and a blocked spell is the same turn.
  await look(row("working", 0), 1000)
  await look(row("working", 1500), 2000)
  await look(row("blocked", 2500), 3000)
  await look(row("working", 3500), 4000)
  expect([tries, notes()]).toEqual([1, 1])
  // It ends; the next turn the agent starts by itself is tried, and said, on its own.
  await look(row("done", 4500), 5000)
  await look(row("working", 5500), 6000)
  await look(row("working", 6500), 7000)
  expect([tries, notes()]).toEqual([2, 2])
  // And once the board takes it, a later turn opens.
  store.board.refuse("label", null)
  await look(row("done", 7500), 8000)
  await look(row("working", 8500), 9000)
  expect(store.labels("1")["turn.at"]).toBe(after(8500))
  expect([tries, notes()]).toEqual([3, 2])
})
