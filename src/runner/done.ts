// Done completes an issue's task (DEV-106; DEV-10480, out of src/runner.ts), so what needs it turns
// ready: every issue in Done whose task isn't completed, whoever moved it there and whenever. That is
// also when it goes in the daily log as done (DEV-12637, src/runner/log-entries.ts), and when it is
// labelled done.at, the time the project keeper's runs and Home's stale update count by (DEV-100).

import {
  andList,
  type Issue,
  needsCompleting,
} from "../model"
import {
  forGood,
  whyOf,
} from "../writes"
import type { Ctx } from "./context"
import { logDone } from "./log-entries"
import {
  AUTHOR,
  DONE_AT,
} from "../labels"

/** Completes the tasks of issues in Done. One that fails is tried again a minute later. One whose
 *  task still waits for another is left open (only Jacob drops a need, when the screen asks him),
 *  and its thread says so; it completes once what it waits on does. */
export function settle(c: Ctx, now = Date.now()) {
  for (const issue of c.store.issues()) {
    const state = c.store.taskState(issue.id)
    if (!needsCompleting(issue.status, state)) continue
    if (state === "waiting") {
      tellWaiting(c, issue)
      continue
    }
    if (c.completing.has(issue.id) || c.refused.has(`complete:${issue.id}`) || (c.retryAt.get(issue.id) ?? 0) > now) continue
    c.completing.add(issue.id)
    void complete(c, issue).finally(() => c.completing.delete(issue.id))
  }
}

/** Says once in a done issue's thread that its task still waits, so it isn't completed. The
 *  board's idempotency key keeps a restarted runner from saying it again for the same needs. */
function tellWaiting(c: Ctx, issue: Issue) {
  const needs = c.store.openNeeds(issue.id)
  const key = `${issue.id}:${needs.join(",")}`
  if (!needs.length || c.told.has(key)) return
  c.told.add(key)
  const them = andList(needs.map((n) => c.store.keyOf(n)))
  const text = `${issue.key} is in Done but still waits on ${them}, so its task isn't completed and what needs ${issue.key} keeps waiting. It completes once ${them} ${needs.length === 1 ? "does" : "do"}.`
  void c.store.reply(issue.id, text, { [AUTHOR]: "runner" }, `waits-${key}`).then(
    () => c.log(`told ${issue.key}'s thread it still waits on ${them}`),
    (err) => {
      if (!forGood(err)) c.told.delete(key) // the next look tells it
      c.fail(`couldn't tell ${issue.key}'s thread it still waits on ${them}: ${whyOf(err)}`)
    },
  )
}

/** Completes an issue's task. What needs it stays in its column: nothing leaves Backlog by itself.
 *  It goes in today's log first (DEV-12637), and is labelled done.at (DEV-100), so a runner stopped
 *  between those and the completing still does them when it completes the task on its next look. */
export async function complete(c: Ctx, issue: Issue) {
  await logDone(c, issue)
  // Before the task completes, so a runner stopped between the two still labels it on its next look.
  // Only a landing time: without it the keeper misses one run, so it doesn't hold up the completing.
  if (!c.store.labelOf(issue.id, DONE_AT)) await c.label(issue.id, { [DONE_AT]: new Date().toISOString() }).catch((err) => c.fail(`couldn't note when ${issue.key} was done: ${whyOf(err)}`))
  try {
    await c.store.completeTask(issue.id)
    c.retryAt.delete(issue.id)
    c.log(`completed ${issue.key}'s task`)
  } catch (err) {
    if (forGood(err)) return c.notTaken(issue, `complete:${issue.id}`, `complete ${issue.key}'s task, so what needs it keeps waiting`, err)
    c.retryAt.set(issue.id, Date.now() + 60000)
    c.fail(`${issue.key} is done, but its task couldn't complete: ${(err as Error).message}`)
  }
}
