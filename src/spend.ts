// Where an issue's agents' transcripts are, and what they came to (DEV-16807). An issue's worker and
// its reviewers all run in its worktree (~/Dev/.worktrees/<repo>/<branch>), and Claude Code and pi each
// keep a folder of transcripts per working folder, which stays when the worktree goes. So an issue's
// transcripts are that folder's: no label has to remember a reviewer's session, and issues done before
// this was written count too. A session whose brief starts as a reviewer's (src/review.ts reviewBrief)
// is a review; any other there is its worker's (a re-assigned one starts a new session). A project's
// keeper runs in the repo itself, among Jacob's own sessions, so its are told by its brief
// (src/keeper.ts keeperBrief), which names the project.
//
// Reading goes through src/usage.ts, which keeps what it read, so only what a transcript gained since
// is read again.

import {
  existsSync,
  readdirSync,
} from "node:fs"
import { homedir } from "node:os"
import {
  basename,
  join,
} from "node:path"
import {
  type Config,
  cwdFor,
} from "./config"
import {
  addDaily,
  type Billing,
  type Daily,
  dailyOf,
  fold,
  type IssueSpend,
  noSpend,
  type Spend,
} from "./cost"
import { notUnderTest } from "./guard"
import {
  BRANCH,
  REVIEWER,
} from "./labels"
import {
  type Issue,
  repoOf,
} from "./model"
import type { Store } from "./store"
import {
  fileUsage,
  saveUsage,
} from "./usage"
import {
  ROOT,
  slug,
} from "./worktrees"

const claudeRoot = () => process.env.BOARD_CLAUDE_PROJECTS ?? notUnderTest(join(homedir(), ".claude/projects"), "BOARD_CLAUDE_PROJECTS")
const piRoot = () => process.env.BOARD_PI_SESSIONS ?? notUnderTest(join(homedir(), ".pi/agent/sessions"), "BOARD_PI_SESSIONS")

/** The folder Claude Code keeps a working folder's transcripts in: its path with every character but a
 *  letter or digit as `-` (`_` too: DEV-16807 review 1, seen from Claude Code 2.1.350). */
export const claudeFolder = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-")
/** pi's: its path with `/` as `-`, between `--`. */
export const piFolder = (cwd: string) => `--${cwd.replace(/^\/+|\/+$/g, "").replace(/\//g, "-")}--`

const jsonl = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)) : [])

/** The sessions of every agent that ran in `cwd`, each as its files: a Claude Code transcript and its
 *  subagents' (`<id>/subagents/*.jsonl`), or a pi session. */
export function sessionsIn(cwd: string): string[][] {
  const claude = join(claudeRoot(), claudeFolder(cwd))
  const out = jsonl(claude).map((f) => [f, ...jsonl(join(claude, basename(f, ".jsonl"), "subagents"))])
  for (const f of jsonl(join(piRoot(), piFolder(cwd)))) out.push([f])
  return out
}

/** How a reviewer's brief starts, and a keeper's (src/review.ts, src/keeper.ts): test/spend.test.ts
 *  fails when either brief stops starting so. */
export const REVIEW_BRIEF = "You're reviewing"
export const KEEPER_BRIEF = "You're the project keeper for "

/** What some sessions spent: by day (their replies with no usage included), and how many sessions. */
export type Part = { daily: Daily; sessions: number }
const noPart = (): Part => ({ daily: new Map(), sessions: 0 })
function addPart(a: Part, b: Part): Part {
  addDaily(a.daily, b.daily)
  a.sessions += b.sessions
  return a
}

/** A part as one spend, its sessions and bare replies included. */
export function whole(p: Part): Spend {
  return { ...(fold(p.daily).get("") ?? noSpend()), sessions: p.sessions }
}

/** One session, its subagents' included, on the days `day` keeps: none when it has no file, or, with
 *  `day`, nothing on those days. */
function session(files: string[], billing: Billing, day?: (d: string) => boolean): { first: string; part: Part } | null {
  const main = files[0]!
  const u = fileUsage(main)
  if (!u) return null
  const part = noPart()
  for (const f of files) {
    const x = f === main ? u : fileUsage(f)
    if (!x) continue
    addDaily(part.daily, dailyOf(x, billing, day))
  }
  if (day && !part.daily.size) return null
  part.sessions = 1
  return { first: u.first, part }
}

/** What of the config this reads: the profiles (their billing), the reviewer's and keeper's profiles
 *  (`api` without them), and where agents work. */
