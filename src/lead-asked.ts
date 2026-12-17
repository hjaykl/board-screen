// Writing to the lead (DEV-149, step 10 of docs/proposals/lead.md): Jacob argues a point or asks
// something in the lead's thread ("why not the to-dos first?"), and the lead answers it there, in a run
// of its own with the thread's last messages in its brief.
//
// Pure: which of his messages have no answer yet, and whether a run is due for them. Both are told from
// the thread and the root's labels alone, so a runner that restarts between his message and its run
// still answers it:
//
// - **Answered** is up to the newest `answers` label on the lead's replies: each answer carries the id
//   of his newest message its run's brief had (lead.asked, written with the run's pane once its tab
//   opened: a start that never got a tab leaves his message due). Ids, not
//   times: his message's time is the board's clock, a run's start the runner's.
// - **Due:** a message of his newer than both that and lead.asked (the last run's, answered or not),
//   with no run at it. So one run at a time; what he writes while it runs gets one run after it, with
//   everything since; and a run that ended without an answer isn't run again by itself (he is told in
//   the view, and `u` or his next message brings it back, with what he wrote).
//
// The runner acts on it (src/runner/lead.ts), the brief says it (src/lead.ts), the view draws it
// (src/ui/lead.tsx). Morning runs (DEV-145) aren't asked and answer none of it.

import {
  fromJacob,
  type Reply,
} from "./model"
import { ANSWERS } from "./labels"

/** How many of the thread's last messages a run's brief has, his and the lead's, beside all that he
 *  wrote with no answer yet. */
export const THREAD_MAX = 10

const idOf = (id: string | null | undefined) => Number(id ?? "") || 0

/** Whether a reply in the lead's thread is Jacob's: everything there without an author is his. */
const his = fromJacob

/** The id of his newest message an answer of the lead's was given for; 0 when none was. */
export function answeredUpTo(replies: Reply[]): number {
  return replies.reduce((n, r) => (r.who === "lead" ? Math.max(n, idOf(r.labels?.[ANSWERS])) : n), 0)
}

/** His messages that have no answer yet, oldest first. */
export function unanswered(replies: Reply[]): Reply[] {
  const upTo = answeredUpTo(replies)
  return replies.filter((r) => his(r) && idOf(r.id) > upTo)
}

/** What a run asked for now answers (lead.asked): the id of his newest message with no answer, or null
 *  when there is none. */
export function askedOf(replies: Reply[]): string | null {
  return unanswered(replies).at(-1)?.id ?? null
}

/** Whether a run is due for what he wrote: a message of his newer than the last run's lead.asked
 *  (`asked`) and than what was answered, with no run at it or being started (`writing`). */
export function answerDue(o: { replies: Reply[]; asked: string | null; writing: boolean }): boolean {
  if (o.writing) return false
  const newest = unanswered(o.replies).at(-1)
  return !!newest && idOf(newest.id) > idOf(o.asked)
}

/** A message of the thread as the brief has it: who wrote it, when, and whether it is his with no answer. */
export type Said = { at: string; who: "jacob" | "lead"; text: string; open: boolean }

/** The thread as a run asked at `asked` reads it, oldest first: the last THREAD_MAX messages, or more to
 *  hold all that he wrote with no answer. His newer than `asked` are left out, for the next run (null
 *  `asked`: all he wrote with no answer). `left`: how many earlier ones it left out. */
export function thread(replies: Reply[], asked: string | null): { lines: Said[]; left: number } {
  const upTo = answeredUpTo(replies)
  const cap = Math.max(upTo, idOf(asked))
  const open = (r: Reply) => his(r) && idOf(r.id) > upTo
  const kept = replies.filter((r) => r.who === "lead" || (his(r) && idOf(r.id) <= cap))
  const first = kept.findIndex(open)
  const take = first < 0 ? THREAD_MAX : Math.max(THREAD_MAX, kept.length - first)
  const lines = kept.slice(-take).map((r) => ({ at: r.at, who: his(r) ? ("jacob" as const) : ("lead" as const), text: r.text, open: open(r) }))
  return { lines, left: kept.length - lines.length }
}
