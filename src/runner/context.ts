// What the runner's concerns share (DEV-10480): the store, the config, Rex (RunnerDeps), the agents
// the last look listed, the work in flight, and the runner's error and log. src/runner.ts holds one
// and passes it to each concern (src/runner/*.ts), which are functions of it; nothing else is shared
// between them. The work in flight is only in memory, and none of it is the only record of anything:
// it says what this runner is doing now (a landing, a start, a reply being posted), so it doesn't do
// it twice at once, and is idle when it's all empty (src/update.ts).
//
// The writes and lookups here are the ones more than one concern makes.

import { realpathSync } from "node:fs"
import { join } from "node:path"
import { keepsApproval } from "../approval"
import {
  type AgentRow,
  answer,
  closeTab,
  focusBlock,
  foreground,
  listAgents,
  paneExists,
  resume,
  spawn,
  transcriptAt,
  typeInto,
} from "../agents"
import { stayAwake } from "../awake"
import { pinnedLink } from "../checkout"
import {
  type Config,
  cwdFor,
  repoProblem,
} from "../config"
import {
  deliver,
  type Prompt,
  readPrompts,
} from "../deliver"
import {
  dotfilesProbe,
  missingFromDotfiles,
} from "../dotfiles"
import {
  GitHub,
  type Pr,
  type Repo,
} from "../github"
import {
  type LeakRules,
  leakRules,
  type Private,
} from "../leak"
import { Linear } from "../linear"
import {
  type Issue,
  repoOf,
  type Status,
} from "../model"
import {
  type Request,
  stateDir,
} from "../requests"
import {
  roundsOf,
  type Stages,
  stagesOf,
} from "../review"
import type { Opened } from "./messages"
import type { Owed } from "./needs"
import type { Awaiting } from "./outage"
import { RETRY } from "../outage"
import { passedEnv } from "../start"
import {
  issueCommand,
  type RepoRefused,
  repoRefusedText,
} from "../starting"
import { settingsReader } from "../settings"
import type { Store } from "../store"
import {
  forGood,
  persist,
  WAITS,
  whyOf,
} from "../writes"
import * as worktrees from "../worktrees"
import {
  APPROVAL,
  APPROVED,
  APPROVED_AT,
  AUTHOR,
  KIND,
  KINDS,
  type Label,
  LINEAR,
  REPO,
  REVIEW,
  REVIEW_ROUNDS,
  REX_BLOCK,
  STATUS,
  WAITING,
  WAITING_AT,
  WAITINGS,
} from "../labels"

/** Everything the runner asks Rex, GitHub and Linear, and its own pane, swappable in tests (which pass
 *  fakes here rather than mocking src/agents.ts for the whole test process): one a line, in name order. */
