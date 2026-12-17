// Agent review and the stages (DEV-180; DEV-10480, out of src/runner.ts). A reviewer agent (the
// config's reviewer profile) reviews in the issue's worktree with a fresh context, when its agent
// hands it off (`issue ready`) or Jacob asks (R). Its turn is kept as a worker's (labels
// review.block, review.at); when it ends its verdict is posted, its tab closes, and the findings go
// to the worker (back to In Progress; label review.fix, so its next hand-off is the next round) or
// the issue comes to Jacob. The project's root turns agent review and Jacob's review on or off
// (labels review.agent, review.you): a hand-off goes to the first stage that's on, an approval to
// the next; past the last it lands (src/runner/landing.ts), or, with pull requests on (prs), goes to
// a draft pull request (src/runner/pr.ts). src/review.ts has the rules and the words.
//
// A reviewer counts against its project's agents limit as a worker does (DEV-13287): a review due
// when the project has no room waits In Review (label review.due, waitForRoom) and starts on a later
// look before any new agent (startWaiting). Findings going back to a worker that's running need no
// room: its agent is running already.

import {
  type Issue,
  sessionName,
} from "../model"
import type { Approver } from "../notes"
import {
  approvalNoteForWorker,
  cantReview,
  findingsForWorker,
  lastVerdict,
  leftReview,
  next,
  parseVerdict,
  reviewBrief,
  reviewNumber,
  type Stage,
  stageAfter,
  type Verdict,
  verdictText,
} from "../review"
import { kept } from "../undelivered"
import {
  capsOf,
  capText,
  reviewFull,
  reviewRoom,
  reviewWaitNote,
  toReview,
} from "../starting"
import { judge } from "../turns"
import {
  forGood,
  whyOf,
} from "../writes"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  ISSUE_CLI,
  refusal,
  waitsForYou,
  yourReview,
} from "./context"
import { startLanding } from "./landing"
import {
  marked,
  watchLate,
} from "./late"
import { toPr } from "./pr"
import { toAgent } from "./messages"
import { startFacts } from "./starts"
import { checkout } from "./worktree"
import { rebaseCheck } from "./rebase"
import { rebaseBriefPart } from "../rebase"
import {
  evidenceAt,
  testsLabels,
} from "./evidence"
import {
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  FROM,
  KIND,
  KINDS,
  NUMBER,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_AT,
  REVIEW_BLOCK,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_HEAD,
  REVIEW_REBASE,
  REVIEW_ROUND,
  REVIEW_SKIP,
  REVIEWER,
  ROUND,
  SCOPE,
  STATUS,
  TO,
  TURN,
  TURN_NOTE,
  UNDELIVERED,
  UNDELIVERED_LABELS,
  VERDICT,
  WAITING_LABELS,
  WHY,
} from "../labels"

/** Watches each reviewer's turn as turns() does a worker's: when it ends, its verdict is acted on. */
export function reviews(c: Ctx, now = Date.now()) {
  for (const issue of c.store.issues()) {
    const block = c.store.labelOf(issue.id, REVIEW_BLOCK)
    if (!block || c.posting.has(block)) continue
    const row = c.rows.get(block)
    const at = c.store.labelOf(issue.id, REVIEW_AT) ?? ""
    const key = `review:${block}:${at}`.slice(0, 200)
    if (c.refused.has(key) || judge({ turnAt: at, state: row ? (row.state ?? "idle") : "gone", since: row?.since, now }) !== "end") continue
    c.posting.add(block)
    void reviewed(c, issue, block, row?.state ?? "gone", at)
      .catch((err) => c.notTaken(issue, key, `finish ${issue.key}'s review`, err))
      .finally(() => c.posting.delete(block))
  }
}

/** The reviewer's turn ended: its verdict goes on the board, its tab closes (its steps aren't
 *  kept), and the issue goes to the worker with the findings, or to Jacob. */
