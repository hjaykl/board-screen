import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
// A namespace, read at call time: tests that mock ./agents leave this module whole.
import * as agents from "./agents"

// Messages to agents, checked to have arrived (DEV-832).
//
// agent_send queues a paste in the background and answers at once, so the board took a message as
// sent while it still waited for the agent's prompt to empty: on DEV-620 (2026-12-14) Jacob had
// begun typing there, the message waited behind his draft for nine minutes with a turn open, then
// went in together with the runner's next message. So messages to agents are pasted here, one at a
// time per pane (the runner queues them), and each is looked for once pasted: in the agent's
// transcript (Claude Code writes a person's message, or its queueing while busy, the moment it is
// submitted), else in its emptied prompt box. Nothing is pressed or cleared to recover one: what is
// left in a prompt may be Jacob's own typing.

const CLI = join(homedir(), ".config/rex/agents/cli.lua")
const DRAFT_WAIT = 600 // seconds a send waits while someone is typing in the agent's prompt

/** Text with its runs of whitespace made one space: how a message is compared once the agent has it
 *  (Claude Code may wrap a long paste, or add blank lines before it). */
const squash = (s: string) => s.replace(/\s+/g, " ").trim()

/** The text of a transcript line that carries a person's message: a user message's text (not a tool
 *  result), or a message Claude Code queued because the agent was busy. Null for anything else. */
export function personText(line: string): string | null {
  let e: any
  try {
    e = JSON.parse(line)
  } catch {
    return null
  }
  if (e?.type === "queue-operation" && e.operation === "enqueue" && typeof e.content === "string") return e.content
  const msg = e?.message
  if (!msg || (msg.role ?? e.type) !== "user") return null
  if (typeof msg.content === "string") return msg.content
  if (!Array.isArray(msg.content)) return null
  const parts = msg.content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text)
  return parts.length ? parts.join("\n") : null
}

/** Whether `text` arrived as a person's message in these transcript lines (the ones written since
 *  it was sent). Its first 80 characters are enough, whitespace aside. */
export function arrived(lines: string[], text: string): boolean {
  const probe = squash(text).slice(0, 80)
  if (!probe) return false
  return lines.some((l) => {
    const t = personText(l)
    return t !== null && squash(t).includes(probe)
  })
}

/** What the agent's transcript has gained since byte `from`, as lines. */
function linesSince(file: string, from: number): string[] {
  try {
    const buf = readFileSync(file)
    return buf.subarray(Math.min(from, buf.length)).toString("utf8").split("\n").filter(Boolean)
  } catch {
    return []
  }
}

const sizeOf = (file: string | null) => {
  try {
    return file ? statSync(file).size : 0
  } catch {
    return 0
  }
}

/** What Rex delivery is made of, swappable in tests. */
export type Pane = {
  paste: (row: agents.AgentRow, text: string) => Promise<void> // pastes and presses Enter, once nobody is typing there
  draft: (row: agents.AgentRow) => Promise<string> // what is in its prompt box ("" when nothing)
  sleep: (ms: number) => Promise<void>
}

export const pane: Pane = {
  paste: async (row, text) => {
    await agents.rexDo([CLI, "cmd=send", `block=${row.block_id}`, `text=${text}`, `wait=${DRAFT_WAIT}`], (DRAFT_WAIT + 30) * 1000)
  },
  draft: (row) => agents.rexDo<string>([CLI, "cmd=draft", `block=${row.block_id}`]),
  sleep: (ms) => Bun.sleep(ms),
}

/** Thrown when a message didn't reach the agent: `message` says why, for Jacob. */
export class Undelivered extends Error {}

/** Sends `text` to the agent in `row`, once nobody is typing in its prompt, and (unless `check` is
 *  false: a /command, which the agent's transcript records in its own form) makes sure it got there.
 *  Throws Undelivered, saying why, when it didn't. `look` is how long to look for it once pasted. */
export async function deliver(row: agents.AgentRow, text: string, o: { check?: boolean; pane?: Pane; transcript?: string | null; look?: number } = {}): Promise<void> {
  const p = o.pane ?? pane
  const look = o.look ?? 8000
  // Claude Code writes what it is sent to its transcript at once; pi only once a queued message is
  // taken, so for pi (and an agent whose transcript can't be found) the prompt box is the evidence.
  const file = o.transcript !== undefined ? o.transcript : row.agent === "claude" ? agents.sessionFile(row) : null
  const from = sizeOf(file)
  try {
    await p.paste(row, text)
  } catch (err) {
    const m = (err as Error).message
    if (/still has a draft/.test(m)) throw new Undelivered(`something stayed typed in the agent's prompt for ${DRAFT_WAIT / 60} minutes, so it was never pasted`)
    throw err
  }
  if (o.check === false) return
  for (let waited = 0; ; waited += 500) {
    if (file ? arrived(linesSince(file, from), text) : (await p.draft(row)) === "") return
    if (waited >= look) break
    await p.sleep(500)
  }
  throw new Undelivered(
    (await p.draft(row)) !== ""
      ? "it was pasted, but the agent's prompt still holds text and the message never showed up in its conversation"
      : "it was pasted, but never showed up in the agent's conversation",
  )
}
