// Milestones (DEV-13974): goals inside a project, a reply in its thread each. What a milestone has
// done, whether it's finished and which is current are counted from the issues (src/model.ts).
import {
  expect,
  test,
} from "bun:test"
import {
  currentMilestone,
  filterValues,
  inOrder,
  type Issue,
  type Milestone,
  milestoneKey,
  milestoneRank,
  milestoneRows,
  milestoneSlug,
  milestoneText,
  type MilestoneTodo,
  NO_MILESTONE,
  passes,
  reorder,
  toMilestone,
} from "../src/model"
import {
  DEV,
  issue,
  message,
} from "./fakes"

/** A milestone of project `board`, as its reply makes it. */
const ms = (id: string, slug: string, order: number, o: Partial<Milestone> = {}): Milestone => ({ id, project: "board", slug, name: slug, doneWhen: "", order, target: null, createdAt: `2026-12-1${id}T10:00:00.000Z`, ...o })
const inBoard = (id: string, o: Partial<Issue> = {}) => issue(id, { project: "board", ...o })
const todo = (o: Partial<MilestoneTodo>): MilestoneTodo => ({ project: "board", milestone: null, done: false, canceled: false, ...o })

test("a milestone is a reply labelled kind=milestone: its text the name, then the done-when line", () => {
  const m = message("50", "10", "Work laptop\nDone when: the PR flow runs on the work laptop", { kind: "milestone", milestone: "work-laptop", order: "2", target: "2026-12-20" })
  expect(toMilestone(m, "board")).toMatchObject({ id: "50", project: "board", slug: "work-laptop", name: "Work laptop", doneWhen: "the PR flow runs on the work laptop", order: 2, target: "2026-12-20" })
  // Not a milestone: another kind, no slug, deleted.
  expect(toMilestone(message("51", "10", "x", { kind: "summary", milestone: "x" }), "board")).toBeNull()
  expect(toMilestone(message("52", "10", "x", { kind: "milestone" }), "board")).toBeNull()
  expect(toMilestone(message("53", "10", "x", { kind: "milestone", milestone: "x" }, { deleted: true }), "board")).toBeNull()
  // Made by hand: no order is last, a target that isn't a date none.
  expect(toMilestone(message("54", "10", "Later", { kind: "milestone", milestone: "later", target: "soon" }), "board")).toMatchObject({ order: Number.MAX_SAFE_INTEGER, target: null })
})

test("a project's milestones in order; the same slug twice is the older", () => {
  const all = [ms("3", "c", 3), ms("1", "a", 1), ms("2", "b", 2), ms("4", "a", 0, { name: "again" }), ms("5", "x", 1, { project: "other" })]
  expect(inOrder(all, "board").map((m) => m.slug)).toEqual(["a", "b", "c"])
  expect(inOrder(all, "board")[0]!.name).toBe("a")
})

test("progress counts done of all, canceled left out; finished when all are done, Jacob's to-dos included", () => {
  const issues = [inBoard("1", { milestone: "laptop", status: "done" }), inBoard("2", { milestone: "laptop" }), inBoard("3", { milestone: "laptop", status: "canceled" }), inBoard("4", { milestone: "release", status: "done" }), inBoard("5")]
  const rows = milestoneRows("board", [ms("1", "laptop", 1), ms("2", "release", 2)], issues)
  expect(rows.map((r) => [r.milestone.slug, r.done, r.total, r.finished, r.current])).toEqual([
    ["laptop", 1, 2, false, true],
    ["release", 1, 1, true, false],
  ])
  // Every issue done but a to-do of Jacob's left: not finished, and so still current.
  const done = issues.map((i) => (i.id === "2" ? { ...i, status: "done" as const } : i))
  const withTodo = milestoneRows("board", [ms("1", "laptop", 1)], done, [todo({ milestone: "laptop" }), todo({ milestone: "laptop", canceled: true, done: true })])
  expect(withTodo[0]).toMatchObject({ done: 2, total: 3, finished: false, current: true })
  expect(milestoneRows("board", [ms("1", "laptop", 1)], done, [todo({ milestone: "laptop", done: true })])[0]).toMatchObject({ done: 3, total: 3, finished: true, current: false })
})

test("the current milestone is the first by order that isn't finished; an empty one isn't finished", () => {
  const issues = [inBoard("1", { milestone: "a", status: "done" }), inBoard("2", { milestone: "c" })]
  const rows = milestoneRows("board", [ms("1", "a", 1), ms("2", "b", 2), ms("3", "c", 3)], issues)
  expect(currentMilestone(rows)?.milestone.slug).toBe("b")
  expect(currentMilestone(milestoneRows("board", [ms("1", "a", 1)], issues))).toBeNull() // all finished
  expect(currentMilestone([])).toBeNull()
})

