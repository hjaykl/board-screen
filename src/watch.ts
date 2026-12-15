// The screen's view of the agents. Once a second it lists the agent panes (Rex) for what only shows
// while the screen is open: each agent's state and live steps (never written to the board). Turns,
// replies and waiting=you are the runner's (src/runner.ts); what the screen asks of agents goes to
// the runner through the queue (src/requests.ts), and the screen starts the runner when none runs
// (as Rex's config does when its server starts).

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { APPROVED } from "./approval"
import { focus, hasTab, listAgents, mySession, steps, type AgentRow, type Step } from "./agents"
import { git } from "./git"
import { verdictMark } from "./events"
import { andList, branchOf, cantMove, parentBranch, sessionName, type Issue, type Status } from "./model"
import { cantReview, stageAfter, stagesOf } from "./review"
import { maxAgents, startNote, working } from "./starting"
import { enqueue, failing, readDown, readStatus, readUpdate, runnerPid } from "./requests"
import { ensureRunner, restartRunner } from "./start"
import { touchesScreen } from "./update"
import type { Store } from "./store"
import { answered, SEEN } from "./leftover"
import { choiceFor, doneHint, doneLine, onWrite, parseResume, RESUME, type Choice } from "./resurrect"
import { TURN } from "./turns"
import * as worktrees from "./worktrees"
import { whyOf } from "./writes"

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

export class Watcher {
  private rows = new Map<string, AgentRow>()
  private stepsOf = new Map<string, Step[]>()
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<() => void>()
  private local: string | null = null
  private runnerError: { text: string; at: number } | null = null
  private seenUntil = Date.now() // runner errors up to here are dismissed
  private startedAt = 0
  private diffs = new Map<string, { text: string | null; at: number }>() // an issue's diff size, by ID, and when it was read
  // failing: alive, but every look has failed for a while (runnerFailing says why); gr restarts it
  runner: "running" | "starting" | "down" | "failing" = "starting"
  runnerFailing: string | null = null
  runnerSince: number | null = null // when the running runner started (Home's header)
  alerts: RunnerAlert[] = []
  /** main has moved past the code this screen runs, in what the screen loads: reopen to update. */
  newVersion = false
  private startSha: Promise<string | null>
  private versionAt = 0
  version = 0

