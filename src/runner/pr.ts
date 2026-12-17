// Opening a draft pull request on approval (DEV-12682; DEV-12564's proposal, "Opening it" and "The PR's
// text"). In a project with pull requests on (prs), Jacob's approval (`a`, or the reviewer's where his
// review is off) doesn't land on main: the worker writes the PR's description for the team in one
// turn (label pr.text, to `.git/board-pr.md` in its worktree's git folder, never committed), then, as
// a landing does up to the fast-forward but against the remote, the runner fetches, rebases the branch
// onto origin/<main> in the worktree, runs the project's tests and the leak check (the commits, and the
// PR's title and body), pushes the branch with a lease naming what it pushed last (pr.head), and opens
// a draft PR with gh (or finds the one a runner stopped between creating and labelling opened). The
// issue is then its PR's: review=pr, pr=<n>, pr.state=draft, pr.head=<sha>, and the thread's event
// `◇ draft PR #14 opened · 3 commits` (kind=pr). A failure goes where a failed landing's does
// (landing.ts, notLanded): a conflict, failing tests, uncommitted work or a leak in its commits to
// the worker with his approval standing; the rest to Jacob. A description that names the board is
// asked for again, at most RETRIES times. The runner never moves main in such a project: a sub-issue
// still lands locally, on its parent's branch. With `pr.open=manual` (DEV-17906, src/runner/parked.ts)
// the approval parks it instead, once its commits pass the leak check, and Jacob's `P` later asks the
// description and goes on from there.
//
// Restart safety: the description's turn is a label (pr.text), so its end opens the PR whenever it
// comes; the opening runs under merge=running, so one cut off by a restart is Jacob's to approve
// again (unstick); a push already made is seen on the remote and not made again, and the PR already
// opened is found on GitHub (`gh pr list --head`), never opened twice.

import {
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { join } from "node:path"
import {
  approvedLabels,
  RETRIES,
} from "../approval"
import { git } from "../git"
import {
  GhError,
  type Repo,
} from "../github"
import {
  LandError,
  leakCheck,
  type Prepared,
  preparePr,
} from "../land"
import {
  leakList,
  leakSummary,
  prLeaks,
} from "../leak"
import type { Issue } from "../model"
import {
  approvedBy,
  type Approver,
  prBody,
  prLabels,
  prOpenedText,
  prTextForWorker,
  prTitle,
} from "../notes"
import { stateDir } from "../requests"
import {
  defaultSlots,
  slotsDir,
} from "../slots"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  yourReview,
} from "./context"
import { originRepo } from "./github"
import {
  prList,
  prListLabel,
} from "../pr-link"
import {
  backToPr,
  pushLeased,
  pushToPr,
} from "./pr-fix"
import {
  park,
  parks,
} from "./parked"
import { pollSoon } from "./pr-poll"
import {
  notLanded,
  startLanding,
} from "./landing"
import { toAgent } from "./messages"
import {
  APPROVED,
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  KINDS,
  type Label,
  LINEAR,
  MERGE,
  MERGE_AT,
  PARKED,
  PARKED_BLOCK,
  PARKED_HEAD,
  PARKED_OPEN,
  PR,
  PR_AT,
  PR_BY,
  PR_HEAD,
  PR_OPENING,
  PR_PUSH,
  PR_SENT,
  PR_STATE,
  PR_TEXT,
  PR_TRIES,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_REBASE,
  REVIEW_SKIP,
  STATUS,
  TEST,
  TURN,
  TURN_NOTE,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
} from "../labels"

/** Where the worker writes the PR's description: in its worktree's git folder (a worktree's `.git` is
 *  a file), so nothing it writes there is committed. */
export const PR_FILE = "board-pr.md"

/** Who approved it, as review.by keeps it across the description's turn: `you` (his `a`), `jacob`
 *  (his approval standing through a fix), the reviewer (`agent`), or `none`. */
const byLabel = (by: Approver) => (typeof by === "object" ? "jacob" : by)

/** What toPr() is told: a field a line, in name order. */
type ToPrOptions = {
  /** Who approved it. */
  by: Approver
  /** The needs Jacob said to drop with his `a`, kept with his approval. None unless it says. */
  drop?: string[]
  /** The issue. */
  issue: Issue
  /** Labels closed in the same write as whatever comes next (landWaiting's ended turn: then it isn't
   *  mid-turn), so a runner stopped before that write finds the turn still open and does it all
   *  again. None unless it says. */
  off?: readonly Label[]
  /** What the thread's note starts with, when it is Jacob's for want of a branch. */
  why: string
}

