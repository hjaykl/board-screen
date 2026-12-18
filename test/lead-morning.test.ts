// The lead's morning brief (DEV-145): after the keepers, once a day, unless nothing changed since its last
// answer; its first line for Home until Jacob opens the lead's view or the day ends. Times are given, never
// the real clock: the runner's are built with the local Date constructor, so 08:05 is 08:05 wherever the
// test runs, and a run's labels the runner writes from the real clock are put on the test's.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type LeadFacts,
  leadFacts,
  NOTHING,
} from "../src/lead"
import {
  briefOrSkip,
  LEAD_WAIT,
  leadKey,
  leadMorning,
  morningLine,
  newestOf,
} from "../src/lead-morning"
import type { LogEntry } from "../src/log"
import {
  lineOf,
  parsePart,
  type Suggestion,
  suggestionLabels,
} from "../src/suggestions"
import type { Reply } from "../src/model"
import { Runner } from "../src/runner"
import {
  FakeStore,
  message,
  project,
  task,
} from "./fakes"

const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000
const TZ = "Europe/London"
const Z = (hhmm: string, day = 17) => Date.parse(`2026-12-${String(day).padStart(2, "0")}T${hhmm}:00Z`) // London is on UTC in December

// ---- the rule

test("before the time, off, or done today, nothing; at the first look after it, it begins", () => {
  const m = (o: Partial<Parameters<typeof leadMorning>[0]>) =>
    leadMorning({ began: null, day: "2026-12-16", keepers: [], morning: "08:00", now: Z("08:00"), timeZone: TZ, writing: false, ...o })
  expect(m({ now: Z("07:59") })).toBeNull()
  expect(m({ morning: undefined })).toBeNull() // `"morning": false`
  expect(m({ day: "2026-12-17" })).toBeNull() // ran or was skipped today
  expect(m({})).toEqual({ act: "begin" })
  // A begin of an earlier day isn't this morning's: it begins again.
  expect(m({ began: iso(Z("08:00", 16)) })).toEqual({ act: "begin" })
  expect(m({ began: "junk" })).toEqual({ act: "begin" })
})

test("at the first look, no keeper has started yet: it waits, rather than taking none writing for done", () => {
  const keepers = [{ day: "2026-12-16", writing: false }, { day: null, writing: false }]
  expect(leadMorning({ began: iso(Z("08:00")), day: "2026-12-16", keepers, morning: "08:00", now: Z("08:00"), timeZone: TZ, writing: false })).toEqual({ act: "wait" })
})

test("it is ready once every keeper has today's day and none writes, or 20 minutes after it began, whichever is first", () => {
  const began = iso(Z("08:00"))
  const m = (keepers: { day: string | null; writing: boolean }[], now: number, o: Partial<Parameters<typeof leadMorning>[0]> = {}) =>
    leadMorning({ began, day: "2026-12-16", keepers, morning: "08:00", now, timeZone: TZ, writing: false, ...o })
  const ran = { day: "2026-12-17", writing: false }
  const writing = { day: "2026-12-17", writing: true }
  expect(m([ran, ran], Z("08:01"))).toEqual({ act: "ready", day: "2026-12-17" }) // ran or skipped, all of them
  expect(m([], Z("08:01"))).toEqual({ act: "ready", day: "2026-12-17" }) // no projects
  expect(m([ran, writing], Z("08:19"))).toEqual({ act: "wait" })
  expect(m([ran, writing], Z("08:00") + LEAD_WAIT)).toEqual({ act: "ready", day: "2026-12-17" }) // a keeper that never ends
  expect(m([ran, { day: "2026-12-16", writing: false }], Z("08:20"))).toEqual({ act: "ready", day: "2026-12-17" }) // one never marked
  // The lead asked for with u is at it: the morning waits for it, whatever the keepers.
  expect(m([ran], Z("08:30"), { writing: true })).toEqual({ act: "wait" })
})

test("a late wake (09:30 for 08:00) begins at 09:30 and waits until 09:50 at most", () => {
  const keepers = [{ day: "2026-12-17", writing: true }]
  const m = (began: string | null, now: number) => leadMorning({ began, day: "2026-12-16", keepers, morning: "08:00", now, timeZone: TZ, writing: false })
  expect(m(null, Z("09:30"))).toEqual({ act: "begin" })
  expect(m(iso(Z("09:30")), Z("09:49"))).toEqual({ act: "wait" })
  expect(m(iso(Z("09:30")), Z("09:50"))).toEqual({ act: "ready", day: "2026-12-17" })
})

