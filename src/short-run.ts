// A short run's rules (DEV-16994), pure: one agent's short turn in a tab of its own, whose pane and
// failures are labels on a thread's root. The project keeper's runs are these (src/runner/short-run.ts
// follows them, src/runner/keeper.ts starts them); the lead's will be too (DEV-135,
// docs/proposals/lead.md, step 4).

import { TURN_ENDS_AFTER_GONE } from "./turns"

/** Whether the run labelled on a root still writes: its pane is listed, or it opened so lately that
 *  Rex may not list it yet (the agents were listed before it opened), as a turn's pane missing that
 *  long isn't over yet (judge). `opened`: when its pane's label was written (keeper.opened); else its
 *  run's start (keeper.at), for one started before there was that label. Counted from the run's
 *  start, a start slower than the grace (the thread read, the wait for other tabs, the spawn) was
 *  called gone as it opened (DEV-14132). */
export function runWrites(block: string | null, opened: string | null, listed: (block: string) => boolean, now = Date.now()): boolean {
  if (!block) return false
  return listed(block) || now - Date.parse(opened ?? "") <= TURN_ENDS_AFTER_GONE
}

/** The label of the runs in a row that posted nothing (keeper.failed) as a count: 0 when it's missing
 *  or broken. */
export const runsFailed = (label: string | null) => Math.max(0, Number.parseInt(label ?? "", 10) || 0)
