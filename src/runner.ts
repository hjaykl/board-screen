// The runner: the always-on half of the screen (DEV-176), so agents' work reaches the board with the
// screen closed. Once a second it lists the agent panes (Rex), and for each issue with an agent
// (label rex.block) keeps its turn (label turn.at, src/turns.ts): when a turn ends, the agent's final
// reply is posted to the issue's thread (labelled author=<profile>) and the issue is marked
// waiting=you. It also does what the screen asks through the queue (src/requests.ts): start an agent,
// send it a message or a command, and clear up after it when the issue is done.
//
// Done completes an issue's task (DEV-106), so what needs it turns ready: the runner completes the
// task of every issue in Done whose task isn't completed, whoever moved it there and whenever (which
// also completed the ones in Done before this), and moves what that frees from Backlog to Todo.
//
// Everything it needs to carry on after a restart is on the board (turn.at) or in the queue, so a
// restarted runner neither misses a turn that ended while it was down nor posts one twice.

import { answer, closeTab, listAgents, send, spawn, type AgentRow, type Profile } from "./agents"
import { branchOf, needsCompleting, sessionName, unblocked, type Issue } from "./model"
import { done, pending, writeStatus, type Request } from "./requests"
import type { Store } from "./store"
import { judge, replyKey, TURN } from "./turns"
import * as worktrees from "./worktrees"

export class Runner {
  private rows = new Map<string, AgentRow>()
  private posting = new Set<string>() // blocks whose reply is being posted
  private completing = new Set<string>() // issues whose task is being completed
  private retryAt = new Map<string, number>() // issues whose task couldn't complete: when to try again
  private running = false
  private error: string | null = null
  private errorAt: number | null = null

  constructor(
    private store: Store,
    private profiles: Record<string, Profile>,
    private stateDir?: string,
  ) {}

  /** Looks once a second until stopped. Never two looks at once: a slow start waits for the last. */
  async run() {
    this.running = true
    while (this.running) {
      const t = Date.now()
      await this.tick()
      await Bun.sleep(Math.max(0, 1000 - (Date.now() - t)))
    }
  }
  stop() {
    this.running = false
  }