export type RunnerDeps = {
  /** A pane's last finished reply. */
  answer: (block: string) => Promise<string>
  /** How long to wait before each further try of a board that couldn't be read at the start (DEV-18137). */
  boardWaits: readonly number[]
  /** Closes an agent's tab. */
  closeTab: (block: string, hint?: string) => Promise<boolean>
  /** Jacob's message, sent to the agent and checked to have arrived (throws Undelivered when not). */
  deliver: (row: AgentRow, text: string, o?: { check?: boolean }) => Promise<void>
  /** What the runner calls in the dotfiles and they lack (src/dotfiles.ts); throws when Rex can't say. */
  dotfiles: () => Promise<string[]>
  /** Brings a pane into view. */
  focusBlock: (block: string) => Promise<boolean>
  /** What runs in front in a pane: null when it's gone. */
  foreground: typeof foreground
  /** GitHub, through gh (src/github.ts, DEV-12611): tests pass one over a fake gh. */
  github: GitHub
  /** Linear, read only (src/linear.ts, DEV-13108): tests pass one over a fake fetch. Called only when
   *  the config has a `linear` entry (linearOn). */
  linear: Linear
  listAgents: () => Promise<AgentRow[]>
  /** Whether it still holds the lock: one that lost it (a new version took over and then lost its
   *  trial) stops. None in tests. */
  ownsLock?: () => boolean
  /** Its own pane ($REX_BLOCK), whose closing stops it; null when it runs outside Rex. */
  pane: string | null
  paneExists: (block: string) => Promise<boolean>
  /** The messages a person sent the agent, from its transcript (null when it can't be read): which
   *  opened a turn, the lead's or not (DEV-14988). */
  prompts: (row: AgentRow) => Prompt[] | null
  /** Resurrects an agent (DEV-96): a new tab running a resume line. */
  resume: typeof resume
  /** When an agent's transcript was last written (ms), null when it can't be found: whether a long
   *  turn is still making progress (DEV-15691). */
  transcriptAt: (row: AgentRow) => number | null
  /** Opens a new agent's tab, a worker's or a reviewer's. */
  spawn: typeof spawn
  /** Holds the Mac awake (caffeinate), giving what lets go; throws when it can't (DEV-16805). Called
   *  only when the config's keepAwake is on. */
  stayAwake: () => () => void
  /** Types a line into an open pane: false when it's gone. */
  typeInto: (block: string, text: string) => Promise<boolean>
  /** How long to wait before each further try of a write the board couldn't take just then. */
  waits: readonly number[]
}

/** The real ones, with `deps` in place of theirs. */
export const defaultDeps = (deps: Partial<RunnerDeps>): RunnerDeps => ({
  answer,
  boardWaits: RETRY,
  closeTab,
  deliver,
  dotfiles: () => missingFromDotfiles(dotfilesProbe()),
  focusBlock,
  foreground,
  github: deps.github ?? new GitHub(),
  linear: deps.linear ?? new Linear(),
  listAgents,
  pane: null,
  paneExists,
  prompts: readPrompts,
  resume,
  spawn,
  stayAwake,
  transcriptAt,
  typeInto,
  waits: WAITS,
  ...deps, // last, whatever its name: these win
})

/** The settings the runner reads, and those it can do without (a test's runner names few). */
export type RunnerConfig = Pick<
  Config,
  | "cwd"
  | "hooks"
  | "profiles"
  | "repos"
  | "reviewer"
> &
  Partial<
    Pick<
      Config,
      | "branchPrefix"
      | "defaultProfile"
      | "keepAwake"
      | "keeper"
      | "lead"
      | "linear"
      | "log"
      | "morning"
      | "privateRepos"
      | "repoAgents"
      | "repoSettings"
      | "testSlots"
    >
  >

/** Whether the config turns Linear on: without its `linear` entry nothing reads Linear. */
export const linearOn = (config: RunnerConfig) => config.linear !== undefined

// What agents are told to run to hand off: by the link to the runner's own checkout when it runs from
// there (DEV-1071), so a brief stays right after the runner moves to a new version. A runner with a
// state folder of its own ($BOARD_SCREEN_STATE) puts its overrides in the command: an agent's pane
// doesn't have them, and its `issue ready` went to the default folder's runner instead (DEV-1258).
export const ISSUE_CLI = (() => {
  const here = new URL("../..", import.meta.url).pathname
  const cli = (() => {
    try {
      const link = pinnedLink(stateDir())
      if (realpathSync(here).startsWith(realpathSync(join(stateDir(), "runner")))) return join(link, "bin/issue")
    } catch {}
    return join(here, "bin/issue")
  })()
  return issueCommand(cli, passedEnv())
})()

/** The labels that say an issue waits for Jacob, since `at`; WAITING_LABELS names them, to unset. */
export const waitsForYou = (at = new Date().toISOString()) => ({ [WAITING]: WAITINGS.you, [WAITING_AT]: at })
/** The labels that say an issue's agent ended its turn waiting on an unfinished issue it needs, since
 *  `at`: not Jacob's move; the agent is told when that lands (src/runner/needs.ts, DEV-14988). */
