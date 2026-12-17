// Where things stand (src/stand.ts, DEV-1095): the line Next shows when it has no suggestions, and the
// lead's brief will too. Pure, over plain issues and facts.
import {
  expect,
  test,
} from "bun:test"
import type { Issue } from "../src/model"
import {
  type StandFacts,
  whereThingsStand,
} from "../src/stand"
import { issue as make } from "./fakes"

let n = 0
/** An issue in project board, each a second younger than the last, so start order is the order made. */
const issue = (id: string, o: Partial<Issue> = {}): Issue => make(id, { project: "board", createdAt: new Date(Date.parse("2026-12-14T10:00:00.000Z") + 1000 * n++).toISOString(), ...o })

/** The facts over `issues`: agents in `running` have a pane, `needs` says what each waits on (all
 *  open), `yours` is Jacob's move, `failed` failed to start, `max` each project's limit. */
function facts(issues: Issue[], o: { running?: string[]; reviewing?: string[]; needs?: Record<string, string[]>; yours?: string[]; failed?: string[]; max?: number; todos?: Record<string, string> } = {}): StandFacts {
  const byId = new Map(issues.map((i) => [i.id, i]))
  return {
    hasAgent: (i) => (o.running ?? []).includes(i.id),
    started: (i) => (o.running ?? []).includes(i.id),
    openNeeds: (i) => o.needs?.[i.id] ?? [],
    failed: (i) => (o.failed ?? []).includes(i.id),
    group: (i) => i.project ?? "DEV",
    max: () => o.max ?? 3,
    reviewing: (i) => (o.reviewing ?? []).includes(i.id),
    issue: (id) => byId.get(id) ?? null,
    keyOf: (id) => byId.get(id)?.key ?? o.todos?.[id] ?? `#${id}`,
    yours: (id) => (o.yours ?? []).includes(id),
  }
}

test("1: something in Todo waits on work in flight: wait for it to land, then it starts", () => {
  const xs = [issue("1", { status: "progress", agent: "claude" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "todo", agent: "opus" })]
  const f = facts(xs, { running: ["1"], needs: { "2": ["1"], "3": ["1"] } })
  expect(whereThingsStand(xs, f)).toEqual({ rule: 1, text: "Wait for DEV-1 to land, then DEV-2 and DEV-3 start" })
})

test("1: with nobody on it, or its last start failed, the line says to start it, not that it starts", () => {
  const xs = [issue("1", { status: "review", review: "agent" }), issue("2", { status: "todo" }), issue("3", { status: "todo", agent: "claude" }), issue("4", { status: "todo", agent: "claude" })]
  expect(whereThingsStand(xs.slice(0, 2), facts(xs, { needs: { "2": ["1"] } })).text).toBe("Wait for DEV-1 to land, then start DEV-2")
  expect(whereThingsStand(xs, facts(xs, { needs: { "2": ["1"], "3": ["1"], "4": ["1"] }, failed: ["4"] })).text).toBe("Wait for DEV-1 to land, then DEV-3 starts, and start DEV-2 and DEV-4")
})

test("1: the wait that lets the most start comes first; one that waits on two names both", () => {
  const xs = [
    issue("1", { status: "progress", agent: "claude" }),
    issue("2", { status: "progress", agent: "claude" }),
    issue("3", { status: "todo", agent: "claude" }), // waits on 1 and 2
    issue("4", { status: "todo", agent: "claude" }), // waits on 2
    issue("5", { status: "todo", agent: "claude" }), // waits on 2
  ]
  const f = facts(xs, { running: ["1", "2"], needs: { "3": ["1", "2"], "4": ["2"], "5": ["2"] } })
  expect(whereThingsStand(xs, f).text).toBe("Wait for DEV-2 to land, then DEV-4 and DEV-5 start")
  const g = facts(xs, { running: ["1", "2"], needs: { "3": ["2", "1"] } })
  expect(whereThingsStand(xs, g).text).toBe("Wait for DEV-1 and DEV-2 to land, then DEV-3 starts")
  // At a tie, the runner's start order: the older issue's wait.
  const h = facts(xs, { running: ["1", "2"], needs: { "4": ["2"], "3": ["1"] } })
  expect(whereThingsStand(xs, h).text).toBe("Wait for DEV-1 to land, then DEV-3 starts")
})

test("1: a wait that doesn't help isn't said: on Backlog, a canceled issue, one not held here, or one nobody will start", () => {
  const xs = [issue("1", { status: "backlog" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "canceled" }), issue("4", { status: "todo" })]
  for (const need of ["1", "3", "99", "4"]) expect(whereThingsStand(xs, facts(xs, { needs: { "2": [need] } })).rule).toBe(5)
})

