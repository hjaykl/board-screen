// Nested or flat (DEV-17928): how the board view on screen shows sub-issues, which `zi` switches. Kept
// per board view (viewKey: the all-issues board, a project's, a repo filter) in ViewPrefs, so it
// outlives a restart.

import { useState } from "react"
import type { SubIssues } from "../sub-issues"
import type { ViewPrefs } from "./view-prefs"

/** The mode of the board view `key`, and switching it. */
export function useSubIssues(prefs: ViewPrefs, key: string) {
  const [, redraw] = useState(0)
  const flat = prefs.flat(key)
  return {
    flat,
    mode: (flat ? "flat" : "nested") as SubIssues,
    /** zi: the other mode, kept for this view. Returns the new one. */
    toggle: (): SubIssues => {
      prefs.set(key, !flat)
      redraw((n) => n + 1)
      return flat ? "nested" : "flat"
    },
  }
}
