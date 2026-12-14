// Agents behind the board: started, messaged and watched through Rex and the `lead` tooling in the
// dotfiles (agent_spawn, agent_send, lib.lua). The harness never shows here: an agent is a pane
// with a state, a conversation (its session file), and a last finished reply.
//
// Where agents run: a tab named after the issue (DEV-221) in a Rex session named after its project
// (board-screen), or its team (dev) when it has none. The screen stays in its own session.
//
// What the screen keeps on the board, per issue: the label `rex.block` (the agent's pane). What it
// keeps only while running: each agent's live steps, read from its session file.

import { execFile } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdtempSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const HERE = new URL("..", import.meta.url).pathname
const HOME = homedir()

export type Profile = { agent: string; model?: string; effort?: string }
export type AgentState = "working" | "done" | "blocked" | "error" | "idle" | "gone"
export type AgentRow = {
  block_id: string
  session_id: string
  state: string
  msg?: string
  agent: string
  cwd?: string
  tab?: string
  since?: string // when Rex last saw its state change
  resume?: { command?: string[]; trusted?: boolean }
}
export type Step = { done: boolean; text: string }

function rex(args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("rex", args, { timeout, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().replace(/^Error: /, "").split("\n")[0]))
      else resolve(stdout)
    })
  })
}
const rexJSON = async <T>(args: string[], timeout?: number): Promise<T> => JSON.parse(await rex([...args, "--json"], timeout)) as T

// `rex do` acts in a session: without -s it takes the one holding $REX_BLOCK, and fails when that
// pane is gone ("block target default is ambiguous", DEV-449). The scripts and actions it runs here
// name their sessions and blocks themselves, so any open session does: $REX_SESSION when it is
// open, else the first. Kept until a call says it is gone.
let scope: string | null = null

/** The open session `rex do` runs in: `want` (an id or label) when it is open, else the first. */
export function pickSession(sessions: { session_id: string; label?: string }[], want?: string): string | null {
  return (want ? sessions.find((s) => s.session_id === want || s.label === want) : undefined)?.session_id ?? sessions[0]?.session_id ?? null
}

async function rexDo<T>(args: string[], timeout?: number): Promise<T> {
  if (!scope) {
    const { sessions } = await rexJSON<{ sessions: { session_id: string; label?: string }[] }>(["ls"])
    scope = pickSession(sessions, process.env.REX_SESSION)
    if (!scope) throw new Error("Rex has no sessions open")
  }
  const s = scope
  try {
    return await rexJSON<T>(["do", "-s", s, ...args], timeout)
  } catch (err) {
    if ((err as Error).message.includes(s)) scope = null // its session closed: pick again next time
    throw err
  }
}

export const listAgents = () => rexDo<AgentRow[]>([join(HERE, "rex/agents.lua")])

/** Whether a pane is still open. Throws when Rex can't say (it's down, a timeout), so only a pane
 *  Rex says is gone counts as gone. */
export async function paneExists(block: string): Promise<boolean> {
  try {
    await rex(["block", "inspect", block, "-s", block, "--json"])
    return true
  } catch (err) {
    if (/not found/.test((err as Error).message)) return false
    throw err
  }
}

/** A Rex session's id, by its label; null when there is none. */
async function sessionNamed(label: string): Promise<string | null> {
  const r = await rexJSON<{ sessions: { session_id: string; label?: string }[] }>(["ls"])
  return r.sessions.find((s) => s.label === label)?.session_id ?? null
}

/** Starts an agent in a background tab labelled `label`, in the Rex session called `session` (one
 *  per project), made with this tab as its first when there is none yet. */
export async function spawn(o: { profile: Profile; cwd: string; label: string; brief: string; session: string }): Promise<{ block_id: string; session_id: string }> {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
  const file = join(dir, "brief.md")
  writeFileSync(file, o.brief)
  const id = await sessionNamed(o.session)
  const args = ["agent_spawn", `agent=${o.profile.agent}`, `label=${o.label}`, "focus=false", `cwd=${o.cwd}`, `prompt_file=${file}`, "reply=false"]
  args.push(id ? `session=${id}` : `new_session=${o.session}`)
  if (o.profile.model) args.push(`model=${o.profile.model}`)
  if (o.profile.effort) args.push(`effort=${o.profile.effort}`)
  return rexDo(args)
}

/** Opens a background tab labelled `label` that runs `line` (a resumed agent: src/resurrect.ts), in
 *  the Rex session called `session`, made with this tab as its first when there is none yet. */
