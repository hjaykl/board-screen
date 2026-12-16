// An open pull request's failing checks, conflicts and pushes (DEV-12697; DEV-12564's proposal, "Ready:
// the team's" and "A force-push by someone else"). The PR poll (src/runner/pr-poll.ts) hands each open
// PR it read to watchOpen; src/pr-fix.ts says what it needs, and this does it:
//
// - Its checks failed on its head (required ones; all, in a repo with none): to the worker as a failed
//   landing is (landing.ts, notLanded), the failing checks' names and the tails of their logs, Jacob's
//   approval standing. Once per head commit: pr.ci, written with the issue's move to In Progress.
// - It conflicts with its base, or is behind a base that must be up to date, its worker not in a turn:
//   its branch is brought up to date in the worktree the project's way (pr.update: rebase, or merge), in the background, one
//   at a time per repo with landings. Clean, the tests and the leak check run and it's pushed with the
//   lease; conflicting (or tests failing, or a leak), to the worker as a conflicted landing.
// - Someone else pushed to its branch: never pushed over. Once its worker is idle their commits are
//   fetched (its branch fast-forwarded when nothing of its own would be lost), it's told, and Jacob has
//   a Needs-you row; their commit is the next push's lease, and a fix that doesn't have it isn't pushed.
// - The worker's fix, once the reviewer passes it with his approval standing (or he approves it: `a`),
//   is pushed to the same PR with the lease after the leak check (pushToPr, from pr.ts's toPr), and the
//   issue is its PR's again (review=pr).
//
// Restart safety: what it must not do twice is on the board. A failure sent is pr.ci (and a keyed
// note); a push is pr.push then pr.head (pushLeased), and a push a stop kept from its pr.head is taken
// as the runner's own (prDue's `ours`); someone else's push is believed only when origin agrees, since
// a read can be from before the runner's own (review 1); an update writes pr.updating (the PR's head)
// before it moves the branch, and the commit it made once it has, so one a stop cut off is undone and
// done afresh when nothing else is on the branch, and is Jacob's when something is (review 2); a fix's push runs under merge=running, so one cut off is Jacob's to approve again, and his
// `a` with nothing new gives the issue back to its PR (backToPr).

import { approvedLabels } from "../approval"
import type {
  Pr,
  Repo,
} from "../github"
import {
  fetchTheirs,
  fixToPush,
  LandError,
  leakCheck,
  pushBranch,
  remoteHead,
  undoUpdate,
  updatePr,
} from "../land"
import type { Issue } from "../model"
import {
  approvedBy,
  type Approver,
} from "../notes"
import {
  checksOutput,
  checksWhy,
  ciKey,
  fixPushedText,
  prDue,
  prEventKey,
  theirsForWorker,
  theirsText,
  updatedText,
  updateHow,
} from "../pr-fix"
import { stateDir } from "../requests"
import {
  defaultSlots,
  slotsDir,
} from "../slots"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  waitsForYou,
  yourReview,
} from "./context"
import { originRepo } from "./github"
import { notLanded } from "./landing"
import { toAgent } from "./messages"
import { pollSoon } from "./pr-poll"
import {
  stop,
  withdrawn,
} from "./pr"
import {
  APPROVED,
  APPROVED_AT,
  APPROVED_BASE,
  APPROVED_DROP,
  APPROVED_HEAD,
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  BY,
  COMMITS,
  INTO,
  KIND,
  KINDS,
  type Label,
  MERGE,
  MERGE_AT,
  PR,
  PR_CI,
  PR_EVENT,
  PR_HEAD,
  PR_OPENING,
  PR_PUSH,
  PR_THEIRS,
  PR_UPDATE,
  PR_UPDATING,
  PR_URL,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_REBASE,
  REVIEW_SKIP,
  SCOPE,
  STATUS,
  TEST,
  TURN,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
  WHY,
} from "../labels"

/** Pushes `head` to the issue's branch on origin with the lease (pr.head), as an opening does: what
 *  an earlier push of its own left there before a stop let it label it (pr.push) is taken as the
 *  lease first, and what it's about to push is written before the push, so a stop between the push and
 *  pr.head never blocks the next one. Throws a LandError (`push`) when refused, someone else having
 *  pushed among the reasons; never forces. The caller writes pr.head once it's pushed. */
