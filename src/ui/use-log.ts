// n: an entry in today's log, from anywhere on the screen (DEV-133, src/log.ts). A hook of its own,
// beside the App rather than in it (app.tsx is too large already). The field opens over the bottom
// line; enter posts what's in it to today's thread in the log channel, as `log "…"` does from a shell.

import type { TextareaRenderable } from "@opentui/core"
import {
  useRef,
  useState,
} from "react"
import type { LogConfig } from "../config"
import { tooLong } from "../field"
import {
  dayOf,
  entryLabels,
  parseEntry,
} from "../log"
import type { Store } from "../store"
import { whyOf } from "../writes"
import type { Note } from "./home"
import type { Mode } from "./view"

export function useLog(o: {
  field: React.RefObject<TextareaRenderable | null>
  log: LogConfig
  now?: () => Date
  setMode: (m: Mode) => void
  setNote: (n: Note | null) => void
  store: Store
}) {
  const [project, setProject] = useState<string | null>(null) // the project the entry is in: the one on screen when n was pressed
  const busy = useRef(false) // posting: a second enter doesn't post it twice

  /** Opens the field for an entry in `project` (none: in no project). */
  const start = (p: string | null) => {
    setProject(p)
    o.setMode("log")
  }

  /** Posts what the field holds. Like a message, it leaves the field only once the board has it:
   *  refused, it stays, to be sent again (DEV-10164). An empty field just closes. */
  const submit = async () => {
    const raw = o.field.current?.plainText ?? ""
    if (busy.current) return
    const { entry, text } = parseEntry(raw)
    if (!raw.trim()) return o.setMode("normal")
    if (!text) return o.setNote({ text: `/${entry} what? Write it after the word`, bad: true })
    const long = tooLong(text, "an entry")
    if (long) return o.setNote({ text: `not logged: ${long}`, bad: true })
    busy.current = true
    o.setNote({ text: "logging" })
    try {
      await o.store.logEntry(o.log.channel, dayOf((o.now ?? (() => new Date()))()), text, entryLabels(entry, project))
    } catch (err) {
      return o.setNote({ text: `not logged: ${whyOf(err)}`, bad: true })
    } finally {
      busy.current = false
    }
    o.setNote({ text: `${entry === "note" ? "noted" : `${entry} logged`} in today's log${project ? ` · ${project}` : ""}` })
    const ta = o.field.current
    if (!ta || ta.plainText === raw) return o.setMode("normal")
    // He typed on while it posted: that's the next entry.
    if (ta.plainText.startsWith(raw)) ta.setText(ta.plainText.slice(raw.length).replace(/^\n+/, ""))
  }

  return { project, start, submit }
}
