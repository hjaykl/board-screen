// The message field's keys and its suggestion list. The App's key handler runs before the text
// area's, so it asks `onKey` first while Jacob types: up/down walk the history at the field's top
// and bottom lines, and while a list of @ or / suggestions is open, up/down (ctrl+p/n) choose,
// tab or enter take one (enter sends one already typed in full) and esc closes it.
// The field itself is MessageField: a thread's, and the lead's view's (DEV-149).

import type {
  KeyEvent,
  TextareaRenderable,
} from "@opentui/core"
import {
  useMemo,
  useRef,
  useState,
} from "react"
import {
  accept,
  type FieldContext,
  History,
  lengthNote,
  suggest,
  type Suggestion,
  type Token,
  tokenAt,
} from "../field"
import {
  fit,
  pad,
  t,
} from "./theme"

export type Popup = { items: Suggestion[]; at: number; kind: "@" | "/" }

export function useField(ref: React.RefObject<TextareaRenderable | null>, ctx: FieldContext, history?: History) {
  const hist = useMemo(() => history ?? new History(), [history])
  const [tok, setTok] = useState<Token | null>(null)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(0) // of the text as it would be sent, for the count near the limit
  const closed = useRef<string | null>(null) // the token esc closed, so it stays closed until it changes
  const items = tok ? suggest(tok, ctx) : []
  const popup: Popup | null = tok && items.length ? { items, at: Math.min(at, items.length - 1), kind: tok.kind } : null

  const sync = () => {
    const ta = ref.current
    if (!ta) return
    setLength(ta.plainText.trim().length)
    const next = tokenAt(ta.plainText, indexOf(ta.plainText, ta.cursorOffset))
    const id = next && `${next.start}:${next.kind}${next.query}`
    if (id !== closed.current) closed.current = null
    const shown = next && !closed.current ? next : null
    if (shown?.start !== tok?.start || shown?.query !== tok?.query || shown?.kind !== tok?.kind) setAt(0)
    setTok(shown)
  }

  const set = (text: string, cursor = text.length) => {
    const ta = ref.current!
    ta.setText(text)
    ta.cursorOffset = offsetOf(text, cursor)
  }

  /** True when the key was the field's: the App and the text area leave it alone. */
  const onKey = (key: KeyEvent): boolean => {
    const ta = ref.current
    if (!ta) return false
    const name = key.name
    const up = name === "up" || (key.ctrl && name === "p")
    const down = name === "down" || (key.ctrl && name === "n")
    if (popup) {
      if (up || down) setAt((popup.at + (up ? -1 : 1) + popup.items.length) % popup.items.length)
      else if (name === "return" && !key.shift && !key.meta && complete(ta.plainText, tok!, popup.items[popup.at]!)) {
        // Already typed in full, with nothing to follow it: enter sends it, not a second time (DEV-10160).
        setTok(null)
        return false
      } else if (name === "tab" || (name === "return" && !key.shift && !key.meta)) {
        const r = accept(ta.plainText, tok!, popup.items[popup.at]!)
        set(r.text, r.cursor)
        setTok(null)
      } else if (name === "escape") {
        closed.current = `${tok!.start}:${tok!.kind}${tok!.query}`
        setTok(null)
      } else return false
      key.preventDefault()
      return true
    }
    if (name !== "up" && name !== "down") return false
    // Move within the text first; only at its top (bottom) line does the history take over.
    const before = ta.cursorOffset
    if (name === "up") ta.moveCursorUp()
    else ta.moveCursorDown()
    if (ta.cursorOffset === before) {
      const text = name === "up" ? hist.older(ta.plainText) : hist.newer(ta.plainText)
      if (text !== null) set(text)
    }
    key.preventDefault()
    return true
  }

  return { popup, length, sync, onKey, history: hist, close: () => setTok(null) }
}

/** Whether the token is the suggestion as it is, and the suggestion takes nothing after it (`/review`,
 *  `@DEV-12`, but not `/move`, which wants a status): taking it would change nothing. */
function complete(text: string, tok: Token, s: Suggestion): boolean {
  return text.slice(tok.start, tok.end) === s.insert.trim() && s.label === s.insert.trim()
}

/** The text area counts one cell per newline and per column; this is the offset of a JS index in
 *  plain text (the same for text without wide characters, close enough for a cursor otherwise). */
function offsetOf(text: string, index: number): number {
  let cells = 0
  for (const ch of text.slice(0, index)) cells += ch === "\n" ? 1 : Math.max(1, Bun.stringWidth(ch))
  return cells
}

/** The JS index in the text of a cell offset: the other way round. */
function indexOf(text: string, offset: number): number {
  let cells = 0
  let i = 0
  for (const ch of text) {
    if (cells >= offset) break
    cells += ch === "\n" ? 1 : Math.max(1, Bun.stringWidth(ch))
    i += ch.length
  }
  return i
}

/** The message field under a thread, or the lead's view (DEV-149): four lines, with the @ list over it
 *  while he types and the count under it once the message is near the board's limit. */
export function MessageField(p: {
  field: React.RefObject<TextareaRenderable | null>
  length: number // of what it holds
  onField: () => void
  onSend: () => void
  placeholder: string
  popup: Popup | null
  typing: boolean
  width: number
}) {
  const { typing } = p
  const long = typing ? lengthNote(p.length) : null
  return (
    <>
      {typing && p.popup ? <Suggestions popup={p.popup} width={p.width} /> : null}
      <box flexDirection="row" height={4} flexShrink={0} backgroundColor={typing ? t.field : undefined}>
        <text fg={typing ? t.accent : t.faint} selectable={false} flexShrink={0}>{"▌\n▌\n▌\n▌"}</text>
        <textarea
          ref={p.field}
          flexGrow={1}
          height={4}
          placeholder={p.placeholder}
          placeholderColor={t.dim}
          textColor={t.text}
          focusedBackgroundColor={t.field}
          keyBindings={[
            { name: "return", action: "submit" },
            { name: "return", shift: true, action: "newline" },
            { name: "return", meta: true, action: "newline" },
            { name: "linefeed", action: "newline" },
            { name: "j", ctrl: true, action: "newline" },
          ]}
          onSubmit={p.onSend}
          onContentChange={p.onField}
          onCursorChange={p.onField}
        />
      </box>
      {long ? <text fg={long.over ? t.bad : t.dim} flexShrink={0} selectable={false}>{fit(`  ${long.text}`, p.width - 2)}</text> : null}
    </>
  )
}

export function Suggestions({ popup, width }: { popup: Popup; width: number }) {
  const labelW = Math.min(18, Math.max(...popup.items.map((s) => Bun.stringWidth(s.label))) + 2)
  return (
    <box flexDirection="column" flexShrink={0} backgroundColor={t.selBg} paddingLeft={1}>
      {popup.items.map((s, k) => {
        const on = k === popup.at
        return (
          <text key={s.label} bg={on ? t.field : undefined}>
            <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
            <span fg={on ? t.text : t.dim}>{pad(fit(s.label, labelW - 1), labelW)}</span>
            <span fg={t.dim}>{fit(s.about, width - labelW - 4)}</span>
          </text>
        )
      })}
    </box>
  )
}

/** Takes `sent` out of a field, leaving what he typed after it meanwhile; a field that holds something
 *  else by now (another thread's) is left alone. */
export function emptyField(ta: TextareaRenderable | null, sent: string) {
  if (!ta || !ta.plainText.startsWith(sent)) return
  ta.setText(ta.plainText.slice(sent.length))
  ta.gotoBufferEnd()
}