async function reviewed(c: Ctx, issue: Issue, block: string, state: string, at: string) {
  const text = await c.lastReply(issue, block, state, "review")
  const round = Number(c.store.labelOf(issue.id, REVIEW_ROUND)) || 1
  const number = reviewNumber(await c.store.thread(issue.id), at || null)
  const reviewer = c.store.labelOf(issue.id, REVIEWER) ?? c.config.reviewer
  const why = state === "gone" ? "the reviewer's tab closed before it gave a verdict" : state === "error" ? "the reviewer stopped with an error" : "couldn't read the reviewer's verdict from its transcript; its tab stays open"
  const v: Verdict = text ? parseVerdict(text) : { verdict: "unclear", findings: `(${why})` }
  const worker = c.blockOf(issue)
  const rounds = c.roundsFor(issue)
  const to = next(v, round, rounds, !!worker && c.rows.has(worker))
  const key = `review:${block}:${at}`.slice(0, 200)
  const now = new Date().toISOString()
  const rebase = c.store.labelOf(issue.id, REVIEW_REBASE) !== null // a rebase review (DEV-14231)
  const toYou = () => c.label(issue.id, yourReview(now), [
    REVIEW_ASKED,
    REVIEW_AT,
    REVIEW_BLOCK,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_REBASE,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
  ])
  try {
    const text = verdictText({
      number,
      rebase,
      round,
      rounds,
      to,
      verdict: v,
    })
    await c.reply(issue.id, text, {
      [AUTHOR]: reviewer,
      [KIND]: KINDS.review,
      [NUMBER]: String(number),
      [ROUND]: String(round),
      ...(rebase ? { [SCOPE]: "rebase" } : {}),
      [TO]: to,
      [VERDICT]: v.verdict,
    }, key)
  } catch (err) {
    if (!forGood(err)) throw err // the review stays open, so the next look tries again
    // Never going on the board, so nobody acts on it but Jacob, who can read it in its tab.
    await c.tellRefused(issue, key, `${reviewer} finished review ${number}, but its review isn't here: ${refusal(err)} It's only in its tab, which stays open, and the issue is yours.`)
    return toYou()
  }
  c.log(`posted ${issue.key}'s review ${number}: ${v.verdict}`)
  // Once its labels are off the issue: a look that has to do this again reads the verdict from its
  // tab. Kept when its verdict couldn't be read, so its tab still shows it.
  const close = async () => {
    if (text || state !== "done") await c.deps.closeTab(block, c.rows.get(block)?.session_id).catch((err) => c.fail(`couldn't close ${issue.key}'s reviewer tab: ${(err as Error).message}`))
  }
  // An approval moves on to the project's next stage (past Jacob's when his own approval stands
  // through the fix just reviewed: onward), unless Jacob asked for this review (R): then it's his. Anything else that isn't the worker's is his whatever the stages.
  const asked = c.store.labelOf(issue.id, REVIEW_ASKED) !== null
  // An approval's note goes to the worker as information (DEV-1280), so a non-blocking finding
  // isn't lost. It opens the worker's turn first: its answer isn't a request for changes, and a
  // landing waits for that turn to end (onward: review=handoff), as for the turn it handed off in.
  // Its turn is marked as the note's (turn.note), so its answer isn't a reply for Jacob (finished).
  if (v.verdict === "approve" && v.findings && worker && c.rows.has(worker)) {
    try {
      await c.label(issue.id, { [TURN]: now, [TURN_NOTE]: now })
      await toAgent(c, worker, approvalNoteForWorker(reviewer, round, v.findings, ISSUE_CLI, filedIn(c, issue)))
      c.log(`sent ${issue.key}'s approval note to its agent`)
    } catch (err) {
      // One that was pasted may still arrive: then its turn comes back (src/runner/late.ts).
      const mark = marked(err, "note", now)
      await c.label(issue.id, mark, [TURN, TURN_NOTE])
      c.fail(`couldn't send ${issue.key}'s approval note to its agent (it's in the thread): ${(err as Error).message}`)
      watchLate(c, issue, err, mark)
    }
  }
  if (to === "you" && v.verdict === "approve" && !asked) {
    await c.label(issue.id, {}, [
      REVIEW_AT,
      REVIEW_BLOCK,
      REVIEW_FIX,
      REVIEW_REBASE,
    ])
    await close()
    return onward(c, issue, "agent")
  }
  if (to === "you") {
    await toYou()
    return close()
  }
  await c.label(issue.id, { [STATUS]: "progress", [REVIEW_FIX]: "1", [TURN]: now }, [
    REVIEW,
    REVIEW_AT,
    REVIEW_BLOCK,
    REVIEW_DUE,
    REVIEW_REBASE,
    ...UNDELIVERED_LABELS,
    ...WAITING_LABELS,
  ])
  await close()
  try {
    const text = findingsForWorker({
      cli: ISSUE_CLI,
      findings: v.findings,
      priv: c.privateFor(issue),
      reviewer,
      round,
      rounds,
    })
    await toAgent(c, worker!, text)
    c.log(`sent ${issue.key}'s findings to its agent`)
  } catch (err) {
    // They're Jacob's, but findings that were pasted may still arrive (DEV-13936, on a loaded
    // machine): then the worker's round comes back (src/runner/late.ts).
    c.fail(`couldn't send ${issue.key}'s findings to its agent, so they're yours: ${(err as Error).message}`)
    // What success keeps and his review takes off (R's, his standing approval) is kept for that.
    const mark = marked(err, "findings", now)
    const keep = mark[UNDELIVERED] === "unpasted" ? {} : kept((k) => c.store.labelOf(issue.id, k))
    await c.label(
      issue.id,
      {
        ...yourReview(now),
        ...mark,
        ...keep,
      },
      [
        REVIEW_ASKED,
        REVIEW_AT,
        REVIEW_BLOCK,
        REVIEW_DUE,
        REVIEW_FIX,
        TURN,
        ...APPROVED_LABELS,
      ],
    )
    watchLate(c, issue, err, mark)
  }
}

