// The project keeper (DEV-100): when it runs, what it's briefed with, and that the runner posts its
// update in the project's thread, labelled and keyed, once for a burst of landings, and writes nothing else.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  KEEPER_EVERY,
  KEEPER_LIMIT,
  KEEPER_MAX_WAIT,
  KEEPER_QUIET,
  KEEPER_TRIES,
  keeperBrief,
  keeperDue,
  keeperFacts,
} from "../src/keeper"
import {
  type Milestone,
  milestoneRank,
} from "../src/model"
import { pending } from "../src/requests"
import { startOrder } from "../src/starting"
import { Runner } from "../src/runner"
import {
  FakeStore,
  issue,
  message,
  project,
  task,
} from "./fakes"

const T = Date.parse("2026-12-15T12:00:00.000Z")
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

// ---- when it runs

test("the keeper is due once a burst of landings has gone quiet, and at most once an hour", () => {
  const due = (o: Partial<Parameters<typeof keeperDue>[0]>) => keeperDue({ failed: 0, lastRun: null, posted: null, updateAt: iso(T - 300 * MIN), doneAts: [], running: false, now: T, ...o })
  expect(due({})).toBe(false) // nothing landed
  expect(due({ doneAts: [null, iso(T - 400 * MIN)] })).toBe(false) // only before the last update, or with no time
  expect(due({ doneAts: [iso(T - 30 * MIN), iso(T - 2 * MIN)] })).toBe(false) // the burst is still going
  expect(due({ doneAts: [iso(T - 30 * MIN), iso(T - KEEPER_QUIET)] })).toBe(true) // quiet since
  expect(due({ doneAts: [iso(T - 30 * MIN)], running: true })).toBe(false)
  // Its last run started 40 minutes ago, and something landed after it: the hour isn't up.
  expect(due({ lastRun: iso(T - 40 * MIN), doneAts: [iso(T - 30 * MIN)] })).toBe(false)
  expect(due({ lastRun: iso(T - KEEPER_EVERY), doneAts: [iso(T - 30 * MIN)] })).toBe(true)
  // What landed before the last run that posted was in that run's brief.
  expect(due({ lastRun: iso(T - 2 * KEEPER_EVERY), posted: iso(T - 2 * KEEPER_EVERY), doneAts: [iso(T - 3 * KEEPER_EVERY)] })).toBe(false)
  // A run that posted nothing covered nothing: what landed before it still counts, an hour on.
  expect(due({ lastRun: iso(T - 2 * KEEPER_EVERY), posted: null, doneAts: [iso(T - 3 * KEEPER_EVERY)] })).toBe(true)
  expect(due({ lastRun: iso(T - 30 * MIN), posted: null, doneAts: [iso(T - 3 * KEEPER_EVERY)] })).toBe(false)
  // A landing in the very millisecond its run started counts (told twice is harmless; never, lost).
  expect(due({ lastRun: iso(T - 2 * KEEPER_EVERY), posted: iso(T - 2 * KEEPER_EVERY), doneAts: [iso(T - 2 * KEEPER_EVERY)] })).toBe(true)
  // With no update and no run yet, any landing counts.
  expect(due({ updateAt: null, doneAts: [iso(T - 30 * MIN)] })).toBe(true)
})

test("a busy stretch that never goes quiet still gets a run once its oldest uncovered landing is an hour old (DEV-14988)", () => {
  const due = (o: Partial<Parameters<typeof keeperDue>[0]>) => keeperDue({ failed: 0, lastRun: null, posted: null, updateAt: iso(T - 300 * MIN), doneAts: [], running: false, now: T, ...o })
  // A landing every few minutes: never 10 quiet minutes.
  const busy = (oldest: number) => Array.from({ length: Math.floor(oldest / 5) + 1 }, (_, k) => iso(T - k * 5 * MIN)).concat(iso(T - oldest * MIN))
  expect(due({ doneAts: busy(50) })).toBe(false)
  expect(due({ doneAts: busy(KEEPER_MAX_WAIT / MIN) })).toBe(true)
  // Still at most once an hour.
  expect(due({ lastRun: iso(T - 30 * MIN), posted: null, doneAts: busy(KEEPER_MAX_WAIT / MIN) })).toBe(false)
  // What the last run covered doesn't count toward the hour.
  expect(due({ lastRun: iso(T - KEEPER_EVERY), posted: iso(T - 50 * MIN), doneAts: busy(90) })).toBe(false)
})

