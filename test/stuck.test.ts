// DEV-624: stuck agents come to Jacob. The rules (src/stuck.ts), the labels the runner keeps, and
// the Needs-you row they make.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import { needsYou } from "../src/model"
import { Runner } from "../src/runner"
import {
  asks,
  countsFrom,
  slept,
  type StuckFacts,
  stuckLabels,
  stuckMark,
  stuckNow,
  stuckText,
  workingLimit,
} from "../src/stuck"
import {
  FakeStore,
  task,
} from "./fakes"

const at = "2026-12-14T10:00:00.000Z"
const t = Date.parse(at)
const MIN = 60_000
const ago = (ms: number) => new Date(t - ms).toISOString()

/** An agent in an In Progress issue, idle with no turn open: nothing stuck about it. */
const facts = (o: Partial<StuckFacts> = {}): StuckFacts => ({
  status: "progress",
  block: "block:a",
  starting: false,
  state: "idle",
  goneSince: null,
  turnAt: null,
  waitingYou: false,
  waitingAt: null,
  asked: null,
  limit: 60,
  now: t,
  progressAt: null,
  woke: null,
  ...o,
})

// ---- working longer than the limit

test("working: a turn open longer than the project's limit, the agent still at it", () => {
  expect(stuckNow(facts({ state: "working", turnAt: ago(59 * MIN) }))).toBeNull()
  expect(stuckNow(facts({ state: "working", turnAt: ago(61 * MIN) }))).toEqual({ kind: "working" })
  // the project's own limit
  expect(stuckNow(facts({ state: "working", turnAt: ago(61 * MIN), limit: 90 }))).toBeNull()
  expect(stuckNow(facts({ state: "working", turnAt: ago(31 * MIN), limit: 30 }))).toEqual({ kind: "working" })
  // its turn ended: it moved on
  expect(stuckNow(facts({ state: "done", turnAt: null }))).toBeNull()
  // a new turn (Jacob wrote to it) starts the clock again
  expect(stuckNow(facts({ state: "working", turnAt: ago(MIN) }))).toBeNull()
  // in review too: the worker answering Jacob's notes
  expect(stuckNow(facts({ status: "review", state: "working", turnAt: ago(61 * MIN) }))).toEqual({ kind: "working" })
})

test("working: a long turn still making progress isn't stuck; only one gone quiet for 20 min is (DEV-15691)", () => {
  const long = { state: "working", turnAt: ago(75 * MIN) }
  // progress 5 min ago (its transcript written, a test run): long and active, not stuck
  expect(stuckNow(facts({ ...long, progressAt: t - 5 * MIN }))).toBeNull()
  expect(stuckNow(facts({ ...long, progressAt: t }))).toBeNull()
  // quiet for over 20 min, or no progress to be seen: long and quiet, stuck
  expect(stuckNow(facts({ ...long, progressAt: t - 21 * MIN }))).toEqual({ kind: "working" })
  expect(stuckNow(facts({ ...long, progressAt: null }))).toEqual({ kind: "working" })
  // the limit stays the floor: a short turn gone quiet isn't stuck
  expect(stuckNow(facts({ state: "working", turnAt: ago(30 * MIN), progressAt: t - 25 * MIN }))).toBeNull()
  // a short question inside a long, busy turn: neither
  expect(stuckNow(facts({ state: "blocked", since: ago(MIN), turnAt: ago(75 * MIN), progressAt: t - MIN }))).toBeNull()
  // active again: a working mark is cleared
  const had = { kind: "working", msg: null }
  expect(stuckLabels(had, stuckNow(facts({ ...long, progressAt: t - 21 * MIN })), at)).toBeNull()
  expect(stuckLabels(had, stuckNow(facts({ ...long, progressAt: t - MIN })), at)?.unset).toContain("stuck")
  // the other kinds don't ask for progress
  expect(stuckNow(facts({ state: "blocked", since: ago(6 * MIN), progressAt: t }))).toEqual({ kind: "blocked" })
  expect(stuckNow(facts({ waitingYou: true, asked: "no", waitingAt: ago(31 * MIN), progressAt: t }))).toEqual({ kind: "stopped" })
  expect(stuckNow(facts({ state: "gone", goneSince: t - 3 * MIN, progressAt: t }))).toEqual({ kind: "gone" })
})

