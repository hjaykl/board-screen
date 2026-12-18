// The screen's view of the agents and the runner (DEV-10480: what it observes; Jacob's actions are
// src/actions.ts). Once a second it lists the agent panes (Rex) for what only shows while the screen
// is open: each agent's state and live steps (never written to the board). It reads the runner's
// heartbeat and starts the runner when none runs (as Rex's config does when its server starts),
// notices when main has moved past the screen's own code, and keeps each issue's diff size. Turns,
// replies and waiting=you are the runner's (src/runner.ts).

import {
  type AgentRow,
  listAgents,
  type Step,
  steps,
} from "./agents"
import { git } from "./git"
import {
  type Issue,
  milestoneRank,
  sessionName,
} from "./model"
import {
  type Cap,
  capsOf,
  fullCap,
  maxAgents,
  reviewFull,
  reviewWaitText,
  type StartFacts,
  startNote,
  taken,
} from "./starting"
import {
  failing,
  readDown,
  readStatus,
  readUpdate,
  runnerPidAsync,
} from "./requests"
import {
  ensureRunner,
  restartRunner,
} from "./start"
import { touchesScreen } from "./update"
import type { Store } from "./store"
import { stagesOf } from "./review"
import {
  type Choice,
  choiceFor,
  doneHint,
  doneLine,
  parseResume,
} from "./resurrect"
import * as worktrees from "./worktrees"
import {
  AGENTS,
  BRANCH,
  FOLLOWED,
  LEAD_AT,
  LEAD_BLOCK,
  RESUME,
  REVIEW_AT,
  REVIEW_BLOCK,
  REX_BLOCK,
  START,
  TURN,
} from "./labels"

// state: working, blocked (stopped at a question in its tab: msg says which), done, error, idle, gone
export type Live = { row: AgentRow | null; state: string; msg: string | null; since: number; steps: Step[] }

const RESTART_EVERY = 20000 // after starting the runner, how long to give it before starting another
const VERSION_EVERY = 30000 // how often to look whether main has moved past the screen's own code

/** Something about the runner itself that needs Jacob, shown at the top of Needs you (DEV-1071): it
 *  crashed too often and gave up, or it couldn't move to a new version. */
export type RunnerAlert = { text: string; since: string }

/** The runner's Needs-you rows, from its supervisor's and its update's files. */
export function runnerAlerts(down: { error: string; at: number } | null, update: { to: string; phase: string; error?: string; at: number } | null): RunnerAlert[] {
  const out: RunnerAlert[] = []
  if (down) out.push({ text: `runner failing: ${down.error} · gr restarts`, since: new Date(down.at).toISOString() })
  if (update?.phase === "failed") out.push({ text: `the runner didn't move to ${update.to.slice(0, 7)}: ${update.error ?? "no reason kept"}`, since: new Date(update.at).toISOString() })
  return out
}

/** What the Watcher asks of Rex, as Runner takes RunnerDeps: tests pass a fake listing and drive
 *  look() itself, rather than reaching into its rows (DEV-11213). */
export type WatcherDeps = { listAgents: () => Promise<AgentRow[]> }

export class Watcher {
  private rows = new Map<string, AgentRow>()
  private stepsOf = new Map<string, Step[]>()
  private goneSince = new Map<string, string>() // issues whose agent's pane a look didn't list, since the first that didn't
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<() => void>()
  private local: string | null = null
  private runnerError: { text: string; at: number } | null = null
  private seenUntil = Date.now() // runner errors up to here are dismissed
  private startedAt = 0
  private checking = false // a look's check of the runner's lock is still out
  private diffs = new Map<string, { text: string | null; at: number }>() // an issue's diff size, by ID, and when it was read
  // failing: alive, but every look has failed for a while (runnerFailing says why); gr restarts it
  runner: "running" | "starting" | "down" | "failing" = "starting"
  runnerFailing: string | null = null
  runnerSince: number | null = null // when the running runner started (Home's header)
  runnerMissing: string[] = [] // what the running runner calls in the dotfiles and they lacked at its start
  runnerGitHub: string[] = [] // what stops gh for the running runner's repos with pull requests on (DEV-12611)
  runnerLinear: string[] = [] // what stops Linear for the running runner (a key missing or refused, a rate limit: DEV-13108)
  alerts: RunnerAlert[] = []
  /** main has moved past the code this screen runs, in what the screen loads: reopen to update. */
  newVersion = false
  private startSha: Promise<string | null>
  private versionAt = 0
  version = 0