test("missed, it runs the same day; a day that passed isn't made up", () => {
  const ran = [{ day: "2026-12-17", writing: false }]
  const m = (o: Partial<Parameters<typeof leadMorning>[0]>) => leadMorning({ began: null, day: "2026-12-15", keepers: ran, morning: "08:00", now: Z("15:00"), timeZone: TZ, writing: false, ...o })
  expect(m({})).toEqual({ act: "begin" }) // asleep all morning: the first look of the afternoon
  expect(m({ began: iso(Z("15:00")) })).toEqual({ act: "ready", day: "2026-12-17" }) // only today, never the 16th
  // Begun at 23:50, the day ended before it was ready: the next day begins again.
  expect(m({ began: iso(Z("23:50", 16)), now: Z("08:05") })).toEqual({ act: "begin" })
})

test("skipped only when nothing changed since its last answer, after a run that posted it, with nothing logged or ended since", () => {
  const b = (o: Partial<Parameters<typeof briefOrSkip>[0]>) => briefOrSkip({ key: "k", lastKey: "k", lastPosted: true, lastAt: iso(Z("18:00", 16)), newest: null, ...o })
  expect(b({})).toBe("skip")
  expect(b({ lastKey: "j" })).toBe("run")
  expect(b({ lastPosted: false })).toBe("run") // its last run posted nothing
  expect(b({ lastKey: null, lastPosted: false, lastAt: null })).toBe("run") // never ran
  expect(b({ newest: iso(Z("17:00", 16)) })).toBe("skip") // logged before its last run: it read that
  expect(b({ newest: iso(Z("19:00", 16)) })).toBe("run") // a note, or an accept or drop, since
})

const at17 = (h: number, day = 17) => Z(`${String(h).padStart(2, "0")}:00`, day)
const suggestion = (id: string, by: string, o: Partial<Suggestion> = {}): Suggestion =>
  ({ id, key: `DEV-${id}`, by, project: "p", line: `Line ${id}`, why: `Why ${id}`, parts: [parsePart("assign 2")], together: false, ended: null, endedAt: null, taskState: "ready", team: { channel: "dev", key: "DEV", name: "Dev" }, createdAt: iso(at17(7)), ...o }) as Suggestion
const entry = (id: string, at: number): LogEntry => ({ id, at: iso(at), author: "jacob", entry: "note", project: null, text: `Note ${id}` })

function facts(o: Partial<Parameters<typeof leadFacts>[0]> = {}, now = Z("08:00")): LeadFacts {
  return leadFacts({
    blocked: new Map(),
    issues: [],
    lead: { id: "9", focus: "v1", focusAt: iso(now - 3 * 86400e3) },
    log: [],
    milestones: [],
    now,
    projects: [{ slug: "p", id: "900", name: "P", about: "", branch: null, update: "Quiet.", updateAt: iso(now - 3600e3) }],
    replies: [],
    start: { rank: () => 0, hasAgent: () => false, openNeeds: () => [], failed: () => false, max: () => 3, repoMax: () => null, repoOf: () => null, projectIn: () => "p", reviewing: () => false } as never,
    suggestions: [],
    todos: [],
    waiters: () => [],
    world: { issue: () => undefined, keyOf: (id: string) => `DEV-${id}`, taskState: () => "ready" } as never,
    ...o,
  })
}

test("the key leaves out what moves by itself: the time, ages, its own answers and its own open suggestions", () => {
  const base = leadKey(facts())
  expect(base).toMatch(/^[0-9a-f]{16}$/)
  // A day later, its own answer posted, the update and the focus note older: the same.
  const answer: Reply = { agent: true, at: iso(Z("08:10")), id: "1", kind: "morning", text: "DEV-1 first.", version: 1, who: "lead" }
  expect(leadKey(facts({ replies: [answer] }, Z("08:00", 18)))).toBe(base)
  // What it filed in that run, even when it pushes another off Next's three shown (review 1).
  const others = [suggestion("50", "keeper"), suggestion("51", "keeper"), suggestion("52", "runner")]
  const before = leadKey(facts({ suggestions: others }))
  expect(leadKey(facts({ suggestions: [suggestion("60", "lead", { createdAt: iso(at17(6)) }), ...others] }))).toBe(before)
  // What changed does count: a new update, the focus note, someone else's suggestion.
  expect(leadKey(facts({ projects: [{ slug: "p", id: "900", name: "P", about: "", branch: null, update: "Landed DEV-3.", updateAt: iso(Z("07:00")) }] }))).not.toBe(base)
  expect(leadKey(facts({ lead: { id: "9", focus: "the lab", focusAt: iso(Z("07:00")) } }))).not.toBe(base)
  expect(leadKey(facts({ suggestions: [suggestion("50", "keeper")] }))).not.toBe(base)
})

