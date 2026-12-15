// Landing an approved issue (DEV-10480, out of src/runner.ts). Where the project has pull requests
// off (prs, DEV-12608), Jacob's approval (`a`) is the merge (with them on, it opens a draft pull
// request instead: src/runner/pr.ts, which a failure leaves to notLanded here as a landing's does): the issue's branch is rebased onto main (a sub-issue's onto its
// parent's branch, the base its review diffed against) in its worktree, the project's tests run (unless the board saw them pass on exactly that code, DEV-14206), main
// is fast-forwarded (pushed first when the root says push=true; in a team's repo, only once the leak
// check passes, DEV-12806), and the issue goes to Done, which
// clears up as usual. A rebase or tests that fail land nothing: the issue goes back to In Progress,
// to the same agent, with the error in the thread. One landing at a time per repo, in the background,
// so turns are still watched while tests run (label merge). His approval stands through such a fix
// (DEV-10841, src/approval.ts; labels approved, approved.at): when the reviewer passes it, it lands
// without a second `a`. src/land.ts does the git; src/notes.ts has the words.

import { afterFailure, approvedLabels, dropsOf, lighterAfter } from "../approval"
import { land, LandError, tail, type Landed } from "../land"
import { andList, isOn, type Issue } from "../model"
import { afterNotLanded, approvedBy, landedLabels, landedText, notLandedForWorker, type Approver } from "../notes"
import { stateDir } from "../requests"
import { defaultSlots, slotsDir } from "../slots"
import { persist } from "../writes"
import { ISSUE_CLI, waitsForYou, yourReview, type Ctx } from "./context"
import { clearUp } from "./clear-up"
import { marked, watchLate } from "./late"
import { toAgent } from "./messages"
import { giveBack, toPr } from "./pr"
import { APPROVED, APPROVED_BASE, APPROVED_DROP, APPROVED_FAILS, APPROVED_HEAD, APPROVED_LABELS, AUTHOR, REBASE_LABELS, REVIEW_REBASE, REVIEW_SKIP, SCOPE, BRANCH, KIND, KINDS, MERGE, MERGE_AT, PR_OPENING, PUSH, REVIEW, REVIEWER, REVIEW_BY, REVIEW_DUE, REVIEW_FIX, REVIEW_ROUND, STATUS, TEST, TURN, TURN_NOTE, UNDELIVERED_LABELS, WAITING_LABELS, WHY, labelText, type Label } from "../labels"

/** An issue cleared to land while its worker was mid-turn (review=handoff) lands once that turn is
 *  over, its reply posted or its tab gone; with pull requests on, its worker is then asked for its
 *  pull request's description (src/runner/pr.ts). One cleared by Jacob's approval is his again when
 *  he took that back meanwhile: one standing through a fix (`jacob`), or his `a` given mid-turn
 *  (`you`, whose approved label is kept until then even where approval=each-time, so a message or
 *  `x` meanwhile, which take it off, are seen). The turn closes in the same write as what comes
 *  next, so a runner stopped between them, or a write the board doesn't take, leaves the turn open
 *  and the next look does all of it again. */
export async function landWaiting(c: Ctx, issue: Issue) {
  const who = c.store.labelOf(issue.id, REVIEW_BY)
  const stands = c.standing(issue)
  const takenBack = (who === "jacob" && !stands) || (who === "you" && c.store.labelOf(issue.id, APPROVED) !== "jacob")
  if (takenBack) return c.store.label(issue.id, yourReview(), [REVIEW_BY, TURN, TURN_NOTE, REVIEW_SKIP, ...APPROVED_LABELS])
  const by: Approver = who === "jacob" ? { stands: stands! } : who === "you" ? "you" : who === "agent" ? "agent" : "none"
  // His `a` given mid-turn saved the needs he said to drop (toPr): they go on with it.
  const drop = who === "you" ? dropsOf(c.store.labelOf(issue.id, APPROVED_DROP), c.store.openNeeds(issue.id)) : []
  if (c.stagesFor(issue).prs) return toPr(c, issue, "", by, drop, [TURN, TURN_NOTE, REVIEW_BY])
  await startLanding(c, issue, c.repoOf(issue), by, [], [REVIEW, REVIEW_BY, REVIEW_DUE, TURN])
}

/** A landing interrupted by a restart leaves its label behind: it goes, and the issue is Jacob's
 *  again (approve again). */
