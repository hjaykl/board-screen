// What a pull request's state on GitHub means for its issue (DEV-12691; DEV-12564's proposal, "Ready:
// the team's"), as the runner's poll reads it (src/runner/pr-poll.ts). Pure: the PR as gh read it, and
// what the board says (pr.state), in; what changed, out.
//
// - pr.state follows GitHub: a draft is Jacob's (Needs you), ready is the team's, back to a draft (by
//   anyone) is his again. It is written only when it changes, so the board is what a restarted runner
//   compares with, never its memory.
// - Merged comes from the PR's state, never from git: a rebase or squash merge writes new commits.
// - Every change is one event, keyed by the issue, the PR and what happened (pr:<issue>:<n>:<what>),
//   and, for what can happen more than once (ready, a draft again, closed, reopened), the timeline
//   event's own ID: a restart between the event and the label posts nothing twice, and the second
//   time a PR is marked ready is a new event.

import type { Pr } from "./github"
import {
  KIND,
  KINDS,
  PR,
} from "./labels"
import type { Reply } from "./model"

/** pr.state's values. */
export const PR_STATES = ["draft", "ready", "merged", "closed"] as const
export type PrLabel = (typeof PR_STATES)[number]

/** What happened to a PR, as its event says (the event label of a KINDS.pr reply; merged is a
 *  KINDS.merged reply of its own). */
export type PrMove = "ready" | "draft" | "merged" | "closed" | "reopened"

/** What pr.state should say of the PR GitHub describes. */
export function prLabelOf(pr: Pr): PrLabel {
  if (pr.state === "merged") return "merged"
  if (pr.state === "closed") return "closed"
  return pr.draft ? "draft" : "ready"
}

/** A change to tell: what pr.state becomes, what happened, who did it and when (null when GitHub
 *  doesn't say), and the event's key. `move` null: pr.state is written with nothing to say (the board
 *  had no state it knows for an open PR, so there is no "from"). */
export type PrChange = { to: PrLabel; move: PrMove | null; by: string | null; at: string | null; key: string }

/** What changed between the board's pr.state (`had`) and the PR GitHub describes, for issue `id`; null
 *  when nothing did. A merged PR stays merged (GitHub can't undo one). */
export function prChange(id: string, had: string | null, pr: Pr): PrChange | null {
  const to = prLabelOf(pr)
  if (had === to || had === "merged") return null
  const key = (move: PrMove, unique: string | null) => `pr:${id}:${pr.number}:${move}${unique ? `:${unique}` : ""}`
  const known = (PR_STATES as readonly string[]).includes(had ?? "")
  // With no state the board knows (a label written by hand, or garbled), an open one is only written
  // down; merged or closed still are what they are: Done, or his. A PR linked by its Linear key or
  // branch never comes here: it has no pr.state, and src/runner/pr-links.ts follows it (DEV-12726).
  if (!known && to !== "merged" && to !== "closed") return { to, move: null, by: null, at: null, key: key(to, null) }
  if (to === "merged") return { to, move: "merged", by: pr.mergedBy, at: null, key: key("merged", null) }
  const move: PrMove = to === "closed" ? "closed" : had === "closed" ? "reopened" : to
  const m = pr.moved?.[move]
  return { to, move, by: m?.by ?? null, at: m?.at ?? null, key: key(move, m?.id ?? pr.updatedAt) }
}

/** Whether an issue's pull request merged (DEV-12694): pr.state says so, or its merged event is in
 *  `replies` (the event is posted before the label, so a runner stopped between them leaves only the
 *  event). Never git's ancestry: a rebase merge writes new commits, and a squash one commit for many,
 *  so the branch's commits are never ancestors of main afterwards, and its work would look unmerged.
 *  A landing on local main (KINDS.merged with no pr) isn't a PR's. Only the PRs whose head is the
 *  issue's branch count (DEV-12726): the runner's own (the first, when pr.state says it has one; any
 *  merged PR with no `pr.number` given), and `onBranch`, a linked one from that branch (pr.branch).
 *  A PR linked by its Linear key from another branch merging doesn't merge the agent's commits. */
export function prMerged(pr: { number?: number; state: string | null } | null, replies: readonly Pick<Reply, "labels">[] = [], onBranch: number | null = null): boolean {
  if (!pr) return false
  if (pr.state === "merged") return true
  const counts = (n: number) => (pr.state !== null && (pr.number === undefined || n === pr.number)) || n === onBranch
  return replies.some((r) => r.labels?.[KIND] === KINDS.merged && !!r.labels[PR] && counts(Number(r.labels[PR])))
}

/** How often the poll reads a repo's PRs: once a minute, every 15 s for a minute after the runner
 *  pushed or opened a PR there (so its draft, or a quick merge, shows soon), and again 15 s later while
 *  GitHub hasn't worked out whether an open PR can merge (UNKNOWN: ask again, it's no conflict). */
export const PR_POLL = { every: 60_000, fast: 15_000, fastFor: 60_000 } as const

/** When the poll next reads a repo, read at `now`: sooner while it's in its fast minute (`fastUntil`)
 *  or a PR it read was UNKNOWN. */
export function nextPoll(now: number, fastUntil: number, unknown: boolean): number {
  return now + (fastUntil > now || unknown ? PR_POLL.fast : PR_POLL.every)
}
