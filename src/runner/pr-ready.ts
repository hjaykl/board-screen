// Marking a draft pull request ready for review from the screen (DEV-12700; DEV-12564's proposal, "The
// draft is Jacob's"). With pull requests on, an issue's draft PR is his until he marks it ready, on
// GitHub or with `a` again on the screen: `a` means "I'm happy, move it on", so it is no new key. Here
// the runner does what that `a` asked: `gh pr ready <n>`, then reads the repo again at once. It says
// nothing itself and labels nothing: the poll (pr-poll.ts) sees the PR ready, posts the event naming
// who, and writes pr.state, as it does for a PR marked ready on GitHub, so both ways are one path.
//
// Restart safety: the request is the record until it's done. Asked again after a restart, gh says the
// PR is ready already and succeeds; and one that's no longer a draft (the poll saw it moved, or it
// went back to work) is let be.

import {
  type Issue,
  prDraft,
} from "../model"
import { prReadyFailedText } from "../notes"
import type { Ctx } from "./context"
import { originRepo } from "./github"
import { pollSoon } from "./pr-poll"
import { AUTHOR } from "../labels"

/** Marks the issue's draft PR ready for review. A failure (gh, or no GitHub origin) goes in its
 *  thread and the runner's tab; the PR stays a draft, and his. */
export async function markReady(c: Ctx, issue: Issue) {
  const n = issue.pr?.number
  if (!n || !prDraft(issue)) return c.log(`${issue.key}'s PR isn't a draft any more: nothing to mark ready`)
  const folder = c.repoOf(issue)
  try {
    const gh = await originRepo(folder)
    if (!gh) throw new Error(`${folder} has no GitHub origin`)
    await c.deps.github.prReady(gh, n)
  } catch (err) {
    const why = (err as Error).message
    c.fail(`couldn't mark ${issue.key}'s PR #${n} ready for review: ${why}`)
    await c.note(issue, prReadyFailedText(n, why), { [AUTHOR]: "runner" }, `pr-ready:${issue.id}:${n}:${issue.version}`)
    return
  }
  c.log(`marked ${issue.key}'s PR #${n} ready for review`)
  pollSoon(c, folder)
}
