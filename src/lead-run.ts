// What the lead's view says of its run and of Jacob's focus note (DEV-16997, step 8 of
// docs/proposals/lead.md): whether the lead is at it, whether its last run ended with nothing posted, and
// whether the note is old enough to say so in his colour.
//
// Pure: it reads the labels the runner writes on the lead's root (src/runner/lead.ts, a short run's,
// src/runner/short-run.ts), and its thread for what Jacob wrote with no answer yet (DEV-149,
// src/lead-asked.ts). The screen (src/ui/lead.tsx) draws what it says.

import {
  answerDue,
  unanswered,
} from "./lead-asked"
import type { Reply } from "./model"
import {
  runsFailed,
  runWrites,
} from "./short-run"

/** A note older than this is shown in Jacob's colour: what he is on this week is a week's. */
export const FOCUS_OLD = 7 * 86_400_000

/** Whether a focus note set at `focusAt` is over a week old; false with none, or when the board doesn't
 *  say when. */
export const focusOld = (focusAt: string | null, now = Date.now()): boolean => !!focusAt && now - Date.parse(focusAt) > FOCUS_OLD

/** The lead's run labels as the root holds them (lead.at, lead.block, lead.opened, lead.failed). */
export type LeadLabels = { at: string | null; block: string | null; opened: string | null; failed: string | null }

/** The lead's run as its view shows it: at it since its run's start, its last runs posting nothing (how
 *  many in a row, the last one started at `at`), or neither. */
export type LeadRun = { state: "working"; since: string } | { state: "failed"; runs: number; at: string | null } | { state: "idle" }

/** The run from its labels: at it while its pane writes (runWrites, as `u` refuses a second run then);
 *  else failed while the runs in a row that posted nothing aren't 0, which a run that posts clears. */
export function leadRun(l: LeadLabels, listed: (block: string) => boolean, now = Date.now()): LeadRun {
  if (runWrites(l.block, l.opened ?? l.at, listed, now)) return { state: "working", since: l.at ?? new Date(now).toISOString() }
  const runs = runsFailed(l.failed)
  return runs ? { state: "failed", runs, at: l.at } : { state: "idle" }
}

/** The line under the answers for a run that posted nothing: the runner said why on the top line, as it
 *  does for any run of its own; this says what's left to do. */
export function failedLine(runs: number, tries: number): string {
  const many = runs > 1 ? `its last ${runs} runs ended` : "its last run ended"
  return `✕ ${many} without an answer${runs >= tries ? ", so it runs again only when you ask" : ""} · u asks again`
}

/** The line under what Jacob wrote that has no answer yet (DEV-149): none while the lead is at it (its
 *  steps show) or when all he wrote is answered; waiting while the run for it is due but not started
 *  (the runner starts it at its next look, or when it is running again); else the run for it ended
 *  without answering, and nothing starts another by itself, so he is told what does. */
export function writtenLine(o: { replies: Reply[]; asked: string | null; run: LeadRun }): { text: string; bad: boolean } | null {
  if (o.run.state === "working" || !unanswered(o.replies).length) return null
  if (answerDue({ replies: o.replies, asked: o.asked, writing: false })) return { text: "◌ the lead answers once the runner starts it", bad: false }
  return { text: "✕ the lead didn't answer you · u asks again, with what you wrote", bad: true }
}
