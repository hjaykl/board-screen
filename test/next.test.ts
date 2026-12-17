// What Next shows (src/next.ts, DEV-1095): which open suggestions are Needs-you rows and which are Next's,
// the three shown, an opened one's lines, and the bottom line after y. Pure, over plain values.
import {
  expect,
  test,
} from "bun:test"
import type {
  Issue,
  TaskState,
} from "../src/model"
import {
  acceptedNote,
  afterParts,
  fullsInTurn,
  namedIssues,
  needsYouIssue,
  needsYouWhat,
  nextRows,
  partLines,
} from "../src/next"
import {
  judge,
  parsePart,
  type Suggestion,
  type World,
} from "../src/suggestions"
import {
  DEV,
  issue,
} from "./fakes"

const s = (id: string, parts: string[], o: Partial<Suggestion> = {}): Suggestion => ({
  id,
  key: `DEV-${id}`,
  team: DEV,
  line: "Line",
  why: "Why.",
  by: "keeper",
  parts: parts.map(parsePart),
  project: "screen",
  together: false,
  ended: null,
  endedAt: null,
  finished: false,
  createdAt: `2026-12-14T10:00:0${id.slice(-1)}.000Z`,
  ...o,
})

function world(issues: Issue[], states: Record<string, TaskState> = {}): World {
  const byId = new Map(issues.map((i) => [i.id, i]))
  return {
    issue: (id) => byId.get(id) ?? null,
    keyOf: (id) => `DEV-${id}`,
    taskState: (id) => states[id] ?? (byId.has(id) ? "ready" : null),
    projectOf: (i) => i.project,
    milestones: () => [],
    kids: new Map(),
    profiles: ["claude", "opus"],
    hasProject: () => true,
    made: () => false,
    ended: [],
    now: Date.parse("2026-12-17T10:00:00.000Z"),
  }
}

test("a suggestion to drop a canceled need of an issue in Todo or later is a Needs-you row; in Backlog it isn't", () => {
  const w = world([issue("2", { status: "todo" }), issue("3", { status: "backlog" }), issue("4", { status: "review" })], { "9": "canceled", "8": "ready" })
  expect(needsYouIssue(s("50", ["needs 2 -9"]), w)?.key).toBe("DEV-2")
  expect(needsYouIssue(s("50", ["needs 4 -9"]), w)?.key).toBe("DEV-4")
  expect(needsYouIssue(s("50", ["needs 3 -9"]), w)).toBeNull() // Backlog can wait
  expect(needsYouIssue(s("50", ["needs 2 -8"]), w)).toBeNull() // not canceled
  expect(needsYouIssue(s("50", ["needs 2 +9"]), w)).toBeNull()
  expect(needsYouIssue(s("50", ["needs 2 -9", "assign 2 claude"]), w)).toBeNull() // something else too
  expect(needsYouIssue(s("50", ["needs 2 -9", "needs 4 -9"]), w)).toBeNull() // two issues: two rows
  expect(needsYouWhat(s("50", ["needs 2 -9", "needs 2 -7"]), (id) => `DEV-${id}`)).toBe("waits on canceled DEV-9 and DEV-7")
})

test("Next: the open ones in show order, three of them, and how many; the ended ones and Needs you's aren't in it", () => {
  const w = world([issue("2", { status: "todo" })], { "9": "canceled" })
  const all = [
    s("51", ["assign 2 claude"], { by: "keeper" }),
    s("52", ["assign 2 opus"], { by: "lead" }),
    s("53", ["cancel 2"], { by: "runner" }),
    s("54", ["milestone 2 v1"], { by: "runner", ended: "dropped" }),
    s("55", ["needs 2 -9"], { by: "runner" }),
    s("56", ["milestone 2 v2"], { by: "keeper" }),
  ]
  const r = nextRows(all, w)
  expect(r.needsYou.map((x) => x.s.key)).toEqual(["DEV-55"])
  expect(r.shown.map((x) => x.key)).toEqual(["DEV-53", "DEV-52", "DEV-51"])
  expect(r.total).toBe(4)
})