/** Approved work, in a project with pull requests on, on its way to a draft pull request. Refused,
 *  as a landing is, when its repo isn't there. A worker mid-turn (the turn it handed off in, a
 *  reviewer's approval note's) is waited for first (review=handoff, then landWaiting), so a sub-issue's
 *  landing doesn't close its tab and the description gets a turn of its own. A sub-issue whose parent
 *  has a branch then lands on it locally (startLanding), as with pull requests off. Otherwise its
 *  commits are checked for the board (a leak there is the worker's, before it is asked for
 *  anything), then its worker writes the PR's description. With no worker running, nobody can write
 *  it: that's Jacob's. With its PR open already, it's a fix for that PR, pushed to it (DEV-12697,
 *  src/runner/pr-fix.ts); his own `a` with nothing new to push gives it back to its PR (backToPr),
 *  and is refused when its PR has it already. */
export async function toPr(c: Ctx, { by, drop = [], issue, off = [], why }: ToPrOptions) {
  // Approved again while its description is written (a second screen's `a`): the same approval. Not
  // once a message of his has opened a turn since: that opening is over, and this approval is new.
  const writing = c.store.labelOf(issue.id, PR_TEXT)
  if (writing !== null && writing === c.store.labelOf(issue.id, TURN)) return c.log(`${issue.key} was approved again while its pull request's description is written: nothing more to do`)
  const his = (note: string) => c.note(issue, note, { [AUTHOR]: "runner" }).then(() => c.label(issue.id, yourReview(), [
    REVIEW_ASKED,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
    ...off,
  ]))
  const open = prList(c.store.labelOf(issue.id, PR))[0] ?? null // its own, first (pr.state's)
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (open && (c.store.labelOf(issue.id, PR_STATE) === "draft" || c.store.labelOf(issue.id, PR_STATE) === "ready")) {
    // His `a` with nothing new for the PR: in his review (a failure that was his, its checks failing
    // too often), it gives it back to its PR, which tries again; at review=pr already, there is nothing
    // to do (marking a draft ready is DEV-12700's).
    const tip = branch ? await worktrees.tip(c.repoOf(issue), branch).catch(() => null) : null
    if (by === "you" && tip === c.store.labelOf(issue.id, PR_HEAD)) {
      if (c.store.labelOf(issue.id, REVIEW) === "pr") throw new Error(`its PR #${open} is open already, with nothing new to push`)
      return backToPr(c, issue, off)
    }
    return pushToPr(c, issue, by, off)
  }
  const repo = c.repoOf(issue)
  await c.refuseNoRepo(issue, "merge", yourReview(), [REVIEW_DUE, ...off]) // his review: one that waited for room doesn't (DEV-13870)
  const worker = c.blockOf(issue)
  const running = !!worker && c.rows.has(worker)
  // Mid-turn: asked once that turn is over (finished, landWaiting). Jacob's own `a` keeps its
  // approved label until then whatever the project's approval setting, so landWaiting sees it taken back.
  if (running && !off.includes(TURN) && c.store.labelOf(issue.id, TURN) !== null) {
    const approval = by === "you" ? approvedLabels(new Date().toISOString(), drop) : {}
    return c.label(
      issue.id,
      {
        [REVIEW]: "handoff",
        [REVIEW_BY]: byLabel(by),
        [STATUS]: "review",
        ...approval,
      },
      [
        REVIEW_ASKED,
        REVIEW_DUE,
        REVIEW_FIX,
        ...(typeof by === "object" ? [] : APPROVED_LABELS.filter((k) => !(k in approval))),
        ...PR_OPENING,
        ...WAITING_LABELS,
      ],
    )
  }
  const parent = c.store.parentBranchOf(issue)
  if (parent && (await worktrees.hasBranch(repo, parent)))
    return startLanding(c, {
      by,
      drop,
      given: off.length ? [REVIEW, REVIEW_DUE, ...off] : [],
      issue,
      repo,
    })
  if (!branch) return his(`${why ? `${why}. ` : ""}It has no branch, so there's no pull request to open. It's in your review.`)
  c.merging.add(issue.id) // a second `a` while it's checked is the same approval
  try {
    try {
      await leakCheck({ repo, branch, parent: null, rules: c.leakRules() })
    } catch (err) {
      const e = err instanceof LandError ? err : new LandError("repo", (err as Error).message)
      // His new approval replaces any before it, its failures and drops too, as startLanding's does.
      if (by === "you" && c.keeps(issue)) {
        const set = approvedLabels(new Date().toISOString(), drop)
        await c.label(issue.id, set, APPROVED_LABELS.filter((k) => !(k in set)))
      }
      return await notLanded(c, {
        branch,
        by,
        error: e,
        issue,
        off,
      })
    }
    // pr.open=manual (DEV-17906): parked, its PR opened when Jacob says. No worker is needed for that.
    if (parks(c, issue))
      return await park(c, {
        branch,
        by,
        issue,
        off,
        repo,
      })
    if (!running) return await his(`**${approvedBy(by)}, but it can't go to a pull request yet**: its agent isn't running, and it writes the pull request's description. It's in your review: start its agent (A), then approve again.`)
    await askText(c, {
      branch,
      by,
      drop,
      issue,
      off,
      repo,
      worker: worker!,
    })
  } finally {
    c.merging.delete(issue.id)
  }
}

