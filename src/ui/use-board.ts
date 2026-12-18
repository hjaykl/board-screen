// The board's cards, its selection and its folds (DEV-10482: out of the App, which held them beside
// everything else).

import { useState } from "react"
import {
  ancestorIs,
  columnOf,
  COLUMNS,
  type Filter,
  foldRows,
  type Issue,
  passes,
  type Status,
} from "../model"
import { treeOf } from "../sub-issues"
import {
  BACKLOG,
  CANCELED,
} from "./board"
import type { Note } from "./home"
import type { Tab } from "./view"

/** Done's order: parked issues first (DEV-17906: they still need Jacob's O), the latest parked on top,
 *  then the rest newest first. */
const doneOrder = (a: Issue, b: Issue) => (a.parked ? 0 : 1) - (b.parked ? 0 : 1) || (b.parked ?? "").localeCompare(a.parked ?? "") || Number(b.id) - Number(a.id)

/** The board view's columns as they are drawn, from the issues the filter and the tab let through;
 *  the selected card, which h/j/k/l move; and the open folds, parents whose sub-issues show under
 *  them (zo/zc/za, zR all, zM none). Folded by default, so a parent is one card. `oneList`: one list
 *  rather than columns (the backlog, or a narrow screen), which j/k walk through whole. `flat`
 *  (DEV-17928): every sub-issue a card in its own column, with no folds; the selected card's tree
 *  (`tree`) is what stands out. `start` is the card selected when the last screen closed (DEV-18135),
 *  with the folds above it open so it's on the board. */
