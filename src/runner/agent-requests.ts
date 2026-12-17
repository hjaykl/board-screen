// The agents' requests (DEV-10480, out of src/runner.ts): what an agent asks through `issue`
// (src/issue-main.ts). `ready` hands its issue to review, `thread` reads its thread, `file` files a
// new issue (`issue new`), `followUp` moves a Done issue's agent onto a follow-up issue (DEV-828),
// `log` adds an entry to today's daily log (`issue log`, DEV-12640), `suggest` files the keeper's or the
// lead's suggestion (`issue suggest`, DEV-147, src/runner/suggestions.ts).
// Each is answered in answers/<id>.json, which its `issue` prints.

import {
  type Issue,
  prDraft,
  prFeedback,
  splitText,
} from "../model"
import {
  type Request,
  writeAnswer,
} from "../requests"
import { followUpText } from "../resurrect"
import { lastVerdict } from "../review"
import { threadMarkdown } from "../thread"
import {
  persist,
  WriteError,
} from "../writes"
import * as worktrees from "../worktrees"
import { type Ctx } from "./context"
import { suggest } from "./suggestions"
import {
  hasRoom,
  onward,
  review,
  reviewerDidntStart,
  waitForRoom,
} from "./reviews"
import { rebaseCheck } from "./rebase"
import { checkText } from "../rebase"
import {
  busyForWorker,
  conflictForWorker,
  conflictNote,
  rebasedForWorker,
  rebasedLabels,
} from "../handoff"
import { rebaseAtHandOff } from "./handoff"
import {
  evidenceOf,
  testsLabels,
} from "./evidence"
import {
  logEntryFor,
  logHandOff,
} from "./log-entries"
import {
  AGENT_ENTRIES,
  AGENT_ENTRY_MAX,
  agentEntry,
} from "../log"
import {
  branchFor,
  checkout,
} from "./worktree"
import {
  AFTER_DONE,
  AGENT,
  APPROVED_LABELS,
  AUTHOR,
  BRANCH,
  FILED,
  FOLLOWED,
  FOLLOWS,
  FOLLOWS_REQ,
  FROM,
  KIND,
  KINDS,
  labelText,
  MERGE_AGAIN,
  MERGE_RETRY_LABELS,
  PARENT,
  PARKED_LABELS,
  PR_HEAD,
  PR_OPENING,
  PR_TEXT,
  PR_VIEW,
  PROJECT,
  REBASE_LABELS,
  REPLY_TURN,
  REPO,
  RESUME,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_BLOCK,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  REVIEW_HEAD,
  REVIEW_ROUND,
  REVIEWER,
  REX_BLOCK,
  SCOPE,
  SENT_UPTO,
  STATUS,
  TURN,
  WAITING_LABELS,
  WHY,
} from "../labels"

/** An agent's request, answered (answer). */
export function agentRequest(c: Ctx, req: Extract<Request, { kind: "ready" | "thread" | "file" | "followUp" | "log" | "suggest" }>) {
  if (req.kind === "suggest") return answer(c, { ...req, issue: "", branch: req.block }, () => suggest(c, req))
  if (req.kind === "ready") return answer(c, req, () => ready(c, req))
  if (req.kind === "thread") return answer(c, req, () => thread(c, req))
  if (req.kind === "file") return answer(c, req, () => file(c, req))
  if (req.kind === "log") return answer(c, req, () => log(c, req))
  return answer(c, req, () => followUp(c, req))
}

/** The issue an agent's request is about: the one whose agent runs in its pane (with `reviewer`,
 *  or whose reviewer does), else its branch's: issue-<n>'s (`req.issue`), or the one whose `branch`
 *  label is `req.branch` (DEV-13335), an open one when a Done one shares it. */
function agentIssue(c: Ctx, req: { issue: string; block?: string; branch?: string }, reviewer = false): Issue {
  const mine = (i: Issue) => c.blockOf(i) === req.block || (reviewer && c.store.labelOf(i.id, REVIEW_BLOCK) === req.block)
  const issue = (req.block ? c.store.issues().find(mine) : undefined) ?? c.store.find(req.issue) ?? (req.branch ? onBranch(c, req.branch) : undefined)
  if (!issue) throw new Error(req.block ? `no issue has the agent in ${req.block}${req.branch ? `, and none is on branch ${req.branch}` : ""}` : req.branch ? `no issue is on branch ${req.branch}` : "no such issue on the board")
  return issue
}

