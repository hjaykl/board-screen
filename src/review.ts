// Agent review (DEV-182): a reviewer profile (another model or harness) reviews an issue's work with
// a fresh context (the issue, the diff, the tests) and gives findings only. Its verdict goes on the
// board; its steps show live and aren't kept. Changes requested go to the worker and the issue goes
// back to In Progress; when the worker hands off again (`issue ready`) the reviewer looks again; after ROUNDS reviews
// without agreement, or at an approval, it comes to Jacob. Pure, so it can be tested; the runner
// (src/runner.ts) does the work.
//
// On the issue, while it lasts:
//   review         the stage: agent (a reviewer has it), you (Jacob's)
//   review.block   the reviewer's pane; review.at when its review started (its turn)
//   review.round   which review this is, from 1
//   review.fix     the worker is answering a review's findings: its next hand-off is the next round
//   reviewer       the reviewer's profile
// Its verdict: a reply labelled author=<reviewer profile>, kind=review, verdict=approve|changes.

import type { Issue, Reply } from "./model"

export const ROUNDS = 2
export const REVIEW_LABELS = ["review", "review.block", "review.at", "review.round", "review.fix", "reviewer"]

export type Verdict = { verdict: "approve" | "changes" | "unclear"; findings: string }

/** The reviewer's final reply: its first line `VERDICT: approve` or `VERDICT: changes`, then its
 *  findings. Anything else is unclear, and comes to Jacob as it is. */
export function parseVerdict(text: string): Verdict {
  const lines = text.trim().split("\n")
  const at = lines.findIndex((l) => /^\W*verdict\W*:/i.test(l.trim()))
  if (at < 0) return { verdict: "unclear", findings: text.trim() }
  const word = lines[at]!.replace(/^\W*verdict\W*:\W*/i, "").trim().toLowerCase()
  const verdict = /^approve/.test(word) ? "approve" : /^changes/.test(word) ? "changes" : "unclear"
  const findings = [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n").trim()
  return { verdict, findings: verdict === "unclear" ? text.trim() : findings }
}

/** Where a verdict sends the issue: to the worker (fix and be reviewed again) or to Jacob. */
export function next(v: Verdict, round: number, workerRunning: boolean): "worker" | "you" {
  return v.verdict === "changes" && round < ROUNDS && workerRunning ? "worker" : "you"
}

/** The verdict as the thread shows it. */
export function verdictText(v: Verdict, round: number, to: "worker" | "you"): string {
  const head =
    v.verdict === "approve"
      ? `**Approved** (review ${round})`
      : v.verdict === "changes"
        ? `**Changes requested** (review ${round} of ${ROUNDS})${to === "worker" ? ": sent to the worker" : round >= ROUNDS ? ": no agreement after " + ROUNDS + " reviews, so it's yours" : ""}`
        : `**No clear verdict** (review ${round}): its reply as it is`
  return v.findings ? `${head}\n\n${v.findings}` : head
}

/** What the worker is sent: the findings, to fix or answer, then hand off again (`issue ready`),
 *  which is the next review. */
export function findingsForWorker(reviewer: string, round: number, findings: string, cli: string): string {
  return [
    `A reviewer (${reviewer}) read your work on this issue with a fresh context and asks for changes (review ${round} of ${ROUNDS}):`,
    findings,
    `Fix what you agree with, and say why for anything you don't. When you're done, commit and hand off again with \`${cli} ready "what you changed, and what you declined and why"\`: the reviewer looks again.`,
  ].join("\n\n")
}

/** The reviewer's brief: the issue and what Jacob said about it (not the worker's replies: a fresh
 *  context), where the work is, and how to answer. On a later round, the last findings and the
 *  worker's answer, so it checks those rather than starting over. */
export function reviewBrief(o: {
  issue: Issue
  replies: Reply[]
  branch: string
  base: string
  round: number
  last?: { findings: string; answer: string } | null
}): string {
  const said = o.replies.filter((r) => !r.agent && r.kind !== "review")
  return [
    `You're reviewing ${o.issue.key}: ${o.issue.title}`,
    "Another agent did the work. You read it with a fresh context and give findings only: never edit, commit, stash, check out or otherwise change files or git state here; the worker owns this folder.",
    o.issue.body ? `The issue:\n\n${o.issue.body}` : "",
    said.length ? "What Jacob said about it in its thread:\n\n" + said.map((r) => r.text).join("\n\n") : "",
    `The work is on branch ${o.branch}, checked out in this folder. Its changes: \`git diff ${o.base}...HEAD\` (${o.base} is where it started), plus anything uncommitted (\`git status\`).`,
    "Check it against the issue: does it do what was asked, is it correct, does it break anything, is it tested? Run the project's tests and checks (its README or package scripts say how).",
    o.last
      ? `This is review ${o.round} of ${ROUNDS}. The last review asked for:\n\n${o.last.findings}\n\nThe worker answered:\n\n${o.last.answer}\n\nCheck those were fixed, or soundly declined; raise anything new only if it matters.`
      : "",
    "End with your verdict as your final message. Its first line is exactly one of:\nVERDICT: approve\nVERDICT: changes\nFor changes, then the findings as a short list, most important first: what's wrong, where (file:line), and why it matters. Leave out nits and style. For approve, a few lines on what you checked.",
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The latest review verdict in a thread, with the reviewer's findings. */
export function lastVerdict(replies: Reply[]): Reply | null {
  return [...replies].reverse().find((r) => r.kind === "review") ?? null
}