export async function pushLeased(c: Ctx, id: string, repo: string, branch: string, head: string): Promise<void> {
  let lease = c.store.labelOf(id, PR_HEAD)
  const mine = c.store.labelOf(id, PR_PUSH)
  // That earlier push made it to origin: it becomes pr.head before pr.push is overwritten, so a
  // second failure in a row (this push refused, or another stop) still knows it as the runner's.
  if (mine && mine !== lease && (await remoteHead(repo, branch)) === mine) {
    await c.label(id, { [PR_HEAD]: mine }, [PR_PUSH])
    lease = mine
  }
  await c.label(id, { [PR_PUSH]: head })
  await pushBranch({ repo, branch, head, lease, mine })
}

/** The runner's PR of an issue: the first number of its pr label (pr=14, or pr=14,17 with several). */
const prOf = (c: Ctx, id: string) => Number.parseInt(c.store.labelOf(id, PR) ?? "", 10)

/** An open PR's address, from its repo's origin (the poll's last read has it, but not after a restart). */
async function prUrl(c: Ctx, repo: string, n: number): Promise<string> {
  const had = c.prLast.get(`${repo}#${n}`)?.url
  if (had) return had
  const gh = await originRepo(repo).catch(() => null)
  return gh ? `https://${gh.host}/${gh.owner}/${gh.name}/pull/${n}` : `PR #${n}`
}

/** Who lets the worker's fix of an open PR through: Jacob's approval, standing, where his review is
 *  on and the project keeps approvals (written now when it isn't on the issue: the one that opened the
 *  PR, whose labels the opening took off); else the reviewer, or no one. */
async function approverFor(c: Ctx, issue: Issue): Promise<Approver> {
  const s = c.stagesFor(issue)
  if (!s.you || !c.keeps(issue)) return s.agent ? "agent" : "none"
  const at = c.standing(issue)
  if (at) return { stands: at }
  const now = new Date().toISOString()
  await c.label(issue.id, approvedLabels(now, []))
  return { stands: now }
}

/** Whether its PR is the runner's to act on for checks and conflicts: in review at review=pr (not with
 *  its worker, nor in Jacob's review), not being landed, opened or pushed, and its worker not in a turn
 *  (Jacob wrote to it, or it was told of someone's push): a rebase never runs under it, and its failing
 *  checks wait for that turn to end (review 1). `busy`: what this runner holds it for already. */
const prHasIt = (c: Ctx, issue: Issue, busy = c.merging.has(issue.id)) =>
  issue.status === "review" && c.store.labelOf(issue.id, REVIEW) === "pr" && !issue.merging && !busy && c.store.labelOf(issue.id, TURN) === null

