// Stuck agents come to Jacob (DEV-624; DEV-10480, out of src/runner.ts): on every look it judges
// whether each issue's agent has stopped making progress (src/stuck.ts has the rule) and keeps the
// reason on the issue (labels stuck, stuck.at, stuck.msg); it clears when the agent moves on.
// For a long turn it gathers whether the agent is still making progress (DEV-15691): when its
// transcript's last entry was written (its own timestamp, not the file's time: src/last-entry.ts),
// and whether a test run for its branch is queued or running. Both are a read of a file's end or of
// a small folder. A new commit isn't asked for: it would cost a git process an issue
// a look, and making one writes the transcript anyway.
// Every clock counts from no earlier than the machine's last waking (c.woke, DEV-16805).

import {
  countsFrom,
  goneFrom,
  stuckLabels,
  stuckNow,
  workingLimit,
} from "../stuck"
import type { Ctx } from "./context"
import { heldByDraft } from "./needs"
import type { AgentRow } from "../agents"
import { stateDir } from "../requests"
import {
  inUse,
  slotsDir,
} from "../slots"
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
  let testing: Set<string> | undefined // the test slots' labels, read once a look and only when asked
  const progressAt = (row: AgentRow, branch: string): number | null => {
    testing ??= new Set(inUse(slotsDir(c.stateDir ?? stateDir())))
    return testing.has(branch) ? now : c.deps.transcriptAt(row)
  }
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
    const turnAt = c.store.labelOf(issue.id, TURN)
    const limit = workingLimit(c.setting(issue, WORKING_LIMIT))
    const from = countsFrom(turnAt, c.woke)
    const long = !!row && !!from && now - Date.parse(from) > limit * 60_000 // only then is progress asked for
    // A landing it can't be told of for a draft in its input box (DEV-18133) is a wait in its tab too.
    const verdict = (row ? heldByDraft(c, issue, now) : null) ?? stuckNow({
      status: issue.status,
      block,
      starting: c.starts.has(issue.id),
      state: row ? (row.state ?? "idle") : "gone",
      since: row?.since,
      msg: row?.msg,
      goneSince: c.goneSince.get(issue.id) ?? null,
      turnAt,
      waitingYou: issue.waitingYou,
      waitingAt: issue.waitingSince,
      asked: c.store.labelOf(issue.id, ASKED),
      limit,
      progressAt: long && row ? progressAt(row, c.store.branchOf(issue.id)) : null,
      woke: c.woke,
      now,
    })
    const change = stuckLabels({ kind: had, msg: c.store.labelOf(issue.id, STUCK_MSG) }, verdict, at)
    if (!change) continue
    if (verdict && verdict.kind !== had) c.log(`${issue.key} is stuck: ${verdict.kind}${verdict.msg ? ` (${verdict.msg})` : ""}`)
    if (!verdict) c.log(`${issue.key} moved on: no longer stuck (${had})`)
    c.mark(issue, `stuck:${issue.id}:${verdict?.kind ?? ""}:${verdict?.msg ?? ""}`, verdict ? `mark ${issue.key} stuck` : `clear ${issue.key}'s stuck mark`, change.set, change.unset)
  }
}
