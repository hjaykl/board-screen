// What an open pull request needs from the runner, and the words it says (DEV-12697; DEV-12564's
// proposal, "Ready: the team's" and "A force-push by someone else"). Pure: the PR as gh read it, and
// what the board says (pr.head, pr.push, pr.ci), in; what to do, out. src/runner/pr-fix.ts does it.
//
// In the order it's asked:
// - Its own push that a stop kept from being labelled (pr.push, not pr.head): it becomes pr.head.
// - Someone else pushed to its branch: the PR's head is neither what the runner pushed last (pr.head)
//   nor what it was about to push (pr.push). The runner never pushes over it.
// - It conflicts with its base (mergeable CONFLICTING), or is behind a base whose protection wants it
//   up to date (mergeStateStatus BEHIND): its branch is updated the project's way (pr.update). Not
//   when it's only behind without that protection: a push runs the checks again and may dismiss the
//   team's approvals, so only when GitHub needs it.
// - Its checks failed on its head: sent to the worker once every check that counts has finished (one
//   message carries every failure), once per head commit (pr.ci). Only required checks count; a repo
//   with none counts them all (src/github.ts checksSay). One that doesn't count is shown, never sent.

import {
  type Check,
  checksSay,
  type Pr,
} from "./github"

/** What an open PR needs, or null for nothing. */
export type PrDue =
  | { what: "ours"; sha: string }
  | { what: "theirs"; sha: string; by: string | null }
  | { what: "update"; why: "conflict" | "behind" }
  | { what: "checks"; failed: Check[]; others: Check[] }

/** What prDue() is told: a field a line, in name order. */
export type PrFacts = {
  /** What the runner pushed last (pr.head); null when it never has. */
  head: string | null
  /** The PR, as the poll read it. */
  pr: Pr
  /** What the runner was about to push when it stopped (pr.push), its own all the same. */
  push: string | null
  /** The checks its base requires, by name: none counts every check. */
  required: ReadonlySet<string>
  /** The head commit whose failing checks were sent already (pr.ci). */
  sent: string | null
}

/** What the open PR `f.pr` needs, asked in the order above. */
export function prDue(f: PrFacts): PrDue | null {
  const { pr } = f
  if (pr.state !== "open" || !f.head || !pr.headSha) return null
  if (pr.headSha !== f.head && pr.headSha !== f.push) return { what: "theirs", sha: pr.headSha, by: pr.headBy }
  // Its own push, not labelled before a stop: it becomes pr.head (an update has no other record).
  if (pr.headSha !== f.head) return { what: "ours", sha: pr.headSha }
  if (pr.mergeable === "conflict") return { what: "update", why: "conflict" }
  if (pr.behind) return { what: "update", why: "behind" }
  if (f.sent === pr.headSha) return null
  const say = checksSay(pr.checks, f.required)
  if (say.pending.length || say.missing.length || !say.failed.length) return null
  return { what: "checks", failed: say.failed, others: say.others }
}

/** How a project brings an open PR's branch up to date (its root's pr.update): `merge` only when it
 *  says so (a team that reviews commit by commit may want no force-push), else `rebase`. */
export const updateHow = (setting: string | null): "rebase" | "merge" => (setting?.trim().toLowerCase() === "merge" ? "merge" : "rebase")

/** The key of the thread's note that sends a head commit's failing checks to the worker. */
export const ciKey = (id: string, sha: string) => `ci:${id}:${sha}`

/** The key of a PR event that happens once per commit: its branch updated, a fix pushed, someone
 *  else's push fetched. */
export const prEventKey = (id: string, n: number, event: "pushed" | "theirs" | "updated", sha: string) => `pr:${id}:${n}:${event}:${sha}`

const short = (sha: string) => sha.slice(0, 7)
const names = (cs: readonly Check[]) => cs.map((c) => c.name).join(", ")

/** Why it went to the worker, as a failed landing's message says it (its LandError's). */
export const checksWhy = (failed: readonly Check[], sha: string) => `its checks failed on ${short(sha)}: ${names(failed)}`