/** What an open PR the poll read needs, done (the order is src/pr-fix.ts's). `folder`: its repo. */
export async function watchOpen(c: Ctx, issue: Issue, folder: string, gh: Repo, pr: Pr) {
  const id = issue.id
  if (pr.state !== "open" || issue.merging || c.merging.has(id)) return
  let required: ReadonlySet<string> = new Set()
  // Only asked when a check failed: read once per repo and base, kept in memory (src/github.ts).
  if (pr.checks.some((ch) => ch.state === "fail") && prHasIt(c, issue)) {
    const key = `${folder}#${pr.base}`
    try {
      required = await c.deps.github.requiredChecks(gh, pr.base)
      c.prUnread.delete(key)
    } catch (err) {
      if (!c.prUnread.has(key)) c.warn(`GitHub: couldn't read the checks ${pr.base} requires, so ${issue.key}'s failing checks wait: ${(err as Error).message}`)
      c.prUnread.add(key)
      return
    }
  }
  const due = prDue({
    head: c.store.labelOf(id, PR_HEAD),
    pr,
    push: c.store.labelOf(id, PR_PUSH),
    required,
    sent: c.store.labelOf(id, PR_CI),
  })
  if (!due) return
  if (due.what === "ours") {
    c.log(`${issue.key}'s PR #${pr.number} is at ${due.sha.slice(0, 7)}, the runner's own push: that's its lease now`)
    return c.label(id, { [PR_HEAD]: due.sha }, [PR_PUSH])
  }
  if (due.what === "theirs") {
    // GitHub's word is checked against origin first: a read answered from before the runner's own
    // push (sent before it, or GitHub not caught up yet) names the PR's old head (review 1).
    const branch = c.store.labelOf(id, BRANCH) ?? pr.head
    const there = await remoteHead(folder, branch).catch(() => null)
    if (there !== due.sha) return c.log(`${issue.key}'s PR #${pr.number} reads as at ${due.sha.slice(0, 7)}, but origin's ${branch} is at ${there?.slice(0, 7) ?? "(unreachable)"}: a stale read, looked at again next time`)
    return theirs(c, issue, folder, pr, due.sha, due.by)
  }
  if (!prHasIt(c, issue)) return
  if (due.what === "update") return updateSoon(c, issue, folder, pr, due.why)
  // Its failing checks, to the worker, with every failed run's log.
  const branch = c.store.labelOf(id, BRANCH) ?? pr.head
  const logs = new Map<number, string>()
  for (const run of new Set(due.failed.map((ch) => ch.runId).filter((r): r is number => r !== null))) {
    logs.set(run, await c.deps.github.failedLog(gh, run, 40).catch((err: Error) => `(its log couldn't be read: ${err.message})`))
  }
  const fresh = c.store.find(id)
  if (!fresh || !prHasIt(c, fresh) || c.store.labelOf(id, PR_HEAD) !== pr.headSha) return // moved on while the logs were read
  const by = await approverFor(c, fresh)
  await notLanded(c, {
    at: {
      also: { [PR_CI]: pr.headSha },
      event: "checks",
      key: ciKey(id, pr.headSha),
      number: pr.number,
      url: pr.url,
    },
    branch,
    by,
    error: new LandError("checks", checksWhy(due.failed, pr.headSha), checksOutput(due.failed, due.others, logs)),
    issue: fresh,
  })
  c.log(`${issue.key}'s PR #${pr.number}: its checks failed on ${pr.headSha.slice(0, 7)} (${due.failed.map((ch) => ch.name).join(", ")}): sent to its agent`)
}

/** Someone else pushed to its PR's branch (`sha`, by `by`). Nothing is pushed over it. Once its worker
 *  is idle (no turn open), their commits are fetched into the worktree, the thread says so, their
 *  commit becomes the lease (pr.head) and who pushed is kept (pr.theirs: Jacob's Needs-you row), and
 *  the worker is told, in a turn of its own. */
async function theirs(c: Ctx, issue: Issue, folder: string, pr: Pr, sha: string, by: string | null) {
  const id = issue.id
  if (c.store.labelOf(id, TURN) !== null) return // its worker is at work: once it's idle
  const branch = c.store.labelOf(id, BRANCH) ?? pr.head
  c.merging.add(id) // a push or an approval meanwhile waits
  try {
    const { moved } = await fetchTheirs({ repo: folder, branch, sha })
    const worker = c.blockOf(issue)
    const running = !!worker && c.rows.has(worker)
    const who = by ?? "someone"
    await c.reply(
      id,
      theirsText({ agent: running ? (issue.agent ?? "its agent") : null, branch, by, moved, number: pr.number, sha, url: pr.url }),
      {
        [AUTHOR]: "runner",
        [KIND]: KINDS.pr,
        [PR]: String(pr.number),
        [PR_EVENT]: "theirs",
        [PR_URL]: pr.url,
        ...(by ? { [BY]: by } : {}),
      },
      prEventKey(id, pr.number, "theirs", sha),
    )
    const now = new Date().toISOString()
    await c.label(
      id,
      {
        [PR_HEAD]: sha,
        [PR_THEIRS]: who,
        ...waitsForYou(now),
        ...(running ? { [TURN]: now } : {}),
      },
      [
        PR_PUSH,
        ...(running ? UNDELIVERED_LABELS : []),
      ],
    )
    c.log(`${issue.key}'s PR #${pr.number}: ${who} pushed to ${branch} (${sha.slice(0, 7)}); ${moved ? "its worktree has it" : "fetched, its worktree left as it was"}`)
    if (!running) return
    await toAgent(c, worker!, theirsForWorker({ branch, by, moved, number: pr.number, sha })).catch(async (err: Error) => {
      c.fail(`couldn't tell ${issue.key}'s agent that ${who} pushed to its branch: ${err.message}`)
      if (c.store.labelOf(id, TURN) === now) await c.label(id, {}, [TURN])
    })
  } catch (err) {
    c.fail(`couldn't fetch what was pushed to ${issue.key}'s branch: ${(err as Error).message}`)
  } finally {
    c.merging.delete(id)
  }
}