// ---- after a sleep (DEV-16805)

test("a turn across a sleep: its clock counts from the waking, so a paused agent isn't stuck on waking", () => {
  // a turn opened at 01:00, its last progress then; the lid opened 5 min ago
  const across = { state: "working", turnAt: ago(9 * 60 * MIN), progressAt: t - 9 * 60 * MIN, woke: t - 5 * MIN }
  expect(stuckNow(facts(across))).toBeNull()
  // without the waking, it was "working 540 min"
  expect(stuckNow(facts({ ...across, woke: null }))).toEqual({ kind: "working" })
  // the limit counts from the waking: 61 min after it, and quiet since, it is stuck
  expect(stuckNow(facts({ ...across, woke: t - 61 * MIN }))).toEqual({ kind: "working" })
  // a waking before the turn opened changes nothing
  expect(stuckNow(facts({ state: "working", turnAt: ago(30 * MIN), woke: t - 60 * MIN }))).toBeNull()
  expect(stuckNow(facts({ state: "working", turnAt: ago(61 * MIN), woke: t - 2 * 60 * MIN }))).toEqual({ kind: "working" })
})

test("stuck again after a quiet spell past the waking: the waking counts as progress, and then the quiet window runs", () => {
  // woke 70 min ago, past the limit since the waking
  const woken = { state: "working", turnAt: ago(9 * 60 * MIN), woke: t - 70 * MIN }
  // busy after waking, 5 min ago: not stuck
  expect(stuckNow(facts({ ...woken, progressAt: t - 5 * MIN }))).toBeNull()
  // nothing since the waking, or quiet for 21 min after some: stuck
  expect(stuckNow(facts({ ...woken, progressAt: t - 9 * 60 * MIN }))).toEqual({ kind: "working" })
  expect(stuckNow(facts({ ...woken, progressAt: null }))).toEqual({ kind: "working" })
  expect(stuckNow(facts({ ...woken, progressAt: t - 21 * MIN }))).toEqual({ kind: "working" })
  // a working limit shorter than the quiet window: the waking is the progress, so 20 min of quiet after it
  const short = { state: "working", turnAt: ago(9 * 60 * MIN), limit: 10, progressAt: null }
  expect(stuckNow(facts({ ...short, woke: t - 15 * MIN }))).toBeNull()
  expect(stuckNow(facts({ ...short, woke: t - 21 * MIN }))).toEqual({ kind: "working" })
})

test("blocked and stopped count from the waking too; gone doesn't (the runner's own clock)", () => {
  expect(stuckNow(facts({ state: "blocked", since: ago(8 * 60 * MIN), woke: t - 4 * MIN }))).toBeNull()
  expect(stuckNow(facts({ state: "blocked", since: ago(8 * 60 * MIN), woke: t - 6 * MIN }))).toEqual({ kind: "blocked" })
  const ended = { waitingYou: true, asked: "no", waitingAt: ago(8 * 60 * MIN) }
  expect(stuckNow(facts({ ...ended, woke: t - 29 * MIN }))).toBeNull()
  expect(stuckNow(facts({ ...ended, woke: t - 31 * MIN }))).toEqual({ kind: "stopped" })
  expect(stuckNow(facts({ state: "gone", goneSince: t - 3 * MIN, woke: t - MIN }))).toEqual({ kind: "gone" })
})