/** The open issues agents filed (label from) in the issue's project, newest first, for an
 *  approval note: what's filed already, so its worker doesn't file it again (DEV-10407). */
function filedIn(c: Ctx, issue: Issue): { key: string; title: string }[] {
  const project = c.projectOf(issue)
  if (!project) return []
  return c.store
    .issues()
    .filter((i) => i.id !== issue.id && i.status !== "done" && i.status !== "canceled" && c.store.labelOf(i.id, FROM) !== null && c.projectOf(i) === project)
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 10)
    .map((i) => ({ key: i.key, title: i.title }))
}

/** Jacob asked for a review (R): refused when there's nothing to review (cantReview), before a
 *  worktree is made or a label written. The screen checks too, to say so at once; this is for what
 *  changed since it asked. Like any review it waits when the project has no room (DEV-13287). */
export async function askedReview(c: Ctx, issue: Issue, repo: string) {
  c.mustHaveRepo(issue)
  const why = cantReview(issue, await worktrees.work(repo, c.store.branchOf(issue.id), c.store.parentBranchOf(issue), c.stagesFor(issue).prs))
  if (why) throw new Error(why)
  if (c.reviewStarts.has(issue.id)) throw new Error("its reviewer is already starting")
  if (!hasRoom(c, issue)) return waitForRoom(c, issue, "asked")
  return review(c, {
    asked: true,
    issue,
    last: null,
    repo,
    round: 1,
  })
}

/** Which review waits for room: a hand-off's first, a fix's next round (review.fix), or one Jacob
 *  asked for (R, review.asked). The labels say which, so a restarted runner starts the same one. */
export type Waiting = "first" | "fix" | "asked"

/** Whether the issue's project has room for its reviewer now (DEV-13287): its agents at work,
 *  workers and reviewers, and the reviews already waiting, are under its limit, and under its repo's
 *  cap when it has one (DEV-16777). */
export const hasRoom = (c: Ctx, issue: Issue) => reviewRoom(c.store.issues(), issue, startFacts(c))

/** Its review is due but its project's agents are all running (DEV-13287): it waits In Review for
 *  room (labels review=agent, review.due), which startWaiting gives it before any new start, and
 *  its thread and card say so. A review that waits already keeps its place. */
