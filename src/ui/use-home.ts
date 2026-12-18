// Home's selected row (DEV-10482: out of the App, which held it beside everything else).

import {
  useEffect,
  useState,
} from "react"

/** The selected row of Home, `ids` its rows in order: its Needs-you rows, Next's, its to-dos, then
 *  its projects, each by a name of its own (a to-do's row and its waiting issue's are two). The selection
 *  stays on its issue, to-do or project when a row above it comes or goes, so `a` never approves a
 *  neighbour that slid under it (DEV-1249); when its own row goes, the next takes its place. `start`
 *  is the row it was on when the last screen closed (DEV-18135): gone since, it's the top row. */
export function useHomeSelection(ids: string[], start: string | null = null) {
  const [sel, setSel] = useState<{ id: string | null; at: number }>(() => (start !== null && ids.includes(start) ? { id: start, at: ids.indexOf(start) } : { id: null, at: 0 })) // what it is, and where it was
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
  /** Puts the selection on the row named `id` where it is now, so that when that row goes (a
   *  suggestion accepted or dropped, DEV-1095) the row that comes into its place has it, not the one
   *  under where the selection was. */
  const select = (id: string) => setSel({ id, at: Math.max(0, ids.indexOf(id)) })
  return { id: sel.id, row, rows: ids.length, moveTo, select }
}
