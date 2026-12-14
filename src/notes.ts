// What the runner writes in a thread, and tells a worker, about a landing or a worktree's setup
// (src/runner.ts posts them). Pure, so the words are tested without a board: test/land.test.ts,
// test/events.test.ts. src/starting.ts reads a landing's commits back out of landedText
// (landedCommits), so its wording is a format, not only prose.

import type { HookRun } from "./hooks"
import { tail, type LandError, type Landed } from "./land"

/** Who let it land: Jacob (`a`), the reviewer (his review off), or no one (every stage off). */
export type Approver = "you" | "agent" | "none"
export const approvedBy = (by: Approver) => (by === "you" ? "Approved" : by === "agent" ? "Approved by the reviewer (your review is off)" : "Not reviewed (review is off for this project)")

/** A landing's labels: the facts its event line shows (src/events.ts). `by`: jacob, the reviewer's
 *  profile, or none. */
export function landedLabels(r: Landed, by: string): Record<string, string> {
  return { author: "runner", kind: "merged", by, into: r.base, commits: String(r.commits), ...(r.already ? { already: "yes" } : {}), ...(r.pushed ? { pushed: "yes" } : {}) }
}

/** The thread's note of a landing. */
export function landedText(branch: string, r: Landed, by: Approver = "you"): string {
  if (r.already) return `**${approvedBy(by)}**: ${branch} is already on ${r.base} (${r.to.slice(0, 7)}), so there was nothing to merge${r.pushed ? ` (${r.base} pushed to origin)` : ""}.`
  const tests = r.test ? `the tests passed (\`${r.test.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "")}\`)` : "no tests to run (the project has none: label test=<command> on its root names some)"
  return `**${approvedBy(by)} and merged**: ${branch} rebased onto ${r.base}, ${tests}, and ${r.base} fast-forwarded to ${r.to.slice(0, 7)} (${r.commits} commit${r.commits === 1 ? "" : "s"})${r.pushed ? ", pushed to origin" : ""}.`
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

/** What the worker is told when Jacob's approval didn't land because of its branch. `onto`: the
 *  branch it was landing on (main, or a sub-issue's parent's). */
export function notLandedForWorker(key: string, branch: string, onto: string, e: LandError, cli: string): string {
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
    `Then commit and hand off again with \`${cli} ready "what you changed"\`: it goes through review again.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