test("2: what it waits on is Jacob's move: waits on you above", () => {
  const xs = [issue("1", { status: "review", review: "you" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "progress", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { needs: { "2": ["1"] }, yours: ["1"] }))).toEqual({ rule: 2, text: "DEV-1 waits on you above; once it lands, DEV-2 starts" })
  // With work in flight too, both are named; and a to-do of his is done, not landed.
  expect(whereThingsStand(xs, facts(xs, { running: ["3"], needs: { "2": ["1", "3"] }, yours: ["1"] })).text).toBe("DEV-1 waits on you above; once DEV-1 and DEV-3 land, DEV-2 starts")
  expect(whereThingsStand(xs, facts(xs, { needs: { "2": ["9"] }, yours: ["9"], todos: { "9": "DEV-9" } })).text).toBe("DEV-9 waits on you above; once it is done, DEV-2 starts")
})

test("2: what it waits on is parked: it's said here, O opens its pull request, since no Needs-you row is (DEV-17906)", () => {
  const xs = [issue("20", { status: "review", parked: "2026-12-16T09:00:00Z" }), issue("30", { status: "todo", agent: "claude" }), issue("1", { status: "review", review: "you" })]
  expect(whereThingsStand(xs, facts(xs, { needs: { "30": ["20"] } }))).toEqual({ rule: 2, text: "DEV-20 is parked: O opens its pull request; once it lands, DEV-30 starts" })
  // Beside one of his in Needs you: both said, each its own way.
  expect(whereThingsStand(xs, facts(xs, { needs: { "30": ["1", "20"] }, yours: ["1"] })).text).toBe("DEV-1 waits on you above; DEV-20 is parked: O opens its pull request; once they land, DEV-30 starts")
})

test("1 comes before 2: a wait on work in flight is said first", () => {
  const xs = [issue("1", { status: "review", review: "you" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "progress", agent: "claude" }), issue("4", { status: "todo", agent: "claude" })]
  const f = facts(xs, { running: ["3"], needs: { "2": ["1"], "4": ["3"] }, yours: ["1"] })
  expect(whereThingsStand(xs, f).text).toBe("Wait for DEV-3 to land, then DEV-4 starts")
})

test("3: ready, but no room: the next in the runner's order, and how full", () => {
  const xs = [issue("1", { status: "progress", agent: "claude" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "todo", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { running: ["1"], max: 1 }))).toEqual({ rule: 3, text: "Wait for room (1 of 1 agents at work), then DEV-2 starts" })
  // Room for one: DEV-2 takes it this look, and DEV-3 is the one that waits.
  expect(whereThingsStand(xs, facts(xs, { running: ["1"], max: 2 })).text).toBe("Wait for room (2 of 2 agents at work), then DEV-3 starts")
  // Room for both: they start, and nothing waits.
  expect(whereThingsStand(xs, facts(xs, { running: ["1"], max: 3 })).rule).toBe(5)
})

test("4: nothing running, nothing ready, a backlog: the room and the backlog", () => {
  const xs = [issue("1", { status: "backlog" }), issue("2", { status: "backlog" }), issue("3", { status: "backlog", project: "lab" }), issue("4", { status: "done" })]
  expect(whereThingsStand(xs, facts(xs))).toEqual({ rule: 4, text: "Nothing is running: room for 6, 3 in Backlog" })
  // Something ready, even with nobody on it, isn't nothing ready.
  const ys = [...xs, issue("5", { status: "todo" })]
  expect(whereThingsStand(ys, facts(ys)).rule).toBe(5)
})

test("5: anything else: nothing to suggest, with how many agents are at work", () => {
  const xs = [issue("1", { status: "progress", agent: "claude" }), issue("2", { status: "progress", agent: "claude" }), issue("3", { status: "done" })]
  expect(whereThingsStand(xs, facts(xs, { running: ["1", "2"] }))).toEqual({ rule: 5, text: "No suggested actions right now · 2 agents at work" })
  expect(whereThingsStand(xs, facts(xs, { running: ["1"] })).text).toBe("No suggested actions right now · 1 agent at work")
  expect(whereThingsStand([], facts([])).text).toBe("No suggested actions right now")
})