test("after KEEPER_TRIES runs in a row that posted nothing, the keeper runs unasked only once something lands after the last (DEV-14132)", () => {
  const due = (o: Partial<Parameters<typeof keeperDue>[0]>) => keeperDue({ failed: 0, lastRun: iso(T - 2 * KEEPER_EVERY), posted: null, updateAt: iso(T - 300 * MIN), doneAts: [iso(T - 3 * KEEPER_EVERY)], running: false, now: T, ...o })
  expect(due({ failed: KEEPER_TRIES - 1 })).toBe(true) // the hour is up: another try
  expect(due({ failed: KEEPER_TRIES })).toBe(false) // the same landings, a broken keeper: no more
  expect(due({ failed: KEEPER_TRIES + 2 })).toBe(false)
  expect(due({ failed: KEEPER_TRIES, doneAts: [iso(T - 3 * KEEPER_EVERY), iso(T - 30 * MIN)] })).toBe(true) // something new landed
})

test("a review waiting for room is said as such, not as an agent review (DEV-14988)", () => {
  const issues = [
    issue("1", { title: "Waits", status: "review", project: "p", review: "agent", reviewDue: iso(T - 5 * MIN) }),
    issue("2", { title: "Read", status: "review", project: "p", review: "agent" }),
  ]
  expect(keeperFacts({ slug: "p", issues, since: null }).inFlight.map((x) => x.where)).toEqual(["In Review, its reviewer waits for room", "In Review, agent review"])
})

// ---- what it's told

test("the keeper's next is in the runner's start order: the current milestone's first, then oldest (DEV-13974 review)", () => {
  const loose = Array.from({ length: 16 }, (_, k) => issue(String(k + 1), { status: "todo", project: "p", createdAt: iso(T - (100 - k) * MIN) }))
  const goal = [17, 18].map((n) => issue(String(n), { status: "todo", project: "p", milestone: "laptop", createdAt: iso(T - (20 - n) * MIN) }))
  const issues = [...loose, ...goal]
  const laptop: Milestone = { id: "m1", project: "p", slug: "laptop", name: "Work laptop", doneWhen: "", order: 1, target: null, createdAt: iso(T - 200 * MIN) }
  const f = keeperFacts({ slug: "p", issues, since: null, blocked: new Map(), todos: [], milestones: [laptop] })
  expect(f.next.map((x) => x.key).slice(0, 4)).toEqual(["DEV-17", "DEV-18", "DEV-1", "DEV-2"])
  expect(f.next.map((x) => x.key)).toEqual([...issues].sort(startOrder(milestoneRank([laptop], issues, []))).map((i) => i.key))
  // With no milestones, oldest first.
  expect(keeperFacts({ slug: "p", issues, since: null }).next.map((x) => x.key).slice(0, 3)).toEqual(["DEV-1", "DEV-2", "DEV-3"])
  const brief = keeperBrief({ project: { slug: "p", id: "100", name: "P", about: "", branch: null, update: null, updateAt: null }, facts: f, replies: [], cli: "issue" })
  expect(brief).toMatch(/next to start, in the order the runner starts them[^\n]*\n {2}- DEV-17/)
})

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
  const f = keeperFacts({ slug: "p", issues, since })
  expect([f.done, f.total, f.todo, f.backlog]).toEqual([2, 7, 2, 1])
  expect(f.landed.map((x) => x.key)).toEqual(["DEV-2"])
  expect(f.inFlight).toEqual([
    { key: "DEV-3", title: "Reviews", where: "In Review, your review" },
    { key: "DEV-4", title: "Keeper", where: "In Progress" },
  ])
  expect(f.waiting).toEqual([{ key: "DEV-3", title: "Reviews", why: "your review" }])
  expect(f.next.map((x) => x.key)).toEqual(["DEV-5"])
  // An agent at a question in its tab, and Jacob's open to-dos in the project, are his too.
  const todo = (id: string, project: string | null, done = false) => ({ id, key: `DEV-${id}`, team: issues[0]!.team, title: `To-do ${id}`, why: "", project, due: null, from: null, done, canceled: false, milestone: null, createdAt: since })
  const g = keeperFacts({ slug: "p", issues, since, blocked: new Map([["4", { msg: "trust this folder", since }]]), todos: [todo("20", "p"), todo("21", "p", true), todo("22", "q")] })
  expect(g.waiting.map((x) => [x.key, x.why])).toEqual([["DEV-3", "your review"], ["DEV-4", "a question in its tab"]])
  expect(g.todos.map((x) => x.key)).toEqual(["DEV-20"])
  // A pull request that waits on him (a draft, DEV-12691) says so in words, not its kind's name (DEV-15566).
  const draft = issue("10", { title: "Draft PR", status: "review", project: "p", review: "pr", pr: { number: 14, state: "draft", at: since, by: null, count: 1, feedback: null, theirs: null } })
  expect(keeperFacts({ slug: "p", issues: [draft], since }).waiting).toEqual([{ key: "DEV-10", title: "Draft PR", why: "its pull request" }])
  expect(keeperBrief({ project: { slug: "p", id: "100", name: "P", about: "", branch: null, update: null, updateAt: null }, facts: g, replies: [], cli: "issue" })).toContain("DEV-20 To-do 20")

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
  expect(store.labels("100")["keeper.posted"]).toBe(at) // the run that posted: the next counts from it

  // Another landing after it: quiet 20 minutes later, but within the hour of the last run.
  store.relabel("4", { status: "done", "done.at": iso(Date.parse(at) + 1000) })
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
  store.relabel("100", { "keeper.at": iso(now - 2 * KEEPER_EVERY), "keeper.posted": iso(now - 2 * KEEPER_EVERY) })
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

