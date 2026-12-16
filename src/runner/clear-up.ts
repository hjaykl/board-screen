// Clearing up after a Done issue (DEV-10480, out of src/runner.ts): its agent's tab and its worktree
// go (the branch stays), at Done and again later for what couldn't go then (src/leftover.ts has the
// rule, DEV-10120). A canceled issue is cleared up as Done is, without completing anything, and at
// once: its agent's and reviewer's tabs close mid-work, a clean worktree goes (DEV-10407).

import {
  leftoverText,
  mayClear,
  RETRY_EVERY,
} from "../leftover"
import {
  firstLine,
  type Issue,
} from "../model"
import * as worktrees from "../worktrees"
import { type Ctx } from "./context"
import {
  AFTER_DONE,
  AUTHOR,
  BACK,
  BRANCH,
  KIND,
  KINDS,
  type Label,
  labelText,
  LEFTOVER,
  LEFTOVER_AT,
  LINEAR_QUESTION_LABELS,
  REVIEW_BLOCK,
  REVIEW_LABELS,
  REX_BLOCK,
  SEEN,
  TURN,
  TURN_JACOB,
  TURN_LEAD,
  TURN_NOTE,
  WAITING,
  WAITING_LABELS,
} from "../labels"

/** Clears up after a Done issue that still holds its agent's tab, or whose clear-up was refused,
 *  and after a canceled one that still holds an agent's or a reviewer's tab (DEV-10407)
 *  (src/leftover.ts has the rule). One a look, after the queue, so it never runs beside a request
 *  about the same issue and a long list of them doesn't hold the look up. */
export async function clearLeftover(c: Ctx, now = Date.now()) {
  const issues = c.store.issues()
  const l = (id: string, k: string) => c.store.labelOf(id, k)
  for (const issue of issues) {
    if ((issue.status !== "done" && issue.status !== "canceled") || (c.clearAt.get(issue.id) ?? 0) > now) continue
    const block = c.blockOf(issue)
    const reviewer = issue.status === "canceled" && l(issue.id, REVIEW_BLOCK) !== null
    // Most Done and canceled issues: cleared up already. Out before `shared`, which reads every issue.
    if (!block && !reviewer && l(issue.id, LEFTOVER) === null) continue
    const branch = l(issue.id, BRANCH)
    const row = block ? c.rows.get(block) : undefined
    const may = mayClear({
      status: issue.status,
      block,
      reviewer,
      leftover: l(issue.id, LEFTOVER) !== null,
      back: l(issue.id, BACK) !== null,
      waitingYou: l(issue.id, WAITING) === "you",
      seenAt: l(issue.id, SEEN),
      turnAt: l(issue.id, TURN),
      state: row ? (row.state ?? "idle") : null,
      busy: c.starts.has(issue.id) || c.catchUps.has(issue.id) || c.merging.has(issue.id) || (!!block && (c.posting.has(block) || c.sends.has(block))),
      shared: issues.some((o) => o.id !== issue.id && o.status !== "done" && o.status !== "canceled" && ((!!block && c.blockOf(o) === block) || (!!branch && l(o.id, BRANCH) === branch))),
      now,
    })
    if (!may) continue
    return clearUp(c, issue, c.repoOf(issue)).catch((err) => {
      c.clearAt.set(issue.id, now + RETRY_EVERY)
      c.fail(`couldn't clear up after ${issue.key}: ${(err as Error).message}`)
    })
  }
}

/** The issue is done, so its agent's work is over: its tab closes (that one tab, never its
 *  session) and its worktree goes (the branch stays). A worktree with uncommitted changes stays,
 *  and so does its tab: the issue says why, and it's tried again (clearLeftover). Its labels go
 *  last, so a runner stopped half-way finishes it on its next look. `repo` is the issue's repo folder.
 *  A canceled issue's agent is stopped all the same (DEV-10407): its tab closes first, and only a
 *  worktree with uncommitted changes stays. */
export async function clearUp(c: Ctx, issue: Issue, repo: string) {
  const block = c.blockOf(issue)
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (branch && issue.status !== "canceled") {
    // Before the tab closes, so a worktree that can't go keeps its agent too.
    try {
      await worktrees.removable(repo, branch)
    } catch (err) {
      return staysBehind(c, issue, "its worktree couldn't be checked", err as Error)
    }
  }
  if (block) {
    try {
      await c.deps.closeTab(block, c.rows.get(block)?.session_id)
    } catch (err) {
      return staysBehind(c, issue, "its tab didn't close", err as Error)
    }
  }
  const reviewer = c.store.labelOf(issue.id, REVIEW_BLOCK)
  if (reviewer) await c.deps.closeTab(reviewer, c.rows.get(reviewer)?.session_id).catch((err) => c.fail(`${issue.key} is done, but its reviewer's tab didn't close: ${(err as Error).message}`))
  const drop = (keys: readonly Label[]) => {
    const had = keys.filter((k) => c.store.labelOf(issue.id, k) !== null)
    return had.length ? c.label(issue.id, {}, had) : undefined
  }
  if (branch) {
    try {
      await worktrees.remove(repo, branch)
    } catch (err) {
      await drop([REX_BLOCK, TURN, ...REVIEW_LABELS]) // its tab is gone already
      return staysBehind(c, issue, "its worktree couldn't be removed", err as Error)
    }
  }
  await drop([
    REX_BLOCK,
    TURN,
    TURN_JACOB,
    TURN_LEAD,
    TURN_NOTE,
    ...AFTER_DONE,
    ...LINEAR_QUESTION_LABELS,
    ...REVIEW_LABELS,
    ...WAITING_LABELS,
  ])
  c.clearAt.delete(issue.id)
  c.log(`cleared up after ${issue.key}${issue.status === "canceled" ? ", canceled" : ""}`)
}

/** A Done issue's clear-up was refused: the reason goes on the issue (a Needs-you row until it's
 *  gone) and once in its thread, and it's tried again in a while. Said again only when it changes. */
async function staysBehind(c: Ctx, issue: Issue, what: string, err: Error) {
  c.clearAt.set(issue.id, Date.now() + RETRY_EVERY)
  const no = err instanceof worktrees.NotRemovable ? err : null
  const why = labelText(no?.why ?? `${what}: ${firstLine(err.message)}`, 200)
  const had = c.store.labelOf(issue.id, LEFTOVER)
  if (had === why) return
  const status = issue.status === "canceled" ? "canceled" : "done"
  c.fail(`${issue.key} is ${status}, but ${why}, so it isn't cleared up`)
  const key = `leftover:${issue.id}:${c.blockOf(issue) ?? ""}:${why}`.slice(0, 200)
  await c.note(issue, leftoverText(issue.key, issue.agent, no ? err.message : `${what} (${firstLine(err.message)})`, !!no?.dirty, status), { [AUTHOR]: "runner", [KIND]: KINDS.leftover }, key)
  await c.label(issue.id, { [LEFTOVER]: why, ...(had ? {} : { [LEFTOVER_AT]: new Date().toISOString() }) })
}
