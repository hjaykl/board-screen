// What an issue waited on has landed (DEV-14988). Once every issue an In Progress issue needs has
// completed, its agent is told, as a message from the runner that opens its turn, once. That goes by
// its needs alone, not by how its last turn ended or when (DEV-18133): DEV-18001's agent said "waiting
// on DEV-17906" in answer to a message of Jacob's, so the turn was his to read (waiting=you) and
// nothing told it. Each look writes the open needs it sees on the issue (label needs.owed); they stay
// there through any turn, question or restart until the agent has been told.
// A worker whose turn ended waiting on another issue (src/turns.ts turnEnd: label waiting=needs) isn't
// Jacob's move: the card shows what it waits on and it stays out of Needs you. One still waiting only
// on Jacob (his to-do, a canceled issue) is his.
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
  AUTHOR,
  KIND,
  KINDS,
  type Label,
  labelFits,
  NEEDS_OWED,
  STATUS,
  TURN,
  UNDELIVERED,
  WAITING,
  WAITING_LABELS,
  WAITINGS,
} from "../labels"

/** How long a message may wait behind a draft before the issue's row says so. */
const DRAFT_SAID_AFTER = 5 * 60_000
/** How long after a try that a draft outlasted (src/deliver.ts waits 10 minutes) the next one is: a
 *  moment with nothing in flight, so a draft left for hours doesn't keep the runner from a new version. */
const TRY_AGAIN = 10_000

/** A message to an issue's agent that what it needed landed, from its first try: the keys and IDs
 *  that landed, in which pane, when the first try began and when the next may (ms), and `told` once it
 *  has arrived but the board couldn't be told so. In memory only: needs.owed is what a restart goes by. */
export type Owed = { landed: string[]; ids: string[]; block: string; from: number; again: number; told?: boolean }

/** The words the agent gets: what landed, and what to do now. It always says the landing is no answer
 *  from Jacob: the message opens a turn, which takes a question to him out of Needs you until that turn
 *  ends, and a reply that waits for his go may not have read as one. */
export function landedText(landed: string[]): string {
  return `${andList(landed)} landed: rebase onto your base branch if you need ${landed.length === 1 ? "it" : "them"}, then carry on. If you're waiting for Jacob's answer or go on something, that still stands: leave it, and end by asking him again.`
}

/** A look's step, for each issue with an agent: while it needs unfinished issues, they're kept on it
 *  (needs.owed); once none is left, its agent, there with no turn open, is told of those that landed.
 *  With no agent there (its tab gone) the stuck rules bring it to Jacob, and it's told once it's back.
 *  Not while a message of Jacob's that didn't reach it stands: that comes first, and the news keeps.
 *  One labelled waiting=needs that now waits only on something Jacob can move (his to-do, a canceled
 *  issue), or with nothing landed (he dropped what it waited on), is his. Out of In Progress (he moved
 *  it), it waits on nothing. */
export function needsLanded(c: Ctx, now = Date.now()) {
  for (const issue of c.store.issues()) {
    if (c.nudging.has(issue.id)) continue
    const l = (k: Label) => c.store.labelOf(issue.id, k)
    const progress = l(STATUS) === "progress"
    const block = c.blockOf(issue)
    const before = c.owed.get(issue.id)
    if (before?.told) {
      if (now >= before.again) nudge(c, issue, before)
      continue
    }
    if (before && (!progress || block !== before.block || l(TURN) !== null)) c.owed.delete(issue.id)
    const seen = l(NEEDS_OWED)?.split(" ").filter(Boolean) ?? []
    const waits = l(WAITING) === WAITINGS.needs
    if (!progress) {
      // In review it may come back to its agent, who is told then; anywhere else nobody waits.
      if (seen.length && l(STATUS) !== "review") c.mark(issue, `needs-owed:${issue.id}:`, `drop what ${issue.key}'s agent was to be told`, {}, [NEEDS_OWED])
      if (waits && l(TURN) === null) quietly(c, issue, {}, `${issue.key} no longer waits on what it needs`)
      continue
    }
    const open = c.store.openNeeds(issue.id)
    const issues = open.filter((n) => c.store.find(n) && c.store.taskState(n) !== "canceled" && !c.store.todo(n))
    const unseen = issues.filter((n) => !seen.includes(n))
    if (block && unseen.length) {
      const all = [...seen, ...unseen]
      while (!labelFits(all.join(" "))) all.pop() // dozens of them: the rest landing isn't named
      if (all.length > seen.length) c.mark(issue, `needs-owed:${issue.id}:${all.join(" ")}`, `keep what ${issue.key} waits on`, { [NEEDS_OWED]: all.join(" ") })
    }
    if (issues.length || l(TURN) !== null) continue // a turn open says whose move it is when it ends
    const ids = open.length ? [] : seen.filter((n) => c.store.needsOf(issue.id).includes(n) && c.store.find(n) && c.store.taskState(n) === "completed")
    if (!ids.length) {
      // Waiting only on him now, or he dropped what it waited on (nothing it needed has landed): his.
      if (waits) quietly(c, issue, waitsForYou(), `${issue.key} waits on you now`)
      continue
    }
    const row = block ? c.rows.get(block) : undefined
    if (!block || !row || row.state === "working" || row.state === "blocked" || c.starts.has(issue.id) || l(UNDELIVERED) !== null) continue
    const owed = c.owed.get(issue.id)
    if (owed && now < owed.again) continue
    nudge(c, issue, { landed: ids.map((n) => c.store.keyOf(n)), ids, block, from: owed?.from ?? now, again: now })
  }
}