export async function waitForRoom(c: Ctx, issue: Issue, kind: Waiting) {
  const at = c.store.labelOf(issue.id, REVIEW_DUE) ?? new Date().toISOString()
  const set = {
    [REVIEW]: "agent",
    [REVIEW_DUE]: at,
    [STATUS]: "review",
    ...(kind === "asked" ? { [REVIEW_ASKED]: "1" } : {}),
  }
  const unset = [
    ...(kind === "first" ? [REVIEW_ASKED] : []),
    ...(kind === "fix" ? [] : [REVIEW_FIX]),
    ...WAITING_LABELS,
  ]
  await c.label(issue.id, set, unset)
  const f = startFacts(c)
  const cap = reviewFull(c.store.issues(), issue, f) ?? capsOf(issue, f)[0]!
  await c.note(issue, reviewWaitNote(cap), { [AUTHOR]: "runner" }, `review-wait:${issue.id}:${at}`)
  c.log(`${issue.key}'s review waits for room: ${capText(cap)} are running`)
}

/** Starts the reviews waiting for room that have it now, longest waiting first, before the look
 *  starts any new agent (DEV-13287): finished work moves on instead of piling up in review. Each
 *  starts in the background, counted against the limit while it does; one that fails is Jacob's.
 *  When the board won't take that either, review.due stays on: it isn't tried again, a tab a look,
 *  until something about the issue changes (as startFailed does for a worker's start). */
export function startWaiting(c: Ctx) {
  // One in reviewUnmarked is left out by startFacts' stalled, and holds no room meanwhile.
  for (const issue of toReview(c.store.issues(), startFacts(c))) {
    c.reviewUnmarked.delete(issue.id)
    c.log(`starting ${issue.key}'s review: there's room now`)
    void track(c, issue, fromWaiting(c, issue).catch((err) => waitingDidntStart(c, issue, err)))
  }
}

/** A waiting review whose reviewer didn't start: Jacob's (reviewerDidntStart). Kept from being
 *  tried again until the issue changes, unless the board took that. */
async function waitingDidntStart(c: Ctx, issue: Issue, err: unknown) {
  c.reviewUnmarked.set(issue.id, c.store.find(issue.id)?.version ?? issue.version)
  try {
    await reviewerDidntStart(c, issue, err)
    c.reviewUnmarked.delete(issue.id)
  } catch (e) {
    c.fail(`${issue.key}'s reviewer didn't start, and it couldn't be given to you: ${whyOf(e)}`)
  }
}

/** The review that waited, as it would have started then: its round, and on a fix's the last
 *  findings and the worker's answer (its last hand-off), from the thread. */
async function fromWaiting(c: Ctx, issue: Issue) {
  const fixing = c.store.labelOf(issue.id, REVIEW_FIX) !== null
  const asked = c.store.labelOf(issue.id, REVIEW_ASKED) !== null
  const round = fixing ? (Number(c.store.labelOf(issue.id, REVIEW_ROUND)) || 1) + 1 : 1
  const replies = fixing ? await c.store.thread(issue.id) : []
  const last = fixing ? { findings: lastVerdict(replies)?.text ?? "", answer: replies.findLast((r) => r.handOff)?.text ?? "" } : null
  await openReview(c, {
    asked,
    issue,
    last,
    repo: c.repoOf(issue),
    round,
  })
}

/** A reviewer starting, kept in reviewStarts until it has (or hasn't): it counts against the limit
 *  before its labels are on. */
function track(c: Ctx, issue: Issue, job: Promise<void>): Promise<void> {
  const j = job.finally(() => c.reviewStarts.delete(issue.id))
  c.reviewStarts.set(issue.id, j)
  return j
}

/** What review() is told: a field a line, in name order. */
type ReviewOptions = {
  /** Jacob asked for it (`R`, review.asked). No unless it says. */
  asked?: boolean
  /** The issue. */
  issue: Issue
  /** On a later round, the last findings and the worker's answer. None unless it says. */
  last?: { findings: string; answer: string } | null
  /** Its repo. */
  repo: string
  /** Its place in the run of fix rounds. */
  round: number
}

/** Starts the reviewer on an issue: in its worktree (made if it has none), briefed with the issue,
 *  where its work is, on a later round the last findings and the worker's answer, and whether the
 *  board saw the project's tests pass on exactly this code (DEV-14206). */
export function review(c: Ctx, o: ReviewOptions): Promise<void> {
  if (c.reviewStarts.has(o.issue.id)) return Promise.reject(new Error("its reviewer is already starting"))
  return track(c, o.issue, openReview(c, o))
}

