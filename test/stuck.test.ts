// DEV-624: stuck agents come to Jacob. The rules (src/stuck.ts), the labels the runner keeps, and
// the Needs-you row they make.
import { expect, test } from "bun:test"
import { tmpdir } from "node:os"
import type { MessageView } from "@vercel/board"
import { needsYou, toIssue, type Team } from "../src/model"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { asks, stuckLabels, stuckMark, stuckNow, stuckText, workingLimit, type StuckFacts } from "../src/stuck"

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

test("what the row and the card say", () => {
  const now = t
  expect(stuckText({ kind: "working", msg: null }, { turnAt: ago(75 * MIN), now })).toBe("working 75 min")
  expect(stuckText({ kind: "blocked", msg: "trust this folder" }, { turnAt: null, now })).toBe("waits in its tab: trust this folder")
  expect(stuckText({ kind: "stopped", msg: null }, { turnAt: null, now })).toBe("stopped without handing off")
  expect(stuckText({ kind: "gone", msg: null }, { turnAt: null, resurrect: true, now })).toBe("tab gone · write to resurrect · A re-assign")
  expect(stuckText({ kind: "gone", msg: null }, { turnAt: null, resurrect: false, now })).toBe("tab gone · A re-assign")
  expect(stuckMark({ kind: "working", msg: null }, { turnAt: ago(75 * MIN), now })).toBe("⚠ working 75m")
  expect(stuckMark({ kind: "gone", msg: null }, { turnAt: null, now })).toBe("✕ tab gone")
})

// ---- Needs you

const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
const view = (id: string, labels: Record<string, string>) =>
  ({ id, channel: "dev", text: `#${id}`, re: null, labels, deleted: false, createdAt: "2026-12-14T09:00:00.000Z", version: 1, task: { state: "ready", needs: [] } }) as unknown as MessageView

test("a stuck issue is a Needs-you row, from when it got stuck; not once done", () => {
  const issues = [
    view("1", { status: "progress", stuck: "working", "stuck.at": "2026-12-14T11:00:00.000Z", "turn.at": "2026-12-14T09:45:00.000Z" }),
    view("2", { status: "progress", waiting: "you", "waiting.at": "2026-12-14T10:30:00.000Z" }),
    view("3", { status: "done", stuck: "gone", "stuck.at": "2026-12-14T10:00:00.000Z" }),
    view("4", { status: "progress", stuck: "blocked", "stuck.msg": "trust this folder", "stuck.at": "2026-12-14T10:10:00.000Z" }),
  ].map((m) => toIssue(m, [team])!)
  expect(issues[0]!.stuck).toEqual({ kind: "working", at: "2026-12-14T11:00:00.000Z", msg: null })
  expect(issues[0]!.turnAt).toBe("2026-12-14T09:45:00.000Z")
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind])).toEqual([["4", "stuck"], ["2", "reply"], ["1", "stuck"]])
  // a question live in its tab (from Rex) says it first
  expect(needsYou(issues, new Map([["4", { msg: "trust this folder", since: "2026-12-14T10:05:00.000Z" }]]))[0]!.kind).toBe("question")
})

// ---- the runner decides it

type Labels = Record<string, string>
function runnerOn(issues: { id: string; status: string; labels: Labels }[], rows: Record<string, { state: string; since?: string; msg?: string }>) {
  const store = {
    error: null,
    issues: () => issues.map((i) => toIssue(view(i.id, { status: i.status, ...i.labels }), [team])!),
    labelOf: (id: string, k: string) => issues.find((i) => i.id === id)?.labels[k] ?? null,
    projectLabel: () => null,
    async label(id: string, set: Labels, unset: string[] = []) {
      const i = issues.find((x) => x.id === id)!
      Object.assign(i.labels, set)
      for (const k of unset) delete i.labels[k]
    },
  }
  const r = new Runner(store as unknown as Store, { profiles: {}, reviewer: "x", repos: {}, cwd: tmpdir() }) as unknown as { rows: Map<string, unknown>; stuck(): void }
  r.rows = new Map(Object.entries(rows).map(([b, row]) => [b, { block_id: b, session_id: "s", agent: "claude", ...row }]))
  return r
}

