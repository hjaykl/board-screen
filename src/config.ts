// The screen's settings: ~/.config/board-screen/config.json (or $BOARD_SCREEN_CONFIG).
//   teams           the channels that are teams: { channel, key, name }
//   profiles        how to start an agent: { agent: claude|pi, model?, effort? }, by name
//   defaultProfile  the one `A` picks first
//   repos           folder per repo name; an issue's label repo=<name> picks where its agent works
//   cwd             where an agent works when its issue names no repo
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Profile } from "./agents"
import type { Team } from "./model"

export type Config = { teams: Team[]; profiles: Record<string, Profile>; defaultProfile: string; repos: Record<string, string>; cwd: string }

const tilde = (p: string) => p.replace(/^~(?=\/|$)/, homedir())

export function loadConfig(): Config {
  const path = process.env.BOARD_SCREEN_CONFIG ?? join(homedir(), ".config/board-screen/config.json")
  if (!existsSync(path)) throw new Error(`no config at ${path} (README.md shows one)`)
  const c = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>
  if (!c.teams?.length) throw new Error(`${path} names no teams`)
  const profiles = c.profiles ?? { claude: { agent: "claude" } }
  const repos = Object.fromEntries(Object.entries(c.repos ?? {}).map(([k, v]) => [k, tilde(v)]))
  return { teams: c.teams, profiles, defaultProfile: c.defaultProfile ?? Object.keys(profiles)[0]!, repos, cwd: tilde(c.cwd ?? "~") }
}
