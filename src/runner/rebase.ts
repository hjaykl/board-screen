// The rebase check (DEV-14231, src/rebase.ts has the rule): a hand-off after an approved branch's
// landing failed on its rebase is compared with what was approved (labels approved.head and
// approved.base), and gets no review, a rebase review or a full one. One that gets none, handed off
// mid-turn, is checked again when that turn ends if its branch moved meanwhile (DEV-14604, skipHolds).

import { rebaseFacts } from "../land"
import type { Issue } from "../model"
import {
  type Check,
  classify,
  movedText,
} from "../rebase"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  yourReview,
} from "./context"
import {
  hasRoom,
  waitForRoom,
} from "./reviews"
import {
  APPROVED_BASE,
  APPROVED_HEAD,
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  KIND,
  KINDS,
  labelText,
  REBASE_LABELS,
  REVIEW,
  REVIEW_BLOCK,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_SKIP,
  SCOPE,
  STATUS,
  TURN,
  TURN_NOTE,
  WAITING_LABELS,
  WHY,
} from "../labels"

/** `head`: the branch's commit it compared (empty when git couldn't compare). */
export type Rebased = Check & { approved: { head: string; base: string }; base: string; head: string; onto: string; range: string }

/** What a hand-off is against what was approved, when a failed rebase kept that (labels
 *  approved.head, approved.base); null when it didn't, so it is reviewed as any hand-off. One git
 *  can't compare (an approved commit gone) gets a full review, saying why. */
export async function rebaseCheck(c: Ctx, issue: Issue): Promise<Rebased | null> {
  const head = c.store.labelOf(issue.id, APPROVED_HEAD)
  const base = c.store.labelOf(issue.id, APPROVED_BASE)
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (!head || !base || !branch) return null
  const approved = { head, base }
  const repo = c.repoOf(issue)
  const onto = await worktrees.baseOf(repo, c.store.parentBranchOf(issue), false).catch(() => "main")
  try {
    const f = await rebaseFacts({ repo, branch, onto, approved })
    return { ...classify(f), approved, base: f.base, head: f.head, onto, range: f.range }
  } catch (err) {
    return { scope: "full", why: `it couldn't be compared with the approved commits (${(err as Error).message})`, files: [], edits: [], approved, base: "", head: "", onto, range: "" }
  }
}

/** Whether an issue cleared to land without a review (label review.skip: the commit its hand-off's
 *  check compared) may land now, its worker's turn over (DEV-14604). That check ran at `issue ready`,
 *  mid-turn, and a commit the worker made after it would otherwise land unreviewed. A branch still
 *  at that commit lands. One that moved is checked again: the same patches still land, the skip
 *  moved to the new commit; anything else is reviewed (a rebase review or a full one, as the
 *  reviewer's start checks again), or, with the project's agent review off, is Jacob's. The thread
 *  says which. The turn closes in the same write that gives it its review, so a runner stopped
 *  before then checks it again; the review is left due, for the look's startWaiting to start, so
 *  only one path starts it (review 1).
 *  Git, the comparison and the note take a while, and the issue can move on meanwhile (Jacob's
 *  message opening a new turn, his `x`, a re-assign: DEV-11059's race). False, and nothing more
 *  written, unless it is still in the turn that ended, in the same block, waiting at review=handoff,
 *  checked after each wait. */
export async function skipHolds(c: Ctx, issue: Issue): Promise<boolean> {
  const skip = c.store.labelOf(issue.id, REVIEW_SKIP)
  if (skip === null) return true
  const turn = c.store.labelOf(issue.id, TURN)
  const block = c.blockOf(issue)
  // `at`: the skip it should hold, the one it started from unless this moved it.
  const still = (at = skip) => c.store.labelOf(issue.id, TURN) === turn && c.blockOf(issue) === block && c.store.labelOf(issue.id, REVIEW) === "handoff" && c.store.labelOf(issue.id, REVIEW_SKIP) === at
  const branch = c.store.labelOf(issue.id, BRANCH)
  const tip = branch ? await worktrees.tip(c.repoOf(issue), branch).catch(() => null) : null
  if (tip !== null && tip === skip) return still()
  const check = await rebaseCheck(c, issue)
  const scope = check?.scope ?? "full"
  const why = check?.why ?? "nothing approved to compare it with"
  c.log(`${issue.key}'s branch moved after its identical check (${skip.slice(0, 7)} to ${tip?.slice(0, 7) ?? "none"}): ${scope === "identical" ? "still identical" : `a ${scope} review`}`)
  await c.note(issue, movedText(skip, tip, check), {
    [AUTHOR]: "runner",
    [KIND]: KINDS.rebaseCheck,
    [SCOPE]: scope,
    [WHY]: labelText(`the branch moved after the check: ${why}`, 200),
  }, `rebase-recheck:${issue.id}:${skip}:${tip ?? "none"}`)
  if (!still()) {
    c.log(`${issue.key} moved on while its branch was checked again: left as it is now`)
    return false
  }
  if (check?.scope === "identical") {
    await c.label(issue.id, { [REVIEW_SKIP]: check.head })
    // That write can take a while too (review 2: Jacob's x meanwhile, and it landed anyway).
    if (still(check.head)) return true
    c.log(`${issue.key} moved on while its skip moved to the new commit: left as it is now`)
    return false
  }
  const closed = [REVIEW_BY, REVIEW_SKIP, TURN, TURN_NOTE, ...(scope === "full" ? REBASE_LABELS : [])]
  if (!c.stagesFor(issue).agent) {
    await c.label(issue.id, yourReview(), [...closed, ...APPROVED_LABELS])
    return false
  }
  // Due, as a review that waits for room is, in the write that closes the turn: the look's
  // startWaiting starts it, now if there's room, else when there is, and only it (review 1: starting
  // it here too raced a look that saw the labels before the board answered, and the loser's "didn't
  // start" took Jacob's approval). With no room, the thread says it waits.
  await c.label(issue.id, { [REVIEW]: "agent", [REVIEW_DUE]: new Date().toISOString(), [STATUS]: "review" }, [...closed, ...WAITING_LABELS])
  // A look may have started it while that write was on its way: then it doesn't wait (review 2).
  const now = c.store.find(issue.id) ?? issue
  const started = c.reviewStarts.has(issue.id) || c.store.labelOf(issue.id, REVIEW_BLOCK) !== null || c.store.labelOf(issue.id, REVIEW_DUE) === null
  if (!started && !hasRoom(c, now)) await waitForRoom(c, now, "first")
  return false
}
