// The keeper's morning run (DEV-14017): once a day each project's keeper runs, beside the runs after
// landings; a project with nothing new, none open or a stopped keeper is skipped and still gets the
// day; a restart never runs it twice. Times are given, never the real clock: the runner's are built
// with the local Date constructor, so 08:05 is 08:05 wherever the test runs.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  KEEPER_TRIES,
  keeperFacts,
} from "../src/keeper"
import {
  factsKey,
  keeperMorning,
} from "../src/keeper-morning"
import { Runner } from "../src/runner"
import {
  FakeStore,
  issue,
  message,
  project,
  task,
} from "./fakes"

const iso = (ms: number) => new Date(ms).toISOString()

// ---- the rule

test("the morning runs a project with something new, skips the rest with why, and waits for a keeper at work", () => {
  const now = Date.parse("2026-12-17T08:05:00Z")
  let asked = 0
  const m = (o: Partial<Parameters<typeof keeperMorning>[0]>) =>
    keeperMorning({ day: "2026-12-16", failed: 0, lastPosted: true, key: () => (asked++, "k2"), lastKey: "k1", morning: "08:00", now, open: true, timeZone: "Europe/London", writing: false, ...o })
  expect(m({})).toEqual({ act: "run", day: "2026-12-17", key: "k2" })
  expect(m({ lastKey: "k2" })).toEqual({ act: "skip", day: "2026-12-17", why: "nothing new" })
  // Its last run posted nothing, or never started: the same facts run again, since there is no update from them.
  expect(m({ lastKey: "k2", failed: 1, lastPosted: false })).toEqual({ act: "run", day: "2026-12-17", key: "k2" })
  expect(m({ lastKey: "k2", lastPosted: false })).toEqual({ act: "run", day: "2026-12-17", key: "k2" })
  expect(m({ failed: KEEPER_TRIES })).toEqual({ act: "skip", day: "2026-12-17", why: "stopped" })
  expect(m({ open: false })).toEqual({ act: "skip", day: "2026-12-17", why: "no open issues" })
  expect(m({ writing: true })).toEqual({ act: "wait" })
  asked = 0
  expect(m({ day: "2026-12-17" })).toBeNull() // done today
  expect(m({ now: Date.parse("2026-12-17T07:55:00Z") })).toBeNull() // not yet
  expect(m({ morning: undefined })).toBeNull() // `"morning": false`
  expect(asked).toBe(0) // the facts are counted only once it is due
})

test("the facts' key leaves out what the last update moves, and changes with the project", () => {
  const issues = [
    issue("1", { status: "done", project: "p", doneAt: "2026-12-16T10:00:00.000Z" }),
    issue("2", { status: "review", project: "p", review: "you" }),
    issue("3", { status: "todo", project: "p" }),
  ]
  const doneAts = issues.map((i) => i.doneAt)
  const before = keeperFacts({ slug: "p", issues, since: "2026-12-16T09:00:00.000Z" })
  const after = keeperFacts({ slug: "p", issues, since: "2026-12-16T11:00:00.000Z" })
  expect(before.landed).toHaveLength(1)
  expect(after.landed).toHaveLength(0)
  expect(factsKey(before, doneAts)).toBe(factsKey(after, doneAts))
  expect(factsKey(before, doneAts)).toMatch(/^[0-9a-f]{16}$/)
  const moved = issues.map((i) => (i.id === "2" ? { ...i, status: "done" as const } : i))
  expect(factsKey(keeperFacts({ slug: "p", issues: moved, since: null }), doneAts)).not.toBe(factsKey(before, doneAts))
  // A sub-issue filed and landed in between changes no top-level count: its done.at still moves the key.
  expect(factsKey(after, [...doneAts, "2026-12-17T07:55:00.000Z"])).not.toBe(factsKey(after, doneAts))
})

// ---- the runner