/** Its PR conflicts with its base (or is behind one that must be up to date): its branch is brought
 *  up to date in the background, one at a time per repo with landings, the issue held meanwhile (in
 *  memory, and pr.updating on the board: what a stop leaves is settled by the next read). */
function updateSoon(c: Ctx, issue: Issue, folder: string, pr: Pr, why: "conflict" | "behind") {
  c.merging.add(issue.id)
  const job = (c.landings.get(folder) ?? Promise.resolve())
    .then(() => updateIt(c, issue.id, folder, pr, why))
    .catch((err) => c.fail(`couldn't bring ${issue.key}'s PR #${pr.number} up to date: ${(err as Error).message}`))
    .finally(() => c.merging.delete(issue.id))
  c.landings.set(folder, job)
}

/** What pr.updating says: the PR's head the update was for, and, once the update rebased or merged,
 *  the commit it made (`<was> <made>`). */
const updating = (c: Ctx, id: string): { was: string; made: string | null } | null => {
  const [was, made] = (c.store.labelOf(id, PR_UPDATING) ?? "").split(" ")
  return was ? { was, made: made || null } : null
}

/** An update of its own that wasn't pushed (pr.updating: cut off by a stop, or given up because the
 *  issue moved on, its worker began a turn, or origin couldn't be reached), settled: its branch put
 *  back at what the PR has, only when nothing but that update is on it (review 2: never the worker's
 *  commits). True when the branch is as the PR has it now, so an update may go on. Never under a turn
 *  (false: looked at again once it's over). Anything else on the branch (the worker committed on top
 *  of it, or has a rebase of its own under way) is left as it is, and the issue is Jacob's to look at,
 *  saying so, while its PR still has it (in review at review=pr); moved on, nothing of it moves
 *  (review 3). An undo uncommitted changes refuse waits, said once. */
async function settle(c: Ctx, issue: Issue, repo: string, branch: string, pr: Pr): Promise<boolean> {
  const id = issue.id
  const u = updating(c, id)
  if (!u) return true
  if (u.was !== pr.headSha) {
    await c.label(id, {}, [PR_UPDATING]) // an update of a head the PR has moved on from: nothing of it is the PR's
    return true
  }
  if (c.store.labelOf(id, TURN) !== null) return false
  let r: "undone" | "other"
  try {
    r = await undoUpdate({ repo, branch, to: u.was, made: u.made })
  } catch (err) {
    const said = `undo:${id}:${u.made}`
    if (!c.prOffHead.has(said)) c.warn(`couldn't put ${issue.key}'s ${branch} back at ${u.was.slice(0, 7)} after an update that wasn't pushed, so its PR #${pr.number} isn't updated: ${(err as Error).message}`)
    c.prOffHead.add(said)
    return false
  }
  if (r === "undone") {
    await c.label(id, {}, [PR_UPDATING])
    return true
  }
  // Only while its PR still has it is it his: moved on (handed off to the reviewer, canceled, In
  // Progress), its status, review and branch are left alone, pr.updating with them (a fix's push
  // clears it), and the worker's commits go the way the issue does (review 3).
  const now = c.store.find(id)
  if (now?.status !== "review" || c.store.labelOf(id, REVIEW) !== "pr") {
    c.log(`${issue.key}'s ${branch} has work on top of an update that wasn't pushed, and it has moved on: left as it is`)
    return false
  }
  const url = pr.url
  await c.note(
    issue,
    `**PR #${pr.number}'s branch has work that isn't on the PR**: ${url}\n\nThe runner rebased or merged ${branch} to bring the PR up to date and didn't push it (it was stopped, or the issue moved on), and since then something else was put on ${branch} here: a commit, or a rebase under way. It's left exactly as it is. It's in your review: look at the branch (\`gd\`), then \`a\` pushes it to the PR (with the lease, after the leak check), or write to its agent.`,
    {
      [AUTHOR]: "runner",
      [KIND]: KINDS.pr,
      [PR]: String(pr.number),
      [PR_EVENT]: "failed",
      [PR_URL]: url,
      [WHY]: "its branch has work that isn't on the PR",
    },
    `pr:${id}:${pr.number}:other:${u.was}`,
  )
  await c.label(id, yourReview(), [PR_UPDATING])
  c.log(`${issue.key}'s ${branch} has work on top of an update that wasn't pushed: left as it is, and it's in Jacob's review`)
  return false
}

