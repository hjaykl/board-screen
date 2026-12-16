// B: the picker for what an issue waits on. Out of the App (DEV-15680), as M's is (use-milestone.ts).

import type { TextareaRenderable } from "@opentui/core"
import {
  useRef,
  useState,
} from "react"
import type { Actions } from "../actions"
import {
  blockerChoices,
  type Issue,
} from "../model"
import type { Note } from "./home"
import type { Mode } from "./view"

/** The picker's state and keys. It keeps whose blockers they are (`id`), the search and the highlighted
 *  row; the choices are its blockers, then the issues the search matches. Each enter adds or removes one
 *  on the board at once. `blur` takes the keyboard from the message field. */
export function useBlockers(p: { actions: Actions; blur: () => void; byId: Map<string, Issue>; issues: Issue[]; setNote: (n: Note | null) => void; setMode: React.Dispatch<React.SetStateAction<Mode>> }) {
  const field = useRef<TextareaRenderable>(null)
  const [blocking, setBlocking] = useState<{ id: string; query: string; at: number } | null>(null)
  const issue = blocking ? (p.byId.get(blocking.id) ?? null) : null
  const choices = issue ? blockerChoices(p.issues, issue, blocking!.query) : []

  return {
    issue,
    choices,
    at: blocking?.at ?? 0,
    field,
    /** B on an issue. A done or canceled one is refused, as changeNeeds would. */
    start: (i: Issue) => {
      if (i.status === "done" || i.status === "canceled") return p.setNote({ text: `${i.key} is ${i.status}: what it waits on can't change`, bad: true })
      p.blur()
      setBlocking({ id: i.id, query: "", at: 0 })
      p.setMode("blockers")
    },
    down: () => setBlocking((x) => x && { ...x, at: Math.min(choices.length - 1, x.at + 1) }),
    up: () => setBlocking((x) => x && { ...x, at: Math.max(0, x.at - 1) }),
    /** The search changed: its matches, from the first. */
    search: () => setBlocking((x) => x && { ...x, query: field.current?.plainText ?? "", at: 0 }),
    close: () => (p.setMode("normal"), setBlocking(null)),
    /** enter: adds the highlighted issue to its blockers, or removes it, and empties the search. */
    toggle: async () => {
      const b = choices[blocking?.at ?? 0]
      if (!issue || !b) return
      const has = issue.needs.includes(b.id)
      const r = await (has ? p.actions.changeNeeds(issue, [], [b.id]) : p.actions.changeNeeds(issue, [b.id]))
      if ("refused" in r) return p.setNote({ text: r.refused, bad: true })
      p.setNote({ text: r.text })
      field.current?.setText("")
      setBlocking((x) => x && { ...x, query: "", at: 0 })
    },
  }
}