// The keepers' spawns: the lead's morning brief, which runs after them (DEV-145), is lead-morning.test.ts's.
const calls: { spawn: any[]; closed: string[]; lead: any[] } = { spawn: [], closed: [], lead: [] }
let rows: any[] = []
let answers: Record<string, string> = {}
let spawnFails: string | null = null
const rex = {
  listAgents: async () => rows,
  answer: async (b: string) => answers[b] ?? "",
  spawn: async (o: any) => {
    if (spawnFails) throw new Error(spawnFails)
    if (o.label === "lead") return (calls.lead.push(o), { block_id: `block:lead${calls.lead.length}`, session_id: "s" })
    calls.spawn.push(o)
    return { block_id: `block:keep${calls.spawn.length}`, session_id: "s" }
  },
  closeTab: async (b: string) => (calls.closed.push(b), true),
  paneExists: async () => true,
  waits: [],
}
const CONFIG = { profiles: { claude: { agent: "claude" }, reviewer: { agent: "claude", model: "fable" } }, reviewer: "reviewer", repos: {}, cwd: tmpdir(), morning: "08:00" }

/** 17 December 2026 (or `day`) at hh:mm, local time. */
const at = (h: number, m = 0, day = 17) => new Date(2026, 11, day, h, m).getTime()

// Project `p` (root #100) with an update from yesterday; DEV-1 landed long ago, DEV-2 is at work.
function setup(config: Record<string, unknown> = CONFIG) {
  calls.spawn.length = calls.closed.length = calls.lead.length = 0
  rows = []
  answers = {}
  const store = new FakeStore([
    project("100", "p", {}, { text: "Board screen\nThe screen" }),
    message("101", "100", "First slice works", { author: "lead", kind: "update" }, { createdAt: iso(at(18, 0, 16)) }),
    task("1", { project: "p", status: "done", "done.at": iso(at(12, 0, 15)) }, { task: { state: "completed" } }),
    task("2", { project: "p", status: "progress" }),
  ])
  const dir = mkdtempSync(join(tmpdir(), "keeper-morning-"))
  return { store, dir, runner: new Runner(store, config as typeof CONFIG, dir, undefined, rex) }
}
/** Waits for `ok`, and fails the test when it never comes: a wait that gave up quietly let a test whose
 *  run was skipped pass on the label a skip writes too (review 2). */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5)
  if (!ok()) throw new Error(`never came: ${ok.toString()}`)
}
/** Ends the keeper writing in `block` with `text`, and waits for the runner to post it. */
async function finish(store: FakeStore, runner: Runner, block: string, now: number, text = "Quiet.") {
  answers[block] = text
  // After the run's start, whichever clock that was on: the test's, or the real one startRun writes.
  rows = [{ block_id: block, session_id: "s", state: "done", since: iso(Math.max(Date.now(), now) + 1000), agent: "claude" }]
  await runner.look(rows, now)
  await until(() => !store.labels("100")["keeper.block"])
  rows = []
}

test("before the time nothing runs; at the first look after it the keeper runs once, its day and facts written before its tab opens", async () => {
  const { store, runner } = setup()
  await runner.look([], at(7, 59))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  expect(store.labels("100")["keeper.day"]).toBeUndefined()

  await runner.look([], at(8, 0))
  await until(() => !!store.labels("100")["keeper.block"])
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).toContain("Progress: 1/2 done")
  const labels = store.labels("100")
  expect(labels["keeper.day"]).toBe("2026-12-17")
  expect(labels["keeper.facts"]).toMatch(/^[0-9a-f]{16}$/)
  // In the same write as the run's start, before the pane's.
  const first = store.labelled.find((w) => w.id === "100")!
  expect(Object.keys(first.set).sort()).toEqual(["keeper.at", "keeper.day", "keeper.facts"])

  await finish(store, runner, "block:keep1", at(8, 3))
  expect(store.posted.map((p) => p.text)).toEqual(["Quiet."])
  // The same day, later: no second run.
  await runner.look([], at(8, 30))
  await runner.look([], at(23, 59))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(1)
})