export async function resume(o: { agent: string; cwd: string; label: string; line: string; session: string }): Promise<{ block_id: string; session_id: string }> {
  return rexDo([join(HERE, "rex/resume.lua"), `agent=${o.agent}`, `label=${o.label}`, `cwd=${o.cwd}`, `session=${o.session}`, `line=${o.line}`])
}

type Where = { session_id: string; block: { window_id?: string } }

/** Where a block is: Rex looks for it only in the session named, so `hint` (the session it is
 *  likely in) first, then every session. Null when it is in none. */
async function findBlock(block: string, hint?: string): Promise<Where | null> {
  const all = (await rexJSON<{ sessions: { session_id: string }[] }>(["ls"])).sessions.map((s) => s.session_id)
  for (const s of [...new Set([...(hint ? [hint] : []), ...all])]) {
    try {
      return await rexJSON<Where>(["block", "inspect", block, "-s", s])
    } catch (err) {
      if (!/not found/.test((err as Error).message)) throw err
    }
  }
  return null
}

/** Closes the tab that holds `block` (an agent's pane), and nothing else: not its session. False
 *  when the block is already gone. */
export async function closeTab(block: string, hint?: string): Promise<boolean> {
  const at = await findBlock(block, hint)
  if (!at) return false
  const win = at.block.window_id
  if (win) await rex(["window", "close", win, "-s", at.session_id])
  else await rex(["block", "close", block, "-s", at.session_id])
  return true
}

export const send = (block: string, text: string) => rexDo<{ queued: boolean }>(["agent_send", `block=${block}`, `text=${text}`, "reply=false"])

// ---- delivering Jacob's messages, checked (DEV-832) --------------------------------------------
//
// agent_send pastes and presses Enter and never looks again. Once (DEV-620, 2026-12-14) the paste
// landed but the Enter didn't: the message sat unsent in Claude Code's prompt while the board
// believed a turn was open. So a message from the thread is pasted here, then looked for: in the
// agent's transcript (Claude Code writes a person's message, or its queueing while busy, the moment
// it is submitted), else in its prompt box. Still in the box: Enter once more. Still not sent: the
// box is cleared and the send fails, saying why.

const CLI = join(HOME, ".config/rex/agents/cli.lua")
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
  paste: (row: AgentRow, text: string) => Promise<void> // pastes and presses Enter, once nobody is typing there
  draft: (row: AgentRow) => Promise<string> // what is in its prompt box ("" when nothing)
  keys: (row: AgentRow, data: string) => Promise<void> // raw keys typed into the pane
  sleep: (ms: number) => Promise<void>
}

export const pane: Pane = {
  paste: async (row, text) => {
    await rexDo([CLI, "cmd=send", `block=${row.block_id}`, `text=${text}`, `wait=${DRAFT_WAIT}`], (DRAFT_WAIT + 30) * 1000)
  },
  draft: (row) => rexDo<string>([CLI, "cmd=draft", `block=${row.block_id}`]),
  keys: async (row, data) => void (await rex(["send", "-b", row.block_id, "-s", row.session_id, data])),
  sleep: (ms) => Bun.sleep(ms),
}

/** Thrown when a message didn't reach the agent: `message` says why, for Jacob. */
export class Undelivered extends Error {}

/** Sends Jacob's `text` to the agent in `row` and checks it got there: throws Undelivered, its
 *  prompt cleared, when it didn't. `look` is how long to look for it after each Enter. */
export async function deliver(row: AgentRow, text: string, o: { pane?: Pane; transcript?: string | null; look?: number } = {}): Promise<void> {
  const p = o.pane ?? pane
  const look = o.look ?? 8000
  // Claude Code writes what it is sent to its transcript at once; pi only once a queued message is
  // taken, so for pi (and an agent whose transcript can't be found) the prompt box is the evidence.
  const file = o.transcript !== undefined ? o.transcript : row.agent === "claude" ? sessionFile(row) : null
  const from = sizeOf(file)
  await p.paste(row, text)
  const sent = async () => {
    for (let waited = 0; ; waited += 500) {
      if (file ? arrived(linesSince(file, from), text) : (await p.draft(row)) === "") return true
      if (waited >= look) return false
      await p.sleep(500)
    }
  }
  if (await sent()) return
  let left = await p.draft(row)
  if (left !== "") {
    // Pasted but not submitted (the Enter was lost): once more.
    await p.keys(row, "\r")
    if (await sent()) return
    left = await p.draft(row)
  }
  if (left !== "") {
    // Backspaces, not ctrl+c (twice quits) or Esc (twice rewinds): a box holding only this message
    // empties, and an empty one ignores them.
    await p.keys(row, "\x7f".repeat([...text].length + 16))
    throw new Undelivered("it reached the agent's prompt but wasn't submitted, even after a second Enter, so it was cleared from there")
  }
  throw new Undelivered("it never showed up in the agent's conversation")
}

