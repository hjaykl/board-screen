// Agents behind the board: started and watched through Rex and the `lead` tooling in the dotfiles
// (agent_spawn, lib.lua); messages to them go through src/deliver.ts. The harness never shows here:
// an agent is a pane with a state, a conversation (its session file), and a last finished reply.
//
// Where agents run: a tab named after the issue (DEV-221) in a Rex session named after its project
// (board-screen), or its team (dev) when it has none. The screen stays in its own session.
//
// What the screen keeps on the board, per issue: the label `rex.block` (the agent's pane). What it
// keeps only while running: each agent's live steps, read from its session file.

import { execFile } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import {
  homedir,
  tmpdir,
} from "node:os"
import { join } from "node:path"
import { claudeSettings } from "./hook"
import { lastEntryAt } from "./last-entry"
import {
  stateDir,
  writeAtomic,
} from "./requests"
import { resumeShell } from "./resurrect"

const HERE = new URL("..", import.meta.url).pathname
const HOME = homedir()

/** How to start an agent. `billing`: how it is paid for (src/cost.ts, DEV-16807): by the token
 *  (`api`, unless it says) or a subscription such as Claude Max (tokens shown, no price). */
export type Profile = { agent: string; model?: string; effort?: string; billing?: "api" | "subscription" }
export type AgentRow = {
  block_id: string
  session_id: string
  state?: string // none when the agent reports none: pi while it works (DEV-98)
  msg?: string
  agent: string
  cwd?: string
  tab?: string
  since?: string // when Rex last heard from it (its status's updated_at): moves while it works, not only when its state changes
  resume?: { command?: string[]; trusted?: boolean }
}
export type Step = { done: boolean; text: string }

// The `rex` on the PATH, which starts a Rex server when none runs: what the runner and the screen
// ask of Rex while it runs. src/start.ts has its own (rexRun), which honours $REX_BIN and never starts
// a server (--autostart=false), since starting the runner must never start Rex.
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
// name their sessions and blocks themselves, so any open session does: this process's own
// (mySession) when it is open, else the first. Kept until a call says it is gone.
let scope: string | null = null

/** The Rex session this process runs in: $REX_SESSION when set, else the one holding its pane
 *  ($REX_BLOCK, found by `inspect`). Rex gives a pane only REX_BLOCK, REX_SERVER and REX_BIN_DIR,
 *  not REX_SESSION (DEV-10181). Null outside Rex, or when its pane can't be found. */
export async function sessionOf(env: NodeJS.ProcessEnv, inspect: (block: string) => Promise<string>): Promise<string | null> {
  if (env.REX_SESSION) return env.REX_SESSION
  if (!env.REX_BLOCK) return null
  return inspect(env.REX_BLOCK).catch(() => null)
}

let mine: string | null = null
/** This process's Rex session (sessionOf), found once: the screen's `gd` opens Hunk there, and
 *  `rex do` prefers it. A pane stays in its session, so a found one is kept. */
export async function mySession(): Promise<string | null> {
  mine ??= await sessionOf(process.env, async (b) => (await rexJSON<{ session_id: string }>(["block", "inspect", b, "-s", b])).session_id)
  return mine
}

/** Whether `session` has a tab labelled `label` (hunk-open's "hunk"). */
export async function hasTab(session: string, label: string): Promise<boolean> {
  const { windows } = await rexJSON<{ windows: { label?: string }[] }>(["window", "ls", "-s", session])
  return windows.some((w) => w.label === label)
}

/** The open session `rex do` runs in: `want` (an id or label) when it is open, else the first. */
export function pickSession(sessions: { session_id: string; label?: string }[], want?: string): string | null {
  return (want ? sessions.find((s) => s.session_id === want || s.label === want) : undefined)?.session_id ?? sessions[0]?.session_id ?? null
}

export async function rexDo<T>(args: string[], timeout?: number): Promise<T> {
  if (!scope) {
    const { sessions } = await rexJSON<{ sessions: { session_id: string; label?: string }[] }>(["ls"])
    scope = pickSession(sessions, (await mySession()) ?? undefined)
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

/** The names of the actions Rex offers (init.lua's rex.action, and the block types'): the runner's
 *  check that agent_spawn is there (src/dotfiles.ts). */
export const actionNames = async () => (await rexJSON<{ actions: { name: string }[] }>(["actions"])).actions.map((a) => a.name)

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

/** The id of the session labelled `label` in a `rex ls`, or null when there is none: a project's
 *  session (spawn), the runner's (src/start.ts). pickSession is the other way to choose one: any
 *  open session will do for `rex do`, so it falls back to the first. */
export const sessionLabelled = (sessions: { session_id: string; label?: string }[], label: string): string | null => sessions.find((s) => s.label === label)?.session_id ?? null

/** A Rex session's id, by its label; null when there is none. */
async function sessionNamed(label: string): Promise<string | null> {
  return sessionLabelled((await rexJSON<{ sessions: { session_id: string; label?: string }[] }>(["ls"])).sessions, label)
}

/** The flags that start an agent with the test-slot hook (DEV-18129, src/hook.ts): Claude Code's from a
 *  settings file in the state folder, written each time so it is this version's, and pi's as an
 *  extension. Nothing is written in the repo. None for a harness it has no hook for. */
export function hookFlags(agent: string, state = stateDir()): string[] {
  if (agent === "pi") return ["-e", join(HERE, "src/hook-main.ts")]
  if (agent !== "claude") return []
  const path = join(state, "agent-settings.json")
  mkdirSync(state, { recursive: true })
  writeAtomic(path, JSON.stringify(claudeSettings({ hook: join(HERE, "bin/board-hook"), slot: join(HERE, "bin/test-slot") }), null, 2))
  return ["--settings", path]
}

/** The shell line that starts a profile's agent, as the dotfiles' lib.spawn_command writes it, with
 *  `flags` of ours before the brief, which is read from `file`. */
export function startLine(p: Profile, flags: string[], file: string): string {
  const model = p.model ? ["--model", p.model] : []
  const effort = p.effort ? [p.agent === "pi" ? "--thinking" : "--effort", p.effort] : []
  return resumeShell([p.agent, ...model, ...effort, ...flags], file)
}

/** Starts an agent in a background tab labelled `label`, in the Rex session called `session` (one
 *  per project), made with this tab as its first when there is none yet. One with the test-slot hook
 *  opens as a resumed one does, by its whole line, since agent_spawn takes no flags of ours. */
export async function spawn(o: { profile: Profile; cwd: string; label: string; brief: string; session: string }): Promise<{ block_id: string; session_id: string }> {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
  const file = join(dir, "brief.md")
  writeFileSync(file, o.brief)
  const flags = hookFlags(o.profile.agent)
  if (flags.length) return resume({ agent: o.profile.agent, cwd: o.cwd, label: o.label, line: startLine(o.profile, flags, file), session: o.session })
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

export function sessionFile(row: AgentRow): string | null {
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

/** When its transcript last had an entry written (ms), null when it can't be found or says no time:
 *  an agent that writes it is making progress, however long its turn (DEV-15691, src/stuck.ts). The
 *  last entry's own time, not the file's (src/last-entry.ts says why). */
export function transcriptAt(row: AgentRow): number | null {
  const f = sessionFile(row)
  return f ? lastEntryAt(f) : null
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