test("the log and what was ended leaving their windows change neither the key nor the newest past its last run (review 1)", () => {
  // A note on Friday the 18th at 17:00, the lead's answer at 18:00, then nothing all weekend.
  const lastAt = iso(at17(18, 18))
  const log = [entry("1", at17(17, 18))]
  const saturday = facts({ log }, at17(8, 19))
  const sunday = facts({ log }, at17(8, 20)) // the note is out of the two days
  expect(leadKey(sunday)).toBe(leadKey(saturday))
  expect(newestOf(saturday, iso(at17(17, 18)))).toBe(iso(at17(17, 18)))
  for (const newest of [iso(at17(17, 18)), null]) expect(briefOrSkip({ key: "k", lastKey: "k", lastPosted: true, lastAt, newest })).toBe("skip")
  // A drop 14 days ago passing out of what it reads: the same.
  const dropped = suggestion("70", "keeper", { ended: "dropped", endedAt: iso(at17(12, 3)) })
  expect(leadKey(facts({ suggestions: [dropped] }, at17(8, 17)))).toBe(leadKey(facts({ suggestions: [dropped] }, at17(8, 18))))
  // A new note, or Jacob accepting the lead's own suggestion, after its last run is newer: it runs.
  expect(newestOf(saturday, iso(at17(9, 19)))).toBe(iso(at17(9, 19)))
  const accepted = suggestion("60", "lead", { ended: "accepted", endedAt: iso(at17(19, 18)) })
  expect(newestOf(facts({ suggestions: [accepted] }, at17(8, 19)), null)).toBe(iso(at17(19, 18)))
})

const reply = (id: string, text: string, at: number, kind: string | null = "morning"): Reply => ({ agent: true, at: iso(at), id, kind, text, version: 1, who: "lead" })

test("Home's line: the newest morning answer's first line, today's, until he opens the lead's view; never Nothing to add.", () => {
  const brief = reply("2", "**Start DEV-12 the machines work:** nobody is on it.\n\nMore.", Z("08:10"))
  const asked = reply("3", "DEV-4 first.", Z("09:00"), null)
  const line = (o: Partial<Parameters<typeof morningLine>[0]>) => morningLine({ replies: [reply("1", "Yesterday's.", Z("08:10", 16)), brief, asked], seen: null, now: Z("10:00"), timeZone: TZ, ...o })
  expect(line({})).toEqual({ id: "2", text: "Start DEV-12 the machines work: nobody is on it.", at: iso(Z("08:10")) })
  expect(line({ seen: iso(Z("08:00")) })).not.toBeNull() // seen before it came
  expect(line({ seen: iso(Z("08:30")) })).toBeNull() // he opened the lead's view since
  expect(line({ now: Z("00:01", 18) })).toBeNull() // the day ended
  expect(line({ replies: [reply("4", NOTHING, Z("08:10"))] })).toBeNull()
  expect(line({ replies: [asked] })).toBeNull() // an answer he asked for isn't the morning's
})

// ---- the runner

const calls: { spawn: any[]; closed: string[] } = { spawn: [], closed: [] }
let rows: any[] = []
let answers: Record<string, string> = {}
const rex = {
  listAgents: async () => rows,
  answer: async (b: string) => answers[b] ?? "",
  spawn: async (o: any) => (calls.spawn.push(o), { block_id: o.label === "lead" ? `block:lead${calls.spawn.length}` : `block:keep${calls.spawn.length}`, session_id: "s" }),
  closeTab: async (b: string) => (calls.closed.push(b), true),
  paneExists: async () => true,
  waits: [],
}
const CONFIG = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: tmpdir(), morning: "08:00" }

/** 17 December 2026 (or `day`) at hh:mm, local time. */
const at = (h: number, m = 0, day = 17) => new Date(2026, 11, day, h, m).getTime()
const leads = () => calls.spawn.filter((s) => s.label === "lead")

/** Project `p` (#100) with DEV-2 at work, so its keeper runs in the morning; `done`: DEV-2 done long ago
 *  instead, so its keeper is skipped. The lead's thread is #300 when `lead` gives its labels. */