/** The repo's pull request template, by where GitHub looks for one: its path in the worktree, or null. */
function templateIn(dir: string): string | null {
  for (const f of [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "pull_request_template.md", "PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md", "docs/PULL_REQUEST_TEMPLATE.md"]) if (existsSync(join(dir, f))) return f
  return null
}

/** Its sub-issues that landed on its branch: Done, with a landing in their thread (`>` moves one to
 *  Done without landing it, and its work isn't here). */
async function landedSubs(c: Ctx, issue: Issue): Promise<Issue[]> {
  const subs = c.store.issues().filter((i) => i.parent === issue.id && i.status === "done")
  const landed = await Promise.all(subs.map(async (i) => ((await c.store.thread(i.id)).some((r) => r.kind === KINDS.merged || r.kind === KINDS.mergedOld) ? i : null)))
  return landed.filter((i): i is Issue => !!i)
}

/** The Linear keys its PR closes: its own, and each landed sub-issue's. */
function closesOf(c: Ctx, issue: Issue, subs: Issue[]): string[] {
  const keys = [issue, ...subs].map((i) => c.store.labelOf(i.id, LINEAR)).filter((k): k is string => !!k)
  return [...new Set(keys)]
}

/** Where the worker writes the description of `branch`'s PR, in its worktree (made if it was removed). */
async function textFile(c: Ctx, repo: string, branch: string): Promise<{ file: string; dir: string }> {
  const wt = await worktrees.ensure(repo, branch, null, c.worktreeRoot)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  return { file: join(await git(wt.path, ["rev-parse", "--absolute-git-dir"]), PR_FILE), dir: wt.path }
}

/** What askText() is told: a field a line, in name order. */
type AskTextOptions = {
  /** Its branch. */
  branch: string
  /** Who approved it. */
  by: Approver
  /** The needs Jacob said to drop with his `a`, kept with his approval. */
  drop: string[]
  /** The issue. */
  issue: Issue
  /** What named the board in the description it wrote last time. None unless it says. */
  leaked?: string
  /** Labels closed in the same write. None unless it says. */
  off?: readonly Label[]
  /** Its repo. */
  repo: string
  /** Labels that go in the same write. None unless it says. */
  set?: Record<string, string>
  /** The worker's block, which is asked. */
  worker: string
}

/** Asks the worker for the PR's description, in a turn of its own (pr.text: that turn's TURN), whose
 *  end opens the PR (opening). Who approved goes in review.by, and Jacob's `a` is kept on the issue,
 *  so it stands if the opening then fails at a step that's the worker's. A message that doesn't reach
 *  it leaves it Jacob's. */