  constructor(private store: Store) {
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

  /** Shows an error of the screen's own. */
  private say(why: string) {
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

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, "rex.block")

  /** Its reviewer, while one reviews it: working (or blocked at a question in its tab) since its
   *  review started. */
  reviewing(issue: Issue): Live | null {
    const block = this.store.labelOf(issue.id, "review.block")
    if (!block) return null
    const row = this.rows.get(block) ?? null
    const since = Date.parse(this.store.labelOf(issue.id, "review.at") ?? "")
    const state = row?.state === "blocked" ? "blocked" : "working"
    return { row, state, msg: row?.msg ?? null, since: Number.isNaN(since) ? Date.now() : since, steps: this.stepsOf.get(block) ?? [] }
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

  working(): Set<string> {
    const out = new Set<string>()
    for (const i of this.store.issues()) if (this.live(i)?.state === "working" || this.reviewing(i) || i.merging) out.add(i.id)
    return out
  }

  private async tick() {
    this.keepRunner()
    let rows: AgentRow[]
    try {
      rows = await listAgents()
      if (this.local?.startsWith("couldn't list agents")) this.local = null
    } catch (err) {
      this.local = `couldn't list agents: ${(err as Error).message}`
      return this.changed()
    }
    this.rows = new Map(rows.map((r) => [r.block_id, r]))
    this.stepsOf.clear()
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      const row = block ? this.rows.get(block) : undefined
      if (row && (row.state === "working" || this.store.labelOf(issue.id, TURN))) this.stepsOf.set(block!, steps(row))
      const reviewer = this.store.labelOf(issue.id, "review.block")
      const rrow = reviewer ? this.rows.get(reviewer) : undefined
      if (rrow) this.stepsOf.set(reviewer!, steps(rrow))
    }
    this.changed()
  }

  /** Reads the runner's heartbeat, and starts it when none is running (unless another starter, such
   *  as Rex's config, just did). */
  private keepRunner() {
    const s = readStatus()
    if (s?.error && s.errorAt) this.runnerError = { text: s.error, at: s.errorAt }
    const pid = runnerPid()
    const down = pid === null ? readDown() : null
    this.alerts = runnerAlerts(down, readUpdate())
    this.keepVersion()
    this.runnerFailing = down ? down.error : failing(s, pid)
    this.runnerSince = pid !== null && s?.pid === pid ? (s.since ?? null) : null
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

  /** The size of an issue's work ("+120 −3 · 4 files"), read from git now and then (every 30s at
   *  most) and kept here; null until read, or when it has no branch. `cwd` is the issue's repo. */
  diffSize(issue: Issue, cwd: string): string | null {
    const had = this.diffs.get(issue.id)
    if (had && Date.now() - had.at < 30000) return had.text
    this.diffs.set(issue.id, { text: had?.text ?? null, at: Date.now() })
    const branch = this.store.labelOf(issue.id, "branch")
    if (branch) {
      void (async () => {
        const base = await worktrees.baseOf(cwd, parentBranch(issue)).catch(() => null)
        const d = base ? await worktrees.diffStat(cwd, branch, base) : null
        this.diffs.set(issue.id, { text: d ? worktrees.diffText(d) : null, at: Date.now() })
        this.changed()
      })()
    }
    return had?.text ?? null
  }

  /** Opens the issue's diff in Hunk (hunk-open: the "hunk" tab of this Rex session). Jacob's notes
   *  go to the issue's agent (HUNK_AGENT, read by the dotfiles' agent-send), which starts a turn,
   *  so the runner moves it back to In Progress. `cwd` is the issue's repo.
   *  hunk-open finds the session from $REX_SESSION, which Rex doesn't set in a pane; without it,
   *  it runs hunk inline, printing the diff into our pipe and exiting 0 (DEV-10181). So the screen
   *  gives it the session its own pane is in, and checks the tab is there afterwards. */
  async openDiff(issue: Issue, cwd: string) {
    const say = (e: string) => ((this.local = e), this.changed())
    const branch = this.store.labelOf(issue.id, "branch")
    if (!branch) return say(`${issue.key} has no branch to diff`)
    let base: string, dir: string
    try {
      base = await worktrees.baseOf(cwd, parentBranch(issue))
      dir = (await worktrees.list(cwd)).find((c) => c.branch === branch)?.path ?? cwd
    } catch (err) {
      return say(`couldn't diff ${issue.key}: ${(err as Error).message}`)
    }
    const session = await mySession()
    if (!session) return say("couldn't open Hunk: no Rex session for this screen")
    const block = this.blockOf(issue)
    const running = !!block && this.rows.has(block)
    const env = { ...process.env, REX_SESSION: session, ...(running ? { HUNK_AGENT: block! } : {}) }
    const warn = notesWarning(issue, running, hunkOpenScript())
    execFile("hunk-open", ["diff", `${base}...${branch}`], { cwd: dir, env, timeout: 20000 }, async (err, _o, stderr) => {
      if (err) return say(`couldn't open Hunk: ${(stderr || err.message).trim().split("\n").pop()}`)
      // A clean exit isn't proof (above): the review is open when its tab is.
      const open = await hasTab(session, "hunk").catch(() => true) // Rex can't say: trust the exit
      if (!open) say(`couldn't open Hunk: no "hunk" tab in this screen's session`)
      else if (warn) say(warn)
    })
  }

  /** Jacob approves an issue in review. The runner lands it (or hands it to the team stage), and
   *  the thread keeps his approval: one the board doesn't take isn't acted on. False, with the screen
   *  saying why, when it isn't approved. `drop`: needs he said to drop. `cwd` is the issue's repo. */
  async approve(issue: Issue, cwd: string, drop: string[] = []): Promise<boolean> {
    const no = (why: string) => (this.say(why), false)
    if (issue.status !== "review") return no(`${issue.key} isn't in review`)
    if (issue.merging) return no(`${issue.key} is already being merged`)
    // An event, not a message (DEV-608): the thread shows it as `✓ you approved`.
    try {
      await this.store.reply(issue.id, "Approved.", { kind: "approval", by: "jacob" })
    } catch (err) {
      return no(`${issue.key} isn't approved: ${whyOf(err)}`)
    }
    enqueue({ kind: "approve", issue: issue.id, cwd, ...(drop.length ? { drop } : {}) })
    return true
  }

  /** What stands in the way of approving: what the issue still waits on (a yes drops it once it
   *  lands), or that it would go to Done with nothing to land against the reviewer's verdict
   *  (DEV-10450), since Done can't be taken back. Unmerged commits don't: approving merges them.
   *  `cwd` is the issue's repo. */
  async beforeApprove(issue: Issue, cwd: string): Promise<{ question: string; drop: string[] } | null> {
    const drop = this.store.openNeeds(issue.id)
    const waits = drop.length ? `${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}` : null
    const empty = await this.nothingToLand(issue, cwd)
    if (empty) return { question: `${waits ? `${waits}, there's ` : ""}nothing to land, and ${empty}: Done anyway?`, drop }
    return waits ? { question: `${waits}: approve and merge anyway?`, drop } : null
  }

  /** Why approving an issue with nothing to land needs a yes: the reviewer asked for changes and
   *  nothing was handed off since (or its thread can't be read to tell). Null when it has commits to
   *  land, when approving hands it to the team rather than to Done, and when the reviewer had no
   *  objection: work that's already on main is simply Done (DEV-510). */
  private async nothingToLand(issue: Issue, cwd: string): Promise<string | null> {
    const project = issue.project ?? this.store.issues().find((i) => i.id === issue.parent)?.project ?? null
    if (stageAfter("you", stagesOf((k) => this.store.projectLabel(project, k))) === "team") return null
    const branch = this.store.labelOf(issue.id, "branch")
    if (branch) {
      // A branch that can't be compared doesn't land either: the landing says why.
      const u = await worktrees.unmerged(cwd, branch, parentBranch(issue)).catch(() => null)
      if (!u || u.commits) return null
    }
    try {
      return verdictMark(await this.store.thread(issue.id))?.verdict === "changes" ? "the reviewer asked for changes" : null
    } catch (err) {
      return `its review couldn't be read (${(err as Error).message})`
    }
  }

  /** Assigns an issue to a profile (DEV-366). In Backlog or Todo that's all it does: the runner
   *  starts the agent once the issue is in Todo and nothing blocks it. Further on (an issue whose
   *  agent is gone, or a new harness for it), the runner starts it now. Returns what the status line
   *  says; null, with the screen saying why, when the board doesn't take it. `cwd` is the issue's repo. */
  async assign(issue: Issue, profileName: string, cwd: string): Promise<string | null> {
    if (issue.status === "done" || issue.status === "canceled") return `${issue.key} is ${issue.status}: nothing to start`
    if (issue.status === "backlog" || issue.status === "todo") {
      try {
        await this.store.label(issue.id, { agent: profileName }, ["start"])
      } catch (err) {
        return this.say(`${profileName} isn't assigned to ${issue.key}: ${whyOf(err)}`), null
      }
      return this.startNote({ ...issue, agent: profileName })
    }
    enqueue({ kind: "assign", issue: issue.id, profile: profileName, cwd })
    return `starting ${profileName} on ${issue.key}`
  }

  /** Whether the issue's agent's pane is open: the screen asks whether an unlisted /command with
   *  words after it goes to it (DEV-10740). */
  hasAgent = (i: Issue) => {
    const block = this.blockOf(i)
    return !!block && this.rows.has(block)
  }

  /** What the status line says of an issue just moved or assigned: whether its agent starts now,
   *  and if not, what it waits for (src/starting.ts). */
  startNote(issue: Issue, moved = false): string {
    const issues = this.store.issues()
    const byId = (id: string) => issues.find((i) => i.id === id || i.key === id) ?? null
    const group = (i: Issue) => sessionName(i, i.parent ? byId(i.parent) : null)
    const g = group(issue)
    const blockers = this.store.openNeeds(issue.id).map((n) => ({ key: this.store.keyOf(n), canceled: this.store.taskState(n) === "canceled" }))
    const busy = working(issues, { hasAgent: this.hasAgent, started: (i) => !!this.blockOf(i), group }).get(g) ?? 0
    return startNote(issue, { blockers, hasAgent: this.hasAgent(issue), busy, max: maxAgents(this.store.projectLabel(g, "agents")), group: g }, moved)
  }

  /** Asks the reviewer to review the issue now (the runner starts it): a first review. Its verdict
   *  is Jacob's, so an approval of his that stood through a fix doesn't any more (src/approval.ts),
   *  even when a reviewer is already on it or this is refused: taken back before git is asked, so it
   *  can't land meanwhile (nothing is asked when the board won't take it back). False, with the screen saying why, when one is on it already or there's
   *  nothing to review (cantReview). `cwd` is the issue's repo. */
  async review(issue: Issue, cwd: string): Promise<boolean> {
    const no = (why: string) => ((this.local = why), this.changed(), false)
    const block = this.store.labelOf(issue.id, "review.block")
    if (issue.approved) {
      try {
        await this.store.label(issue.id, {}, APPROVED)
      } catch (err) {
        return no(`couldn't take back your approval of ${issue.key}, so no review was asked for: ${whyOf(err)}`)
      }
    }
    if (block && this.rows.has(block)) return no(`${issue.key} is already being reviewed${issue.approved ? ": your approval no longer stands, so it comes to you after" : ""}`)
    const back = issue.approved ? "; your approval no longer stands" : ""
    try {
      const why = cantReview(issue, await worktrees.work(cwd, this.store.labelOf(issue.id, "branch") ?? branchOf(issue.id), parentBranch(issue)))
      if (why) return no(why + back)
    } catch (err) {
      return no(`couldn't tell whether ${issue.key} has work to review: ${(err as Error).message}${back}`)
    }
    enqueue({ kind: "review", issue: issue.id, cwd })
    return true
  }

  /** What stands in the way of moving an issue to Done, as a question for Jacob, and the needs a
   *  yes drops: its task still waits on others (DEV-15 still waits on DEV-12), or its branch has
   *  commits that aren't on main, so its work would be left on a branch nobody looks at. Null when
   *  nothing does. `cwd` is the issue's repo; `noRepo`, why it isn't there (repoProblem), so the
   *  branch can't be read: asked about, not skipped without a word (DEV-9967). */
  async beforeDone(issue: Issue, cwd: string, noRepo: string | null = null): Promise<{ question: string; drop: string[] } | null> {
    const why: string[] = []
    const drop = this.store.openNeeds(issue.id)
    if (drop.length) why.push(`${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}`)
    const branch = this.store.labelOf(issue.id, "branch")
    if (branch && noRepo) why.push(`couldn't tell whether ${branch} is on main (${noRepo})`)
    else if (branch) {
      try {
        const u = await worktrees.unmerged(cwd, branch)
        if (u?.commits) why.push(`${branch} has ${u.commits} commit${u.commits === 1 ? "" : "s"} not on ${u.base}`)
      } catch (err) {
        why.push(`couldn't tell whether ${branch} is on main (${(err as Error).message})`)
      }
    }
    return why.length ? { question: `${why.join(", and ")}: Done anyway?`, drop } : null
  }

  /** Moves an issue to a status, which takes back an approval of Jacob's standing through a fix. Into done, the runner completes its task (what needs it turns
   *  ready) and clears up after its agent: its tab closes and its worktree goes (the branch stays).
   *  `drop` are needs Jacob said to drop: they go first, and the thread says which. Out of done it
   *  can't: the screen says so. Whether it moved: not when the board doesn't take it, which the screen
   *  says (DEV-10152). `cwd` is the issue's repo. */
  async move(issue: Issue, status: Status, cwd: string, drop: string[] = []): Promise<boolean> {
    const no = (why: string) => (this.say(why), false)
    if (status === issue.status) return false
    const why = cantMove(issue.status, status)
    if (why) return no(`${issue.key} ${why}`)
    if (status === "done" && drop.length) {
      try {
        await this.store.dropNeeds(issue.id)
      } catch (err) {
        return no(`${issue.key} stays where it is: couldn't drop what it waits on: ${(err as Error).message}`)
      }
      const them = andList(drop.map((n) => this.store.keyOf(n)))
      await this.store.reply(issue.id, `Moved to Done while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`).catch((err) => this.say(`couldn't note in ${issue.key}'s thread what was dropped: ${whyOf(err)}`))
    }
    // Into Todo it may start (the runner's start rule): a start that failed before is tried again.
    const unset = status === "done" ? ["waiting", "waiting.at", "review", "review.fix"] : status === "todo" ? ["start"] : []
    try {
      await this.store.label(issue.id, { status }, [...unset, ...(issue.approved ? APPROVED : [])])
    } catch (err) {
      return no(`${issue.key} stays where it is: ${whyOf(err)}`)
    }
    const leftover = this.blockOf(issue) || this.store.labelOf(issue.id, "branch") || this.store.labelOf(issue.id, "review.block")
    if (status === "done" && leftover) enqueue({ kind: "clearUp", issue: issue.id, cwd })
    return true
  }

  /** Jacob's message: onto the board, then (by the runner) to the issue's agent if it has one (as
   *  `agentText` when given: his words plus what his @mentions refer to). Writing during his review
   *  is a question: the issue stays In Review, waiting for him (DEV-830); requestChanges() is what
   *  sends it back. Writing to a Done issue brings its agent back (DEV-828): "revived". When the
   *  board doesn't take it, why (`refused`): the agent isn't told and nothing changes. Whatever he writes
   *  takes back an approval of his standing through a fix (src/approval.ts). `cwd` is the issue's
   *  repo. */
  async message(issue: Issue, text: string, agentText = text, cwd?: string): Promise<Written> {
    return this.write(issue, text, hisReview(issue) ? questionForWorker(agentText) : agentText, false, cwd)
  }

  /** Jacob asks for changes (x, /changes): his words go on the board and to the same agent, and an
   *  issue in his review goes back to In Progress, its context intact. Elsewhere it's a message. */
  async requestChanges(issue: Issue, text: string, agentText = text, cwd?: string): Promise<Written> {
    if (!hisReview(issue)) return this.message(issue, text, agentText, cwd)
    return this.write(issue, text, changesForWorker(agentText), true, cwd)
  }

  private async write(issue: Issue, text: string, agentText: string, changes: boolean, cwd?: string): Promise<Written> {
    let m: { id: string }
    try {
      m = await this.store.reply(issue.id, text, changes ? { kind: "changes" } : undefined)
    } catch (err) {
      // Not on the board, so not said (DEV-10164): the thread holds what Jacob wrote, and an agent told
      // something that isn't there would answer nobody.
      return { refused: whyOf(err) }
    }
    const block = this.blockOf(issue)
    const back = issue.approved ? APPROVED : []
    // His words are on the board, so the agent gets them whether or not the labels follow.
    const label = (set: Record<string, string>, unset: string[]) => this.store.label(issue.id, set, unset).catch((err) => this.say(`your message is on the board, but ${issue.key}'s labels didn't change: ${whyOf(err)}`))
    if (changes) await label({ status: "progress" }, ["review", "review.fix", "waiting", "waiting.at", ...back])
    // Writing to a Done issue's agent is being there too: its tab doesn't go for being quiet now.
    else if (issue.status === "done" && block) await label({ [SEEN]: new Date().toISOString() }, ["waiting", "waiting.at", ...back])
    else if (issue.waitingYou || issue.approved) await label({}, [...(issue.waitingYou ? ["waiting", "waiting.at"] : []), ...back])
    const resume = this.choice(issue).resurrect && !(issue.status === "done" && this.store.labelOf(issue.id, "followed"))
    const what = onWrite({ status: issue.status, block, running: !!block && this.rows.has(block), resume })
    if (what === "send") {
      enqueue({ kind: "send", issue: issue.id, text: agentText, upto: m.id })
      return "sent"
    }
    // Its tab closed: the screen asks whether to resurrect it or re-assign it, and either gets this.
    if (what === "ask") return "stopped"
    // Done, its tab closed by the clear-up: it comes back, told so, with what he wrote (the runner).
    if (what === "revive" && cwd) return enqueue({ kind: "resurrect", issue: issue.id, cwd }), "revived"
    return null
  }

  /** Jacob has a Done issue's answer on his screen (DEV-10120): reading it was all there was to do, so
   *  it leaves Needs you, and the runner clears up after a quiet while (src/leftover.ts). */
  async seen(issue: Issue) {
    if (answered(issue)) await this.store.label(issue.id, { [SEEN]: new Date().toISOString() }, ["waiting", "waiting.at"]).catch((err) => this.say(`couldn't mark ${issue.key}'s answer read: ${whyOf(err)}`))
  }

  /** What a Done issue whose agent isn't running says of writing to it (DEV-828): the thread's state
   *  line, and the status line while he types. Null for any other issue, or one with no agent. */
  afterDone(issue: Issue): { line: string; hint: string } | null {
    if (issue.status !== "done" || !issue.agent) return null
    const block = this.blockOf(issue)
    if (block && this.rows.has(block)) return null
    const resume = this.choice(issue).resurrect
    const f = this.store.labelOf(issue.id, "followed")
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

  /** What bringing back the issue's agent offers, whatever its live state says: a message() that
   *  found no agent asks this even while a turn is still open on the board (its tab closed mid-turn,
   *  or the runner is down and hasn't seen it end). */
  choice = (issue: Issue): Choice => choiceFor(parseResume(this.store.labelOf(issue.id, RESUME)))

  /** Brings back the issue's agent in the same conversation (queued: the runner does it): one still
   *  running is only brought into view (focused). Null, with the screen saying why, when it can't. */
  resurrect(issue: Issue, cwd: string): "queued" | "focused" | null {
    const block = this.blockOf(issue)
    if (block && this.rows.has(block)) return void this.goTo(issue), "focused"
    if (!parseResume(this.store.labelOf(issue.id, RESUME))) {
      this.local = `${issue.key}'s agent has no conversation to resume: A re-assigns it`
      this.changed()
      return null
    }
    enqueue({ kind: "resurrect", issue: issue.id, cwd })
    return "queued"
  }

  /** One of the agent's own commands (/model opus): typed into its pane by the runner, never put on
   *  the board. It isn't a turn, so the issue isn't marked working. */
  async command(issue: Issue, text: string): Promise<boolean> {
    const block = this.blockOf(issue)
    if (!block || !this.rows.has(block)) {
      this.local = `${issue.key} has no running agent for ${text.split(" ")[0]}`
      this.changed()
      return false
    }
    enqueue({ kind: "command", issue: issue.id, text })
    return true
  }

  async goTo(issue: Issue) {
    const block = this.blockOf(issue)
    const row = block ? this.rows.get(block) : undefined
    if (!row) return void ((this.local = `${issue.key} has no running agent`), this.changed())
    await focus(row).catch((err) => ((this.local = (err as Error).message), this.changed()))
  }
}

/** What became of a message to an issue's agent: sent; its tab closed (the screen asks what to do);
 *  a Done issue's agent being brought back (DEV-828); the board didn't take it, and why, so nothing
 *  happened (DEV-10164); or nothing more (only posted). */
export type Written = "sent" | "stopped" | "revived" | { refused: string } | null

/** Whether the issue waits on Jacob's own review: In Review, past any reviewer agent, not handed
 *  to the team, not landing. */
export const hisReview = (i: Issue) => i.status === "review" && i.review !== "agent" && i.review !== "team" && i.review !== "handoff" && !i.merging

/** What the worker gets of a question Jacob asks while he has its review: answer it, and leave the
 *  work as it is, since he hasn't asked for changes. */
export const questionForWorker = (text: string) => `${text}\n\n(Your work is in Jacob's review. This is a question, not a request for changes: answer it, and change nothing unless he asks.)`

/** What the worker gets when Jacob asks for changes in his review. */
export const changesForWorker = (text: string) => `Jacob asks for changes:\n\n${text}`

/** The installed hunk-open's text (the first on the PATH), or null when there is none. */
function hunkOpenScript(): string | null {
  for (const d of (process.env.PATH ?? "").split(":")) {
    try {
      return readFileSync(join(d, "hunk-open"), "utf8")
    } catch {}
  }
  return null
}

/** Why Jacob's Hunk notes won't reach the issue's agent, or null when they will: it isn't running,
 *  or the installed hunk-open predates HUNK_AGENT (the dotfiles' agent-send then picks the
 *  session's listener, maybe another agent). */
export function notesWarning(issue: Issue, running: boolean, hunkOpen: string | null): string | null {
  if (!running) return `${issue.key}'s agent isn't running, so Hunk sends your notes to this session's listener, not to it`
  if (hunkOpen !== null && !hunkOpen.includes("HUNK_AGENT")) return `this hunk-open can't send notes to ${issue.key}'s agent (it needs the dotfiles' HUNK_AGENT change): they go to this session's listener`
  return null
}
