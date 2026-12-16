// The runner's PR poll (DEV-12691; DEV-12564's proposal, "Ready: the team's", "How it updates" and
// "GitHub access"). With pull requests on, an issue's PR (label pr, opened by src/runner/pr.ts) is
// followed on GitHub: one GraphQL query per repo (GitHub.track, the PRs open issues hold, by number,
// whatever their age), once a minute, every 15 s for a minute after the runner pushed or opened a PR
// there. What a PR's state means is src/pr-state.ts's; this does it:
//
// - draft ⇄ ready: pr.state follows, with an event naming who. A draft is Jacob's (Needs you, model.ts),
//   ready the team's.
// - merged (the PR's state, never git's): the event (kind=merged, into, by, pr), then Done as a landing's
//   is (the task completes on the next look, its tab and worktree are cleared up), then the main
//   checkout's main is fast-forwarded to origin's, only when it's on main and clean.
// - closed without merging: the event and pr.state=closed, a Needs-you row; nothing else moves (Jacob,
//   2026-12-15).
// - mergeable UNKNOWN isn't a conflict: the repo is read again 15 s later.
//
// Restart safety: each event is keyed (pr:<issue>:<n>:<what>…, pr-state.ts) and posted before the label
// that records it, so a runner stopped between them posts it again harmlessly and then labels. The
// board is what it compares with; the last read of each PR is kept in memory only (Ctx.prLast).
//
// GitHub not answering is said once: an SSO 403 or a rate limit by the GitHub class's back-off (its
// `first`, and the heartbeat's github line while it lasts), anything else in the runner's tab until a
// read works again. Never a loop of retries: the next read is at the usual time.

import {
  GhError,
  type Pr,
  type Repo,
  repoArg,
} from "../github"
import type { Issue } from "../model"
import {
  prLabels,
  prMergedLabels,
  prMergedText,
  prMovedText,
} from "../notes"
import {
  nextPoll,
  PR_POLL,
  type PrChange,
  prChange,
} from "../pr-state"
import { catchUpMain } from "../worktrees"
import type { Ctx } from "./context"
import { toDone } from "./landing"
import {
  PR,
  PR_AT,
  PR_BY,
  PR_STATE,
} from "../labels"

/** The PR an issue holds: the first number of its pr label (pr=14, or later pr=14,17). */
const prNumber = (c: Ctx, id: string): number | null => {
  const n = Number.parseInt(c.store.labelOf(id, PR) ?? "", 10)
  return n > 0 ? n : null
}

/** Whether the poll follows the issue's PR: an open issue of a project with pull requests on, whose PR
 *  hasn't merged, and that isn't being landed or opened right now (the opening labels it last). */
function follows(c: Ctx, issue: Issue): boolean {
  if (issue.status === "done" || issue.status === "canceled" || issue.merging || c.merging.has(issue.id)) return false
  return prNumber(c, issue.id) !== null && c.store.labelOf(issue.id, PR_STATE) !== "merged" && c.stagesFor(issue).prs
}

/** The issues to follow, by repo folder, with the GitHub repo its origin is (found by GitHub's start
 *  check, src/runner/github.ts: a repo not looked at yet waits for it). */
function tracked(c: Ctx): Map<string, { gh: Repo; ids: string[] }> {
  const out = new Map<string, { gh: Repo; ids: string[] }>()
  for (const issue of c.store.issues()) {
    if (!follows(c, issue)) continue
    const folder = c.repoOf(issue)
    const found = c.ghRepos.get(folder)?.found
    if (!found || typeof found === "string") continue
    const had = out.get(folder)
    if (had) had.ids.push(issue.id)
    else out.set(folder, { gh: found, ids: [issue.id] })
  }
  return out
}

/** Reads each repo whose turn it is, in the background (a look doesn't wait for gh), one read at a
 *  time per repo. `now`: the look's time, for tests. */
export function pollPrs(c: Ctx, now = Date.now()) {
  for (const [folder, { gh, ids }] of tracked(c)) {
    if (c.prPolls.has(folder) || (c.prNext.get(folder) ?? 0) > now) continue
    const job = readRepo(c, folder, gh, ids, now)
      .catch((err) => c.fail(`couldn't follow the pull requests of ${repoArg(gh)}: ${(err as Error).message}`))
      .finally(() => c.prPolls.delete(folder))
    c.prPolls.set(folder, job)
  }
}

/** The runner pushed or opened a PR in `folder`: its repo is read at once, then every 15 s for a
 *  minute, so the draft (or a quick merge) shows soon. */
export function pollSoon(c: Ctx, folder: string, now = Date.now()) {
  c.prFast.set(folder, now + PR_POLL.fastFor)
  c.prNext.delete(folder)
}

