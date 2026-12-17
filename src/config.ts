// The screen's settings: ~/.config/board-screen/config.json (or $BOARD_SCREEN_CONFIG).
// Each setting is a line of Config, in name order, which says what it is in the file; readers of the
// nested ones (repos, log, linear) are below.
import {
  existsSync,
  readFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Profile } from "./agents"
import {
  BILLINGS,
  type Budgets,
} from "./cost"
import { notUnderTest } from "./guard"
import {
  HOOKS,
  type RepoHooks,
} from "./hooks"
import { LOG_CHANNEL } from "./log"
import {
  isMorning,
  MORNING_DEFAULT,
} from "./morning"
import { REPO_SETTINGS } from "./settings"
import {
  andList,
  type Team,
} from "./model"
import { defaultSlots } from "./slots"

/** The settings, as loadConfig gives them: one a line, in name order. */
export type Config = {
  /** What a branch in a project with pull requests on starts with (`jacob/`; none unless it says):
   *  src/model.ts branchName. */
  branchPrefix?: string
  /** A month's budget for each allowance agents spend (DEV-16807, src/cost.ts): { api, copilot }, the
   *  Claude API's in dollars and GitHub Copilot's in AI credits, each optional; Home says what's left. */
  budgets?: Budgets
  /** Where an agent works when its issue names no repo. */
  cwd: string
  /** The profile `A` picks first. */
  defaultProfile: string
  /** The hooks a repo's entry in `repos` names, by its folder (the repo's own .board scripts come first:
   *  src/hooks.ts). */
  hooks?: Record<string, RepoHooks>
  /** Keeps the Mac awake (caffeinate -i) while agents or reviewers are at work (DEV-16805,
   *  src/runner/awake.ts): off unless it says `true`. For a laptop's board: docs/work.md. */
  keepAwake?: boolean
  /** The profile that writes projects' updates (DEV-100, src/keeper.ts): `keeper` when there is one, else
   *  the reviewer's. */
  keeper: string
  /** The profile that says what's next, when asked (DEV-135, src/lead.ts): `lead` when there is one, else
   *  defaultProfile. */
  lead: string
  /** Turns Linear on (src/linear.ts, DEV-13108): { teams, projects }, a Linear team's key to the board
   *  team (and project) its issues land in, and a Linear project's name to a board project. None: nothing
   *  reads Linear. The key isn't here: it is in the keychain (docs/setup.md). */
  linear?: LinearConfig
  /** The daily log (src/log.ts): { channel, export }: the channel its days are threads in (`log` unless it
   *  says), and the folder the runner exports them to as Markdown each night (none unless it says; made,
   *  and made a git repo, when it isn't one). */
  log: LogConfig
  /** When each project's keeper writes its morning update (DEV-14017, src/morning.ts): a local time,
   *  `HH:MM`, 08:00 unless it says; `false` in the file turns it off, and it's left out. */
  morning?: string
  /** The folders of the repos whose entry in `repos` says `private: true`, a team's, where the board stays
   *  private (DEV-12806, src/leak.ts); by folder, as `hooks` is, so an issue with no repo label working in
   *  the same folder (`cwd`) is private too. */
  privateRepos?: string[]
  /** How to start an agent: { agent: claude|pi, model?, effort?, billing? }, by name; billing is api
   *  (unless it says) or subscription (src/cost.ts). */
  profiles: Record<string, Profile>
  /** How many agents may run at once in each repo whose entry says `agents` (DEV-16777), across all
   *  its projects and the issues in none, by folder, as `hooks` is: beside each project's own cap
   *  (src/starting.ts), so two projects on one repo don't add up. None: no cap but the projects'. */
  repoAgents?: Record<string, number>
  /** The project settings each repo's entry gives (`settings`, DEV-16777, src/settings.ts), by folder:
   *  what every project on it, and every issue working in it with no project, takes unless the project
   *  sets its own. */
  repoSettings?: Record<string, Record<string, string>>
  /** Each repo's folder, by name: in the file its folder, or { path, agents?, landed?, private?,
   *  settings?, worktreeSetup? } (src/hooks.ts). An issue's label repo=<name> picks where its agent works. */
  repos: Record<string, string>
  /** The profile that reviews (R): `reviewer` when there is one, else defaultProfile. */
  reviewer: string
  /** The channels that are teams: { channel, key, name }. */
  teams: Team[]
  /** How many heavy test runs the machine runs at once (src/slots.ts): about a third of the cores unless
   *  it says. */
  testSlots: number
}