  private fail(why: string) {
    this.error = why
    this.errorAt = Date.now()
    console.error(`${new Date().toISOString()} ${why}`)
  }
  private log(what: string) {
    console.log(`${new Date().toISOString()} ${what}`)
  }

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, "rex.block")

  async tick() {
    try {
      this.rows = new Map((await listAgents()).map((r) => [r.block_id, r]))
      this.turns()
      this.settle()
      for (const q of pending(this.stateDir)) {
        await this.handle(q.req).catch((err) => this.fail(`couldn't ${q.req.kind} on #${q.req.issue}: ${(err as Error).message}`))
        done(q)
      }
    } catch (err) {
      this.fail(`couldn't list agents: ${(err as Error).message}`)
    }
    if (this.store.error) {
      this.fail(this.store.error)
      this.store.error = null
    }
    writeStatus({ pid: process.pid, beat: Date.now(), error: this.error, errorAt: this.errorAt }, this.stateDir)
  }

  private turns() {
    const now = Date.now()
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      if (!block || this.posting.has(block)) continue
      const row = this.rows.get(block)
      const turnAt = this.store.labelOf(issue.id, TURN)
      const what = judge({ turnAt, state: row ? (row.state ?? "idle") : "gone", since: row?.since, now })
      if (what === "start") void this.store.label(issue.id, { [TURN]: new Date(now).toISOString() })
      else if (what === "end") {
        this.posting.add(block)
        void this.finished(issue, block, row?.state ?? "gone", turnAt!).finally(() => this.posting.delete(block))
      }
    }
  }

  private async finished(issue: Issue, block: string, state: string, turnAt: string) {
    let text = ""
    try {
      text = (await answer(block)).trim()
    } catch (err) {
      if (state !== "gone") this.fail(`couldn't read ${issue.key}'s reply: ${(err as Error).message}`)
    }
    if (state === "error" && !text) text = "(the agent stopped with an error; its tab has the details)"
    if (state === "gone" && !text) return void (await this.store.label(issue.id, {}, [TURN]))
    if (!text) this.fail(`couldn't read ${issue.key}'s reply from its transcript; gt shows its tab`)
    if (text) {
      const m = await this.store.reply(issue.id, text, { author: issue.agent ?? "agent" }, replyKey(block, turnAt))
      if (!m) return // the store's error says why; the turn stays open, so the next look tries again
      this.log(`posted ${issue.key}'s reply`)
    }
    await this.store.label(issue.id, { waiting: "you", "waiting.at": new Date().toISOString() }, [TURN])
  }

  /** Completes the tasks of issues in Done. One that fails is tried again a minute later. */
  private settle() {
    const now = Date.now()
    for (const issue of this.store.issues()) {
      if (!needsCompleting(issue.status, this.store.taskState(issue.id))) continue
      if (this.completing.has(issue.id) || (this.retryAt.get(issue.id) ?? 0) > now) continue
      this.completing.add(issue.id)
      void this.complete(issue).finally(() => this.completing.delete(issue.id))
    }
  }

  /** Completes an issue's task, then moves each issue that waited only on it from Backlog to Todo:
   *  Todo is what's ready to start, and what waits lives in Backlog with its needs set. */
  async complete(issue: Issue) {
    try {
      const { dropped } = await this.store.completeTask(issue.id)
      this.retryAt.delete(issue.id)
      this.log(`completed ${issue.key}'s task${dropped.length ? `, dropping what it needed: ${dropped.map((d) => `#${d}`).join(" ")}` : ""}`)
    } catch (err) {
      this.retryAt.set(issue.id, Date.now() + 60000)
      return this.fail(`${issue.key} is done, but its task couldn't complete: ${(err as Error).message}`)
    }
    try {
      for (const d of await this.store.dependents(issue.id)) {
        if (d.labels?.status !== "backlog" || d.deleted || !d.task) continue
        const free = d.task.state === "ready" || (d.task.state === "waiting" && unblocked(d.task.needs, (n) => n === issue.id || this.store.taskState(n) === "completed"))
        if (!free) continue
        await this.store.label(d.id, { status: "todo" })
        this.log(`${this.issue(d.id)?.key ?? `#${d.id}`} needs nothing open now: Backlog → Todo`)
      }
    } catch (err) {
      this.fail(`${issue.key}'s task completed, but couldn't check what waited on it: ${(err as Error).message}`)
    }
  }

  private issue(id: string): Issue | null {
    return this.store.issues().find((i) => i.id === id) ?? null
  }

  async handle(req: Request) {
    const issue = this.issue(req.issue)
    if (!issue) throw new Error("no such issue on the board")
    if (req.kind === "assign") return this.assign(issue, req.profile, req.cwd)
    if (req.kind === "clearUp") return this.clearUp(issue, req.cwd)
    const block = this.blockOf(issue)
    if (!block || !this.rows.has(block)) throw new Error(`${issue.key}'s agent isn't running`)
    if (req.kind === "command") return void (await send(block, req.text))
    // A message opens a turn first, so its end is after it.
    await this.store.label(issue.id, { [TURN]: new Date().toISOString() })
    try {
      await send(block, req.text)
      this.log(`sent ${issue.key} a message`)
    } catch (err) {
      await this.store.label(issue.id, {}, [TURN])
      throw err
    }
  }

  /** Starts an agent on an issue, briefed with the issue and its thread so far. */
  private async assign(issue: Issue, profileName: string, cwd: string) {
    const profile = this.profiles[profileName]
    if (!profile) throw new Error(`no agent profile named ${profileName}`)
    // Its own worktree on its own branch (a sub-issue's starts from its parent's).
    const wt = await worktrees.ensure(cwd, branchOf(issue.id), issue.parent ? branchOf(issue.parent) : null)
    const replies = await this.store.thread(issue.id)
    const brief = [
      `You're working on ${issue.key}: ${issue.title}`,
      issue.body,
      replies.length ? "The thread so far:\n" + replies.map((r) => `${r.who}: ${r.text}`).join("\n\n") : "",
      wt ? `This folder is your own git worktree, on branch ${wt.branch}${wt.base ? ` (from ${wt.base})` : ""}: commit your work there. Other agents work in other worktrees of the repo.` : "",
      "Work in this folder. Messages from Jacob reach you here, sent from his board. When you finish a turn, end with a short reply for him: it is posted to the issue's thread. If you need a decision from him, ask it as your last message.",
    ]
      .filter(Boolean)
      .join("\n\n")
    const started = new Date().toISOString()
    const r = await spawn({ profile, cwd: wt?.path ?? cwd, label: issue.key, brief, session: sessionName(issue, this.parentOf(issue)) })
    const status = issue.status === "todo" || issue.status === "backlog" ? "progress" : issue.status
    await this.store.label(issue.id, { agent: profileName, "rex.block": r.block_id, [TURN]: started, ...(wt ? { branch: wt.branch } : {}), status }, ["waiting", "waiting.at"])
    this.log(`started ${profileName} on ${issue.key}`)
  }

  private parentOf(issue: Issue): Issue | null {
    const p = issue.parent
    return p ? (this.store.issues().find((i) => i.id === p || i.key === p) ?? null) : null
  }

  /** The issue is done, so its agent's work is over: its tab closes (that one tab, never its
   *  session) and its worktree goes (the branch stays). A worktree with uncommitted changes stays,
   *  and so does its tab, with an error saying so. `cwd` is the issue's repo. */
  private async clearUp(issue: Issue, cwd: string) {
    const block = this.blockOf(issue)
    const branch = this.store.labelOf(issue.id, "branch")
    const fail = (what: string, err: unknown) => this.fail(`${issue.key} is done, but ${what}: ${(err as Error).message}`)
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
        await this.store.label(issue.id, {}, ["rex.block", TURN])
      } catch (err) {
        return fail("its tab didn't close", err)
      }
    }
    if (branch) await worktrees.remove(cwd, branch).catch((err) => fail("its worktree stays", err))
    this.log(`cleared up after ${issue.key}`)
  }
}
