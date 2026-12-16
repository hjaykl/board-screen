// bin/board-setup (DEV-12709): a new machine to a working board, once, and harmless to run again. It
// names what's missing that it can't install (Node, Rex, the dotfiles' agent library, gh, claude),
// writes the config and the vb settings when there are none, makes the callers' secrets, starts this
// machine's board server, puts a first project in each team's channel, and reads the board the way
// the screen does. Anything already there is kept: a config, settings, a secret, a project.
//
// It makes a board only where the settings say this machine keeps one (`board_server`). Settings that
// name another board (the lab's, on Jacob's own machine) are left alone, and so is that board.

import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import {
  dirname,
  join,
} from "node:path"
import { board } from "@vercel/board"
import { notUnderTest } from "./guard"
import {
  KIND,
  KINDS,
  PROJECT,
} from "./labels"
import type { Team } from "./model"
import {
  ensureCallers,
  readCallers,
} from "./server/callers"
import {
  localAddress,
  readSettings,
  type Settings,
} from "./server/settings"
import { Store } from "./store"

const HERE = new URL("..", import.meta.url).pathname

/** The config a new machine starts with: one team, the profiles, and no repos yet (docs/setup.md
 *  says how to add one). The reviewer is another model than the workers', for a second opinion. */
export const CONFIG_TEMPLATE = {
  teams: [{ channel: "dev", key: "DEV", name: "Dev" }],
  profiles: { claude: { agent: "claude" }, opus: { agent: "claude", model: "opus" }, reviewer: { agent: "claude", model: "claude-fable-5-2" } },
  defaultProfile: "claude",
  reviewer: "reviewer",
  repos: {},
  cwd: "~/Dev",
}

/** The oldest Node `vb` runs on (@vercel/board's `engines`): the dotfiles' vb-as runs it. */
const NODE_MIN = [22, 18] as const

/** What's wrong with this machine's Node, given what `node --version` printed (null: no node on the
 *  PATH), or null when it will do. Without this an old or missing Node shows up only when vb-as
 *  fails (DEV-12867). */
export function nodeProblem(version: string | null): string | null {
  const want = `Node ${NODE_MIN.join(".")} or later (nvm, or brew install node): vb, which vb-as runs, needs it`
  if (version === null) return want
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return `${want}; \`node --version\` said ${JSON.stringify(version.trim())}`
  const [major, minor] = [Number(m[1]), Number(m[2])]
  const ok = major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1])
  return ok ? null : `${want}; this is ${version.trim()}`
}

/** The first project each team's channel gets, when it has none. */
export const FIRST_PROJECT = { name: "Setup", slug: "setup", body: "The first project, made by bin/board-setup. Rename it, or make others beside it." }

export type SetupOptions = {
  /** The config file (BOARD_SCREEN_CONFIG). */
  config: string
  /** The vb settings file (VB_SETTINGS). */
  settings: string
  /** Where a new board is kept (BOARD_SERVER_DIR). */
  data: string
  /** The port a new board listens on. */
  port: number
  /** The board's owner, the screen's and the runner's caller. */
  me: string
}

/** What setup reaches outside its files, swappable in tests (no Rex, no real server). */
export type SetupDeps = {
  /** What's missing of what it needs and can't install, each with what to do. */
  missing: () => Promise<string[]>
  /** Starts this machine's board server (bin/board-server start), or throws why not. */
  startServer: () => Promise<void>
  log: (line: string) => void
}

export type SetupResult = {
  callers: string[]
  issues: number
  missing: string[]
  ok: boolean
  projects: string[]
  wrote: string[]
}

/** Defaults: the folders a real machine uses; each one a test reaches throws (src/guard.ts). */
export const defaultOptions = (): SetupOptions => ({
  config: process.env.BOARD_SCREEN_CONFIG || notUnderTest(join(homedir(), ".config/board-screen/config.json"), "BOARD_SCREEN_CONFIG"),
  settings: process.env.VB_SETTINGS || notUnderTest(join(homedir(), ".config/vb/settings"), "VB_SETTINGS"),
  data: process.env.BOARD_SERVER_DIR || notUnderTest(join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "board-screen/board"), "BOARD_SERVER_DIR"),
  port: 4180,
  me: "jacob",
})

const write = (path: string, text: string, mode?: number) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, mode ? { mode } : {})
}

/** The settings a new machine's board gets. No secret: those go in callers.env, beside it. `vb` is
 *  this repo's own copy of @vercel/board's CLI, which the dotfiles' vb-as runs (`vb-as jacob label …`). */
