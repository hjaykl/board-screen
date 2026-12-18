// What an issue waited on has landed (DEV-14988). Once every issue an In Progress issue needs has
// completed, its agent is told, as a message from the runner that opens its turn, once. That goes by
// its needs, not by how its last turn ended (DEV-18133): DEV-18001's agent said "waiting on DEV-17906"
// in answer to a message of Jacob's, so the turn was his to read (waiting=you) and nothing told it.
// A worker whose turn ended waiting on another issue (src/turns.ts turnEnd: label waiting=needs) isn't
// Jacob's move either: the card shows what it waits on and it stays out of Needs you. One still waiting
// only on Jacob (his to-do, a canceled issue) is his.
// A draft in the agent's input box is never pasted over: the message waits for it to clear for as long
// as it takes, and after DRAFT_SAID_AFTER the issue's row says so (heldByDraft, for src/runner/stuck.ts).

import {
  andList,
  type Issue,
} from "../model"
import { Undelivered } from "../deliver"
import { whyOf } from "../writes"
import {
  type Ctx,
  waitsForYou,
} from "./context"
import { toAgent } from "./messages"
import {
  ASKED,
  AUTHOR,
  KIND,
  KINDS,
  type Label,
  STATUS,
  TURN,
  UNDELIVERED,
  WAITING,
  WAITING_AT,
  WAITING_LABELS,
  WAITINGS,
} from "../labels"

/** How long a message may wait behind a draft before the issue's row says so. */
const DRAFT_SAID_AFTER = 5 * 60_000
/** How long after a try that a draft outlasted (src/deliver.ts waits 10 minutes) the next one is: a
 *  moment with nothing in flight, so a draft left for hours doesn't keep the runner from a new version. */
const TRY_AGAIN = 10_000

/** What an issue's agent is still to be told: the keys that landed, in which pane, since when it
 *  waited on them (its waiting.at, for the note's key), when the first try began and when the next
 *  may (ms). In memory only: a restart finds it again by the labels. */
export type Owed = { landed: string[]; block: string; since: string; from: number; again: number }

/** The words the agent gets: what landed, and what to do now. */
export function landedText(landed: string[]): string {
  return `${andList(landed)} landed: rebase onto your base branch if you need ${landed.length === 1 ? "it" : "them"}, then carry on.`
}

/** Whether its agent asked Jacob something he hasn't answered, or a message of his didn't reach it:
 *  telling it of a landing opens a turn, which would take that out of Needs you. */
const his = (c: Ctx, id: string) => c.store.labelOf(id, WAITING) === WAITINGS.you && (c.store.labelOf(id, ASKED) === "yes" || c.store.labelOf(id, UNDELIVERED) !== null)

/** A look's step: each In Progress issue whose needs have all completed, the last of them since its
 *  agent stopped. Its agent, there and not working, is told; with no agent there (its tab gone) the
 *  stuck rules bring it to Jacob. One labelled waiting=needs that now waits only on something Jacob can
 *  move (his to-do, a canceled issue), or with none of its needs landed since it began to wait (he
 *  dropped them), is his. Out of In Progress (he moved it), it waits on nothing. */
export function needsLanded(c: Ctx, now = Date.now()) {
  for (const issue of c.store.issues()) {
    if (c.nudging.has(issue.id)) continue
    const l = (k: Label) => c.store.labelOf(issue.id, k)
    const progress = l(STATUS) === "progress"
    const block = c.blockOf(issue)
    const row = block ? c.rows.get(block) : undefined
    // A try a draft outlasted: again, whatever turn has opened since, or that turn would lose the news.
    const owed = c.owed.get(issue.id)
    if (owed && progress && block === owed.block) {
      if (row && row.state !== "blocked" && now >= owed.again && !his(c, issue.id)) nudge(c, issue, owed)
      continue
    }
    c.owed.delete(issue.id)
    if (l(TURN) !== null) continue // a turn open says whose move it is when it ends
    const waits = l(WAITING) === WAITINGS.needs
    // Moved on by Jacob (out of In Progress): it doesn't wait on anything for him now.
    if (!progress) {
      if (waits) quietly(c, issue, {}, `${issue.key} no longer waits on what it needs`)
      continue
    }
    const open = c.store.openNeeds(issue.id)
    if (open.some((n) => c.store.find(n) && c.store.taskState(n) !== "canceled" && !c.store.todo(n))) continue
    // Since it began to wait, or else (a turn that answered the lead leaves no waiting.at) since its
    // agent stopped. Told, it works, and both move on: that is what makes it once.
    const since = l(WAITING_AT) ?? row?.since
    const landed = open.length || !since ? [] : landedSince(c, issue, since)
    if (!landed.length) {
      // Waiting only on him now, or he dropped what it waited on (nothing it needed has landed): his.
      if (waits) quietly(c, issue, waitsForYou(), `${issue.key} waits on you now`)
      continue
    }
    if (!block || !row || row.state === "working" || row.state === "blocked" || c.starts.has(issue.id) || his(c, issue.id)) continue
    nudge(c, issue, { landed, block, since: since!, from: now, again: now })
  }
}

