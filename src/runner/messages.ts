// The runner's messages to agents (DEV-10480, out of src/runner.ts): Jacob's from the thread (a
// `send` request), his /commands, and the runner's own (findings, an approval's note, a merge error).
// Each goes through toAgent, one at a time per pane, and is checked to have arrived (src/deliver.ts).

import { Undelivered } from "../deliver"
import type { Issue } from "../model"
import type { Request } from "../requests"
import { whyOf } from "../writes"
import {
  type Ctx,
  waitsForYou,
} from "./context"
import {
  marked,
  watchLate,
} from "./late"
import {
  AUTHOR,
  BACK,
  KIND,
  KINDS,
  LEFTOVER,
  LEFTOVER_AT,
  MERGE_RETRY_LABELS,
  REVIEW,
  SENT_UPTO,
  TURN,
  TURN_JACOB,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
} from "../labels"

/** A `send` or `command` request to the issue's running agent, in `block`. A message opens a turn
 *  first, so the turn's end is after it. Delivering waits while someone types in the agent's prompt:
 *  not something the runner's looks wait on. To a Done issue's agent (still there: not cleared up
 *  yet), its answer is Jacob's to read, and what kept it from being cleared up is judged afresh after
 *  it. A /command is pasted unchecked: the agent's transcript keeps it in a form of its own. */
