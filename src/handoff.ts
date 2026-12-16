// Rebasing at hand-off (DEV-15260): when a worker hands off (`issue ready`), the runner rebases its
// branch onto its base (main; origin/main, fetched, with pull requests on; a sub-issue's parent's
// branch) before the reviewer starts, so a conflict is found while the work is still the worker's,
// not at the landing after hours of review (four of six failed landings on 15 Dec 2026 were
// conflicts). Clean, the reviewer reads the rebased code and the hand-off's line says so; a conflict
// is undone and the hand-off refused, back to the worker to rebase, with no review and no round.
// The rule and the words; src/runner/handoff.ts acts on them, src/land.ts does the git. Pure.

import type { HandOffRebase } from "./land"
import {
  labelText,
  REBASED,
  REBASED_ONTO,
  WHY,
} from "./labels"

/** What decides whether a hand-off is rebased, as the runner reads it off the issue. */
export type RebaseFacts = {
  /** The worker handed off again with nothing new since its review (it stays Jacob's): no review follows. */
  same: boolean
  /** Its pull request is open (label pr): a force-push would make teammates' comments outdated. */
  pr: boolean
  /** It is approved and on its way: landing (merge), cleared to land or to its pull request
   *  (review=handoff or pr), or its PR's description being written (pr.text). */
  approved: boolean
  /** A reviewer is reading its worktree, or starting to. */
  reviewing: boolean
  /** It has a branch (label branch). */
  branch: boolean
}

/** Why a hand-off isn't rebased, null when it is. Only a worktree whose worker has handed off, and
 *  that nobody else is reading or landing: a rebase never runs under an agent at work. Once its
 *  pull request is open, never: its branch is updated only when GitHub needs it, the team's way
 *  (DEV-12697). */
export function noRebase(f: RebaseFacts): string | null {
  if (!f.branch) return "it has no branch"
  if (f.same) return "nothing changed since its review"
  if (f.pr) return "its pull request is open"
  if (f.approved) return "it is approved and on its way"
  if (f.reviewing) return "a reviewer is reading it"
  return null
}

const files = (fs: string[]) => (fs.length > 6 ? `${fs.slice(0, 6).join(", ")} and ${fs.length - 6} more` : fs.join(", "))

/** The refused hand-off's answer, which `issue ready` prints for the worker: what to do. */
export function conflictForWorker(branch: string, r: Extract<HandOffRebase, { done: "conflict" }>): string {
  const what = r.files.length ? `resolving the conflicts in ${files(r.files)}` : `which git couldn't do (${lastLine(r.output)})`
  return `${r.onto} moved since ${branch} left it: rebase onto ${r.onto} (${r.at.slice(0, 7)}), ${what}, then hand off again. Nothing was handed off, no review started, and your branch is as you left it`
}

/** The answer to a hand-off refused because a rebase, merge, cherry-pick or revert of the worker's
 *  is under way in its worktree: the reviewer couldn't read a worktree in that state (DEV-15260
 *  review 1). */
export function busyForWorker(r: Extract<HandOffRebase, { done: "busy" }>): string {
  return `not handed off: ${r.why}. Finish it (\`git rebase --continue\`, or commit the merge) or abort it, then hand off again. Nothing was handed off and no review started`
}

/** The refused hand-off's note in the thread, for Jacob: why no review started. The count of conflicts
 *  (docs/proposals/hotspots.md) knows it by these words, as it has no kind. */
export function conflictNote(agent: string, branch: string, r: Extract<HandOffRebase, { done: "conflict" }>): string {
  const why = r.files.length ? `conflicts in ${files(r.files)}` : lastLine(r.output) || "git stopped"
  return `↻ Not handed off: ${r.onto} moved, and ${branch} doesn't rebase onto it (${why}). Back to ${agent} to rebase; no review started.`
}

/** What the hand-off's answer adds for the worker: its branch moved under it, or why it didn't. */
export function rebasedForWorker(r: HandOffRebase | null): string {
  if (r?.done === "rebased") return `. Your branch was rebased onto ${r.onto} (${r.at.slice(0, 7)}) first, cleanly`
  if (r?.done === "dirty") return `. It wasn't rebased onto ${r.onto} first: ${r.why}`
  return ""
}

/** What the hand-off's reply is labelled with about its rebase: the base's commit, or `no` and why. */
export function rebasedLabels(r: HandOffRebase | null): Record<string, string> {
  if (r?.done === "rebased") return { [REBASED]: r.at, [REBASED_ONTO]: r.onto }
  if (r?.done === "dirty") return { [REBASED]: "no", [REBASED_ONTO]: r.onto, [WHY]: labelText(r.why, 200) }
  return {}
}

/** The hand-off event's tail (src/events.ts), from its labels: `rebased` (the base's commit, or
 *  `no`), `rebased.onto` and, when not, `why`. */
export function rebasedTail(rebased: string | undefined, onto: string | undefined, why: string | undefined): string {
  if (!rebased || !onto) return ""
  if (rebased === "no") return ` · not rebased onto ${onto}${why ? `: ${why}` : ""}`
  return ` · rebased onto ${onto} (${rebased.slice(0, 7)})`
}

const lastLine = (s: string) => s.trim().split("\n").filter(Boolean).pop() ?? ""