/** What an issue's row says while a draft in its agent's input box has kept a landing from it for
 *  DRAFT_SAID_AFTER, counted from no earlier than the machine's waking; null otherwise. */
export function heldByDraft(c: Ctx, issue: Issue, now: number): { kind: "blocked"; msg: string } | null {
  const owed = c.owed.get(issue.id)
  if (!owed || issue.status !== "progress" || owed.block !== c.blockOf(issue)) return null
  if (now - Math.max(owed.from, c.woke ?? 0) <= DRAFT_SAID_AFTER) return null
  return { kind: "blocked", msg: `a draft is in its input box (${andList(owed.landed)} landed)` }
}

function nudge(c: Ctx, issue: Issue, owed: Owed) {
  c.nudging.add(issue.id)
  c.owed.set(issue.id, owed)
  void tell(c, issue, owed)
    .catch((err) => c.fail(`couldn't give ${issue.key} back to you after its agent wasn't told what it waited on landed: ${whyOf(err)}`))
    .finally(() => c.nudging.delete(issue.id))
}

/** Tells the agent that what its issue waited on landed, then opens its turn. Sent first: a runner
 *  stopped between the two sees the agent working on it, and a turn opening takes its waiting away
 *  (src/runner/turns.ts), so it isn't told twice. Behind a draft it was never pasted: it stays owed,
 *  and a later look tries again. One that doesn't arrive otherwise is Jacob's, said in the thread. */
async function tell(c: Ctx, issue: Issue, owed: Owed) {
  const { landed, block, since } = owed
  const agent = issue.agent ?? "its agent"
  try {
    await toAgent(c, block, landedText(landed))
  } catch (err) {
    if (err instanceof Undelivered && !err.pasted) {
      owed.again = Date.now() + TRY_AGAIN
      return
    }
    c.owed.delete(issue.id)
    c.fail(`couldn't tell ${issue.key}'s agent that what it waited on landed: ${whyOf(err)}`)
    // Only with no turn open: a message of Jacob's sent while this was on its way opened one, and
    // Jacob's move never stands beside an open turn.
    if (c.store.labelOf(issue.id, TURN) === null) await c.label(issue.id, waitsForYou(), [])
    await c.note(issue, `${andList(landed)} landed, but ${agent} couldn't be told: ${whyOf(err)}. Write to it to carry on.`, { [AUTHOR]: "runner", [KIND]: KINDS.needLanded }, `need-landed:${issue.id}:${since}:failed`)
    return
  }
  c.owed.delete(issue.id)
  c.log(`told ${issue.key}'s agent that ${andList(landed)} landed`)
  if (c.store.labelOf(issue.id, TURN) === null) await c.label(issue.id, { [TURN]: new Date().toISOString() }, [...WAITING_LABELS]).catch((err) => c.fail(`told ${issue.key}'s agent that what it waited on landed, but the board wasn't told its turn started: ${whyOf(err)}`))
  await c.note(issue, `${andList(landed)} landed: ${agent} was told to carry on.`, { [AUTHOR]: "runner", [KIND]: KINDS.needLanded }, `need-landed:${issue.id}:${since}`)
}

/** Writes `set` over its waiting=needs (gone when `set` has no waiting of its own), once at a time. */
function quietly(c: Ctx, issue: Issue, set: Record<string, string>, what: string) {
  c.nudging.add(issue.id)
  void c
    .label(issue.id, set, WAITING_LABELS.filter((k) => !(k in set)))
    .catch((err) => c.fail(`${what}, but the board wasn't told: ${whyOf(err)}`))
    .finally(() => c.nudging.delete(issue.id))
}

/** What landed of the issue's needs since it began to wait (`since`): those completed
 *  with a done.at from then on. None when what it waited on was dropped, though an older need had
 *  landed before (review 2): that isn't news to the agent. */
function landedSince(c: Ctx, issue: Issue, since: string): string[] {
  return c.store
    .needsOf(issue.id)
    .filter((n) => c.store.taskState(n) === "completed")
    .flatMap((n) => {
      const i = c.store.find(n)
      return i?.doneAt && i.doneAt >= since ? [i.key] : []
    })
}
