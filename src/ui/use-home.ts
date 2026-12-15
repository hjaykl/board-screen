// Home's selected row (DEV-10482: out of the App, which held it beside everything else).

import { useEffect, useState } from "react"
import type { NeedsYou, ProjectRow } from "../model"

/** The selected row of Home: its Needs-you rows, then its projects. The selection stays on its issue
 *  or project when a row above it comes or goes, so `a` never approves a neighbour that slid under
 *  it (DEV-1249); when its own row goes, the next takes its place. */
export function useHomeSelection(needs: NeedsYou[], rows: ProjectRow[]) {
  const [sel, setSel] = useState<{ id: string | null; at: number }>({ id: null, at: 0 }) // what it is, and where it was
  const ids = [...needs.map((n) => n.issue.id), ...rows.map((r) => r.project.id)]
  const clamp = (at: number) => Math.max(0, Math.min(ids.length - 1, at))
  const rowOf = (s: typeof sel) => {
    const at = s.id === null ? -1 : ids.indexOf(s.id)
    return at >= 0 ? at : clamp(s.at)
  }
  const row = rowOf(sel)
  const id = ids[row] ?? null
  useEffect(() => {
    // Until Jacob moves it, it's the top row, whatever that is.
    if (sel.id !== null && id !== null) setSel({ id, at: row })
  }, [id, row])
  /** Moves the selection: `to` takes the row it is on and gives the row it goes to. */
  const moveTo = (to: (row: number) => number) =>
    setSel((s) => {
      const at = clamp(to(rowOf(s)))
      return { id: ids[at] ?? null, at }
    })
  return { row, rows: ids.length, moveTo }
}
