// What an issue waited on has landed (DEV-14988). A worker whose turn ended waiting on another issue
// it needs (src/turns.ts turnEnd: label waiting=needs) isn't Jacob's move: the card shows what it
// waits on and it stays out of Needs you. Once those needs have all completed, its agent is told, as a
// message from the runner that opens its turn; one still waiting only on Jacob (his to-do, a canceled
// issue) is his. Before DEV-14988 the runner did nothing when a need landed: DEV-14206 sat in Needs
// you as "your turn" while it waited on DEV-14824.

import {
  andList,
  type Issue,
} from "../model"
import { whyOf } from "../writes"
import {
  type Ctx,
  ISSUE_CLI,
  waitsForYou,
} from "./context"
import { toAgent } from "./messages"
import {
  AUTHOR,
  KIND,
  KINDS,
  STATUS,
  TURN,
  WAITING,
  WAITING_AT,
  WAITING_LABELS,
  WAITINGS,
} from "../labels"

/** The words the agent gets: what landed, and what to do now. */
export function landedText(key: string, landed: string[], cli: string): string {
  const them = andList(landed)
  return `${them}, which ${key} waited on, ${landed.length === 1 ? "has" : "have"} landed. Rebase onto your base branch if you need ${landed.length === 1 ? "its" : "their"} changes, then carry on, and hand off with \`${cli} ready "what changed"\` when the work is done.`
}

/** A look's step: each issue waiting on its needs whose needs have completed. Its agent, there and not
 *  working, is told; with no agent there (its tab gone) the stuck rules bring it to Jacob. Still
 *  waiting on something only Jacob can move (his to-do, a canceled issue), or with none of its needs
 *  landed since it began to wait (he dropped them), it's his. Out of In Progress (he moved it), it waits on nothing. */
export function needsLanded(c: Ctx) {
  for (const issue of c.store.issues()) {
    if (c.store.labelOf(issue.id, WAITING) !== WAITINGS.needs || c.nudging.has(issue.id)) continue
    if (c.store.labelOf(issue.id, TURN) !== null) continue // a turn open says whose move it is when it ends
    // Moved on by Jacob (out of In Progress): it doesn't wait on anything for him now.
    if (c.store.labelOf(issue.id, STATUS) !== "progress") {
      quietly(c, issue, {}, `${issue.key} no longer waits on what it needs`)
      continue
    }
    const open = c.store.openNeeds(issue.id)
    const issues = open.filter((n) => c.store.find(n) && c.store.taskState(n) !== "canceled" && !c.store.todo(n))
    if (issues.length) continue
    // Waiting only on him now, or he dropped what it waited on (nothing it needed has landed): his.
    if (open.length || !landedSince(c, issue, c.store.labelOf(issue.id, WAITING_AT) ?? "").length) {
      quietly(c, issue, waitsForYou(), `${issue.key} waits on you now`)
      continue
    }
    const block = c.blockOf(issue)
    const row = block ? c.rows.get(block) : undefined
    if (!block || !row || row.state === "working" || row.state === "blocked") continue
    c.nudging.add(issue.id)
    void tell(c, issue, block)
      .catch((err) => c.fail(`couldn't give ${issue.key} back to you after its agent wasn't told what it waited on landed: ${whyOf(err)}`))
      .finally(() => c.nudging.delete(issue.id))
  }
}

/** Tells the agent in `block` that what its issue waited on landed, then opens its turn. Sent first:
 *  a runner stopped between the two sees the agent working on it, and a turn opening takes
 *  waiting=needs away (src/runner/turns.ts), so it isn't told twice. One that doesn't arrive is
 *  Jacob's, said in the thread. */
async function tell(c: Ctx, issue: Issue, block: string) {
  const since = c.store.labelOf(issue.id, WAITING_AT) ?? ""
  const landed = landedSince(c, issue, since)
  const agent = issue.agent ?? "its agent"
  try {
    await toAgent(c, block, landedText(issue.key, landed, ISSUE_CLI))
  } catch (err) {
    c.fail(`couldn't tell ${issue.key}'s agent that what it waited on landed: ${whyOf(err)}`)
    // Only with no turn open: a message of Jacob's sent while this waited behind a draft opened one,
    // and Jacob's move never stands beside an open turn.
    if (c.store.labelOf(issue.id, TURN) === null) await c.label(issue.id, waitsForYou(), [])
    await c.note(issue, `${andList(landed)} landed, but ${agent} couldn't be told: ${whyOf(err)}. Write to it to carry on.`, { [AUTHOR]: "runner", [KIND]: KINDS.needLanded }, `need-landed:${issue.id}:${since}:failed`)
    return
  }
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

/** What landed of the issue's needs since it began to wait (`since`, its waiting.at): those completed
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