function setup(o: { done?: boolean; lead?: Record<string, string> } = {}) {
  calls.spawn.length = calls.closed.length = 0
  rows = []
  answers = {}
  const store = new FakeStore(
    [
      project("100", "p", {}, { text: "Board screen\nThe screen" }),
      message("101", "100", "First slice works", { author: "lead", kind: "update" }, { createdAt: iso(at(18, 0, 16)) }), // after DEV-2's landing: no keeper run for that
      task("2", { project: "p", ...(o.done ? { status: "done", "done.at": iso(at(12, 0, 10)) } : { status: "progress" }) }, { text: "Two", ...(o.done ? { task: { state: "completed" } } : {}) }),
      ...(o.lead ? [{ ...project("300", "x"), text: "board screen this week", labels: { kind: "lead", "focus.at": iso(at(9, 0, 14)), ...o.lead } }] : []),
    ],
    { nextId: 1000 },
  )
  const dir = mkdtempSync(join(tmpdir(), "lead-morning-"))
  return { store, dir, runner: new Runner(store, CONFIG as never, dir, undefined, rex) }
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5)
  if (!ok()) throw new Error(`never came: ${ok.toString()}`)
}
const leadOf = (store: FakeStore) => store.lead()!.id
const labels = (store: FakeStore) => store.labels(leadOf(store))

/** A keeper that never ends: at work in its tab since `since`. */
function keeperAtWork(store: FakeStore, since: number) {
  store.relabel("100", { "keeper.block": "block:k", "keeper.at": iso(since), "keeper.opened": iso(since), "keeper.day": "2026-12-17" })
  rows = [{ block_id: "block:k", session_id: "s", state: "working", agent: "claude", since: iso(since) }]
}

/** The lead's run started at `now` on the test's clock: its start and lead.morning, which startRun wrote
 *  from the real one, put on it, so its limit counts from there. */
function onTestClock(store: FakeStore, now: number) {
  const l = labels(store)
  const morning = l["lead.morning"] === l["lead.at"]
  store.relabel(leadOf(store), { "lead.at": iso(now), "lead.opened": iso(now), ...(morning ? { "lead.morning": iso(now) } : {}) })
}

/** Ends the lead's run in `block` with `text`, and waits for the runner to post it. */
async function finishLead(store: FakeStore, runner: Runner, block: string, now: number, text: string) {
  answers[block] = text
  rows = [...rows.filter((r) => r.block_id !== block), { block_id: block, session_id: "s", state: "done", since: iso(now + 1000), agent: "claude" }]
  await runner.look(rows, now + 2000)
  await until(() => !labels(store)["lead.block"])
  rows = rows.filter((r) => r.block_id !== block)
}

test("the first look begins the morning with no keeper started yet; the lead runs once the keeper's run ends, told it is the morning's, and posts once", async () => {
  const { store, runner } = setup()
  await runner.look([], at(7, 59))
  await Bun.sleep(10)
  expect(store.lead()).toBeNull()

  await runner.look([], at(8, 0))
  await until(() => !!store.labels("100")["keeper.block"])
  await until(() => !!store.lead() && !!labels(store)["morning.at"])
  expect(labels(store)["morning.at"]).toBe(iso(at(8, 0)))
  expect(leads()).toHaveLength(0) // the keeper is writing: the lead waits for its update
  const keeper = store.labels("100")["keeper.block"]!
  rows = [{ block_id: keeper, session_id: "s", state: "working", agent: "claude", since: iso(at(8, 0)) }]
  store.relabel("100", { "keeper.at": iso(at(8, 0)), "keeper.opened": iso(at(8, 0)) })
  await runner.look(rows, at(8, 5))
  await Bun.sleep(10)
  expect(leads()).toHaveLength(0)

  // The keeper posts its update; the next look the lead runs, its day and facts on before its tab opens.
  answers[keeper] = "Landed DEV-1."
  rows = [{ block_id: keeper, session_id: "s", state: "done", since: iso(at(8, 6)), agent: "claude" }]
  await runner.look(rows, at(8, 7))
  await until(() => !store.labels("100")["keeper.block"])
  rows = []
  await runner.look([], at(8, 8))
  await until(() => !!labels(store)["lead.block"])
  expect(leads()).toHaveLength(1)
  expect(leads()[0].brief).toStartWith("You're the lead of Jacob's board")
  expect(leads()[0].brief).toContain("this is your morning brief")
  expect(leads()[0].brief).toContain("its keeper, ") // the fresh update is in it
  const first = store.labelled.find((w) => w.id === leadOf(store) && w.set["lead.day"])!
  expect(Object.keys(first.set).sort()).toEqual(["lead.at", "lead.day", "lead.facts", "lead.morning"])
  expect(first.set["lead.morning"]).toBe(first.set["lead.at"])
  expect(first.set["lead.day"]).toBe("2026-12-17")

  onTestClock(store, at(8, 8))
  const runAt = labels(store)["lead.at"]
  await finishLead(store, runner, labels(store)["lead.block"]!, at(8, 9), "Review DEV-2 first: everything else waits on it.\n\nMore.")
  const mine = store.posted.filter((p) => p.id === leadOf(store))
  expect(mine.map((p) => [p.text, p.labels, p.key])).toEqual([["Review DEV-2 first: everything else waits on it.\n\nMore.", { author: "lead", kind: "morning" }, `lead:${leadOf(store)}:${runAt}`]])

  // Once a day: later looks, and a restart, run nothing more.
  await runner.look([], at(12, 0))
  await runner.look([], at(23, 59))
  await Bun.sleep(10)
  expect(leads()).toHaveLength(1)
  expect(runner.lastError).toBeNull()
})

