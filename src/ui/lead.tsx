// The lead's view (DEV-16997, step 8 of docs/proposals/lead.md, its drawing under "The lead"): Jacob's
// focus note at the top, with how old it is, then the lead's thread, newest last, drawn as a thread's
// messages are: its answers, and what he wrote to it (DEV-149), with the lead's live steps under them
// while it is at it, and the message field at the bottom, as a thread has. `L` opens it from anywhere.
// Its state is src/ui/use-lead.ts's; what its run and note say is src/lead-run.ts's.

import type {
  ScrollBoxRenderable,
  TextareaRenderable,
} from "@opentui/core"
import { LEAD_TRIES } from "../lead"
import {
  failedLine,
  focusOld,
  type LeadRun,
} from "../lead-run"
import {
  focusAge,
  type Lead,
} from "../lead-thread"
import {
  ago,
  type Reply,
} from "../model"
import type { Live } from "../watch"
import {
  MessageField,
  type Popup,
} from "./field"
import {
  BOLD,
  fit,
  pad,
  t,
  wrap,
} from "./theme"
import {
  Message,
  Steps,
} from "./thread"

/** `Focus  ` before the note, and the room its continuation lines are indented by. */
const LABEL = "Focus  "

/** The focus note on at most `lines` lines of `w` cells, its own line breaks kept, the last line cut
 *  with an ellipsis when there is more. */
export function noteLines(note: string, w: number, lines: number): string[] {
  const all = note.split("\n").flatMap((l) => (l.trim() ? wrap(l, w, Number.MAX_SAFE_INTEGER).split("\n") : []))
  if (all.length <= lines) return all
  return [...all.slice(0, lines - 1), fit(`${all[lines - 1]!} ${all.slice(lines).join(" ")}`, w)]
}

export function LeadView(p: {
  field: React.RefObject<TextareaRenderable | null>
  frame: number
  height: number
  lead: Lead | null
  length: number // of what the field holds
  live: Live | null
  msgAt: number | null
  now?: number
  onField: () => void
  onSend: () => void
  popup: Popup | null
  replies: Reply[] | null
  run: LeadRun
  scroll: React.RefObject<ScrollBoxRenderable | null>
  typing: boolean
  width: number
  /** Under what he wrote with no answer yet (src/lead-run.ts writtenLine). */
  written: { text: string; bad: boolean } | null
}) {
  const now = p.now ?? Date.now()
  const w = p.width - 2
  const age = focusAge(p.lead, now)
  const tail = age ? `  ${age} · e` : "  e"
  // A long note keeps a few lines, so the answers keep the rest of the view.
  const most = Math.max(1, Math.min(6, Math.floor(p.height / 4)))
  const lines = p.lead?.focus ? noteLines(p.lead.focus, w - LABEL.length - tail.length, most) : []
  const replies = p.replies ?? []
  const { run, live } = p
  return (
    <box flexDirection="column" flexGrow={1}>
      {lines.length ? (
        <box flexDirection="column" flexShrink={0}>
          {lines.map((l, k) => (
            <text key={k} height={1}>
              <span fg={t.text} attributes={BOLD}>{k === 0 ? LABEL : pad("", LABEL.length)}</span>
              <span fg={t.text}>{k === 0 ? pad(l, w - LABEL.length - tail.length) : l}</span>
              {/* Over a week old, its age is in his colour: what he is on this week is a week's. */}
              {k === 0 ? <span fg={focusOld(p.lead!.focusAt, now) ? t.you : t.dim}>{tail}</span> : null}
            </text>
          ))}
        </box>
      ) : (
        <text height={1} flexShrink={0}>
          <span fg={t.text} attributes={BOLD}>{LABEL}</span>
          <span fg={t.dim}>{fit("No focus note yet · e writes one", w - LABEL.length)}</span>
        </text>
      )}
      <box height={1} flexShrink={0} />
      <scrollbox ref={p.scroll} flexGrow={1} stickyScroll stickyStart="bottom">
        {p.replies === null ? <text fg={t.dim}>Reading the lead's thread…</text> : null}
        {p.replies !== null && !replies.length && run.state !== "working" ? (
          <box paddingBottom={1}>
            <text fg={t.dim}>{fit("No answers yet · u asks the lead what's next · i writes to it", w)}</text>
          </box>
        ) : null}
        {replies.map((r, k) => (
          <Message agent={r.agent} at={r.at} id={r.id} key={r.id} on={p.msgAt === k} text={r.text} who={r.who} />
        ))}
        {p.written ? (
          <box paddingBottom={1}>
            <text fg={p.written.bad ? t.bad : t.dim}>{fit(p.written.text, w)}</text>
          </box>
        ) : run.state === "failed" ? (
          <box paddingBottom={1}>
            <text fg={t.bad}>{fit(failedLine(run.runs, LEAD_TRIES), w)}</text>
          </box>
        ) : null}
        {run.state === "working" && live?.state === "blocked" ? (
          <box paddingLeft={2} paddingBottom={1}>
            <text fg={t.you}>{fit(`⚠ the lead waits in its tab: ${live.msg ?? "a question"}`, w - 2)}</text>
          </box>
        ) : run.state === "working" ? (
          <Steps live={live ?? { row: null, state: "working", msg: null, since: now, steps: [] }} frame={p.frame} width={p.width} what={`the lead is working · ${ago(run.since, now)}`} />
        ) : null}
      </scrollbox>
      <MessageField field={p.field} length={p.length} onField={p.onField} onSend={p.onSend} placeholder="Write to the lead…  (i)" popup={p.popup} typing={p.typing} width={p.width} />
    </box>
  )
}
