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
// without a second `a`. src/land.ts does the git; src/notes.ts has the words. Once main has moved
// in its checkout, the repo's landed hook runs there (src/runner/landed.ts, DEV-14321).

import {
  afterFailure,
  approvedLabels,
  dropsOf,
  lighterAfter,
} from "../approval"
import {
  land,
  type Landed,
  LandError,
  tail,
} from "../land"
import {
  andList,
  isOn,
  type Issue,
} from "../model"
import {
  afterNotLanded,
  approvedBy,
  type Approver,
  landedLabels,
  landedText,
  notLandedForWorker,
} from "../notes"
import { prList } from "../pr-link"
import { stateDir } from "../requests"
import {
  defaultSlots,
  slotsDir,
} from "../slots"
import { persist } from "../writes"
import { git } from "../git"
import {
  type Ctx,
  ISSUE_CLI,
  waitsForYou,
  yourReview,
} from "./context"
import { clearUp } from "./clear-up"
import { landedHook } from "./landed"
import {
  marked,
  watchLate,
} from "./late"
import { toAgent } from "./messages"
import { skipHolds } from "./rebase"
import {
  giveBack,
  toPr,
} from "./pr"
import {
  APPROVED,
  APPROVED_BASE,
  APPROVED_DROP,
  APPROVED_FAILS,
  APPROVED_HEAD,
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  KIND,
  KINDS,
  type Label,
  labelText,
  LANDED,
  LANDED_PUSHED,
  LANDED_SHA,
  MERGE,
  MERGE_AGAIN,
  MERGE_AT,
  MERGE_BY,
  MERGE_HEAD,
  MERGE_RETRY_LABELS,
  MERGE_TURN,
  PR,
  PR_EVENT,
  PR_OPENING,
  PR_STATE,
  PR_URL,
  PUSH,
  REBASE_LABELS,
  REVIEW,
  REVIEW_BLOCK,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_REBASE,
  REVIEW_ROUND,
  REVIEW_SKIP,
  REVIEWER,
  SCOPE,
  STATUS,
  TEST,
  TURN,
  TURN_NOTE,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
  WHY,
} from "../labels"

/** An issue cleared to land while its worker was mid-turn (review=handoff) lands once that turn is
 *  over, its reply posted or its tab gone; with pull requests on, its worker is then asked for its
 *  pull request's description (src/runner/pr.ts). One cleared by Jacob's approval is his again when
 *  he took that back meanwhile: one standing through a fix (`jacob`), or his `a` given mid-turn
 *  (`you`, whose approved label is kept until then even where approval=each-time, so a message or
 *  `x` meanwhile, which take it off, are seen). The turn closes in the same write as what comes
 *  next, so a runner stopped between them, or a write the board doesn't take, leaves the turn open
 *  and the next look does all of it again. */
export async function landWaiting(c: Ctx, issue: Issue) {
  const cleared = () => {
    const who = c.store.labelOf(issue.id, REVIEW_BY)
    const stands = c.standing(issue)
    return { who, stands, takenBack: (who === "jacob" && !stands) || (who === "you" && c.store.labelOf(issue.id, APPROVED) !== "jacob") }
  }
  let { who, stands, takenBack } = cleared()
  // Cleared without a review, at a hand-off mid-turn: a branch that moved since is checked again
  // (DEV-14604). That takes a while, so who cleared it is read again after.
  if (!takenBack) {
    if (!(await skipHolds(c, issue))) return
    ;({ who, stands, takenBack } = cleared())
  }
  if (takenBack)
    return c.store.label(issue.id, yourReview(), [
      REVIEW_BY,
      REVIEW_SKIP,
      TURN,
      TURN_NOTE,
      ...APPROVED_LABELS,
    ])
  const by: Approver = who === "jacob" ? { stands: stands! } : who === "you" ? "you" : who === "agent" ? "agent" : "none"
  // His `a` given mid-turn saved the needs he said to drop (toPr): they go on with it.
  const drop = who === "you" ? dropsOf(c.store.labelOf(issue.id, APPROVED_DROP), c.store.openNeeds(issue.id)) : []
  if (c.stagesFor(issue).prs)
    return toPr(c, {
      by,
      drop,
      issue,
      off: [TURN, TURN_NOTE, REVIEW_BY],
      why: "",
    })
  await startLanding(c, {
    by,
    given: [
      REVIEW,
      REVIEW_BY,
      REVIEW_DUE,
      TURN,
    ],
    issue,
    repo: c.repoOf(issue),
  })
}

