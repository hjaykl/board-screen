// A: the picker for an issue's agent. A on a stopped agent's question, and /agent with no name, open it
// too. Out of the App (DEV-15680), as M's is (use-milestone.ts).

import { useState } from "react"
import type { Config } from "../config"
import type { Issue } from "../model"
import type { Mode } from "./view"

/** The picker's state and keys. It keeps whose agent it is (`id`: on Home that's the row's, not the
 *  board's selection) and the highlighted profile; `assign` is the App's, which /agent calls too. */
export function usePick(p: { assign: (issue: Issue, profile: string) => void; byId: Map<string, Issue>; config: Config; setMode: React.Dispatch<React.SetStateAction<Mode>> }) {
  const [pick, setPick] = useState<{ id: string; at: number } | null>(null)
  const profiles = Object.keys(p.config.profiles)

  return {
    /** Whether it has an issue: it is drawn only then. */
    open: pick !== null,
    at: pick?.at ?? 0,
    profiles,
    /** A on an issue: the picker, on the default profile. */
    start: (i: Issue) => {
      setPick({ id: i.id, at: Math.max(0, profiles.indexOf(p.config.defaultProfile)) })
      p.setMode("pick")
    },
    down: () => setPick((x) => x && { ...x, at: Math.min(profiles.length - 1, x.at + 1) }),
    up: () => setPick((x) => x && { ...x, at: Math.max(0, x.at - 1) }),
    close: () => p.setMode("normal"),
    /** enter: assigns the issue to the highlighted profile, if it is still on the board. */
    choose: () => {
      p.setMode("normal")
      const i = pick && p.byId.get(pick.id)
      if (i) p.assign(i, profiles[pick.at]!)
    },
  }
}