test("asleep over 08:00, it runs at the first look after, the same day; a day that passed entirely isn't made up", async () => {
  const { store, runner } = setup()
  store.relabel("100", { "keeper.day": "2026-12-14" })
  await runner.look([], at(0, 10))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  await runner.look([], at(9, 30))
  await until(() => calls.spawn.length === 1)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-17")
})

test("a restart just after the day's label doesn't run it again", async () => {
  const { store, dir } = setup()
  // The runner wrote today's day and stopped before the tab opened.
  store.relabel("100", { "keeper.day": "2026-12-17", "keeper.at": iso(at(8, 0)) })
  const again = new Runner(store, CONFIG, dir, undefined, rex)
  await again.look([], at(8, 1))
  await again.look([], at(12, 0))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
})

test("a run after a landing at 07:50 doesn't cost the morning's: it goes beside their hour", async () => {
  const { store, runner } = setup()
  store.relabel("100", { "keeper.at": iso(at(7, 50)), "keeper.posted": iso(at(7, 50)) })
  await runner.look([], at(8, 1))
  await until(() => calls.spawn.length === 1)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-17")
})

test("one keeper at a time: the morning waits for a run after landings to end, then runs", async () => {
  const { store, runner } = setup()
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(at(7, 59)), "keeper.opened": iso(at(7, 59)) })
  rows = [{ block_id: "block:k", session_id: "s", state: "working", agent: "claude" }]
  await runner.look(rows, at(8, 0))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  expect(store.labels("100")["keeper.day"]).toBeUndefined() // not yet, rather than skipped
  await finish(store, runner, "block:k", at(8, 2), "Landed DEV-1.")
  await runner.look([], at(8, 3))
  await until(() => calls.spawn.length === 1)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-17")
})

test("nothing new since the last morning run: no run, and its day written all the same; something new runs it", async () => {
  const { store, runner } = setup()
  await runner.look([], at(8, 5, 16))
  await until(() => !!store.labels("100")["keeper.block"])
  await finish(store, runner, "block:keep1", at(8, 6, 16))
  const key = store.labels("100")["keeper.facts"]

  await runner.look([], at(8, 5))
  await until(() => store.labels("100")["keeper.day"] === "2026-12-17")
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(1)
  expect(store.labels("100")["keeper.facts"]).toBe(key)

  store.relabel("2", { status: "review" })
  await runner.look([], at(8, 5, 18))
  await until(() => calls.spawn.length === 2)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-18")
  expect(store.labels("100")["keeper.facts"]).not.toBe(key)
})

test("a keeper stopped after failing, and a project with nothing open, are skipped with their day", async () => {
  const { store, runner } = setup()
  store.relabel("100", { "keeper.failed": String(KEEPER_TRIES) })
  await runner.look([], at(8, 5))
  await until(() => store.labels("100")["keeper.day"] === "2026-12-17")
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)

  const other = setup()
  other.store.relabel("2", { status: "done", "done.at": iso(at(12, 0, 15)) }) // landed long ago: no run after landings either
  await other.runner.look([], at(8, 5))
  await until(() => other.store.labels("100")["keeper.day"] === "2026-12-17")
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
})

test('with "morning": false nothing runs in the morning and no day is written', async () => {
  const { store, runner } = setup({ ...CONFIG, morning: undefined })
  await runner.look([], at(8, 5))
  await runner.look([], at(23, 0))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  expect(store.labels("100")["keeper.day"]).toBeUndefined()
})

test("a morning run whose start failed runs again the next morning on the same facts (review 1)", async () => {
  const { store, runner } = setup()
  spawnFails = "Rex isn't up"
  try {
    await runner.look([], at(8, 0, 16))
    await until(() => runner.lastError?.includes("Rex isn't up") ?? false)
  } finally {
    spawnFails = null
  }
  expect(runner.lastError).toContain("couldn't start the morning keeper for p")
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-16") // written first: not again that day
  await runner.look([], at(9, 0, 16))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(0)
  await runner.look([], at(8, 0))
  await until(() => calls.spawn.length === 1)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-17")
})

