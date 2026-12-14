// Ties the board to its agents. Once a second it lists the agent panes (Rex), and for each issue
// with an agent (label rex.block):
//   - while the agent works: its live steps, held here only (never written to the board);
//   - when its turn ends: its final reply is posted to the issue's thread (labelled author=<profile>)
//     and the issue is marked waiting=you.
// It also does what the screen asks of agents: start one on an issue, send it a message, and clear
// up after it when the issue is done (until the runner, DEV-176, takes that over).

import { answer, closeTab, focus, listAgents, send, spawn, steps, type AgentRow, type Profile, type Step } from "./agents"
import { branchOf, sessionName, type Issue, type Status } from "./model"
import type { Store } from "./store"
import * as worktrees from "./worktrees"

// state: working, blocked (stopped at a question in its tab: msg says which), done, error, idle, gone
export type Live = { row: AgentRow | null; state: string; msg: string | null; since: number; steps: Step[] }

export class Watcher {
  private rows = new Map<string, AgentRow>()
  private prev = new Map<string, string>() // block → its state at the last look
  private since = new Map<string, number>() // block → when it started working
  // block → when the screen started a turn (a start or a message). The turn has ended once Rex
  // reports done/blocked/error set after that moment: the state before it is the last turn's.
  private awaiting = new Map<string, number>()
  private stepsOf = new Map<string, Step[]>()
  private first = true
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<() => void>()
  error: string | null = null
  version = 0

  constructor(private store: Store, private profiles: Record<string, Profile>) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private changed() {
    this.version++
    for (const fn of this.listeners) fn()
  }