export function unstick(c: Ctx) {
  for (const issue of c.store.issues()) {
    const key = `cut-off:${issue.id}:${c.store.labelOf(issue.id, MERGE_AT)}`
    if (!issue.merging || c.merging.has(issue.id) || c.refused.has(key)) continue
    c.merging.add(issue.id) // until the labels are written, so it's done once
    // A pull request's opening cut off (src/runner/pr.ts) is his review again, as a landing's is.
    const back = giveBack(c, issue.id)
    void c.store
      .label(issue.id, { ...waitsForYou(), ...back.set }, [MERGE, MERGE_AT, REVIEW_BY, ...PR_OPENING, ...back.unset, REVIEW_SKIP, ...APPROVED_LABELS])
      .then(() => c.fail(`${issue.key}'s merge or pull request was cut off (the runner stopped, or it failed partway): approve it again`))
      .catch((err) => c.notTaken(issue, key, `give ${issue.key} back to you after its merge was cut off`, err))
      .finally(() => c.merging.delete(issue.id))
  }
}

/** Who let it land, as a landing's `by` label says it (src/events.ts): jacob, the reviewer's
 *  profile, or none. */
const approverName = (c: Ctx, issue: Issue, by: Approver) => (by === "you" || typeof by === "object" ? "jacob" : by === "agent" ? (c.store.labelOf(issue.id, REVIEWER) ?? c.config.reviewer) : "none")

/** Jacob approved. With pull requests on, it goes to a draft pull request (src/runner/pr.ts); else
 *  it lands on main in the background (one at a time per repo), then Done. `repo` is the issue's repo
 *  folder. */
export async function approve(c: Ctx, issue: Issue, repo: string, drop: string[] = []) {
  // A reviewer starting in the background (a review that waited for room, DEV-13287): its labels
  // land first, so a landing's Done isn't undone by them. Then it's approved as with a reviewer at work.
  const starting = c.reviewStarts.get(issue.id)
  if (starting) {
    await starting.catch(() => {})
    issue = c.store.find(issue.id) ?? issue
  }
  // Approved again while it lands (a second screen's `a`, DEV-10160): the same approval, not a failure.
  if (c.merging.has(issue.id) || issue.merging) return c.log(`${issue.key} was approved again while it lands: nothing more to do`)
  if (issue.status !== "review") throw new Error(`${issue.key} isn't in review`)
  if (c.stagesFor(issue).prs) return toPr(c, issue, "Approved", "you", drop)
  return startLanding(c, issue, repo, "you", drop)
}

/** Lands it in the background (one at a time per repo), then Done. `by`: who approved it (Jacob,
 *  the reviewer, or nobody when no stage is on), which the thread says. Jacob's `a` is kept on the
 *  issue from here, so it can stand if this landing fails (src/approval.ts); the reviewer's keeps
 *  the count of landings failed since (approved.fails), which caps its lighter reviews after a rebase
 *  (DEV-14231). `off`: labels that go in the same write. Throws, landing nothing, when the board
 *  doesn't take that. */
export async function startLanding(c: Ctx, issue: Issue, repo: string, by: Approver, drop: string[] = [], given: readonly Label[] = []) {
  // A review that waited for room (DEV-13287) doesn't any more, whichever way this landing ends.
  const due = c.store.labelOf(issue.id, REVIEW_DUE) !== null ? [...given, REVIEW_DUE] : given
  // Jacob's own `a` is his review: a skip a hand-off left (review.skip, DEV-14231) isn't this landing's.
  const off = by === "you" && c.store.labelOf(issue.id, REVIEW_SKIP) !== null ? [...due, REVIEW_SKIP] : due
  const his = yourReview()
  await c.refuseNoRepo(issue, "merge", his, off.filter((k) => !(k in his)))
  c.merging.add(issue.id)
  const now = new Date().toISOString()
  const set: Record<string, string> = { [MERGE]: "running", [MERGE_AT]: now, ...(by === "you" && c.keeps(issue) ? approvedLabels(now, drop) : {}) }
  if (typeof by === "object") drop = dropsOf(c.store.labelOf(issue.id, APPROVED_DROP), c.store.openNeeds(issue.id))
  try {
    const kept: readonly string[] = by === "agent" ? [APPROVED_FAILS] : []
    await c.label(issue.id, set, [...WAITING_LABELS, ...off, ...(typeof by === "object" ? [] : APPROVED_LABELS.filter((k) => !(k in set) && !kept.includes(k)))])
  } catch (err) {
    c.merging.delete(issue.id)
    throw err
  }
  const job = (c.landings.get(repo) ?? Promise.resolve())
    .then(() => landIt(c, issue.id, repo, by, drop))
    .catch((err) => c.fail(`couldn't merge ${issue.key}: ${(err as Error).message}`))
    .finally(() => c.merging.delete(issue.id))
  c.landings.set(repo, job)
}

