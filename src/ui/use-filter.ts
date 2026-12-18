// The board's filter row and its search (DEV-10482: out of the App, which held them beside
// everything else).

import { useState } from "react"
import type { Config } from "../config"
import {
  type Filter,
  FILTER_FIELDS,
  type FilterField,
  filterValues,
  type Issue,
  type Milestone,
  NO_MILESTONE,
  type Project,
  projectOf,
} from "../model"
import type { View } from "./view"

/** The filter row: team, milestone, repo, parent and state (parked, DEV-17906), and the / search. Kept across board views, and shown on
 *  each, so what's hidden is never a surprise. Its project is the board view's own (`boardProject`),
 *  which setting it changes, through `setStack`. The milestone (DEV-13974) is one of that project's,
 *  or of any with none set: a milestone of another project than the one set shows as all, since it
 *  would hide every issue; so does a parent (DEV-17928) of another project, or one gone from the
 *  board. While f is open, `field` is the field it changes and `at` the highlighted
 *  value (0 = all). `start` is the row as the last screen closed on it (DEV-18135): a value that is
 *  no longer one of its field's shows all. */
export function useFilter(p: {
  boardProject: string | null
  config: Config
  issues: Issue[]
  milestones?: Milestone[]
  projects: Project[]
  setStack: (f: (s: View[]) => View[]) => void
  start?: Omit<Filter, "project">
}) {
  const repoNames = Object.keys(p.config.repos)
  const values = (f: FilterField) => [
    { value: null as string | null, name: "all" },
    ...filterValues({
      field: f,
      issues: p.issues,
      milestones: p.milestones ?? [],
      project: p.boardProject,
      projects: p.projects,
      repos: repoNames,
      teams: p.config.teams,
    }),
  ]
  const [filt, setFilt] = useState<Omit<Filter, "project">>(() => {
    const was = (f: Exclude<FilterField, "project">) => (values(f).some((v) => v.value === p.start?.[f]) ? (p.start?.[f] ?? null) : null)
    return { team: was("team"), milestone: was("milestone"), parent: was("parent"), repo: was("repo"), state: was("state"), query: p.start?.query ?? "" }
  })
  const [filtering, setFiltering] = useState<{ field: number; at: number }>({ field: 0, at: 0 })
  // A milestone counts only while it is of the project set (or none is): `none` (no milestone) always.
  const milestone = filt.milestone && (!p.boardProject || filt.milestone === NO_MILESTONE || filt.milestone.startsWith(`${p.boardProject}/`)) ? filt.milestone : null
  const followed = filt.parent ? p.issues.find((i) => i.id === filt.parent) : undefined
  const parent = followed && (!p.boardProject || projectOf(followed, new Map(p.issues.map((i) => [i.id, i]))) === p.boardProject) ? followed.id : null
  const now = (f: FilterField) => (f === "project" ? p.boardProject : f === "milestone" ? milestone : f === "parent" ? parent : (filt[f] ?? null))
  const set = (f: FilterField, value: string | null) => {
    if (f !== "project") return setFilt((x) => ({ ...x, [f]: value }))
    p.setStack((s) => s.map((v, k) => (k === s.length - 1 && v.kind === "board" ? { ...v, project: value } : v)))
  }
  const field = FILTER_FIELDS[filtering.field]!
  const at = (f: FilterField) => Math.max(0, values(f).findIndex((v) => v.value === now(f)))

  return {
    filter: { ...filt, milestone, parent, project: p.boardProject } as Filter,
    field,
    at: filtering.at,
    values,
    /** What the row shows for a field: its value's name, or "all". */
    nameOf: (f: FilterField) => values(f).find((v) => v.value === now(f))?.name ?? now(f) ?? "all",
    setQuery: (query: string) => setFilt((f) => ({ ...f, query })),
    /** P: follow one parent's work across the board (DEV-17928), or null to show all again. */
    setParent: (id: string | null) => setFilt((f) => ({ ...f, parent: id })),
    /** f: the picker opens on the field it was last on, at the value set now. */
    start: () => setFiltering({ field: filtering.field, at: at(field) }),
    /** Up and down the field's values, which apply as they're passed. */
    move: (dir: 1 | -1) => {
      const vs = values(field)
      const to = Math.max(0, Math.min(vs.length - 1, filtering.at + dir))
      setFiltering({ field: filtering.field, at: to })
      set(field, vs[to]!.value)
    },
    /** Left and right through the fields. */
    switchField: (dir: 1 | -1) => {
      const next = (filtering.field + dir + FILTER_FIELDS.length) % FILTER_FIELDS.length
      setFiltering({ field: next, at: at(FILTER_FIELDS[next]!) })
    },
    /** x: this field shows all. */
    all: () => {
      setFiltering({ field: filtering.field, at: 0 })
      set(field, null)
    },
  }
}
