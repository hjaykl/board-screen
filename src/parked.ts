// Parked work (DEV-17906): with pull requests on and `pr.open=manual`, Jacob's approval doesn't open
// the pull request. The issue is parked: its branch committed and kept with its worktree, nothing
// pushed, its agent's tab closed, until he asks (`P`, `issue pr`); then its agent comes back, writes
// the description against the latest main, and the opening goes on as with `auto` (rebase, tests, the
// leak check, the push, the draft). Parked is a fact (label parked=<when>), not a status: the issue
// stays In Review, its task open, so what needs it waits and Linear, which follows the PR, stays put.
// The rules and words for it, and the marks a Done card shows of where its work is. Pure.

import { ago } from "./model"

/** Whether a project's `pr.open` asks for manual openings: `manual`, any case; anything else (unset,
 *  `auto`, a typo) opens at once, as before the setting. */
export const opensLater = (value: string | null): boolean => value?.trim().toLowerCase() === "manual"

/** A mark: what a card says, what a narrow one says instead, and whose move it is (● his, ◇ nobody's). */
export type DoneMark = { s: string; short: string; his: boolean }

/** A parked card's mark: where the work is and for how long (`⏸ parked · branch · 3d`). The age is
 *  the only reminder: no Needs-you row. */
export function parkedMark(at: string, now = Date.now()): DoneMark {
  const age = ago(at, now)
  return { s: `⏸ parked · branch · ${age}`, short: `⏸ parked ${age}`, his: false }
}

/** What a Done card says of where its work went, beside the parked ones above it: its pull request
 *  merged (`◇ merged #14`), or landed on main by a project that doesn't push (`● main (not pushed)`,
 *  his: only he can push it). Null for anything else (pushed, moved to Done by hand, done before the
 *  board recorded it): a finished issue with nothing to say has no mark. */
export function doneMark(o: { merged: number | null; landed: string | null; pushed: boolean }): DoneMark | null {
  if (o.merged !== null) return { s: `◇ merged #${o.merged}`, short: `◇ #${o.merged}`, his: false }
  if (o.landed && !o.pushed) return { s: `● ${o.landed} (not pushed)`, short: "● not pushed", his: true }
  return null
}

/** The thread's event when an approval parks it: what was kept, and how to open it. */
export function parkedText(o: { branch: string; by: string; agent: string | null }): string {
  return `**${o.by}, and parked** (this project opens pull requests when you say, \`pr.open=manual\`): ${o.branch} is kept as it is, committed, with its worktree. Nothing was pushed and no pull request is open. ${o.agent ?? "Its agent"}'s tab is closed. \`P\` (or \`issue pr\`) opens its pull request: its agent comes back to write the description, then it's rebased onto the latest main, tested and checked first.`
}

/** The thread's note when Jacob asks to open a parked issue's PR. `back`: its agent has to come back. */
export function openingText(o: { agent: string | null; back: boolean }): string {
  const who = o.agent ?? "its agent"
  return `**Opening its pull request**${o.back ? `: ${who} comes back to write the description` : `: ${who} writes the description`}, then it's rebased onto the latest main, tested and checked for the board before anything is pushed. A conflict or failing tests go to ${who} to fix first.`
}

/** Why `P` can't open an issue's PR, or null when it can: only a parked one, and only once. */
export function cantOpen(o: { key: string; parked: boolean; asked: boolean; merging: boolean }): string | null {
  if (!o.parked) return `${o.key} isn't parked: only parked work waits for P to open its pull request`
  if (o.asked || o.merging) return `${o.key}'s pull request is already being opened`
  return null
}