async function landIt(c: Ctx, id: string, repo: string, by: Approver, drop: string[]) {
  const issue = c.store.find(id)
  if (!issue) return
  // He took his standing approval back while this waited for another landing in the repo.
  if (typeof by === "object" && !c.standing(issue)) return c.label(id, yourReview(), [MERGE, MERGE_AT, REVIEW_DUE, REVIEW_SKIP, ...APPROVED_LABELS])
  const branch = c.store.labelOf(id, BRANCH)
  if (!branch) {
    await c.note(issue, `${approvedBy(by)}. It has no branch, so there's nothing to merge.`, { [AUTHOR]: "runner" })
    return toDone(c, issue, repo, drop)
  }
  const project = c.projectOf(issue)
  let r: Landed
  try {
    c.log(`landing ${issue.key} (${branch})`)
    const parent = c.store.parentBranchOf(issue) // a sub-issue lands on its parent's branch
    // With pull requests on only a sub-issue lands, on its parent's branch: never main (DEV-12682).
    // A team's repo (DEV-12806): what push=true would send is checked for the board first.
    r = await land({ repo, branch, parent, push: isOn(c.store.projectLabel(project, PUSH)), leaks: c.isPrivate(issue) ? c.leakRules() : null, test: c.store.projectLabel(project, TEST), slots: { dir: slotsDir(c.stateDir ?? stateDir()), n: c.config.testSlots ?? defaultSlots() }, main: !c.stagesFor(issue).prs, evidence: c.stateDir ?? stateDir() })
  } catch (err) {
    const e = err instanceof LandError ? err : new LandError("repo", (err as Error).message)
    return notLanded(c, issue, branch, e, by, [], true)
  }
  // Cleared without a review: the hand-off only rebased the approved commits (DEV-14231).
  const skipped = c.store.labelOf(id, REVIEW_SKIP) === "identical"
  await c.note(issue, landedText(branch, r, by, skipped), { ...landedLabels(r, approverName(c, issue, by), typeof by === "object" ? by.stands : null), ...(skipped ? { [SCOPE]: "identical" } : {}) }, `merged:${id}:${r.to}`)
  c.log(r.already ? `${issue.key} was already on ${r.base}` : `landed ${issue.key} on ${r.base} (${r.to.slice(0, 7)})`)
  // It has landed whatever the board says now; an issue left in review is his to approve again, which
  // finds nothing more to merge (unstick).
  await toDone(c, issue, repo, drop).catch((err) => c.fail(`${issue.key} landed, but not everything after it worked: ${(err as Error).message}`))
}

/** Into Done after landing (or its pull request merging, src/runner/pr-poll.ts: `set` labels it
 *  merged in the same write): what Jacob said to drop goes first, then it clears up as a move to
 *  Done does. The task completes on the next look (settle). */
export async function toDone(c: Ctx, issue: Issue, repo: string, drop: string[], set: Record<string, string> = {}) {
  if (drop.length) {
    try {
      await persist(() => c.store.dropNeeds(issue.id), c.deps.waits)
      const them = andList(drop.map((n) => c.store.keyOf(n)))
      await c.note(issue, `Approved while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`, { [AUTHOR]: "runner" })
    } catch (err) {
      c.fail(`${issue.key} landed, but what it waits on couldn't be dropped, so its task waits: ${(err as Error).message}`)
    }
  }
  await c.label(issue.id, { [STATUS]: "done", ...set }, [...WAITING_LABELS, REVIEW, REVIEW_FIX, REVIEW_DUE, REVIEW_SKIP, REVIEW_REBASE, MERGE, MERGE_AT, ...APPROVED_LABELS])
  await clearUp(c, issue, repo)
}

/** It didn't land, or (pull requests on) its pull request wasn't opened. A rebase that conflicts,
 *  tests that fail, uncommitted work, or (a team's repo, before its pull request or push=true's
 *  push) a leak in its commits are the worker's to fix: back to In Progress, the error to the same
 *  agent. Anything else (main moved, a push refused, gh failing) is Jacob's: it stays in his review,
 *  with the error in the thread. His approval stands through the worker's fix (src/approval.ts),
 *  until landing has failed too often: then it's his. A rebase that conflicted keeps what was
 *  approved (approved.head, approved.base), so the worker's rebase gets a lighter review (DEV-14231,
 *  lighterAfter). */
