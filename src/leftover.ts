// What a Done issue leaves behind, and when it goes (DEV-10120). Done's clear-up closes its agent's
// tab and removes its worktree, but two cases used to keep them for good:
//
//   brought back  Jacob wrote to a Done issue, so its agent came back (label back, DEV-828). Its
//                 answer is something to read, not a turn to take: once he has seen it (label
//                 seen.at, written by the screen) it leaves Needs you, and after a quiet while its
//                 tab and worktree go too, since writing again brings them back anyway.
//   refused       its worktree had uncommitted changes, or its tab didn't close. Why is kept on the
//                 issue (labels leftover, leftover.at), which makes it a Needs-you row, and the
//                 runner tries again until it goes.
//
// So the runner looks for Done issues that still hold a tab, or say something is left over, on every
// look: whoever moved them there, and whatever a restart cut off.
//
// A canceled issue is cleared up the same way (DEV-10407), but at once: its work is over even while
// its agent is at it (a duplicate is canceled mid-work), so its agent's and its reviewer's tabs
// close whatever they are doing. Nothing is completed or landed, and a worktree with uncommitted
// changes still stays, said once, as a Done one's does.
//
// Pure: test/leftover.test.ts.

import type { Issue, Status } from "./model"

export const BACK = "back"
export const SEEN = "seen.at"
export const LEFTOVER = "leftover"
export const LEFTOVER_AT = "leftover.at"
/** The labels of a Done issue's afterlife, gone once it's cleared up. */
export const AFTER_DONE = [BACK, SEEN, LEFTOVER, LEFTOVER_AT]

/** How long after Jacob was last there a brought-back agent's tab and worktree stay: he may ask
 *  something more, or be looking at the tab (gt). */
export const QUIET = 10 * 60_000
/** How long before a clear-up that was refused is tried again. */
export const RETRY_EVERY = 60_000

/** A Done issue's brought-back agent answered, and Jacob hasn't seen it yet. */
export const answered = (i: Pick<Issue, "status" | "back" | "waitingYou">) => i.status === "done" && i.back && i.waitingYou

export type LeftoverFacts = {
  status: Status
  /** Its agent's pane (label rex.block): the clear-up drops it, so one still there is left over. */
  block: string | null
  /** A reviewer's pane (label review.block), which a canceled issue's clear-up closes too. */
  reviewer: boolean
  leftover: boolean
  back: boolean
  waitingYou: boolean
  seenAt: string | null
  turnAt: string | null
  /** Its pane's Rex state; null when Rex doesn't list it. */
  state: string | null
  /** The runner is at it: its agent coming back, its reply being posted, its branch landing. */
  busy: boolean
  /** An open issue has its pane or its branch (a follow-up carries on in them). */
  shared: boolean
  now: number
}

/** Whether what a Done issue left behind may go now. Never under an agent at work or at a prompt,
 *  and a brought-back one's only once its answer was seen and it has been quiet for a while. A
 *  canceled issue's goes as soon as the runner isn't at it, its agent at work or not. */
export function mayClear(f: LeftoverFacts): boolean {
  if (f.status === "canceled") return (!!f.block || f.reviewer || f.leftover) && !f.busy && !f.shared
  if (f.status !== "done" || (!f.block && !f.leftover)) return false
  if (f.busy || f.shared || f.turnAt || f.state === "working" || f.state === "blocked") return false
  if (!f.back) return true
  if (f.waitingYou) return false
  const seen = f.seenAt ? Date.parse(f.seenAt) : NaN
  return Number.isNaN(seen) || f.now - seen > QUIET
}

/** The thread's note, once, when a Done (or canceled) issue's clear-up is refused. `detail` is the
 *  whole error (a path), `dirty` whether uncommitted changes are what keeps it. A canceled issue's
 *  agent is gone by then, so there's no one to ask. */
export function leftoverText(key: string, agent: string | null, detail: string, dirty: boolean, status: "done" | "canceled" = "done"): string {
  const canceled = status === "canceled"
  const then = !dirty ? "The runner keeps trying." : canceled ? "Commit or discard them: the worktree goes by itself soon after." : `Commit or discard them${agent ? `, or ask ${agent} to here` : ""}: the worktree and the tab go by themselves soon after.`
  return `**${key} is ${canceled ? "Canceled" : "Done"}, but not cleared up**: ${detail}. ${then}`
}