test("two quick asks start one keeper: the one just opened, not listed yet, still writes", async () => {
  const { store, dir, runner, now } = setup()
  const { enqueue } = await import("../src/requests")
  store.relabel("100", { "keeper.at": iso(now - 5 * MIN) })
  for (const id of ["1", "2", "3"]) store.relabel(id, { "done.at": undefined })
  enqueue({ kind: "keeper", issue: "100", project: "p" }, dir)
  enqueue({ kind: "keeper", issue: "100", project: "p" }, dir)
  await runner.look([], now)
  expect(calls.spawn).toHaveLength(1)
  expect(calls.closed).toEqual([])
  expect(store.labels("100")["keeper.block"]).toBe("block:keep1")
  expect(runner.lastError).toContain("the keeper is already writing p's update")
})

test("a keeper that stops with an error posts nothing, and what landed before that run counts for the next", async () => {
  const { store, runner, now } = setup()
  const at = iso(now - 5 * MIN)
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": at })
  answers["block:k"] = "I'll start by reading the project's issues."
  rows = [{ block_id: "block:k", session_id: "s", state: "error", since: iso(now - 4 * MIN), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted).toEqual([])
  expect(calls.closed).toEqual(["block:k"])
  expect(store.labels("100")["keeper.posted"]).toBeUndefined()
  // Within the hour of that run, none; past it, a new one, told of the burst that run never posted.
  await runner.look([], now + 30 * MIN)
  expect(calls.spawn).toHaveLength(0)
  await runner.look([], now + KEEPER_EVERY)
  await until(() => calls.spawn.length === 1)
  expect(calls.spawn[0].brief).toMatch(/Landed since the last update[^\n]*:\n  - DEV-3/)
})

test("a start that fails waits: the hour once the board has its time, five minutes when even that was refused", async () => {
  const { store, runner, now } = setup()
  const failing = new Runner(store, CONFIG, mkdtempSync(join(tmpdir(), "keeper-")), undefined, { ...rex, spawn: async () => (calls.spawn.push(1), Promise.reject(new Error("Rex isn't answering"))) })
  for (let k = 0; k < 5; k++) {
    await failing.look([], now + k * 1000)
    await Bun.sleep(5)
  }
  expect(calls.spawn).toHaveLength(1)
  expect(failing.lastError).toContain("Rex isn't answering")
  expect(store.labels("100")["keeper.at"]).toBeDefined() // its time is on the board: the hour holds after a restart too

  store.relabel("100", { "keeper.at": undefined })
  store.board.refuse("label", "no", 403)
  for (let k = 0; k < 5; k++) {
    await runner.look([], now + k * 1000)
    await Bun.sleep(5)
  }
  expect(calls.spawn).toHaveLength(1) // nothing opened: its time refused, no tab
  store.board.refuse("label", null)
  await runner.look([], Date.now() + 6 * MIN)
  await until(() => calls.spawn.length === 2)
  expect(calls.spawn).toHaveLength(2)
})

test("a keeper whose start took longer than Rex's grace isn't called gone: the grace counts from its tab opening (DEV-14132)", async () => {
  const { store, runner, now } = setup()
  // Its run started a minute ago (the thread read, the wait for other tabs, a slow spawn); its tab
  // opened 5 seconds ago, and Rex doesn't list it yet.
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(now - MIN), "keeper.opened": iso(now - 5000) })
  await runner.look([], now)
  await Bun.sleep(20)
  expect(store.labels("100")["keeper.block"]).toBe("block:k")
  expect(runner.lastError).toBeNull()
  // Still unlisted 20 seconds after it opened: gone.
  await runner.look([], now + 20_000)
  await until(() => !store.labels("100")["keeper.block"])
  expect(runner.lastError).toContain("its tab closed")
  expect(store.labels("100")["keeper.opened"]).toBeUndefined()
})

test("a keeper started before keeper.opened existed counts the grace from its run's start, as before", async () => {
  const { store, runner, now } = setup()
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(now - MIN) })
  await runner.look([], now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(runner.lastError).toContain("its tab closed")
})

