import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pickSession, type AgentRow } from "../src/agents"
import { Undelivered } from "../src/deliver"
import { done, enqueue, failing, FAILING_AFTER, lock, pending, readStatus, runnerPid, unlock } from "../src/requests"
import type { MessageView } from "@vercel/board"
import { toIssue, type Team } from "../src/model"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { judge, replyKey } from "../src/turns"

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
  expect(judge({ turnAt: at, state: "error", since: after(1000), now: t + 2000 })).toBe("end")
  // the last turn's done, before this one began: still waiting
  expect(judge({ turnAt: at, state: "done", since: after(-1000), now: t + 2000 })).toBeNull()
  expect(judge({ turnAt: at, state: "working", since: after(500), now: t + 2000 })).toBeNull()
  // a question in its tab doesn't end it
  expect(judge({ turnAt: at, state: "blocked", since: after(500), now: t + 2000 })).toBeNull()
})

test("a turn that ended while the runner was down still ends when it comes back", () => {
  expect(judge({ turnAt: at, state: "done", since: after(60_000), now: t + 3_600_000 })).toBe("end")
})

test("a turn whose pane is gone ends after a grace period", () => {
  expect(judge({ turnAt: at, state: "gone", now: t + 5000 })).toBeNull()
  expect(judge({ turnAt: at, state: "gone", now: t + 16000 })).toBe("end")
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
  const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
  const view = (id: string, status: string, state: string, needs: string[] = []) =>
    ({ id, channel: "dev", text: `#${id}`, re: null, labels: { status }, deleted: false, createdAt: "", version: 1, task: { state, needs } }) as unknown as MessageView
  const completed: string[] = []
  const labelled: string[] = []
  const store = {
    error: null,
    issues: () => [view("1", "done", "ready"), view("2", "backlog", "waiting", ["1"])].map((m) => toIssue(m, [team])!),
    taskState: () => "ready",
    labelOf: () => null,
    completeTask: async (id: string) => void completed.push(id),
    label: async (id: string) => void labelled.push(id),
  } as unknown as Store
  await new Runner(store, CONFIG).complete(store.issues()[0]!)
  expect(completed).toEqual(["1"])
  expect(labelled).toEqual([]) // #2 stays in Backlog: nothing leaves it by itself
})

test("a done issue whose task still waits is left open, and its thread told once", async () => {
  const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
  const m = { id: "15", channel: "dev", text: "x", re: null, labels: { status: "done" }, deleted: false, createdAt: "", version: 1, task: { state: "waiting", needs: ["12"] } } as unknown as MessageView
  const completed: string[] = []
  const replies: { text: string; key?: string }[] = []
  const store = {
    error: null,
    issues: () => [toIssue(m, [team])!],
    taskState: () => "waiting",
    openNeeds: () => ["12"],
    keyOf: (id: string) => `DEV-${id}`,
    labelOf: () => null,
    completeTask: async (id: string) => void completed.push(id),
    reply: async (_id: string, text: string, _l: unknown, key?: string) => (replies.push({ text, key }), { id: "r" }),
  } as unknown as Store
  const runner = new Runner(store, CONFIG) as unknown as { settle(): void }
  runner.settle()
  runner.settle()
  await Bun.sleep(0)
  expect(completed).toEqual([])
  expect(replies).toHaveLength(1)
  expect(replies[0]!.text).toContain("still waits on DEV-12")
  expect(replies[0]!.key).toBe("waits-15:12")
})

// ---- issue ready: the agent hands its issue to review

type Labels = Record<string, string>
function fakeStore(issues: { id: string; key: string; status: string; labels: Labels }[]) {
  const posted: { id: string; text: string; labels?: Labels; key: string }[] = []
  const keys = new Set<string>()
  const store = {
    error: null as string | null,
    issues: () => issues.map((i) => ({ id: i.id, key: i.key, status: i.status, agent: i.labels.agent ?? null })),
    labelOf: (id: string, k: string) => issues.find((i) => i.id === id)?.labels[k] ?? null,
    projectLabel: () => null,
    async reply(id: string, text: string, labels: Labels | undefined, key: string) {
      if (!keys.has(key)) posted.push({ id, text, labels, key })
      keys.add(key)
      return { id: "m" }
    },
    async label(id: string, set: Labels, unset: string[] = []) {
      const i = issues.find((x) => x.id === id)!
      Object.assign(i.labels, set)
      for (const k of unset) delete i.labels[k]
      if (set.status) i.status = set.status
    },
  }
  return { store, posted }
}