test("a late wake with a keeper that never ends: begun at 09:30, the lead runs at 09:50", async () => {
  const { store, runner } = setup({ lead: { "lead.day": "2026-12-16" } })
  keeperAtWork(store, at(9, 30))
  await runner.look(rows, at(9, 30))
  await until(() => labels(store)["morning.at"] === iso(at(9, 30)))
  await runner.look(rows, at(9, 49))
  await Bun.sleep(10)
  expect(leads()).toHaveLength(0)
  await runner.look(rows, at(9, 50))
  await until(() => leads().length === 1)
  expect(labels(store)["lead.day"]).toBe("2026-12-17")
  expect(labels(store)["morning.at"]).toBe(iso(at(9, 30))) // not begun again
})

test("every keeper skipped: the lead runs at the next look, not 20 minutes later", async () => {
  const { store, runner } = setup({ done: true })
  await runner.look([], at(8, 0))
  await until(() => store.labels("100")["keeper.day"] === "2026-12-17" && !!store.lead() && !!labels(store)["morning.at"])
  expect(leads()).toHaveLength(0)
  await runner.look([], at(8, 1))
  await until(() => leads().length === 1)
  expect(calls.spawn.filter((s) => s.label !== "lead")).toHaveLength(0) // no keeper ran
})

test("a restart during the 20 minutes doesn't start them again", async () => {
  const { store, runner, dir } = setup({ lead: { "lead.day": "2026-12-16" } })
  keeperAtWork(store, at(8, 0))
  await runner.look(rows, at(8, 0))
  await until(() => labels(store)["morning.at"] === iso(at(8, 0)))
  const again = new Runner(store, CONFIG as never, dir, undefined, rex)
  await again.look(rows, at(8, 15))
  await Bun.sleep(10)
  expect(leads()).toHaveLength(0)
  expect(labels(store)["morning.at"]).toBe(iso(at(8, 0)))
  await again.look(rows, at(8, 20))
  await until(() => leads().length === 1)
})

test("missed: a runner down all morning runs it at its first look that day; a day that passed isn't made up", async () => {
  const { store, runner } = setup({ done: true, lead: { "lead.day": "2026-12-15", "morning.at": iso(at(8, 0, 15)) } })
  await runner.look([], at(7, 0))
  await Bun.sleep(10)
  expect(labels(store)["morning.at"]).toBe(iso(at(8, 0, 15))) // not the 16th's, nor today's yet
  await runner.look([], at(15, 0))
  await until(() => labels(store)["morning.at"] === iso(at(15, 0)))
  await runner.look([], at(15, 1))
  await until(() => leads().length === 1)
  expect(labels(store)["lead.day"]).toBe("2026-12-17")
})