export const waitsOnNeeds = (at = new Date().toISOString()) => ({ [WAITING]: WAITINGS.needs, [WAITING_AT]: at })
/** The labels of an issue in Jacob's review, waiting for him. */
export const yourReview = (at?: string) => ({ [REVIEW]: "you", [STATUS]: "review", ...waitsForYou(at) })
/** What a thread says of a write the board will never take, as a sentence of its own. */
export const refusal = (err: unknown) => `the board refused it (${whyOf(err).replace(/\.$/, "")}).`
/** What Jacob asked for, for a thread that says it couldn't be done. */
export const ASKED_TO: Partial<Record<Request["kind"], string>> = {
  approve: "approve",
  assign: "start an agent on",
  clearUp: "clear up after",
  command: "send the command on",
  openPr: "open the pull request of",
  prReady: "mark ready the pull request of",
  resurrect: "bring back the agent of",
  review: "start a review of",
  send: "send your message on",
}
/** An issue's status once its agent runs: In Progress, unless it was further on. */
export const onceStarted = (s: Status): Status => (s === "todo" || s === "backlog" ? "progress" : s)

export class Ctx {
  /** The agents' panes the last look listed, by block. */
  rows = new Map<string, AgentRow>()

  // ---- work in flight, and what this runner remembers until it restarts: one a line, in name order
  // (work that a move to a new version must wait for is a line of idle() too, src/runner.ts)
  // Issues whose agent was just resurrected: what Jacob wrote after its first message (while it
  // came back) is sent once its pane is listed, or dropped after CATCH_UP_FOR. By issue ID: since when.
  awaiting: Awaiting | null = null // the board couldn't be read when it started: how and when it's tried again (src/runner/outage.ts)
  awake: (() => void) | null = null // lets go of caffeinate while it keeps the Mac awake (src/runner/awake.ts)
  boardBack: number | null = null // when the board answered again after an outage not told of yet (ms)
  boardDown: number | null = null // since when the board can't be reached (ms), until the outage is told of; kept in its heartbeat across restarts (src/runner/outage.ts)
  boardSaid = false // the outage under way has been said on the screen
  boardTries = 0 // how often the board was tried again in the outage under way: the waits grow with it
  catchUps = new Map<string, number>()
  clearAt = new Map<string, number>() // Done issues whose clear-up was refused: when to try again
  completing = new Set<string>() // issues whose task is being completed
  goneSince = new Map<string, number>() // issues whose agent's pane Rex no longer lists: since when (ms)
  keeperRetryAt = new Map<string, number>() // projects whose keeper failed to start unasked: no new try before then (ms)
  keeperStarts = new Map<string, Promise<void>>() // project keepers being started, by the project's slug (src/runner/keeper.ts)
  landings = new Map<string, Promise<void>>() // the last landing queued per repo: one at a time there
  lastLook: number | null = null // when its last look began (ms): a long gap since was a sleep (src/runner/waking.ts)
  lastTab: Promise<unknown> = Promise.resolve() // the last agent's tab queued to open: one at a time (openTab)
  leadAnswerAt = 0 // a run for what Jacob wrote to the lead failed to start: no new try before then (ms, src/runner/lead.ts)
  leadMorningAt = 0 // the lead's morning brief failed to start or be marked: no new try before then (ms, src/runner/lead.ts)
  leadStarts = new Map<string, Promise<void>>() // the lead being started, under its one key, its morning being begun or counted, under "morning", and a run for what Jacob wrote being started, under "answer" (src/runner/lead.ts)
  linearDown: string | null = null // why the last look couldn't reach Linear, said once until one works
  linearLook: Promise<void> | null = null // the look in Linear under way (src/runner/linear.ts)
  linearNext: number | null = null // no look in Linear before then (ms)
  logExport: Promise<void> | null = null // the daily log's export under way (src/runner/log-export.ts)
  logExportAt: number | null = null // no export before then (ms): set by the first look, and after a failed one
  logExported: string | null = null // the day whose nightly export ran
  merging = new Set<string>() // issues being landed (approved), by ID
  messageTurns = new Map<string, Opened>() // the turn of the last message on its way, per issue: a failed one before it hands on what it gives back (DEV-12333)
  naming = new Map<string, Promise<unknown>>() // the last branch naming queued per repo: one at a time there (branchFor)
  nudging = new Set<string>() // issues whose agent is being told that what it waited on landed (src/runner/needs.ts)
  owed = new Map<string, Owed>() // what landed that an issue's agent is still to be told, from the first try until it has arrived (src/runner/needs.ts)
  parkedBack = new Set<string>() // parked issues whose agent this runner brought back for its PR's opening (DEV-17906, src/runner/parked.ts): once, so one that can't come back is given up, not tried in a loop
  parentBranches = new Map<string, { sig: string; at: number; ahead: boolean }>() // done parents: whether git said their own branch has commits not on main, for which versions, when (src/runner/counted.ts)
  posting = new Set<string>() // blocks whose reply is being posted
  pushedNext: number | null = null // no look for landings since pushed before then (ms, src/runner/pushed.ts)
  prAsking = new Set<string>() // issues whose worker is being asked for its pull request's description, until the message arrives or fails (src/runner/pr.ts)
  refused = new Set<string>() // what the board will never take, said in the issue's thread: not tried again while this runs
  retryAt = new Map<string, number>() // issues whose task couldn't complete: when to try again
  reviewStarts = new Map<string, Promise<void>>() // reviewers being started, by issue ID: they count against the limit before their labels are on (DEV-13287)
  reviewUnmarked = new Map<string, number>() // waiting reviews that didn't start and the board couldn't be told of: the issue's version then
  roundsIgnored = new Set<string>() // project:value of review.rounds values not a whole number ≥ 1, logged once each (roundsFor)
  sends = new Map<string, Promise<void>>() // the last message queued per agent pane: one at a time there
  starts = new Map<string, Promise<void>>() // agents being started (worktree, setup, tab), by issue ID
  told = new Set<string>() // done issues still waiting, told in their thread: <id>:<needs>
  turnSeen = new Map<string, string>() // <issue>:<block> → Rex's since when this runner first saw the turn it hasn't opened (DEV-11393)
  unfetched = new Set<string>() // repos whose last fetch of origin failed, said once (DEV-12755)
  unmarked = new Map<string, { set: Record<string, string>; version: number }>() // failed starts the board couldn't be told of yet: the labels to write (start=failed, why), and the issue's version then
  woke: number | null = null // when the machine last woke from sleep (ms), kept in its heartbeat across restarts (src/runner/waking.ts)

