// Messages called undelivered that arrive after all (DEV-13936; src/undelivered.ts has the rule). A
// failed delivery marks the issue (label undelivered) in the failure's own write; one that was pasted
// is watched for in the agent's transcript a while longer and, if it shows up, the failure is taken
// back. The mark is what survives a restart: the next look that sees the agent working takes it back
// as well (turns()).

import { Undelivered } from "../deliver"
import type { Issue } from "../model"
import { markText, parseMark, takeBack, type What } from "../undelivered"
import { whyOf } from "../writes"
import type { Ctx } from "./context"
import { AUTHOR, UNDELIVERED, labelText } from "../labels"

const WORDS: Record<What, string> = { findings: "findings", note: "approval note", "merge-error": "merge error", message: "message from you" }

/** The label a failed delivery of `what` adds to the failure's write. Pasted, it may still arrive:
 *  the mark says what, and the turn its delivery opened (`at`; for Jacob's message `upto`, his reply's
 *  ID). Never pasted (or failed some other way), it can't: `unpasted`. */
export function marked(err: unknown, what: What, at: string, upto?: string): Record<string, string> {
  const pasted = err instanceof Undelivered && err.pasted
  return { [UNDELIVERED]: labelText(markText(pasted ? { what, at, ...(upto ? { upto } : {}) } : { what: "unpasted" })) }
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
 *  while it still stands (takeBack), and logged. Only while the issue still has this mark: a later
 *  send (a resend of the same words included) or a turn opened since took it off, and this watch is
 *  stale. Jacob's message, when taken back, also gets a short note, since the thread told him to send
 *  it again; the runner's own failures said nothing there, so nothing more is posted for them. */
async function arrivedLate(c: Ctx, issue: Issue, mark: string) {
  const m = parseMark(mark)
  if (!m || m.what === "unpasted") return
  const stale = c.store.labelOf(issue.id, UNDELIVERED) !== mark
  const back = stale ? null : takeBack(m, (k) => c.store.labelOf(issue.id, k), m.at)
  if (back) await c.label(issue.id, back.set, back.unset)
  const undone = !!back && (Object.keys(back.set).length > 0 || back.unset.length > 1) // more than the mark
  c.log(`${issue.key}'s ${WORDS[m.what]} reached its agent after all${undone ? "" : stale ? " (superseded since, so nothing changed)" : " (the issue had moved on, so nothing changed)"}`)
  if (m.what === "message" && undone) await c.note(issue, "Your message reached the agent after all, a little late: no need to send it again.", { [AUTHOR]: "runner" }, `late:${issue.id}:${m.at}`)
}