async function askText(c: Ctx, { branch, by, drop, issue, repo, worker, ...o }: AskTextOptions) {
  const leaked = o.leaked ?? null
  const { file, dir } = await textFile(c, repo, branch)
  // The message, first: landedSubs reads the board, and one that fails then has written nothing, so
  // the caller's failure path has it (nothing on its way that never goes).
  const title = prTitle(issue.title, c.store.labelOf(issue.id, LINEAR))
  const template = templateIn(dir)
  const ask = prTextForWorker({
    closes: closesOf(c, issue, await landedSubs(c, issue)),
    file,
    leaked,
    priv: c.privateFor(issue)!,
    template,
    title,
  })
  rmSync(file, { force: true }) // an old one isn't taken for the new
  const now = new Date().toISOString()
  // His new approval replaces any before it; asked again, or after waiting for a turn (whose
  // approved labels toPr wrote then), it's the same approval, kept as it is, but only where the
  // project keeps approvals. One standing through a fix stays as it is; anyone else's carries none.
  const fresh = by === "you" && !leaked && !o.off?.includes(TURN)
  const keeps = c.keeps(issue)
  const approval = fresh && keeps ? approvedLabels(now, drop) : {}
  const unapprove = typeof by === "object" || (by === "you" && keeps && !fresh) ? [] : APPROVED_LABELS.filter((k) => !(k in approval))
  const set: Record<string, string> = {
    [PR_TEXT]: now,
    [REVIEW]: "pr",
    [REVIEW_BY]: byLabel(by),
    [STATUS]: "review",
    [TURN]: now,
    ...approval,
    ...o.set,
  }
  // A PR closed without merging (DEV-12691) is over once he approves again: its row goes, the poll
  // stops following it, and a new PR opens (its event stays in the thread). pr.head stays: the lease.
  // PRs linked by their Linear key or branch stay on the list (DEV-12726): it was only the first.
  const linked = prList(c.store.labelOf(issue.id, PR)).slice(1)
  const closed = c.store.labelOf(issue.id, PR_STATE) === "closed" ? (linked.length ? [PR_STATE, PR_AT, PR_BY] : [PR, PR_STATE, PR_AT, PR_BY]) : []
  if (closed.length && linked.length) set[PR] = prListLabel(linked)!
  // An earlier delivery's failure mark (DEV-13936) is old news once this turn opens, as in every
  // write that opens one: left, a late arrival of that message would redate this turn.
  const off = [
    PARKED,
    PARKED_BLOCK,
    PARKED_HEAD,
    PR_SENT,
    REVIEW_ASKED,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_SKIP,
    TURN_NOTE,
    ...closed,
    ...(o.off ?? []),
    ...(leaked ? [] : [PR_TRIES]),
    ...unapprove,
    ...UNDELIVERED_LABELS,
    ...WAITING_LABELS,
  ]
  // Until it has arrived (pr.sent) the message is only in memory: c.prAsking says this runner has it
  // on its way, from before pr.text is written, and a restarted runner, which hasn't, gives the issue
  // back (unasked).
  c.prAsking.add(issue.id)
  try {
    await c.label(issue.id, set, off.filter((k) => !(k in set)))
  } catch (err) {
    c.prAsking.delete(issue.id)
    throw err
  }
  // In the background: delivering waits while someone types in its prompt (up to deliver's
  // DRAFT_WAIT), and Jacob's `a` comes through the runner's queue, which no look may wait on (as
  // send() doesn't). A message that doesn't arrive leaves it his, unless its turn has moved on.
  void toAgent(c, worker, ask)
    .then(
      async () => {
        c.log(`asked ${issue.key}'s agent for its pull request's description`)
        if (c.store.labelOf(issue.id, PR_TEXT) === now) await c.label(issue.id, { [PR_SENT]: now })
      },
      async (err) => {
        c.fail(`couldn't ask ${issue.key}'s agent for its pull request's description, so it's yours: ${(err as Error).message}`)
        if (c.store.labelOf(issue.id, PR_TEXT) !== now) return
        await c.label(issue.id, yourReview(), [
          REVIEW_BY,
          TURN,
          ...APPROVED_LABELS,
          ...PR_OPENING,
        ])
      },
    )
    .catch((e) => c.fail(`couldn't label ${issue.key} after asking its agent for its pull request's description: ${(e as Error).message}`))
    .finally(() => c.prAsking.delete(issue.id))
}

/** The worker's turn writing the PR's description has ended (its reply posted): the PR is opened in
 *  the background, one landing or opening at a time per repo, under merge=running (so one a restart
 *  cuts off is Jacob's to approve again). One approved by his standing approval that he took back
 *  meanwhile is his; one he moved out of review meanwhile opens nothing. The turn closes in the same
 *  write. */