test("the runner labels a stuck agent's issue, and clears it once the agent moves on", async () => {
  const long = new Date(Date.now() - 75 * MIN).toISOString()
  const issues = [
    { id: "1", status: "progress", labels: { "rex.block": "block:a", "turn.at": long } as Labels },
    { id: "2", status: "progress", labels: { "rex.block": "block:b", "turn.at": new Date().toISOString() } as Labels },
    { id: "3", status: "progress", labels: { "rex.block": "block:c", waiting: "you", "waiting.at": long, asked: "no" } as Labels },
    { id: "4", status: "progress", labels: { "rex.block": "block:d", "turn.at": long } as Labels },
  ]
  const r = runnerOn(issues, {
    "block:a": { state: "working" },
    "block:b": { state: "working" },
    "block:c": { state: "done" },
    "block:d": { state: "blocked", since: new Date(Date.now() - 6 * MIN).toISOString(), msg: "trust this folder" },
  })
  r.stuck()
  await Bun.sleep(0)
  expect(issues.map((i) => i.labels.stuck ?? null)).toEqual<(string | null)[]>(["working", null, "stopped", "blocked"])
  expect(issues[3]!.labels["stuck.msg"]).toBe("trust this folder")
  const stuckAt = issues[0]!.labels["stuck.at"]
  expect(stuckAt).toBeTruthy()
  r.stuck() // still stuck: stuck.at stays
  expect(issues[0]!.labels["stuck.at"]).toBe(stuckAt)
  // DEV-1's turn ends, DEV-3 gets a message, DEV-4's question is answered
  delete issues[0]!.labels["turn.at"]
  issues[2]!.labels["turn.at"] = new Date().toISOString()
  r.rows.set("block:a", { block_id: "block:a", state: "done" })
  r.rows.set("block:d", { block_id: "block:d", state: "working" })
  r.stuck()
  // DEV-4's turn is still over the limit: now it's the turn's length
  expect(issues.map((i) => i.labels.stuck ?? null)).toEqual<(string | null)[]>([null, null, null, "working"])
  expect(issues[0]!.labels["stuck.at"]).toBeUndefined()
  expect(issues[3]!.labels["stuck.msg"]).toBeUndefined()
})

test("the runner marks an In Progress issue whose tab is gone only after it has stayed gone", async () => {
  const issues = [{ id: "1", status: "progress", labels: { "rex.block": "block:gone" } as Labels }]
  const r = runnerOn(issues, {}) as unknown as { rows: Map<string, unknown>; stuck(): void; goneSince: Map<string, number> }
  r.stuck()
  expect(issues[0]!.labels.stuck).toBeUndefined()
  r.goneSince.set("1", Date.now() - 3 * MIN) // as if first seen gone 3 min ago
  r.stuck()
  expect(issues[0]!.labels.stuck).toBe("gone")
  // resurrected: its pane is back
  r.rows.set("block:gone", { block_id: "block:gone", state: "idle" })
  r.stuck()
  expect(issues[0]!.labels.stuck).toBeUndefined()
  expect(r.goneSince.has("1")).toBe(false)
})

test("a finished issue's stuck label goes", async () => {
  const issues = [{ id: "1", status: "done", labels: { stuck: "gone", "stuck.at": at } as Labels }]
  const r = runnerOn(issues, {})
  r.stuck()
  expect(issues[0]!.labels.stuck).toBeUndefined()
})

test("a tab-gone mark survives a runner restart: kept, with its stuck.at, though the new runner has only just looked", async () => {
  const markedAt = new Date(Date.now() - 10 * MIN).toISOString()
  const issues = [
    { id: "1", status: "progress", labels: { "rex.block": "block:gone", stuck: "gone", "stuck.at": markedAt } as Labels },
    { id: "2", status: "progress", labels: { "rex.block": "block:gone2", stuck: "gone", "stuck.at": "not a time" } as Labels },
  ]
  const r = runnerOn(issues, {}) // a fresh runner: nothing in memory about when panes went missing
  r.stuck()
  r.stuck()
  expect(issues[0]!.labels.stuck).toBe("gone")
  expect(issues[0]!.labels["stuck.at"]).toBe(markedAt)
  expect(issues[1]!.labels.stuck).toBe("gone")
  // and it still clears once the pane is back
  r.rows.set("block:gone", { block_id: "block:gone", state: "idle" })
  r.stuck()
  expect(issues[0]!.labels.stuck).toBeUndefined()
})