test("a sleep is a gap between looks of more than 2 minutes; a clock counts from no earlier than the waking", () => {
  expect(slept(null, t)).toBe(false) // the first look
  expect(slept(t - 1000, t)).toBe(false)
  expect(slept(t - 2 * MIN, t)).toBe(false)
  expect(slept(t - 2 * MIN - 1, t)).toBe(true)
  expect(countsFrom(ago(60 * MIN), t - 5 * MIN)).toBe(ago(5 * MIN))
  expect(countsFrom(ago(MIN), t - 5 * MIN)).toBe(ago(MIN))
  expect(countsFrom(ago(MIN), null)).toBe(ago(MIN))
  expect(countsFrom(null, t)).toBeNull()
  expect(countsFrom("not a time", t)).toBe("not a time")
})

test("the working limit is the project's working.limit in minutes, else 60", () => {
  expect(workingLimit(null)).toBe(60)
  expect(workingLimit("90")).toBe(90)
  expect(workingLimit(" 45 ")).toBe(45)
  expect(workingLimit("soon")).toBe(60)
  expect(workingLimit("0")).toBe(60)
})

// ---- waiting at a prompt in its tab

test("blocked: waiting at a prompt in its tab for over 5 minutes, with its question", () => {
  expect(stuckNow(facts({ state: "blocked", since: ago(4 * MIN), msg: "trust this folder", turnAt: ago(4 * MIN) }))).toBeNull()
  expect(stuckNow(facts({ state: "blocked", since: ago(6 * MIN), msg: "trust this folder", turnAt: ago(6 * MIN) }))).toEqual({ kind: "blocked", msg: "trust this folder" })
  expect(stuckNow(facts({ state: "blocked", since: ago(6 * MIN) }))).toEqual({ kind: "blocked" })
  // answered: it works again
  expect(stuckNow(facts({ state: "working", since: ago(10_000), turnAt: ago(7 * MIN) }))).toBeNull()
  // a short question inside a long turn: the turn's length is what's wrong
  expect(stuckNow(facts({ state: "blocked", since: ago(MIN), turnAt: ago(70 * MIN) }))).toEqual({ kind: "working" })
})

// ---- a turn that ended with nothing for Jacob

test("stopped: In Progress, its turn ended over 30 min ago without a hand-off or a question", () => {
  const ended = { waitingYou: true, asked: "no" }
  expect(stuckNow(facts({ ...ended, waitingAt: ago(29 * MIN) }))).toBeNull()
  expect(stuckNow(facts({ ...ended, waitingAt: ago(31 * MIN) }))).toEqual({ kind: "stopped" })
  // it asked him something: that's his turn, not stuck
  expect(stuckNow(facts({ ...ended, asked: "yes", waitingAt: ago(31 * MIN) }))).toBeNull()
  // a turn that ended before the runner kept whether it asked: not judged
  expect(stuckNow(facts({ ...ended, asked: null, waitingAt: ago(31 * MIN) }))).toBeNull()
  // handed off (issue ready): In Review, not stuck
  expect(stuckNow(facts({ ...ended, status: "review", waitingAt: ago(31 * MIN) }))).toBeNull()
  // Jacob wrote: a turn is open, and waiting=you is gone
  expect(stuckNow(facts({ asked: "no", waitingAt: ago(31 * MIN), turnAt: ago(MIN), state: "working" }))).toBeNull()
  expect(stuckNow(facts({ asked: "no", waitingAt: ago(31 * MIN), waitingYou: false }))).toBeNull()
})

test("whether a reply asks Jacob something: a question mark in its last paragraph", () => {
  expect(asks("Done the parser.\n\nShould the limit be per project or global?")).toBe(true)
  expect(asks("Which do you want: A or B? I'd go with A.")).toBe(true)
  expect(asks("Is it worth it? I checked.\n\nAll tests pass; carrying on tomorrow.")).toBe(false)
  expect(asks("Fixed it.")).toBe(false)
})

// ---- its tab gone

