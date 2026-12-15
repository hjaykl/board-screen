// What the runner writes in a thread, and tells a worker, about a landing or a worktree's setup
// (src/runner.ts posts them). Pure, so the words are tested without a board: test/land.test.ts,
// test/events.test.ts. src/starting.ts reads a landing's commits back out of landedText
// (landedCommits), so its wording is a format, not only prose.

import { RETRIES } from "./approval"
import { dated } from "./events"
import type { HookRun } from "./hooks"
import { tail, type LandError, type Landed } from "./land"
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

/** The thread's note of a landing. */
export function landedText(branch: string, r: Landed, by: Approver = "you"): string {
  if (r.already) return `**${approvedBy(by)}**: ${branch} is already on ${r.base} (${r.to.slice(0, 7)}), so there was nothing to merge${r.pushed ? ` (${r.base} pushed to origin)` : ""}.`
  const tests = r.test ? `the tests passed (\`${r.test.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "")}\`)` : "no tests to run (the project has none: label test=<command> on its root names some)"
  return `**${andMerged(by)}**: ${branch} rebased onto ${r.base}, ${tests}, and ${r.base} fast-forwarded to ${r.to.slice(0, 7)} (${r.commits} commit${r.commits === 1 ? "" : "s"})${r.pushed ? ", pushed to origin" : ""}.`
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
 *  through the fix, so the reviewer's is all it needs. */
export function notLandedForWorker(key: string, branch: string, onto: string, e: LandError, cli: string, stands = false): string {
  const fix =
    e.step === "rebase"
      ? `Rebase your branch onto ${onto} yourself (\`git rebase ${onto}\`), resolve the conflicts, and check the tests still pass.`
      : e.step === "tests"
        ? `Your branch is now rebased onto ${onto} (the rebase worked), and the tests fail there. Fix them on ${branch}.`
        : "Commit (or drop) your uncommitted changes."
  return [
    `Jacob approved your work on ${key}, but it didn't merge: ${e.message}. Nothing landed on ${onto}.`,
    e.output ? "The output:\n\n" + tail(e.output) : "",
    fix,
    `Then commit and hand off again with \`${cli} ready "what you changed"\`: ${stands ? "the reviewer reads the fix, and when it passes it merges (Jacob's approval stands). Change only what the fix needs." : "it goes through review again."}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
