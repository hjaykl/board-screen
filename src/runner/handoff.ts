// Rebasing at hand-off (DEV-15260, src/handoff.ts has the rule and the words): `issue ready` rebases
// the worker's branch onto its base before the reviewer starts, while the worker waits for its
// answer, its work handed off. Done inside the hand-off rather than after the worker's turn, so a
// conflict is simply a refused hand-off: the worker reads what to do in its own turn, the issue never
// leaves In Progress, and there is nothing to deliver, remember or resume after a restart.

import {
  type HandOffRebase,
  rebaseAtHandOff as rebase,
} from "../land"
import { noRebase } from "../handoff"
import type { Issue } from "../model"
import * as worktrees from "../worktrees"
import { whyOf } from "../writes"
import type { Ctx } from "./context"
import { fetched } from "./worktree"
import {
  BRANCH,
  PR_BRANCH,
  PR_STATE,
  PR_TEXT,
  REVIEW,
  REVIEW_BLOCK,
} from "../labels"

/** Rebases a handed-off issue's branch onto its base: main, or with pull requests on origin/main
 *  after a fetch (one that fails is said once, and origin/main as last fetched is used), or a
 *  sub-issue's parent's branch when that exists, the base its review diffs against. Null when it
 *  isn't tried (noRebase: its PR is open, it's approved, a reviewer reads it, nothing new since its
 *  review, no branch to rebase) or git can't say, which is the runner's error and never holds up the hand-off. */
export async function rebaseAtHandOff(c: Ctx, issue: Issue, same: boolean): Promise<HandOffRebase | null> {
  const l = (k: Parameters<typeof c.store.labelOf>[1]) => c.store.labelOf(issue.id, k)
  const review = l(REVIEW)
  const reviewer = l(REVIEW_BLOCK)
  const skip = noRebase({
    same,
    branch: l(BRANCH) !== null,
    // Its own PR (pr.state), or a linked one from its branch (DEV-12726); not any PR naming its key.
    pr: l(PR_STATE) !== null || l(PR_BRANCH) !== null,
    approved: issue.merging || c.merging.has(issue.id) || review === "handoff" || review === "pr" || l(PR_TEXT) !== null,
    reviewing: (!!reviewer && c.rows.has(reviewer)) || c.reviewStarts.has(issue.id),
  })
  if (skip) return null
  const branch = l(BRANCH)!
  try {
    const repo = c.repoOf(issue)
    if ((await worktrees.tip(repo, branch).catch(() => null)) === null) return null // not a git checkout, or no such branch: nothing to rebase
    const parent = c.store.parentBranchOf(issue)
    const prs = c.stagesFor(issue).prs
    if (prs && !(parent && (await worktrees.hasBranch(repo, parent)))) await fetched(c, repo)
    const onto = await worktrees.baseOf(repo, parent, prs)
    const r = await rebase({ repo, branch, onto })
    if (r.done === "rebased") c.log(`rebased ${issue.key}'s branch onto ${onto} (${r.at.slice(0, 7)}) at its hand-off`)
    if (r.done === "conflict") c.log(`${issue.key}'s branch doesn't rebase onto ${onto}: its hand-off goes back to its agent`)
    return r
  } catch (err) {
    c.fail(`couldn't rebase ${issue.key}'s branch at its hand-off, so it's reviewed as it is: ${whyOf(err)}`)
    return null
  }
}
