// The lines under a thread's header, as groups (DEV-15345): pure, so the thread draws them and the
// App walks them (r) and opens them (enter, za) from the same list.

import type { Relation } from "./view"

type Kind = Relation["kind"]

/** The groups' order, by what each means to the issue: what it is part of (one line, context), what
 *  stands in its way (Blocked by, what matters most), its own parts (Sub-issues), then what waits on
 *  it (Blocks, the least urgent). */
export const GROUPS: readonly Kind[] = ["parent", "by", "sub", "blocks"]

/** A group longer than this folds to its first `FOLDED` rows and a `+N more` line. Blocked by never
 *  folds: every blocker stands in the way. */
export const FOLD_PAST = 3
export const FOLDED = 2
const FOLDS: ReadonlySet<Kind> = new Set(["sub", "blocks"])

/** A line under the header: a relation (`at`, its index in the sorted relations; `count`, set on its
 *  group's first line); a folded group's `+N more` (`hidden`, the indexes it stands for); or the blank
 *  line between two groups. */
export type RelationLine =
  | { type: "row"; at: number; kind: Kind; count: number | null }
  | { type: "more"; kind: Kind; hidden: number[] }
  | { type: "gap" }

/** The relations in the groups' order, each group's own order kept. */
export function sortRelations(relations: Relation[]): Relation[] {
  return GROUPS.flatMap((g) => relations.filter((r) => r.kind === g))
}

/** Whether any group of these (sorted) relations folds, so za has something to do. */
export const folds = (relations: Relation[]) => GROUPS.some((g) => FOLDS.has(g) && relations.filter((r) => r.kind === g).length > FOLD_PAST)

/** The lines of sorted relations: each group's rows, its first carrying the group's count; a long
 *  group folded unless `open`; a blank line between two groups when either takes more than one line,
 *  so a group's rows never run into the next one's (a one-line group has its label on its line). */
export function relationLines(relations: Relation[], open: boolean): RelationLine[] {
  const groups: RelationLine[][] = []
  for (const g of GROUPS) {
    const at = relations.flatMap((r, k) => (r.kind === g ? [k] : []))
    if (!at.length) continue
    const fold = !open && FOLDS.has(g) && at.length > FOLD_PAST
    const shown = fold ? at.slice(0, FOLDED) : at
    const lines: RelationLine[] = shown.map((k, j) => ({ type: "row", at: k, kind: g, count: j === 0 ? at.length : null }))
    if (fold) lines.push({ type: "more", kind: g, hidden: at.slice(FOLDED) })
    groups.push(lines)
  }
  return groups.flatMap((lines, k) => (k > 0 && (lines.length > 1 || groups[k - 1]!.length > 1) ? [{ type: "gap" } as const, ...lines] : lines))
}

/** The lines r stops on: every line but the gaps. */
export const relationStops = (lines: RelationLine[]) => lines.filter((l): l is Exclude<RelationLine, { type: "gap" }> => l.type !== "gap")

/** The stop that shows relation `at`: its own line, or the `+N more` that stands for it. A highlight
 *  is carried by its relation, not its place, since opening or folding a group above it moves it. */
export const stopOf = (stops: ReturnType<typeof relationStops>, at: number) =>
  stops.findIndex((s) => (s.type === "row" ? s.at === at : s.hidden.includes(at)))

/** The relation a stop is on: its own, or the first one a `+N more` hides (where enter lands). */
export const relationAt = (stop: ReturnType<typeof relationStops>[number]) => (stop.type === "row" ? stop.at : stop.hidden[0]!)

/** What a folded group's statuses come to: `all Todo`, or `3 Todo, 1 In Progress` (most first). */
export function statusSummary(statuses: string[]): string {
  const n = new Map<string, number>()
  for (const s of statuses) n.set(s, (n.get(s) ?? 0) + 1)
  if (n.size === 1) return `all ${statuses[0]}`
  return [...n].sort((a, b) => b[1] - a[1]).map(([s, c]) => `${c} ${s}`).join(", ")
}