/** Whether an update queued for `pr` should go on, re-read now: still the PR's (in review at
 *  review=pr, its worker not in a turn), the same PR, at the head the update was for. */
const stillDue = (c: Ctx, id: string, pr: Pr) => {
  const issue = c.store.find(id)
  return !!issue && prHasIt(c, issue, false) && prOf(c, id) === pr.number && c.store.labelOf(id, PR_HEAD) === pr.headSha
}

/** Why an update failed is only that origin couldn't be reached (a fetch, the lease's ls-remote): it
 *  waits for the next read rather than going to Jacob, who could do nothing about it (review 1). */
const unreachable = (e: LandError) => e.step === "push" && /^couldn't (fetch|reach) origin/.test(e.message)

async function updateIt(c: Ctx, id: string, repo: string, pr: Pr, why: "conflict" | "behind") {
  const issue = c.store.find(id)
  // Re-read after the queue: moved on, its PR replaced or pushed to, or its worker in a turn, meanwhile.
  if (!issue || !stillDue(c, id, pr)) return
  const branch = c.store.labelOf(id, BRANCH)
  if (!branch) return
  // An update of its own a stop cut off (pr.updating): undone when nothing else is on the branch, and
  // done afresh below; else Jacob's.
  if (!(await settle(c, issue, repo, branch, pr))) return
  // Only what the PR has: work in its branch that isn't pushed hasn't been through review.
  const tip = (await worktrees.tip(repo, branch).catch(() => null))?.replace(/\+dirty$/, "") ?? null
  if (tip !== pr.headSha) {
    const said = `${id}:${tip}`
    if (!c.prOffHead.has(said)) c.warn(`${issue.key}'s PR #${pr.number} ${why === "conflict" ? "conflicts with" : "is behind"} ${pr.base}, but ${branch} here (${tip?.slice(0, 7) ?? "gone"}) isn't what the PR has (${pr.headSha.slice(0, 7)}), so it isn't updated`)
    c.prOffHead.add(said)
    return
  }
  const how = updateHow(c.store.projectLabel(c.projectOf(issue), PR_UPDATE))
  const onto = `origin/${pr.base}`
  const failed = async (err: unknown) => {
    const e = err instanceof LandError ? err : new LandError("repo", (err as Error).message)
    if (unreachable(e)) {
      // Nothing to hand anyone: the branch goes back to what the PR has, and the next read tries again.
      await settle(c, c.store.find(id) ?? issue, repo, branch, pr)
      return c.warn(`couldn't bring ${issue.key}'s PR #${pr.number} up to date, so it's tried again at the next read: ${e.message}`)
    }
    // Moved on meanwhile (his x or a message opened a turn, it was canceled, its worker began one): the
    // failure is nobody's to hand on, and above all no approval is written for work he hasn't seen
    // (review 3). Settled as an update that wasn't pushed is.
    if (!stillDue(c, id, pr)) {
      const back = await settle(c, c.store.find(id) ?? issue, repo, branch, pr)
      return c.log(`${issue.key} moved on while its branch was updated, and the update failed (${e.message}): nothing said or moved${back ? `, and its branch is back at ${pr.headSha.slice(0, 7)}` : ""}`)
    }
    const fresh = c.store.find(id) ?? issue
    const by = await approverFor(c, fresh)
    await notLanded(c, {
      at: { event: "failed", merge: how === "merge", number: pr.number, url: pr.url },
      branch,
      by,
      error: e,
      issue: fresh,
    })
    // The worker has it as it is now (a conflict undone; tests failing on the rebased branch, which is its to fix).
    await c.label(id, {}, [PR_UPDATING])
  }
  // Before anything moves the branch: a stop from here on leaves this, and the next read settles it.
  // Once rebased or merged, before the tests, the commit it made too: only that is ever undone.
  await c.label(id, { [PR_UPDATING]: pr.headSha })
  let r: Awaited<ReturnType<typeof updatePr>>
  try {
    c.log(`${issue.key}'s PR #${pr.number} ${why === "conflict" ? "conflicts with" : "is behind"} ${pr.base}: ${how === "rebase" ? "rebasing onto" : "merging in"} ${onto}`)
    r = await updatePr({
      branch,
      how,
      onto,
      repo,
      root: c.worktreeRoot,
      slots: { dir: slotsDir(c.stateDir ?? stateDir()), n: c.config.testSlots ?? defaultSlots() },
      test: c.store.projectLabel(c.projectOf(issue), TEST),
      moved: (head) => c.label(id, { [PR_UPDATING]: `${pr.headSha} ${head}` }),
    })
    if (r.changed) await leakCheck({ repo, branch, parent: null, rules: c.leakRules() })
  } catch (err) {
    return failed(err)
  }
  if (!r.changed) {
    await c.label(id, {}, [PR_UPDATING])
    return c.log(`${issue.key}'s ${branch} is on ${onto} already: GitHub will see it`)
  }
  // Moved on while it rebased and tested (up to 15 minutes), or its worker began a turn: nothing is
  // pushed, and the branch goes back to what the PR has, so nothing unreviewed is left in it.
  if (!stillDue(c, id, pr)) {
    // Settled now if it can be; under a turn, once that's over (the next read, as after a stop).
    const back = await settle(c, c.store.find(id) ?? issue, repo, branch, pr)
    return c.log(`${issue.key} moved on while its branch was updated: nothing pushed${back ? `, and its branch is back at ${pr.headSha.slice(0, 7)}` : ""}`)
  }
  try {
    await pushLeased(c, id, repo, branch, r.head)
  } catch (err) {
    return failed(err)
  }
  await c.label(id, { [PR_HEAD]: r.head }, [PR_PUSH, PR_THEIRS, PR_UPDATING])
  await c.note(
    issue,
    updatedText({ base: pr.base, how, number: pr.number, test: r.test, url: pr.url, why }),
    {
      [AUTHOR]: "runner",
      [INTO]: pr.base,
      [KIND]: KINDS.pr,
      [PR]: String(pr.number),
      [PR_EVENT]: "updated",
      [PR_URL]: pr.url,
      [SCOPE]: how,
    },
    prEventKey(id, pr.number, "updated", r.head),
  )
  c.log(`${issue.key}'s PR #${pr.number}: ${branch} ${how === "rebase" ? "rebased onto" : "merged with"} ${onto} and pushed (${r.head.slice(0, 7)})`)
  pollSoon(c, repo)
}