/** What an issue's row says while a draft in its agent's input box has kept a landing from it for
 *  DRAFT_SAID_AFTER, counted from no earlier than the machine's waking; null otherwise, and while a
 *  turn is open: its agent has something to work on. */
export function heldByDraft(c: Ctx, issue: Issue, now: number): { kind: "blocked"; msg: string } | null {
  const owed = c.owed.get(issue.id)
  if (!owed || owed.told || issue.status !== "progress" || owed.block !== c.blockOf(issue) || c.store.labelOf(issue.id, TURN) !== null) return null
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

/** Tells the agent that what its issue waited on landed, then opens its turn and takes needs.owed off
 *  in one write. Sent first, so a runner stopped between the two may tell it twice, never not at all.
 *  Behind a draft it was never pasted: it stays owed, and a later look tries again. One that doesn't
 *  arrive otherwise is Jacob's, said in the thread. */
async function tell(c: Ctx, issue: Issue, owed: Owed) {
  const { landed, ids, block } = owed
  const agent = issue.agent ?? "its agent"
  const key = `need-landed:${issue.id}:${ids.join(",")}`.slice(0, 190)
  const open = () => c.store.labelOf(issue.id, TURN) !== null
  const first = !owed.told
  if (first) {
    try {
      await toAgent(c, block, landedText(landed))
    } catch (err) {
      if (err instanceof Undelivered && !err.pasted) {
        owed.again = Date.now() + TRY_AGAIN
        return
      }
      c.owed.delete(issue.id)
      c.fail(`couldn't tell ${issue.key}'s agent that what it waited on landed: ${whyOf(err)}`)
      // Jacob's move only with no turn open: a message of his sent while this was on its way opened
      // one, and his move never stands beside an open turn.
      await c.label(issue.id, open() ? {} : waitsForYou(), [NEEDS_OWED])
      await c.note(issue, `${andList(landed)} landed, but ${agent} couldn't be told: ${whyOf(err)}. Write to it to carry on.`, { [AUTHOR]: "runner", [KIND]: KINDS.needLanded }, `${key}:failed`)
      return
    }
    owed.told = true
    c.log(`told ${issue.key}'s agent that ${andList(landed)} landed`)
  }
  try {
    // On a later try its turn has opened by itself (src/runner/turns.ts), and may be over.
    await c.label(issue.id, first && !open() ? { [TURN]: new Date().toISOString() } : {}, first && !open() ? [NEEDS_OWED, ...WAITING_LABELS] : [NEEDS_OWED])
  } catch (err) {
    owed.again = Date.now() + TRY_AGAIN
    return c.fail(`told ${issue.key}'s agent that what it waited on landed, but the board couldn't be told so yet: ${whyOf(err)}`)
  }
  c.owed.delete(issue.id)
  await c.note(issue, `${andList(landed)} landed: ${agent} was told to carry on.`, { [AUTHOR]: "runner", [KIND]: KINDS.needLanded }, key)
}

/** Writes `set` over its waiting=needs (gone when `set` has no waiting of its own), once at a time. */
function quietly(c: Ctx, issue: Issue, set: Record<string, string>, what: string) {
  c.nudging.add(issue.id)
  void c
    .label(issue.id, set, WAITING_LABELS.filter((k) => !(k in set)))
    .catch((err) => c.fail(`${what}, but the board wasn't told: ${whyOf(err)}`))
    .finally(() => c.nudging.delete(issue.id))
}
