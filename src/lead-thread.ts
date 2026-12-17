// The lead's thread (DEV-135, docs/proposals/lead.md "The lead"): one, labelled kind=lead, in a team's
// channel, whose first message is Jacob's focus note, what he is on this week in his own words, which
// the lead weighs everything against. The replies are the lead's answers (author=lead).
//
// Pure: what the thread starts as, the thread read back, and what a focus note may be. The store holds
// it as it holds the projects' roots and makes it when first needed (Store.leadThread); it is never a
// project or an issue. Setting the note is Actions.setFocus. What the lead is told is src/lead.ts's.

import type { MessageView } from "@vercel/board"
import { ago } from "./model"
import {
  FOCUS_AT,
  KIND,
  KINDS,
} from "./labels"

/** The longest focus note: a line or three, not a plan. */
export const FOCUS_MAX = 500

/** What the thread's first message says until Jacob sets a focus note, and once he clears it: the board
 *  takes no empty one. */
export const NO_FOCUS = "(no focus note yet)"

/** The lead's thread: its root, Jacob's focus note (null with none) and when he last set it. */
export type Lead = { id: string; focus: string | null; focusAt: string | null }

/** The root the thread starts as, and the idempotency key it is posted with, so the screen, a shell and
 *  the runner needing it at once make one. The same text and labels whoever makes it, since the board
 *  keeps a key for the write that first used it; the channel is in the key for the same reason. */
export const leadRoot = (channel: string) => ({ text: NO_FOCUS, labels: { [KIND]: KINDS.lead }, key: `lead-${channel}` })

/** The lead's thread a root is, or null: another kind's, or deleted. */
export function toLead(m: MessageView): Lead | null {
  if (m.re !== null || m.deleted || m.labels?.[KIND] !== KINDS.lead) return null
  const focus = m.text.trim()
  return focus && focus !== NO_FOCUS ? { id: m.id, focus, focusAt: m.labels[FOCUS_AT] ?? null } : { id: m.id, focus: null, focusAt: null }
}

/** Why a focus note isn't taken as typed; null when it is. */
export function badFocus(note: string): string | null {
  if (!note.trim()) return "a focus note needs some words (issue focus --clear takes it off)"
  const n = note.trim().length
  return n > FOCUS_MAX ? `a focus note is at most ${FOCUS_MAX} characters, and this is ${n}` : null
}

/** How old the focus note is: `3d`; null with none, or when the board doesn't say. */
export const focusAge = (l: Pick<Lead, "focus" | "focusAt"> | null, now = Date.now()): string | null => (l?.focus && l.focusAt ? ago(l.focusAt, now) : null)
