// Parked work (DEV-17906, the rules and words in src/parked.ts): with pull requests on and
// `pr.open=manual`, an approval parks the issue rather than opening its pull request, and Jacob opens it
// later (`P`, `issue pr`).
//
// Parking (park, from toPr once its worker's turn is over and its commits passed the leak check): its
// worktree must be clean (uncommitted work goes to the worker, as an opening's would), then `parked`
// is written first (the fact), the thread's event after it, and the worker's tab closes last. Its
// approval is used up: nothing stands, nothing is pushed, its task stays open and Linear, which
// follows the PR, doesn't move.
//
// Opening (openParked, the request; parkedLook, each look): `parked.open` is written, then its agent
// is brought back (resurrected in its conversation) unless it's running, and once its pane is listed
// with no turn open, toPr asks it for the description as an approval does; from there the opening is
// an `auto` one's (src/runner/pr.ts): fetch, rebase onto the latest main, tests, the leak check of the
// commits and the PR's text, the push, the draft. A conflict or failing tests go to the worker with his
// approval standing, and `parked.open` stays until the PR is open, so the approval of the fix opens it
// rather than parking it again.
//
// Restart safety: every step is a label. A runner stopped after `parked` but before the tab closed
// closes it on its next look; one stopped after `parked.open` brings the agent back on its next look
// (once per runner: c.parkedBack), and one that can't come back gives the request up, saying so.

import type { Issue } from "../model"
import {
  cantOpen,
  openingText,
  opensLater,
  parkedText,
} from "../parked"
import { git } from "../git"
import { LandError } from "../land"
import {
  approvedBy,
  type Approver,
} from "../notes"
import * as worktrees from "../worktrees"
import type { Ctx } from "./context"
import { notLanded } from "./landing"
import { toPr } from "./pr"
import { resurrect } from "./resurrect"
import {
  APPROVED_LABELS,
  AUTHOR,
  KIND,
  KINDS,
  type Label,
  PARKED,
  PARKED_OPEN,
  PR_OPEN,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_REBASE,
  REVIEW_SKIP,
  REX_BLOCK,
  STATUS,
  TURN,
  WAITING_LABELS,
} from "../labels"

/** Whether an approval of this issue parks it: its project (or repo) says `pr.open=manual`, and Jacob
 *  hasn't asked to open it already (parked.open: the approval of a fix the opening needed opens it). */
export const parks = (c: Ctx, issue: Issue): boolean => opensLater(c.setting(issue, PR_OPEN)) && c.store.labelOf(issue.id, PARKED_OPEN) === null

/** What park() is told: a field a line, in name order. */
type ParkOptions = {
  /** Its branch. */
  branch: string
  /** Who approved it. */
  by: Approver
  /** The issue. */
  issue: Issue
  /** Labels closed in the same write (a finished turn's). */
  off: readonly Label[]
  /** Its repo. */
  repo: string
}

/** Parks an approved issue (DEV-17906): its branch kept as it is, committed, with its worktree; nothing
 *  pushed, no PR. Uncommitted work in its worktree is the worker's, as an opening's would be. The
 *  parked label first, then the event, then its agent's tab closes (a stop before that is closed by the
 *  next look, closeParked). */
export async function park(c: Ctx, { branch, by, issue, off, repo }: ParkOptions) {
  const wt = await worktrees.ensure(repo, branch, null, c.worktreeRoot)
  const dirty = wt ? await git(wt.path, ["status", "--porcelain"]).catch(() => "") : ""
  if (dirty.trim())
    return notLanded(c, {
      branch,
      by,
      error: new LandError("dirty", `${wt!.path} has uncommitted changes: commit them (or drop them) first`),
      issue,
      off,
    })
  const now = new Date().toISOString()
  await c.label(issue.id, { [PARKED]: now, [STATUS]: "review" }, [
    REVIEW,
    REVIEW_ASKED,
    REVIEW_BY,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_REBASE,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
    ...WAITING_LABELS,
    ...off.filter((k) => k !== REVIEW && k !== REVIEW_BY),
  ])
  c.log(`parked ${issue.key}: its pull request opens when Jacob says`)
  await c.note(issue, parkedText({ branch, by: approvedBy(by), agent: issue.agent }), { [AUTHOR]: "runner", [KIND]: KINDS.parked }, `parked:${issue.id}:${now}`)
  await closeTab(c, issue)
}

