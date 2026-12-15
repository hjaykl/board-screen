// Messages called undelivered that arrive after all (DEV-13936; src/undelivered.ts has the rule). A
// failure once pasted marks the issue (label undelivered) in the failure's own write; this watches the
// agent's transcript a while longer and, if the message shows up, takes the failure back. The mark is
// what survives a restart: the next look that sees the agent working takes it back as well (turns()).

import { Undelivered } from "../deliver"
import type { Issue } from "../model"
import { takeBack, type What } from "../undelivered"
import { whyOf } from "../writes"
import type { Ctx } from "./context"
import { AUTHOR, UNDELIVERED } from "../labels"

const WORDS: Record<What, string> = { findings: "findings", note: "approval note", "merge-error": "merge error", message: "message from you" }

/** The label a failed delivery of `what` adds to the failure's write: only once it was pasted, since
 *  only then can it still arrive. */
export const marked = (err: unknown, what: What): Record<string, string> => (err instanceof Undelivered && err.pasted ? { [UNDELIVERED]: what } : {})

/** Watches a delivery of `what` called failed once pasted: if it shows up in the agent's transcript
 *  after all, the failure is taken back (arrivedLate). `key` keys the note a late message gets. */
export function watchLate(c: Ctx, issue: Issue, what: What, err: unknown, key: string) {
  if (!(err instanceof Undelivered) || !err.pasted) return
  void err.late
    .then((ok) => (ok ? arrivedLate(c, issue, what, key) : undefined))
    .catch((e) => c.fail(`${issue.key}'s ${WORDS[what]} reached its agent after all, but the board wasn't told: ${whyOf(e)}`))
}

/** The delivery of `what` that was called failed showed up in the agent's transcript: what the
 *  failure did is undone, while it still stands (takeBack), and logged. Jacob's message also gets a
 *  short note, since the thread told him to send it again; the runner's own failures said nothing
 *  there, so nothing more is posted for them. */
async function arrivedLate(c: Ctx, issue: Issue, what: What, key: string) {
  const back = c.store.labelOf(issue.id, UNDELIVERED) === what ? takeBack(what, (k) => c.store.labelOf(issue.id, k), new Date().toISOString()) : null
  if (back) await c.label(issue.id, back.set, back.unset)
  const undone = !!back && (Object.keys(back.set).length > 0 || back.unset.length > 1) // more than the mark
  c.log(`${issue.key}'s ${WORDS[what]} reached its agent after all${undone ? "" : " (the issue had moved on, so nothing changed)"}`)
  if (what === "message") await c.note(issue, "Your message reached the agent after all, a little late: no need to send it again.", { [AUTHOR]: "runner" }, key)
}