test("the runner writes when the keeper's tab opened with its pane", async () => {
  const { store, runner, now } = setup()
  await runner.look([], now)
  await until(() => !!store.labels("100")["keeper.block"])
  const l = store.labels("100")
  expect(l["keeper.opened"]! >= l["keeper.at"]!).toBe(true)
})

test("an update that couldn't be read (a Rex timeout) is read again by the next look, not thrown away (DEV-14132)", async () => {
  const { store, now } = setup()
  let fails = 1
  const runner = new Runner(store, CONFIG, mkdtempSync(join(tmpdir(), "keeper-")), undefined, { ...rex, answer: async (b: string) => (fails-- > 0 ? Promise.reject(new Error("rex timed out")) : answers[b] ?? "") })
  const at = iso(now - 5 * MIN)
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": at, "keeper.opened": at })
  answers["block:k"] = "All quiet."
  rows = [{ block_id: "block:k", session_id: "s", state: "done", since: iso(now - MIN), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !!runner.lastError)
  await Bun.sleep(20)
  expect(runner.lastError).toContain("couldn't read p's update (rex timed out): the next look tries again")
  expect(store.labels("100")["keeper.block"]).toBe("block:k")
  expect(calls.closed).toEqual([])
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted.map((p) => p.text)).toEqual(["All quiet."])
  expect(store.labels("100")["keeper.posted"]).toBe(at)
  expect(calls.closed).toEqual(["block:k"])
})

test("an update that still can't be read once the run is past its time is given up, and its tab closes", async () => {
  const { store, now } = setup()
  const runner = new Runner(store, CONFIG, mkdtempSync(join(tmpdir(), "keeper-")), undefined, { ...rex, answer: async () => Promise.reject(new Error("rex timed out")) })
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(now - KEEPER_LIMIT - MIN) })
  rows = [{ block_id: "block:k", session_id: "s", state: "done", since: iso(now - MIN), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted).toEqual([])
  expect(calls.closed).toEqual(["block:k"])
  expect(runner.lastError).toContain("its transcript couldn't be read: rex timed out")
  expect(store.labels("100")["keeper.failed"]).toBe("1")
})

test("a keeper that always fails stops after KEEPER_TRIES runs, until something new lands or Jacob asks; an update clears the count (DEV-14132)", async () => {
  const { store, runner, now } = setup()
  // Each run stops with an error, an hour after the last (its start put at the look's time).
  let t = now
  for (let k = 1; k <= KEEPER_TRIES; k++) {
    await runner.look([], t)
    await until(() => !!store.labels("100")["keeper.block"])
    expect(calls.spawn).toHaveLength(k)
    store.relabel("100", { "keeper.at": iso(t), "keeper.opened": iso(t) })
    const block = store.labels("100")["keeper.block"]!
    await runner.look([{ block_id: block, session_id: "s", state: "error", since: iso(t + MIN), agent: "claude" }], t + 5 * MIN)
    await until(() => !store.labels("100")["keeper.block"])
    expect(store.labels("100")["keeper.failed"]).toBe(String(k))
    t += KEEPER_EVERY + MIN
  }
  expect(runner.lastError).toContain(`posted nothing ${KEEPER_TRIES} runs in a row, so it runs again when an issue lands, or when you press u`)
  // The hour is up, but nothing new landed: no fourth.
  await runner.look([], t)
  await Bun.sleep(20)
  expect(calls.spawn).toHaveLength(KEEPER_TRIES)

  // Jacob asks: it runs, and an update clears the count.
  await runner.handle({ kind: "keeper", issue: "100", project: "p" })
  expect(calls.spawn).toHaveLength(KEEPER_TRIES + 1)
  const block = store.labels("100")["keeper.block"]!
  answers[block] = "All quiet."
  rows = [{ block_id: block, session_id: "s", state: "done", since: iso(Date.now() + 1000), agent: "claude" }]
  await runner.look(rows, Date.now())
  await until(() => !store.labels("100")["keeper.block"])
  expect(store.posted.map((p) => p.text)).toEqual(["All quiet."])
  expect(store.labels("100")["keeper.failed"]).toBeUndefined()
})

test("a stopped keeper runs again, unasked, once an issue lands after its last run (DEV-14132)", async () => {
  const { store, runner, now } = setup()
  const last = iso(now - 2 * KEEPER_EVERY)
  store.relabel("100", { "keeper.at": last, "keeper.failed": String(KEEPER_TRIES) })
  for (const id of ["1", "2", "3"]) store.relabel(id, { "done.at": iso(now - 3 * KEEPER_EVERY) })
  await runner.look([], now)
  await Bun.sleep(20)
  expect(calls.spawn).toHaveLength(0)
  store.relabel("4", { status: "done", "done.at": iso(now - 30 * MIN) })
  await runner.look([], now)
  await until(() => calls.spawn.length === 1)
  expect(calls.spawn).toHaveLength(1)
})