async function readRepo(c: Ctx, folder: string, gh: Repo, ids: string[], now: number) {
  c.prNext.set(folder, now + PR_POLL.every) // whatever happens below, not again before then
  let prs: Map<number, Pr>
  try {
    prs = await c.deps.github.track(gh, ids.map((id) => prNumber(c, id)!))
  } catch (err) {
    return down(c, folder, gh, err)
  }
  if (c.prDown.delete(folder)) c.log(`GitHub: ${repoArg(gh)}'s pull requests can be read again`)
  let unknown = false
  for (const id of ids) {
    const n = prNumber(c, id)
    const pr = n === null ? undefined : prs.get(n)
    if (!pr) continue
    c.prLast.set(`${folder}#${pr.number}`, pr)
    if (pr.state === "open" && pr.mergeable === null) unknown = true
    await follow(c, id, folder, pr).catch((err) => c.fail(`couldn't follow ${c.store.keyOf(id)}'s PR #${pr.number}: ${(err as Error).message}`))
  }
  c.prNext.set(folder, nextPoll(now, c.prFast.get(folder) ?? 0, unknown))
}

/** A read that failed. An SSO 403 or a rate limit is said once, by the call that met it (GitHub's
 *  back-off: the calls after it fail at once, unsaid, and the heartbeat says it while it lasts);
 *  anything else once in the runner's tab until a read works again. Not its error: a trial fails a new
 *  version on any, and GitHub's state isn't the new version's fault. */
function down(c: Ctx, folder: string, gh: Repo, err: unknown) {
  if (err instanceof GhError && (err.trouble === "sso" || err.trouble === "rate")) {
    if (err.first) c.warn(`GitHub: ${err.message}`)
    return
  }
  const why = `couldn't read ${repoArg(gh)}'s pull requests: ${(err as Error).message}`
  if (c.prDown.get(folder) === why) return
  c.prDown.set(folder, why)
  c.warn(`GitHub: ${why}`)
}

/** What GitHub says of the issue's PR, against what the board says (pr.state), re-read now that the
 *  query is back: he may have moved it, or its PR been replaced, meanwhile. */
async function follow(c: Ctx, id: string, folder: string, pr: Pr) {
  const issue = c.store.find(id)
  if (!issue || !follows(c, issue) || prNumber(c, id) !== pr.number) return
  const change = prChange(id, c.store.labelOf(id, PR_STATE), pr)
  if (!change) return
  const at = change.at ?? new Date().toISOString()
  // Who made it his again (a draft again, closed), for its Needs-you row (DEV-12700); any other move
  // isn't anyone's doing that row needs.
  const by = change.move === "draft" || change.move === "closed" ? change.by : null
  const who: Record<string, string> = by ? { [PR_BY]: by } : {}
  const unwho = by ? [] : [PR_BY]
  if (change.move === null) return c.label(id, { [PR_STATE]: change.to, [PR_AT]: at }, unwho)
  if (change.move === "merged") return merged(c, issue, folder, pr, change)
  // The event first, keyed: a runner stopped before the label says it again harmlessly, then labels.
  await c.reply(id, prMovedText(change.move, { number: pr.number, url: pr.url, by: change.by, draft: pr.draft }), prLabels(change.move, pr.number, pr.url, change.by), change.key)
  await c.label(id, { [PR_STATE]: change.to, [PR_AT]: at, ...who }, unwho)
  c.log(`${issue.key}'s PR #${pr.number}: ${change.move}${change.by ? ` by ${change.by}` : ""}`)
}

/** Its PR merged on GitHub: the event, then Done as a landing's is (labelled merged in the same
 *  write), then main caught up in the main checkout. Under merging, so a clear-up or `a` meanwhile
 *  waits. */
async function merged(c: Ctx, issue: Issue, folder: string, pr: Pr, change: PrChange) {
  const o = { number: pr.number, url: pr.url, by: change.by, into: pr.base, commits: pr.commits ?? null }
  c.merging.add(issue.id)
  try {
    await c.reply(issue.id, prMergedText(o), prMergedLabels(o), change.key)
    await toDone(c, issue, folder, [], { [PR_STATE]: "merged" })
  } finally {
    c.merging.delete(issue.id)
  }
  c.log(`${issue.key}'s PR #${pr.number} merged${change.by ? ` by ${change.by}` : ""} into ${pr.base}: Done`)
  await catchUpMain(folder, pr.base).then(
    (what) => c.log(`after ${issue.key}'s PR merged: ${what}`),
    (err: Error) => c.warn(`after ${issue.key}'s PR merged, main couldn't be caught up with origin: ${err.message}`),
  )
}