  // ---- what went wrong, for the heartbeat
  error: string | null = null
  errorAt: number | null = null
  missing: string[] = [] // what it calls in the dotfiles and they lacked when it started (src/dotfiles.ts)
  // GitHub's start check (src/runner/github.ts), by folder and by host: what it found (a repo's
  // GitHub repo, or why it has none; a host's `gh auth status`, what's missing or null), and when to
  // look again (never, once all is well).
  ghRepos = new Map<string, { found: Repo | string; again: number }>()
  ghHosts = new Map<string, { found: string | null; again: number }>()
  ghAgain = new Map<string, number>() // hosts gh couldn't reach: when to ask again
  ghChecking = new Set<string>() // folders and hosts being looked at now
  // The PR poll (src/runner/pr-poll.ts, DEV-12691), by repo folder: the read (and look for PRs to
  // link) under way, when the next is due, until when it reads every 15 s (after a push or a new PR),
  // and why the last read failed, said once until one works. And the last read of each PR (<folder>#<n>), to see what changed:
  // what it must not redo is on the board (pr.state, keyed events), so a restart only reads again.
  prPolls = new Map<string, Promise<void>>()
  prNext = new Map<string, number>()
  prFast = new Map<string, number>()
  prDown = new Map<string, string>()
  prLast = new Map<string, Pr>()
  // Draft PRs being marked ready (src/runner/pr-ready.ts, DEV-12700), by issue: gh pr ready under way.
  // What it must not lose is on the board (pr.ready), so a restart does it again.
  prReadies = new Map<string, Promise<void>>()
  // Looking for PRs to link (src/runner/pr-links.ts, DEV-12726), in the poll's job, by repo folder:
  // when the next look is due, and the time the last one read merged PRs back to (a restart looks a
  // day back: what it must not redo is on the board, the links and their keyed events).
  prFindNext = new Map<string, number>()
  prSince = new Map<string, string>()
  // What an open PR's checks and conflicts couldn't be acted on for, said once each (src/runner/pr-fix.ts,
  // DEV-12697): a repo's base whose required checks couldn't be read (<folder>#<base>), and a branch
  // here that isn't what its PR has (<issue>:<commit>), so its conflict isn't updated.
  prUnread = new Set<string>()
  prOffHead = new Set<string>()
  // Workers being asked for their view of teammates' feedback (src/runner/pr-feedback.ts, DEV-12718),
  // by issue, until the message arrives or fails: what it must not lose is on the board (pr.view, and
  // pr.seen.* only once the view comes), so a restart asks again.
  prViewing = new Set<string>()

