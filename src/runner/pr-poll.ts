// The runner's PR poll (DEV-12691; DEV-12564's proposal, "Ready: the team's", "How it updates" and
// "GitHub access"). With pull requests on, an issue's PRs (labels pr and pr.ref, its own opened by
// src/runner/pr.ts) are followed on GitHub: one GraphQL query per repo (GitHub.track, the PRs open
// issues hold, by number, whatever their age), once a minute, every 15 s for a minute after the runner
// pushed or opened a PR there. What a PR's state means is src/pr-state.ts's; this does it:
//
// - draft ⇄ ready: pr.state follows, with an event naming who. A draft is Jacob's (Needs you, model.ts),
//   ready the team's.
// - merged (the PR's state, never git's): the event (kind=merged, into, by, pr), then Done as a landing's
//   is (the task completes on the next look, its tab and worktree are cleared up), then the main
//   checkout's main is fast-forwarded to origin's, only when it's on main and clean.
// - closed without merging: the event and pr.state=closed, a Needs-you row; nothing else moves (Jacob,
//   2026-12-15).
// - mergeable UNKNOWN isn't a conflict: the repo is read again 15 s later.
// - PRs linked by their Linear key or branch (DEV-12726, src/runner/pr-links.ts): found in the same
//   job, every 5 minutes, and read by number with the runner's own from then on. Several PRs may
//   close an issue (pr=14,21: its own first): it's Done when the last merges, and a linked one closed
//   without merging drops out.
// - open: its failing checks, a conflict with its base and someone else's push are src/runner/pr-fix.ts's
//   (DEV-12697).
// - teammates' feedback on a ready PR goes to the worker for its view, then to Jacob (pr-feedback.ts).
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
  prMovedText,
} from "../notes"
import {
  nextPoll,
  PR_POLL,
  prChange,
} from "../pr-state"
import type { Ctx } from "./context"
import { lookFeedback } from "./pr-feedback"
import {
  closingMerged,
  findable,
  findPrs,
  lastMerge,
  prsOf,
  refMerged,
  toRead,
  unlink,
} from "./pr-links"
import { watchOpen } from "./pr-fix"
import {
  PR_ASK,
  PR_AT,
  PR_BY,
  PR_STATE,
} from "../labels"

/** Whether the poll follows the issue's PRs: an open issue of a project with pull requests on, with a
 *  PR still to read (its own until it merges, each linked one until it merges: DEV-12726), and that
 *  isn't being landed or opened right now (the opening labels it last). */
