// I on the board or backlog: import a Linear issue from its key or a pasted link (DEV-13114, from
// DEV-12679's proposal, docs/proposals/linear.md section 2). Out of the App, which is too large to
// hold another piece of state. What an import does is Actions.importLinear's, as `issue linear`'s.

import type { TextareaRenderable } from "@opentui/core"
import { useRef } from "react"
import type { Actions, Imported, LinearReader } from "../actions"
import type { Config } from "../config"
import { linearNotSetUp } from "../linear-import"
import type { Issue } from "../model"
import type { Note } from "./home"
import type { Mode } from "./view"

/** The I field and what its enter does. `linear` reads Linear (made on the first import: the key is
 *  read then); `open` shows an issue's thread; `ask` puts a yes/no question on the bottom line. `busy`
 *  is the App's, so a second enter while Linear or the board hasn't answered doesn't import twice. */
export function useLinearImport(p: {
  actions: Actions
  config: Config
  linear: (() => LinearReader) | undefined
  busy: React.RefObject<boolean>
  setNote: (n: Note | null) => void
  setMode: React.Dispatch<React.SetStateAction<Mode>>
  ask: (text: string, yes: () => void) => void
  open: (issue: Issue) => void
  clearErr: () => void
}) {
  const { setNote, setMode } = p
  const field = useRef<TextareaRenderable>(null)
  // Each form opened or cancelled counts one, so an answer knows whether its form is still the one
  // open: after esc, the import's answer is a note, and the screen stays where he went meanwhile.
  const opened = useRef(0)

  const run = async (ref: string, yes: boolean): Promise<Imported | null> => {
    p.busy.current = true
    setNote({ text: `reading ${ref} from Linear` })
    try {
      return await p.actions.importLinear(ref, { linear: p.linear!(), config: p.config, status: "backlog", yes })
    } catch (err) {
      setNote({ text: `not imported: ${(err as Error).message}`, bad: true })
      return null
    } finally {
      p.busy.current = false
    }
  }

  /** What came of an import of `ref`: its thread, with what the import said on the bottom line (an
   *  issue imported already opens the same way); for a closed one's, the question whether to make a
   *  follow-up; or why not, the field keeping what was typed. `go`: its form is still the one open,
   *  so the thread opens (else a note says what came of it, and the screen stays where he went). */
  const answered = (ref: string, r: Imported | null, go: boolean) => {
    if (!r) return
    if ("refused" in r) return setNote({ text: `not imported: ${r.refused}`, bad: true })
    if ("question" in r) {
      if (!go) return setNote({ text: `not imported: ${r.question.replace(/: make a follow-up of it\?$/, "")}`, bad: true })
      opened.current++
      setNote(null)
      // A yes can't be asked again: the follow-up is made, or refused.
      return p.ask(r.question, async () => answered(ref, await run(ref, true), true))
    }
    if (go) {
      opened.current++
      setMode((m) => (m === "linear" ? "normal" : m))
      p.open(r.issue)
    }
    setNote({ text: r.text.split("\n").join(" · ") })
  }

  /** I's enter. */
  const submit = async () => {
    const ref = field.current?.plainText.trim() ?? ""
    if (p.busy.current) return
    if (!ref) return setMode("normal")
    p.clearErr()
    const mine = opened.current
    const r = await run(ref, false)
    answered(ref, r, opened.current === mine)
  }

  return {
    field,
    submit,
    /** I: the field, or why Linear can't be read here. */
    start: () => {
      const why = linearNotSetUp(p.config) ?? (p.linear ? null : "Linear can't be read from here")
      if (why) return setNote({ text: why, bad: true })
      opened.current++
      setMode("linear")
    },
    cancel: () => (opened.current++, setMode("normal")),
  }
}