  constructor(
    readonly store: Store,
    readonly config: RunnerConfig,
    readonly deps: RunnerDeps,
    readonly stateDir: string | undefined,
    readonly worktreeRoot: string = worktrees.ROOT,
  ) {}

  fail(why: string) {
    this.error = why
    this.errorAt = Date.now()
    console.error(`${new Date().toISOString()} ${why}`)
  }
  /** Said in its tab only, not as its error: something it keeps in a heartbeat field of its own, which
   *  a trial of a new version doesn't judge (src/update.ts fails one on any error), such as what the
   *  dotfiles lack (DEV-10490 review 1: a fault that isn't the new version's own failed its trial). */
  warn(why: string) {
    console.error(`${new Date().toISOString()} ${why}`)
  }
  log(what: string) {
    console.log(`${new Date().toISOString()} ${what}`)
  }

  // ---- writes. Each throws when the board doesn't take it, unless it says otherwise.

  /** Labels an issue, tried again a moment later when the board couldn't be reached: for a step that
   *  no later look would do again. */
  label = (id: string, set: Record<string, string>, unset: readonly Label[] = []) => persist(() => this.store.label(id, set, unset), this.deps.waits)
  /** The same for a reply, with one key for every try, so it's posted once. */
  reply = (id: string, text: string, labels: Record<string, string>, key: string = crypto.randomUUID()) => persist(() => this.store.reply(id, text, labels, key), this.deps.waits)

  /** A reply that only tells what has happened: when the board doesn't take it, that's an error of the
   *  runner's and nothing more, since what it tells stands. Whether it was posted. */
  async note(issue: Issue, text: string, labels: Record<string, string>, key?: string): Promise<boolean> {
    return this.reply(issue.id, text, labels, key).then(
      () => true,
      (err) => (this.fail(`couldn't note in ${issue.key}'s thread what happened: ${whyOf(err)}`), false),
    )
  }

  /** A label a look writes in passing: the next look writes it again if the board couldn't take it.
   *  `key` names it, so one the board never will take isn't tried for ever; `what` finishes "couldn't". */
  mark(issue: Issue, key: string, what: string, set: Record<string, string>, unset: readonly Label[] = [], then?: () => Promise<void>) {
    if (this.refused.has(key)) return
    void this.store
      .label(issue.id, set, unset)
      .then(then, (err) => this.notTaken(issue, key, what, err))
      .catch((err) => this.fail(`${issue.key}: ${whyOf(err)}`))
  }

