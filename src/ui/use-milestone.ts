// M: the picker for an issue's milestone (DEV-13974), as A picks its agent and B its blockers. Out of
// the App, which is too large to hold another piece of state.

import { useState } from "react"
import type { Actions } from "../actions"
import {
  type Issue,
  type MilestoneRow,
  projectOf,
} from "../model"
import type { Note } from "./home"
import type { Mode } from "./view"

/** One row of the picker: a milestone of the issue's project, or none (`row` null). */
export type MilestoneChoice = { slug: string | null; row: MilestoneRow | null }

/** The picker's state and keys. It keeps whose milestone it is (`id`), the highlighted row, and the
 *  project's milestones in order, then "no milestone". A milestone its project doesn't define isn't
 *  offered: M is for putting an issue in one that exists. */
export function useMilestonePick(p: { actions: Actions; byId: Map<string, Issue>; setNote: (n: Note | null) => void; setMode: React.Dispatch<React.SetStateAction<Mode>> }) {
  const [pick, setPick] = useState<{ id: string; at: number } | null>(null)
  const issue = pick ? (p.byId.get(pick.id) ?? null) : null
  const project = issue ? projectOf(issue, p.byId) : null
  const choices: MilestoneChoice[] = project ? [...p.actions.milestoneRows(project).filter((r) => !r.unknown).map((row) => ({ slug: row.milestone.slug, row })), { slug: null, row: null }] : []

  return {
    issue,
    project,
    choices,
    at: pick?.at ?? 0,
    /** M on an issue: the picker, on its milestone (else the current one). An issue with no project, or
     *  whose project has no milestones yet, gets a note saying how to make one instead. */
    start: (i: Issue) => {
      const where = projectOf(i, p.byId)
      if (!where) return p.setNote({ text: `${i.key} has no project, and a milestone is a project's`, bad: true })
      const rows = p.actions.milestoneRows(where).filter((r) => !r.unknown)
      if (!rows.length) return p.setNote({ text: `${where} has no milestones yet: issue milestone new ${where} "name" makes one` })
      const own = rows.findIndex((r) => r.milestone.slug === i.milestone)
      const current = rows.findIndex((r) => r.current)
      setPick({ id: i.id, at: own >= 0 ? own : i.milestone === null && current >= 0 ? current : 0 })
      p.setMode("milestone")
    },
    move: (dir: 1 | -1) => setPick((x) => x && { ...x, at: Math.max(0, Math.min(choices.length - 1, x.at + dir)) }),
    close: () => (p.setMode("normal"), setPick(null)),
    /** enter: puts the issue in the highlighted milestone (or none), and says so. */
    choose: async () => {
      const c = choices[pick?.at ?? 0]
      p.setMode("normal")
      setPick(null)
      if (!issue || !c) return
      const r = await p.actions.setMilestone(issue, c.slug)
      p.setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text })
    },
  }
}
