// The runner's messages to agents (DEV-10480, out of src/runner.ts): Jacob's from the thread (a
// `send` request), his /commands, and the runner's own (findings, an approval's note, a merge error).
// Each goes through toAgent, one at a time per pane, and is checked to have arrived (src/deliver.ts).

import { Undelivered } from "../deliver"
import type { Issue } from "../model"
import type { Request } from "../requests"
import { whyOf } from "../writes"
import { waitsForYou, type Ctx } from "./context"
import { AUTHOR, BACK, KIND, KINDS, LEFTOVER, LEFTOVER_AT, SENT_UPTO, TURN } from "../labels"

/** A `send` or `command` request to the issue's running agent, in `block`. A message opens a turn
 *  first, so the turn's end is after it. Delivering waits while someone types in the agent's prompt:
 *  not something the runner's looks wait on. To a Done issue's agent (still there: not cleared up
 *  yet), its answer is Jacob's to read, and what kept it from being cleared up is judged afresh after
 *  it. A /command is pasted unchecked: the agent's transcript keeps it in a form of its own. */
export async function send(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" | "command" }>) {
  if (req.kind === "command") return void toAgent(c, block, req.text, { check: false }).catch((err) => c.fail(`couldn't send ${issue.key} ${req.text}: ${(err as Error).message}`))
  const after = issue.status === "done"
  const turn = { opened: new Date().toISOString(), before: c.store.labelOf(issue.id, TURN) }
  try {
    await c.label(issue.id, { [TURN]: turn.opened, ...(after ? { [BACK]: "yes" } : {}) }, after ? [LEFTOVER, LEFTOVER_AT] : [])
  } catch (err) {
    return undelivered(c, issue, `the board couldn't be told its turn started (${whyOf(err)})`) // nobody would wait for the answer
  }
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
 *  doesn't arrive gives back (giveBack). */
export type Opened = { opened: string; before: string | null }

/** Jacob's message to an issue's agent, its turn (`turn.opened`) already open. One that doesn't
 *  arrive gives the turn back (giveBack), and the thread says why (DEV-832). */
export async function message(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" }>, turn: Opened) {
  try {
    await toAgent(c, block, req.text)
  } catch (err) {
    await undelivered(c, issue, err instanceof Undelivered ? err.message : `the send failed (${(err as Error).message})`)
    return giveBack(c, issue, turn)
  }
  c.log(`sent ${issue.key} a message`)
  if (req.upto) await c.label(issue.id, { [SENT_UPTO]: req.upto }).catch((err) => c.fail(`sent ${issue.key} a message, but if its agent is brought back it's told it again: ${whyOf(err)}`))
}

/** A message didn't arrive, so the turn it opened isn't the agent's: the issue goes back to how it
 *  was before the send (DEV-12333). A turn that was open then is open again: one that ended while the
 *  message was on its way closed nothing (DEV-11059: the message's turn was newer), so the next look
 *  closes it, waiting for Jacob or landing what was handed off (its reply key stops a second post).
 *  With none open, the agent was idle: the issue waits for Jacob again, as before he wrote (writing
 *  took its waiting=you away). Nothing changes when turn.at isn't the message's any more: a turn
 *  opened since is the agent's now. */
function giveBack(c: Ctx, issue: Issue, { opened, before }: Opened) {
  if (c.store.labelOf(issue.id, TURN) !== opened) return
  if (before === opened) return // caught up into a turn already open (resurrect's catchUp): it stays
  if (before !== null) return c.label(issue.id, { [TURN]: before })
  return c.label(issue.id, waitsForYou(), [TURN])
}

/** Jacob's message didn't reach the agent: the runner's error and the thread say why. */
async function undelivered(c: Ctx, issue: Issue, why: string) {
  c.fail(`couldn't deliver ${issue.key} a message: ${why}`)
  await c.note(issue, `Couldn't deliver your message: ${why}. Send it again.`, { [AUTHOR]: "runner", [KIND]: KINDS.undelivered })
}