test("a restart between the day's label and the tab runs it the next morning, on the same facts (review 1)", async () => {
  const { store, dir, runner } = setup()
  // Yesterday's morning ran and posted; today's wrote its labels and the runner stopped there.
  await runner.look([], at(8, 0, 16))
  await until(() => !!store.labels("100")["keeper.block"])
  await finish(store, runner, "block:keep1", at(8, 1, 16))
  const key = store.labels("100")["keeper.facts"]!
  store.relabel("100", { "keeper.day": "2026-12-17", "keeper.at": iso(at(8, 0)), "keeper.facts": key })
  const again = new Runner(store, CONFIG, dir, undefined, rex)
  await again.look([], at(9, 0))
  await Bun.sleep(10)
  expect(calls.spawn).toHaveLength(1) // not twice that day
  await again.look([], at(8, 0, 18))
  await until(() => calls.spawn.length === 2)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-18")
})

test("a sub-issue that landed overnight isn't nothing new (review 1)", async () => {
  const { store, runner } = setup()
  await runner.look([], at(8, 0, 16))
  await until(() => !!store.labels("100")["keeper.block"])
  await finish(store, runner, "block:keep1", at(8, 1, 16))
  store.put(task("3", { project: "p", parent: "2", status: "done", "done.at": iso(at(7, 55)) }, { task: { state: "completed" } }))
  await runner.look([], at(8, 0))
  await until(() => calls.spawn.length === 2)
  expect(store.labels("100")["keeper.day"]).toBe("2026-12-17")
})

test("a skip the board refuses waits before the next try (review 1)", async () => {
  const { store, runner } = setup()
  store.relabel("100", { "keeper.failed": String(KEEPER_TRIES) })
  // The lead's morning brief is done today, so its own refused labels don't say over the keeper's (DEV-145).
  store.put({ ...project("900", "x"), text: "(no focus note yet)", labels: { kind: "lead", "lead.day": "2026-12-17" } })
  store.board.refuse("label", "the board is busy", 502)
  let n = 0
  const label = store.label.bind(store)
  store.label = (...a: Parameters<typeof label>) => (n++, label(...a))
  const tries = () => n
  await runner.look([], at(8, 0))
  await until(() => runner.lastError?.includes("couldn't mark p's morning update skipped") ?? false)
  const once = tries()
  for (let k = 1; k <= 4; k++) await runner.look([], at(8, k)) // within RETRY_AFTER (5 minutes)
  await Bun.sleep(20)
  expect(tries()).toBe(once)
  store.board.refuse("label", null)
  await runner.look([], at(8, 10))
  await until(() => store.labels("100")["keeper.day"] === "2026-12-17")
})

test("only the morning's run is given the backlog and may suggest; a run Jacob asks for later isn't (DEV-14020)", async () => {
  const { store, runner } = setup()
  store.put(task("3", { project: "p", status: "backlog", from: "DEV-1" }, { text: "Already built?\n\nThe log's done entries." }))
  store.put(task("4", { project: "p", status: "backlog", follows: "1" }, { text: "A follow-up" }))
  await runner.look([], at(8, 0))
  await until(() => !!store.labels("100")["keeper.block"])
  const morning = calls.spawn[0].brief as string
  expect(morning).toContain("on its morning run")
  expect(morning).toContain("DEV-3 Already built? · ")
  expect(morning).toContain(" · from DEV-1\n    The log's done entries.")
  expect(morning).toMatch(/DEV-4 A follow-up · [^\n]* · from DEV-1/)
  expect(morning).toContain("Your limits: the update, and suggestions with")
  await finish(store, runner, "block:keep1", at(8, 3))

  await runner.handle({ kind: "keeper", issue: "100", project: "p" })
  await until(() => calls.spawn.length === 2)
  const asked = calls.spawn[1].brief as string
  expect(asked).not.toContain("Already built?")
  expect(asked).not.toContain("on its morning run")
  expect(asked).toContain("you write the update and nothing else")
})
