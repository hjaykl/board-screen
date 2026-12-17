// c: a new issue; C: a new sub-issue. Out of the App (DEV-15680), as the other overlays' state is. Making
// one reads where Jacob is: the board's filter row and tab, its project, its selected card.

import type { TextareaRenderable } from "@opentui/core"
import {
  useRef,
  useState,
} from "react"
import {
  type Actions,
  noSubIssue,
} from "../actions"
import type { Config } from "../config"
import { tooLong } from "../field"
import {
  MILESTONE,
  PROJECT,
  REPO,
  STATUS,
} from "../labels"
import {
  type Filter,
  type Issue,
  matchesQuery,
  NO_MILESTONE,
  type Team,
} from "../model"
import { whyOf } from "../writes"
import { emptyField } from "./field"
import type { Note } from "./home"
import type {
  Mode,
  Tab,
} from "./view"

/** The form's state and keys. `onBoard`: the board view is on screen, not Home or a thread; `filter`,
 *  `tab`, `boardProject` and `selected` are the board's as of this render, and `board` selects the issue
 *  made and unfolds its parent. `busy` is the App's, so a second enter while the board hasn't answered
 *  doesn't make it twice. `blur` takes the keyboard from the message field. */
export function useNewIssue(p: {
  actions: Actions
  blur: () => void
  board: { select: (id: string) => void; unfold: (id: string) => void }
  boardProject: string | null
  busy: React.RefObject<boolean>
  byId: Map<string, Issue>
  clearErr: () => void
  config: Config
  filter: Filter
  onBoard: boolean
  selected: Issue | null
  setMode: React.Dispatch<React.SetStateAction<Mode>>
  setNote: (n: Note | null) => void
  setParent: (id: string | null) => void
  setQuery: (query: string) => void
  tab: Tab
}) {
  const { busy, setMode, setNote } = p
  const field = useRef<TextareaRenderable>(null)
  const [subOf, setSubOf] = useState<string | null>(null) // C: the parent of the sub-issue being made

  return {
    field,
    parent: subOf ? (p.byId.get(subOf) ?? null) : null,
    /** c: a new issue; C: a sub-issue of `of`, which a done or canceled issue can't take (its work is
     *  over: more is a follow-up issue). The form stays open, with the title, until the issue is made. */
    start: (of: Issue | null = null) => {
      const no = of && noSubIssue(of)
      if (no) return setNote({ text: no, bad: true })
      p.blur()
      setSubOf(of?.id ?? null)
      setMode("new")
    },
    /** enter: makes the issue the field names, and selects it on the board. */
    create: async () => {
      const raw = field.current?.plainText ?? ""
      const title = raw.trim()
      if (busy.current) return
      if (!title) return setMode("normal")
      p.clearErr() // the last try's
      const long = tooLong(title, "an issue's text")
      if (long) return setNote({ text: `not created: ${long}`, bad: true })
      const make = async (team: Team, labels: Record<string, string>, parent: Issue | null = null) => {
        busy.current = true
        setNote({ text: "creating" })
        let made: Issue
        try {
          made = await p.actions.create(title, { team, labels, parent })
        } catch (err) {
          return void setNote({ text: `not created: ${whyOf(err)}`, bad: true })
        } finally {
          busy.current = false
        }
        setNote(null)
        if (field.current?.plainText === raw) setMode("normal")
        else emptyField(field.current, raw) // he typed on: that's the next one's title
        return made
      }
      const parent = subOf ? (p.byId.get(subOf) ?? null) : null
      if (subOf) {
        // A sub-issue: Actions.create gives it its parent's team, repo and project.
        if (!parent) return setNote({ text: "its parent is gone from the board", bad: true })
        const made = await make(parent.team, {}, parent)
        if (!made) return
        p.board.unfold(parent.id)
        p.board.select(made.id)
        return setNote({ text: `${made.key} is a sub-issue of ${parent.key}` })
      }
      // The filter row's team, repo and milestone apply only where the row shows: on Home they're out of
      // sight, and a hidden repo label would start the agent in the wrong folder. A milestone (DEV-13974)
      // brings its project, so the issue is in it and the board still shows it.
      const { boardProject, config, filter, onBoard, selected } = p
      const team = (onBoard && config.teams.find((x) => x.key === filter.team)) || (selected && selected.team) || config.teams[0]!
      const labels: Record<string, string> = boardProject ? { [PROJECT]: boardProject } : {}
      if (onBoard && filter.repo) labels[REPO] = filter.repo
      const goal = onBoard && filter.milestone && filter.milestone !== NO_MILESTONE ? filter.milestone : null
      if (goal) (labels[PROJECT] = goal.slice(0, goal.lastIndexOf("/"))), (labels[MILESTONE] = goal.slice(goal.lastIndexOf("/") + 1))
      if (p.tab === "backlog") labels[STATUS] = "backlog"
      const made = await make(team, labels)
      if (!made) return
      // A kept search that the new title doesn't match would hide it at once: drop the search instead.
      if (!matchesQuery(made, filter.query)) p.setQuery("")
      p.board.select(made.id)
      // c makes an issue of its own, under no parent (C makes a sub-issue): a parent the filter
      // follows would hide it at once, so it lets go of the parent, as of a search (DEV-17928).
      if (onBoard && filter.parent) {
        p.setParent(null)
        setNote({ text: `${made.key} has no parent, so the board follows none now · C makes a sub-issue` })
      }
    },
  }
}