  /** What a look tried for an issue failed. It's tried again on a later look, unless the board will
   *  never take it: then `key` is left alone (until the runner restarts) and the thread says so. */
  async notTaken(issue: Issue, key: string, what: string, err: unknown) {
    if (!forGood(err)) return this.fail(`couldn't ${what}: ${whyOf(err)}`)
    this.refused.add(key)
    await this.tellRefused(issue, key, `Couldn't ${what}: ${refusal(err)} It isn't tried again.`).catch((e) => this.fail(`couldn't note in ${issue.key}'s thread what the board refused: ${whyOf(e)}`))
  }

  /** Says in an issue's thread, once for `key`, what the board will never take. Throws when the thread
   *  can't take this now either but may later. */
  async tellRefused(issue: Issue, key: string, text: string) {
    this.fail(`${issue.key}: ${text}`)
    await this.reply(issue.id, text, { [AUTHOR]: "runner", [KIND]: KINDS.refused }, `refused:${key}`.slice(0, 200)).catch((err) => {
      if (!forGood(err)) throw err // refused there too: the runner's error is all there is
    })
  }

  // ---- lookups

  blockOf = (issue: Issue) => this.store.labelOf(issue.id, REX_BLOCK)
  parentOf = (issue: Issue): Issue | null => (issue.parent ? this.store.find(issue.parent) : null)
  projectOf = (issue: Issue) => issue.project ?? this.parentOf(issue)?.project ?? null

  // Its own repo label, else its parent's: a sub-issue works where its parent does.
  repoOf = (issue: Issue) => cwdFor(this.config, this.repoName(issue))
  /** The repo the issue names: its own label, else its parent's (and so on up). */
  repoName = (issue: Issue) => this.store.labelOf(issue.id, REPO) ?? repoOf(issue, { get: (id) => this.store.find(id) ?? undefined })
  /** Throws when the issue names a repo the config hasn't, or whose folder is gone (DEV-9967): what
   *  starts in it or works on its branch doesn't, rather than run in the config's cwd or the home folder. */
  mustHaveRepo(issue: Issue) {
    const why = repoProblem(this.config, this.repoName(issue))
    if (why) throw new Error(why)
  }
  /** The same, for a start or a landing, whose failure otherwise shows only in the runner's errors:
   *  its thread says why too, and it's Jacob's (`set`, and `unset` in the same write). */
  async refuseNoRepo(issue: Issue, what: RepoRefused, set: Record<string, string>, unset: readonly Label[] = []) {
    const why = await this.noteNoRepo(issue, what)
    if (!why) return
    await this.label(issue.id, set, unset)
    throw new Error(why)
  }
  /** When the issue's repo isn't there, says so in its thread (`kind=repo-missing`, once a version)
   *  and gives why; null when it is. For what has failed already and is handed to Jacob by its
   *  caller, such as a reviewer that didn't start (DEV-11154). */
  async noteNoRepo(issue: Issue, what: RepoRefused): Promise<string | null> {
    const why = repoProblem(this.config, this.repoName(issue))
    if (why) await this.note(issue, repoRefusedText(what, why), { [AUTHOR]: "runner", [KIND]: KINDS.repoMissing }, `repo-missing:${what}:${issue.id}:${issue.version}`)
    return why
  }

  /** One of the issue's project settings (DEV-16777): its project's own label (a sub-issue with no
   *  project, its parent's), else the setting of the repo it works in (the config's `settings` on its
   *  entry, src/settings.ts); null when neither says. Every project setting is read through it. */
  setting = (issue: Issue, key: string): string | null => settingsReader((k) => this.store.projectLabel(this.projectOf(issue), k), this.config.repoSettings?.[this.repoOf(issue)])(key)

