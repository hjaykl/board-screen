// The project keeper (DEV-100): when it runs, what it's briefed with, and that the runner posts its
// update in the project's thread, labelled and keyed, and writes nothing else.

import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { keeperBrief, keeperDue, keeperFacts, KEEPER_EVERY, KEEPER_LIMIT, KEEPER_QUIET } from "../src/keeper"
import { pending } from "../src/requests"
import { Runner } from "../src/runner"
import { FakeStore, issue, message, project, task } from "./fakes"

const T = Date.parse("2026-12-15T12:00:00.000Z")
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

// ---- when it runs

test("the keeper is due once a burst of landings has gone quiet, and at most once an hour", () => {
  const due = (o: Partial<Parameters<typeof keeperDue>[0]>) => keeperDue({ lastRun: null, updateAt: iso(T - 300 * MIN), doneAts: [], running: false, now: T, ...o })
  expect(due({})).toBe(false) // nothing landed
  expect(due({ doneAts: [null, iso(T - 400 * MIN)] })).toBe(false) // only before the last update, or with no time
  expect(due({ doneAts: [iso(T - 30 * MIN), iso(T - 2 * MIN)] })).toBe(false) // the burst is still going
  expect(due({ doneAts: [iso(T - 30 * MIN), iso(T - KEEPER_QUIET)] })).toBe(true) // quiet since
  expect(due({ doneAts: [iso(T - 30 * MIN)], running: true })).toBe(false)
  // Its last run started 40 minutes ago, and something landed after it: the hour isn't up.
  expect(due({ lastRun: iso(T - 40 * MIN), doneAts: [iso(T - 30 * MIN)] })).toBe(false)
  expect(due({ lastRun: iso(T - KEEPER_EVERY), doneAts: [iso(T - 30 * MIN)] })).toBe(true)
  // What landed before its last run was in that run's brief.
  expect(due({ lastRun: iso(T - 2 * KEEPER_EVERY), doneAts: [iso(T - 3 * KEEPER_EVERY)] })).toBe(false)
  // With no update and no run yet, any landing counts.
  expect(due({ updateAt: null, doneAts: [iso(T - 30 * MIN)] })).toBe(true)
})

// ---- what it's told

test("the keeper's brief counts from the issues: progress, landed since, in flight, waiting on Jacob, next", () => {
  const since = iso(T - 300 * MIN)
  const issues = [
    issue("1", { title: "Old work", status: "done", project: "p", doneAt: iso(T - 400 * MIN) }),
    issue("2", { title: "Message field", status: "done", project: "p", doneAt: iso(T - 60 * MIN) }),
    issue("3", { title: "Reviews", status: "review", project: "p", review: "you" }),
    issue("4", { title: "Keeper", status: "progress", project: "p" }),
    issue("5", { title: "Morning run", status: "todo", project: "p" }),
    issue("6", { title: "Blocked one", status: "todo", project: "p", blockedBy: ["5"] }),
    issue("7", { title: "Idea", status: "backlog", project: "p" }),
    issue("8", { title: "Gone", status: "canceled", project: "p" }),
    issue("9", { title: "Elsewhere", status: "done", project: "q", doneAt: iso(T - 60 * MIN) }),
  ]
  const f = keeperFacts("p", issues, since)
  expect([f.done, f.total, f.todo, f.backlog]).toEqual([2, 7, 2, 1])
  expect(f.landed.map((x) => x.key)).toEqual(["DEV-2"])
  expect(f.inFlight).toEqual([
    { key: "DEV-3", title: "Reviews", where: "In Review, your review" },
    { key: "DEV-4", title: "Keeper", where: "In Progress" },
  ])
  expect(f.waiting).toEqual([{ key: "DEV-3", title: "Reviews", why: "your review" }])
  expect(f.next.map((x) => x.key)).toEqual(["DEV-5"])

  const p = { slug: "p", id: "100", name: "Board screen", about: "", branch: null, update: "First slice works", updateAt: since }
  const replies = [{ id: "r1", who: "lead", agent: true, kind: "update", text: "First slice works", at: since, version: 1 }]
  const b = keeperBrief({ project: p, facts: f, replies, cli: "/x/bin/issue" })
  expect(b).toContain("Progress: 2/7 done")
  expect(b).toContain("DEV-2 Message field")
  expect(b).toContain("DEV-3 Reviews · In Review, your review")
  expect(b).toContain("never count or make up your own")
  expect(b).toContain("The last update in the project's thread (2026-12-15, by lead):\n\nFirst slice works")
  expect(b).toContain("**Waiting on you**")
  expect(b).toContain("Don't change the board") // it writes the update and nothing else
  expect(b).toContain("/x/bin/issue show DEV-n")
})

