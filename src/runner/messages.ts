// The runner's messages to agents (DEV-10480, out of src/runner.ts): Jacob's from the thread (a
// `send` request), his /commands, and the runner's own (findings, an approval's note, a merge error).
// Each goes through toAgent, one at a time per pane, and is checked to have arrived (src/deliver.ts).

import { Undelivered } from "../deliver"
import { BACK, LEFTOVER, LEFTOVER_AT } from "../leftover"
import type { Issue } from "../model"
import type { Request } from "../requests"
import { SENT_UPTO } from "../resurrect"
import { TURN } from "../turns"
import { whyOf } from "../writes"
import type { Ctx } from "./context"

/** A `send` or `command` request to the issue's running agent, in `block`. A message opens a turn
 *  first, so the turn's end is after it. Delivering waits while someone types in the agent's prompt:
 *  not something the runner's looks wait on. To a Done issue's agent (still there: not cleared up
 *  yet), its answer is Jacob's to read, and what kept it from being cleared up is judged afresh after
 *  it. A /command is pasted unchecked: the agent's transcript keeps it in a form of its own. */
export async function send(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" | "command" }>) {
  if (req.kind === "command") return void toAgent(c, block, req.text, { check: false }).catch((err) => c.fail(`couldn't send ${issue.key} ${req.text}: ${(err as Error).message}`))
  const after = issue.status === "done"
  try {
    await c.label(issue.id, { [TURN]: new Date().toISOString(), ...(after ? { [BACK]: "yes" } : {}) }, after ? [LEFTOVER, LEFTOVER_AT] : [])
  } catch (err) {
    return undelivered(c, issue, `the board couldn't be told its turn started (${whyOf(err)})`) // nobody would wait for the answer
  }
  void message(c, issue, block, req).catch((err) => c.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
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

/** Jacob's message to an issue's agent, its turn already open. One that doesn't arrive closes the
 *  turn again, and the thread says why (DEV-832). */
export async function message(c: Ctx, issue: Issue, block: string, req: Extract<Request, { kind: "send" }>) {
  try {
    await toAgent(c, block, req.text)
  } catch (err) {
    await undelivered(c, issue, err instanceof Undelivered ? err.message : `the send failed (${(err as Error).message})`)
    return c.label(issue.id, {}, [TURN])
  }
  c.log(`sent ${issue.key} a message`)
  if (req.upto) await c.label(issue.id, { [SENT_UPTO]: req.upto }).catch((err) => c.fail(`sent ${issue.key} a message, but if its agent is brought back it's told it again: ${whyOf(err)}`))
}

/** Jacob's message didn't reach the agent: the runner's error and the thread say why. */
async function undelivered(c: Ctx, issue: Issue, why: string) {
  c.fail(`couldn't deliver ${issue.key} a message: ${why}`)
  await c.note(issue, `Couldn't deliver your message: ${why}. Send it again.`, { author: "runner", kind: "undelivered" })
}
