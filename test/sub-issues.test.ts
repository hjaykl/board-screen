// Sub-issues flat (DEV-17928): the tree a selection marks, the parent's chip and summary, the view a
// choice is kept for, the parent filter, and the file that keeps the choice.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  filterValues,
  type Issue,
  passes,
  subIssues,
} from "../src/model"
import {
  familySummary,
  followable,
  parentChip,
  shortTitle,
  topOf,
  treeOf,
  viewKey,
} from "../src/sub-issues"
import { ViewPrefs } from "../src/ui/view-prefs"
import {
  DEV,
  issue,
} from "./fakes"

// DEV-10 > (11, 12 > 15, 13); DEV-20 alone; DEV-30 and DEV-31 name each other.
const all = [
  issue("10", { title: "The lead & keeper: one layer up", status: "progress", project: "screen" }),
  issue("11", { parent: "10", status: "done" }),
  issue("12", { parent: "10", status: "progress" }),
  issue("13", { parent: "10", status: "review" }),
  issue("15", { parent: "12", status: "todo", stuck: { kind: "gone", at: "2026-12-14T10:00:00.000Z", msg: null } }),
  issue("20", { status: "todo", project: "lab" }),
  issue("30", { parent: "31" }),
  issue("31", { parent: "30" }),
]
const byId = new Map(all.map((i) => [i.id, i]))
const kids = subIssues(all)
const at = (id: string) => byId.get(id)!
const ids = (s: Set<string> | null) => (s ? [...s].sort() : null)

test("an issue's top is the top of its chain of parents, or itself; a loop counts as none", () => {
  expect(topOf(at("15"), byId).id).toBe("10")
  expect(topOf(at("10"), byId).id).toBe("10")
  expect(topOf(at("20"), byId).id).toBe("20")
  expect(topOf(at("30"), byId).id).toBe("30")
})

test("P follows the top parent, or on a project's board the highest one of that project", () => {
  const mixed = [issue("50", { project: "lab" }), issue("51", { parent: "50", project: "screen" }), issue("52", { parent: "51" })]
  const m = new Map(mixed.map((i) => [i.id, i]))
  expect(followable(m.get("52")!, m, null).id).toBe("50")
  expect(followable(m.get("52")!, m, "screen").id).toBe("51")
  expect(followable(m.get("51")!, m, "screen").id).toBe("51") // itself: nothing above is screen's
  expect(followable(m.get("52")!, m, "lab").id).toBe("50")
})

test("the tree a selection marks is everything under its top parent, at any depth", () => {
  const tree = ["10", "11", "12", "13", "15"]
  for (const id of tree) expect(ids(treeOf(at(id), byId, kids))).toEqual(tree)
  // Alone, or in a loop of parent labels: in no tree.
  expect(treeOf(at("20"), byId, kids)).toBeNull()
  expect(treeOf(at("30"), byId, kids)).toBeNull()
})

test("a parent's short title: its first line up to a colon, dash or bracket, no leading article", () => {
  expect(shortTitle("The lead & keeper: one layer up")).toBe("lead & keeper")
  expect(shortTitle("Morning brief - on Home")).toBe("morning brief")
  expect(shortTitle("A parent (with notes)\nand a body")).toBe("parent")
  expect(shortTitle("PR flow")).toBe("PR flow") // a capital that isn't only the sentence's stays
  expect(shortTitle("The")).toBe("the") // all article: kept, as the sentence starts
})

test("a chip is whole where it fits, cut down to 8 cells, and gone below that", () => {
  expect(parentChip("The lead & keeper: one layer up", 40)).toBe("↳ lead & keeper")
  expect(parentChip("The lead & keeper: one layer up", 15)).toBe("↳ lead & keeper")
  expect(parentChip("The lead & keeper: one layer up", 10)).toBe("↳ lead &…")
  expect(parentChip("The lead & keeper: one layer up", 7)).toBeNull()
  expect(parentChip("Docs", 6)).toBe("↳ docs") // whole, though under 8
})