  /** The project's review stages (setting: its root's labels, else its repo's). */
  stagesFor = (issue: Issue): Stages => stagesOf((k) => this.setting(issue, k))
  /** The project's review rounds (`review.rounds`, DEV-15154; a sub-issue's, its parent's project's):
   *  how many agent reviews run before changes go to Jacob. A value that isn't a whole number of at
   *  least 1 is ignored for the default and said once in the runner's tab, never an error. */
  roundsFor = (issue: Issue): number => {
    const project = this.projectOf(issue) ?? this.store.repoNameOf(this.repoOf(issue))
    const v = this.setting(issue, REVIEW_ROUNDS)
    const { rounds, invalid } = roundsOf(v)
    if (invalid && !this.roundsIgnored.has(`${project}:${v}`)) {
      this.roundsIgnored.add(`${project}:${v}`)
      this.log(`${project}'s review.rounds "${v}" isn't a whole number of at least 1: ${rounds} reviews instead`)
    }
    return rounds
  }

  /** Whether the board stays private in the issue's work: its project has pull requests on
   *  (DEV-12676), or its repo is a team's (`private: true` in the config, DEV-12806: by the folder it works in, so an issue with no repo
   *  label in that folder too), where a work
   *  repo's agents commit before there is a PR stage and push=true pushes main to the team. */
  isPrivate = (issue: Issue): boolean => this.stagesFor(issue).prs || !!this.config.privateRepos?.includes(this.repoOf(issue))
  /** Where the board stays private (isPrivate): the keys of the board's teams and the issue's Linear
   *  key, for the briefs and notes that tell an agent the rule. Null elsewhere. */
  privateFor = (issue: Issue): Private | null => (this.isPrivate(issue) ? { keys: this.store.teams.map((t) => t.key), linear: this.store.labelOf(issue.id, LINEAR) } : null)
  /** What the leak check looks for: the teams' keys and the board's address (the one this runner
   *  reaches it at). */
  leakRules = (): LeakRules => leakRules(this.store.teams.map((t) => t.key), process.env.BOARD_URL)

  /** When Jacob approved it, if that approval stands (src/approval.ts): not taken back, and the
   *  project keeps approvals. Null otherwise. */
  standing = (issue: Issue): string | null => (this.store.labelOf(issue.id, APPROVED) === "jacob" && this.keeps(issue) ? this.store.labelOf(issue.id, APPROVED_AT) : null)
  keeps = (issue: Issue) => keepsApproval(this.setting(issue, APPROVAL))

  // ---- agents' tabs

  /** Opens an agent's tab (a worker's, a reviewer's, a resurrected one's) once the one before has
   *  opened or failed: never two at once (DEV-10385). Opening one trusts its folder first, by
   *  rewriting ~/.claude.json with no lock, so of four opened together one kept its trust and three
   *  sat at Claude Code's "trust this folder"; and two that each find their project's Rex session
   *  missing would each make it. Only the opening waits (a fraction of a second each): worktrees
   *  are still made and set up side by side. */
  openTab<T>(open: () => Promise<T>): Promise<T> {
    const tab = this.lastTab.then(open)
    this.lastTab = tab.catch(() => {}) // its own caller says it failed; the next one opens all the same
    return tab
  }

  /** Labels an issue with the agent whose tab has just opened for it. When the board doesn't take that,
   *  nobody would follow the agent, so its tab closes again. Throws why. */
  async attach(issue: Issue, tab: { block_id: string; session_id?: string }, set: Record<string, string>, unset: readonly Label[]) {
    try {
      await this.label(issue.id, set, unset)
    } catch (err) {
      await this.deps.closeTab(tab.block_id, tab.session_id).catch((e) => this.fail(`couldn't close the tab just opened for ${issue.key}: ${(e as Error).message}`))
      throw err
    }
  }

  /** The last finished reply of the agent in `block`, from its transcript: empty when it has none
   *  or it can't be read (said as an error, unless its pane is gone). `what`: a worker's reply, or a
   *  reviewer's review. */
  async lastReply(issue: Issue, block: string, state: string, what: "reply" | "review"): Promise<string> {
    try {
      return (await this.deps.answer(block)).trim()
    } catch (err) {
      if (state !== "gone") this.fail(`couldn't read ${issue.key}'s ${what}: ${(err as Error).message}`)
      return ""
    }
  }
}
