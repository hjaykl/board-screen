// A message called undelivered that arrived after all (DEV-13936). On DEV-12676 (2026-12-15) the
// reviewer's findings reached the worker's transcript a little after the runner stopped looking: the
// issue had gone to Jacob (review=you, waiting=you) while its agent fixed them, and once the runner saw
// it working it opened a turn too, so the card said "you" and the thread "working".
//
// So a failed delivery marks the issue (label undelivered, its Mark) in the failure's own write, and
// the failure is taken back when the message shows up late (src/deliver.ts, Undelivered's `late`) or
// its agent starts working: the issue goes to what success would have written. Only while what the
// failure did still stands: once Jacob has moved the issue on, the mark is just dropped. One never
// pasted can't arrive (`unpasted`): its agent working is on something else, but a turn open is no
// longer Jacob's move, so that only takes waiting=you away.
//
// Pure: labels in, labels out.

import { BACK, REVIEW, REVIEW_FIX, REX_BLOCK, SENT_UPTO, STATUS, TURN, TURN_NOTE, UNDELIVERED, UNDELIVEREDS, WAITING, WAITING_LABELS, type Label } from "./labels"

export type What = (typeof UNDELIVEREDS)[number]

/** What the label undelivered says: what was pasted and called undelivered, the turn its delivery
 *  opened (`at`, what success would have left as turn.at), and for Jacob's message the board ID of his
 *  reply (`upto`, what success writes as sent.upto). Written `what@at[@upto]`, or `unpasted`. The turn
 *  in it tells one failure from the next: a watch of an earlier send never takes back a resend's. */
export type Mark = { what: What; at: string; upto?: string } | { what: "unpasted" }

export const markText = (m: Mark): string => (m.what === "unpasted" ? m.what : [m.what, m.at, ...(m.upto ? [m.upto] : [])].join("@"))

export function parseMark(v: string | null): Mark | null {
  if (!v) return null
  if (v === "unpasted") return { what: "unpasted" }
  const [what, at, upto] = v.split("@")
  if (!(UNDELIVEREDS as readonly string[]).includes(what!) || !at) return { what: "unpasted" } // unreadable: at least not both
  return { what: what as What, at, ...(upto ? { upto } : {}) }
}

type Write = { set: Record<string, string>; unset: Label[] }

/** How long after its delivery a pasted message may still arrive (ms): Undelivered's watch lasts
 *  this long (src/deliver.ts), and an agent starting work later is taken to be on something else. */
export const LATE = 10 * 60_000

/** What an agent starting work (a turn opening at `at`) takes back of a failure marked `mark`. Within
 *  LATE of its delivery it is taken to be working on it; later, the mark is stale and the start only
 *  takes waiting=you away, as for one never pasted, so a stale note's mark never claims Jacob's Hunk
 *  notes, say, as the note's answer. `delivered` when the start is the agent answering Jacob's message
 *  or a reviewer's note: not a request for changes, so an issue in his review stays there, as when
 *  the message arrived in time (review 2: the turn's start moved it to In Progress). */
export function onStart(mark: Mark | null, l: (k: Label) => string | null, at: string): { back: Write | null; delivered: boolean } {
  const fresh = mark && mark.what !== "unpasted" && Date.parse(at) - Date.parse(mark.at) <= LATE ? mark : null
  const m: Mark | null = mark && !fresh ? { what: "unpasted" } : mark
  const back = takeBack(m, l, at)
  return { back, delivered: !!back && (m?.what === "note" || m?.what === "message") && TURN in back.set }
}

/** What taking back a failed delivery writes, given the issue's labels now (`l`) and the time its
 *  turn opens at (`at`: the delivery's own turn for a late arrival, so a turn the agent has since
 *  ended can close; when the runner saw it start, for a turn opening). Null with no mark. When the
 *  failure no longer stands, only the mark goes:
 *  - findings: the issue came to Jacob's review (review=you, waiting=you). Back to the worker's
 *    round as the success path writes it: In Progress, review.fix, the turn, waiting off.
 *  - a merge error: the worker's fix was given back to Jacob (waiting=you, In Progress). The turn
 *    again, waiting off.
 *  - an approval's note: its turn was taken away. The turn again, marked as the note's (turn.note),
 *    while the issue is in review with its agent still there.
 *  - Jacob's message: its turn was given back (src/runner/messages.ts, giveBack). The turn, unless
 *    one is open, sent.upto, and waiting off; while its agent is there and the issue isn't Done
 *    (unless he wrote to it Done: back).
 *  - unpasted: waiting off. */
export function takeBack(mark: Mark | null, l: (k: Label) => string | null, at: string): Write | null {
  if (mark === null) return null
  const drop: Write = { set: {}, unset: [UNDELIVERED] }
  const turn = l(TURN)
  const waiting = l(WAITING) === "you"
  const there = l(REX_BLOCK) !== null
  switch (mark.what) {
    case "unpasted":
      return { set: {}, unset: [...WAITING_LABELS, UNDELIVERED] }
    case "findings":
      if (l(REVIEW) !== "you" || l(STATUS) !== "review" || !waiting) return drop
      return { set: { [STATUS]: "progress", [REVIEW_FIX]: "1", [TURN]: turn ?? at }, unset: [REVIEW, ...WAITING_LABELS, UNDELIVERED] }
    case "merge-error":
      if (l(STATUS) !== "progress" || !waiting) return drop
      return { set: { [TURN]: turn ?? at }, unset: [...WAITING_LABELS, UNDELIVERED] }
    case "note":
      if (turn !== null || !there || l(STATUS) !== "review") return drop
      return { set: { [TURN]: at, [TURN_NOTE]: at }, unset: [UNDELIVERED] }
    case "message":
      if (!there || l(STATUS) === "canceled" || (l(STATUS) === "done" && l(BACK) === null)) return drop
      return { set: { ...(turn === null ? { [TURN]: at } : {}), ...(later(mark.upto, l(SENT_UPTO)) ? { [SENT_UPTO]: mark.upto! } : {}) }, unset: [...WAITING_LABELS, UNDELIVERED] }
  }
}

/** Whether reply `upto` is past `sent` (board IDs grow): sent.upto never goes back, so a mark left
 *  from before a resurrect told the agent more doesn't make it tell it again (review 2). */
const later = (upto: string | undefined, sent: string | null) => !!upto && (sent === null || Number(upto) > Number(sent))

/** `set` and `unset` with `back` written over them: what it sets isn't unset. */
export function withBack(set: Record<string, string>, unset: readonly Label[], back: Write | null): Write {
  if (!back) return { set, unset: [...unset] }
  const all = { ...set, ...back.set }
  return { set: all, unset: [...new Set([...unset, ...back.unset])].filter((k) => !(k in all)) }
}
