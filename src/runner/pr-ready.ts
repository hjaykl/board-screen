// Marking a draft pull request ready for review from the screen (DEV-12700; DEV-12564's proposal, "The
// draft is Jacob's"). With pull requests on, an issue's draft PR is his until he marks it ready, on
// GitHub or with `a` again on the screen: `a` means "I'm happy, move it on", so it is no new key. Here
// the runner does what that `a` asked: `gh pr ready <n>`, then reads the repo again at once. It says
// nothing itself on success: the poll (pr-poll.ts) sees the PR ready, posts the event naming who, and
// writes pr.state, as it does for a PR marked ready on GitHub, so both ways are one path.
//
// In the background, as the poll and the opening are: a look doesn't wait for gh (up to its timeout).
// Restart safety: the request becomes a label (pr.ready=<its id>) before gh runs, and goes once gh
// has answered; a look that finds the label with no job of this runner's on it (a restart cut one
// off) runs it again. Run twice, gh finds the PR ready already and succeeds; a PR that isn't a draft
// any more (the poll saw it move, or it went back to work) is let be. A failure's note is keyed by the
// request, so each `a` that fails says why in the thread, and once.

import {
  type Issue,
  prDraft,
} from "../model"
import { prReadyFailedText } from "../notes"
import type { Ctx } from "./context"
import { originRepo } from "./github"
import { pollSoon } from "./pr-poll"
import {
  AUTHOR,
  PR_READY,
} from "../labels"

/** Jacob's `a` on the issue's draft PR (request `id`): labelled, then done in the background. */
export async function markReady(c: Ctx, issue: Issue, id: string) {
  if (!issue.pr || !prDraft(issue)) return c.log(`${issue.key}'s PR isn't a draft any more: nothing to mark ready`)
  if (c.store.labelOf(issue.id, PR_READY) !== null) return c.log(`${issue.key}'s PR #${issue.pr.number} is being marked ready already`)
  await c.label(issue.id, { [PR_READY]: id })
  start(c, issue.id)
}

/** Each look: a pr.ready no job of this runner's is on (a restart cut it off) is done again. */
export function readyAgain(c: Ctx) {
  for (const issue of c.store.issues()) if (!c.prReadies.has(issue.id) && c.store.labelOf(issue.id, PR_READY) !== null) start(c, issue.id)
}

function start(c: Ctx, id: string) {
  const job = run(c, id)
    .catch((err) => c.fail(`couldn't mark ${c.store.keyOf(id)}'s pull request ready for review: ${(err as Error).message}`))
    .finally(() => c.prReadies.delete(id))
  c.prReadies.set(id, job)
}

/** Marks the issue's draft PR ready for review, as its pr.ready asks. A failure (gh, or no GitHub
 *  origin) goes in its thread and the runner's tab; the PR stays a draft, and his. The label goes
 *  either way, once that's said. */
async function run(c: Ctx, id: string) {
  const issue = c.store.find(id)
  const req = c.store.labelOf(id, PR_READY)
  if (!issue || req === null) return
  const n = issue.pr?.number
  if (!n || !prDraft(issue)) {
    c.log(`${issue.key}'s PR isn't a draft any more: nothing to mark ready`)
    return c.label(id, {}, [PR_READY])
  }
  const folder = c.repoOf(issue)
  try {
    const gh = await originRepo(folder)
    if (!gh) throw new Error(`${folder} has no GitHub origin`)
    await c.deps.github.prReady(gh, n)
  } catch (err) {
    const why = (err as Error).message
    c.fail(`couldn't mark ${issue.key}'s PR #${n} ready for review: ${why}`)
    await c.note(issue, prReadyFailedText(n, why), { [AUTHOR]: "runner" }, `pr-ready:${id}:${n}:${req}`)
    return c.label(id, {}, [PR_READY])
  }
  c.log(`marked ${issue.key}'s PR #${n} ready for review`)
  await c.label(id, {}, [PR_READY])
  pollSoon(c, folder)
}
