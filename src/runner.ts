// The runner: the always-on half of the screen (DEV-176), so agents' work reaches the board with the
// screen closed. Once a second it lists the agent panes (Rex), and for each issue with an agent
// (label rex.block) keeps its turn (label turn.at, src/turns.ts): when a turn ends, the agent's final
// reply is posted to the issue's thread (labelled author=<profile>) and the issue is marked
// waiting=you. It also does what the screen asks through the queue (src/requests.ts): start an agent,
// send it a message or a command, clear up after it when the issue is done, and hand an issue to
// review when its agent says it is finished (`issue ready`, src/issue-main.ts).
//
// Done completes an issue's task (DEV-106), so what needs it turns ready: the runner completes the
// task of every issue in Done whose task isn't completed, whoever moved it there and whenever (which
// also completed the ones in Done before this).
//
// Everything it needs to carry on after a restart is on the board (turn.at) or in the queue, so a
// restarted runner neither misses a turn that ended while it was down nor posts one twice.

import { join } from "node:path"
import { answer, closeTab, listAgents, send, spawn, type AgentRow, type Profile } from "./agents"
import { andList, branchOf, needsCompleting, sessionName, type Issue } from "./model"
import { done, pending, writeStatus, type Request } from "./requests"
import type { Store } from "./store"
import { judge, replyKey, TURN } from "./turns"
import * as worktrees from "./worktrees"

const ISSUE_CLI = join(new URL("..", import.meta.url).pathname, "bin/issue")

export class Runner {
  private rows = new Map<string, AgentRow>()
  private posting = new Set<string>() // blocks whose reply is being posted
  private completing = new Set<string>() // issues whose task is being completed
  private retryAt = new Map<string, number>() // issues whose task couldn't complete: when to try again
  private told = new Set<string>() // done issues still waiting, told in their thread: <id>:<needs>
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

  /** Completes the tasks of issues in Done. One that fails is tried again a minute later. One whose
   *  task still waits for another is left open (only Jacob drops a need, when the screen asks him),
   *  and its thread says so; it completes once what it waits on does. */
  private settle() {
    const now = Date.now()
    for (const issue of this.store.issues()) {
      const state = this.store.taskState(issue.id)
      if (!needsCompleting(issue.status, state)) continue
      if (state === "waiting") {
        this.tellWaiting(issue)
        continue
      }
      if (this.completing.has(issue.id) || (this.retryAt.get(issue.id) ?? 0) > now) continue
      this.completing.add(issue.id)
      void this.complete(issue).finally(() => this.completing.delete(issue.id))
    }
  }

  /** Says once in a done issue's thread that its task still waits, so it isn't completed. The
   *  board's idempotency key keeps a restarted runner from saying it again for the same needs. */
  private tellWaiting(issue: Issue) {
    const needs = this.store.openNeeds(issue.id)
    const key = `${issue.id}:${needs.join(",")}`
    if (!needs.length || this.told.has(key)) return
    this.told.add(key)
    const them = andList(needs.map((n) => this.store.keyOf(n)))
    const text = `${issue.key} is in Done but still waits on ${them}, so its task isn't completed and what needs ${issue.key} keeps waiting. It completes once ${them} ${needs.length === 1 ? "does" : "do"}.`
    void this.store.reply(issue.id, text, { author: "runner" }, `waits-${key}`).then((m) => {
      if (m) this.log(`told ${issue.key}'s thread it still waits on ${them}`)
      else this.told.delete(key)
    })
  }

  /** Completes an issue's task. What needs it stays in its column: nothing leaves Backlog by itself. */
  async complete(issue: Issue) {
    try {
      await this.store.completeTask(issue.id)
      this.retryAt.delete(issue.id)
      this.log(`completed ${issue.key}'s task`)
    } catch (err) {
      this.retryAt.set(issue.id, Date.now() + 60000)
      this.fail(`${issue.key} is done, but its task couldn't complete: ${(err as Error).message}`)
    }
  }

  private issue(id: string): Issue | null {
    return this.store.issues().find((i) => i.id === id || i.key === id) ?? null
  }

  async handle(req: Request) {
    if (req.kind === "ready") return this.ready(req)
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

  /** The agent says its work is finished: its summary goes on the thread (labelled kind=summary,
   *  posted once however often the request is tried) and the issue moves to In Review. */
  private async ready(req: Extract<Request, { kind: "ready" }>) {
    const issue = (req.block ? this.store.issues().find((i) => this.blockOf(i) === req.block) : undefined) ?? this.issue(req.issue)
    if (!issue) throw new Error(req.block ? `no issue has the agent in ${req.block}` : "no such issue on the board")
    if (issue.status === "done" || issue.status === "canceled") throw new Error(`${issue.key} is already ${issue.status}`)
    const text = req.text.trim()
    if (!text) throw new Error("ready needs a summary of what changed")
    const m = await this.store.reply(issue.id, text, { author: issue.agent ?? "agent", kind: "summary" }, `ready:${req.id}`)
    if (!m) {
      const why = this.store.error ?? "couldn't post the summary"
      this.store.error = null // said once, by this request's failure
      throw new Error(why)
    }
    await this.store.label(issue.id, { status: "review" })
    this.log(`${issue.key} is ready for review`)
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
      `When the work is finished (committed, tests passing), hand it off by running \`${ISSUE_CLI} ready "what changed"\`: the issue moves to In Review with that summary posted to its thread, so write it for Jacob's review (what changed, how you checked it, anything left). Only you can say it is finished: a turn that ends without it leaves the issue In Progress, so don't run it while you still have a question or work left.`,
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
