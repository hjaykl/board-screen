// The lead's view (DEV-16997), out of the App: its thread's messages and the one { } has focused, its
// scroll, its run, and what `u`, `e` and its message field (`i`, DEV-149) do there; and the morning
// brief's line on Home (DEV-145), which goes once the view has been open with it there. The rules are
// src/lead-run.ts's; asking the lead, writing to it and setting the focus note are Actions'
// (src/actions.ts), as `issue lead` and `issue focus` call them.

import type {
  ScrollBoxRenderable,
  TextareaRenderable,
} from "@opentui/core"
import {
  useEffect,
  useRef,
  useState,
} from "react"
import type { Actions } from "../actions"
import {
  type History,
  SCREEN_COMMANDS,
} from "../field"
import {
  LEAD_ASKED,
  LEAD_AT,
  LEAD_BLOCK,
  LEAD_FAILED,
  LEAD_MORNING,
  LEAD_OPENED,
  SEEN,
} from "../labels"
import { morningLine } from "../lead-morning"
import {
  leadRun,
  writtenLine,
} from "../lead-run"
import type { Issue } from "../model"
import { localClock } from "../morning"
import type { Store } from "../store"
import type { Watcher } from "../watch"
import { MSG } from "./copy"
import {
  emptyField,
  useField,
} from "./field"
import type { Note } from "./home"

/** The lead's view's state and keys. `edit`: the text written in $EDITOR, from what it starts with;
 *  null when it couldn't be opened. `open`: the view is on screen, so its thread is read from the board
 *  then, not at the screen's start. `history`, `issues` and `profiles`: its message field's, as a
 *  thread's (↑ for what he sent, @ an issue); the screen's / commands are a thread's, so none here. */
export function useLead(o: {
  actions: Actions
  edit: (text: string) => Promise<string | null>
  history: History
  issues: Issue[]
  open: boolean
  profiles: string[]
  setNote: (n: Note | null) => void
  store: Store
  watcher: Watcher
}) {
  const { actions, store, watcher, setNote } = o
  const lead = store.lead()
  const label = (k: Parameters<Store["labelOf"]>[1]) => (lead ? store.labelOf(lead.id, k) : null)
  // The thread is read at the screen's start only when a morning brief ran today, for Home's line.
  const now = Date.now()
  const morningAt = label(LEAD_MORNING)
  const today = !!morningAt && localClock(Date.parse(morningAt)).day === localClock(now).day
  const held = lead && (o.open || today) ? store.replies(lead.id) : null
  const replies = !lead ? [] : o.open ? held : null
  const morning = today && held ? morningLine({ replies: held, seen: label(SEEN), now }) : null
  // Seen once the lead's view is open with it there, opened then or arriving while it was.
  const seenId = o.open ? morning?.id : undefined
  useEffect(() => {
    if (seenId) void actions.seenLead()
  }, [seenId, actions])
  // Its messages, his and its own, oldest first: the root is the focus note, which { } doesn't walk.
  const messages = (replies ?? []).map((r) => ({ id: r.id, text: r.text }))
  const [msgAt, setMsgAt] = useState<number | null>(null)
  const msgFocus = msgAt !== null && msgAt < messages.length ? msgAt : null
  const scroll = useRef<ScrollBoxRenderable>(null)
  // A note the board refused (too long, empty), so the next `e` opens what he wrote rather than losing it.
  const draft = useRef<string | null>(null)
  const run = leadRun({ at: label(LEAD_AT), block: label(LEAD_BLOCK), opened: label(LEAD_OPENED), failed: label(LEAD_FAILED) }, watcher.listed)
  const live = run.state === "working" ? watcher.leadLive() : null
  const written = replies ? writtenLine({ replies, asked: label(LEAD_ASKED), run }) : null
  const field = useRef<TextareaRenderable>(null)
  const msg = useField(field, { issues: o.issues, profiles: o.profiles, issue: null, harness: null, hide: SCREEN_COMMANDS.map((c) => c.name) }, o.history)
  const sending = useRef(false)

  return {
    lead,
    replies,
    /** The morning brief's line for Home, until he opens the lead's view or the day ends. */
    morning,
    messages,
    msgFocus,
    scroll,
    run,
    live,
    /** Under what he wrote with no answer yet: the run for it is coming, or ended without one. */
    written,
    /** Its message field (`i`, DEV-149): its text area and what @ and ↑ do there. */
    field,
    msg,
    /** enter in its field: what he wrote is posted in the lead's thread, where the lead answers it. What
     *  the board refused stays in the field. */
    send: async () => {
      const raw = field.current?.plainText ?? ""
      if (!raw.trim() || sending.current) return
      msg.history.add(raw) // now, so ↑ has it even if the board refuses it
      sending.current = true
      setNote({ text: "sending" })
      const r = await actions.writeLead(raw).finally(() => (sending.current = false))
      if ("refused" in r) return setNote({ text: `not sent to the lead: ${r.refused}`, bad: true })
      emptyField(field.current, raw)
      setNote({ text: r.text })
    },
    /** u: the lead says what's next now, unless it is at it already. */
    ask: () => {
      const r = actions.lead()
      setNote("refused" in r ? { text: r.refused, bad: true } : { text: r.text })
    },
    /** e: the focus note in $EDITOR; saved changed, it is set as `issue focus` sets it. */
    editFocus: async () => {
      const had = lead?.focus ?? ""
      const written = await o.edit(draft.current ?? had)
      if (written === null) return
      if (written.trim() === had.trim()) {
        draft.current = null
        return setNote({ text: had ? "your focus note is as it was" : "no focus note written" })
      }
      const r = await actions.setFocus(written)
      if ("refused" in r) {
        draft.current = written.trim() ? written : null
        return setNote({ text: `${r.refused} · e opens what you wrote`, bad: true })
      }
      draft.current = null
      setNote({ text: r.text })
    },
    /** { }: the previous or next message, scrolled into view. */
    stepMessage: (dir: 1 | -1) => {
      if (!messages.length) return setNote({ text: "nothing here yet · u asks the lead what's next, i writes to it" })
      const at = Math.max(0, Math.min(messages.length - 1, msgFocus === null ? (dir < 0 ? messages.length - 1 : 0) : msgFocus + dir))
      setMsgAt(at)
      scroll.current?.scrollChildIntoView(MSG + messages[at]!.id)
    },
    dropMessage: () => setMsgAt(null),
  }
}