test("a parent's summary: done of all, then in review and stuck when there are some", () => {
  // 12 counts as stuck: its own sub-issue 15 is.
  expect(familySummary(at("10"), kids)).toEqual({ s: "1/3 · 1 in review · 1 stuck", short: "1/3 ◑1 ⚠1" })
  expect(familySummary(at("12"), kids)).toEqual({ s: "0/1 · 1 stuck", short: "0/1 ⚠1" })
  const calm = [issue("1"), issue("2", { parent: "1", status: "done" }), issue("3", { parent: "1" })]
  expect(familySummary(calm[0]!, subIssues(calm))).toEqual({ s: "1/2", short: "1/2" })
})

test("the choice is kept per board view: all issues or a project's, and a repo filter", () => {
  expect(viewKey(null, null)).toBe("all")
  expect(viewKey("screen", null)).toBe("screen")
  expect(viewKey(null, "lab")).toBe("all repo=lab")
  expect(viewKey("screen", "board-screen")).toBe("screen repo=board-screen")
})

test("the parent filter lets through the parent and everything under it", () => {
  const f = { team: null, project: null, repo: null, query: "", parent: "10" }
  const passing = all.filter((i) => passes(i, f, i.parent ? byId.get(i.parent) : null, byId)).map((i) => i.id)
  expect(passing).toEqual(["10", "11", "12", "13", "15"])
  // Without the issues to walk, its own sub-issues only.
  expect(passes(at("15"), f, at("12"))).toBe(false)
  expect(passes(at("11"), f, at("10"))).toBe(true)
  // None set: no change.
  expect(passes(at("20"), { ...f, parent: null }, null, byId)).toBe(true)
})

test("the parent filter's values are the parents, of the board's project only when it has one", () => {
  const values = (project: string | null) => filterValues({ field: "parent", issues: all, projects: [], repos: [], teams: [DEV], project }).map((v) => v.value)
  expect(values(null)).toEqual(["10", "12"]) // a loop makes no parent
  expect(values("screen")).toEqual(["10", "12"]) // 12's project is its parent's
  expect(values("lab")).toEqual([])
  const named = filterValues({ field: "parent", issues: all, projects: [], repos: [], teams: [DEV] })[0]!
  expect(named.name).toBe("DEV-10 The lead & keeper: one layer up")
  // Open parents first, oldest first; those in Done after them, newest first.
  const history = [issue("1"), issue("2", { parent: "1", status: "done" }), issue("3"), issue("4", { parent: "3" }), issue("5"), issue("6", { parent: "5", status: "done" }), issue("7"), issue("8", { parent: "7" })]
  expect(filterValues({ field: "parent", issues: history, projects: [], repos: [], teams: [DEV] }).map((v) => v.value)).toEqual(["3", "7", "5", "1"])
  const canceled: Issue[] = [issue("1", { status: "canceled" }), issue("2", { parent: "1" })]
  expect(filterValues({ field: "parent", issues: canceled, projects: [], repos: [], teams: [DEV] })).toEqual([])
})

test("ViewPrefs keeps the flat views in its file, and reads a broken one as none", () => {
  const dir = mkdtempSync(join(tmpdir(), "views-"))
  const path = join(dir, "views.json")
  const prefs = new ViewPrefs(path)
  expect(prefs.flat("all")).toBe(false)
  prefs.set("screen", true)
  prefs.set("all", true)
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ flat: ["all", "screen"] })
  expect(new ViewPrefs(path).flat("screen")).toBe(true)
  prefs.set("screen", false)
  expect(new ViewPrefs(path).flat("screen")).toBe(false)
  writeFileSync(path, "{ not json")
  expect(new ViewPrefs(path).flat("all")).toBe(false)
  // Two screens on one file: each change keeps what the other wrote since it started.
  const a = new ViewPrefs(path)
  const b = new ViewPrefs(path)
  a.set("screen", true)
  b.set("lab", true)
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ flat: ["lab", "screen"] })
  // In memory only, nothing is written.
  new ViewPrefs(null).set("all", true)
})
