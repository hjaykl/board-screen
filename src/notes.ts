// What the runner writes in a thread, and tells a worker, about a landing or a worktree's setup
// (src/runner.ts posts them). Pure, so the words are tested without a board: test/land.test.ts,
// test/events.test.ts. src/starting.ts reads a landing's commits back out of landedText
// (landedCommits), so its wording is a format, not only prose.

import { RETRIES } from "./approval"
import { dated } from "./events"
import type { HookRun } from "./hooks"
import { tail, type LandError, type Landed } from "./land"
import { privateRule, type Private } from "./leak"
import { ALREADY, AUTHOR, BY, COMMITS, INTO, KIND, KINDS, PUSHED, STANDS } from "./labels"

/** Who let it land: Jacob (`a`), the reviewer (his review off), or no one (every stage off). Jacob's
 *  approval from before a fix the reviewer passed (src/approval.ts) is the time he gave it. */
export type Approver = "you" | "agent" | "none" | { stands: string }
export const approvedBy = (by: Approver) =>
  typeof by === "object" ? `Your approval from ${dated(by.stands)} stands and the reviewer passed the fix` : by === "you" ? "Approved" : by === "agent" ? "Approved by the reviewer (your review is off)" : "Not reviewed (review is off for this project)"
const andMerged = (by: Approver) => `${approvedBy(by)}${typeof by === "object" ? ": merged" : " and merged"}`

/** A landing's labels: the facts its event line shows (src/events.ts). `by`: jacob, the reviewer's
 *  profile, or none; `stands`: when he approved, if that was before a fix. */
export function landedLabels(r: Landed, by: string, stands: string | null = null): Record<string, string> {
  return { [AUTHOR]: "runner", [KIND]: KINDS.merged, [BY]: by, ...(stands ? { [STANDS]: stands } : {}), [INTO]: r.base, [COMMITS]: String(r.commits), ...(r.already ? { [ALREADY]: "yes" } : {}), ...(r.pushed ? { [PUSHED]: "yes" } : {}) }
}

/** The thread's note of a landing. `skipped`: it landed without a review, its hand-off only
 *  rebasing the approved commits with identical patches (DEV-14231). */
export function landedText(branch: string, r: Landed, by: Approver = "you", skipped = false): string {
  if (skipped) {
    const who = typeof by === "object" ? `Your approval from ${dated(by.stands)} stands` : approvedBy(by)
    const how = `${who}, and the fix only rebased the approved commits (identical patches), so there was no review`
    if (r.already) return `**${how}**: ${branch} is already on ${r.base} (${r.to.slice(0, 7)}), so there was nothing to merge${r.pushed ? ` (${r.base} pushed to origin)` : ""}.`
    return `**${how}: merged**: ${landedWhat(branch, r)}`
  }
  if (r.already) return `**${approvedBy(by)}**: ${branch} is already on ${r.base} (${r.to.slice(0, 7)}), so there was nothing to merge${r.pushed ? ` (${r.base} pushed to origin)` : ""}.`
  return `**${andMerged(by)}**: ${landedWhat(branch, r)}`
}
function landedWhat(branch: string, r: Landed): string {
  const tests = r.test ? `the tests passed (\`${r.test.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "")}\`)` : "no tests to run (the project has none: label test=<command> on its root names some)"
  return `${branch} rebased onto ${r.base}, ${tests}, and ${r.base} fast-forwarded to ${r.to.slice(0, 7)} (${r.commits} commit${r.commits === 1 ? "" : "s"})${r.pushed ? ", pushed to origin" : ""}.`
}

/** The thread's note of a new worktree's setup that failed, so `who` didn't start. */
export function setupFailedText(who: string, r: HookRun): string {
  const fence = "`".repeat(3)
  const out = tail(r.output, 20).replaceAll(fence, "` ` `")
  return [
    `**${who[0]!.toUpperCase()}${who.slice(1)} didn't start**: its new worktree's setup (\`${r.source}\`) failed (exit ${r.code}). Fix it and start it again: the setup runs again first.`,
    `Its log, \`${r.log}\`, ends:`,
    `${fence}\n${out}\n${fence}`,
  ].join("\n\n")
}

/** The thread's words on where an issue goes when landing failed at a step that's the worker's to
 *  fix. `then`: what becomes of Jacob's approval (src/approval.ts); `agent`: its name, when it runs. */
export function afterNotLanded(then: "stands" | "too-often" | "none", agent: string | null): string {
  if (then === "too-often") return `It has failed ${RETRIES + 2} times since you approved it, so your approval no longer stands and it's in your review: \`a\` tries again, \`x\` says what to change.`
  const back = agent ? `It's back In Progress, with the error sent to ${agent}.` : "It's back In Progress, but its agent isn't running: A starts one."
  return then === "stands" ? `${back} Your approval stands: once the reviewer passes the fix, it merges without asking you again. A message from you, a move or \`R\` takes it back.` : back
}

/** What the worker is told when Jacob's approval didn't land because of its branch. `onto`: the
 *  branch it was landing on (main, or a sub-issue's parent's); `stands`: whether his approval stands
 *  through the fix, so the reviewer's is all it needs. `light`: a rebase alone gets a lighter review
 *  (DEV-14231), so it is told to hand off only the rebase. A leak (DEV-12676) stops it before its pull
 *  request (`pr`), or before push=true's push of main (DEV-12806): nothing was pushed, and the note
 *  names what to change. Where the repo is a team's (`priv`), the rule again, since it asks for
 *  commits. */
export function notLandedForWorker(key: string, branch: string, onto: string, e: LandError, cli: string, stands = false, priv: Private | null = null, pr = true, light = false): string {
  const leak = e.step === "leak"
  const fix =
    e.step === "rebase"
      ? `Rebase your branch onto ${onto} yourself (\`git rebase ${onto}\`), resolve the conflicts, and check the tests still pass.`
      : e.step === "tests"
        ? `Your branch is now rebased onto ${onto} (the rebase worked), and the tests fail there. Fix them on ${branch}.`
        : leak
          ? `Take the board out of each, in the commit that brought it: every commit on ${branch} is pushed, so a commit on top that removes it isn't enough. Fix each line or file name in the commit that added it (\`git commit --fixup <commit>\`, then \`GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash ${onto}\`), reword the messages, or squash the branch into commits with clean messages, until no commit's message, line or file name names the board, its keys, its name or its links.`
          : "Commit (or drop) your uncommitted changes."
  return [
    leak ? `Jacob approved your work on ${key}, but it can't ${pr ? "go to a pull request" : `be pushed to the team's ${onto}`}: ${e.message}. Nothing was pushed.` : `Jacob approved your work on ${key}, but it didn't merge: ${e.message}. Nothing landed on ${onto}.`,
    e.output ? `${leak ? "What names it:" : "The output:"}\n\n${tail(e.output)}` : "",
    fix,
    priv ? privateRule(priv.keys, priv.linear) : "",
    light
      ? `Hand off only the rebase, with no new work: keep the approved commits as they are apart from resolving the conflicts (no commit added, dropped or squashed, nothing else changed). Then the reviewer reads only what the rebase changed, and when the patches come out the same as approved it lands with no review at all; anything more gets a full review again.`
      : "",
    `Then commit and hand off again with \`${cli} ready "what you changed"\`: ${light ? `the reviewer reads what the rebase changed, and when it passes it merges${stands ? " (Jacob's approval stands)" : ""}.` : stands ? `the reviewer reads the fix, and when it passes it ${leak && pr ? "goes on to its pull request" : "merges"} (Jacob's approval stands). Change only what the fix needs.` : "it goes through review again."}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
