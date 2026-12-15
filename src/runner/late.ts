// Messages called undelivered that arrive after all (DEV-13936; src/undelivered.ts has the rule). A
// failed delivery marks the issue (label undelivered) in the failure's own write; one that was pasted
// is watched for in the agent's transcript a while longer and, if it shows up, the failure is taken
// back. The mark is what survives a restart: the next look that sees the agent working takes it back
// as well (turns(), which is usually first: it looks every second, the watch every 5 s). Either way
// it is logged, and Jacob's message gets a note (tookBack).

import { Undelivered } from "../deliver"
import type { Issue } from "../model"
import { markText, parseMark, takeBack, undoes, type Mark, type What } from "../undelivered"
import { whyOf } from "../writes"
import type { Ctx } from "./context"
import { AUTHOR, UNDELIVERED, labelText } from "../labels"

const WORDS: Record<What, string> = { findings: "findings", note: "approval note", "merge-error": "merge error", message: "message from you" }

/** The label a failed delivery of `what` adds to the failure's write. Pasted, it may still arrive:
 *  the mark says what, the turn its delivery opened (`at`), when it was called failed (now), and for
 *  Jacob's message `upto`, his reply's ID. Never pasted (or failed some other way), it can't:
 *  `unpasted`. */
export function marked(err: unknown, what: What, at: string, upto?: string): Record<string, string> {
  const pasted = err instanceof Undelivered && err.pasted
  return { [UNDELIVERED]: labelText(markText(pasted ? { what, at, failed: new Date().toISOString(), ...(upto ? { upto } : {}) } : { what: "unpasted" })) }
}

/** Watches a delivery called failed once pasted, marked `mark` (marked's labels): if it shows up in
 *  the agent's transcript after all, the failure is taken back (arrivedLate). */
export function watchLate(c: Ctx, issue: Issue, err: unknown, mark: Record<string, string>) {
  const m = mark[UNDELIVERED] ?? null
  const what = parseMark(m)?.what
  if (!(err instanceof Undelivered) || !err.pasted || !m || !what || what === "unpasted") return
  void err.late
    .then((ok) => (ok ? arrivedLate(c, issue, m) : undefined))
    .catch((e) => c.fail(`${issue.key}'s ${WORDS[what]} reached its agent after all, but the board wasn't told: ${whyOf(e)}`))
}

/** The delivery marked `mark` showed up in the agent's transcript after all: what the failure did is
 *  undone, its turn dated when its delivery opened it (so a turn the agent ended meanwhile closes),
 *  while it still stands (takeBack). Only while the issue still has this mark: once a turn opening
 *  took it back (turns(), which said so), or a later send took it off (a resend of the same words
 *  included), this watch has nothing to do. */
async function arrivedLate(c: Ctx, issue: Issue, mark: string) {
  const m = parseMark(mark)
  if (!m || m.what === "unpasted" || c.store.labelOf(issue.id, UNDELIVERED) !== mark) return
  const back = takeBack(m, (k) => c.store.labelOf(issue.id, k), m.at)!
  await c.label(issue.id, back.set, back.unset)
  if (undoes(back)) await tookBack(c, issue, m, "it showed up in its conversation")
  else c.log(`${issue.key}'s ${WORDS[m.what]} reached its agent after all (the issue had moved on, so nothing changed)`)
}

/** A failed delivery was taken back (`how`: the watch saw it arrive, or its agent started work on
 *  it): logged, and for Jacob's message a note, since the thread told him to send it again. Keyed by
 *  the delivery's turn, so the watch confirming it after a turn's opening took it back posts nothing
 *  more. The runner's own failures said nothing in the thread, so nothing more is posted for them. */
export async function tookBack(c: Ctx, issue: Issue, m: Exclude<Mark, { what: "unpasted" }>, how: string) {
  c.log(`${issue.key}'s ${WORDS[m.what]} reached its agent after all (${how}): the failure is taken back`)
  if (m.what === "message") await c.note(issue, "Your message reached the agent after all, a little late: no need to send it again.", { [AUTHOR]: "runner" }, `late:${issue.id}:${m.at}`)
}
