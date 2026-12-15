// What the thread shows while an agent works (src/agents.ts): its session file, found from the resume
// command Rex keeps, and the tool calls of its current turn, read from Claude Code's and pi's
// transcripts. The transcripts are made here, in the shape each writes, under a home folder of their own.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import {
  dirname,
  join,
} from "node:path"
import type { AgentRow } from "../src/agents"

type Read = { file: string | null; steps: string[]; few: string[] }

/** A home folder holding `files` (path: its JSON lines, a string one as it is). */
function home(files: Record<string, unknown[]>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agents-home-")))
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n")
  }
  return dir
}
/** What agents.ts makes of each row, in that home. */
function read(dir: string, rows: Partial<AgentRow>[]): Read[] {
  const all = rows.map((r) => ({ block_id: "block:a", session_id: "s", state: "working", agent: "claude", ...r }))
  const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "fixtures/steps.ts"), JSON.stringify(all)], { env: { ...process.env, HOME: dir } })
  if (p.exitCode !== 0) throw new Error(p.stderr.toString())
  return JSON.parse(p.stdout.toString()) as Read[]
}

// ---- the lines each harness writes

const claude = {
  says: (content: unknown) => ({ type: "user", isSidechain: false, message: { role: "user", content } }),
  uses: (...calls: [string, object][]) => ({ type: "assistant", message: { role: "assistant", content: calls.map(([name, input], k) => ({ type: "tool_use", id: `t${k}`, name, input })) } }),
  result: (content = "ok") => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content }] } }),
  text: (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }),
}
const pi = {
  says: (text: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }),
  uses: (...calls: [string, object][]) => ({ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, ...calls.map(([name, args]) => ({ type: "toolCall", id: "c", name, arguments: args }))] } }),
  result: (text = "ok") => ({ type: "message", message: { role: "toolResult", toolCallId: "c", toolName: "bash", content: [{ type: "text", text }] } }),
}

const CWD = "/w/.trees/issue-7"
const CLAUDE = ".claude/projects/-w--trees-issue-7/conv-7.jsonl"
const PI = ".pi/agent/sessions/--w-issue-8--/2026-12-14T13-54-13-979Z_conv-8.jsonl"

test("a session file is found from the resume command: Claude Code's by its folder, pi's in any", () => {
  const dir = home({ [CLAUDE]: [claude.says("go")], ".pi/agent/sessions/--other--/2026-12-13_conv-1.jsonl": [], [PI]: [pi.says("go")] })
  const at = (command?: string[], o: Partial<AgentRow> = {}) => ({ cwd: CWD, resume: command ? { command } : undefined, ...o })
  const files = read(dir, [
    at(["claude", "--resume", "conv-7", "--model", "opus"]),
    at(["claude", "-r", "conv-7"]),
    at(["pi", "--session", "conv-8"], { agent: "pi" }),
    // none: no such conversation, another folder's, no folder, no ID, nothing kept, another harness
    at(["claude", "--resume", "conv-9"]),
    at(["claude", "--resume", "conv-7"], { cwd: "/w/issue-7" }),
    at(["claude", "--resume", "conv-7"], { cwd: undefined }),
    at(["claude", "--resume"]),
    at(["claude"]),
    at(),
    at(["pi", "--session", "conv-9"], { agent: "pi" }),
    at(["codex", "--resume", "conv-7"], { agent: "codex" }),
  ])
  expect(files.slice(0, 3).map((r) => r.file)).toEqual([join(dir, CLAUDE), join(dir, CLAUDE), join(dir, PI)])
  for (const r of files.slice(3)) expect(r).toEqual({ file: null, steps: [], few: [] })
  // No pi on this machine: no folder to look in.
  expect(read(home({}), [at(["pi", "--session", "conv-8"], { agent: "pi" })])[0]!.file).toBeNull()
})

test("Claude Code's steps: each tool call of this turn, in words, oldest first", () => {
  const dir = home({
    [CLAUDE]: [
      claude.says("the first message"),
      claude.uses(["Bash", { command: "echo from the last turn" }]),
      claude.says([{ type: "text", text: "and now this" }]),
      claude.text("Let me look."),
      claude.uses(["Read", { file_path: "/w/src/store.ts" }], ["Grep", { pattern: "completeTask", path: "/w/src" }]),
      claude.result("a tool's answer is not a message"),
      "{ half a line, as it is being writ",
      claude.uses(["Edit", { file_path: "/w/src/model.ts", old_string: "a", new_string: "b" }]),
      claude.result(),
      claude.uses(["Bash", { command: "bun test\necho done" }]),
      claude.uses(["TodoWrite", { todos: [] }]),
    ],
  })
  const [r] = read(dir, [{ cwd: CWD, resume: { command: ["claude", "--resume", "conv-7"] } }])
  expect(r!.steps).toEqual(["Read store.ts", "Searched for completeTask", "Edited model.ts", "Ran bun test", "TodoWrite"])
  expect(r!.few).toEqual(["Ran bun test", "TodoWrite"])
})

test("pi's steps: the same words from its own names; only the last six, long commands cut short", () => {
  const long = `rg ${"x".repeat(100)}`
  const dir = home({
    [PI]: [
      { type: "session", version: 3, id: "conv-8", cwd: "/w/issue-8" },
      pi.says("go"),
      pi.uses(["bash", { command: "ls" }]),
      pi.result(),
      pi.uses(["read", { path: "/w/a.ts" }], ["edit", { path: "/w/b.ts" }], ["write", { path: "/w/c.ts" }]),
      pi.uses(["bash", { command: long }], ["fetch", { path: "/w/d.ts" }], ["think", {}]),
    ],
  })
  const [r] = read(dir, [{ agent: "pi", resume: { command: ["pi", "--session", "conv-8"] } }])
  expect(r!.steps).toEqual(["Read a.ts", "Edited b.ts", "Edited c.ts", `Ran ${long.slice(0, 59)}…`, "fetch d.ts", "think"])
})

test("a turn that has only just begun has no steps", () => {
  const dir = home({ [CLAUDE]: [claude.uses(["Bash", { command: "ls" }]), claude.says("stop, do this instead")] })
  expect(read(dir, [{ cwd: CWD, resume: { command: ["claude", "--resume", "conv-7"] } }])[0]!.steps).toEqual([])
})
