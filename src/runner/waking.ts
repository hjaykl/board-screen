// Waking from sleep (DEV-16805): the work laptop sleeps every night with its lid shut, and its agents
// pause with it. The runner looks once a second, so a gap between two looks longer than WAKE_GAP
// (src/stuck.ts) was a sleep: it keeps when it woke (c.woke), and the stuck clocks count from no
// earlier than that, so an agent paused overnight isn't "working 480 min" on waking.
//
// The waking is kept in the runner's heartbeat (runner.json's `woke`), and read back when it starts,
// so a runner that restarts after waking still counts from it. Not a label: it is the machine's, not
// an issue's, and the board has no thread for a machine until the Machines heartbeat (DEV-14508),
// which DEV-14523 will write it on. Losing it costs only alarms that come too soon, never a step
// done twice.

import { readStatus } from "../requests"
import { slept } from "../stuck"
import type { Ctx } from "./context"

/** Notes a look beginning at `now`: when it comes after a sleep, that it woke now. */
export function noticeWaking(c: Ctx, now: number) {
  if (slept(c.lastLook, now)) {
    c.woke = now
    c.log(`woke after ${Math.round((now - c.lastLook!) / 60_000)} min asleep: the stuck clocks count from now`)
  }
  c.lastLook = now
}

/** The waking a runner that ran before this one kept in its heartbeat, for one starting now. */
export const keptWoke = (dir?: string): number | null => {
  const w = readStatus(dir)?.woke
  return typeof w === "number" ? w : null
}