export async function opening(c: Ctx, issue: Issue) {
  const who = c.store.labelOf(issue.id, REVIEW_BY)
  const stands = c.standing(issue)
  const off = [
    PR_SENT,
    PR_TEXT,
    TURN,
    TURN_NOTE,
  ]
  // Moved on meanwhile (a move of Jacob's: Done, canceled, back to work): nothing to open.
  if (issue.status !== "review" || c.store.labelOf(issue.id, REVIEW) !== "pr") {
    c.log(`${issue.key} moved on while its pull request's description was written: none is opened`)
    const back = giveBack(c, issue.id)
    return c.store.label(issue.id, back.set, [
      PR_TRIES,
      REVIEW_BY,
      ...back.unset,
      ...off,
    ])
  }
  if (who === "jacob" && !stands)
    return c.store.label(issue.id, yourReview(), [
      PR_TRIES,
      REVIEW_BY,
      ...APPROVED_LABELS,
      ...off,
    ])
  const by: Approver = who === "jacob" ? { stands: stands! } : who === "you" ? "you" : who === "agent" ? "agent" : "none"
  const repo = c.repoOf(issue)
  c.merging.add(issue.id)
  try {
    await c.label(issue.id, { [MERGE]: "running", [MERGE_AT]: new Date().toISOString() }, off)
  } catch (err) {
    c.merging.delete(issue.id)
    throw err
  }
  const job = (c.landings.get(repo) ?? Promise.resolve())
    .then(() => openIt(c, issue.id, repo, by))
    .catch((err) => c.fail(`couldn't open ${issue.key}'s pull request: ${(err as Error).message}`))
    .finally(() => c.merging.delete(issue.id))
  c.landings.set(repo, job)
}

/** What gh said, as a step that's Jacob's: nothing the worker can fix. */
const ghFailed = (what: string, err: unknown) => new LandError("github", `${what}: ${err instanceof GhError ? err.message : (err as Error).message}`)

/** Why an opening shouldn't go on, as Jacob left the issue now: moved out of review (Done, back to
 *  work), or the approval it runs on taken back (his standing one, or his own `a` where the project
 *  keeps approvals: a message or `x` takes its label off). Null when it should. */
export function withdrawn(c: Ctx, id: string, by: Approver): string | null {
  const issue = c.store.find(id)
  if (!issue || issue.status !== "review" || c.store.labelOf(id, REVIEW) !== "pr") return "it was moved on"
  if (typeof by === "object" && !c.standing(issue)) return "your approval no longer stands"
  if (by === "you" && c.keeps(issue) && c.store.labelOf(id, APPROVED) !== "jacob") return "you took your approval back"
  return null
}

/** An opening withdrawn while it waited or tested: nothing is pushed. Its labels go; an issue still
 *  in review is his review again, and one he moved keeps the status he gave it. */
export async function stop(c: Ctx, issue: Issue, why: string) {
  c.log(`${issue.key}'s pull request isn't opened: ${why}`)
  const still = c.store.find(issue.id)?.status === "review"
  const back = giveBack(c, issue.id)
  await c.label(issue.id, still ? yourReview() : back.set, [
    MERGE,
    MERGE_AT,
    PR_TRIES,
    REVIEW_BY,
    ...(still ? APPROVED_LABELS : []),
    ...back.unset,
  ])
}

/** What gives an issue back once its opening is over without a PR: review=pr, with no PR behind it,
 *  would keep it from Jacob for good (finished takes the worker's turns as the PR's, out of Needs
 *  you). In review, it's his review again; moved elsewhere, its review=pr goes and the status he gave
 *  stays. Nothing when it has a PR of its own (pr.state: a PR linked by its key isn't the runner's,
 *  DEV-12726), or isn't at review=pr. */
export function giveBack(c: Ctx, id: string): { set: Record<string, string>; unset: Label[] } {
  if (c.store.labelOf(id, REVIEW) !== "pr" || c.store.labelOf(id, PR_STATE) !== null) return { set: {}, unset: [] }
  return c.store.find(id)?.status === "review" ? { set: yourReview(), unset: [] } : { set: {}, unset: [REVIEW] }
}

/** A description's turn whose message never reached the worker because the runner stopped first
 *  (pr.text without pr.sent, and not on its way from this runner): its turn would never end, so
 *  the issue would wait at review=pr for nothing. It's Jacob's review again, saying so; `a` asks
 *  afresh. Each look (as unstick frees a cut-off landing). */
