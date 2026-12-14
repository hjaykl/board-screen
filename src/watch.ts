// The screen's view of the agents. Once a second it lists the agent panes (Rex) for what only shows
// while the screen is open: each agent's state and live steps (never written to the board). Turns,
// replies and waiting=you are the runner's (src/runner.ts); what the screen asks of agents goes to
// the runner through the queue (src/requests.ts), and the screen starts the runner when none runs.

import { focus, listAgents, steps, type AgentRow, type Step } from "./agents"
import { andList, cantMove, type Issue, type Status } from "./model"
import { enqueue, readStatus, runnerPid, startRunner } from "./requests"
import type { Store } from "./store"
import { TURN } from "./turns"
import * as worktrees from "./worktrees"

// state: working, blocked (stopped at a question in its tab: msg says which), done, error, idle, gone
export type Live = { row: AgentRow | null; state: string; msg: string | null; since: number; steps: Step[] }

const RESTART_EVERY = 20000 // after starting the runner, how long to give it before starting another

export class Watcher {
  private rows = new Map<string, AgentRow>()
  private stepsOf = new Map<string, Step[]>()
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<() => void>()
  private local: string | null = null
  private runnerError: { text: string; at: number } | null = null
  private seenUntil = Date.now() // runner errors up to here are dismissed
  private startedAt = 0
  runner: "running" | "starting" | "down" = "starting"
  version = 0

  constructor(private store: Store) {}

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
    for (const i of this.store.issues()) if (this.live(i)?.state === "working" || this.reviewing(i)) out.add(i.id)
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

  /** Reads the runner's heartbeat, and starts it when none is running. */
  private keepRunner() {
    const s = readStatus()
    if (s?.error && s.errorAt) this.runnerError = { text: s.error, at: s.errorAt }
    if (runnerPid() !== null) return void (this.runner = "running")
    if (Date.now() - this.startedAt < RESTART_EVERY) return void (this.runner = "starting")
    this.runner = "starting"
    this.startedAt = Date.now()
    startRunner().catch((err) => {
      this.runner = "down"
      this.local = `the runner isn't running and couldn't be started: ${(err as Error).message}`
      this.changed()
    })
  }

  /** Starts an agent on an issue (the runner does it). */
  async assign(issue: Issue, profileName: string, cwd: string) {
    enqueue({ kind: "assign", issue: issue.id, profile: profileName, cwd })
  }

  /** Asks the reviewer to review the issue now (the runner starts it): a first review. */
  review(issue: Issue, cwd: string): boolean {
    const block = this.store.labelOf(issue.id, "review.block")
    if (block && this.rows.has(block)) {
      this.local = `${issue.key} is already being reviewed`
      this.changed()
      return false
    }
    enqueue({ kind: "review", issue: issue.id, cwd })
    return true
  }

  /** What stands in the way of moving an issue to Done, as a question for Jacob, and the needs a
   *  yes drops: its task still waits on others (DEV-15 still waits on DEV-12), or its branch has
   *  commits that aren't on main, so its work would be left on a branch nobody looks at. Null when
   *  nothing does. `cwd` is the issue's repo. */
  async beforeDone(issue: Issue, cwd: string): Promise<{ question: string; drop: string[] } | null> {
    const why: string[] = []
    const drop = this.store.openNeeds(issue.id)
    if (drop.length) why.push(`${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}`)
    const branch = this.store.labelOf(issue.id, "branch")
    if (branch) {
      try {
        const u = await worktrees.unmerged(cwd, branch)
        if (u?.commits) why.push(`${branch} has ${u.commits} commit${u.commits === 1 ? "" : "s"} not on ${u.base}`)
      } catch (err) {
        why.push(`couldn't tell whether ${branch} is on main (${(err as Error).message})`)
      }
    }
    return why.length ? { question: `${why.join(", and ")}: Done anyway?`, drop } : null
  }

  /** Moves an issue to a status. Into done, the runner completes its task (what needs it turns
   *  ready) and clears up after its agent: its tab closes and its worktree goes (the branch stays).
   *  `drop` are needs Jacob said to drop: they go first, and the thread says which. Out of done it
   *  can't: the screen says so. `cwd` is the issue's repo. */
  async move(issue: Issue, status: Status, cwd: string, drop: string[] = []) {
    if (status === issue.status) return
    const why = cantMove(issue.status, status)
    if (why) return void ((this.local = `${issue.key} ${why}`), this.changed())
    if (status === "done" && drop.length) {
      try {
        await this.store.dropNeeds(issue.id)
      } catch (err) {
        this.local = `${issue.key} stays where it is: couldn't drop what it waits on: ${(err as Error).message}`
        return this.changed()
      }
      const them = andList(drop.map((n) => this.store.keyOf(n)))
      await this.store.reply(issue.id, `Moved to Done while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`)
    }
    await this.store.label(issue.id, { status }, status === "done" ? ["waiting", "waiting.at", "review", "review.fix"] : [])
    const leftover = this.blockOf(issue) || this.store.labelOf(issue.id, "branch") || this.store.labelOf(issue.id, "review.block")
    if (status === "done" && leftover) enqueue({ kind: "clearUp", issue: issue.id, cwd })
  }

  /** Jacob's message: onto the board, then (by the runner) to the issue's agent if it has one (as
   *  `agentText` when given: his words plus what his @mentions refer to). */
  async message(issue: Issue, text: string, agentText = text) {
    await this.store.reply(issue.id, text)
    const block = this.blockOf(issue)
    if (issue.waitingYou) await this.store.label(issue.id, {}, ["waiting", "waiting.at"])
    if (!block) return
    if (!this.rows.has(block)) {
      this.local = `${issue.key}'s agent isn't running (its tab was closed); your message is on the board`
      return this.changed()
    }
    enqueue({ kind: "send", issue: issue.id, text: agentText })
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
