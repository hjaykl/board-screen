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
import {
  BACKLOG,
  CANCELED,
} from "./board"
import type { Note } from "./home"
import type { Tab } from "./view"

/** The board view's columns as they are drawn, from the issues the filter and the tab let through;
 *  the selected card, which h/j/k/l move; and the open folds, parents whose sub-issues show under
 *  them (zo/zc/za, zR all, zM none). Folded by default, so a parent is one card. `oneList`: one list
 *  rather than columns (the backlog, or a narrow screen), which j/k walk through whole. */
export function useBoard(p: {
  byId: Map<string, Issue>
  filter: Filter
  issues: Issue[]
  kids: Map<string, Issue[]>
  oneList: boolean
  setNote: (n: Note) => void
  tab: Tab
}) {
  const {
    byId,
    filter,
    issues,
    kids,
    oneList,
    tab,
  } = p
  const [sel, setSel] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(() => new Set())

  const parentOf = (i: Issue) => (i.parent ? (byId.get(i.parent) ?? null) : null)
  const passing = (i: Issue) => passes(i, filter, parentOf(i))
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
  // always a card of its own, since no parent's fold lists it (subIssues).
  const shown = (i: Issue) => onView(i) && (i.status === "canceled" || !ancestorIs(i, byId, onView))
  const columns = statuses.map((c) => {
    const top = issues.filter((i) => column(i) === c.status && shown(i)).sort((a, b) => (c.status === "done" ? Number(b.id) - Number(a.id) : Number(a.id) - Number(b.id)))
    const rows = foldRows(top, kids, open)
    return { ...c, count: top.length, issues: rows.map((r) => r.issue), depth: new Map(rows.map((r) => [r.issue.id, r.depth])) }
  })
  const flat = columns.flatMap((c) => c.issues)
  const depthOf = (i: Issue) => columns.find((c) => c.depth.has(i.id))?.depth.get(i.id) ?? 0
  // What the search found, canceled ones aside: the count names those on its own.
  const found = columns.reduce((n, c) => n + (c.status === "canceled" ? 0 : c.count), 0)
  // How many the search finds in the other tab, so a miss on this one says where to look.
  const elsewhere = searching ? issues.filter((i) => passing(i) && inTab(i, tab === "backlog" ? COLUMNS : [BACKLOG]) && !ancestorIs(i, byId, passing)).length : 0
  const selected = (sel && flat.find((i) => i.id === sel)) || flat[0] || null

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
          ri = Math.min(ri, columns[n]!.issues.length - 1)
          break
        }
      }
    }
    if (dy === Infinity) ri = columns[ci]!.issues.length - 1
    else if (dy === -Infinity) ri = 0
    else ri = Math.max(0, Math.min(columns[ci]!.issues.length - 1, ri + dy))
    setSel(columns[ci]!.issues[ri]!.id)
  }

  // The row a nested sub-issue hangs from, up to the column's own card.
  const topOf = (i: Issue) => {
    let x = i
    for (let n = 0; depthOf(x) > 0 && parentOf(x) && n < 20; n++) x = parentOf(x)!
    return x
  }
  /** z then `c`: o open, c close, a toggle the selected card's fold; R open all, M close all. */
  const fold = (c: "o" | "c" | "a" | "R" | "M") => {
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
    move,
    fold,
  }
}
