// What the runner needs from Jacob's dotfiles, checked when it starts (DEV-10490). board-screen calls
// into them by path and name, unversioned (the table in docs/architecture.md): a rename there broke
// the runner only at run time, as an error about one agent, long after the change. So the runner looks
// once at start and says what is missing by name, in its tab and on the screen's top line.
//
// It checks only that each thing is there, not that it works: lib.lua loads and has those functions,
// cli.lua has those commands, Rex has the action, and hunk-open is on the PATH and knows HUNK_AGENT.

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  actionNames,
  rexDo,
} from "./agents"
import { notUnderTest } from "./guard"

/** lib.lua's functions that rex/*.lua call (rex/resume.lua also calls spawn_command, to tell an old
 *  library from one whose spawn takes a command). In the order the screen names those missing, not name
 *  order: without `agents` nothing works. */
export const LIB_FUNCTIONS = [
  "agents",
  "session_of",
  "last_answer",
  "foreground",
  "spawn",
  "find_session",
  "spawn_command",
] as const
/** cli.lua's commands that src/deliver.ts runs, in the order the screen names those missing. */
export const CLI_COMMANDS = [
  "send",
  "draft",
] as const
/** The Rex action src/agents.ts starts an agent with. */
export const SPAWN_ACTION = "agent_spawn"

/** How each thing is looked for: swappable in tests, which have no Rex or dotfiles. */
export type Probe = {
  /** The names lib.lua lacks of `names`; null when it can't be loaded. Throws when Rex can't answer. */
  libLacks: (names: readonly string[]) => Promise<string[] | null>
  /** cli.lua's text, or null when there is none. */
  cli: () => string | null
  /** The actions Rex offers, by name. Throws when Rex can't answer. */
  actions: () => Promise<string[]>
  /** The text of the hunk-open first on the PATH, or null when there is none. */
  hunkOpen: () => string | null
}

/** What the runner needs and the dotfiles lack, each by the name Jacob would look for; none when all
 *  is there. Throws when Rex can't answer, since then nothing is known. */
export async function missingFromDotfiles(p: Probe): Promise<string[]> {
  const out: string[] = []
  const lacks = await p.libLacks(LIB_FUNCTIONS)
  if (lacks === null) out.push("~/.config/rex/agents/lib.lua")
  else out.push(...lacks.map((n) => `lib.${n}`))
  const cli = p.cli()
  if (cli === null) out.push("~/.config/rex/agents/cli.lua")
  else for (const c of CLI_COMMANDS) if (!new RegExp(`cmd\\s*==\\s*"${c}"`).test(cli)) out.push(`cli.lua's cmd=${c}`)
  if (!(await p.actions()).includes(SPAWN_ACTION)) out.push(`Rex's ${SPAWN_ACTION} action`)
  const hunk = p.hunkOpen()
  if (hunk === null) out.push("hunk-open on the PATH")
  else if (!hunk.includes("HUNK_AGENT")) out.push("hunk-open's HUNK_AGENT")
  return out
}

/** What the runner's tab says when something is missing: what, and that it carries on without it. Not
 *  its error (src/runner.ts checkDotfiles): the heartbeat's `missing` is what the screen shows. */
export const missingText = (missing: string[]) => `the dotfiles lack what the runner calls: ${missing.join(", ")} (docs/architecture.md); what uses them will fail until they're back`

const HERE = new URL("..", import.meta.url).pathname
const agentsDir = () => process.env.BOARD_REX_AGENTS || notUnderTest(join(homedir(), ".config/rex/agents"), "BOARD_REX_AGENTS")
const read = (path: string) => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

/** The real thing: Rex for lib.lua and the actions, the files for the rest. */
export const dotfilesProbe = (): Probe => ({
  libLacks: async (names) => {
    const r = await rexDo<{ loaded: boolean; lacks?: string }>([join(HERE, "rex/needs.lua"), `lib=${join(agentsDir(), "lib.lua")}`, `names=${names.join(",")}`])
    return r.loaded ? (r.lacks ?? "").split(",").filter(Boolean) : null
  },
  cli: () => read(join(agentsDir(), "cli.lua")),
  actions: actionNames,
  hunkOpen: () => {
    const path = Bun.which("hunk-open")
    return path ? read(path) : null
  },
})