test("ready posts the summary and moves the agent's issue to In Review", async () => {
  const issues = [
    { id: "7", key: "DEV-7", status: "progress", labels: { agent: "claude", "rex.block": "block:a" } },
    { id: "8", key: "DEV-8", status: "progress", labels: { agent: "pi", "rex.block": "block:b" } },
  ]
  const { store, posted } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG)
  const req = { kind: "ready" as const, issue: "", block: "block:b", text: " Added X; tests pass. ", id: "r1" }
  await r.handle(req)
  await r.handle(req) // tried again: posted once
  expect(posted).toEqual([{ id: "8", text: "Added X; tests pass.", labels: { author: "pi", kind: "summary" }, key: "ready:r1" }])
  expect(issues.map((i) => i.status)).toEqual(["progress", "review"])
})

test("ready finds the issue by its branch when not in an agent's pane, and refuses a done one", async () => {
  const issues = [{ id: "7", key: "DEV-7", status: "progress", labels: {} as Labels }]
  const { store } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG)
  await r.handle({ kind: "ready", issue: "7", text: "done", id: "r2" })
  expect(issues[0]!.status).toBe("review")
  issues[0]!.status = "done"
  expect(r.handle({ kind: "ready", issue: "7", text: "again", id: "r3" })).rejects.toThrow("already done")
  expect(r.handle({ kind: "ready", issue: "9", block: "block:x", text: "x", id: "r4" })).rejects.toThrow("no issue has the agent")
  expect(r.handle({ kind: "ready", issue: "7", text: "  ", id: "r5" })).rejects.toThrow()
})

// ---- DEV-96: a stopped agent's conversation is kept on its issue, to resurrect it

test("the runner copies a running agent's resume record onto its issue, once", async () => {
  const issues = [
    { id: "7", key: "DEV-7", status: "progress", labels: { agent: "claude", "rex.block": "block:a" } as Labels },
    { id: "8", key: "DEV-8", status: "progress", labels: { agent: "claude", "rex.block": "block:b" } as Labels },
    { id: "9", key: "DEV-9", status: "progress", labels: { agent: "claude", "rex.block": "block:gone" } as Labels },
  ]
  const { store } = fakeStore(issues)
  let labelled = 0
  const label = store.label
  store.label = async (id, set) => (labelled++, label(id, set))
  const r = new Runner(store as unknown as Store, CONFIG) as unknown as { rows: Map<string, unknown>; keepResume(): void }
  r.rows = new Map([
    ["block:a", { block_id: "block:a", resume: { command: ["claude", "--resume", "conv-a", "--model", "opus", "--allowedTools", "Bash"], trusted: true } }],
    ["block:b", { block_id: "block:b", resume: { command: ["claude"] } }], // no conversation yet
  ])
  r.keepResume()
  r.keepResume()
  expect(issues[0]!.labels.resume).toBe(JSON.stringify(["claude", "--resume", "conv-a", "--model", "opus"]))
  expect(issues[1]!.labels.resume).toBeUndefined()
  expect(issues[2]!.labels.resume).toBeUndefined()
  expect(labelled).toBe(1)
})

test("resurrecting an agent with no conversation to resume fails, saying re-assign", async () => {
  const issues = [{ id: "7", key: "DEV-7", status: "progress", labels: { agent: "pi", "rex.block": "block:gone" } as Labels }]
  const { store } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG, stateDir(), undefined, { paneExists: async () => false })
  await r.handle({ kind: "resurrect", issue: "7", cwd: tmpdir() })
  await r.started()
  expect((r as unknown as { error: string }).error).toBe("couldn't resurrect DEV-7's agent: it has no conversation to resume (A re-assigns it)")
  expect(issues[0]!.labels["rex.block"]).toBe("block:gone")
})