test("an opened suggestion's lines: the issue, its title, what happens to it, and what is left out or made already", () => {
  const w = world([issue("2", { title: "Write the README", status: "todo" }), issue("5", { title: "Board loads", status: "done" }), issue("6", { title: "Backlog view", status: "backlog", agent: "claude" })])
  const sg = s("50", ["assign 2 claude", "cancel 5", "assign 6 claude", "needs 2 +6"])
  const { lines, nothing } = partLines(sg, judge(sg, w), w)
  expect(lines.map((l) => [l.key, l.title, l.what, l.note])).toEqual([
    ["DEV-2", "Write the README", "assign it to claude", null],
    ["DEV-5", "Board loads", "cancel it", "left out: DEV-5 is Done: there's nothing to cancel"],
    ["DEV-6", "Backlog view", "assign it to claude", "made already"],
    ["DEV-2", "Write the README", "make it wait on DEV-6", null],
  ])
  expect(nothing).toBeNull()
  expect(namedIssues(sg)).toEqual(["2", "5", "6"])
  // A refused part tied to one still to do: nothing would be done, and why.
  const tied = s("51", ["cancel 5", "needs 2 +5"])
  expect(partLines(tied, judge(tied, w), w).nothing).toMatch(/^make DEV-2 wait on DEV-5 is refused|^cancel DEV-5 is refused/)
  // A new issue's line is its title.
  const made = s("52", ["new Retry the push"])
  expect(partLines(made, judge(made, w), w).lines.map((l) => [l.key, l.title, l.what])).toEqual([["", "Retry the push", "file it in Backlog"]])
})

test("an issue as the parts leave it: a move's column, an assign's or a move to Todo's profile", () => {
  const i = issue("2", { status: "backlog", agent: null })
  expect(afterParts(i, [parsePart("move 2 todo opus")])).toMatchObject({ status: "todo", agent: "opus" })
  expect(afterParts(i, [parsePart("assign 2 claude"), parsePart("move 2 todo claude")])).toMatchObject({ status: "todo", agent: "claude" })
  expect(afterParts(i, [parsePart("assign 3 claude")])).toBe(i)
})

test("the bottom line after y: what was done, in a start's own words, then what was left out; or why nothing was", () => {
  const sg = s("50", [])
  const keyOf = (id: string) => `DEV-${id}`
  const startWords = (id: string) => (id === "2" ? "claude starts now" : null)
  const did = [parsePart("assign 2 claude"), parsePart("move 2 todo claude"), parsePart("milestone 3 v1")]
  const leftOut = [{ part: parsePart("cancel 5"), is: "refused" as const, why: "DEV-5 is Done: there's nothing to cancel" }]
  expect(acceptedNote(sg, { did, notDone: [], leftOut: [] }, { keyOf, startWords })).toEqual({ text: "DEV-50: DEV-2: claude starts now; put DEV-3 in milestone v1", bad: false })
  expect(acceptedNote(sg, { did: did.slice(2), notDone: [], leftOut }, { keyOf, startWords }).text).toBe("DEV-50: put DEV-3 in milestone v1 · left out: cancel DEV-5 (DEV-5 is Done: there's nothing to cancel)")
  expect(acceptedNote(sg, { did: [], notDone: [{ part: did[0]!, why: "the board refused it" }], leftOut: [] }, { keyOf, startWords })).toEqual({ text: "DEV-50 not done: assign DEV-2 to claude (the board refused it)", bad: true })
  expect(acceptedNote(sg, { did: [], notDone: [], leftOut: [] }, { keyOf, startWords }).text).toBe("DEV-50: every change was made already")
})

test("several started at once take the room in turn: under a limit of one only the first starts now", () => {
  const xs = ["20", "21", "22"].map((id, k) => issue(id, { status: "todo", agent: "claude", project: "screen", createdAt: `2026-12-14T10:00:0${k}.000Z` }))
  const f = { hasAgent: () => false, started: () => false, openNeeds: () => [], failed: () => false, group: () => "screen", max: () => 1, reviewing: () => false }
  const full = fullsInTurn(xs, f)
  expect(full.get("20")).toBeNull()
  expect(full.get("21")).toMatchObject({ kind: "project", name: "screen", max: 1 })
  expect(full.get("22")).toMatchObject({ max: 1 })
  expect(fullsInTurn(xs, { ...f, max: () => 3 }).get("22")).toBeNull()
})