export async function send(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" | "command" }>) {
  if (req.kind === "command") return void toAgent(c, block, req.text, { check: false }).catch((err) => c.fail(`couldn't send ${issue.key} ${req.text}: ${(err as Error).message}`))
  const after = issue.status === "done"
  const turn = opening(c, issue.id, new Date().toISOString())
  try {
    // Never Jacob's move with a turn open: the screen took waiting=you off when he wrote, but an earlier
    // message that failed meanwhile may have put it back (DEV-13936, review 5).
    // His message is his say after a landing whose tests failed, too: its answer isn't landed again by itself (landAgain).
    await c.label(issue.id, { [TURN]: turn.opened, [TURN_JACOB]: turn.opened, ...(after ? { [BACK]: "yes" } : {}) }, [
      ...(after ? [LEFTOVER, LEFTOVER_AT] : []),
      ...MERGE_RETRY_LABELS,
      ...UNDELIVERED_LABELS,
      ...WAITING_LABELS,
    ])
  } catch (err) {
    return undelivered(c, issue, `the board couldn't be told its turn started (${whyOf(err)})`) // nobody would wait for the answer
  }
  onItsWay(c, issue.id, turn)
  void message(c, issue, block, req, turn).catch((err) => c.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
}

/** Sends `text` to the agent in `block` and checks it arrived (src/deliver.ts): after every
 *  message already queued for that pane, so two never go in together. */
export function toAgent(c: Ctx, block: string, text: string, o?: { check?: boolean }): Promise<void> {
  const row = c.rows.get(block)
  if (!row) return Promise.reject(new Error(`no agent runs in ${block}`))
  const job = (c.sends.get(block) ?? Promise.resolve()).catch(() => {}).then(() => c.deps.deliver(row, text, o))
  c.sends.set(block, job)
  void job.catch(() => {}).finally(() => c.sends.get(block) === job && c.sends.delete(block))
  return job
}

/** The turn a message opened (its turn.at), and the one open before it, if any: what a message that
 *  doesn't arrive gives back (giveBack). `next` is a message opened over it while it was on its way,
 *  and `done` says it has arrived or failed (DEV-12333). */
export type Opened = { opened: string; before: string | null; next?: Opened; done?: boolean }

/** The turn a message is about to open: `opened`, or with `keep` the turn already open, if any (a
 *  catch-up after a resurrect adds to that one). Read before turn.at is labelled. */
export function opening(c: Ctx, id: string, opened: string, keep = false): Opened {
  const before = c.store.labelOf(id, TURN)
  return { opened: keep ? (before ?? opened) : opened, before }
}

/** The message's turn is on the board, and the message on its way: one still on its way whose turn
 *  this opened over learns of it, so a failure there hands on what it would give back (giveBack). */
export function onItsWay(c: Ctx, id: string, turn: Opened) {
  const last = c.messageTurns.get(id)
  if (last && !last.done && last.opened === turn.before) last.next = turn
  c.messageTurns.set(id, turn)
}

/** Jacob's message to an issue's agent, its turn (`turn.opened`) already open. One that doesn't
 *  arrive gives the turn back (giveBack), and the thread says why (DEV-832). One that was pasted
 *  may still arrive: marked (label undelivered), it's watched for, and taken back if it does
 *  (src/runner/late.ts, DEV-13936). */
export async function message(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" }>, turn: Opened) {
  try {
    await toAgent(c, block, req.text)
  } catch (err) {
    await undelivered(c, issue, err instanceof Undelivered ? err.message : `the send failed (${(err as Error).message})`)
    const mark = marked(err, "message", turn.opened, req.upto)
    if (await giveBack(c, issue, turn, mark)) watchLate(c, issue, err, mark)
    return
  } finally {
    turn.done = true
    if (c.messageTurns.get(issue.id) === turn) c.messageTurns.delete(issue.id)
  }
  c.log(`sent ${issue.key} a message`)
  if (req.upto) await c.label(issue.id, { [SENT_UPTO]: req.upto }).catch((err) => c.fail(`sent ${issue.key} a message, but if its agent is brought back it's told it again: ${whyOf(err)}`))
}

/** A message didn't arrive, so the turn it opened isn't the agent's: the issue goes back to how it
 *  was before the send (DEV-12333), marked as undelivered in the same write (`mark`, DEV-13936; true
 *  when it was: only then can a late arrival take it back). A turn that was open then is open again: one that ended while the
 *  message was on its way closed nothing (DEV-11059: the message's turn was newer), so the next look
 *  closes it, waiting for Jacob or landing what was handed off (its reply key stops a second post).
 *  With none open, the agent was idle: the issue waits for Jacob again, as before he wrote (writing
 *  took its waiting=you away), unless a reviewer has it (review=agent: not his move yet).
 *  A message sent over this one, still on its way (`next`; what blocks one delivery, such as text
 *  left in the prompt, usually blocks the next), takes over what this one gives back: if it fails
 *  too, it goes back to the turn before both, not to this one's, which never reached the agent; if
 *  it arrives, its turn stays. Otherwise nothing changes when turn.at isn't the message's any more:
 *  a turn opened since is the agent's now; with none open (the turn before ended into the message's),
 *  only the mark is written. */
async function giveBack(c: Ctx, issue: Issue, { opened, before, next }: Opened, mark: Record<string, string>): Promise<boolean> {
  if (next && !next.done) {
    next.before = before
    return false
  }
  const now = c.store.labelOf(issue.id, TURN)
  // The turn before it ended meanwhile, closing the message's turn as its own (judge saw a done set
  // after the message opened it) and writing waiting=you: nothing to give back, but the failure is
  // marked all the same, so a late arrival or its agent starting on it is seen (sent.upto moved, the
  // thread told) rather than a turn opening beside that waiting=you (DEV-14988, was DEV-14285).
  if (now === null) {
    await c.label(issue.id, mark)
    return true
  }
  if (now !== opened) return false
  if (before === opened) return false // caught up into a turn already open (resurrect's catchUp): it stays
  if (before !== null) await c.label(issue.id, { [TURN]: before, ...mark })
  else if (c.store.labelOf(issue.id, REVIEW) === "agent") await c.label(issue.id, mark, [TURN])
  else await c.label(issue.id, { ...waitsForYou(), ...mark }, [TURN])
  return true
}

/** Jacob's message didn't reach the agent: the runner's error and the thread say why. */
async function undelivered(c: Ctx, issue: Issue, why: string) {
  c.fail(`couldn't deliver ${issue.key} a message: ${why}`)
  await c.note(issue, `Couldn't deliver your message: ${why}. Send it again.`, { [AUTHOR]: "runner", [KIND]: KINDS.undelivered })
}