/** Where Linear's issues land: by Linear team key, the board team's key and the project (if any);
 *  by Linear project name, the board project, which wins over the team's. */
export type LinearConfig = { teams: Record<string, { team: string; project?: string }>; projects: Record<string, string> }

/** The daily log's channel, and the folder its nightly export goes to (null: no export). */
export type LogConfig = { channel: string; export: string | null }

type RepoEntry = string | ({ path: string; agents?: unknown; private?: boolean; settings?: unknown } & RepoHooks)

const tilde = (p: string) => p.replace(/^~(?=\/|$)/, homedir())

/** The config's JSON, a parse error naming the file: the runner's heartbeat said only
 *  `SyntaxError: JSON Parse error: Unexpected identifier "broken"` (DEV-10160). */
function parse(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new Error(`${path} isn't valid JSON: ${(err as Error).message.replace(/^JSON Parse error: /, "")}`)
  }
}

const configPath = () => process.env.BOARD_SCREEN_CONFIG ?? notUnderTest(join(homedir(), ".config/board-screen/config.json"), "BOARD_SCREEN_CONFIG")

export function loadConfig(): Config {
  const path = configPath()
  if (!existsSync(path)) throw new Error(`no config at ${path} (README.md shows one)`)
  const c = parse(path) as Partial<Omit<Config, "repos" | "log" | "linear" | "budgets" | "morning">> & { repos?: Record<string, RepoEntry>; log?: Partial<LogConfig>; linear?: unknown; budgets?: unknown; morning?: unknown }
  if (!c.teams?.length) throw new Error(`${path} names no teams`)
  const profiles = c.profiles ?? { claude: { agent: "claude" } }
  const { repos, hooks, privateRepos, repoAgents, repoSettings } = readRepos(c.repos ?? {}, path)
  const defaultProfile = c.defaultProfile ?? Object.keys(profiles)[0]!
  const reviewer = c.reviewer ?? (profiles.reviewer ? "reviewer" : defaultProfile)
  if (!profiles[reviewer]) throw new Error(`${path}: reviewer names no profile (${reviewer})`)
  const keeper = c.keeper ?? (profiles.keeper ? "keeper" : reviewer)
  if (!profiles[keeper]) throw new Error(`${path}: keeper names no profile (${keeper})`)
  const lead = c.lead ?? (profiles.lead ? "lead" : defaultProfile)
  if (!profiles[lead]) throw new Error(`${path}: lead names no profile (${lead})`)
  if (c.branchPrefix !== undefined && (typeof c.branchPrefix !== "string" || /\s/.test(c.branchPrefix))) throw new Error(`${path}: branchPrefix isn't the start of a branch name`)
  // Read in this order, so a config with more than one fault always names the same one first.
  const cwd = tilde(c.cwd ?? "~")
  const log = readLog(c.log ?? {}, c.teams, path)
  const testSlots = readSlots(c.testSlots, path)
  const linear = c.linear !== undefined ? readLinear(c.linear, c.teams, path) : undefined
  if (c.keepAwake !== undefined && typeof c.keepAwake !== "boolean") throw new Error(`${path}: keepAwake isn't true or false`)
  readBilling(profiles, path)
  const budgets = c.budgets !== undefined ? readBudgets(c.budgets, path) : undefined
  const morning = readMorning(c.morning, path)
  // One setting a line, in name order; one that's unset and has no default is left out.
  return {
    ...(c.branchPrefix ? { branchPrefix: c.branchPrefix } : {}),
    ...(budgets ? { budgets } : {}),
    cwd,
    defaultProfile,
    hooks,
    ...(c.keepAwake ? { keepAwake: true } : {}),
    keeper,
    lead,
    ...(linear ? { linear } : {}),
    log,
    ...(morning ? { morning } : {}),
    ...(privateRepos.length ? { privateRepos } : {}),
    profiles,
    ...(Object.keys(repoAgents).length ? { repoAgents } : {}),
    ...(Object.keys(repoSettings).length ? { repoSettings } : {}),
    repos,
    reviewer,
    teams: c.teams,
    testSlots,
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)

/** The config's `linear`: each Linear team key (as Linear writes it, ENG) to a team of the config, by
 *  its key or channel, and a project name if it says; each Linear project name to a board project. */
export function readLinear(linear: unknown, teams: Team[], path = "the config"): LinearConfig {
  if (!isRecord(linear)) throw new Error(`${path}: linear isn't { teams, projects }`)
  const { teams: t = {}, projects: p = {} } = linear
  if (!isRecord(t)) throw new Error(`${path}: linear.teams isn't a map of Linear team keys`)
  if (!isRecord(p)) throw new Error(`${path}: linear.projects isn't a map of Linear project names`)
  const out: LinearConfig = { teams: {}, projects: {} }
  for (const [key, e] of Object.entries(t)) {
    if (!isRecord(e) || typeof e.team !== "string") throw new Error(`${path}: linear.teams.${key} names no team`)
    const team = teams.find((x) => x.key === e.team || x.channel === e.team)
    if (!team) throw new Error(`${path}: linear.teams.${key} names ${e.team}, which isn't one of its teams (${andList(teams.map((x) => x.key))})`)
    if (e.project !== undefined && (typeof e.project !== "string" || !e.project)) throw new Error(`${path}: linear.teams.${key}.project isn't a project's name`)
    out.teams[key.toUpperCase()] = { team: team.key, ...(e.project ? { project: e.project } : {}) }
  }
  for (const [name, project] of Object.entries(p)) {
    if (typeof project !== "string" || !project) throw new Error(`${path}: linear.projects.${name} isn't a project's name`)
    out.projects[name] = project
  }
  return out
}

/** Each profile's `billing`, api or subscription when it says: a typo would price a subscription's
 *  tokens as the API's, or leave the API's unpriced. */
export function readBilling(profiles: Record<string, Profile>, path = "the config") {
  for (const [name, p] of Object.entries(profiles)) {
    if (p.billing !== undefined && !BILLINGS.includes(p.billing)) throw new Error(`${path}: profiles.${name}.billing is api or subscription, not ${String(p.billing)}`)
  }
}

/** The config's `budgets`: { api, copilot }, each a number from 0 when it's there. */
export function readBudgets(b: unknown, path = "the config"): Budgets {
  if (!isRecord(b)) throw new Error(`${path}: budgets isn't { api, copilot }`)
  const out: Budgets = {}
  for (const [k, v] of Object.entries(b)) {
    if (k !== "api" && k !== "copilot") throw new Error(`${path}: budgets has api (dollars) and copilot (AI credits), not ${k}`)
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${path}: budgets.${k} isn't a number from 0`)
    out[k] = v
  }
  return out
}

/** The config's `morning`: a time of day, `HH:MM`, or false (none: off); unset, MORNING_DEFAULT. */
export function readMorning(m: unknown, path = "the config"): string | null {
  if (m === undefined || m === null) return MORNING_DEFAULT
  if (m === false) return null
  if (typeof m !== "string" || !isMorning(m)) throw new Error(`${path}: morning is a time of day ("08:00", from 00:00 to 23:59) or false, not ${JSON.stringify(m)}`)
  return m
}

/** The config's `testSlots`: a whole number from 1, else the default (about a third of the cores). */
export function readSlots(n: unknown, path = "the config"): number {
  if (n === undefined || n === null) return defaultSlots()
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error(`${path}: testSlots isn't a whole number from 1`)
  return n
}

/** How many test slots bin/test-slot has (DEV-13285): the config's `testSlots`, read alone, so a
 *  config that's broken elsewhere, or none (a new machine, another checkout's tests), still queues
 *  runs, at the default. */
export function testSlots(): number {
  try {
    return readSlots((parse(configPath()) as { testSlots?: unknown }).testSlots)
  } catch {
    return defaultSlots()
  }
}

/** The config's `log`. Its channel can't be a team's: the log's threads aren't issues. */
export function readLog(log: Partial<LogConfig>, teams: Team[], path = "the config"): LogConfig {
  const channel = log.channel ?? LOG_CHANNEL
  if (typeof channel !== "string" || !channel) throw new Error(`${path}: log.channel isn't a channel's name`)
  if (teams.some((t) => t.channel === channel)) throw new Error(`${path}: log.channel is ${channel}, a team's channel: the log needs one of its own`)
  if (log.export !== undefined && log.export !== null && (typeof log.export !== "string" || !log.export)) throw new Error(`${path}: log.export isn't a folder`)
  return { channel, export: log.export ? tilde(log.export) : null }
}

/** Where an issue's agent works: its repo=<name> label's folder, else the config's cwd. The cwd is
 *  for an issue that names no repo: one naming a repo the config hasn't, or whose folder is gone, is
 *  refused a start (repoProblem), not sent to the cwd. */
export const cwdFor = (config: Pick<Config, "repos" | "cwd">, repo: string | null) => (repo && config.repos[repo]) || config.cwd

/** Why an issue whose label names `repo` can't work there, for its thread; null when it can, or
 *  names none. Without this a typo in the label started its agent in the config's cwd (~/Dev, the
 *  parent of every repo), and a repo whose folder had moved started it in the home folder, at
 *  Claude Code's "trust this folder" (DEV-9967). */
export function repoProblem(config: Pick<Config, "repos">, repo: string | null, exists: (path: string) => boolean = existsSync): string | null {
  if (!repo) return null
  const path = config.repos[repo]
  const names = Object.keys(config.repos).sort()
  if (!path) return `the config has no repo \`${repo}\`: ${names.length ? `it has ${andList(names)}` : "it names none"}`
  if (!exists(path)) return `repo \`${repo}\` is \`${untilde(path)}\` in the config, and that folder doesn't exist`
  return null
}

const untilde = (p: string) => (p === homedir() || p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p)

/** The config's repos: a folder each, the hooks an entry names (by folder), the folders of those
 *  whose entry says `private: true` (DEV-12806), and each one's `agents` cap and `settings` (DEV-16777),
 *  by folder. */
export function readRepos(entries: Record<string, RepoEntry>, path = "the config") {
  const repos: Record<string, string> = {}
  const hooks: Record<string, RepoHooks> = {}
  const privateRepos: string[] = []
  const repoAgents: Record<string, number> = {}
  const repoSettings: Record<string, Record<string, string>> = {}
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
    // a typo here would leave a team's repo unchecked, so anything but true or false is refused
    if (e.private !== undefined && typeof e.private !== "boolean") throw new Error(`${path}: repos.${name}.private is neither true nor false`)
    if (e.private) privateRepos.push(repos[name])
    // a cap that read as none would let the spend it is there to stop, so a bad one is refused
    if (e.agents !== undefined && (typeof e.agents !== "number" || !Number.isInteger(e.agents) || e.agents < 1)) throw new Error(`${path}: repos.${name}.agents isn't a whole number from 1`)
    if (e.agents !== undefined) repoAgents[repos[name]] = e.agents as number
    const settings = e.settings === undefined ? null : readSettings(e.settings, `${path}: repos.${name}.settings`)
    if (settings && Object.keys(settings).length) repoSettings[repos[name]] = settings
  }
  return { repos, hooks, privateRepos, repoAgents, repoSettings }
}

/** A repo's `settings`: project settings by their labels' names (REPO_SETTINGS), each a string as a
 *  label would be, or a number or true/false written plainly (`"review.rounds": 2`). A name it doesn't
 *  know is refused, as a typo (`tests`) would leave the repo's tests unset without a word. */
function readSettings(settings: unknown, where: string): Record<string, string> {
  if (!isRecord(settings)) throw new Error(`${where} isn't a map of project settings`)
  const out: Record<string, string> = {}
  for (const [key, v] of Object.entries(settings)) {
    if (key === "agents") throw new Error(`${where}.agents: a repo's cap goes on its entry (agents), not in its settings`)
    if (!REPO_SETTINGS.includes(key)) throw new Error(`${where}.${key} isn't a project setting: it takes ${andList([...REPO_SETTINGS])}`)
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new Error(`${where}.${key} isn't a value`)
    out[key] = String(v)
  }
  return out
}