  private deps: WatcherDeps

  constructor(private store: Store, deps: Partial<WatcherDeps> = {}) {
    this.deps = { listAgents, ...deps }
    this.startSha = git(new URL("..", import.meta.url).pathname, ["rev-parse", "HEAD"], 10000).catch(() => null)
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private changed() {
    this.version++
    for (const fn of this.listeners) fn()
  }

  /** The screen's own error, else the runner's latest one not yet dismissed. */
  get error(): string | null {
    if (this.local) return this.local
    if (this.runnerError && this.runnerError.at > this.seenUntil) return `runner: ${this.runnerError.text}`
    return null
  }
  set error(e: string | null) {
    this.local = e
    if (e === null) this.seenUntil = Date.now()
    this.changed() // a key that dismisses it clears the line at once, not on the next look
  }

  /** Shows an error of the screen's own (also Jacob's actions', src/actions.ts). */
  say(why: string) {
    this.local = why
    this.changed()
  }

  start() {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), 1000)
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
  }

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, REX_BLOCK)

  /** Whether Rex listed a pane `block` on the last look. */
  listed = (block: string) => this.rows.has(block)
  /** Whether the issue's agent's pane is open: the screen asks whether an unlisted /command with
   *  words after it goes to it (DEV-10740). */
  running = (issue: Issue) => {
    const block = this.blockOf(issue)
    return !!block && this.rows.has(block)
  }
  /** The issue's agent's pane, while it's open. */
  agentRow = (issue: Issue): AgentRow | null => {
    const block = this.blockOf(issue)
    return (block && this.rows.get(block)) || null
  }

  /** Its reviewer, while one reviews it: working (or blocked at a question in its tab) since its
   *  review started. */
  reviewing(issue: Issue): Live | null {
    const block = this.store.labelOf(issue.id, REVIEW_BLOCK)
    if (!block) return null
    const row = this.rows.get(block) ?? null
    const since = Date.parse(this.store.labelOf(issue.id, REVIEW_AT) ?? "")
    const state = row?.state === "blocked" ? "blocked" : "working"
    return { row, state, msg: row?.msg ?? null, since: Number.isNaN(since) ? Date.now() : since, steps: this.stepsOf.get(block) ?? [] }
  }

  /** The lead's run, while its pane is labelled on its root (DEV-16997): its row and steps, blocked at a
   *  question in its tab, else working since its run started. Whether it still writes is src/lead-run.ts's. */
  leadLive(): Live | null {
    const lead = this.store.lead()
    const block = lead ? this.store.labelOf(lead.id, LEAD_BLOCK) : null
    if (!lead || !block) return null
    const row = this.rows.get(block) ?? null
    const since = Date.parse(this.store.labelOf(lead.id, LEAD_AT) ?? "")
    return { row, state: row?.state === "blocked" ? "blocked" : "working", msg: row?.msg ?? null, since: Number.isNaN(since) ? Date.now() : since, steps: this.stepsOf.get(block) ?? [] }
  }

  live(issue: Issue): Live | null {
    const block = this.blockOf(issue)
    if (!block) return null
    const row = this.rows.get(block) ?? null
    const raw = row ? (row.state ?? "idle") : "gone"
    const turnAt = this.store.labelOf(issue.id, TURN)
    const state = raw === "blocked" ? "blocked" : turnAt ? "working" : raw
    const since = turnAt ? Date.parse(turnAt) : Date.now()
    return { row, state, msg: row?.msg ?? null, since: Number.isNaN(since) ? Date.now() : since, steps: this.stepsOf.get(block) ?? [] }
  }

  /** Issues whose agent waits at a question in its tab, with the question and since when. */
  blocked(): Map<string, { msg: string; since: string }> {
    const out = new Map<string, { msg: string; since: string }>()
    for (const i of this.store.issues()) {
      const l = this.live(i)
      if (l?.state === "blocked") out.set(i.id, { msg: l.msg ?? "a question", since: l.row?.since ?? new Date().toISOString() })
    }
    return out
  }

  /** In Progress issues whose agent's pane is gone with no turn open, what their card calls stopped, and
   *  since when a look first missed it (DEV-18131). None before the first look: nothing is listed yet. */
  dead(): Map<string, string> {
    const out = new Map<string, string>()
    for (const i of this.store.issues()) {
      const since = this.goneSince.get(i.id)
      if (since && i.status === "progress" && this.live(i)?.state === "gone") out.set(i.id, since)
    }
    return out
  }

  working(): Set<string> {
    const out = new Set<string>()
    for (const i of this.store.issues()) if (this.live(i)?.state === "working" || this.reviewing(i) || i.merging) out.add(i.id)
    return out
  }

  private async tick() {
    void this.keepRunner() // not awaited: a slow `ps` mustn't hold back the look's rows (DEV-11109)
    await this.look()
  }

  /** Lists the agent panes and takes them in (see). A listing that fails is said on the top line
   *  until one works again. */
  async look() {
    let rows: AgentRow[]
    try {
      rows = await this.deps.listAgents()
      if (this.local?.startsWith("couldn't list agents")) this.local = null
    } catch (err) {
      this.local = `couldn't list agents: ${(err as Error).message}`
      return this.changed()
    }
    this.see(rows)
  }

  /** Takes `rows` as the panes Rex lists: each issue's agent's and reviewer's row, and the steps of
   *  those at work. The second half of a look; tests with no listing to fake call it alone. */
  see(rows: AgentRow[]) {
    this.rows = new Map(rows.map((r) => [r.block_id, r]))
    this.stepsOf.clear()
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      const row = block ? this.rows.get(block) : undefined
      if (!block || row) this.goneSince.delete(issue.id)
      else if (!this.goneSince.has(issue.id)) this.goneSince.set(issue.id, new Date().toISOString())
      if (row && (row.state === "working" || this.store.labelOf(issue.id, TURN))) this.stepsOf.set(block!, steps(row))
      const reviewer = this.store.labelOf(issue.id, REVIEW_BLOCK)
      const rrow = reviewer ? this.rows.get(reviewer) : undefined
      if (rrow) this.stepsOf.set(reviewer!, steps(rrow))
    }
    // The lead's run, whose steps its view shows (DEV-16997).
    const lead = this.store.lead()
    const leadBlock = lead ? this.store.labelOf(lead.id, LEAD_BLOCK) : null
    const leadRow = leadBlock ? this.rows.get(leadBlock) : undefined
    if (leadRow) this.stepsOf.set(leadBlock!, steps(leadRow))
    this.changed()
  }

  /** Checks the runner's lock, then keepRunnerWith its answer, and draws again if that changed what
   *  the screen shows. The check asks `ps` without blocking the screen, beside the look's listing of
   *  the agents, and a look starts none while the last one's is still out, so a `ps` that hangs
   *  doesn't pile up (DEV-11109). */
  private async keepRunner() {
    if (this.checking) return
    this.checking = true
    let pid: number | null
    try {
      pid = await runnerPidAsync()
    } finally {
      this.checking = false
    }
    const shown = () =>
      JSON.stringify([
        this.alerts,
        this.error,
        this.runner,
        this.runnerFailing,
        this.runnerGitHub,
        this.runnerLinear,
        this.runnerMissing,
        this.runnerSince,
      ])
    const before = shown()
    this.keepRunnerWith(pid)
    if (shown() !== before) this.changed()
  }

  /** Reads the runner's heartbeat, and starts it when none is running (`pid` null; unless another
   *  starter, such as Rex's config, just did). */
  private keepRunnerWith(pid: number | null) {
    const s = readStatus()
    if (s?.error && s.errorAt) this.runnerError = { text: s.error, at: s.errorAt }
    const down = pid === null ? readDown() : null
    this.alerts = runnerAlerts(down, readUpdate())
    this.keepVersion()
    this.runnerFailing = down ? down.error : failing(s, pid)
    this.runnerSince = pid !== null && s?.pid === pid ? (s.since ?? null) : null
    this.runnerMissing = pid !== null && s?.pid === pid ? (s.missing ?? []) : []
    this.runnerGitHub = pid !== null && s?.pid === pid ? (s.github ?? []) : []
    this.runnerLinear = pid !== null && s?.pid === pid ? (s.linear ?? []) : []
    if (pid !== null) return void (this.runner = this.runnerFailing ? "failing" : "running")
    // It crashed too often and its supervisor gave up: not started again until gr.
    if (down) return void (this.runner = "failing")
    if (Date.now() - this.startedAt < RESTART_EVERY) return void (this.runner = "starting")
    this.runner = "starting"
    this.startedAt = Date.now()
    ensureRunner().catch((err) => {
      this.runner = "down"
      this.local = `the runner isn't running and couldn't be started: ${(err as Error).message}`
      this.changed()
    })
  }

  /** Looks now and then whether main has commits past the code this screen started on that change
   *  what it loads (the top line then says to reopen it). */
  private keepVersion() {
    if (this.newVersion || Date.now() - this.versionAt < VERSION_EVERY) return
    this.versionAt = Date.now()
    const here = new URL("..", import.meta.url).pathname
    void this.startSha.then(async (start) => {
      if (!start) return
      const files = (await git(here, ["diff", "--name-only", `${start}...refs/heads/main`], 10000)).split("\n").filter(Boolean)
      if (touchesScreen(files)) {
        this.newVersion = true
        this.changed()
      }
    }).catch(() => {})
  }

  /** Stops the runner and starts a new one (gr). */
  async restartRunner() {
    this.startedAt = Date.now() // so keepRunner doesn't start one too meanwhile
    this.runner = "starting"
    this.runnerFailing = null
    this.changed()
    try {
      await restartRunner()
      this.startedAt = Date.now()
    } catch (err) {
      this.local = `couldn't restart the runner: ${(err as Error).message}`
      this.changed()
    }
  }

  /** Whether the issue's project has pull requests on (a sub-issue with no project, its parent's;
   *  else its repo's setting, DEV-16777). */
  private prsOn(issue: Issue): boolean {
    return stagesOf(this.store.settingsFor(issue)).prs
  }

  /** The size of an issue's work ("+120 −3 · 4 files"), read from git now and then (every 30s at
   *  most) and kept here; null until read, or when it has no branch. With pull requests on it is
   *  from origin/main as last fetched, not local main (DEV-12755): nothing is fetched for it. `repo`
   *  is the issue's repo folder. */
  diffSize(issue: Issue, repo: string): string | null {
    const had = this.diffs.get(issue.id)
    if (had && Date.now() - had.at < 30000) return had.text
    this.diffs.set(issue.id, { text: had?.text ?? null, at: Date.now() })
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (branch) {
      void (async () => {
        const base = await worktrees.baseOf(repo, this.store.parentBranchOf(issue), this.prsOn(issue)).catch(() => null)
        const d = base ? await worktrees.diffStat(repo, branch, base) : null
        this.diffs.set(issue.id, { text: d ? worktrees.diffText(d) : null, at: Date.now() })
        this.changed()
      })()
    }
    return had?.text ?? null
  }

  /** What the start rule reads, as the screen can tell it (src/starting.ts): agents by their panes and
   *  labels, each issue's project cap and its repo's (DEV-16777). */
  private capFacts(issues: Issue[]) {
    const byId = (id: string) => issues.find((i) => i.id === id || i.key === id) ?? null
    return {
      hasAgent: this.running,
      started: (i: Issue) => !!this.blockOf(i),
      group: (i: Issue) => sessionName(i, i.parent ? byId(i.parent) : null),
      max: (g: string) => maxAgents(this.store.projectLabel(g, AGENTS)),
      repo: (i: Issue) => this.store.repoFolderOf(i),
      repoMax: (folder: string) => this.store.repoCap(folder),
      repoName: (folder: string) => this.store.repoNameOf(folder),
      reviewing: (i: Issue) => this.store.labelOf(i.id, REVIEW_BLOCK) !== null,
    }
  }

  /** The start rule's facts as the screen can tell them (DEV-1095: where things stand, src/stand.ts):
   *  capFacts, what each issue waits on, a start that failed, and each issue's milestone's rank. What
   *  only the runner knows (a start or review under way this second, a review it gave up on) it
   *  can't: the next look shows it. An agent whose pane is gone isn't at work (DEV-18131): Home said
   *  "1 agent at work" of one that had exited. */
  startFacts(): StartFacts {
    const issues = this.store.issues()
    const dead = this.dead()
    return {
      ...this.capFacts(issues),
      started: (i) => !!this.blockOf(i) && !dead.has(i.id),
      openNeeds: (i) => this.store.openNeeds(i.id),
      failed: (i) => this.store.labelOf(i.id, START) === "failed",
      rank: milestoneRank(this.store.milestones(), issues, this.store.todos()),
    }
  }

  /** The cap an issue ready to start waits on (DEV-16777): its project's or its repo's, whichever its
   *  agents at work and the reviews waiting for room fill first; null when both have room. */
  fullFor(issue: Issue): Cap | null {
    const issues = this.store.issues()
    const f = this.capFacts(issues)
    return fullCap(taken(issues, f), issue, f)
  }

  /** What the status line says of an issue just moved or assigned: whether its agent starts now,
   *  and if not, what it waits for (src/starting.ts). `full`: the cap it waits on, when the caller
   *  has counted it (several started at once, DEV-1095). */
  startNote(issue: Issue, moved = false, full: Cap | null = this.fullFor(issue)): string {
    const blockers = this.store.openNeeds(issue.id).map((n) => ({ key: this.store.keyOf(n), canceled: this.store.taskState(n) === "canceled" }))
    return startNote(issue, { blockers, hasAgent: this.running(issue), full }, moved)
  }

  /** What an issue whose review waits for room says (DEV-13287): when its reviewer starts, by the cap
   *  that's full (its project's, or its repo's: DEV-16777). Null when it doesn't wait. */
  reviewWait(issue: Issue): string | null {
    if (!issue.reviewDue || issue.merging || this.store.labelOf(issue.id, REVIEW_BLOCK) !== null) return null
    const issues = this.store.issues()
    const f = this.capFacts(issues)
    return reviewWaitText(reviewFull(issues, issue, f) ?? capsOf(issue, f)[0]!)
  }

  /** What a Done issue whose agent isn't running says of writing to it (DEV-828): the thread's state
   *  line, and the status line while he types. Null for any other issue, or one with no agent. */
  afterDone(issue: Issue): { line: string; hint: string } | null {
    if (issue.status !== "done" || !issue.agent) return null
    const block = this.blockOf(issue)
    if (block && this.rows.has(block)) return null
    const resume = this.choice(issue).resurrect
    const f = this.store.labelOf(issue.id, FOLLOWED)
    const followed = f ? this.store.keyOf(f) : null
    return { line: doneLine(issue.agent, resume, followed), hint: doneHint(issue.agent, resume, followed) }
  }

  /** What an issue whose agent stopped (its tab closed, Rex restarted) offers: resurrect it, when
   *  its conversation can be resumed, or re-assign it. Null while its agent runs, or it has none. */
  stopped(issue: Issue): Choice | null {
    if (issue.status === "done" || issue.status === "canceled") return null
    if (this.live(issue)?.state !== "gone") return null
    return this.choice(issue)
  }

  /** What resurrecting the issue's agent offers, whatever its live state says: a message() that
   *  found no agent asks this even while a turn is still open on the board (its tab closed mid-turn,
   *  or the runner is down and hasn't seen it end). */
  choice = (issue: Issue): Choice => choiceFor(parseResume(this.store.labelOf(issue.id, RESUME)))

}
