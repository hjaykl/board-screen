// The relation lines' groups (src/ui/relations.ts, DEV-15345): their order, counts, folds and gaps.
import {
  expect,
  test,
} from "bun:test"
import {
  folds,
  relationAt,
  relationLines,
  relationStops,
  sortRelations,
  statusSummary,
  stopOf,
} from "../src/ui/relations"
import type { Relation } from "../src/ui/view"

const of = (kind: Relation["kind"], n: number, from = 0): Relation[] => Array.from({ length: n }, (_, k) => ({ kind, id: `${kind}${from + k}` }))

test("the groups go Part of, Blocked by, Sub-issues, Blocks, each keeping its own order", () => {
  const sorted = sortRelations([...of("blocks", 2), ...of("sub", 1), ...of("by", 2), ...of("parent", 1)])
  expect(sorted.map((r) => r.id)).toEqual(["parent0", "by0", "by1", "sub0", "blocks0", "blocks1"])
})

test("each group's first line carries its count; a blank line only beside a group of more than one line", () => {
  const lines = relationLines(sortRelations([...of("parent", 1), ...of("by", 1), ...of("blocks", 3)]), false)
  expect(lines).toEqual([
    { type: "row", at: 0, kind: "parent", count: 1 },
    { type: "row", at: 1, kind: "by", count: 1 },
    { type: "gap" },
    { type: "row", at: 2, kind: "blocks", count: 3 },
    { type: "row", at: 3, kind: "blocks", count: null },
    { type: "row", at: 4, kind: "blocks", count: null },
  ])
})

test("a Sub-issues or Blocks group past three folds to two lines and +N more; open shows it whole; Blocked by never folds", () => {
  const rels = sortRelations([...of("by", 5), ...of("blocks", 4)])
  expect(folds(rels)).toBe(true)
  const lines = relationLines(rels, false)
  expect(lines.filter((l) => l.type === "row" && l.kind === "by")).toHaveLength(5)
  expect(lines.slice(-3)).toEqual([
    { type: "row", at: 5, kind: "blocks", count: 4 },
    { type: "row", at: 6, kind: "blocks", count: null },
    { type: "more", kind: "blocks", hidden: [7, 8] },
  ])
  expect(relationLines(rels, true).filter((l) => l.type === "row")).toHaveLength(9)
  expect(folds(sortRelations([...of("by", 9), ...of("sub", 3)]))).toBe(false)
})

test("r stops on every line but the gaps, the +N more line among them", () => {
  const stops = relationStops(relationLines(sortRelations([...of("sub", 1), ...of("blocks", 5)]), false))
  expect(stops.map((s) => s.type)).toEqual(["row", "row", "row", "more"])
})

test("a folded group's statuses: all the same, or most first", () => {
  expect(statusSummary(["Todo", "Todo"])).toBe("all Todo")
  expect(statusSummary(["Todo", "Backlog", "Todo", "In Progress", "Todo", "Backlog"])).toBe("3 Todo, 2 Backlog, 1 In Progress")
})

test("a highlight is carried by its relation: opening both folded groups puts the second +N more's on its first hidden row (review 1)", () => {
  const rels = sortRelations([...of("sub", 6), ...of("blocks", 6)])
  const folded = relationStops(relationLines(rels, false))
  const opened = relationStops(relationLines(rels, true))
  const more = folded.length - 1 // Blocks' +4 more
  expect(relationAt(folded[more]!)).toBe(8)
  expect(opened[stopOf(opened, relationAt(folded[more]!))]).toEqual({ type: "row", at: 8, kind: "blocks", count: null })
  expect(stopOf(folded, 9)).toBe(more) // a row the fold hides: its +N more
  expect(stopOf(opened, 6)).toBe(6) // DEV-70's row, below six sub-issues
})