test("nothing changed since its last answer, which he asked for: skipped with its day; something new runs it", async () => {
  const { store, runner } = setup({ done: true, lead: {} })
  // Asked the evening before: its answer posted.
  await runner.handle({ kind: "lead" })
  onTestClock(store, at(18, 0, 16))
  await finishLead(store, runner, labels(store)["lead.block"]!, at(18, 1, 16), "Nothing to add.")
  const key = labels(store)["lead.facts"]
  expect(key).toMatch(/^[0-9a-f]{16}$/)

  await runner.look([], at(8, 0))
  await until(() => !!labels(store)["morning.at"])
  await runner.look([], at(8, 1))
  await until(() => labels(store)["lead.day"] === "2026-12-17")
  await Bun.sleep(10)
  expect(leads()).toHaveLength(1) // only the one he asked for
  expect(labels(store)["lead.facts"]).toBe(key)

  // The next day an issue was filed: it runs.
  store.put(task("5", { project: "p", status: "backlog" }, { text: "Five" }))
  await runner.look([], at(8, 0, 18))
  await until(() => labels(store)["morning.at"] === iso(at(8, 0, 18)))
  // The issue starts p's keeper too, which stamps its start from the real clock: from 18 December 2026
  // that is after the next look's, so it counted as still writing and the lead waited (DEV-18114).
  await until(() => !!store.labels("100")["keeper.block"] && !!store.labels("100")["keeper.opened"])
  store.relabel("100", { "keeper.at": iso(at(7, 0, 18)), "keeper.opened": iso(at(7, 0, 18)) })
  await runner.look([], at(8, 1, 18))
  await until(() => leads().length === 2)
  expect(labels(store)["lead.facts"]).not.toBe(key)
})

test("what the lead filed in the run before isn't a change; Jacob dropping it is (review 1)", async () => {
  const { store, runner } = setup({ done: true, lead: {} })
  await runner.handle({ kind: "lead" })
  // It files a suggestion during its run, as it may (a new issue: one about an open issue would run p's keeper).
  const part = parsePart("new Write the docs")
  store.put(task("60", suggestionLabels([part], { by: "lead", project: "p", together: false }) as never, { text: `${lineOf([part], (x) => `DEV-${x}`)}\n\nIt's next.` }))
  onTestClock(store, at(18, 0, 16))
  await finishLead(store, runner, labels(store)["lead.block"]!, at(18, 1, 16), "File the docs.")
  expect(store.suggestions().filter((x) => x.by === "lead" && !x.ended)).toHaveLength(1)

  await runner.look([], at(8, 0))
  await until(() => !!labels(store)["morning.at"])
  await runner.look([], at(8, 1))
  await until(() => labels(store)["lead.day"] === "2026-12-17")
  await Bun.sleep(10)
  expect(leads()).toHaveLength(1) // skipped: only what it filed is new

  // Jacob drops it that morning: the next morning runs.
  store.relabel("60", { ended: "dropped", "ended.at": iso(at(9, 0)) })
  await runner.look([], at(8, 0, 18))
  await until(() => labels(store)["morning.at"] === iso(at(8, 0, 18)))
  await runner.look([], at(8, 1, 18))
  await until(() => leads().length === 2)
})

test("a last answer that never came doesn't count as nothing changed: it runs", async () => {
  const { store, runner } = setup({ done: true, lead: {} })
  await runner.handle({ kind: "lead" })
  onTestClock(store, at(18, 0, 16))
  rows = [] // its tab closed with nothing posted
  await runner.look([], at(18, 0, 16) + 10 * MIN)
  await until(() => labels(store)["lead.failed"] === "1")
  await runner.look([], at(8, 0))
  await until(() => !!labels(store)["morning.at"])
  await runner.look([], at(8, 1))
  await until(() => leads().length === 2)
})

test("a morning that can't be begun waits before the next try", async () => {
  const { store, runner } = setup({ done: true, lead: { "lead.day": "2026-12-16" } })
  store.board.refuse("label", "the board is busy", 502)
  let n = 0
  const label = store.label.bind(store)
  store.label = (...a: Parameters<typeof label>) => (a[0] === "300" && n++, label(...a))
  await runner.look([], at(8, 0))
  await until(() => runner.lastError?.includes("couldn't begin the lead's morning brief") ?? false)
  const once = n
  for (let k = 1; k <= 4; k++) await runner.look([], at(8, k))
  await Bun.sleep(20)
  expect(n).toBe(once)
  store.board.refuse("label", null)
  await runner.look([], at(8, 10))
  await until(() => labels(store)["morning.at"] === iso(at(8, 10)))
})

test('with "morning": false the lead never runs unasked', async () => {
  const { store, runner } = setup({ done: true, lead: {} })
  const off = new Runner(store, { ...CONFIG, morning: undefined } as never, mkdtempSync(join(tmpdir(), "lead-morning-")), undefined, rex)
  await off.look([], at(8, 0))
  await off.look([], at(9, 0))
  await Bun.sleep(10)
  expect(labels(store)["morning.at"]).toBeUndefined()
  expect(leads()).toHaveLength(0)
  void runner
})