test("a milestone an issue names that the project doesn't define is shown as unknown, not dropped", () => {
  const rows = milestoneRows("board", [ms("1", "a", 1)], [inBoard("1", { milestone: "a" }), inBoard("2", { milestone: "typo" }), issue("3", { project: "other", milestone: "elsewhere" })])
  expect(rows.map((r) => [r.milestone.slug, r.total, !!r.unknown, r.current])).toEqual([
    ["a", 1, false, true],
    ["typo", 1, true, false],
  ])
  expect(milestoneText(rows[1]!)).toBe("✕ typo (unknown) · 0/1")
})

test("each mark says what it is without colour: ◆ current, ✓ finished, ◇ to come", () => {
  const rows = milestoneRows("board", [ms("1", "a", 1, { name: "Setup" }), ms("2", "b", 2, { name: "Work laptop" }), ms("3", "c", 3, { name: "Release" })], [inBoard("1", { milestone: "a", status: "done" }), inBoard("2", { milestone: "b" })])
  expect(rows.map((r) => milestoneText(r))).toEqual(["✓ Setup · 1/1", "◆ Work laptop · 0/1", "◇ Release · 0/0"])
})

test("a sub-issue counts only by its own label, but starts with its parent's milestone", () => {
  const issues = [inBoard("1", { milestone: "a" }), issue("2", { parent: "1" })]
  expect(milestoneRows("board", [ms("1", "a", 1)], issues)[0]).toMatchObject({ total: 1 })
  const rank = milestoneRank([ms("1", "a", 1)], issues)
  expect(rank(issues[1]!)).toBe(0)
})

test("the start rank: unfinished milestones in order, then loose, finished and unknown ones alike", () => {
  const all = [ms("1", "done", 1), ms("2", "now", 2), ms("3", "next", 3)]
  const issues = [inBoard("1", { milestone: "done", status: "done" }), inBoard("2", { milestone: "now" }), inBoard("3", { milestone: "next" }), inBoard("4"), inBoard("5", { milestone: "typo" })]
  expect(issues.map(milestoneRank(all, issues))).toEqual([Infinity, 0, 1, Infinity, Infinity])
  // A new issue in "done": it isn't finished any more, so it's current again, and first.
  const more = [...issues, inBoard("6", { milestone: "done" })]
  expect(more.map(milestoneRank(all, more))).toEqual([0, 1, 2, Infinity, Infinity, 0])
  // Another project's milestones are its own.
  expect(milestoneRank(all, [issue("7", { project: "other", milestone: "now" })])(issue("7", { project: "other", milestone: "now" }))).toBe(Infinity)
})

test("a new milestone's slug is made from its name, unique in its project", () => {
  expect(milestoneSlug("Work laptop", new Set())).toBe("work-laptop")
  expect(milestoneSlug("Work laptop", new Set(["work-laptop", "work-laptop-2"]))).toBe("work-laptop-3")
  expect(milestoneSlug("!!!", new Set())).toBe("milestone")
})

test("reorder puts one after another (or first) and renumbers only what changes", () => {
  const all = [ms("1", "a", 1), ms("2", "b", 2), ms("3", "c", 3)]
  expect([...reorder(all, "c", "a")]).toEqual([
    ["c", 2],
    ["b", 3],
  ])
  expect([...reorder(all, "c", null)]).toEqual([
    ["c", 1],
    ["a", 2],
    ["b", 3],
  ])
  expect([...reorder(all, "a", "a")].length).toBeLessThanOrEqual(1) // after itself is refused before this; nothing breaks
})

test("the filter: a milestone of the project, or none; a sub-issue takes its parent's", () => {
  const parent = inBoard("1", { milestone: "a" })
  const f = { team: null, project: null, repo: null, query: "" }
  expect(passes(parent, { ...f, milestone: milestoneKey("board", "a") })).toBe(true)
  expect(passes(issue("2", { parent: "1" }), { ...f, milestone: milestoneKey("board", "a") }, parent)).toBe(true)
  expect(passes(inBoard("3"), { ...f, milestone: milestoneKey("board", "a") })).toBe(false)
  expect(passes(issue("4", { project: "other", milestone: "a" }), { ...f, milestone: milestoneKey("board", "a") })).toBe(false)
  expect(passes(inBoard("3"), { ...f, milestone: NO_MILESTONE })).toBe(true)
  expect(passes(parent, { ...f, milestone: NO_MILESTONE })).toBe(false)
  const values = filterValues({ field: "milestone", issues: [parent, inBoard("5", { milestone: "typo" })], projects: [], teams: [DEV], repos: [], milestones: [ms("1", "a", 1, { name: "Work laptop" })], project: "board" })
  expect(values).toEqual([
    { value: "board/a", name: "Work laptop" },
    { value: "board/typo", name: "typo ✕ unknown", stray: true },
    { value: "none", name: "no milestone" },
  ])
})