export function unasked(c: Ctx) {
  for (const issue of c.store.issues()) {
    const at = c.store.labelOf(issue.id, PR_TEXT)
    const key = `unasked:${issue.id}:${at}`
    if (at === null || c.store.labelOf(issue.id, PR_SENT) === at || c.prAsking.has(issue.id) || c.merging.has(issue.id) || c.refused.has(key)) continue
    c.merging.add(issue.id) // until the labels are written, so it's done once
    void c
      .note(issue, "The runner stopped before its agent was asked for the pull request's description, so it's in your review: approve again to ask.", { [AUTHOR]: "runner" }, key)
      .then(() =>
        c.store.label(issue.id, giveBack(c, issue.id).set, [
          REVIEW_BY,
          TURN,
          ...APPROVED_LABELS,
          ...PR_OPENING,
        ]),
      )
      .catch((err) => c.notTaken(issue, key, `give ${issue.key} back to you after the runner stopped`, err))
      .finally(() => c.merging.delete(issue.id))
  }
}

async function openIt(c: Ctx, id: string, repo: string, by: Approver) {
  const issue = c.store.find(id)
  if (!issue) return
  // Re-read after the queue: he may have moved it, or taken his approval back, meanwhile.
  const off = withdrawn(c, id, by)
  if (off) return stop(c, issue, off)
  const branch = c.store.labelOf(id, BRANCH)
  const fail = (e: unknown) =>
    notLanded(c, {
      branch: branch ?? "",
      by,
      error: e instanceof LandError ? e : new LandError("repo", (e as Error).message),
      issue,
    })
  if (!branch) return fail(new LandError("repo", "it has no branch"))
  let text: string
  let prepared: Prepared | null = null
  let gh: Repo | null
  try {
    const { file } = await textFile(c, repo, branch)
    text = existsSync(file) ? readFileSync(file, "utf8").trim() : ""
    if (!text) throw new LandError("repo", `its agent didn't write the pull request's description (${file})`)
    gh = await originRepo(repo)
    if (!gh) throw new LandError("github", "its repo's origin isn't on GitHub")
  } catch (err) {
    return fail(err)
  }
  let failed: unknown = null
  try {
    c.log(`opening ${issue.key}'s pull request (${branch})`)
    prepared = await preparePr({
      branch,
      repo,
      root: c.worktreeRoot,
      slots: { dir: slotsDir(c.stateDir ?? stateDir()), n: c.config.testSlots ?? defaultSlots() },
      test: c.setting(issue, TEST),
    })
    await leakCheck({ repo, branch, parent: null, rules: c.leakRules() })
  } catch (err) {
    failed = err
  }
  // And again after the tests (up to 15 minutes), however they ended, before anything acts on them:
  // a failure sent to the worker, the description asked for again, or the push.
  const late = withdrawn(c, id, by)
  if (late) return stop(c, issue, late)
  if (failed || !prepared) return fail(failed)
  const title = prTitle(issue.title, c.store.labelOf(id, LINEAR))
  const subs = await landedSubs(c, issue)
  const body = prBody(text, closesOf(c, issue, subs))
  const leaks = prLeaks({ title, body }, c.leakRules())
  if (leaks.length)
    return textLeaked(c, {
      branch,
      by,
      inTitle: leaks.some((l) => l.where === "the PR's title"),
      issue,
      list: leakList(leaks),
      onto: prepared.onto,
      repo,
      summary: leakSummary(leaks),
    })
  // What the runner pushed, now or before a stop: a PR whose head is one of them is its own.
  const ours = new Set([prepared.head, ...[c.store.labelOf(id, PR_HEAD), c.store.labelOf(id, PR_PUSH)].filter((x): x is string => !!x)])
  try {
    await pushLeased(c, id, repo, branch, prepared.head)
  } catch (err) {
    return fail(err)
  }
  // Before anything that can fail: the next push's lease is what this one pushed.
  await c.label(id, { [PR_HEAD]: prepared.head }, [PR_PUSH])
  let pr: { number: number; url: string; draft: boolean }
  let found = false
  try {
    // A runner stopped after opening it, before labelling: it's on GitHub, so that's where to look.
    // Its head is what the runner pushed (now, or last): a fork's PR from a branch of the same name isn't.
    const open = (await c.deps.github.prList(gh, branch)).find((p) => p.state === "open" && ours.has(p.headSha))
    found = !!open
    pr = open ? { number: open.number, url: open.url, draft: open.draft } : { ...(await c.deps.github.prCreate(gh, { head: branch, base: prepared.base, title, body })), draft: true }
  } catch (err) {
    return fail(ghFailed(`${branch} is pushed, but its pull request couldn't be opened`, err))
  }
  // The event first (keyed, so posted once), as a landing's note is: a stop before the labels
  // doesn't lose the PR's address.
  await c.note(issue, prOpenedText({ number: pr.number, url: pr.url, branch, onto: prepared.onto, commits: prepared.commits, test: prepared.test, found, by }), prLabels("opened", pr.number, pr.url, prepared.commits), `pr:${id}:${pr.number}`)
  // A status he changed while it pushed stays his: only an issue still in review is put at review=pr.
  const still = c.store.find(id)?.status === "review"
  await c.label(
    id,
    {
      // Its own first, then any PR linked by its Linear key or branch meanwhile (DEV-12726).
      [PR]: prListLabel([pr.number, ...prList(c.store.labelOf(id, PR))])!,
      [PR_AT]: new Date().toISOString(),
      [PR_HEAD]: prepared.head,
      [PR_STATE]: pr.draft ? "draft" : "ready",
      ...(still ? { [REVIEW]: "pr", [STATUS]: "review" } : {}),
    },
    [
      MERGE,
      MERGE_AT,
      PARKED_OPEN,
      PR_BY,
      REVIEW_BY,
      REVIEW_DUE,
      REVIEW_FIX,
      REVIEW_REBASE,
      REVIEW_SKIP,
      ...APPROVED_LABELS,
      ...PR_OPENING,
      ...(still ? WAITING_LABELS : []),
    ],
  )
  c.log(`${found ? "found" : "opened"} ${issue.key}'s draft PR #${pr.number}`)
  pollSoon(c, repo)
  // Each sub-issue that landed on its branch is in it too (DEV-12726): shown on its card and thread.
  // Already Done, so nothing follows it; a stop before this only loses that.
  for (const sub of subs)
    await c.label(sub.id, { [PR]: prListLabel([...prList(c.store.labelOf(sub.id, PR)), pr.number])! }).catch((err) => c.fail(`${issue.key}'s PR #${pr.number} opened, but ${sub.key} couldn't be labelled with it: ${(err as Error).message}`))
}