/** A landing interrupted by a restart leaves its label behind: it goes, and the issue is Jacob's
 *  again (approve again). A review that waited for room when he approved (review=agent, and
 *  review.due unless startLanding took it off; or a landing the reviewer let through) is his too, with
 *  no reviewer at work: left as it was, the issue would sit out of Needs you, or the old review would
 *  start (DEV-13870). One he moved out of review meanwhile keeps its status, losing only those labels. */
export function unstick(c: Ctx) {
  for (const issue of c.store.issues()) {
    const key = `cut-off:${issue.id}:${c.store.labelOf(issue.id, MERGE_AT)}`
    if (!issue.merging || c.merging.has(issue.id) || c.refused.has(key)) continue
    c.merging.add(issue.id) // until the labels are written, so it's done once
    // A pull request's opening cut off (src/runner/pr.ts) is his review again, as a landing's is.
    const back = giveBack(c, issue.id)
    // So is a fix's push to its open PR (DEV-12697 review 2, src/runner/pr-fix.ts): left at review=pr it
    // would sit unpushed, out of Needs you. Its thread says so; `a` pushes it, or finds it pushed.
    const state = c.store.labelOf(issue.id, PR_STATE)
    const fix = c.store.labelOf(issue.id, PR) !== null && (state === "draft" || state === "ready")
    const reviewer = c.store.labelOf(issue.id, REVIEW_BLOCK) !== null || c.reviewStarts.has(issue.id)
    const waited = !reviewer && (c.store.labelOf(issue.id, REVIEW) === "agent" || c.store.labelOf(issue.id, REVIEW_DUE) !== null)
    // Moved out of review meanwhile, it keeps the status he gave it: only the leftover review goes.
    const inReview = c.store.find(issue.id)?.status === "review"
    const said = fix ? c.note(issue, `**The push of its fix to PR #${prList(c.store.labelOf(issue.id, PR))[0]} was cut off** (the runner stopped, or it failed partway), so it's in your review: \`a\` pushes it (or, if it was pushed already, gives it back to its PR).`, { [AUTHOR]: "runner" }, key) : Promise.resolve(true)
    void said
      .then(() => c.store.label(
        issue.id,
        {
          ...waitsForYou(),
          ...back.set,
          ...(fix || (waited && inReview) ? yourReview() : {}),
        },
        [
          MERGE,
          MERGE_AT,
          REVIEW_BY,
          ...(waited ? [REVIEW_DUE] : []),
          ...(waited && !inReview ? [REVIEW] : []),
          REVIEW_SKIP,
          ...APPROVED_LABELS,
          ...back.unset,
          ...PR_OPENING,
        ],
      ))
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
  if (c.stagesFor(issue).prs)
    return toPr(c, {
      by: "you",
      drop,
      issue,
      why: "Approved",
    })
  return startLanding(c, {
    by: "you",
    drop,
    issue,
    repo,
  })
}

/** What startLanding() is told: a field a line, in name order. */
type StartLandingOptions = {
  /** Labels set in the same write. None unless it says. */
  also?: Record<string, string>
  /** Who approved it (Jacob, the reviewer, or nobody when no stage is on), which the thread says. */
  by: Approver
  /** The needs Jacob said to drop with his `a`. None unless it says. */
  drop?: string[]
  /** Labels closed in the same write. None unless it says. */
  given?: readonly Label[]
  /** The issue. */
  issue: Issue
  /** Its repo. */
  repo: string
}

/** Lands it in the background (one at a time per repo), then Done. Jacob's `a` is kept on the
 *  issue from here, so it can stand if this landing fails (src/approval.ts); the reviewer's keeps
 *  the count of landings failed since (approved.fails), which caps its lighter reviews after a rebase
 *  (DEV-14231). Throws, landing nothing, when the board doesn't take the labels that go in the same
 *  write. */
export async function startLanding(c: Ctx, { also = {}, by, drop = [], given = [], issue, repo }: StartLandingOptions) {
  // A review that waited for room (DEV-13287) doesn't any more, whichever way this landing ends.
  const due = c.store.labelOf(issue.id, REVIEW_DUE) !== null ? [...given, REVIEW_DUE] : given
  // Jacob's own `a` is his review: a skip a hand-off left (review.skip, DEV-14231) isn't this landing's.
  const off = by === "you" && c.store.labelOf(issue.id, REVIEW_SKIP) !== null ? [...due, REVIEW_SKIP] : due
  const his = yourReview()
  await c.refuseNoRepo(issue, "merge", his, off.filter((k) => !(k in his)))
  c.merging.add(issue.id)
  const now = new Date().toISOString()
  const set: Record<string, string> = {
    [MERGE]: "running",
    [MERGE_AT]: now,
    ...(by === "you" && c.keeps(issue) ? approvedLabels(now, drop) : {}),
    ...also,
  }
  if (typeof by === "object") drop = dropsOf(c.store.labelOf(issue.id, APPROVED_DROP), c.store.openNeeds(issue.id))
  try {
    const kept: readonly string[] = by === "agent" ? [APPROVED_FAILS] : []
    await c.label(issue.id, set, [
      ...(typeof by === "object" ? [] : APPROVED_LABELS.filter((k) => !(k in set) && !kept.includes(k))),
      ...MERGE_RETRY_LABELS,
      ...off,
      ...WAITING_LABELS,
    ])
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
  if (typeof by === "object" && !c.standing(issue))
    return c.label(id, yourReview(), [
      MERGE,
      MERGE_AT,
      REVIEW_DUE,
      REVIEW_SKIP,
      ...APPROVED_LABELS,
    ])
  const branch = c.store.labelOf(id, BRANCH)
  if (!branch) {
    await c.note(issue, `${approvedBy(by)}. It has no branch, so there's nothing to merge.`, { [AUTHOR]: "runner" })
    return toDone(c, issue, repo, drop)
  }
  let r: Landed
  const parent = c.store.parentBranchOf(issue) // a sub-issue lands on its parent's branch
  try {
    c.log(`landing ${issue.key} (${branch})`)
    // With pull requests on only a sub-issue lands, on its parent's branch: never main (DEV-12682).
    // A team's repo (DEV-12806): what push=true would send is checked for the board first.
    r = await land({
      branch,
      evidence: c.stateDir ?? stateDir(),
      leaks: c.isPrivate(issue) ? c.leakRules() : null,
      main: !c.stagesFor(issue).prs,
      parent,
      push: isOn(c.setting(issue, PUSH)),
      repo,
      slots: { dir: slotsDir(c.stateDir ?? stateDir()), n: c.config.testSlots ?? defaultSlots() },
      test: c.setting(issue, TEST),
    })
  } catch (err) {
    const e = err instanceof LandError ? err : new LandError("repo", (err as Error).message)
    return notLanded(c, {
      at: "landing",
      branch,
      by,
      error: e,
      issue,
    })
  }
  // Cleared without a review: the hand-off only rebased the approved commits (DEV-14231).
  const skipped = c.store.labelOf(id, REVIEW_SKIP) !== null
  await c.note(issue, landedText(branch, r, by, skipped), { ...landedLabels(r, approverName(c, issue, by), typeof by === "object" ? by.stands : null), ...(skipped ? { [SCOPE]: "identical" } : {}) }, `merged:${id}:${r.to}`)
  c.log(r.already ? `${issue.key} was already on ${r.base}` : `landed ${issue.key} on ${r.base} (${r.to.slice(0, 7)})`)
  // It has landed whatever the board says now; an issue left in review is his to approve again, which
  // finds nothing more to merge (unstick).
  // Where it landed, for its Done card (DEV-17906): main, and whether that was pushed; not a parent's branch.
  const where = parent ? {} : { [LANDED]: r.base, [LANDED_SHA]: r.to, ...(r.pushed ? { [LANDED_PUSHED]: "yes" } : {}) }
  await toDone(c, issue, repo, drop, where).catch((err) => c.fail(`${issue.key} landed, but not everything after it worked: ${(err as Error).message}`))
  await landedHook(c, repo, r) // still in the repo's landing queue (DEV-14321)
}

/** Into Done after landing (or its pull request merging, or a linked one closing, src/runner/pr-poll.ts:
 *  `set` and `unset` record that in the same write): what Jacob said to drop goes first, then it clears
 *  up as a move to Done does. The task completes on the next look (settle). */
export async function toDone(c: Ctx, issue: Issue, repo: string, drop: string[], set: Record<string, string> = {}, unset: readonly Label[] = []) {
  if (drop.length) {
    try {
      await persist(() => c.store.dropNeeds(issue.id), c.deps.waits)
      const them = andList(drop.map((n) => c.store.keyOf(n)))
      await c.note(issue, `Approved while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`, { [AUTHOR]: "runner" })
    } catch (err) {
      c.fail(`${issue.key} landed, but what it waits on couldn't be dropped, so its task waits: ${(err as Error).message}`)
    }
  }
  await c.label(issue.id, { [STATUS]: "done", ...set }, [
    MERGE,
    MERGE_AGAIN,
    MERGE_AT,
    REVIEW,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_REBASE,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
    ...MERGE_RETRY_LABELS,
    ...WAITING_LABELS,
    ...unset,
  ])
  await clearUp(c, issue, repo)
}

/** Where the failure happened: a landing (`landing`: landIt, on main or, with pull requests on, a
 *  sub-issue's parent's branch), a pull request's opening (`opening`, src/runner/pr.ts), or an open
 *  pull request (DEV-12697, src/runner/pr-fix.ts): its checks failed, its branch couldn't be brought
 *  up to date, or a fix couldn't be pushed to it. For an open PR: its number and address, the event
 *  its note is (`checks`, or `failed` for the rest), the note's key, labels that go in the same writes
 *  as the issue's (`also`: pr.ci, so a failure is sent once), and whether the project updates by merging. */
export type NotLandedAt =
  | "landing"
  | "opening"
  | {
      also?: Record<string, string>
      event: "checks" | "failed"
      key?: string
      merge?: boolean
      number: number
      url: string
    }

/** What notLanded() is told: a field a line, in name order. */
type NotLandedOptions = {
  /** Where it failed. A pull request's opening unless it says. */
  at?: NotLandedAt
  /** Its branch. */
  branch: string
  /** Who approved it. */
  by: Approver
  /** Why it didn't land: the step, in a sentence, and the output. */
  error: LandError
  /** The issue. */
  issue: Issue
  /** Labels closed in the same write. None unless it says. */
  off?: readonly Label[]
}

/** It didn't land, or (pull requests on) its pull request wasn't opened, or (DEV-12697) its open pull
 *  request's checks failed, or it couldn't be updated or have a fix pushed (`at`). A rebase that
 *  conflicts, tests that fail, uncommitted work, failing checks, or (a team's repo, before its pull
 *  request or push=true's push) a leak in its commits are the worker's to fix: back to In Progress,
 *  the error to the same agent. Anything else (main moved, a push refused, gh failing) is Jacob's: it
 *  stays in his review, with the error in the thread. His approval stands through the worker's fix
 *  (src/approval.ts), until landing has failed too often: then it's his. A rebase that conflicted
 *  keeps what was approved (approved.head, approved.base), so the worker's rebase gets a lighter
 *  review (DEV-14231, lighterAfter). */
export async function notLanded(c: Ctx, { at = "opening", branch, by, error: e, issue, off = [] }: NotLandedOptions) {
  const out = e.output ? `\n\n\`\`\`\n${tail(e.output).replace(/```/g, "ˋˋˋ")}\n\`\`\`` : ""
  const worker = c.blockOf(issue)
  const running = !!worker && c.rows.has(worker)
  const workers = e.step === "rebase" || e.step === "tests" || e.step === "dirty" || e.step === "leak" || e.step === "checks"
  const fails = (Number(c.store.labelOf(issue.id, APPROVED_FAILS)) || 0) + 1
  const then = afterFailure({ approved: !!c.standing(issue), agentReview: c.stagesFor(issue).agent, fails })
  const open = typeof at === "object" ? at : null
  const where = !workers ? "It stays in your review: approve again once that's sorted." : afterNotLanded(then, running ? (issue.agent ?? "its agent") : null, !!open)
  // A landing didn't merge, or (a team's repo, DEV-12806) a leak stopped push=true's push; anything
  // else is a pull request's opening, or an open one's (both push nothing).
  const local = at === "landing"
  const leak = e.step === "leak" || e.step === "inherited"
  const pr = !local
  const didnt = pr ? "but it can't go to a pull request" : leak ? "but it can't be pushed to the team" : "but it didn't merge"
  const nothing = e.step === "checks" || (e.step === "github" && /is pushed/.test(e.message)) ? "" : pr || leak ? "Nothing was pushed. " : "Nothing landed. "
  const also = open?.also ?? {}
  if (open)
    await c.note(
      issue,
      `**PR #${open.number}: ${e.message}**: ${open.url}\n\n${nothing}${where}${out}`,
      {
        [AUTHOR]: "runner",
        [KIND]: KINDS.pr,
        [PR]: String(open.number),
        [PR_EVENT]: open.event,
        [PR_URL]: open.url,
        [WHY]: labelText(e.message, 200),
      },
      open.key,
    )
  else await c.note(issue, `**${approvedBy(by)}, ${didnt}**: ${e.message}. ${nothing}${where}${out}`, { [AUTHOR]: "runner", [KIND]: KINDS.mergeFailed, [WHY]: labelText(e.message, 200) })
  c.log(`${issue.key} didn't land: ${e.message}`)
  const now = new Date().toISOString()
  // His to sort out even where his review is off: there's no one else.
  // A pull request's opening (src/runner/pr.ts), over, and what its caller closes in the same write.
  const pending = [
    REVIEW_BY,
    ...off.filter((k) => k !== TURN),
    ...PR_OPENING,
  ]
  if (!workers || then === "too-often")
    return c.label(
      issue.id,
      {
        ...yourReview(now),
        ...also,
      },
      [
        MERGE,
        MERGE_AT,
        REVIEW_DUE,
        REVIEW_SKIP,
        ...APPROVED_LABELS,
        ...pending,
        ...(off.includes(TURN) ? [TURN] : []),
      ],
    )
  const stands = then === "stands"
  const light = !!e.approved && lighterAfter({ step: e.step, then, reviewer: by === "agent" && c.stagesFor(issue).agent, fails })
  const set: Record<string, string> = {
    [STATUS]: "progress",
    ...(stands || light ? { [APPROVED_FAILS]: String(fails) } : {}),
    ...(light ? { [APPROVED_BASE]: e.approved!.base, [APPROVED_HEAD]: e.approved!.head } : {}),
    ...also,
  }
  const unset = [
    MERGE,
    MERGE_AT,
    REVIEW,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_REBASE,
    REVIEW_ROUND,
    REVIEW_SKIP,
    ...(stands ? (light ? [] : REBASE_LABELS) : APPROVED_LABELS.filter((k) => !(k in set))),
    ...pending,
  ]
  if (!running)
    return c.label(
      issue.id,
      {
        ...set,
        ...waitsForYou(now),
      },
      [
        ...(off.includes(TURN) ? [TURN] : []),
        ...unset,
      ],
    )
  // Tests that failed may have failed for a reason outside the code (the machine's process limit, a
  // flaky test): the commit they failed on is kept, so a turn that ends with the branch still there
  // lands it again (landAgain, DEV-14988). Only a landing (`local`): a pull request's opening
  // isn't landed again, since landAgain lands and a top-level issue with pull requests on never
  // lands; its worker hands off again.
  const retry = e.step === "tests" && local ? await retryLabels(c, issue, branch, by, now) : {}
  await c.label(
    issue.id,
    {
      [TURN]: now,
      ...set,
      ...retry,
    },
    [
      ...MERGE_RETRY_LABELS.filter((k) => !(k in retry)),
      ...UNDELIVERED_LABELS,
      ...unset,
      ...WAITING_LABELS,
    ],
  )
  try {
    const text = notLandedForWorker({
      branch,
      cli: ISSUE_CLI,
      error: e,
      key: issue.key,
      light,
      merge: !!open?.merge,
      onto: e.base ?? c.store.parentBranchOf(issue) ?? "main",
      open: open?.number ?? null,
      pr,
      priv: c.privateFor(issue),
      retry: MERGE_HEAD in retry,
      stands,
    })
    await toAgent(c, worker!, text)
    c.log(`sent ${issue.key}'s merge error to its agent`)
  } catch (err) {
    c.fail(`couldn't send ${issue.key}'s merge error to its agent: ${(err as Error).message}`)
    const mark = marked(err, "merge-error", now) // pasted, it may still arrive (src/runner/late.ts)
    await c.label(issue.id, { ...waitsForYou(), ...mark }, [TURN])
    watchLate(c, issue, err, mark)
  }
}