export const settingsText = (o: SetupOptions) => {
  const home = (p: string) => (p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p)
  return [
    "# This machine's board: its own, kept by bin/board-server (board-screen's docs/setup.md).",
    "# No secrets here: those are in callers.env, beside this file.",
    `board_url=http://127.0.0.1:${o.port}/api/board`,
    `me=${o.me}`,
    "worker=agent",
    `vb=${home(join(HERE, "node_modules/.bin/vb"))}`,
    `callers_file=${home(join(dirname(o.settings), "callers.env"))}`,
    `board_server=${home(o.data)}`,
    "",
  ].join("\n")
}

export async function setup(o: SetupOptions, deps: SetupDeps): Promise<SetupResult> {
  const { log } = deps
  const res: SetupResult = { missing: [], wrote: [], callers: [], projects: [], issues: 0, ok: false }

  res.missing = await deps.missing()
  for (const m of res.missing) log(`✕ missing: ${m}`)
  if (!res.missing.length) log("✓ Node, Rex, the dotfiles' agent library, gh and claude are all here")

  if (existsSync(o.config)) log(`✓ config kept: ${o.config}`)
  else {
    write(o.config, `${JSON.stringify(CONFIG_TEMPLATE, null, 2)}\n`)
    res.wrote.push(o.config)
    log(`✓ config written: ${o.config} (add your repos to \`repos\`)`)
  }

  if (!existsSync(o.settings)) {
    write(o.settings, settingsText(o))
    res.wrote.push(o.settings)
    log(`✓ settings written: ${o.settings}`)
  }
  const s = readSettings(o.settings)!
  const why = notLocal(s, o.settings)
  if (why) {
    log(`✕ ${why}`)
    return res
  }
  if (!res.wrote.includes(o.settings)) log(`✓ settings kept: ${o.settings}`)

  res.callers = ensureCallers(s.callers, [s.me!, ...(s.worker ? [s.worker] : [])])
  log(res.callers.length ? `✓ secrets made for ${res.callers.join(", ")} in ${s.callers} (not shown)` : `✓ callers kept: ${s.callers}`)

  await deps.startServer()
  log(`✓ the board answers at ${s.url}, kept in ${s.server}`)

  const env = { BOARD_URL: s.url!, BOARD_TOKEN: readCallers(s.callers).get(s.me!)!, BOARD_CALLER: s.me! }
  const was = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env) // as bin/board-screen sets them: the board's handle and the Store read them
  try {
    const teams = (JSON.parse(await Bun.file(o.config).text()) as { teams?: Team[] }).teams ?? []
    if (!teams.length) throw new Error(`${o.config} names no teams`)
    res.projects = await firstProjects(teams, log)
    const store = new Store(teams)
    try {
      await store.load()
      res.issues = store.issues().length
      log(`✓ the screen reads the board: ${teams.map((t) => t.channel).join(", ")}, ${store.projects().length} project(s), ${res.issues} issue(s)`)
    } finally {
      store.stop()
    }
  } finally {
    for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
  res.ok = !res.missing.length
  log(res.ok ? "Done: bin/board-screen opens it." : "The board is ready; install what's missing above, then run bin/board-setup again to check.")
  return res
}

/** Why setup won't make a board under these settings, or null: they must keep the board here, at an
 *  address on this machine, as a caller. */
function notLocal(s: Settings, path: string): string | null {
  if (!s.server) return `${path} names the board at ${s.url ?? "(none)"}, kept elsewhere (no board_server line): setup leaves it and makes no board`
  if (!s.url || !localAddress(s.url)) return `${path}'s board_url (${s.url ?? "none"}) isn't http://127.0.0.1:<port>/…, where a local board listens`
  if (!s.me) return `${path} names no \`me\`, the board's owner`
  return null
}

/** Puts FIRST_PROJECT in each team's channel that has no project, which also makes the channel. Its
 *  post carries an idempotency key, so a setup cut off and run again posts it once. The names it made. */
async function firstProjects(teams: Team[], log: (line: string) => void): Promise<string[]> {
  const team = board()
  const made: string[] = []
  for (const t of teams) {
    const { threads } = await team.threads({ channel: t.channel, label: { [KIND]: KINDS.project }, limit: 1 })
    if (threads.length) {
      log(`✓ ${t.channel} has its projects`)
      continue
    }
    const p = FIRST_PROJECT
    await team.post(t.channel, { text: `${p.name}\n\n${p.body}`, labels: { [KIND]: KINDS.project, [PROJECT]: p.slug }, id: `board-setup:${t.channel}:${p.slug}` })
    made.push(`${t.channel}/${p.slug}`)
    log(`✓ ${t.channel}: made the channel's first project, ${p.name}`)
  }
  return made
}