/** What textLeaked() is told: a field a line, in name order. */
type TextLeakedOptions = {
  /** Its branch. */
  branch: string
  /** Who approved it. */
  by: Approver
  /** Whether the title (the issue's) is what names the board. */
  inTitle: boolean
  /** The issue. */
  issue: Issue
  /** What named the board, a line each (leakList). */
  list: string
  /** The branch the pull request goes to. */
  onto: string
  /** Its repo. */
  repo: string
  /** What named the board, in a sentence (leakSummary). */
  summary: string
}

/** The PR's title or body names the board (the leak check, DEV-12676): nothing was pushed. The body
 *  is the worker's, so it's asked to write it again, with what named the board, at most RETRIES times
 *  for one approval; then, or when the title (the issue's) is what names it, it's Jacob's. */
async function textLeaked(c: Ctx, { branch, by, inTitle, issue, list, onto, repo, summary }: TextLeakedOptions) {
  const tries = Number(c.store.labelOf(issue.id, PR_TRIES)) || 0
  const worker = c.blockOf(issue)
  if (inTitle || tries >= RETRIES || !worker || !c.rows.has(worker)) {
    const why = inTitle ? `${summary}: the title is the issue's, so rename the issue` : summary
    return notLanded(c, {
      branch,
      by,
      error: new LandError("github", why, list, onto),
      issue,
    })
  }
  await c.note(issue, `**${approvedBy(by)}, but its pull request's description ${summary.replace(/^it /, "")}**. Nothing was pushed. Its agent is asked to write it again.\n\n\`\`\`\n${list}\n\`\`\``, { [AUTHOR]: "runner" })
  // One write: the opening's labels go as the new turn's come, so nothing is left with neither.
  await askText(c, {
    branch,
    by,
    drop: [],
    issue,
    leaked: list,
    off: [MERGE, MERGE_AT],
    repo,
    set: { [PR_TRIES]: String(tries + 1) },
    worker,
  })
}