export async function notLanded(c: Ctx, issue: Issue, branch: string, e: LandError, by: Approver, off: readonly Label[] = [], local = false) {
  const out = e.output ? `\n\n\`\`\`\n${tail(e.output).replace(/```/g, "ˋˋˋ")}\n\`\`\`` : ""
  const worker = c.blockOf(issue)
  const running = !!worker && c.rows.has(worker)
  const workers = e.step === "rebase" || e.step === "tests" || e.step === "dirty" || e.step === "leak"
  const fails = (Number(c.store.labelOf(issue.id, APPROVED_FAILS)) || 0) + 1
  const then = afterFailure({ approved: !!c.standing(issue), agentReview: c.stagesFor(issue).agent, fails })
  const where = !workers ? "It stays in your review: approve again once that's sorted." : afterNotLanded(then, running ? (issue.agent ?? "its agent") : null)
  // A landing (`local`: landIt, on main or, with pull requests on, a sub-issue's parent's branch)
  // didn't merge, or (a team's repo, DEV-12806) a leak stopped push=true's push; anything else is a
  // pull request's opening (src/runner/pr.ts), which pushes nothing.
  const leak = e.step === "leak" || e.step === "inherited"
  const pr = !local
  const didnt = pr ? "but it can't go to a pull request" : leak ? "but it can't be pushed to the team" : "but it didn't merge"
  const nothing = e.step === "github" && /is pushed/.test(e.message) ? "" : pr || leak ? "Nothing was pushed. " : "Nothing landed. "
  await c.note(issue, `**${approvedBy(by)}, ${didnt}**: ${e.message}. ${nothing}${where}${out}`, { [AUTHOR]: "runner", [KIND]: KINDS.mergeFailed, [WHY]: labelText(e.message, 200) })
  c.log(`${issue.key} didn't land: ${e.message}`)
  const now = new Date().toISOString()
  // His to sort out even where his review is off: there's no one else.
  // A pull request's opening (src/runner/pr.ts), over, and what its caller closes in the same write.
  const pending = [REVIEW_BY, ...PR_OPENING, ...off.filter((k) => k !== TURN)]
  if (!workers || then === "too-often") return c.label(issue.id, yourReview(now), [MERGE, MERGE_AT, REVIEW_DUE, REVIEW_SKIP, ...pending, ...(off.includes(TURN) ? [TURN] : []), ...APPROVED_LABELS])
  const stands = then === "stands"
  const light = !!e.approved && lighterAfter({ step: e.step, then, reviewer: by === "agent" && c.stagesFor(issue).agent, fails })
  const set: Record<string, string> = { [STATUS]: "progress", ...(stands || light ? { [APPROVED_FAILS]: String(fails) } : {}), ...(light ? { [APPROVED_HEAD]: e.approved!.head, [APPROVED_BASE]: e.approved!.base } : {}) }
  const unset = [REVIEW, REVIEW_FIX, REVIEW_ROUND, REVIEW_DUE, REVIEW_SKIP, REVIEW_REBASE, MERGE, MERGE_AT, ...pending, ...(stands ? (light ? [] : REBASE_LABELS) : APPROVED_LABELS.filter((k) => !(k in set)))]
  if (!running) return c.label(issue.id, { ...set, ...waitsForYou(now) }, [...unset, ...(off.includes(TURN) ? [TURN] : [])])
  await c.label(issue.id, { ...set, [TURN]: now }, [...unset, ...WAITING_LABELS, ...UNDELIVERED_LABELS])
  try {
    await toAgent(c, worker!, notLandedForWorker(issue.key, branch, e.base ?? c.store.parentBranchOf(issue) ?? "main", e, ISSUE_CLI, stands, c.privateFor(issue), pr, light))
    c.log(`sent ${issue.key}'s merge error to its agent`)
  } catch (err) {
    c.fail(`couldn't send ${issue.key}'s merge error to its agent: ${(err as Error).message}`)
    const mark = marked(err, "merge-error", now) // pasted, it may still arrive (src/runner/late.ts)
    await c.label(issue.id, { ...waitsForYou(), ...mark }, [TURN])
    watchLate(c, issue, err, mark)
  }
}