test("gone: In Progress and its pane gone for over 2 minutes; never while it's being started", () => {
  expect(stuckNow(facts({ state: "gone", goneSince: t - MIN }))).toBeNull()
  expect(stuckNow(facts({ state: "gone", goneSince: t - 3 * MIN }))).toEqual({ kind: "gone" })
  expect(stuckNow(facts({ state: "gone", goneSince: t - 3 * MIN, starting: true }))).toBeNull()
  // In Review, its work handed off: the tab closing is no loss
  expect(stuckNow(facts({ status: "review", state: "gone", goneSince: t - 3 * MIN }))).toBeNull()
  // no agent at all, or a finished issue: nothing to be stuck
  expect(stuckNow(facts({ block: null, state: "gone", goneSince: t - 3 * MIN }))).toBeNull()
  expect(stuckNow(facts({ status: "done", state: "working", turnAt: ago(90 * MIN) }))).toBeNull()
})

// ---- the labels

test("the labels: set with stuck.at when it gets stuck, kept while it stays, gone once it moves on", () => {
  expect(stuckLabels({ kind: null, msg: null }, null, at)).toBeNull()
  expect(stuckLabels({ kind: null, msg: null }, { kind: "working" }, at)).toEqual({ set: { stuck: "working", "stuck.at": at }, unset: ["stuck.msg"] })
  expect(stuckLabels({ kind: "working", msg: null }, { kind: "working" }, at)).toBeNull()
  expect(stuckLabels({ kind: "working", msg: null }, null, at)).toEqual({ set: {}, unset: ["stuck", "stuck.at", "stuck.msg"] })
  // another reason: a new stuck.at
  expect(stuckLabels({ kind: "working", msg: null }, { kind: "blocked", msg: "trust this folder" }, at)).toEqual({ set: { stuck: "blocked", "stuck.msg": "trust this folder", "stuck.at": at }, unset: [] })
  // a new question in the same wait: its words change, stuck.at stays
  expect(stuckLabels({ kind: "blocked", msg: "trust this folder" }, { kind: "blocked", msg: "allow Bash?" }, at)).toEqual({ set: { stuck: "blocked", "stuck.msg": "allow Bash?" }, unset: [] })
})

test("a question too long for a label, or on several lines, is written as one that fits, and not again (DEV-11367)", () => {
  const question = "Do you want to make this edit to src/runner.ts?\n❯ 1. Yes\n  2. No\n" + "x".repeat(400)
  const change = stuckLabels({ kind: null, msg: null }, { kind: "blocked", msg: question }, at)!
  const msg = change.set["stuck.msg"]!
  expect(msg.startsWith("Do you want to make this edit to src/runner.ts? ❯ 1. Yes 2. No x")).toBe(true)
  expect(msg.length).toBeLessThanOrEqual(256)
  expect(msg).not.toContain("\n")
  expect(stuckLabels({ kind: "blocked", msg }, { kind: "blocked", msg: question }, at)).toBeNull()
  // a question that's only spaces is none
  expect(stuckLabels({ kind: null, msg: null }, { kind: "blocked", msg: " \n " }, at)).toEqual({ set: { stuck: "blocked", "stuck.at": at }, unset: ["stuck.msg"] })
})

test("what the row and the card say", () => {
  const now = t
  expect(stuckText({ kind: "working", msg: null }, { turnAt: ago(75 * MIN), now })).toBe("working 75 min")
  expect(stuckText({ kind: "blocked", msg: "trust this folder" }, { turnAt: null, now })).toBe("waits in its tab: trust this folder")
  expect(stuckText({ kind: "stopped", msg: null }, { turnAt: null, now })).toBe("stopped without handing off")
  expect(stuckText({ kind: "gone", msg: null }, { turnAt: null, resurrect: true, now })).toBe("tab gone · write to resurrect · A re-assign")
  expect(stuckText({ kind: "gone", msg: null }, { turnAt: null, resurrect: false, now })).toBe("tab gone · A re-assign")
  expect(stuckMark({ kind: "working", msg: null }, { turnAt: ago(75 * MIN), now })).toEqual({ s: "⚠ working 75m", short: "⚠ working" })
  expect(stuckMark({ kind: "gone", msg: null }, { turnAt: null, now })).toEqual({ s: "✕ tab gone", short: "✕ gone" })
})