/** Closes a parked issue's agent's tab and forgets its pane; its conversation (resume) stays, for P. */
async function closeTab(c: Ctx, issue: Issue) {
  const block = c.blockOf(issue)
  if (!block) return
  try {
    await c.deps.closeTab(block, c.rows.get(block)?.session_id)
  } catch (err) {
    return c.fail(`${issue.key} is parked, but its agent's tab didn't close: ${(err as Error).message}`)
  }
  await c.label(issue.id, {}, [REX_BLOCK])
}

/** Jacob asked to open a parked issue's PR (`P`, `issue pr`): `parked.open` first, so a restart carries
 *  on, then its thread says what follows, and its agent is brought back (or, running, asked at once).
 *  Throws why when it isn't parked, or is being opened already. */
export async function openParked(c: Ctx, issue: Issue) {
  const parked = c.store.find(issue.id)?.parked ?? null
  const why = cantOpen({ key: issue.key, parked: !!parked, asked: c.store.labelOf(issue.id, PARKED_OPEN) !== null, merging: c.merging.has(issue.id) || issue.merging })
  if (why) throw new Error(why)
  c.mustHaveRepo(issue)
  const now = new Date().toISOString()
  await c.label(issue.id, { [PARKED_OPEN]: now })
  const worker = c.blockOf(issue)
  const back = !worker || !c.rows.has(worker)
  await c.note(issue, openingText({ agent: issue.agent, back }), { [AUTHOR]: "runner", [KIND]: KINDS.parked }, `parked-open:${issue.id}:${now}`)
  return advance(c, c.store.find(issue.id) ?? issue)
}

/** Each look: a parked issue whose agent's tab outlived its parking is closed (a stop between the
 *  two), and each one whose PR Jacob asked to open goes on (advance). */
export async function parkedLook(c: Ctx) {
  for (const issue of c.store.issues()) {
    if (!issue.parked || c.merging.has(issue.id) || c.starts.has(issue.id) || c.prAsking.has(issue.id)) continue
    if (c.store.labelOf(issue.id, PARKED_OPEN) !== null) await advance(c, issue)
    else if (c.blockOf(issue) && c.store.labelOf(issue.id, TURN) === null) await closeTab(c, issue)
  }
}

/** A parked issue whose PR is to open, one step on: its agent running with no turn open is asked for
 *  the description (toPr, as Jacob's approval); mid-turn it's waited for; not running, it's brought back
 *  once by this runner, and one that didn't come back (its resurrection failed, or its pane was never
 *  listed) gives the request up, saying so: P asks again. */
async function advance(c: Ctx, issue: Issue) {
  const worker = c.blockOf(issue)
  if (worker && c.rows.has(worker)) {
    if (c.store.labelOf(issue.id, TURN) !== null) return // its turn ends first
    c.parkedBack.delete(issue.id)
    return toPr(c, { by: "you", issue, why: "Asked to open its pull request" })
  }
  if (c.starts.has(issue.id) || c.catchUps.has(issue.id)) return // coming back
  if (!c.parkedBack.has(issue.id)) {
    c.parkedBack.add(issue.id)
    return resurrect(c, issue, c.repoOf(issue))
  }
  c.parkedBack.delete(issue.id)
  c.fail(`${issue.key}'s agent didn't come back, so its pull request isn't opened`)
  await c.label(issue.id, {}, [PARKED_OPEN])
  await c.note(issue, `**Its pull request isn't opened**: ${issue.agent ?? "its agent"} didn't come back to write the description (the runner's tab says why). It's still parked: \`P\` tries again.`, { [AUTHOR]: "runner" })
}