export type SpendConfig = Pick<Config, "profiles" | "repos" | "cwd"> & Partial<Pick<Config, "reviewer" | "keeper">>

/** Where an issue's agents ran and how each is paid for: its worktree (none before it has a branch),
 *  its worker's profile's billing and its reviewer's. */
export type IssuePlace = { folder: string | null; worker: Billing; reviewer: Billing }

/** An issue's place, from its labels and the config. */
export function placeOf(store: Store, config: SpendConfig, issue: Issue, byId: Map<string, Issue>): IssuePlace {
  const branch = store.labelOf(issue.id, BRANCH)
  const repo = repoOf(issue, byId)
  const billing = (profile: string | null | undefined): Billing => (profile && config.profiles[profile]?.billing) || "api"
  return {
    folder: branch ? join(ROOT, basename(cwdFor(config, repo)), slug(branch)) : null,
    worker: billing(issue.agent),
    reviewer: billing(store.labelOf(issue.id, REVIEWER) ?? config.reviewer),
  }
}

/** What an issue's agents spent, on the days `day` keeps: its worker's sessions and its reviewers'. */
export function issueParts(place: IssuePlace, day?: (d: string) => boolean): { worker: Part; reviewer: Part } {
  const out = { worker: noPart(), reviewer: noPart() }
  if (!place.folder) return out
  for (const files of sessionsIn(place.folder)) {
    const review = fileUsage(files[0]!)?.first.startsWith(REVIEW_BRIEF) ?? false
    const s = session(files, review ? place.reviewer : place.worker, day)
    if (s) addPart(review ? out.reviewer : out.worker, s.part)
  }
  return out
}

/** An issue's spend, whole: the thread's header and its Done line. */
export function issueSpend(place: IssuePlace, day?: (d: string) => boolean): IssueSpend {
  const p = issueParts(place, day)
  return { worker: whole(p.worker), reviewer: whole(p.reviewer) }
}

/** What projects' keepers spent, by project slug, on the days `day` keeps: their sessions in the
 *  config's repos and its cwd, where a keeper runs (src/runner/keeper.ts folderOf). */
export function keeperParts(config: SpendConfig, day?: (d: string) => boolean): Map<string, Part> {
  const billing: Billing = (config.keeper && config.profiles[config.keeper]?.billing) || "api"
  const out = new Map<string, Part>()
  for (const folder of new Set([...Object.values(config.repos), config.cwd])) {
    for (const files of sessionsIn(folder)) {
      const first = fileUsage(files[0]!)?.first ?? ""
      const project = first.startsWith(KEEPER_BRIEF) ? /\(project ([^)\s]+)\)/.exec(first)?.[1] : undefined
      if (!project) continue
      const s = session(files, billing, day)
      if (s) out.set(project, addPart(out.get(project) ?? noPart(), s.part))
    }
  }
  return out
}

/** The days of `now`'s month so far. */
export const thisMonth = (now = new Date()) => {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
  return (d: string) => d.startsWith(month)
}

/** What each issue's agents spent on the days `day` keeps, an issue whose worktree another has already
 *  counted left out, and each project's keeper. What was read is kept in the state folder for the next
 *  look. */
export function boardParts(store: Store, config: SpendConfig, day?: (d: string) => boolean): { issues: { issue: Issue; worker: Part; reviewer: Part }[]; keepers: Map<string, Part> } {
  const all = store.issues()
  const byId = new Map(all.map((i) => [i.id, i]))
  const seen = new Set<string>()
  const issues: { issue: Issue; worker: Part; reviewer: Part }[] = []
  for (const issue of all) {
    const place = placeOf(store, config, issue, byId)
    if (!place.folder || seen.has(place.folder)) continue
    seen.add(place.folder)
    const p = issueParts(place, day)
    if (p.worker.sessions + p.reviewer.sessions) issues.push({ issue, ...p })
  }
  const keepers = keeperParts(config, day)
  saveUsage()
  return { issues, keepers }
}

/** Everything the board's agents spent on the days `day` keeps, as one: Home's month so far. */
export function boardSpend(store: Store, config: SpendConfig, day: (d: string) => boolean): Spend {
  const b = boardParts(store, config, day)
  const all = noPart()
  for (const i of b.issues) addPart(addPart(all, i.worker), i.reviewer)
  for (const k of b.keepers.values()) addPart(all, k)
  return whole(all)
}
