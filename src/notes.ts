// What the runner writes in a thread, and tells a worker, about a landing or a worktree's setup
// (src/runner.ts posts them). Pure, so the words are tested without a board: test/land.test.ts,
// test/events.test.ts. src/starting.ts reads a landing's commits back out of landedText
// (landedCommits), so its wording is a format, not only prose.

import { RETRIES } from "./approval"
import { dated } from "./events"
import type { HookRun } from "./hooks"
import {
  type Landed,
  type LandError,
  tail,
} from "./land"
import {
  type Private,
  privateRule,
} from "./leak"
import { andList } from "./model"
import type { Link } from "./pr-link"
import type { PrMove } from "./pr-state"
import {
  EDIT_FILES,
  EDIT_LINES,
} from "./rebase"
import {
  ALREADY,
  AUTHOR,
  BY,
  COMMITS,
  INTO,
  KIND,
  KINDS,
  LINK,
  PR,
  PR_EVENT,
  PR_URL,
  PUSHED,
  STANDS,
  TESTS_AT,
  VIA,
} from "./labels"

/** Who let it land: Jacob (`a`), the reviewer (his review off), or no one (every stage off). Jacob's
 *  approval from before a fix the reviewer passed (src/approval.ts) is the time he gave it. */
export type Approver = "you" | "agent" | "none" | { stands: string }
export const approvedBy = (by: Approver) =>
  typeof by === "object" ? `Your approval from ${dated(by.stands)} stands and the reviewer passed the fix` : by === "you" ? "Approved" : by === "agent" ? "Approved by the reviewer (your review is off)" : "Not reviewed (review is off for this project)"
const andMerged = (by: Approver) => `${approvedBy(by)}${typeof by === "object" ? ": merged" : " and merged"}`

/** A landing's labels: the facts its event line shows (src/events.ts). `by`: jacob, the reviewer's
 *  profile, or none; `stands`: when he approved, if that was before a fix; tests.at: when its tests
 *  had passed on exactly this code, so they weren't run again (DEV-14206). */
