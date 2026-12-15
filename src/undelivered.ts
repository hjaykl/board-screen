// A message called undelivered that arrived after all (DEV-13936). On DEV-12676 (2026-12-15) the
// reviewer's findings reached the worker's transcript a little after the runner stopped looking: the
// issue had gone to Jacob (review=you, waiting=you) while its agent fixed them, and once the runner saw
// it working it opened a turn too, so the card said "you" and the thread "working".
//
// So a failure once pasted is marked on the issue (label undelivered=<what>, with the failure's own
// write), and taken back when the message shows up late (src/deliver.ts, Undelivered's `late`) or its
// agent starts working: the issue goes to what success would have written. Only while what the failure
// did still stands: once Jacob has moved the issue on, the mark is just dropped.
//
// Pure: labels in, labels out.

import { REVIEW, REVIEW_FIX, STATUS, TURN, TURN_NOTE, UNDELIVERED, UNDELIVEREDS, WAITING, WAITING_LABELS, type Label } from "./labels"

export type What = (typeof UNDELIVEREDS)[number]

type Write = { set: Record<string, string>; unset: Label[] }

/** What taking back a failed delivery of `what` writes, given the issue's labels now (`l`) and when
 *  the agent's turn on it started (`at`). Null with no failure marked. When the failure no longer
 *  stands, only its mark goes:
 *  - findings: the issue came to Jacob's review (review=you, waiting=you). Back to the worker's
 *    round as the success path writes it: In Progress, review.fix, the turn, waiting off.
 *  - a merge error: the worker's fix was given back to Jacob (waiting=you, In Progress). The turn
 *    again, waiting off.
 *  - an approval's note: its turn was taken away. The turn again, marked as the note's (turn.note).
 *  - Jacob's message: its turn was given back (src/runner/messages.ts, giveBack). The turn, unless
 *    one is open, and waiting off. */
export function takeBack(what: string | null, l: (k: Label) => string | null, at: string): Write | null {
  if (what === null) return null
  const drop: Write = { set: {}, unset: [UNDELIVERED] }
  const turn = l(TURN)
  const waiting = l(WAITING) === "you"
  switch (what as What) {
    case "findings":
      if (l(REVIEW) !== "you" || l(STATUS) !== "review" || !waiting) return drop
      return { set: { [STATUS]: "progress", [REVIEW_FIX]: "1", [TURN]: turn ?? at }, unset: [REVIEW, ...WAITING_LABELS, UNDELIVERED] }
    case "merge-error":
      if (l(STATUS) !== "progress" || !waiting) return drop
      return { set: { [TURN]: turn ?? at }, unset: [...WAITING_LABELS, UNDELIVERED] }
    case "note":
      if (turn !== null) return drop
      return { set: { [TURN]: at, [TURN_NOTE]: at }, unset: [UNDELIVERED] }
    case "message":
      return { set: turn === null ? { [TURN]: at } : {}, unset: [...WAITING_LABELS, UNDELIVERED] }
    default:
      return drop
  }
}

/** `set` and `unset` with `back` written over them: what it sets isn't unset. */
export function withBack(set: Record<string, string>, unset: readonly Label[], back: Write | null): Write {
  if (!back) return { set, unset: [...unset] }
  const all = { ...set, ...back.set }
  return { set: all, unset: [...new Set([...unset, ...back.unset])].filter((k) => !(k in all)) }
}