// A resurrect's world: DEV-7 (no branch, so no worktree) whose agent's tab closed, with a thread
// where Jacob wrote twice after the last message it got (sent.upto 2).
function resurrecting(labels: Labels = {}) {
  const issue = { id: "7", key: "DEV-7", status: "progress", labels: { agent: "claude", "rex.block": "block:old", resume: JSON.stringify(["claude", "--resume", "conv-7"]), "sent.upto": "2", waiting: "you", ...labels } as Labels }
  const reply = (id: string, text: string, agent = false) => ({ id, who: agent ? "claude" : "jacob", agent, kind: null, text, at: "", version: 1 })
  const store = {
    error: null as string | null,
    issues: () => [{ id: "7", key: "DEV-7", status: issue.status, agent: "claude", parent: null, project: "screen", team: { key: "DEV" } }],
    labelOf: (_id: string, k: string) => issue.labels[k] ?? null,
    thread: async () => [reply("1", "go"), reply("2", "and this"), reply("3", "done", true), reply("4", "are you there?"), reply("5", "and then that")],
    async label(_id: string, set: Labels, unset: string[] = []) {
      Object.assign(issue.labels, set)
      for (const k of unset) delete issue.labels[k]
    },
  }
  const calls = { resume: [] as { agent: string; cwd: string; label: string; line: string; session: string }[], typed: [] as [string, string][], focused: [] as string[] }
  return { issue, store, calls }
}