  start() {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), 1000)
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
  }

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, "rex.block")

  live(issue: Issue): Live | null {
    const block = this.blockOf(issue)
    if (!block) return null
    const row = this.rows.get(block) ?? null
    const raw = row ? (row.state ?? "idle") : "gone"
    const state = raw === "blocked" ? "blocked" : this.awaiting.has(block) ? "working" : raw
    return { row, state, msg: row?.msg ?? null, since: this.since.get(block) ?? Date.now(), steps: this.stepsOf.get(block) ?? [] }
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
    for (const i of this.store.issues()) if (this.live(i)?.state === "working") out.add(i.id)
    return out
  }

  private async tick() {
    let rows: AgentRow[]
    try {
      rows = await listAgents()
      if (this.error?.startsWith("couldn't list agents")) this.error = null
    } catch (err) {
      this.error = `couldn't list agents: ${(err as Error).message}`
      this.changed()
      return
    }
    this.rows = new Map(rows.map((r) => [r.block_id, r]))
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      if (!block) continue
      const row = this.rows.get(block)
      const state = row ? (row.state ?? "idle") : "gone"
      const was = this.prev.get(block)
      this.prev.set(block, state)
      const asked = this.awaiting.get(block)
      const settledAfter = asked !== undefined && row?.since !== undefined && Date.parse(row.since) > asked
      // A turn ends at done or error. Blocked is a question in the agent's tab (trust, a permission):
      // the turn goes on once Jacob answers it there, and nothing of it goes on the board.
      const over = state === "done" || state === "error"
      const ended =
        asked !== undefined
          ? (settledAfter && over) || (state === "gone" && Date.now() - asked > 15000)
          : (was === "working" || was === "blocked") && over && !this.first
      if (state === "working" || (asked !== undefined && !ended)) {
        if (was !== "working" && asked === undefined) this.since.set(block, Date.now())
        if (row) this.stepsOf.set(block, steps(row))
      } else if (ended) {
        this.awaiting.delete(block)
        // the turn ended: keep its final reply, drop its steps
        this.stepsOf.delete(block)
        void this.finished(issue, block, state)
      }
    }
    this.first = false
    this.changed()
  }

  private async finished(issue: Issue, block: string, state: string) {
    let text = ""
    try {
      text = (await answer(block)).trim()
    } catch (err) {
      text = ""
      this.error = `couldn't read ${issue.key}'s reply: ${(err as Error).message}`
      this.changed()
    }
    if (state === "error" && !text) text = "(the agent stopped with an error; its tab has the details)"
    if (state === "gone" && !text) return
    if (!text && !this.error) {
      this.error = `couldn't read ${issue.key}'s reply from its transcript; gt shows its tab`
      this.changed()
    }
    if (text) await this.store.reply(issue.id, text, { author: issue.agent ?? "agent" })
    await this.store.label(issue.id, { waiting: "you", "waiting.at": new Date().toISOString() })
  }

  /** Starts an agent on an issue, briefed with the issue and its thread so far. */
  async assign(issue: Issue, profileName: string, cwd: string) {
    const profile = this.profiles[profileName]
    if (!profile) return void (this.error = `no agent profile named ${profileName}`)
    // Its own worktree on its own branch (a sub-issue's starts from its parent's).
    let wt: worktrees.Worktree | null = null
    try {
      wt = await worktrees.ensure(cwd, branchOf(issue.id), issue.parent ? branchOf(issue.parent) : null)
    } catch (err) {
      this.error = `couldn't make ${issue.key}'s worktree: ${(err as Error).message}`
      return this.changed()
    }
    const replies = this.store.replies(issue.id) ?? []
    const brief = [
      `You're working on ${issue.key}: ${issue.title}`,
      issue.body,
      replies.length ? "The thread so far:\n" + replies.map((r) => `${r.who}: ${r.text}`).join("\n\n") : "",
      wt ? `This folder is your own git worktree, on branch ${wt.branch}${wt.base ? ` (from ${wt.base})` : ""}: commit your work there. Other agents work in other worktrees of the repo.` : "",
      "Work in this folder. Messages from Jacob reach you here, sent from his board. When you finish a turn, end with a short reply for him: it is posted to the issue's thread. If you need a decision from him, ask it as your last message.",
    ]
      .filter(Boolean)
      .join("\n\n")
    try {
      const r = await spawn({ profile, cwd: wt?.path ?? cwd, label: issue.key, brief, session: sessionName(issue, this.parentOf(issue)) })
      await this.store.label(issue.id, { agent: profileName, "rex.block": r.block_id, ...(wt ? { branch: wt.branch } : {}), status: issue.status === "todo" || issue.status === "backlog" ? "progress" : issue.status }, ["waiting", "waiting.at"])
      this.awaiting.set(r.block_id, Date.now())
      this.since.set(r.block_id, Date.now())
    } catch (err) {
      this.error = `couldn't start ${profileName}: ${(err as Error).message}`
    }
    this.changed()
  }

  private parentOf(issue: Issue): Issue | null {
    const p = issue.parent
    return p ? (this.store.issues().find((i) => i.id === p || i.key === p) ?? null) : null
  }

  /** Moves an issue to a status. Into done, its agent's work is over: its tab closes (that one tab,
   *  never its session) and its worktree goes (the branch stays). A worktree with uncommitted
   *  changes stays, and so does its tab, with an error saying so. `cwd` is the issue's repo. */
  async move(issue: Issue, status: Status, cwd: string) {
    if (status === issue.status) return
    await this.store.label(issue.id, { status }, status === "done" ? ["waiting", "waiting.at"] : [])
    if (status === "done") await this.clearUp(issue, cwd)
  }

  private async clearUp(issue: Issue, cwd: string) {
    const block = this.blockOf(issue)
    const branch = this.store.labelOf(issue.id, "branch")
    const fail = (what: string, err: unknown) => ((this.error = `${issue.key} is done, but ${what}: ${(err as Error).message}`), this.changed())
    if (branch) {
      // Before the tab closes, so a worktree that can't go keeps its agent too.
      try {
        await worktrees.removable(cwd, branch)
      } catch (err) {
        return fail("its worktree and tab stay", err)
      }
    }
    if (block) {
      try {
        await closeTab(block, this.rows.get(block)?.session_id)
        this.awaiting.delete(block)
        this.stepsOf.delete(block)
        await this.store.label(issue.id, {}, ["rex.block"])
      } catch (err) {
        return fail("its tab didn't close", err)
      }
    }
    if (branch) await worktrees.remove(cwd, branch).catch((err) => fail("its worktree stays", err))
    this.changed()
  }

  /** Jacob's message: onto the board, then to the issue's agent if it has one (as `agentText` when
   *  given: his words plus what his @mentions refer to). */
  async message(issue: Issue, text: string, agentText = text) {
    await this.store.reply(issue.id, text)
    const block = this.blockOf(issue)
    if (issue.waitingYou) await this.store.label(issue.id, {}, ["waiting", "waiting.at"])
    if (!block) return
    if (!this.rows.has(block)) {
      this.error = `${issue.key}'s agent isn't running (its tab was closed); your message is on the board`
      return this.changed()
    }
    try {
      await send(block, agentText)
      this.awaiting.set(block, Date.now())
      this.since.set(block, Date.now())
    } catch (err) {
      this.error = `couldn't send to ${issue.key}'s agent: ${(err as Error).message}`
    }
    this.changed()
  }

  /** One of the agent's own commands (/model opus): typed into its pane, never put on the board.
   *  It isn't a turn, so the issue isn't marked working. */
  async command(issue: Issue, text: string): Promise<boolean> {
    const block = this.blockOf(issue)
    const fail = (why: string) => ((this.error = why), this.changed(), false)
    if (!block || !this.rows.has(block)) return fail(`${issue.key} has no running agent for ${text.split(" ")[0]}`)
    try {
      await send(block, text)
      return true
    } catch (err) {
      return fail(`couldn't send ${text.split(" ")[0]} to ${issue.key}'s agent: ${(err as Error).message}`)
    }
  }

  async goTo(issue: Issue) {
    const block = this.blockOf(issue)
    const row = block ? this.rows.get(block) : undefined
    if (!row) return void ((this.error = `${issue.key} has no running agent`), this.changed())
    await focus(row).catch((err) => ((this.error = (err as Error).message), this.changed()))
  }
}