test("1: work in Todo it waits on counts as in flight only when that work can start: not when it waits on Backlog", () => {
  const xs = [issue("1", { status: "backlog" }), issue("2", { status: "todo", agent: "claude" }), issue("3", { status: "todo", agent: "claude" }), issue("4", { status: "progress", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { needs: { "2": ["1"], "3": ["2"] } })).text).toBe("Nothing is running: room for 3, 1 in Backlog")
  // The same chain on work in flight: the wait for DEV-4 comes first, in start order.
  expect(whereThingsStand(xs, facts(xs, { running: ["4"], needs: { "2": ["4"], "3": ["2"] } })).text).toBe("Wait for DEV-4 to land, then DEV-2 starts")
})

test("2: an issue whose suggestion to drop a canceled need is in Needs you is his move, not work in flight", () => {
  // The screen counts that issue as his (src/ui/use-next.ts): DEV-2 can't start until he drops it.
  const xs = [issue("2", { status: "todo", agent: "claude" }), issue("8", { status: "todo", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { needs: { "2": ["9"], "8": ["2"] }, yours: ["2"] })).text).toBe("DEV-2 waits on you above; once it lands, DEV-8 starts")
})

test("1 and 2 promise only the starts there is room for once the wait is over", () => {
  // A limit of 1: DEV-1 landing frees its place for one of the two.
  const xs = [issue("1", { status: "progress", agent: "claude" }), issue("3", { status: "todo", agent: "claude" }), issue("4", { status: "todo", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { running: ["1"], max: 1, needs: { "3": ["1"], "4": ["1"] } })).text).toBe("Wait for DEV-1 to land, then DEV-3 starts, and DEV-4 once there is room")
  // DEV-1 in review holds no place, and another agent has the only one.
  const ys = [issue("1", { status: "review", review: "agent" }), issue("3", { status: "todo", agent: "claude" }), issue("5", { status: "progress", agent: "claude" })]
  expect(whereThingsStand(ys, facts(ys, { running: ["5"], max: 1, needs: { "3": ["1"] } })).text).toBe("Wait for DEV-1 to land, then DEV-3 starts once there is room")
  // His move, the same.
  expect(whereThingsStand(ys, facts(ys, { running: ["5"], max: 1, needs: { "3": ["1"] }, yours: ["1"] })).text).toBe("DEV-1 waits on you above; once it lands, DEV-3 starts once there is room")
})

test("a parent in Todo with open sub-issues and nobody on it isn't work to start (DEV-16591); one with an agent is", () => {
  const xs = [issue("1", { status: "todo" }), issue("2", { status: "backlog", parent: "1" }), issue("3", { status: "backlog", parent: "1" })]
  expect(whereThingsStand(xs, facts(xs)).text).toBe("Nothing is running: room for 3, 2 in Backlog")
  const ys = [...xs, issue("9", { status: "progress", agent: "claude" })]
  expect(whereThingsStand(ys, facts(ys, { running: ["9"], needs: { "1": ["9"] } })).rule).toBe(5)
  const zs = [{ ...xs[0]!, agent: "claude" }, ...xs.slice(1), issue("9", { status: "progress", agent: "claude" })]
  expect(whereThingsStand(zs, facts(zs, { running: ["9"], needs: { "1": ["9"] } })).text).toBe("Wait for DEV-9 to land, then DEV-1 starts")
})

test("1: a review waiting for room takes the place a landing frees before any start, as the runner gives it (DEV-13287)", () => {
  const xs = [
    issue("1", { status: "review", review: "agent" }), // its reviewer runs
    issue("2", { status: "progress", agent: "claude" }),
    issue("3", { status: "progress", agent: "claude" }),
    issue("4", { status: "review", review: "agent", reviewDue: "2026-12-14T09:00:00.000Z" }), // waits for room
    issue("5", { status: "todo", agent: "claude" }),
  ]
  const f = facts(xs, { running: ["2", "3"], reviewing: ["1"], needs: { "5": ["1"] } })
  expect(whereThingsStand(xs, f).text).toBe("Wait for DEV-1 to land, then DEV-5 starts once there is room")
  // With room for one more, the review and DEV-5 both have a place.
  expect(whereThingsStand(xs, { ...f, max: () => 5 }).text).toBe("Wait for DEV-1 to land, then DEV-5 starts")
})

test("1: a landing issue that is itself ready in Todo gives its place back once it lands", () => {
  const xs = [issue("1", { status: "todo", agent: "claude" }), issue("2", { status: "todo", agent: "claude" })]
  expect(whereThingsStand(xs, facts(xs, { max: 1, needs: { "2": ["1"] } })).text).toBe("Wait for DEV-1 to land, then DEV-2 starts")
})