// ---- the runner

const calls: { spawn: any[]; closed: string[] } = { spawn: [], closed: [] }
let rows: any[] = []
let answers: Record<string, string> = {}
const rex = {
  listAgents: async () => rows,
  answer: async (b: string) => answers[b] ?? "",
  spawn: async (o: any) => (calls.spawn.push(o), { block_id: `block:keep${calls.spawn.length}`, session_id: "s" }),
  closeTab: async (b: string) => (calls.closed.push(b), true),
  paneExists: async () => true,
  waits: [],
}
const CONFIG = { profiles: { claude: { agent: "claude" }, reviewer: { agent: "claude", model: "fable" } }, reviewer: "reviewer", repos: {}, cwd: tmpdir() }

// Project `p` (its root #100, with the lead's hand-written update from yesterday) and its issues, a
// burst of three landed 20 to 12 minutes before `now`; DEV-4 is still at work.
function setup(now = Date.now()) {
  calls.spawn.length = calls.closed.length = 0
  rows = []
  answers = {}
  const store = new FakeStore([
    project("100", "p", {}, { text: "Board screen\nThe screen" }),
    message("101", "100", "First slice works", { author: "lead", kind: "update" }, { createdAt: iso(now - 24 * 60 * MIN) }),
    task("1", { project: "p", status: "done", "done.at": iso(now - 20 * MIN) }, { task: { state: "completed" } }),
    task("2", { project: "p", status: "done", "done.at": iso(now - 15 * MIN) }, { task: { state: "completed" } }),
    task("3", { project: "p", status: "done", "done.at": iso(now - 12 * MIN) }, { task: { state: "completed" } }),
    task("4", { project: "p", status: "progress" }),
  ])
  const dir = mkdtempSync(join(tmpdir(), "keeper-"))
  return { store, dir, runner: new Runner(store, CONFIG, dir, undefined, rex), now }
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5)
}