/** Jacob's `a` on an issue in his review whose branch is what its open PR has (DEV-12697 review 1):
 *  nothing to push, so it goes back to its PR, which looks at it afresh. His new approval replaces
 *  what came before it: the count of failures goes, and so does pr.ci, so checks that still fail on
 *  that commit go to the worker again (his `a` tries again), and a conflict is updated again. */
export async function backToPr(c: Ctx, issue: Issue, off: readonly Label[] = []) {
  const n = prOf(c, issue.id)
  const url = await prUrl(c, c.repoOf(issue), n)
  await c.note(issue, `**Approved: nothing new to push, so it's back with PR #${n}**: ${url}\n\nIts checks and whether it can merge are looked at afresh: checks that still fail go to its agent again.`, {
    [AUTHOR]: "runner",
    [KIND]: KINDS.pr,
    [PR]: String(n),
    [PR_EVENT]: "back",
    [PR_URL]: url,
  })
  const set = { [REVIEW]: "pr", [STATUS]: "review" }
  await c.label(issue.id, set, [
    PR_CI,
    REVIEW_ASKED,
    REVIEW_BY,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_SKIP,
    ...APPROVED_LABELS,
    ...off.filter((k) => !(k in set)),
    ...WAITING_LABELS,
  ])
  c.log(`${issue.key} approved with nothing new to push: back with its PR #${n}`)
  pollSoon(c, c.repoOf(issue))
}

/** The worker's fix of an open PR, let through (`by`: the reviewer with Jacob's approval standing, his
 *  `a`, the reviewer with his review off, or no one), is pushed to the same PR: in the background, one
 *  at a time per repo with landings, under merge=running (a stop cuts it off: Jacob's to approve
 *  again, as a landing's). `off`: labels that go in the same write. */
