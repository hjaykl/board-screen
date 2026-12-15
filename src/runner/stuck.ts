// Stuck agents come to Jacob (DEV-624; DEV-10480, out of src/runner.ts): on every look it judges
// whether each issue's agent has stopped making progress (src/stuck.ts has the rule) and keeps the
// reason on the issue (labels stuck, stuck.at, stuck.msg); it clears when the agent moves on.

import {
  goneFrom,
  stuckLabels,
  stuckNow,
  workingLimit,
} from "../stuck"
import type { Ctx } from "./context"
import {
  ASKED,
  STUCK,
  STUCK_AT,
  STUCK_MSG,
  TURN,
  WORKING_LIMIT,
} from "../labels"

/** Judges each issue's agent stuck or not (src/stuck.ts) and keeps the labels saying so: set when
 *  it gets stuck, the reason changed when it changes, gone once it moves on. */
export function stuck(c: Ctx, now = Date.now()) {
  const at = new Date(now).toISOString()
  for (const issue of c.store.issues()) {
    const had = c.store.labelOf(issue.id, STUCK)
    const block = c.blockOf(issue)
    if (!had && (!block || issue.status === "done" || issue.status === "canceled")) {
      c.goneSince.delete(issue.id)
      continue
    }
    const row = block ? c.rows.get(block) : undefined
    if (block && !row && !c.goneSince.has(issue.id)) c.goneSince.set(issue.id, had === "gone" ? goneFrom(c.store.labelOf(issue.id, STUCK_AT), now) : now)
    if (row) c.goneSince.delete(issue.id)
    const verdict = stuckNow({
      status: issue.status,
      block,
      starting: c.starts.has(issue.id),
      state: row ? (row.state ?? "idle") : "gone",
      since: row?.since,
      msg: row?.msg,
      goneSince: c.goneSince.get(issue.id) ?? null,
      turnAt: c.store.labelOf(issue.id, TURN),
      waitingYou: issue.waitingYou,
      waitingAt: issue.waitingSince,
      asked: c.store.labelOf(issue.id, ASKED),
      limit: workingLimit(c.store.projectLabel(c.projectOf(issue), WORKING_LIMIT)),
      now,
    })
    const change = stuckLabels({ kind: had, msg: c.store.labelOf(issue.id, STUCK_MSG) }, verdict, at)
    if (!change) continue
    if (verdict && verdict.kind !== had) c.log(`${issue.key} is stuck: ${verdict.kind}${verdict.msg ? ` (${verdict.msg})` : ""}`)
    if (!verdict) c.log(`${issue.key} moved on: no longer stuck (${had})`)
    c.mark(issue, `stuck:${issue.id}:${verdict?.kind ?? ""}:${verdict?.msg ?? ""}`, verdict ? `mark ${issue.key} stuck` : `clear ${issue.key}'s stuck mark`, change.set, change.unset)
  }
}