/** The labels that let a landing whose tests failed land again by itself (DEV-14988): the branch's
 *  commit they failed on, who approved it, and the turn the merge error opens (`turn`): only that
 *  turn's end can land it again. None when git can't say, or when it was already landed again since
 *  the last hand-off (merge.again): a landing leaves the branch rebased, so with main moving each
 *  failure is on a new commit, and only a count stops a test that always fails from looping. Failing
 *  again is the worker's to look at, and its hand-off goes through review. */
async function retryLabels(c: Ctx, issue: Issue, branch: string, by: Approver, turn: string): Promise<Record<string, string>> {
  const head = await headOf(c, issue, branch)
  if (!head || c.store.labelOf(issue.id, MERGE_AGAIN) !== null) return {}
  return { [MERGE_HEAD]: head, [MERGE_BY]: by === "you" || typeof by === "object" ? "jacob" : by, [MERGE_TURN]: turn }
}

/** The commit the issue's branch points at in its repo; null when git can't say. */
async function headOf(c: Ctx, issue: Issue, branch: string): Promise<string | null> {
  try {
    return (await git(c.repoOf(issue), ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).trim() || null
  } catch {
    return null
  }
}

/** A landing's tests failed, its worker had it (merge.head), and the turn its merge error opened
 *  (merge.turn: the caller checks) ended (`off`, the turn's labels) with nothing asked of Jacob and its
 *  branch on the same commit: DEV-14137's tests
 *  failed on the machine's process limit, the worker reran them, they passed, and it changed nothing,
 *  so it had nothing to hand off and sat In Progress, which the approve key can't act on. So it lands
 *  again, its tests run again by the landing, as the same approver (Jacob's approval only while it
 *  stands: else it's in his review, to approve again). Once between hand-offs (merge.again). Its
 *  thread says which. False when it doesn't apply (no failed landing, a branch changed since, or one git
 *  can't read): the turn ends as any other. */
export async function landAgain(c: Ctx, issue: Issue, off: readonly Label[]): Promise<boolean> {
  const head = c.store.labelOf(issue.id, MERGE_HEAD)
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (!head || !branch || c.store.labelOf(issue.id, STATUS) !== "progress" || c.merging.has(issue.id)) return false
  if ((await headOf(c, issue, branch)) !== head) return false
  const who = c.store.labelOf(issue.id, MERGE_BY)
  const stands = c.standing(issue)
  const by: Approver | null = who === "jacob" ? (stands ? { stands } : null) : who === "agent" || who === "none" ? who : null
  const agent = issue.agent ?? "its agent"
  const short = head.slice(0, 7)
  const key = `land-again:${issue.id}:${head}`
  const labels = { [AUTHOR]: "runner", [KIND]: KINDS.landAgain }
  if (!by) {
    await c.note(issue, `${agent} ended its turn without a hand-off, and ${branch} is as it was when the landing's tests failed (${short}): nothing changed for a review to read. It's in your review: approve it to land it again.`, labels, key)
    await c.label(issue.id, yourReview(), [
      ...MERGE_RETRY_LABELS,
      ...off,
    ])
    return true
  }
  await c.note(issue, `${agent} ended its turn without a hand-off, and ${branch} is as it was when the landing's tests failed (${short}): landing it again, its tests run again. Once: if they fail again, it's back to ${agent}, to fix and hand off.`, labels, key)
  await startLanding(c, {
    also: { [MERGE_AGAIN]: "1" },
    by,
    given: off,
    issue,
    repo: c.repoOf(issue),
  })
  return true
}