export async function pushToPr(c: Ctx, issue: Issue, by: Approver, off: readonly Label[] = []) {
  const id = issue.id
  await c.refuseNoRepo(issue, "merge", yourReview(), [REVIEW_DUE, ...off]) // his review: one that waited for room doesn't (DEV-13870)
  const repo = c.repoOf(issue)
  c.merging.add(id)
  const now = new Date().toISOString()
  // His `a` is a new approval: it replaces any before it, and its count of failures.
  const set: Record<string, string> = {
    [MERGE]: "running",
    [MERGE_AT]: now,
    [REVIEW]: "pr",
    [STATUS]: "review",
    ...(by === "you" && c.keeps(issue) ? approvedLabels(now, []) : {}),
  }
  try {
    await c.label(id, set, [
      REVIEW_ASKED,
      REVIEW_DUE,
      REVIEW_FIX,
      ...(by === "you" ? APPROVED_LABELS.filter((k) => !(k in set)) : []),
      ...off.filter((k) => !(k in set)),
      ...WAITING_LABELS,
    ])
  } catch (err) {
    c.merging.delete(id)
    throw err
  }
  const job = (c.landings.get(repo) ?? Promise.resolve())
    .then(() => pushIt(c, id, repo, by))
    .catch((err) => c.fail(`couldn't push ${issue.key}'s fix to its pull request: ${(err as Error).message}`))
    .finally(() => c.merging.delete(id))
  c.landings.set(repo, job)
}

async function pushIt(c: Ctx, id: string, repo: string, by: Approver) {
  const issue = c.store.find(id)
  if (!issue) return
  const off = withdrawn(c, id, by)
  if (off) return stop(c, issue, off)
  const n = prOf(c, id)
  const url = await prUrl(c, repo, n)
  const branch = c.store.labelOf(id, BRANCH)
  const fail = (e: unknown) =>
    notLanded(c, {
      at: { event: "failed", number: n, url },
      branch: branch ?? "",
      by,
      error: e instanceof LandError ? e : new LandError("repo", (e as Error).message),
      issue,
    })
  if (!branch) return fail(new LandError("repo", "it has no branch"))
  const lease = c.store.labelOf(id, PR_HEAD)
  let fix: { head: string; commits: number }
  try {
    // Someone else's push (pr.theirs) is the lease now: a fix without their commits would throw them away.
    fix = await fixToPush({ repo, branch, keep: c.store.labelOf(id, PR_THEIRS) ? lease : null, root: c.worktreeRoot })
    if (fix.head !== lease) await leakCheck({ repo, branch, parent: null, rules: c.leakRules() })
  } catch (err) {
    return fail(err)
  }
  const late = withdrawn(c, id, by)
  if (late) return stop(c, issue, late)
  const nothing = fix.head === lease
  if (!nothing) {
    c.log(`pushing ${issue.key}'s fix to its PR #${n} (${branch})`)
    try {
      await pushLeased(c, id, repo, branch, fix.head)
    } catch (err) {
      return fail(err)
    }
    // Before anything that can fail: the next push's lease is what this one pushed.
    await c.label(id, { [PR_HEAD]: fix.head }, [PR_PUSH, PR_THEIRS, PR_UPDATING])
  }
  await c.note(
    issue,
    fixPushedText({ by: approvedBy(by), commits: fix.commits, nothing, number: n, url }),
    {
      [AUTHOR]: "runner",
      [COMMITS]: String(fix.commits),
      [KIND]: KINDS.pr,
      [PR]: String(n),
      [PR_EVENT]: nothing ? "back" : "pushed",
      [PR_URL]: url,
    },
    nothing ? undefined : prEventKey(id, n, "pushed", fix.head),
  )
  // Back to its PR. What was let through is over; the count of failures since his approval stays, so
  // a fix that keeps failing its checks comes to him in the end (RETRIES).
  const still = c.store.find(id)?.status === "review"
  await c.label(id, still ? { [REVIEW]: "pr", [STATUS]: "review" } : {}, [
    APPROVED,
    APPROVED_AT,
    APPROVED_BASE,
    APPROVED_DROP,
    APPROVED_HEAD,
    MERGE,
    MERGE_AT,
    REVIEW_BY,
    REVIEW_DUE,
    REVIEW_FIX,
    REVIEW_REBASE,
    REVIEW_SKIP,
    ...PR_OPENING,
    ...(still ? WAITING_LABELS : []),
  ])
  c.log(nothing ? `${issue.key}'s fix had nothing new for PR #${n}: back with the PR` : `pushed ${issue.key}'s fix to its PR #${n} (${fix.head.slice(0, 7)})`)
  if (!nothing) pollSoon(c, repo)
}