test("resurrect opens the conversation in a new tab, told what Jacob wrote meanwhile (DEV-96)", async () => {
  const { issue, store, calls } = resurrecting()
  const dir = stateDir()
  const r = new Runner(store as unknown as Store, CONFIG, dir, undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null, // its pane is gone
    typeInto: async (b, t) => (calls.typed.push([b, t]), false),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  await r.handle({ kind: "resurrect", issue: "7", cwd: tmpdir() })
  await r.started()
  expect((r as unknown as { error: string | null }).error).toBeNull()
  expect(calls.resume.length).toBe(1)
  const o = calls.resume[0]!
  expect({ agent: o.agent, cwd: o.cwd, label: o.label, session: o.session }).toEqual({ agent: "claude", cwd: tmpdir(), label: "DEV-7", session: "screen" })
  const file = o.line.match(/cat (\S+) &&/)![1]!
  expect(o.line).toBe(`claude --resume conv-7 "$(cat ${file} && rm -f ${file})"`)
  expect(readFileSync(file, "utf8")).toBe("While your tab was closed Jacob wrote these in the issue's thread:\n\nare you there?\n\nand then that")
  expect(issue.labels["rex.block"]).toBe("block:new")
  expect(issue.labels["turn.at"]).toBeString()
  expect(issue.labels["sent.upto"]).toBe("5")
  expect(issue.labels.waiting).toBeUndefined()
  expect(calls.focused).toEqual([])
})

test("resurrect types the resume line into its pane when that's open at a shell", async () => {
  const { issue, store, calls } = resurrecting({ "sent.upto": "5" }) // nothing missed
  const r = new Runner(store as unknown as Store, CONFIG, stateDir(), undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => ({ name: "zsh", argv0: "-zsh" }),
    typeInto: async (b, t) => (calls.typed.push([b, t]), true),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  await r.handle({ kind: "resurrect", issue: "7", cwd: "/w/issue 7" })
  await r.started()
  expect(calls.typed).toEqual([["block:old", "\x15cd '/w/issue 7' && claude --resume conv-7\r"]])
  expect(calls.resume).toEqual([])
  expect(issue.labels["rex.block"]).toBe("block:old")
  expect(issue.labels["turn.at"]).toBeUndefined() // no first message: it waits for Jacob
})

test("an open pane with anything but a shell in front, or that Rex can't tell, is left alone: a new tab opens", async () => {
  for (const fg of [
    async () => ({ name: "2.1.347", argv0: "claude" }), // claude, missed by Rex's agent list
    async () => ({ name: "nvim", argv0: "nvim" }),
    async () => ({}), // Rex can't say what runs there
    async () => Promise.reject(new Error("rex: timeout")),
  ]) {
    const { issue, store, calls } = resurrecting()
    const r = new Runner(store as unknown as Store, CONFIG, stateDir(), undefined, {
      resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
      foreground: fg,
      typeInto: async (b, t) => (calls.typed.push([b, t]), true),
      focusBlock: async (b) => (calls.focused.push(b), true),
    })
    await r.handle({ kind: "resurrect", issue: "7", cwd: tmpdir() })
    await r.started()
    expect(calls.typed).toEqual([])
    expect(calls.resume.length).toBe(1)
    expect(issue.labels["rex.block"]).toBe("block:new")
  }
})

test("resurrecting an agent that's still running only brings it into view", async () => {
  const { issue, store, calls } = resurrecting()
  const r = new Runner(store as unknown as Store, CONFIG, stateDir(), undefined, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => ({ name: "zsh" }),
    typeInto: async (b, t) => (calls.typed.push([b, t]), true),
    focusBlock: async (b) => (calls.focused.push(b), true),
  })
  ;(r as unknown as { rows: Map<string, unknown> }).rows = new Map([["block:old", { block_id: "block:old" }]])
  await r.handle({ kind: "resurrect", issue: "7", cwd: tmpdir() })
  await r.started()
  expect(calls).toEqual({ resume: [], typed: [], focused: ["block:old"] })
  expect(issue.labels["sent.upto"]).toBe("2")
})

// ---- DEV-449: a runner whose pane is gone stops; one that's alive but failing counts as down

const emptyStore = () => ({ error: null, issues: () => [] }) as unknown as Store
const stateDir = () => mkdtempSync(join(tmpdir(), "runner-state-"))

test("a runner whose pane is gone stops", async () => {
  const asked: string[] = []
  let listed = 0
  const r = new Runner(emptyStore(), CONFIG, stateDir(), undefined, {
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
    const r = new Runner(emptyStore(), CONFIG, dir, undefined, { ...deps, listAgents: async () => [] })
    await r.tick()
    expect(r.orphaned).toBe(false)
    expect(readStatus(dir)?.okAt).toBeNumber()
    expect(readStatus(dir)?.block).toBe(deps.pane)
  }
})

test("a live runner whose every look fails counts as down after 30 s, with its error", async () => {
  const dir = stateDir()
  const r = new Runner(emptyStore(), CONFIG, dir, undefined, { listAgents: async () => Promise.reject(new Error("block target default is ambiguous")) })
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

test("rex do runs in an open session: $REX_SESSION's when it's open, else the first", () => {
  const sessions = [{ session_id: "session:a", label: "agents" }, { session_id: "session:b", label: "board-screen" }]
  expect(pickSession(sessions, "session:b")).toBe("session:b")
  expect(pickSession(sessions, "board-screen")).toBe("session:b")
  expect(pickSession(sessions, "session:closed")).toBe("session:a")
  expect(pickSession(sessions)).toBe("session:a")
  expect(pickSession([])).toBeNull()
})

// DEV-832: a message from the thread that hadn't reached the agent (it waited behind text typed in
// its prompt) left a turn open and sent.upto moved on, as if it had.
function messaging(deliver: (row: AgentRow, text: string, o?: { check?: boolean }) => Promise<void>) {
  const issues = [{ id: "7", key: "DEV-7", status: "progress", labels: { agent: "claude", "rex.block": "block:a", "sent.upto": "1" } as Labels }]
  const { store, posted } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG, stateDir(), undefined, { deliver })
  const row: AgentRow = { block_id: "block:a", session_id: "s", state: "done", agent: "claude" }
  ;(r as unknown as { rows: Map<string, AgentRow> }).rows = new Map([["block:a", row]])
  return { r, labels: issues[0]!.labels, posted }
}

test("a message that arrives opens a turn and moves sent.upto", async () => {
  const sent: string[] = []
  const { r, labels, posted } = messaging(async (_row, text) => void sent.push(text))
  await r.handle({ kind: "send", issue: "7", text: "what do you need from me? an approval?", upto: "2" })
  await r.delivered()
  expect(sent).toEqual(["what do you need from me? an approval?"])
  expect(labels["turn.at"]).toBeString()
  expect(labels["sent.upto"]).toBe("2")
  expect(posted).toEqual([])
})

test("a message that doesn't arrive opens no turn, keeps sent.upto, and says why on the thread (DEV-832)", async () => {
  const { r, labels, posted } = messaging(async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation")
  })
  await r.handle({ kind: "send", issue: "7", text: "what do you need from me? an approval?", upto: "2" })
  await r.delivered()
  expect(labels["turn.at"]).toBeUndefined()
  expect(labels["sent.upto"]).toBe("1")
  expect(posted.map((p) => [p.text, p.labels])).toEqual([
    ["Couldn't deliver your message: it was pasted, but never showed up in the agent's conversation. Send it again.", { author: "runner", kind: "undelivered" }],
  ])
})

test("messages to one agent go one at a time, in order", async () => {
  const log: string[] = []
  const { r } = messaging(async (_row, text) => {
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
  const { r } = messaging(async (_row, text, o) => {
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

// A Rex whose tabs take a moment to open, and which can tell how many were opening at once.
function slowRex(fails: string[] = []) {
  const seen = { most: 0, opened: [] as string[] }
  let opening = 0
  const open = async (o: { label: string }) => {
    seen.most = Math.max(seen.most, ++opening)
    await Bun.sleep(5)
    opening--
    if (fails.includes(o.label)) throw new Error("rex: timeout")
    seen.opened.push(o.label)
    return { block_id: `block:${o.label}`, session_id: "s" }
  }
  return { seen, deps: { listAgents: async () => [], paneExists: async () => true, foreground: async () => null, spawn: open, resume: open } }
}

// Four assigned issues in Todo, each in a project of its own, so the start rule starts all at once.
// A start reads its issue's thread just before it opens a tab: each read waits for all four, so the
// four get there together however long each took (without the queue, four tabs open at once).
function fourReady() {
  const labels: Record<string, Labels> = { "1": {}, "2": {}, "3": {}, "4": {} }
  const issue = (id: string) => ({ id, key: `DEV-${id}`, title: "Do it", body: "", status: labels[id]!.status ?? "todo", project: `p${id}`, agent: "claude", parent: null, needs: [], createdAt: at, version: 1, team: { key: "DEV" } })
  const all = Promise.withResolvers<void>()
  let reads = 0
  const store = {
    error: null as string | null,
    issues: () => Object.keys(labels).map(issue),
    labelOf: (id: string, k: string) => labels[id]![k] ?? null,
    taskState: () => "ready",
    openNeeds: () => [],
    projectLabel: () => null,
    async thread() {
      if (++reads === 4) all.resolve()
      await all.promise
      return []
    },
    async label(id: string, set: Labels, unset: string[] = []) {
      Object.assign(labels[id]!, set)
      for (const k of unset) delete labels[id]![k]
    },
  }
  return { labels, store: store as unknown as Store }
}
const WITH_CLAUDE = { ...CONFIG, profiles: { claude: { agent: "claude" } } }

test("agents started in the same look open their tabs one at a time, so none loses its folder's trust", async () => {
  const { labels, store } = fourReady()
  const rex = slowRex()
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.tick()
  await r.started()
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"])
  expect(rex.seen.most).toBe(1)
  for (const id of ["1", "2", "3", "4"]) expect(labels[id]).toMatchObject({ "rex.block": `block:DEV-${id}`, status: "progress" })
})

test("a tab that fails to open is that issue's failure only: the ones queued behind it still open", async () => {
  const { labels, store } = fourReady()
  const rex = slowRex(["DEV-1"])
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.tick()
  await r.started()
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-2", "DEV-3", "DEV-4"])
  expect(labels["1"]).toEqual({ start: "failed" })
  expect((r as unknown as { error: string | null }).error).toBe("couldn't start claude on DEV-1: rex: timeout")
})

test("an agent brought back waits its turn with the ones starting", async () => {
  const { labels, store } = fourReady()
  Object.assign(labels["4"]!, { status: "progress", resume: JSON.stringify(["claude", "--resume", "conv-4"]) })
  const rex = slowRex()
  const r = new Runner(store, WITH_CLAUDE, stateDir(), undefined, rex.deps)
  await r.handle({ kind: "resurrect", issue: "4", cwd: tmpdir() })
  await r.tick()
  await r.started()
  expect(rex.seen.opened.toSorted()).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"])
  expect(rex.seen.most).toBe(1)
})