/** What the checks said, for the worker and the thread: each failing check, its address, and the tail
 *  of its log (`logs`, by workflow run; a check with none says why). Those that don't count are named
 *  last, not sent to be fixed. */
export function checksOutput(failed: readonly Check[], others: readonly Check[], logs: ReadonlyMap<number, string>): string {
  const shown = new Set<number>()
  const parts = failed.map((c) => {
    // A run's log has every failed job of it: shown once, under its first check.
    const log = c.runId === null ? "(no log: it isn't a GitHub Actions run)" : shown.has(c.runId) ? "(its log is above: the same run)" : (logs.get(c.runId) ?? "(its log couldn't be read)")
    if (c.runId !== null) shown.add(c.runId)
    return `── ${c.name}${c.url ? ` (${c.url})` : ""}\n${log.trimEnd()}`
  })
  if (others.length) parts.push(`Also failing, but not required, so not yours to fix here: ${names(others)}.`)
  return parts.join("\n\n")
}

/** How the branch was brought up to date, as its event and note say it. */
const updated = (how: "rebase" | "merge", base: string) => (how === "rebase" ? `rebased onto ${base}` : `${base} merged in`)

/** The thread's note of an open PR's branch brought up to date and pushed. */
export function updatedText(o: { how: "rebase" | "merge"; why: "conflict" | "behind"; number: number; url: string; base: string; test: string | null }): string {
  const why = o.why === "conflict" ? `conflicted with ${o.base}` : `was behind ${o.base}, which must be up to date to merge`
  const tests = o.test ? `the tests passed (\`${o.test}\`)` : "no tests to run"
  return `**PR #${o.number} ${why}: ${updated(o.how, o.base)} and pushed**: ${o.url}\n\nThe update was clean, ${tests}, and nothing in it names the board.`
}

/** The thread's note of a fix pushed to the same PR. `by`: what let it through, as approvedBy says it;
 *  `commits`: how many the PR has now. */
export function fixPushedText(o: { by: string; number: number; url: string; commits: number; nothing: boolean }): string {
  if (o.nothing) return `**${o.by}: nothing new to push to PR #${o.number}**: ${o.url}\n\nIts branch is as the PR has it already, so it's back with the PR.`
  return `**${o.by}: pushed to PR #${o.number}**: ${o.url}\n\nIt has ${o.commits} commit${o.commits === 1 ? "" : "s"} now, nothing in them names the board, and it's back with the PR.`
}

/** The thread's note of someone else's push to the branch, fetched into the worktree (`moved`: its
 *  branch now has it), or left on origin for the worker (its own work there isn't in theirs). */
export function theirsText(o: { by: string | null; branch: string; sha: string; number: number; url: string; moved: boolean; agent: string | null }): string {
  const who = o.by ?? "Someone"
  const where = o.moved ? `${o.branch} in its worktree is at it now` : `it's fetched as origin/${o.branch}, but ${o.branch} in its worktree has work that isn't in it, so it's left as it is`
  const told = o.agent ? `${o.agent} is told.` : "Its agent isn't running, so nobody is told."
  return `**${who} pushed to PR #${o.number}'s branch (${short(o.sha)})**: ${o.url}\n\nThe runner won't push over it: ${where}, and the next push's lease is their commit. ${told}`
}

/** What the worker is told of someone else's push. */
export function theirsForWorker(o: { by: string | null; branch: string; sha: string; number: number; moved: boolean }): string {
  const who = o.by ?? "Someone"
  const where = o.moved
    ? `Your branch has it now (fast-forwarded to ${short(o.sha)}).`
    : `It's fetched as origin/${o.branch}, but your branch has commits that aren't in it, so your branch is as you left it: rebase your work onto origin/${o.branch} before you hand off again (\`git rebase origin/${o.branch}\`).`
  return `${who} pushed to ${o.branch}, the branch of your pull request (PR #${o.number}), at ${short(o.sha)}. ${where} Read what they changed (\`git log -p ${short(o.sha)}\`) before you change anything near it, and don't push: the runner pushes. Nothing else is asked of you now.`
}
