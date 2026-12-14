// The screen's settings: ~/.config/board-screen/config.json (or $BOARD_SCREEN_CONFIG).
//   teams           the channels that are teams: { channel, key, name }
//   profiles        how to start an agent: { agent: claude|pi, model?, effort? }, by name
//   defaultProfile  the one `A` picks first
//   reviewer        the profile that reviews (R): `reviewer` when there is one, else defaultProfile
//   repos           per repo name, its folder, or { path, worktreeSetup } (src/hooks.ts); an
//                   issue's label repo=<name> picks where its agent works
//   cwd             where an agent works when its issue names no repo
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Profile } from "./agents"
import { notUnderTest } from "./guard"
import { HOOKS, type RepoHooks } from "./hooks"
import type { Team } from "./model"

/** `repos`: each repo's folder, by name. `hooks`: the hooks a repo's config entry names, by its
 *  folder (the repo's own .board scripts come first: src/hooks.ts). */
export type Config = { teams: Team[]; profiles: Record<string, Profile>; defaultProfile: string; reviewer: string; repos: Record<string, string>; hooks?: Record<string, RepoHooks>; cwd: string }

type RepoEntry = string | ({ path: string } & RepoHooks)

const tilde = (p: string) => p.replace(/^~(?=\/|$)/, homedir())

export function loadConfig(): Config {
  const path = process.env.BOARD_SCREEN_CONFIG ?? notUnderTest(join(homedir(), ".config/board-screen/config.json"), "BOARD_SCREEN_CONFIG")
  if (!existsSync(path)) throw new Error(`no config at ${path} (README.md shows one)`)
  const c = JSON.parse(readFileSync(path, "utf8")) as Partial<Omit<Config, "repos">> & { repos?: Record<string, RepoEntry> }
  if (!c.teams?.length) throw new Error(`${path} names no teams`)
  const profiles = c.profiles ?? { claude: { agent: "claude" } }
  const { repos, hooks } = readRepos(c.repos ?? {}, path)
  const defaultProfile = c.defaultProfile ?? Object.keys(profiles)[0]!
  const reviewer = c.reviewer ?? (profiles.reviewer ? "reviewer" : defaultProfile)
  if (!profiles[reviewer]) throw new Error(`${path}: reviewer names no profile (${reviewer})`)
  return { teams: c.teams, profiles, defaultProfile, reviewer, repos, hooks, cwd: tilde(c.cwd ?? "~") }
}

/** Where an issue's agent works: its repo=<name> label's folder, else the config's cwd. */
export const cwdFor = (config: Pick<Config, "repos" | "cwd">, repo: string | null) => (repo && config.repos[repo]) || config.cwd

/** The config's repos: a folder each, and the hooks an entry names (by folder). */
export function readRepos(entries: Record<string, RepoEntry>, path = "the config") {
  const repos: Record<string, string> = {}
  const hooks: Record<string, RepoHooks> = {}
  const keys = Object.values(HOOKS).map((h) => h.key)
  for (const [name, e] of Object.entries(entries)) {
    if (typeof e === "string") {
      repos[name] = tilde(e)
      continue
    }
    if (typeof e?.path !== "string") throw new Error(`${path}: repos.${name} names no path`)
    repos[name] = tilde(e.path)
    const h = Object.fromEntries(keys.filter((k) => typeof e[k] === "string").map((k) => [k, e[k]]))
    if (Object.keys(h).length) hooks[repos[name]] = h
  }
  return { repos, hooks }
}
