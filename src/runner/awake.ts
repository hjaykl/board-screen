// Keeping the Mac awake while agents work (DEV-16805; the config's keepAwake, off unless it says): on
// every look, while any issue's agent or reviewer is at work, the runner holds `caffeinate -i`
// (src/awake.ts), and lets go once the last one finishes. At work: its pane says it's working, or a
// worker's turn is open (turn.at), or it is being started. Only in memory: a restarted runner takes
// it up again on its first look, and caffeinate ends with the process that held it.

import type { Ctx } from "./context"
import {
  REVIEW_BLOCK,
  TURN,
} from "../labels"

/** In place of a hold that couldn't start, until the work it was for has finished. */
const NOT_HELD = () => {}

/** How many agents and reviewers are at work now. */
export function atWork(c: Ctx): number {
  const working = (block: string | null) => !!block && c.rows.get(block)?.state === "working"
  let n = c.starts.size + c.reviewStarts.size
  for (const issue of c.store.issues()) {
    const block = c.blockOf(issue)
    if (working(block) || (!!block && c.rows.has(block) && !!c.store.labelOf(issue.id, TURN))) n++
    if (working(c.store.labelOf(issue.id, REVIEW_BLOCK))) n++
  }
  return n
}

/** Holds caffeinate while any is at work, and lets go when none is. One that can't start is said as
 *  the runner's error, and not tried again until the work it was for has finished. */
export function keepAwake(c: Ctx) {
  if (!c.config.keepAwake) return
  const n = atWork(c)
  if (n && !c.awake) {
    try {
      c.awake = c.deps.stayAwake()
      c.log(`keeping the Mac awake: ${n === 1 ? "an agent is" : `${n} agents are`} at work`)
    } catch (err) {
      c.awake = NOT_HELD
      c.fail(`couldn't keep the Mac awake while agents work: ${(err as Error).message}`)
    }
  } else if (!n && c.awake) {
    if (c.awake !== NOT_HELD) c.log("letting the Mac sleep: no agent is at work")
    c.awake()
    c.awake = null
  }
}