/** The agent's last reply, from its transcript. Empty when only its screen has one: a screen is a
 *  guess (a dialog, a half-drawn frame) and never goes on the board. */
export const answer = (block: string) =>
  rexDo<{ text: string; from: string }>([join(HERE, "rex/answer.lua"), `block=${block}`]).then((r) => (r.from === "transcript" ? r.text : ""))

/** Brings the agent's tab into view: the one place the screen moves Jacob's view, because he asked. */
export const focus = (row: AgentRow) => rex(["block", "focus", row.block_id, "-s", row.session_id])

/** What runs in front in a pane (its name and argv0, as Rex reports them): null when the pane is
 *  gone, `{}` when Rex can't say what runs in it. */
export async function foreground(block: string): Promise<{ name?: string; argv0?: string } | null> {
  const r = await rexDo<{ found: boolean; name?: string; argv0?: string }>([join(HERE, "rex/foreground.lua"), `block=${block}`])
  return r.found ? { name: r.name, argv0: r.argv0 } : null
}

/** Types `text` into a pane wherever it is (a shell left behind by an agent that exited). False
 *  when it's gone. */
export async function typeInto(block: string, text: string): Promise<boolean> {
  const at = await findBlock(block)
  if (!at) return false
  await rex(["send", "-b", block, "-s", at.session_id, text])
  return true
}

/** Brings a pane into view wherever it is (one that's open but runs no agent). False when it's gone. */
export async function focusBlock(block: string): Promise<boolean> {
  const at = await findBlock(block)
  if (!at) return false
  await rex(["block", "focus", block, "-s", at.session_id])
  return true
}

// ---- live steps, from the agent's session file -------------------------------------------------

function sessionFile(row: AgentRow): string | null {
  const c = row.resume?.command ?? []
  const i = c.findIndex((a) => a === "--resume" || a === "--session" || a === "-r")
  const id = i >= 0 ? c[i + 1] : undefined
  if (!id) return null
  if (row.agent === "claude" && row.cwd) {
    const f = join(HOME, ".claude/projects", row.cwd.replace(/[/.]/g, "-"), `${id}.jsonl`)
    return existsSync(f) ? f : null
  }
  if (row.agent === "pi") {
    const root = join(HOME, ".pi/agent/sessions")
    for (const d of existsSync(root) ? readdirSync(root) : []) {
      const hit = readdirSync(join(root, d)).find((f) => f.endsWith(`_${id}.jsonl`))
      if (hit) return join(root, d, hit)
    }
  }
  return null
}

const short = (s: string, n = 70) => (s.length > n ? s.slice(0, n - 1) + "…" : s)
const base = (p: string) => p.split("/").pop() ?? p

function describe(name: string, input: Record<string, unknown>): string {
  const n = name.toLowerCase()
  const path = (input.file_path ?? input.path ?? input.filePath) as string | undefined
  const cmd = (input.command ?? input.cmd) as string | undefined
  if (cmd) return `Ran ${short(String(cmd).split("\n")[0], 60)}`
  if (path && /edit|write|multiedit/.test(n)) return `Edited ${base(path)}`
  if (path && /read|view|cat/.test(n)) return `Read ${base(path)}`
  if (input.pattern) return `Searched for ${short(String(input.pattern), 40)}`
  if (path) return `${name} ${base(path)}`
  return name
}

/** The tool calls of the agent's current turn, oldest first: what it has done since Jacob's last message. */
export function steps(row: AgentRow, max = 6): Step[] {
  const f = sessionFile(row)
  if (!f) return []
  let lines: string[]
  try {
    lines = readFileSync(f, "utf8").trimEnd().split("\n").slice(-400)
  } catch {
    return []
  }
  const out: Step[] = []
  for (const line of lines) {
    let e: any
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    const msg = e.message ?? {}
    const role = msg.role ?? e.type
    const content = Array.isArray(msg.content) ? msg.content : []
    // A new message from the person starts a new turn (a tool result is not one).
    const isPerson = role === "user" && (typeof msg.content === "string" || content.some((c: any) => c.type === "text"))
    if (isPerson) out.length = 0
    for (const c of content) {
      if (c.type === "tool_use") out.push({ done: true, text: describe(c.name, c.input ?? {}) })
      else if (c.type === "toolCall") out.push({ done: true, text: describe(c.name, c.arguments ?? {}) })
    }
  }
  return out.slice(-max)
}