// ---- Needs you

test("a stuck issue is a Needs-you row, from when it got stuck; not once done", () => {
  const issues = new FakeStore([
    task("1", { status: "progress", stuck: "working", "stuck.at": "2026-12-14T11:00:00.000Z", "turn.at": "2026-12-14T09:45:00.000Z" }),
    task("2", { status: "progress", waiting: "you", "waiting.at": "2026-12-14T10:30:00.000Z" }),
    task("3", { status: "done", stuck: "gone", "stuck.at": "2026-12-14T10:00:00.000Z" }),
    task("4", { status: "progress", stuck: "blocked", "stuck.msg": "trust this folder", "stuck.at": "2026-12-14T10:10:00.000Z" }),
  ]).issues()
  expect(issues[0]!.stuck).toEqual({ kind: "working", at: "2026-12-14T11:00:00.000Z", msg: null })
  expect(issues[0]!.turnAt).toBe("2026-12-14T09:45:00.000Z")
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind])).toEqual([["4", "stuck"], ["2", "reply"], ["1", "stuck"]])
  // a question live in its tab (from Rex) says it first
  expect(needsYou(issues, new Map([["4", { msg: "trust this folder", since: "2026-12-14T10:05:00.000Z" }]]))[0]!.kind).toBe("question")
})

// ---- the runner decides it

type Row = { state: string; since?: string; msg?: string }
/** A runner over `store` whose looks list `rows` (changed between looks through the map it returns):
 *  stuck(now) is one look, which judges them. */
function runnerOn(store: FakeStore, rows: Record<string, Row>, o: { state?: string; transcriptAt?: (row: AgentRow) => number | null } = {}) {
  const r = new Runner(store, { profiles: {}, reviewer: "x", repos: {}, cwd: tmpdir() }, o.state ?? mkdtempSync(join(tmpdir(), "stuck-state-")), undefined, { transcriptAt: o.transcriptAt ?? (() => null) })
  const listed = new Map<string, AgentRow>(Object.entries(rows).map(([b, row]) => [b, { block_id: b, session_id: "s", agent: "claude", ...row }]))
  return { rows: listed, stuck: (now?: number) => r.look([...listed.values()], now) }
}
const stuckLabel = (store: FakeStore) => store.issues().map((i) => store.labelOf(i.id, "stuck"))

test("the runner labels a stuck agent's issue, and clears it once the agent moves on", async () => {
  const long = new Date(Date.now() - 75 * MIN).toISOString()
  const store = new FakeStore([
    task("1", { status: "progress", "rex.block": "block:a", "turn.at": long }),
    task("2", { status: "progress", "rex.block": "block:b", "turn.at": new Date().toISOString() }),
    task("3", { status: "progress", "rex.block": "block:c", waiting: "you", "waiting.at": long, asked: "no" }),
    task("4", { status: "progress", "rex.block": "block:d", "turn.at": long }),
  ])
  const r = runnerOn(store, {
    "block:a": { state: "working" },
    "block:b": { state: "working" },
    "block:c": { state: "done" },
    "block:d": { state: "blocked", since: new Date(Date.now() - 6 * MIN).toISOString(), msg: "trust this folder" },
  })
  await r.stuck()
  await Bun.sleep(0)
  expect(stuckLabel(store)).toEqual(["working", null, "stopped", "blocked"])
  expect(store.labels("4")["stuck.msg"]).toBe("trust this folder")
  const stuckAt = store.labels("1")["stuck.at"]
  expect(stuckAt).toBeTruthy()
  await r.stuck() // still stuck: stuck.at stays
  expect(store.labels("1")["stuck.at"]).toBe(stuckAt)
  // DEV-1's turn ends, DEV-3 gets a message, DEV-4's question is answered
  store.relabel("1", { "turn.at": undefined })
  store.relabel("3", { "turn.at": new Date().toISOString() })
  r.rows.set("block:a", { block_id: "block:a", session_id: "s", agent: "claude", state: "done" })
  r.rows.set("block:d", { block_id: "block:d", session_id: "s", agent: "claude", state: "working" })
  await r.stuck()
  // DEV-4's turn is still over the limit: now it's the turn's length
  expect(stuckLabel(store)).toEqual([null, null, null, "working"])
  expect(store.labels("1")["stuck.at"]).toBeUndefined()
  expect(store.labels("4")["stuck.msg"]).toBeUndefined()
})