async function openReview(c: Ctx, { asked = false, issue, last = null, repo, round }: ReviewOptions) {
  const running = c.store.labelOf(issue.id, REVIEW_BLOCK)
  if (running && c.rows.has(running)) throw new Error("a reviewer is already on it")
  // The status this start began from, as it is now (a hand-off has just made it In Review; an R may
  // start from In Progress), to tell whether the issue left review while the tab opened.
  const saw = c.store.find(issue.id)?.status ?? issue.status
  const name = c.config.reviewer
  const profile = c.config.profiles[name]
  if (!profile) throw new Error(`no agent profile named ${name} to review`)
  c.mustHaveRepo(issue)
  const parent = c.store.parentBranchOf(issue)
  const branch = c.store.branchOf(issue.id)
  const wt = await checkout(c, issue, repo, branch, parent, "the reviewer")
  if (!wt) throw new Error(`${repo} isn't a git repo, so there's no diff to review`)
  const base = await worktrees.baseOf(repo, parent, c.stagesFor(issue).prs)
  const replies = await c.store.thread(issue.id)
  // What failed: a landing, or (DEV-12697) its open pull request's checks or update.
  const failed = replies.findLast((r) => r.kind === KINDS.mergeFailed || (r.kind === KINDS.pr && !!r.labels?.[WHY]))?.labels?.[WHY] ?? null
  const fixOf = !asked && c.standing(issue) ? (failed ?? "landing it failed") : null
  // A review clears any skip a hand-off left (review.skip): this landing will have been reviewed.
  // After a failed rebase, a rebase of the approved commits gets a rebase review (DEV-14231): the
  // hand-off checked it (toItsReview), and it is checked again as it is now, after any wait for room.
  const check = asked ? null : await rebaseCheck(c, issue)
  const rebase =
    check && check.scope !== "full"
      ? rebaseBriefPart({
          approved: check.approved,
          base: check.base,
          edits: check.edits,
          failed,
          files: check.files,
          onto: check.onto,
          range: check.range,
        })
      : null
  // A pass of the project's tests the board saw on exactly this code: the reviewer isn't told to run
  // the suite again (DEV-14206), and the issue says so.
  const passed = await evidenceAt(c, issue, wt.path)
  const tests = testsLabels(passed)
  const brief = reviewBrief({
    base,
    branch: wt.branch,
    fixOf,
    issue,
    last,
    private: c.privateFor(issue),
    rebase,
    replies,
    round,
    rounds: c.roundsFor(issue),
    tests: passed,
  })
  const at = new Date().toISOString()
  // What it reads, so a second hand-off of the same work doesn't start another (ready).
  const head = await worktrees.tip(repo, wt.branch).catch(() => null)
  const r = await c.openTab(() => c.deps.spawn({ profile, cwd: wt.path, label: `${issue.key} review`, brief, session: sessionName(issue, c.parentOf(issue)) }))
  // Moved on while its tab opened: the reviewer has nothing to do, and its labels would put the issue
  // back In Review. Done, canceled or landing (DEV-13287), or out of review (leftReview, DEV-13867):
  // Jacob's x or a move to In Progress, its worker mid-turn on his changes.
  const now = c.store.find(issue.id)
  if (!now || now.status === "done" || now.status === "canceled" || leftReview(saw, now.status) || now.merging || c.merging.has(issue.id)) {
    await c.deps.closeTab(r.block_id, r.session_id).catch((e) => c.fail(`couldn't close the reviewer tab just opened for ${issue.key}: ${(e as Error).message}`))
    return c.log(`${issue.key} moved on while its reviewer started: its tab closed`)
  }
  await c.attach(
    issue,
    r,
    {
      [BRANCH]: wt.branch,
      [REVIEW]: "agent",
      [REVIEW_AT]: at,
      [REVIEW_BLOCK]: r.block_id,
      [REVIEW_ROUND]: String(round),
      [REVIEWER]: name,
      [STATUS]: "review",
      ...(asked ? { [REVIEW_ASKED]: "1" } : {}),
      ...(head ? { [REVIEW_HEAD]: head } : {}),
      ...(rebase ? { [REVIEW_REBASE]: "1" } : {}),
      ...tests.set,
    },
    [
      REVIEW_DUE,
      REVIEW_FIX,
      REVIEW_SKIP,
      ...(asked ? APPROVED_LABELS : [REVIEW_ASKED]),
      ...(head ? [] : [REVIEW_HEAD]),
      ...(rebase ? [] : [REVIEW_REBASE]),
      ...tests.unset,
      ...UNDELIVERED_LABELS,
      ...WAITING_LABELS,
    ],
  )
  c.log(`started ${name} reviewing ${issue.key} (review ${round}${rebase ? ", a rebase review" : ""})`)
}

