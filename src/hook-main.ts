// The test-slot hook as the agents' harnesses call it (DEV-18129); src/hook.ts has the rules.
//
// Claude Code: bin/board-hook, a PreToolUse hook on Bash (claudeSettings). The tool call comes as JSON
// on stdin; a test run is answered with its input changed, anything else with nothing. It gives no
// permission decision: Claude Code's own rules judge the changed command. One that a deny or ask rule
// in the settings files names is left alone, so the rule still stops it (refused), and so is one that an allow rule knows by
// what comes before the test run (allowedByPrefix).
// pi: this file is the extension (`pi -e src/hook-main.ts`), and changes the bash call in place. pi
// loads it in Node, so nothing here may need Bun.
//
// Whatever goes wrong, the command runs as the agent wrote it.

import { readFileSync } from "node:fs"
import {
  availableParallelism,
  homedir,
} from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { testSlots } from "./config"
import { notUnderTest } from "./guard"
import {
  allowedByPrefix,
  bashRules,
  refused,
  rewrite,
  type Rules,
  workers,
} from "./hook"

const SLOT = join(fileURLToPath(new URL("..", import.meta.url)), "bin/test-slot")

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

/** The command to run in place of `command`, or null to leave it. */
function inSlot(command: unknown, cwd: string): string | null {
  if (typeof command !== "string" || process.env.TEST_SLOT_HELD) return null
  try {
    return rewrite(command, { cwd, n: workers(availableParallelism(), testSlots()), read, slot: SLOT })
  } catch {
    return null
  }
}

/** The Bash rules Claude Code has here: Jacob's, the project's, and the machine's managed ones. */
function rules(project: string): Rules {
  const home = process.env.CLAUDE_CONFIG_DIR || notUnderTest(join(homedir(), ".claude"), "CLAUDE_CONFIG_DIR")
  const all = [
    "/Library/Application Support/ClaudeCode/managed-settings.json",
    join(home, "settings.json"),
    join(project, ".claude/settings.json"),
    join(project, ".claude/settings.local.json"),
  ].map((path) => bashRules(read(path)))
  return { allow: all.flatMap((r) => r.allow), refuse: all.flatMap((r) => r.refuse) }
}

type ToolCall = { toolName: string; input: { command?: unknown } }
type Pi = { on(event: "tool_call", handler: (event: ToolCall, ctx: { cwd: string }) => void): void }

/** pi's extension. */
export default function (pi: Pi) {
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "bash") return
    const command = inSlot(event.input.command, ctx.cwd)
    if (command !== null) event.input.command = command
  })
}

if (import.meta.main) {
  try {
    const call = JSON.parse(readFileSync(0, "utf8")) as { cwd?: string; tool_input?: { command?: unknown }; tool_name?: string }
    const cwd = call.cwd ?? process.cwd()
    let command = call.tool_name === "Bash" ? inSlot(call.tool_input?.command, cwd) : null
    if (command !== null) {
      const { allow, refuse } = rules(process.env.CLAUDE_PROJECT_DIR || cwd)
      const written = String(call.tool_input?.command)
      if (refused(written, refuse) || allowedByPrefix(written, allow)) command = null
    }
    // updatedInput replaces the whole input, so the fields that don't change go back too.
    if (command !== null) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...call.tool_input, command } } }))
  } catch {} // not a call it can read: the command runs as it is
}