test("the runner marks an In Progress issue whose tab is gone only after it has stayed gone", async () => {
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:gone" })])
  const r = runnerOn(store, {})
  await r.stuck(Date.now() - 3 * MIN) // first seen gone 3 min ago
  expect(store.labels("1").stuck).toBeUndefined()
  await r.stuck()
  expect(store.labels("1").stuck).toBe("gone")
  // resurrected: its pane is back
  r.rows.set("block:gone", { block_id: "block:gone", session_id: "s", agent: "claude", state: "idle" })
  await r.stuck()
  expect(store.labels("1").stuck).toBeUndefined()
  // gone again: only just, so not stuck yet
  r.rows.delete("block:gone")
  await r.stuck()
  expect(store.labels("1").stuck).toBeUndefined()
})

test("a finished issue's stuck label goes", async () => {
  const store = new FakeStore([task("1", { status: "done", stuck: "gone", "stuck.at": at })])
  const r = runnerOn(store, {})
  await r.stuck()
  expect(store.labels("1").stuck).toBeUndefined()
})

test("a tab-gone mark survives a runner restart: kept, with its stuck.at, though the new runner has only just looked", async () => {
  const markedAt = new Date(Date.now() - 10 * MIN).toISOString()
  const store = new FakeStore([
    task("1", { status: "progress", "rex.block": "block:gone", stuck: "gone", "stuck.at": markedAt }),
    task("2", { status: "progress", "rex.block": "block:gone2", stuck: "gone", "stuck.at": "not a time" }),
  ])
  const r = runnerOn(store, {}) // a fresh runner: nothing in memory about when panes went missing
  await r.stuck()
  await r.stuck()
  expect(store.labels("1").stuck).toBe("gone")
  expect(store.labels("1")["stuck.at"]).toBe(markedAt)
  expect(store.labels("2").stuck).toBe("gone")
  // and it still clears once the pane is back
  r.rows.set("block:gone", { block_id: "block:gone", session_id: "s", agent: "claude", state: "idle" })
  await r.stuck()
  expect(store.labels("1").stuck).toBeUndefined()
})