/** A handed-off issue whose reviewer didn't start is Jacob's. When its repo is why (gone from the
 *  config, or its folder gone while the agent worked), its thread says so too, where he looks, not
 *  only the runner's errors (DEV-11154). */
export async function reviewerDidntStart(c: Ctx, issue: Issue, err: unknown) {
  c.fail(`${issue.key} is in review, but its reviewer didn't start, so it's yours: ${(err as Error).message}`)
  await c.noteNoRepo(issue, "review")
  // review=agent (a review that waited for room, DEV-13287) would keep it out of his review: x and
  // a worker's own turn treat it as the reviewer's. So would no stage at all, as straight after a
  // hand-off (DEV-17906 review 1): In Review, but nobody's, and `a` had nothing to approve.
  const stage = c.store.labelOf(issue.id, REVIEW)
  const his: Record<string, string> = stage === "agent" || stage === null ? { [REVIEW]: "you" } : {}
  await c.label(issue.id, { ...waitsForYou(), ...his }, [
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
  ])
}

/** Past stage `from` (null: just handed off), to the project's next stage that's on: the reviewer,
 *  Jacob, or, when none is left, landing (then Done), or with pull requests on (prs) a draft pull
 *  request (src/runner/pr.ts). The thread says what was skipped.
 *  Past the reviewer with Jacob's approval standing, his stage is passed too; with no reviewer
 *  nobody checked the fix, so it doesn't stand. `skipped`: past the reviewer without one, since the
 *  hand-off only rebased the approved commits, with identical patches (DEV-14231): the commit it
 *  compared, kept as label review.skip until it lands, so the landing says so and, if the worker's
 *  turn was still open, the branch is checked again should it have moved since (DEV-14604). */
export async function onward(c: Ctx, issue: Issue, from: Stage | null, skipped: string | null = null) {
  const s = c.stagesFor(issue)
  const stands = from === "agent" ? c.standing(issue) : null
  if (stands && c.merging.has(issue.id)) return // he approved it again while the reviewer read it: it's landing
  const to = stageAfter(stands ? "you" : from, s)
  if (skipped && to === "land") await c.label(issue.id, { [REVIEW_SKIP]: skipped })
  if (to === "agent") return (hasRoom(c, issue) ? review(c, { issue, repo: c.repoOf(issue), round: 1 }) : waitForRoom(c, issue, "first")).catch((err) => reviewerDidntStart(c, issue, err))
  if (to === "you")
    return c.label(issue.id, yourReview(), [
      REVIEW_ASKED,
      REVIEW_DUE,
      REVIEW_FIX,
      REVIEW_SKIP,
      ...APPROVED_LABELS,
    ])
  const why = skipped ? `Rebase only, identical patches, so no review: ${stands ? "your approval stands" : "the reviewer approved, and your review is off"}` : stands ? "The reviewer passed the fix, and your approval stands" : from === "agent" ? "The reviewer approved, and your review is off for this project" : s.you ? "" : "Review is off for this project"
  const by: Approver = stands ? { stands } : from === "agent" ? "agent" : "none"
  if (s.prs) return toPr(c, { by, issue, why })
  // Landing clears up at Done, closing the worker's tab: while the worker is still in a turn (the
  // one it handed off in), it waits for that turn to end (finished, landWaiting).
  const block = c.blockOf(issue)
  if (block && c.rows.has(block) && c.store.labelOf(issue.id, TURN) !== null)
    return c.label(issue.id, { [REVIEW]: "handoff", [REVIEW_BY]: typeof by === "object" ? "jacob" : by, [STATUS]: "review" }, [
      REVIEW_ASKED,
      REVIEW_DUE,
      REVIEW_FIX,
      ...WAITING_LABELS,
    ])
  return startLanding(c, { by, issue, repo: c.repoOf(issue) })
}