export function useBoard(p: {
  byId: Map<string, Issue>
  filter: Filter
  flat: boolean
  issues: Issue[]
  kids: Map<string, Issue[]>
  oneList: boolean
  setNote: (n: Note) => void
  start?: string | null
  tab: Tab
}) {
  const {
    byId,
    filter,
    flat: flatMode,
    issues,
    kids,
    oneList,
    tab,
  } = p
  // The issues above one, up to its top parent.
  const above = (id: string | null) => {
    const i = id ? byId.get(id) : null
    const up: string[] = []
    if (i) ancestorIs(i, byId, (x) => (up.push(x.id), false))
    return up
  }
  const [sel, setSel] = useState<string | null>(p.start ?? null)
  const [open, setOpen] = useState<Set<string>>(() => new Set(above(p.start ?? null)))

  const parentOf = (i: Issue) => (i.parent ? (byId.get(i.parent) ?? null) : null)
  const passing = (i: Issue) => passes(i, filter, parentOf(i), byId)
  // Canceled issues are out of sight, but a search names those it matches, and the backlog lists
  // them under its own, dimmed, while it has text (DEV-11178): cleaning up has to reach them.
  const searching = !!filter.query.trim()
  const canceled = searching ? issues.filter((i) => i.status === "canceled" && passing(i)).length : 0
  const statuses = tab === "backlog" ? (canceled ? [BACKLOG, CANCELED] : [BACKLOG]) : COLUMNS
  // A parent is in the column its sub-issues put it in (columnOf, DEV-10063), any other issue in its own.
  const column = (i: Issue) => columnOf(i, kids)
  const inTab = (i: Issue, cols: { status: Status }[]) => cols.some((c) => c.status === column(i))
  const onView = (i: Issue) => inTab(i, statuses) && passing(i)
  // A sub-issue is a card of its own only when none of its parents is on this view; otherwise it
  // is under its parent, shown when the parent's fold is open. A parent label that loops counts as
  // none (ancestorIs), so two issues naming each other are both cards (DEV-10063). A canceled one is
  // always a card of its own, since no parent's fold lists it (subIssues). Flat, every issue on the
  // view is a card of its own, in the column its own status (or a parent's sub-issues) puts it in.
  const shown = (i: Issue) => onView(i) && (flatMode || i.status === "canceled" || !ancestorIs(i, byId, onView))
  const columns = statuses.map((c) => {
    const top = issues.filter((i) => column(i) === c.status && shown(i)).sort((a, b) => (c.status === "done" ? doneOrder(a, b) : Number(a.id) - Number(b.id)))
    const rows = flatMode ? top.map((issue) => ({ issue, depth: 0 })) : foldRows(top, kids, open)
    return { ...c, count: top.length, issues: rows.map((r) => r.issue), depth: new Map(rows.map((r) => [r.issue.id, r.depth])) }
  })
  const flat = columns.flatMap((c) => c.issues)
  const depthOf = (i: Issue) => columns.find((c) => c.depth.has(i.id))?.depth.get(i.id) ?? 0
  // What the search found, canceled ones aside: the count names those on its own.
  const found = columns.reduce((n, c) => n + (c.status === "canceled" ? 0 : c.count), 0)
  // How many the search finds in the other tab, so a miss on this one says where to look.
  const elsewhere = searching ? issues.filter((i) => passing(i) && inTab(i, tab === "backlog" ? COLUMNS : [BACKLOG]) && !ancestorIs(i, byId, passing)).length : 0
  const selected = (sel && flat.find((i) => i.id === sel)) || flat[0] || null
  // Flat, the selected card's tree: its top parent and everything under it (DEV-17928).
  const tree = flatMode && selected ? treeOf(selected, byId, kids) : null

  const move = (dx: number, dy: number) => {
    if (!flat.length) return
    if (oneList) {
      const k = Math.max(0, flat.indexOf(selected!))
      return setSel(flat[Math.max(0, Math.min(flat.length - 1, k + dy))]!.id)
    }
    let ci = Math.max(0, columns.findIndex((c) => c.issues.includes(selected!)))
    let ri = columns[ci]!.issues.indexOf(selected!)
    if (dx) {
      for (let n = ci + dx; n >= 0 && n < columns.length; n += dx) {
        if (columns[n]!.issues.length) {
          ci = n
          ri = nearest(columns[n]!.issues, ri)
          break
        }
      }
    }
    if (dy === Infinity) ri = columns[ci]!.issues.length - 1
    else if (dy === -Infinity) ri = 0
    else ri = Math.max(0, Math.min(columns[ci]!.issues.length - 1, ri + dy))
    setSel(columns[ci]!.issues[ri]!.id)
  }

  // Across columns, the row at the same height; flat, the nearest card of the selected one's tree when
  // the column has one, so h and l follow a piece of work across the board (DEV-17928).
  const nearest = (cards: Issue[], ri: number) => {
    const at = Math.min(ri, cards.length - 1)
    if (!tree) return at
    const mine = cards.flatMap((i, k) => (tree.has(i.id) ? [k] : []))
    return mine.length ? mine.reduce((a, b) => (Math.abs(b - ri) < Math.abs(a - ri) ? b : a)) : at
  }

  // The row a nested sub-issue hangs from, up to the column's own card.
  const topOf = (i: Issue) => {
    let x = i
    for (let n = 0; depthOf(x) > 0 && parentOf(x) && n < 20; n++) x = parentOf(x)!
    return x
  }
  /** z then `c`: o open, c close, a toggle the selected card's fold; R open all, M close all. */
  const fold = (c: "o" | "c" | "a" | "R" | "M") => {
    if (flatMode) return p.setNote({ text: "Sub-issues are flat here: each is a card of its own · zi nests them" })
    if (c === "R") return setOpen(new Set(kids.keys()))
    if (c === "M") {
      if (selected) setSel(topOf(selected).id)
      return setOpen(new Set())
    }
    if (!selected) return
    const has = kids.has(selected.id)
    const up = depthOf(selected) > 0 ? parentOf(selected) : null
    const openIt = () => setOpen((s) => new Set(s).add(selected.id))
    // Closing a fold puts the selection on the card it closed, as vim's cursor goes to the fold.
    const close = (x: Issue) => {
      setOpen((s) => {
        const n = new Set(s)
        n.delete(x.id)
        return n
      })
      setSel(x.id)
    }
    const none = () => p.setNote({ text: `${selected.key} has no sub-issues · C makes one` })
    if (c === "o") return has ? openIt() : none()
    if (c === "c") return has && open.has(selected.id) ? close(selected) : up ? close(up) : has ? undefined : none()
    if (c === "a") return has ? (open.has(selected.id) ? close(selected) : openIt()) : up ? close(up) : none()
  }

  return {
    columns,
    flat,
    found,
    elsewhere,
    canceled,
    selected,
    open,
    /** Selects a card by its issue's ID (a new issue, once made). */
    select: setSel,
    /** Opens a parent's fold (its new sub-issue shows under it). */
    unfold: (id: string) => setOpen((s) => new Set(s).add(id)),
    /** Opens every fold above an issue, so a sub-issue selected while flat stays selected nested. */
    reveal: (id: string) => setOpen((s) => new Set([...s, ...above(id)])),
    tree,
    move,
    fold,
  }
}
