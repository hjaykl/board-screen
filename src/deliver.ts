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
//
// A message can reach the transcript after the look gives up: on DEV-12676 (2026-12-15, the mini's
// load around 30) a reviewer's findings showed up a little after 8 s, the issue had already gone to
// Jacob, and its agent was working on them (DEV-13936). So the look lasts longer on a loaded machine
// (lookFor), and a message called undelivered once pasted is still watched for a while (Undelivered's
// `late`), so whoever sent it can take the failure back. It is never pasted twice.

import {
  readFileSync,
  statSync,
} from "node:fs"
import {
  homedir,
  loadavg,
} from "node:os"
import { join } from "node:path"
import * as agents from "./agents"
import type { Prompt } from "./turns"
import { LATE } from "./undelivered"

const CLI = join(homedir(), ".config/rex/agents/cli.lua")
const DRAFT_WAIT = 600 // seconds a send waits while someone is typing in the agent's prompt
const LATE_STEP = 5000 // and how often

/** How long to look for a pasted message before calling it undelivered (ms), given the machine's
 *  load average: 30 s, or a second for each unit of load, up to 2 minutes (DEV-13936: at a load of
 *  30, 8 s was too short). A message that arrives ends the look at once, so only a failure waits. */
export const lookFor = (load: number) => Math.round(Math.min(120_000, Math.max(30_000, load * 1000)))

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

/** How Claude Code records a person's message sent while the agent was working: as text beside a
 *  tool result, after this line. */
const MID_TURN = /^The user sent a new message while you were working:\s*/
/** How a long paste into the agent's prompt (`rex send`) may reach its transcript: wrapped in a tag. */
const PASTED = /^\s*<pasted_content[^>]*>\s*/
/** The transcript lines a person's message is in: Claude Code's user lines and queued messages,
 *  pi's messages. Not a copy of a request Claude Code keeps (api-request-blob: a compaction's
 *  summary was one). */
const SAID = ["user", "queue-operation", "message"]

/** The messages a person sent the agent, oldest first, from its transcript lines: what a person
 *  typed (personText), not what Claude Code wrote itself: a skill's text or a hook's (isMeta), a
 *  compaction's summary (isCompactSummary, or a request's copy) or an interruption's marker. Its
 *  own notices in angle brackets are kept but marked (`kind`: a background task done, `task`; any
 *  other, `notice`), since one can open a turn (review 4). A message sent
 *  mid-turn loses the line Claude Code puts before it (MID_TURN), and a long paste its wrapper
 *  (PASTED). The runner reads them to tell a turn the lead opened from one of Jacob's (DEV-14988). */
export function prompts(lines: string[]): Prompt[] {
  const out: Prompt[] = []
  for (const line of lines) {
    const t = personText(line)?.replace(MID_TURN, "").replace(PASTED, "") ?? null
    if (t === null || !t.trim() || t.startsWith("[Request interrupted")) continue
    const notice = t.trimStart().startsWith("<")
    let at: string | null = null
    try {
      const e = JSON.parse(line)
      if (e?.isMeta === true || e?.isCompactSummary === true || !SAID.includes(e?.type)) continue
      at = typeof e?.timestamp === "string" ? e.timestamp : null
    } catch {}
    // A notice opens a turn too (a background task done): kept, marked, for what opened a turn.
    out.push(notice ? { text: t, at, kind: t.trimStart().startsWith("<task-notification") ? "task" : "notice" } : { text: t, at })
  }
  return out
}

/** The latest message a person sent the agent (prompts), or null. */
export const turnPrompt = (lines: string[]): string | null => typed(prompts(lines)).at(-1)?.text ?? null

/** Of prompts, those a person typed: not Claude Code's notices. */
export const typed = (ps: Prompt[]): Prompt[] => ps.filter((p) => !p.kind)

/** prompts of the agent in `row`, from its whole transcript (a worker's turn often runs past 800
 *  lines); null when it can't be read. */
export type { Prompt }

export function readPrompts(row: agents.AgentRow): Prompt[] | null {
  const f = agents.sessionFile(row)
  if (!f) return null
  try {
    return prompts(readFileSync(f, "utf8").trimEnd().split("\n"))
  } catch {
    return null
  }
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

/** Thrown when a message didn't reach the agent: `message` says why, for Jacob. `pasted` when it was
 *  pasted (it may still arrive), and then `late` says, within LATE, whether it showed up in the
 *  agent's transcript after all (false at once when there is none to watch: for pi an emptied prompt
 *  is no proof, as Jacob may have cleared it). */
export class Undelivered extends Error {
  constructor(
    message: string,
    readonly pasted = false,
    readonly late: Promise<boolean> = Promise.resolve(false),
  ) {
    super(message)
  }
}

/** Whether `text` shows up in `file` past byte `from`, looked for every `step` ms for `ms` ms. */
async function watch(p: Pane, file: string, from: number, text: string, ms: number, step: number): Promise<boolean> {
  let size = from
  for (let waited = 0; waited < ms; waited += step) {
    await p.sleep(step)
    const now = sizeOf(file)
    if (now === size) continue
    size = now
    if (arrived(linesSince(file, from), text)) return true
  }
  return false
}

/** Sends `text` to the agent in `row`, once nobody is typing in its prompt, and (unless `check` is
 *  false: a /command, which the agent's transcript records in its own form) makes sure it got there.
 *  Throws Undelivered, saying why, when it didn't. `look` is how long to look for it once pasted
 *  (lookFor the load, unless given), `late` how long after that it is still watched for (LATE). */
export async function deliver(row: agents.AgentRow, text: string, o: { check?: boolean; pane?: Pane; transcript?: string | null; look?: number; late?: number } = {}): Promise<void> {
  const p = o.pane ?? pane
  const look = o.look ?? lookFor(loadavg()[0] ?? 0)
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
  const late = file ? watch(p, file, from, text, o.late ?? LATE, LATE_STEP).catch(() => false) : Promise.resolve(false)
  throw new Undelivered(
    (await p.draft(row)) !== ""
      ? "it was pasted, but the agent's prompt still holds text and the message never showed up in its conversation"
      : "it was pasted, but never showed up in the agent's conversation",
    true,
    late,
  )
}