export function landedLabels(r: Landed, by: string, stands: string | null = null): Record<string, string> {
  return {
    ...(r.already ? { [ALREADY]: "yes" } : {}),
    [AUTHOR]: "runner",
    [BY]: by,
    [COMMITS]: String(r.commits),
    [INTO]: r.base,
    [KIND]: KINDS.merged,
    ...(r.pushed ? { [PUSHED]: "yes" } : {}),
    ...(stands ? { [STANDS]: stands } : {}),
    ...(r.passed ? { [TESTS_AT]: r.passed } : {}),
  }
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
  const tests = r.passed
    ? `the tests had passed on exactly this code at ${dated(r.passed)} (run by the board), so they weren't run again`
    : r.test
      ? `the tests passed (\`${r.test.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "")}\`)`
      : "no tests to run (the project has none: label test=<command> on its root names some)"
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
 *  fix. `then`: what becomes of Jacob's approval (src/approval.ts); `agent`: its name, when it runs;
 *  `open`: its pull request is open (DEV-12697), so the fix is pushed to it rather than merged. */
export function afterNotLanded(then: "stands" | "too-often" | "none", agent: string | null, open = false): string {
  if (then === "too-often") return `It has failed ${RETRIES + 2} times since you approved it, so your approval no longer stands and it's in your review: \`a\` tries again, \`x\` says what to change.`
  const back = agent ? `It's back In Progress, with the error sent to ${agent}.` : "It's back In Progress, but its agent isn't running: A starts one."
  const goes = open ? "it's pushed to the same pull request" : "it merges"
  return then === "stands" ? `${back} Your approval stands: once the reviewer passes the fix, ${goes} without asking you again. A message from you, a move or \`R\` takes it back.` : back
}

/** How the merge error for a failed landing's tests starts, as the worker gets it: what a turn's
 *  prompt must still start with for the runner to land it again (landAgain, DEV-14988). */
export const mergeErrorStart = (key: string) => `Jacob approved your work on ${key}, but it didn't merge:`

/** What notLandedForWorker() is told: a field a line, in name order. */
export type NotLandedNote = {
  /** The issue's branch. */
  branch: string
  /** The command it hands off with. */
  cli: string
  /** Why it didn't land: the step, in a sentence, and the output. */
  error: LandError
  /** The issue's key. */
  key: string
  /** A rebase alone gets a lighter review (DEV-14231), so it is told to hand off only the rebase, with
   *  what main needs beyond the conflicts (DEV-15075). No unless it says. */
  light?: boolean
  /** Its open pull request's branch is brought up to date by merging its base in (pr.update=merge,
   *  DEV-12697), so a conflict is resolved the same way. No unless it says. */
  merge?: boolean
  /** The branch it was landing on (main, or a sub-issue's parent's). */
  onto: string
  /** Its pull request's number, when that is open already (DEV-12697): its checks failed, it couldn't
   *  be brought up to date, or a fix couldn't be pushed to it. Null unless it says. */
  open?: number | null
  /** It was on its way to a pull request (DEV-12682), so nothing was pushed, a leak (DEV-12676) or
   *  anything else; a leak otherwise stops push=true's push of main (DEV-12806). Yes unless it says. */
  pr?: boolean
  /** Where the repo is a team's, the rule again, since the note asks for commits, a sub-issue's landing
   *  on its parent's branch included. Null where it isn't. */
  priv?: Private | null
  /** The tests failed on a commit the runner lands again if the worker's turn ends with the branch
   *  unchanged (DEV-14988). No unless it says. */
  retry?: boolean
  /** Jacob's approval stands through the fix, so the reviewer's is all it needs. No unless it says. */
  stands?: boolean
}

/** What the worker is told when Jacob's approval didn't land because of its branch: a paragraph a
 *  function, in the order it reads them, the empty ones left out. */
export function notLandedForWorker({
  light = false,
  merge = false,
  open = null,
  pr = true,
  priv = null,
  retry = false,
  stands = false,
  ...rest
}: NotLandedNote): string {
  const o: NotLandedFacts = { ...rest, light, merge, open, pr, priv, retry, stands }
  return [
    whatHappened(o),
    whatItSaid(o),
    howToFix(o),
    teamsRule(o),
    onlyTheRebase(o),
    nothingToFix(o),
    handOffAgain(o),
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** NotLandedNote with what it left out filled in, for its paragraphs. */
type NotLandedFacts = Required<NotLandedNote>

function whatHappened({ error, key, onto, open, pr }: NotLandedFacts): string {
  if (open !== null && error.step === "checks") return `${error.message.replace(/^its checks/, `The checks on your pull request for ${key} (PR #${open})`)}. Fixing them is yours; Jacob doesn't need to see it first.`
  if (open !== null) return `Your pull request for ${key} (PR #${open}) couldn't be updated: ${error.message}. Nothing was pushed.`
  if (pr) return `Jacob approved your work on ${key}, but it can't go to a pull request: ${error.message}. Nothing was pushed.`
  if (error.step === "leak") return `Jacob approved your work on ${key}, but it can't be pushed to the team's ${onto}: ${error.message}. Nothing was pushed.`
  return `${mergeErrorStart(key)} ${error.message}. Nothing landed on ${onto}.`
}

function whatItSaid({ error }: NotLandedFacts): string {
  if (!error.output) return ""
  // Every failing check's log, not only the last one's tail (DEV-12697).
  if (error.step === "checks") return `What they said:\n\n${tail(error.output, 120, 8000)}`
  return `${error.step === "leak" ? "What names it:" : "The output:"}\n\n${tail(error.output)}`
}

/** What to change, by the step it stopped at. */
function howToFix({ branch, error, merge, onto, open }: NotLandedFacts): string {
  if (error.step === "checks") return `Find the cause in the logs and fix it on ${branch}, in new commits on top (the pull request's commits are the team's to read, so don't rewrite them), and check the tests pass. Don't push: the runner pushes.`
  if (open !== null && error.step === "rebase" && merge) return `Merge ${onto} into your branch yourself (\`git merge ${onto}\`: the team doesn't want its commits rewritten), resolve the conflicts, and check the tests still pass. Don't push: the runner pushes.`
  if (open !== null && error.step === "rebase") return `Rebase your branch onto ${onto} yourself (\`git rebase ${onto}\`), resolve the conflicts, and check the tests still pass. Don't push: the runner pushes.`
  if (error.step === "rebase") return `Rebase your branch onto ${onto} yourself (\`git rebase ${onto}\`), resolve the conflicts, and check the tests still pass.`
  if (error.step === "tests") return `Your branch is now rebased onto ${onto} (the rebase worked), and the tests fail there. Fix them on ${branch}.`
  if (error.step === "leak")
    return `Take the board out of each, in the commit that brought it: every commit on ${branch} is pushed, so a commit on top that removes it isn't enough. Fix each line or file name in the commit that added it (\`git commit --fixup <commit>\`, then \`GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash ${onto}\`), reword the messages, or squash the branch into commits with clean messages, until no commit's message, line or file name names the board, its keys, its name or its links.`
  return "Commit (or drop) your uncommitted changes."
}

function teamsRule({ priv }: NotLandedFacts): string {
  return priv ? privateRule(priv.keys, priv.linear) : ""
}

/** For a lighter review of the rebase alone (DEV-14231, DEV-15075). */
function onlyTheRebase({ light, onto }: NotLandedFacts): string {
  if (!light) return ""
  return `Hand off only the rebase, with no new work: keep the approved commits (no commit added, dropped, moved or squashed), resolve the conflicts, and change beyond them only what ${onto}'s changes make necessary (a name, a call, a test expectation), in the commit it belongs to, saying each in your hand-off. Then the reviewer reads only what differs from the approved commits, and when the patches come out the same as approved it lands with no review at all; more than a rebase needs (over ${EDIT_LINES} lines or ${EDIT_FILES} files beyond the conflicts) gets a full review again.`
}

/** DEV-14988: a failure from outside the code (the machine, a flaky test) has nothing to fix. */
function nothingToFix({ branch, cli, retry }: NotLandedFacts): string {
  if (!retry) return ""
  return `If the failure came from outside the code (the machine running out of processes, say, or a flaky test) and the tests pass now with nothing changed, leave ${branch} as it is (no commit, no rebase, nothing uncommitted) and end your turn saying so, without \`${cli} ready\`: the runner lands it again by itself. That's once: if the tests fail again on the same commit, fix it and hand off.`
}

/** The command that hands it off, and what follows. */
function handOffAgain({ cli, light, open, pr, retry, stands }: NotLandedFacts): string {
  const goes = open !== null ? "is pushed to the same pull request" : pr ? "goes on to its pull request" : "merges"
  const then = light
    ? `the reviewer reads what the rebase changed, and when it passes it merges${stands ? " (Jacob's approval stands)" : ""}.`
    : stands
      ? `the reviewer reads the fix, and when it passes it ${goes} (Jacob's approval stands). Change only what the fix needs.`
      : open !== null
        ? `it goes through review again, then is pushed to the same pull request.`
        : "it goes through review again."
  return `${retry ? "Otherwise, commit" : "Then commit"} and hand off again with \`${cli} ready "what you changed"\`: ${then}`
}

// ---- a pull request (DEV-12682), with pull requests on

/** What the worker is told when its work is approved in a project with pull requests on: write the
 *  pull request's description, for the team, to `file` (in its worktree's git folder, so never
 *  committed). One turn, marked so its answer isn't taken as more work or a hand-off (label pr.text).
 *  `title`: the PR's title, which the runner sets; `template`: the repo's pull request template, when
 *  it has one; `closes`: the Linear keys the runner adds a `Closes` line for; `leaked`: what named
 *  the board in the description it wrote last time, when this asks again. */
export function prTextForWorker(o: {
  closes: string[]
  file: string
  leaked?: string | null
  priv: Private
  template: string | null
  title: string
}): string {
  return [
    o.leaked
      ? `The description you wrote for this work's pull request names the board, so it wasn't opened: ${o.leaked}. Write it again, without that.`
      : "Jacob approved your work on this issue. Before the runner opens its pull request (a draft, on GitHub), write the pull request's description.",
    "Write it for the team that will review it, who know nothing of this board or its issue: what changed and why, and how it was tested. Plain Markdown, as short as it can be while saying that.",
    o.template ? `The repo has a pull request template, \`${o.template}\`: follow it, filling in its sections (leave out any that don't apply).` : "",
    `The runner sets the title (\`${o.title}\`)${o.closes.length ? ` and adds \`Closes ${o.closes.join(", ")}\` at the end` : ""}: write only the body, without a title line.`,
    privateRule(o.priv.keys, o.priv.linear),
    `Write it to \`${o.file}\` (in the worktree's git folder, so it's never committed). Don't commit, push or change anything else, and don't run \`issue ready\`: this isn't a hand-off, and the work has been reviewed already. When the file is written, reply in a line.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** A pull request's title (DEV-12564, The PR's text): the Linear key and the issue's title, so Linear
 *  links it; else the title alone. Never the board's key. */
export const prTitle = (title: string, linear: string | null) => (linear ? `${linear} ${title}` : title)

/** Its body: the worker's text, then `Closes` and the Linear keys it finishes (the issue's, and each
 *  sub-issue's that landed on its branch), which Linear moves when it merges. */
export function prBody(text: string, closes: string[]): string {
  return closes.length ? `${text.trim()}\n\nCloses ${closes.join(", ")}` : text.trim()
}

/** What the thread says of a draft pull request opened (or found open, after a restart). Its event
 *  line comes from the labels (src/events.ts); the text, folded under it, has the address, which gx
 *  opens. */
export function prOpenedText(o: {
  branch: string
  by: Approver
  commits: number
  found: boolean
  number: number
  onto: string
  test: string | null
  url: string
}): string {
  const tests = o.test ? `the tests passed (\`${o.test.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "")}\`)` : "no tests to run"
  const what = o.found ? `its draft PR #${o.number} was open already` : `draft PR #${o.number} opened`
  return `**${approvedBy(o.by)}: ${what}**: ${o.url}\n\n${o.branch} rebased onto ${o.onto}, ${tests}, and pushed (${o.commits} commit${o.commits === 1 ? "" : "s"}). It's yours until you mark it ready for review.`
}

/** A pull request's event labels: what happened, its number and address, and how many commits (on
 *  its opening) or who did it (on a move the poll saw, DEV-12691). */
export function prLabels(event: "opened", number: number, url: string, commits: number): Record<string, string>
export function prLabels(event: Exclude<PrMove, "merged">, number: number, url: string, by: string | null): Record<string, string>
export function prLabels(event: "opened" | Exclude<PrMove, "merged">, number: number, url: string, more: number | string | null): Record<string, string> {
  const extra: Record<string, string> = typeof more === "number" ? { [COMMITS]: String(more) } : more ? { [BY]: more } : {}
  return {
    [AUTHOR]: "runner",
    [KIND]: KINDS.pr,
    [PR]: String(number),
    [PR_EVENT]: event,
    [PR_URL]: url,
    ...extra,
  }
}

/** Jacob's `a` on a draft didn't mark it ready (DEV-12700): gh's reason, and that it's still his. */
export function prReadyFailedText(number: number, why: string): string {
  return `**Couldn't mark PR #${number} ready for review**: ${why}\n\nIt's still a draft, and yours: \`a\` tries again, or mark it ready on GitHub.`
}

/** A PR linked to an issue by its Linear key or branch (DEV-12726), what became of it after, as the
 *  thread says it: linked (its line `◇ PR #21 by sam is linked (ENG-482)`), unlinked (closed without
 *  merging: it drops out), or merged while it only referred to the issue. Its labels: kind=pr, event,
 *  pr, url, by (its author, or who merged it), link (close or ref), via (what named it). */
export function prLinkLabels(event: "linked" | "merged" | "unlinked", o: { number: number; url: string; by: string | null; how: Link; via: string }): Record<string, string> {
  return {
    [AUTHOR]: "runner",
    ...(o.by ? { [BY]: o.by } : {}),
    [KIND]: KINDS.pr,
    [LINK]: o.how,
    [PR]: String(o.number),
    [PR_EVENT]: event,
    [PR_URL]: o.url,
    [VIA]: o.via,
  }
}
export function prLinkText(event: "linked" | "merged" | "unlinked", o: { number: number; url: string; by: string | null; how: Link; via: string; title: string; moves: boolean }): string {
  const pr = `PR #${o.number}`
  if (event === "unlinked") return `**${pr} was closed without merging**: ${o.url}\n\nIt no longer counts towards this issue.`
  if (event === "merged") return `**${pr} was merged${o.by ? ` by ${o.by}` : ""}**: ${o.url}\n\nIt only referred to this issue, so nothing moves.`
  const what = o.how === "close" ? `it closes this issue: once every PR that closes it has merged, ${o.moves ? "it's Done" : "you're asked whether it's Done"}` : "it only refers to this issue: it never finishes it"
  return `**${pr}${o.by ? ` by ${o.by}` : ""} is linked to this issue** by ${o.via}: ${o.url}\n\n"${o.title}": ${what}. Nothing else moves.`
}

/** What the thread says when the poll sees a PR move on GitHub (DEV-12691): marked ready, a draft
 *  again, closed without merging, reopened. `by`: who, when GitHub says. Its line comes from the labels
 *  (src/events.ts); this, folded under it, has the address and what it means for the issue. */
export function prMovedText(move: Exclude<PrMove, "merged">, o: { number: number; url: string; by: string | null; draft: boolean }): string {
  const by = o.by ? ` by ${o.by}` : ""
  const pr = `PR #${o.number}`
  if (move === "ready") return `**${pr} was marked ready for review${by}**: ${o.url}\n\nIt's the team's now: they review and merge it on GitHub.`
  if (move === "draft") return `**${pr} is a draft again**${o.by ? ` (${o.by} made it one)` : ""}: ${o.url}\n\nIt's yours: mark it ready for review when it is.`
  if (move === "closed") return `**${pr} was closed without merging${by}**: ${o.url}\n\nNothing moves. Write to its agent to go on (once you approve again, a new pull request opens), \`>\` moves it to Done without landing, or cancel it.`
  return `**${pr} was reopened${by}**: ${o.url}\n\n${o.draft ? "It's a draft, so it's yours: mark it ready for review when it is." : "It's ready for review, so it's the team's."}`
}

/** What a closing PR's merge does to its issue (DEV-12726): Done, waits for the other PRs that close
 *  it (Linear's rule: Done when the last merges), or asks Jacob (a PR merged while the issue wasn't its
 *  PR's). */
export type MergedThen = { done: true } | { waits: number[] } | { ask: true }

/** A PR merged on GitHub (DEV-12691): the event (KINDS.merged, with the PR's number) and its labels,
 *  into, by (who merged it) and pr, as a landing's are. `then`: what it does to the issue. */
export function prMergedText(o: { number: number; url: string; by: string | null; into: string; commits: number | null; then?: MergedThen }): string {
  const n = o.commits === null ? "" : ` (${o.commits} commit${o.commits === 1 ? "" : "s"})`
  const then = o.then ?? { done: true }
  const next =
    "waits" in then
      ? `It waits for ${andList(then.waits.map((w) => `PR #${w}`))}, which close${then.waits.length === 1 ? "s" : ""} it too: it's Done when the last of them merges.`
      : "ask" in then
        ? "No other PR that closes it is open, but it wasn't with its pull request, so whether it's Done is yours: enter on its row in Needs you."
        : "Done: its task completes, and its tab and worktree are cleared up."
  return `**PR #${o.number} was merged${o.by ? ` by ${o.by}` : ""} into ${o.into}**${n}: ${o.url}\n\n${next}`
}
export function prMergedLabels(o: { number: number; url: string; by: string | null; into: string; commits: number | null }): Record<string, string> {
  return {
    [AUTHOR]: "runner",
    [BY]: o.by ?? "someone",
    ...(o.commits === null ? {} : { [COMMITS]: String(o.commits) }),
    [INTO]: o.into,
    [KIND]: KINDS.merged,
    [PR]: String(o.number),
    [PR_URL]: o.url,
  }
}
