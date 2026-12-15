// bin/board-setup: src/setup.ts on this machine, with its real checks and its real server.
//   board-setup [--port <n>] [--me <name>]
// The port and the owner are for settings it writes; settings already there keep theirs.

import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  dotfilesProbe,
  missingFromDotfiles,
} from "./dotfiles"
import {
  defaultOptions,
  nodeProblem,
  setup,
} from "./setup"

const HERE = new URL("..", import.meta.url).pathname

/** What's missing of what board-screen needs and setup can't install, each with what to do. */
async function missing(): Promise<string[]> {
  const out: string[] = []
  const on = (cmd: string) => Bun.which(cmd) !== null
  const node = on("node") ? Bun.spawnSync(["node", "--version"]) : null
  const problem = nodeProblem(node?.exitCode === 0 ? node.stdout.toString() : null)
  if (problem) out.push(problem)
  if (!on("git")) out.push("git")
  if (!on("rex")) out.push("Rex (its `rex` CLI on the PATH): agents run in its tabs")
  const agents = process.env.BOARD_REX_AGENTS || join(homedir(), ".config/rex/agents")
  if (!existsSync(join(agents, "lib.lua"))) out.push(`the dotfiles' Rex agent library (${agents}/lib.lua): install the dotfiles (github.com/hjaykl/dotfiles)`)
  else if (on("rex")) {
    try {
      for (const m of await missingFromDotfiles(dotfilesProbe())) out.push(`${m} (the dotfiles' agent library: update the dotfiles)`)
    } catch {
      out.push("Rex's server didn't answer, so its agent_spawn action and lib.lua weren't checked: open Rex, then run setup again")
    }
  }
  if (!on("hunk-open")) out.push("hunk-open (from the dotfiles' ~/.bin): `gd` shows a diff with it")
  if (!on("gh")) out.push("gh, GitHub's CLI (brew install gh, then gh auth login)")
  else if (Bun.spawnSync(["gh", "auth", "status"]).exitCode !== 0) out.push("gh isn't logged in: gh auth login")
  if (!on("claude")) out.push("claude, Claude Code's CLI: the agents")
  return [...new Set(out)]
}

function args(argv: string[]) {
  const o = defaultOptions()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const v = argv[++i]
    if (a === "--port" && v && /^\d+$/.test(v)) o.port = Number(v)
    else if (a === "--me" && v && /^[A-Za-z][\w-]*$/.test(v)) o.me = v
    else {
      console.error("usage: board-setup [--port <n>] [--me <name>]")
      process.exit(2)
    }
  }
  return o
}

const o = args(process.argv.slice(2))
try {
  const r = await setup(o, {
    missing,
    startServer: async () => {
      const p = Bun.spawn([join(HERE, "bin/board-server"), "start", "--quiet"], { env: { ...process.env, VB_SETTINGS: o.settings }, stdout: "inherit", stderr: "inherit" })
      if ((await p.exited) !== 0) throw new Error("the board server didn't start (above)")
    },
    log: (line) => console.log(line),
  })
  process.exit(r.ok ? 0 : 1)
} catch (err) {
  console.error(`board-setup: ${(err as Error).message}`)
  process.exit(1)
}