/** The issue on `branch` (Store.onBranch); with several, the one still open, else none but a refusal
 *  that names them. */
function onBranch(c: Ctx, branch: string): Issue | undefined {
  const on = c.store.onBranch(branch)
  if (on.length <= 1) return on[0]
  const open = on.filter((i) => i.status !== "done" && i.status !== "canceled")
  if (open.length === 1) return open[0]
  throw new Error(`${on.map((i) => i.key).join(", ")} are all on branch ${branch}: run \`issue\` from your agent's pane`)
}

/** Who in the issue's thread an agent's request is from: its reviewer when it runs in the
 *  reviewer's pane, else its agent. */
function authorOf(c: Ctx, issue: Issue, block?: string): string {
  if (block && c.store.labelOf(issue.id, REVIEW_BLOCK) === block) return c.store.labelOf(issue.id, REVIEWER) ?? c.config.reviewer
  return issue.agent ?? "agent"
}

/** Answers an agent's request (`issue ready|thread|new|follow-up|log`) in answers/<id>.json, which its
 *  `issue` prints: what it did, or why it couldn't. A refusal is the agent's to act on, not the
 *  runner's error; the board not taking a write is both. */
async function answer(c: Ctx, req: { kind: string; id: string; issue: string; branch?: string }, fn: () => Promise<string>) {
  try {
    writeAnswer(req.id, { ok: true, text: await fn() }, c.stateDir)
  } catch (err) {
    const error = (err as Error).message
    writeAnswer(req.id, { ok: false, error }, c.stateDir)
    if (err instanceof WriteError) c.fail(`couldn't do what an agent asked (${req.kind}, ${req.issue ? `#${req.issue}` : (req.branch ?? "?")}): ${error}`)
    else c.log(`refused an agent's ${req.kind} (${req.issue ? `#${req.issue}` : (req.branch ?? "?")}): ${error}`)
  }
}

/** The issue's thread as Markdown, for its agent (`issue thread`). */
async function thread(c: Ctx, req: Extract<Request, { kind: "thread" }>): Promise<string> {
  const issue = agentIssue(c, req, true)
  return threadMarkdown(issue, await c.store.thread(issue.id), req.since)
}

/** An agent files an issue (`issue new`): in its issue's team and project (and repo), labelled
 *  from=<its key>, waiting on `needs`, and noted in its issue's thread. Made once however often the
 *  request is tried. Refused from an issue that's done or canceled. */
async function file(c: Ctx, req: Extract<Request, { kind: "file" }>): Promise<string> {
  const from = agentIssue(c, req, true)
  if (from.status === "done" || from.status === "canceled") throw new Error(`${from.key} is ${from.status}, so nothing is filed from it`)
  const title = req.title.replace(/\s+/g, " ").trim()
  if (!title) throw new Error("a new issue needs a title")
  if (req.status !== "backlog" && req.status !== "todo") throw new Error(`a new issue goes in backlog or todo, not ${req.status}`)
  const needs = (req.needs ?? []).map((k) => {
    const want = k.trim().replace(/^#/, "").toUpperCase()
    const n = c.store.find(want)
    if (!n) throw new Error(`no issue ${k} on the board`)
    return n.id
  })
  const project = c.projectOf(from)
  const repo = c.store.labelOf(from.id, REPO)
  const labels = {
    [FROM]: from.key,
    ...(project ? { [PROJECT]: project } : {}),
    ...(repo ? { [REPO]: repo } : {}),
    [STATUS]: req.status,
  }
  const body = req.body?.trim()
  const made = await persist(() => c.store.createIssue(from.team, body ? `${title}\n\n${body}` : title, labels, { needs, key: `file:${req.id}` }), c.deps.waits)
  c.log(`${from.key}'s agent filed ${made.key}`)
  const noted = await c.note(from, `filed ${made.key}: ${title}`, { [AUTHOR]: authorOf(c, from, req.block), [KIND]: KINDS.filed, [FILED]: made.id }, `filed:${req.id}`)
  const where = req.status === "backlog" ? "Backlog" : "Todo"
  return `filed ${made.key}: ${title} (${where}${project ? `, project ${project}` : ""})${noted ? "" : `; couldn't note it in ${from.key}'s thread`}`
}

/** An agent adds an entry to today's daily log (`issue log`, DEV-12640): a note, or a decision with
 *  its reason, under its issue (agentEntry), labelled with its project and with it as the author, so
 *  the log says who wrote what and Jacob's own entries stay his. A new post, never an edit; posted
 *  once however often the request is tried. From an issue in any state: logging changes nothing on
 *  it, and a resurrected Done issue's agent may have something to say. */
async function log(c: Ctx, req: Extract<Request, { kind: "log" }>): Promise<string> {
  if (!c.config.log) throw new Error("this board keeps no daily log")
  const issue = agentIssue(c, req, true)
  const text = req.text.trim()
  if (!text) throw new Error("log needs what to log")
  if (!(AGENT_ENTRIES as readonly string[]).includes(req.entry)) throw new Error(`an agent logs a ${AGENT_ENTRIES.join(" or a ")}, not a ${req.entry}`)
  if (text.length > AGENT_ENTRY_MAX) throw new Error(`an entry is at most ${AGENT_ENTRY_MAX} characters, and this is ${text.length}: say it in a line or two, and put the detail in ${issue.key}'s thread`)
  await logEntryFor(c, issue, req.entry, agentEntry(issue.key, issue.title, text), authorOf(c, issue, req.block), `log:${req.id}`)
  const project = c.projectOf(issue)
  return `logged in today's log, as a ${req.entry} of ${issue.key}${project ? ` (project ${project})` : ""}`
}

/** The agent says its work is finished: its summary goes on the thread (labelled kind=summary,
 *  posted once however often the request is tried, and once a turn for the same text) and the issue
 *  moves to In Review. Handed off again while in Jacob's review with nothing changed since the
 *  reviewer read it (agents run it again after answering a question, DEV-10407), the summary is all:
 *  it stays his; so at his draft pull request, which stays his draft (DEV-12700), and at teammates' feedback waiting for his go (DEV-12718). A pass of the project's tests the board saw on its code as it is now goes on the
 *  issue (tests.passed, src/runner/evidence.ts). First its branch is rebased onto its base
 *  (DEV-15260, src/runner/handoff.ts): one that conflicts is refused, back to the worker with the
 *  files, no review started and nothing posted but a note for Jacob; so is one with a rebase or
 *  merge of its own under way, which no reviewer could read. Its answer says so, or why it couldn't. Once it is In Review it is handed off,
 *  and the answer says so even when what comes next fails (DEV-11390): told it failed, the agent
 *  would hand off again. */
async function ready(c: Ctx, req: Extract<Request, { kind: "ready" }>): Promise<string> {
  const issue = agentIssue(c, req)
  // His draft pull request is his review too (DEV-12700): a question there is answered and handed
  // off again the same way, and it stays his draft. So is teammates' feedback waiting for his go
  // (DEV-12718): a question about it, answered, stays his.
  const draft = prDraft(issue) || prFeedback(issue)
  const his = draft || (issue.status === "review" && c.store.labelOf(issue.id, REVIEW) === "you" && c.store.labelOf(issue.id, REVIEW_FIX) === null)
  if (issue.status === "done") throw new Error(`${issue.key} is already done: work that needs another landing goes on a follow-up issue (\`issue follow-up "what's left"\`), handed off from there`)
  if (issue.status === "canceled") throw new Error(`${issue.key} is already canceled`)
  // Its turn of writing its pull request's description (DEV-12682): approved and reviewed already, so
  // not a hand-off; taken as one, a new review would start and the description be dropped.
  // Only that turn: one Jacob's message opened since is real work, and a real hand-off.
  const writing = c.store.labelOf(issue.id, PR_TEXT)
  if (writing !== null && writing === c.store.labelOf(issue.id, TURN)) throw new Error(`${issue.key} isn't handed off: it's approved, and its pull request opens once you've written the description to the file you were told and replied in a line. Don't change or commit anything else`)
  // Its turn of giving its view of teammates' feedback (DEV-12718): Jacob decides what changes.
  const viewing = c.store.labelOf(issue.id, PR_VIEW)
  if (viewing !== null && viewing === c.store.labelOf(issue.id, TURN)) throw new Error(`${issue.key} isn't handed off: you were asked only for your view of the feedback on its pull request. Answer with it, changing nothing; Jacob decides what happens next`)
  const text = req.text.trim()
  if (!text) throw new Error("ready needs a summary of what changed")
  const turn = c.store.labelOf(issue.id, TURN)
  const same = his && (await reviewedAlready(c, issue))
  // Rebased onto its base before anyone reviews it (DEV-15260): a conflict is found now, while the
  // work is the worker's, and refuses the hand-off: no review, no round, the issue as it was.
  const rebased = await rebaseAtHandOff(c, issue, same)
  if (rebased?.done === "conflict") {
    const branch = c.store.labelOf(issue.id, BRANCH) ?? "its branch"
    await c.note(issue, conflictNote(issue.agent ?? "its agent", branch, rebased), { [AUTHOR]: "runner" }, `handoff-conflict:${req.id}`)
    throw new Error(conflictForWorker(branch, rebased))
  }
  // Its own rebase or merge under way: the reviewer can't read the worktree like that.
  if (rebased?.done === "busy") throw new Error(busyForWorker(rebased))
  if (!(await summaryPosted(c, issue, turn, text)))
    await c.reply(issue.id, text, {
      [AUTHOR]: issue.agent ?? "agent",
      [KIND]: KINDS.handOff,
      ...(turn ? { [REPLY_TURN]: turn } : {}),
      ...rebasedLabels(rebased),
    }, `ready:${req.id}`)
  if (same) {
    const at = prDraft(issue) ? "draft pull request" : "pull request's feedback"
    const where = draft ? `his ${at}` : "Jacob's review"
    c.log(`${issue.key} was handed off again with nothing new since its review: it stays ${draft ? `your ${at}` : "in your review"}`)
    return `nothing changed since its review, so it stays ${draft ? where : `in ${where}`}, with your summary on its thread`
  }
  // A real hand-off after a description's turn Jacob's message cut short: that opening is over, so
  // a later approval asks for the description afresh rather than taking itself for the same one.
  // A pass of the project's tests the board saw on exactly this code goes on the issue (DEV-14206).
  const tests = testsLabels(await evidenceOf(c, issue))
  // A hand-off is the worker's answer to a landing whose tests failed: never landed again by itself
  // after this (landAgain, DEV-14988), whatever its review asks; a landing of this hand-off that
  // fails may be landed again once more.
  // Parked no more (DEV-17906): work handed off after its approval (Jacob wrote to it while parked)
  // is reviewed afresh, so an In Review issue with no review label left over isn't read as parked.
  // parked.open stays: an opening sent back to the worker goes on once this is approved.
  await c.label(issue.id, { [STATUS]: "review", ...tests.set }, [
    MERGE_AGAIN,
    ...MERGE_RETRY_LABELS,
    ...(writing !== null ? [REVIEW_BY, ...PR_OPENING] : []),
    ...PARKED_LABELS,
    ...tests.unset,
  ])
  await logHandOff(c, issue, text, turn ?? req.id)
  const handedOff = "handed off; it is In Review with your summary on its thread"
  c.log(`${issue.key} is ready for review`)
  try {
    await toItsReview(c, issue, text, req.id)
    return `${handedOff}${rebasedForWorker(rebased)}`
  } catch (err) {
    const why = (err as Error).message
    c.fail(`${issue.key} is In Review, but what comes after its hand-off didn't work: ${why}`)
    return `${handedOff}, so don't hand off again. What comes next didn't work, and Jacob has been told: ${why}${rebasedForWorker(rebased)}`
  }
}

/** Whether this summary is on the thread already from this turn (label turn, DEV-11390). The same
 *  request tried again (a restart replays it) posts once by its key, `ready:<id>`; but an agent told
 *  its hand-off failed tries again with a new request, and its summary was posted already. With no
 *  turn open, a retry can't be told from a later hand-off in the same words, so only the key counts. */
async function summaryPosted(c: Ctx, issue: Issue, turn: string | null, text: string): Promise<boolean> {
  if (turn === null) return false
  return (await c.store.thread(issue.id)).some((r) => r.handOff && r.labels?.[REPLY_TURN] === turn && r.text.trim() === text)
}

/** Where a handed-off issue goes from In Review. A hand-off that answers a review's findings is its
 *  next round, told what was asked and the worker's summary, even where the project's agent review is
 *  off (the review was Jacob's R), and still his when he asked for it. Otherwise, with agent review
 *  off, it goes on to the next stage. A reviewer with no room in its project waits for it (DEV-13287).
 *  After an approved landing's rebase failed (labels approved.head, approved.base), the hand-off is
 *  compared with what was approved first (DEV-14231): the same patches land without a review, a
 *  rebase that differs from git's own in its conflicts and a few small edits beyond them (DEV-15075,
 *  src/rebase.ts EDIT_LINES) gets a rebase review (openReview tells it), and anything else a full one, the thread saying which and why. Neither starts a new round. */
async function toItsReview(c: Ctx, issue: Issue, text: string, id: string) {
  const reviewer = c.store.labelOf(issue.id, REVIEW_BLOCK)
  if ((reviewer && c.rows.has(reviewer)) || c.reviewStarts.has(issue.id)) return
  // A review waiting for room stands (DEV-13287): it reads the latest hand-off when it starts, and
  // one Jacob asked for (R) stays his, rather than the hand-off going on to the next stage.
  if (c.store.labelOf(issue.id, REVIEW_DUE) !== null && c.store.labelOf(issue.id, REVIEW) === "agent") return
  const fixing = c.store.labelOf(issue.id, REVIEW_FIX) !== null
  if (!fixing && !c.stagesFor(issue).agent) return onward(c, issue, null)
  const round = fixing ? (Number(c.store.labelOf(issue.id, REVIEW_ROUND)) || 1) + 1 : 1
  const asked = fixing && c.store.labelOf(issue.id, REVIEW_ASKED) !== null
  const check = asked ? null : await rebaseCheck(c, issue)
  if (check) {
    await c.note(issue, checkText(check), {
      [AUTHOR]: "runner",
      [KIND]: KINDS.rebaseCheck,
      [SCOPE]: check.scope,
      [WHY]: labelText(check.why, 200),
    }, `rebase-check:${id}`)
    c.log(`${issue.key}'s hand-off after a rebase: ${check.scope === "identical" ? "identical patches, no review" : `a ${check.scope} review`} (${check.why})`)
    if (check.scope === "identical") return onward(c, issue, "agent", check.head)
    // Not a rebase of what was approved: from here it is reviewed as any work is.
    if (check.scope === "full") await c.label(issue.id, {}, REBASE_LABELS)
  }
  try {
    if (!hasRoom(c, issue)) return await waitForRoom(c, issue, fixing ? "fix" : "first")
    const last = fixing ? { findings: lastVerdict(await c.store.thread(issue.id))?.text ?? "", answer: text } : null
    await review(c, {
      asked,
      issue,
      last,
      repo: c.repoOf(issue),
      round,
    })
  } catch (err) {
    await reviewerDidntStart(c, issue, err)
  }
}

/** Whether the issue's branch is as its last reviewer read it (label review.head), or, at his draft
 *  pull request, as the runner pushed it (pr.head, DEV-12700): the same commit, and nothing
 *  uncommitted then or now. Not when it can't be told. */
async function reviewedAlready(c: Ctx, issue: Issue): Promise<boolean> {
  const branch = c.store.labelOf(issue.id, BRANCH)
  // What was read: the reviewer's commit, or, at a draft PR, what was pushed to it too (pr.head:
  // opening it rebased the branch onto origin's main, so its tip is no longer the reviewed one).
  const read = [c.store.labelOf(issue.id, REVIEW_HEAD), prDraft(issue) || prFeedback(issue) ? c.store.labelOf(issue.id, PR_HEAD) : null].filter((h): h is string => !!h && !h.endsWith("+dirty"))
  if (!read.length || !branch) return false
  const tip = await worktrees.tip(c.repoOf(issue), branch).catch(() => null)
  return tip !== null && read.includes(tip)
}

/** A Done issue's agent (resurrected by Jacob writing to it) has work that needs another landing
 *  (DEV-828): a follow-up issue, linked to the Done one (label follows), In Progress with the same
 *  agent, which moves onto it (its pane, conversation and turn), so its hand-off goes to review
 *  from there. It works on the Done issue's branch while that's there, else on its own, in a new
 *  worktree. Made once per request, however often it's tried. */
async function followUp(c: Ctx, req: Extract<Request, { kind: "followUp" }>): Promise<string> {
  const issue = agentIssue(c, req)
  const { title, body } = splitText(req.text)
  if (!title) throw new Error("follow-up needs a title: what's left")
  const made = c.store.issues().find((i) => c.store.labelOf(i.id, FOLLOWS_REQ) === req.id)
  if (!made && issue.status !== "done") throw new Error(`${issue.key} isn't Done: hand off with \`issue ready\`, no follow-up needed`)
  const done = made ? (c.store.find(c.store.labelOf(made.id, FOLLOWS) ?? "") ?? issue) : issue
  // One follow-up per Done issue (DEV-10407): asked by branch, with no pane the runner knows (by
  // hand, or a lost pane label), each new request used to open another, with nobody on it.
  const followed = made ? null : c.store.labelOf(done.id, FOLLOWED)
  if (followed) throw new Error(`${done.key} already has a follow-up, ${c.store.keyOf(followed)}: carry on there, and hand off with \`issue ready\` from it`)
  const repo = c.repoOf(done)
  const project = c.projectOf(done)
  const old = c.store.labelOf(done.id, BRANCH)
  const keep = !!old && (await worktrees.hasBranch(repo, old))
  const l = (k: string) => c.store.labelOf(done.id, k)
  const follow =
    made ??
    (await persist(
      () =>
        c.store.createIssue(
          done.team,
          followUpText(title, body, done.key),
          {
            [STATUS]: "progress",
            [FOLLOWS]: done.id,
            [FOLLOWS_REQ]: req.id,
            ...(project ? { [PROJECT]: project } : {}),
            ...Object.fromEntries(([
              AGENT,
              PARENT,
              REPO,
              RESUME,
              SENT_UPTO,
            ] as const).flatMap((k) => (l(k) ? [[k, l(k)!]] : []))),
          },
          { key: `follow-up:${req.id}` },
        ),
      c.deps.waits,
    ))
  const branch = keep ? old! : await branchFor(c, follow, repo)
  const wt = await checkout(c, follow, repo, branch, c.store.parentBranchOf(done), "the follow-up")
  const block = l(REX_BLOCK)
  // The agent and its open turn move over: its turn's reply goes on the follow-up's thread.
  await c.label(follow.id, { [BRANCH]: branch, ...(block ? { [REX_BLOCK]: block, [TURN]: l(TURN) ?? new Date().toISOString() } : {}) })
  // The conversation is the follow-up's now: writing to the Done issue no longer resurrects it.
  // Its pane and branch are the follow-up's too, so nothing of the Done one is left to clear up.
  await c.label(done.id, { [FOLLOWED]: follow.id }, [
    ...AFTER_DONE,
    ...(block ? [REX_BLOCK, TURN] : []),
    ...WAITING_LABELS,
  ])
  await c.note(done, `Follow-up: ${follow.key}, ${title.replace(/\.+$/, "")}. ${done.agent ?? "Its agent"} carries on there.`, { [AUTHOR]: "runner", [KIND]: KINDS.followUp }, `follow-up-note:${req.id}`)
  c.log(`opened ${follow.key}, a follow-up to ${done.key}`)
  return `opened ${follow.key}, a follow-up linked to ${done.key}, and moved you onto it. Work on branch ${branch}${wt ? ` in ${wt.path}` : ""}, commit there, and hand off with \`issue ready "what changed"\`: it goes through review.`
}