test("after a burst of landings the runner starts the keeper once, posts its update in the project's thread and writes nothing else", async () => {
  const { store, runner, now } = setup()
  await runner.look([], now)
  await until(() => !!store.labels("100")["keeper.block"])
  await runner.look([], now) // the next look starts no second one
  expect(calls.spawn).toHaveLength(1)
  const s = calls.spawn[0]
  expect(s.profile).toEqual({ agent: "claude", model: "fable" }) // the reviewer's, with no keeper profile
  expect(s.label).toBe("p keeper")
  expect(s.session).toBe("p")
  expect(s.brief).toContain("Progress: 3/4 done")
  expect(s.brief).toContain("First slice works")
  const at = store.labels("100")["keeper.at"]!
  expect(store.labels("100")["keeper.block"]).toBe("block:keep1")

  // Its turn ends: its last reply is the update.
  const update = "Reviews and the message field are in; the keeper is next.\n\n**Built**\n- DEV-1, DEV-2, DEV-3\n\n**In flight**\n- DEV-4\n\n**Next**\nNothing.\n\n**Waiting on you**\nNothing."
  answers["block:keep1"] = update
  rows = [{ block_id: "block:keep1", session_id: "s", state: "done", since: iso(Date.parse(at) + 1000), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted).toEqual([{ id: "100", text: update, labels: { author: "keeper", kind: "update" }, key: `update:p:${at}` }])
  expect(calls.closed).toEqual(["block:keep1"])
  expect(store.projects()[0]!.update).toBe(update) // Home's line

  // Nothing else: the only label writes are the project root's keeper labels, and no issue changed.
  expect(store.labelled.every((w) => w.id === "100" && Object.keys(w.set).every((k) => k.startsWith("keeper.")) && w.unset.every((k) => k.startsWith("keeper.")))).toBe(true)
  expect([store.created, store.completed, store.board.wrote("post"), store.board.wrote("needs")]).toEqual([[], [], [], []])
  expect(store.labels("100")["keeper.at"]).toBe(at) // kept, for the hour between runs

  // Another landing ten minutes later: quiet again, but within the hour of the last run.
  store.relabel("4", { status: "done", "done.at": iso(Date.now()) })
  await runner.look([], Date.now() + 20 * MIN)
  expect(calls.spawn).toHaveLength(1)
  await runner.look([], Date.now() + KEEPER_EVERY + MIN)
  await until(() => calls.spawn.length === 2)
  expect(calls.spawn).toHaveLength(2)
})

test("a burst still landing doesn't start the keeper; nor does a landing the last update already covers", async () => {
  const { store, runner, now } = setup()
  store.relabel("3", { "done.at": iso(now - 2 * MIN) })
  await runner.look([], now)
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  store.relabel("100", { "keeper.at": iso(now - 2 * KEEPER_EVERY) })
  store.relabel("3", { "done.at": iso(now - 3 * KEEPER_EVERY) })
  for (const id of ["1", "2"]) store.relabel(id, { "done.at": iso(now - 3 * KEEPER_EVERY) })
  await runner.look([], now)
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
})

test("posted again after a look that couldn't unlabel it, the update keeps its key and is on the board once", async () => {
  const { store, runner, now } = setup()
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(now - 5 * MIN) })
  answers["block:k"] = "All quiet."
  rows = [{ block_id: "block:k", session_id: "s", state: "done", since: iso(now - MIN), agent: "claude" }]
  store.board.refuse("label", "the board is busy", 502)
  await runner.look(rows, now)
  await until(() => store.posted.length === 1)
  await Bun.sleep(20)
  store.board.refuse("label", null)
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  const keys = store.posted.map((p) => p.key)
  expect(new Set(keys).size).toBe(1)
  expect(store.board.replies.get("100")!.filter((r) => r.labels.kind === "update" && r.text === "All quiet.")).toHaveLength(1)
})

test("a keeper with nothing to say, or past its time, posts nothing and its tab closes", async () => {
  const { store, runner, now } = setup()
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(now - KEEPER_LIMIT - MIN) })
  rows = [{ block_id: "block:k", session_id: "s", state: "working", since: iso(now - MIN), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted).toEqual([])
  expect(calls.closed).toEqual(["block:k"])
  expect(runner.lastError).toContain("ran past 30 minutes")
})

test("asked for (u, issue keeper), the keeper runs whatever the hour, and not while one writes", async () => {
  const { store, runner, dir, now } = setup()
  store.relabel("100", { "keeper.at": iso(now - 5 * MIN) })
  for (const id of ["1", "2", "3"]) store.relabel(id, { "done.at": undefined })
  await runner.look([], now)
  expect(calls.spawn).toHaveLength(0) // nothing new landed
  await runner.handle({ kind: "keeper", issue: "100", project: "p" })
  expect(calls.spawn).toHaveLength(1)
  rows = [{ block_id: "block:keep1", session_id: "s", state: "working", agent: "claude" }]
  runner.see(rows)
  await expect(runner.handle({ kind: "keeper", issue: "100", project: "p" })).rejects.toThrow("the keeper is already writing p's update")
  await expect(runner.handle({ kind: "keeper", issue: "100", project: "nope" })).rejects.toThrow("no project nope")
  expect(pending(dir)).toEqual([])
})
