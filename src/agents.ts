// Agents behind the board: started, messaged and watched through Rex and the `lead` tooling in the
// dotfiles (agent_spawn, agent_send, lib.lua). The harness never shows here: an agent is a pane
// with a state, a conversation (its session file), and a last finished reply.
//
// What the screen keeps on the board, per issue: the label `rex.block` (the agent's pane). What it
// keeps only while running: each agent's live steps, read from its session file.

import { execFile } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"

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
  resume?: { command?: string[] }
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
const rexJSON = async <T>(args: string[]): Promise<T> => JSON.parse(await rex([...args, "--json"])) as T

export const listAgents = () => rexJSON<AgentRow[]>(["do", join(HERE, "rex/agents.lua")])

function run(cmd: string, args: string[], cwd: string, timeout = 60000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 8 << 20, env: { ...process.env, WT_SWITCH: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args[0]}: ${(stderr || err.message).trim().split("\n").pop()}`))
      else resolve(stdout.trim())
    })
  })
}
const ok = (p: Promise<unknown>) => p.then(() => true, () => false)

export type Worktree = { path: string; branch: string; base: string | null; session: string }

/** The issue's own checkout: `wt new <branch>` in the repo at `repo` (the dotfiles' worktrees as
 *  Rex sessions), so several agents can work on one repo at once. A new branch starts from `base`
 *  when that branch exists (a sub-issue from its parent's), else from the repo checkout's HEAD; an
 *  existing worktree and its session are reused. The agent goes in the worktree's session, never
 *  the screen's: `wt rm` closes every session with a pane in the worktree. Null when `repo` isn't
 *  a git checkout (the config's plain `cwd`). */
export async function worktree(repo: string, branch: string, base?: string | null): Promise<Worktree | null> {
  if (!(await ok(run("git", ["rev-parse", "--show-toplevel"], repo)))) return null
  const has = (b: string) => ok(run("git", ["show-ref", "--verify", "--quiet", `refs/heads/${b}`], repo))
  let from: string | null = null
  if (!(await has(branch)) && base && (await has(base))) {
    await run("git", ["branch", branch, base], repo)
    from = base
  }
  await run("wt", ["new", branch, "--no-switch"], repo)
  const path = await run("wt", ["path", branch], repo)
  // wt names the session <repo>/<branch>; one opened by hand in the folder counts too.
  const main = (await run("git", ["worktree", "list", "--porcelain"], repo)).split("\n")[0]!.replace(/^worktree /, "")
  const label = `${basename(main)}/${branch}`
  const sessions = await rexJSON<{ sessions: { session_id: string; label?: string }[] }>(["ls"])
  const session = sessions.sessions.find((s) => s.label === label)?.session_id || (await run("wt", ["sessions", path], repo)).split("\n")[0]
  if (!session) throw new Error(`wt made ${path} but no session ${label}`)
  return { path, branch, base: from, session }
}

/** Starts an agent in a background tab: of `session` when given, else of the screen's session. */
export async function spawn(o: { profile: Profile; cwd: string; label: string; brief: string; session?: string }): Promise<{ block_id: string }> {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-"))
  const file = join(dir, "brief.md")
  writeFileSync(file, o.brief)
  const args = ["do", "agent_spawn", `agent=${o.profile.agent}`, `label=${o.label}`, "focus=false", `cwd=${o.cwd}`, `prompt_file=${file}`, "reply=false"]
  if (o.session) args.push(`session=${o.session}`)
  if (o.profile.model) args.push(`model=${o.profile.model}`)
  if (o.profile.effort) args.push(`effort=${o.profile.effort}`)
  return rexJSON(args)
}

export const send = (block: string, text: string) => rexJSON<{ queued: boolean }>(["do", "agent_send", `block=${block}`, `text=${text}`, "reply=false"])

/** The agent's last reply, from its transcript. Empty when only its screen has one: a screen is a
 *  guess (a dialog, a half-drawn frame) and never goes on the board. */
export const answer = (block: string) =>
  rexJSON<{ text: string; from: string }>(["do", join(HERE, "rex/answer.lua"), `block=${block}`]).then((r) => (r.from === "transcript" ? r.text : ""))

/** Brings the agent's tab into view: the one place the screen moves Jacob's view, because he asked. */
export const focus = (row: AgentRow) => rex(["block", "focus", row.block_id, "-s", row.session_id])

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