function follows(c: Ctx, issue: Issue): boolean {
  if (issue.status === "done" || issue.status === "canceled" || issue.merging || c.merging.has(issue.id)) return false
  return toRead(prsOf(c, issue.id)).length > 0 && c.stagesFor(issue).prs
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

/** Reads each repo whose turn it is, in the background (a look doesn't wait for gh), one job at a
 *  time per repo: first the look for PRs to link when that's due (every 5 minutes, DEV-12726), then
 *  the read of the PRs it follows, so the two never write an issue's PR lists at once. `now`: the
 *  look's time, for tests. */
export function pollPrs(c: Ctx, now = Date.now()) {
  const reads = tracked(c)
  const finds = findable(c)
  for (const folder of new Set([...reads.keys(), ...finds.keys()])) {
    if (c.prPolls.has(folder)) continue
    const find = (c.prFindNext.get(folder) ?? 0) <= now ? finds.get(folder) : undefined
    const read = (c.prNext.get(folder) ?? 0) <= now ? reads.get(folder) : undefined
    if (!find && !read) continue
    const job = (async () => {
      if (find) {
        await findPrs(c, folder, find.gh, find.targets, now).catch((err) => down(c, folder, find.gh, err))
      }
      // Re-read: a PR just linked is read with the rest.
      const again = read && tracked(c).get(folder)
      if (again) await readRepo(c, folder, again.gh, again.ids, now)
    })()
      .catch((err) => c.fail(`couldn't follow the pull requests of ${repoArg((find ?? read)!.gh)}: ${(err as Error).message}`))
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
    prs = await c.deps.github.track(gh, ids.flatMap((id) => toRead(prsOf(c, id))))
  } catch (err) {
    return down(c, folder, gh, err)
  }
  if (c.prDown.delete(folder)) c.log(`GitHub: ${repoArg(gh)}'s pull requests can be read again`)
  let unknown = false
  for (const pr of prs.values()) {
    c.prLast.set(`${folder}#${pr.number}`, pr)
    if (pr.state === "open" && pr.mergeable === null) unknown = true
  }
  for (const id of ids) {
    await follow(c, id, folder, gh, prs).catch((err) => c.fail(`couldn't follow ${c.store.keyOf(id)}'s pull requests: ${(err as Error).message}`))
    // Teammates' feedback on its own PR, once pr.state says it's the team's (DEV-12718).
    const own = prsOf(c, id).own
    const pr = own === null ? undefined : prs.get(own)
    if (pr) await lookFeedback(c, id, folder, gh, pr, now).catch((err) => c.fail(`couldn't take the feedback on ${c.store.keyOf(id)}'s PR #${pr.number} to its agent: ${(err as Error).message}`))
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

/** What GitHub says of the issue's PRs, against what the board says, re-read now that the query is
 *  back: he may have moved it, or its PR been replaced, meanwhile. Its own first (pr.state follows
 *  GitHub, and while it's open its checks, conflicts and pushes: DEV-12697, src/runner/pr-fix.ts), then
 *  each linked one: merged, or closed without merging (it drops out). */
async function follow(c: Ctx, id: string, folder: string, gh: Repo, prs: Map<number, Pr>) {
  const fresh = () => {
    const issue = c.store.find(id)
    return issue && follows(c, issue) ? issue : null
  }
  let issue = fresh()
  if (!issue) return
  const p = prsOf(c, id)
  const mine = p.own === null ? undefined : prs.get(p.own)
  if (mine && p.ownState !== "merged") await followOwn(c, issue, folder, gh, mine, p.ownState)
  for (const n of toRead(p)) {
    const pr = prs.get(n)
    if (n === p.own || !pr || pr.state === "open" || !(issue = fresh())) continue
    const how = p.closing.includes(n) ? "close" : "ref"
    if (pr.state === "closed") await unlink(c, issue, folder, pr, how)
    else if (how === "close") await closingMerged(c, issue, folder, pr, `pr:${id}:${n}:merged`)
    else await refMerged(c, issue, pr)
  }
}

/** The runner's own PR (the one pr.state describes), then, while it's open, what it needs. */
async function followOwn(c: Ctx, issue: Issue, folder: string, gh: Repo, pr: Pr, had: string | null) {
  await ownMoved(c, issue, folder, pr, had)
  const now = c.store.find(issue.id)
  if (pr.state === "open" && now && follows(c, now)) await watchOpen(c, now, folder, gh, pr)
}

/** Its own PR's move, if any, as GitHub says it against pr.state. */
async function ownMoved(c: Ctx, issue: Issue, folder: string, pr: Pr, had: string | null) {
  const id = issue.id
  const change = prChange(id, had, pr)
  if (!change) return
  const at = change.at ?? new Date().toISOString()
  // Who made it his again (a draft again, closed), for its Needs-you row (DEV-12700); any other move
  // isn't anyone's doing that row needs.
  const by = change.move === "draft" || change.move === "closed" ? change.by : null
  const who: Record<string, string> = by ? { [PR_BY]: by } : {}
  const unwho = by ? [] : [PR_BY]
  if (change.move === null) return c.label(id, { [PR_STATE]: change.to, [PR_AT]: at }, unwho)
  if (change.move === "merged") return closingMerged(c, issue, folder, pr, change.key)
  // Closed while the linked PRs that close it have merged (a teammate's replaced it): Done? is his, in
  // the same write as pr.state (DEV-15918), since the poll reads nothing more of it after that. Never
  // Done by itself: its own closed unmerged isn't its PR's.
  const then = change.move === "closed" ? lastMerge(c, id, { ...prsOf(c, id), ownState: "closed" }, false) : null
  const ask = then && then !== "done" ? then : {}
  // The event first, keyed: a runner stopped before the label says it again harmlessly, then labels.
  await c.reply(id, prMovedText(change.move, { number: pr.number, url: pr.url, by: change.by, draft: pr.draft }), prLabels(change.move, pr.number, pr.url, change.by), change.key)
  await c.label(id, { [PR_STATE]: change.to, [PR_AT]: at, ...who, ...ask }, unwho)
  c.log(`${issue.key}'s PR #${pr.number}: ${change.move}${change.by ? ` by ${change.by}` : ""}${PR_ASK in ask ? ": Done? is yours" : ""}`)
}