test("the runner asks a long turn for progress: its transcript written, or its branch's tests queued or running (DEV-15691)", async () => {
  const long = new Date(Date.now() - 75 * MIN).toISOString()
  const store = new FakeStore([
    task("1", { status: "progress", "rex.block": "block:a", "turn.at": long }), // its transcript written just now
    task("2", { status: "progress", "rex.block": "block:b", "turn.at": long }), // its tests running
    task("3", { status: "progress", "rex.block": "block:c", "turn.at": long }), // its tests queued
    task("4", { status: "progress", "rex.block": "block:d", "turn.at": long }), // quiet
    task("5", { status: "progress", "rex.block": "block:e", "turn.at": long }), // a dead run's slot
  ])
  const state = mkdtempSync(join(tmpdir(), "stuck-state-"))
  const slots = join(state, "test-slots")
  mkdirSync(slots)
  const branch = (id: string) => store.branchOf(id)
  writeFileSync(join(slots, "held-x.json"), JSON.stringify({ pid: process.pid, label: branch("2"), since: Date.now() }))
  writeFileSync(join(slots, "wait-y.json"), JSON.stringify({ pid: process.pid, label: branch("3") }))
  writeFileSync(join(slots, "held-z.json"), JSON.stringify({ pid: 2 ** 22 + 1, label: branch("5"), since: Date.now() }))
  let written: Record<string, number> = { "block:a": Date.now() - MIN, "block:d": Date.now() - 30 * MIN }
  const asked: string[] = []
  const r = runnerOn(
    store,
    Object.fromEntries(["a", "b", "c", "d", "e"].map((x) => [`block:${x}`, { state: "working" }])),
    {
      state,
      transcriptAt: (row) => {
        asked.push(row.block_id)
        return written[row.block_id] ?? null
      },
    },
  )
  await r.stuck()
  expect(stuckLabel(store)).toEqual([null, null, null, "working", "working"])
  // the tests running or queued answer for 2 and 3 without reading their transcripts
  expect(asked.sort()).toEqual(["block:a", "block:d", "block:e"])
  // DEV-4 shows progress again: its mark clears; DEV-1 goes quiet: marked
  written = { "block:a": Date.now() - 25 * MIN, "block:d": Date.now() }
  await r.stuck()
  expect(stuckLabel(store)).toEqual(["working", null, null, null, "working"])
})

test("a short turn isn't asked for progress", async () => {
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a", "turn.at": new Date(Date.now() - 10 * MIN).toISOString() })])
  const asked: string[] = []
  const r = runnerOn(store, { "block:a": { state: "working" } }, { transcriptAt: (row) => (asked.push(row.block_id), null) })
  await r.stuck()
  expect(asked).toEqual([])
  expect(stuckLabel(store)).toEqual([null])
})

test("the runner sees a gap between its looks as a waking: a turn paused by it isn't marked, and is once quiet past the waking (DEV-16805)", async () => {
  const now = Date.now()
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a", "turn.at": new Date(now - 10 * 60 * MIN).toISOString() })])
  const state = mkdtempSync(join(tmpdir(), "stuck-state-"))
  const r = runnerOn(store, { "block:a": { state: "working" } }, { state, transcriptAt: () => now - 10 * 60 * MIN })
  // looks a second apart: no gap, so a 2-hour turn quiet as long is stuck
  await r.stuck(now - 8 * 60 * MIN - 1000)
  await r.stuck(now - 8 * 60 * MIN)
  expect(stuckLabel(store)).toEqual(["working"])
  // the lid shut for 8 hours: the first look after it sees the gap, and the mark goes
  await r.stuck(now)
  expect(stuckLabel(store)).toEqual([null])
  // a minute later is no new waking; an hour and a quarter of quiet after it is stuck again
  await r.stuck(now + MIN)
  expect(stuckLabel(store)).toEqual([null])
  for (let m = 2; m <= 75; m++) await r.stuck(now + m * MIN) // a look a minute: never a gap
  expect(stuckLabel(store)).toEqual(["working"])
})

test("the waking is kept in the heartbeat: a runner started after it counts from it too", async () => {
  const now = Date.now()
  const state = mkdtempSync(join(tmpdir(), "stuck-state-"))
  writeFileSync(join(state, "runner.json"), JSON.stringify({ beat: now, error: null, errorAt: null, pid: 1, woke: now - 5 * MIN }))
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a", "turn.at": new Date(now - 9 * 60 * MIN).toISOString() })])
  const r = runnerOn(store, { "block:a": { state: "working" } }, { state })
  await r.stuck(now)
  expect(stuckLabel(store)).toEqual([null])
  // one with no waking kept marks it
  const fresh = runnerOn(store, { "block:a": { state: "working" } })
  await fresh.stuck(now)
  expect(stuckLabel(store)).toEqual(["working"])
})
