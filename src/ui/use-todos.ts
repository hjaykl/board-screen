// Jacob's to-dos on the screen (DEV-160): which Home shows, `t` making one, `x` finishing one, `T`
// showing them all. Out of the App, which is too large to hold another piece of state.

import type { TextareaRenderable } from "@opentui/core"
import {
  useMemo,
  useRef,
  useState,
} from "react"
import type { Actions } from "../actions"
import type { Config } from "../config"
import type {
  Issue,
  Team,
} from "../model"
import type { Store } from "../store"
import {
  parseTodo,
  sortTodos,
  type Todo,
  TODOS_SHOWN,
  todoWaiters,
  waitsOnYou,
} from "../todos"
import { tooLong } from "../field"
import { whyOf } from "../writes"
import type { Note } from "./home"
import type {
  Mode,
  View,
} from "./view"

/** The to-dos and their keys. `thread`: the issue whose thread has the keys, zoomed or the split's
 *  focused pane (a to-do made there came from it), else null; `boardProject` and `team`: the board view's project and the filter row's team. `busy` is the
 *  App's, so a second enter while the board hasn't answered doesn't make or finish twice. */
export function useTodos(p: {
  store: Store
  actions: Actions
  config: Config
  view: View
  thread: Issue | null
  byId: Map<string, Issue>
  boardProject: string | null
  team: string | null
  busy: React.RefObject<boolean>
  setNote: (n: Note | null) => void
  setMode: React.Dispatch<React.SetStateAction<Mode>>
  clearErr: () => void
}) {
  const { store, byId, setNote, setMode } = p
  const newField = useRef<TextareaRenderable>(null)
  const finishField = useRef<TextareaRenderable>(null)
  const [finishing, setFinishing] = useState<string | null>(null) // x: the to-do being finished
  const [all, setAll] = useState(false) // T: every one of Your to-dos, not the first few
  // Those an open issue waits on are in Needs you, the rest under it.
  const { waited, yours } = useMemo(() => sortTodos(store.todos(), (id) => todoWaiters(store, id).filter(waitsOnYou)), [store.version])
  const shown = all ? yours : yours.slice(0, TODOS_SHOWN)
  /** The keys of the issues finishing a to-do tells (todoWaiters). */
  const waitingKeys = (id: string) => todoWaiters(store, id).map((i) => i.key)
  /** Leaves `mode` once the board has answered, if Jacob is still in it: after esc and another key
   *  (c, a new issue's title) the answer must not close what he opened since. */
  const leave = (mode: Mode) => setMode((m) => (m === mode ? "normal" : m))
  // Each x form opened or cancelled counts one, so an answer knows whether its form is still the one
  // open: after esc and x on another to-do, the first one's answer leaves the second alone.
  const opened = useRef(0)

  /** Where `t` makes one: in a thread, its issue's team and project (a sub-issue's parent's), saying
   *  it came from it; on a board, the filter's team and the board's project; else the first team. */
  const place = (): { team: Team; project: string | null; from: Issue | null } => {
    const from = p.thread
    const project = from ? (from.project ?? (from.parent ? (byId.get(from.parent)?.project ?? null) : null)) : p.view.kind === "board" ? p.boardProject : null
    const team = from?.team ?? (p.view.kind === "board" ? p.config.teams.find((x) => x.key === p.team) : undefined) ?? p.config.teams[0]!
    return { team, project, from }
  }

  /** t's enter: the to-do, once the board has it; the field keeps the text when it doesn't. */
  const create = async () => {
    const raw = newField.current?.plainText ?? ""
    if (p.busy.current) return
    if (!raw.trim()) return setMode("normal")
    p.clearErr()
    const parsed = parseTodo(raw)
    if ("bad" in parsed) return setNote({ text: `not made: ${parsed.bad}`, bad: true })
    const long = tooLong(parsed.title, "a to-do's text")
    if (long) return setNote({ text: `not made: ${long}`, bad: true })
    const { team, project, from } = place()
    p.busy.current = true
    setNote({ text: "making the to-do" })
    let made: Todo
    try {
      made = await store.createTodo(team, parsed.title, { project, due: parsed.due, from: from?.key ?? null })
    } catch (err) {
      return void setNote({ text: `not made: ${whyOf(err)}`, bad: true })
    } finally {
      p.busy.current = false
    }
    // As useNewIssue's create does: the form closes only while its field holds just what was sent. He typed on
    // meanwhile: that is the next one's, so the field stays open with it. Anything else is another
    // form (esc, then t again) or another field, left alone.
    const ta = newField.current
    if (ta?.plainText === raw) leave("todo")
    else if (ta?.plainText.startsWith(raw)) {
      ta.setText(ta.plainText.slice(raw.length))
      ta.gotoBufferEnd()
    }
    setNote({ text: `a to-do for you: ${made.title}${p.view.kind === "home" ? "" : " · gh shows it on Home"}` })
  }

  /** x's enter: finished, with the note if there is one. Refused, the field keeps the note. */
  const finish = async () => {
    const todo = finishing ? store.todo(finishing) : null
    if (p.busy.current) return
    if (!todo) return setMode("normal")
    const mine = opened.current
    p.clearErr()
    p.busy.current = true
    setNote({ text: `finishing ${todo.title}` })
    const r = await p.actions.finishTodo(todo, finishField.current?.plainText ?? "").finally(() => (p.busy.current = false))
    // Not done: the watcher's error says why (the note would hide it), and the field keeps the note.
    if (!r.done) return setNote(null)
    if (opened.current === mine) {
      leave("finish")
      setFinishing(null)
    }
    setNote({ text: `done: ${todo.title}${finishedText(r.told)}` })
  }

  return {
    waited,
    yours,
    shown,
    newField,
    finishField,
    /** The to-do being finished, as it is now. */
    finishing: finishing ? store.todo(finishing) : null,
    waitingKeys,
    place,
    create,
    finish,
    /** t: the field for a new one. */
    start: () => setMode("todo"),
    /** x on `todo`'s row (null: the row isn't a to-do's). */
    startFinish: (todo: Todo | null) => {
      if (!todo) return setNote({ text: "x finishes a to-do: this row isn't one" })
      opened.current++
      setFinishing(todo.id)
      setMode("finish")
    },
    cancelFinish: () => (opened.current++, setMode("normal"), setFinishing(null)),
    /** T: all of Your to-dos, or the first few again. */
    toggleAll: () => {
      if (yours.length <= TODOS_SHOWN) return setNote({ text: yours.length ? "all your to-dos show already" : "no to-dos: t makes one" })
      setAll((a) => !a)
    },
  }
}

/** What the bottom line adds about the issues a finished to-do told: who was told now, who had been
 *  told this already (x again after a refusal, DEV-12950), and whose agent's tab is closed, so the
 *  message only waits in its thread (write there to resurrect it). */
export function finishedText(told: { key: string; how: string }[]): string {
  const keys = (how: string[]) => told.filter((t) => how.includes(t.how)).map((t) => t.key)
  const was = (n: number) => (n === 1 ? "was" : "were")
  const reached = keys(["sent", "posted"])
  const already = keys(["already"])
  const stopped = keys(["stopped"])
  return [
    reached.length ? ` · ${reached.join(", ")} ${was(reached.length)} told` : "",
    already.length ? ` · ${already.join(", ")} ${was(already.length)} told already` : "",
    stopped.length ? ` · ${stopped.join(", ")}'s agent ${stopped.length === 1 ? "is" : "are"} stopped: it's in the thread, and writing there resurrects it` : "",
  ].join("")
}
