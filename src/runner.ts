// The runner: the always-on half of the screen (DEV-176), so agents' work reaches the board with the
// screen closed. Once a second it lists the agent panes (Rex), and for each issue with an agent
// (label rex.block) keeps its turn (label turn.at, src/turns.ts): when a turn ends, the agent's final
// reply is posted to the issue's thread (labelled author=<profile>) and the issue is marked
// waiting=you. It also does what the screen asks through the queue (src/requests.ts): start an agent,
// send it a message or a command, clear up after it when the issue is done, and hand an issue to
// review when its agent says it is finished (`issue ready`, src/issue-main.ts).
//
// Starting work (DEV-366, src/starting.ts): A only assigns (label agent). On every look the runner
// starts the agent of each issue in Todo that is assigned, has no agent and nothing open it waits on,
// a few per project at once (its root's label agents, default 3), oldest first, briefed with what its
// finished blockers did.
//
// Done completes an issue's task (DEV-106), so what needs it turns ready: the runner completes the
// task of every issue in Done whose task isn't completed, whoever moved it there and whenever (which
// also completed the ones in Done before this).
//
// Agent review (src/review.ts): a reviewer agent (the config's reviewer profile) reviews in the
// issue's worktree with a fresh context, when its agent hands it off (`issue ready`) or Jacob asks
// (R). Its turn is kept as a worker's (labels review.block, review.at); when it ends its verdict is
// posted, its tab closes, and the findings go to the worker (back to In Progress; label review.fix,
// so its next hand-off is the next round) or the issue comes to Jacob.
//
// Stages (DEV-180, src/review.ts): the project's root turns agent review, Jacob's review and the team
// stage on or off (labels review.agent, review.you, review.team). A hand-off goes to the first stage
// that's on, an approval to the next; past the last, with the team stage off, it lands.
//
// Jacob's approval (`a`, src/land.ts): where the project has no team stage (its root's label
// review.team off or unset), approving is the merge. The issue's branch is rebased onto main (a
// sub-issue's onto its parent's branch, the base its review diffed against) in its
// worktree, the project's tests run, main is fast-forwarded (pushed first when the root says push=true),
// and the issue goes to Done, which clears up as usual. A rebase or tests that fail land nothing: the
// issue goes back to In Progress, to the same agent, with the error in the thread. Where the team
// stage is on, approving hands it to the team (label review=team; the PR is DEV-188). One landing
// at a time per repo, in the background, so turns are still watched while tests run (label merge).
// His approval stands through such a fix (DEV-10841, src/approval.ts; labels approved, approved.at):
// when the reviewer passes it, it lands without a second `a`.
//
// It runs in a Rex tab, and stops (lock released) when that tab is gone (DEV-449): a runner whose
// pane closed is no use to anyone looking for it, and runner-main starts its replacement in a new tab. Its rex calls
// don't lean on its pane (src/agents.ts), so until it notices it still works.
//
// A stopped agent (its tab closed) can be resurrected (DEV-96, src/resurrect.ts): the runner keeps
// each running agent's resume record on its issue (label resume), since Rex forgets it with the
// pane, and opens it again on request, told what Jacob wrote meanwhile (after label sent.upto).
// That includes a Done issue's agent, which Done's clear-up closed (DEV-828): it comes back told the
// issue is Done, and work that needs another landing goes on a follow-up issue it moves onto.
//
// What a Done issue leaves behind goes too (DEV-10120, src/leftover.ts): a brought-back agent's tab
// and worktree once Jacob has seen its answer and it's been quiet a while, and those a clear-up
// couldn't remove, tried again until they go, with the reason on the issue (label leftover).
// A canceled issue is cleared up as Done is, without completing anything, and at once: its agent's
// and reviewer's tabs close mid-work, a clean worktree goes (DEV-10407).
//
// Stuck agents come to Jacob (DEV-624, src/stuck.ts): on every look it judges whether each issue's
// agent has stopped making progress (working past the project's limit, waiting at a prompt in its
// tab, a turn that ended with nothing for Jacob, its tab gone) and keeps the reason on the issue
// (labels stuck, stuck.at, stuck.msg), which puts it in Needs you; it clears when the agent moves on.
//
// It moves itself to new code after a merge (DEV-1071, src/update.ts): at an idle moment (idle()) it
// pauses (pause()) while the new version, started beside it, takes the lock over; it carries on
// (resume()) if that fails, and says so in the merged issue's thread (updateFailed()).
//
// Everything it needs to carry on after a restart is on the board (turn.at) or in the queue, so a
// restarted runner neither misses a turn that ended while it was down nor posts one twice.
//
// A write the board doesn't take throws (DEV-10484, src/writes.ts). One that could work later is tried
// again: by the next look where the look would do it anyway (mark, notTaken), else a couple of times
// on the spot (label, reply). One that never will is said once in the issue's thread and left.

import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { afterFailure, APPROVED, approvedLabels, dropsOf, keepsApproval } from "./approval"
import { answer, closeTab, focusBlock, foreground, listAgents, paneExists, resume, spawn, typeInto, type AgentRow } from "./agents"
import { deliver, Undelivered } from "./deliver"
import { cwdFor, repoProblem, type Config } from "./config"
import { runHook } from "./hooks"
import { land, LandError, tail, type Landed } from "./land"
import { afterNotLanded, approvedBy, landedLabels, landedText, notLandedForWorker, setupFailedText, type Approver } from "./notes"
import { AFTER_DONE, BACK, LEFTOVER, LEFTOVER_AT, leftoverText, mayClear, RETRY_EVERY, SEEN } from "./leftover"
import { andList, branchOf, firstLine, isOn, needsCompleting, parentBranch, repoOf, sessionName, splitText, type Issue, type Status } from "./model"
import { pinnedLink } from "./checkout"
import { done, pending, stateDir, writeAnswer, writeStatus, type Request } from "./requests"
import { threadMarkdown } from "./thread"
import { landedCommits, maxAgents, repoRefusedText, toStart, workerBrief, type BlockerWork, type StartFacts } from "./starting"
import { catchUp, doneBrief, doneWhere, followUpText, inPane, isShell, parseResume, RESUME, resumeCommand, resumeShell, SENT_UPTO, unsent } from "./resurrect"
import { approvalNoteForWorker, cantReview, findingsForWorker, lastVerdict, next, parseVerdict, REVIEW_LABELS, reviewBrief, stageAfter, stagesOf, verdictText, type Stage, type Stages, type Verdict } from "./review"
import type { Store } from "./store"
import { forGood, persist, WAITS, whyOf, WriteError } from "./writes"
import { ASKED, asks, goneFrom, STUCK, STUCK_AT, STUCK_MSG, stuckLabels, stuckNow, workingLimit } from "./stuck"
import { judge, openedAt, replyKey, TURN } from "./turns"
import * as worktrees from "./worktrees"
import { message, send, toAgent } from "./runner/messages"
import { checkout } from "./runner/worktree"
import { clearLeftover, clearUp } from "./runner/clear-up"
import { complete, settle } from "./runner/done"
import { stuck } from "./runner/stuck"
import { askedReview, onward, review, reviews } from "./runner/reviews"
import { approve, landWaiting, unstick } from "./runner/landing"
import { ASKED_TO, Ctx, defaultDeps, ISSUE_CLI, onceStarted, refusal, TURN_NOTE, WAITING, waitsForYou, yourReview, type RunnerConfig, type RunnerDeps } from "./runner/context"

export type { RunnerDeps }

const CATCH_UP_FOR = 120_000 // how long a brought-back agent's pane may take to be listed, for what Jacob wrote meanwhile

export class Runner {
  private c: Ctx
  private running = false
  private paused = false // while a new version is tried beside it (src/update.ts): no looks
  private ticking: Promise<void> | null = null
  private since = Date.now()
  private okAt: number | null = null // the last look that could list the agents
  /** Its pane closed, so it stopped. */
  orphaned = false
  /** Another runner holds the lock, so it stopped. */
  lostLock = false

  constructor(store: Store, config: RunnerConfig, stateDir?: string, worktreeRoot = worktrees.ROOT, deps: Partial<RunnerDeps> = {}) {
    this.c = new Ctx(store, config, defaultDeps(deps), stateDir, worktreeRoot)
  }

  /** Looks once a second until stopped. Never two looks at once: a slow start waits for the last. */
  async run() {
    this.running = true
    while (this.running) {
      const t = Date.now()
      if (!this.paused) {
        this.ticking = this.tick()
        await this.ticking
        this.ticking = null
      }
      if (!this.running) break
      await Bun.sleep(Math.max(0, 1000 - (Date.now() - t)))
    }
  }
  stop() {
    this.running = false
  }

  /** Stops looking (and writing its heartbeat) until resumed, once the look under way has finished:
   *  while a new version is tried beside it, only one runner acts. */
  async pause() {
    this.paused = true
    await this.ticking
  }
  resume() {
    this.paused = false
  }

  /** Nothing of its own in flight (a landing, an agent or reviewer starting, a reply being posted, a
   *  message being delivered, a task completing) and nothing queued: a moment it can hand over to a new version without cutting
   *  anything off. */
  idle(): boolean {
    return !this.c.merging.size && !this.landingsBusy && !this.c.starts.size && !this.c.posting.size && !this.c.completing.size && !this.c.sends.size && pending(this.c.stateDir).length === 0
  }
  private get landingsBusy() {
    return this.c.store.issues().some((i) => i.merging)
  }

  /** The runner didn't move to a new version (src/update.ts): says so in the merged issue's thread,
   *  the newest of `keys` (from the commits' subjects) on the board. (Needs you shows it from
   *  runner.update.json: the merged issue is Done.) Its key, or null when none is on the board. */
  async updateFailed(to: string, why: string, keys: string[]): Promise<string | null> {
    const issue = keys.map((k) => this.c.store.find(k)).find((i): i is Issue => !!i)
    this.c.fail(`the runner didn't move to ${to.slice(0, 7)}: ${why}`)
    if (!issue) return null
    const text = `**The runner didn't move to ${to.slice(0, 7)}**, which this merge brought: ${why}. The old version is still running, so nothing stopped; it tries again when main next moves, or on \`issue runner restart\`.`
    return (await this.c.note(issue, text, { author: "runner", kind: "update-failed" }, `update-failed:${to}`)) ? issue.key : null
  }

  /** Its pane is gone, as far as Rex can say (a Rex that can't answer isn't proof). */
  private async paneGone(): Promise<boolean> {
    const pane = this.c.deps.pane
    return !!pane && (await this.c.deps.paneExists(pane).then((yes) => !yes, () => false))
  }

  async tick() {
    if (this.c.deps.ownsLock && !this.c.deps.ownsLock()) {
      this.lostLock = true
      this.stop()
      return this.c.log("stopping: another runner holds the lock")
    }
    if (await this.paneGone()) {
      this.orphaned = true
      this.stop()
      return this.c.log(`stopping: its pane (${this.c.deps.pane}) is gone`)
    }
    if (await this.step("list agents", async () => void (this.c.rows = new Map((await this.c.deps.listAgents()).map((r) => [r.block_id, r]))))) {
      this.okAt = Date.now()
      await this.steps()
    }
    if (this.c.store.readError) {
      this.c.fail(this.c.store.readError)
      this.c.store.clearReadError()
    }
    writeStatus({ pid: process.pid, beat: Date.now(), error: this.c.error, errorAt: this.c.errorAt, since: this.since, okAt: this.okAt, block: this.c.deps.pane }, this.c.stateDir)
  }

  /** One look with `rows` as the agents Rex lists, at `now` (each step's own time when not given): what
   *  a tick does once it has listed them, without the lock, its pane or its heartbeat. For tests, which
   *  drive a look without Rex. */
  async look(rows: AgentRow[], now?: number) {
    this.see(rows)
    await this.steps(now)
  }

  /** Takes `rows` as the agents Rex lists, as a look does first, and does nothing else: for a test
   *  that drives one step itself (catchUp, clearLeftover, handle). */
  see(rows: AgentRow[]) {
    this.c.rows = new Map(rows.map((r) => [r.block_id, r]))
  }

  /** The runner's latest error, as its heartbeat says it. */
  get lastError(): string | null {
    return this.c.error
  }

  /** The steps of a look after listing the agents, in order. */
  private async steps(now?: number) {
    await this.step("keep how agents are resumed", () => this.keepResume())
    await this.step("follow the agents' turns", () => this.turns(now))
    await this.step("tell which agents are stuck", () => stuck(this.c, now))
    await this.step("free merges that were cut off", () => unstick(this.c))
    await this.step("complete Done issues", () => settle(this.c, now))
    await this.step("start waiting agents", () => this.autostart())
    await this.step("follow the reviews", () => reviews(this.c, now))
    await this.step("catch up agents brought back", () => this.catchUp(now))
    await this.step("work through the queue", () => this.queue())
    await this.step("clear up after Done issues", () => clearLeftover(this.c, now))
  }

  /** One step of a look. What it throws is its own failure, by its name, and the steps after it still
   *  run (DEV-10484: one catch around them all called every failure "couldn't list agents"). */
  private async step(name: string, run: () => unknown): Promise<boolean> {
    try {
      await run()
      return true
    } catch (err) {
      this.c.fail(`couldn't ${name}: ${(err as Error).message}`)
      return false
    }
  }

  /** The requests waiting, in order, each deleted once handled. One that fails is said and not tried
   *  again; in its issue's thread too when that's because the board will never take it. */
  private async queue() {
    for (const q of pending(this.c.stateDir)) {
      const { kind, issue } = q.req
      await this.handle(q.req).catch(async (err) => {
        const on = this.c.store.find(issue)
        if (on && forGood(err)) await this.c.notTaken(on, `request:${basename(q.file)}`, `${ASKED_TO[kind] ?? kind} ${on.key}`, err)
        else this.c.fail(`couldn't ${kind} on #${issue}: ${(err as Error).message}`)
      })
      done(q)
    }
  }

  /** Copies each running agent's resume record onto its issue (label resume), since Rex forgets it
   *  once the pane closes, and that's when it's needed (DEV-96). */
  private keepResume() {
    for (const issue of this.c.store.issues()) {
      const block = this.c.blockOf(issue)
      const row = block ? this.c.rows.get(block) : undefined
      const c = row ? resumeCommand(row.resume) : null
      if (!c) continue
      const label = JSON.stringify(c)
      if (this.c.store.labelOf(issue.id, RESUME) !== label) this.c.mark(issue, `resume:${issue.id}:${label}`, `keep how ${issue.key}'s agent is resumed`, { [RESUME]: label })
    }
  }

  private turns(now = Date.now()) {
    for (const issue of this.c.store.issues()) {
      const block = this.c.blockOf(issue)
      if (!block || this.c.posting.has(block)) continue
      const row = this.c.rows.get(block)
      const turnAt = this.c.store.labelOf(issue.id, TURN)
      const what = judge({ turnAt, state: row ? (row.state ?? "idle") : "gone", since: row?.since, now })
      // The worker started on its own while Jacob has its review: his notes from Hunk (gd), or words
      // typed in its tab. That asks for changes, so the issue goes back to In Progress.
      const hisReview = issue.status === "review" && (issue.review === null || issue.review === "you") && !issue.merging && !this.c.merging.has(issue.id)
      const opens = `turn-start:${issue.id}:${block}`
      const opening = `mark that ${issue.key}'s agent is working`
      const key = replyKey(block, turnAt ?? "")
      if (what === "start" && hisReview) this.c.mark(issue, opens, opening, { [TURN]: openedAt(row?.since, now), status: "progress" }, ["review", "review.fix", ...WAITING])
      else if (what === "start") this.c.mark(issue, opens, opening, { [TURN]: openedAt(row?.since, now) })
      else if (what === "end" && !this.c.refused.has(key)) {
        this.c.posting.add(block)
        void this.finished(issue, block, row?.state ?? "gone", turnAt!)
          .catch((err) => this.c.notTaken(issue, key, `finish ${issue.key}'s turn`, err))
          .finally(() => this.c.posting.delete(block))
      }
    }
  }

  /** A turn ended: its reply goes on the thread, then the turn closes. Throws when the board doesn't
   *  take it: the turn stays open, so the next look does it again (its key posts it once). A reply the
   *  board will never take (over its limit, DEV-1247) is said in the thread instead. */
  private async finished(issue: Issue, block: string, state: string, turnAt: string) {
    let text = await this.c.lastReply(issue, block, state, "reply")
    if (state === "error" && !text) text = "(the agent stopped with an error; its tab has the details)"
    if (state === "gone" && !text) {
      if (this.c.store.labelOf(issue.id, "review") === "handoff") return landWaiting(this.c, issue) // its tab closed mid-turn: what was handed off still lands
      return this.c.store.label(issue.id, {}, [TURN])
    }
    if (!text) this.c.fail(`couldn't read ${issue.key}'s reply from its transcript; gt shows its tab`)
    if (text) {
      const key = replyKey(block, turnAt)
      try {
        await this.c.store.reply(issue.id, text, { author: issue.agent ?? "agent" }, key)
        this.c.log(`posted ${issue.key}'s reply`)
      } catch (err) {
        if (!forGood(err)) throw err
        await this.c.tellRefused(issue, key, `${issue.agent ?? "The agent"} replied, but not here: ${refusal(err)} The reply is only in its tab (\`gt\`).`)
      }
    }
    // Handed off during the turn, and a reviewer has it now: not Jacob's move yet.
    const stage = this.c.store.labelOf(issue.id, "review")
    if (stage === "agent") return this.c.store.label(issue.id, {}, [TURN])
    if (stage === "handoff") return landWaiting(this.c, issue)
    // The answer to a reviewer's approval note (DEV-10407): in the thread, but nothing new for
    // Jacob. The issue waits for him as it did (his review), not as for a reply.
    if (this.c.store.labelOf(issue.id, TURN_NOTE) === turnAt) return this.c.store.label(issue.id, {}, [TURN, TURN_NOTE])
    // Whether it asked him anything: a turn that ended In Progress with neither that nor a hand-off
    // is stuck after a while (src/stuck.ts).
    await this.c.store.label(issue.id, { ...waitsForYou(), [ASKED]: text && asks(text) ? "yes" : "no" }, [TURN, ...(this.c.store.labelOf(issue.id, TURN_NOTE) !== null ? [TURN_NOTE] : [])])
  }

  // ---- Jacob's approval

  /** The landings in flight, for tests and for a clean stop. */
  landed = () => Promise.all(this.c.landings.values()).then(() => undefined)

  async handle(req: Request) {
    if (req.kind === "ready") return this.answer(req, () => this.ready(req))
    if (req.kind === "thread") return this.answer(req, () => this.thread(req))
    if (req.kind === "file") return this.answer(req, () => this.file(req))
    if (req.kind === "followUp") return this.answer(req, () => this.followUp(req))
    const issue = this.c.store.find(req.issue)
    if (!issue) throw new Error("no such issue on the board")
    if (req.kind === "assign") return this.start(issue, req.profile, req.cwd)
    if (req.kind === "clearUp") return clearUp(this.c, issue, req.cwd)
    if (req.kind === "review") return askedReview(this.c, issue, req.cwd)
    if (req.kind === "approve") return approve(this.c, issue, req.cwd, req.drop)
    if (req.kind === "resurrect") return this.resurrect(issue, req.cwd)
    const block = this.c.blockOf(issue)
    if (!block || !this.c.rows.has(block)) {
      // A Done issue's, cleared up between his writing and now: it comes back with what he wrote,
      // which is in the thread, as if its tab had been gone already.
      const back = req.kind === "send" && issue.status === "done" && !this.c.store.labelOf(issue.id, "followed") && parseResume(this.c.store.labelOf(issue.id, RESUME))
      if (back) return this.resurrect(issue, this.c.repoOf(issue))
      throw new Error(`${issue.key}'s agent isn't running`)
    }
    if (req.kind !== "send" && req.kind !== "command") throw new Error(`no request ${(req as { kind: string }).kind}`) // a newer version's: refused, not sent as a message
    return send(this.c, issue, block, req)
  }

  /** Every message being delivered, done (for tests). */
  async delivered() {
    while (this.c.sends.size) await Promise.allSettled(this.c.sends.values())
  }

  /** The issue an agent's request is about: the one whose agent runs in its pane (with `reviewer`,
   *  or whose reviewer does), else its branch's (`req.issue`). */
  private agentIssue(req: { issue: string; block?: string }, reviewer = false): Issue {
    const mine = (i: Issue) => this.c.blockOf(i) === req.block || (reviewer && this.c.store.labelOf(i.id, "review.block") === req.block)
    const issue = (req.block ? this.c.store.issues().find(mine) : undefined) ?? this.c.store.find(req.issue)
    if (!issue) throw new Error(req.block ? `no issue has the agent in ${req.block}` : "no such issue on the board")
    return issue
  }

  /** Who in the issue's thread an agent's request is from: its reviewer when it runs in the
   *  reviewer's pane, else its agent. */
  private authorOf(issue: Issue, block?: string): string {
    if (block && this.c.store.labelOf(issue.id, "review.block") === block) return this.c.store.labelOf(issue.id, "reviewer") ?? this.c.config.reviewer
    return issue.agent ?? "agent"
  }

  /** Answers an agent's request (`issue ready|thread|new|follow-up`) in answers/<id>.json, which its
   *  `issue` prints: what it did, or why it couldn't. A refusal is the agent's to act on, not the
   *  runner's error; the board not taking a write is both. */
  private async answer(req: { kind: string; id: string; issue: string }, fn: () => Promise<string>) {
    try {
      writeAnswer(req.id, { ok: true, text: await fn() }, this.c.stateDir)
    } catch (err) {
      const error = (err as Error).message
      writeAnswer(req.id, { ok: false, error }, this.c.stateDir)
      if (err instanceof WriteError) this.c.fail(`couldn't do what an agent asked (${req.kind}, #${req.issue || "?"}): ${error}`)
      else this.c.log(`refused an agent's ${req.kind} (#${req.issue || "?"}): ${error}`)
    }
  }

  /** The issue's thread as Markdown, for its agent (`issue thread`). */
  private async thread(req: Extract<Request, { kind: "thread" }>): Promise<string> {
    const issue = this.agentIssue(req, true)
    return threadMarkdown(issue, await this.c.store.thread(issue.id), req.since)
  }

  /** An agent files an issue (`issue new`): in its issue's team and project (and repo), labelled
   *  from=<its key>, waiting on `needs`, and noted in its issue's thread. Made once however often the
   *  request is tried. Refused from an issue that's done or canceled. */
  private async file(req: Extract<Request, { kind: "file" }>): Promise<string> {
    const from = this.agentIssue(req, true)
    if (from.status === "done" || from.status === "canceled") throw new Error(`${from.key} is ${from.status}, so nothing is filed from it`)
    const title = req.title.replace(/\s+/g, " ").trim()
    if (!title) throw new Error("a new issue needs a title")
    if (req.status !== "backlog" && req.status !== "todo") throw new Error(`a new issue goes in backlog or todo, not ${req.status}`)
    const needs = (req.needs ?? []).map((k) => {
      const want = k.trim().replace(/^#/, "").toUpperCase()
      const n = this.c.store.find(want)
      if (!n) throw new Error(`no issue ${k} on the board`)
      return n.id
    })
    const project = this.c.projectOf(from)
    const repo = this.c.store.labelOf(from.id, "repo")
    const labels = { status: req.status, from: from.key, ...(project ? { project } : {}), ...(repo ? { repo } : {}) }
    const body = req.body?.trim()
    const made = await persist(() => this.c.store.createIssue(from.team, body ? `${title}\n\n${body}` : title, labels, { needs, key: `file:${req.id}` }), this.c.deps.waits)
    this.c.log(`${from.key}'s agent filed ${made.key}`)
    const noted = await this.c.note(from, `filed ${made.key}: ${title}`, { author: this.authorOf(from, req.block), kind: "filed", filed: made.id }, `filed:${req.id}`)
    const where = req.status === "backlog" ? "Backlog" : "Todo"
    return `filed ${made.key}: ${title} (${where}${project ? `, project ${project}` : ""})${noted ? "" : `; couldn't note it in ${from.key}'s thread`}`
  }

  /** The agent says its work is finished: its summary goes on the thread (labelled kind=summary,
   *  posted once however often the request is tried) and the issue moves to In Review. Handed off
   *  again while in Jacob's review with nothing changed since the reviewer read it (agents run it
   *  again after answering a question, DEV-10407), the summary is all: it stays his. Its answer says
   *  so, or why it couldn't. */
  private async ready(req: Extract<Request, { kind: "ready" }>): Promise<string> {
    const issue = this.agentIssue(req)
    const his = issue.status === "review" && this.c.store.labelOf(issue.id, "review") === "you" && this.c.store.labelOf(issue.id, "review.fix") === null
    if (issue.status === "done") throw new Error(`${issue.key} is already done: work that needs another landing goes on a follow-up issue (\`issue follow-up "what's left"\`), handed off from there`)
    if (issue.status === "canceled") throw new Error(`${issue.key} is already canceled`)
    const text = req.text.trim()
    if (!text) throw new Error("ready needs a summary of what changed")
    await this.c.reply(issue.id, text, { author: issue.agent ?? "agent", kind: "summary" }, `ready:${req.id}`)
    if (his && (await this.reviewedAlready(issue))) {
      this.c.log(`${issue.key} was handed off again with nothing new since its review: it stays in your review`)
      return "nothing changed since its review, so it stays in Jacob's review, with your summary on its thread"
    }
    await this.c.label(issue.id, { status: "review" })
    const handedOff = "handed off; it is In Review with your summary on its thread"
    this.c.log(`${issue.key} is ready for review`)
    // A hand-off that answers a review's findings is its next round, told what was asked and the
    // worker's summary, even where the project's agent review is off (the review was Jacob's R), and
    // still his when he asked for it. Otherwise, with agent review off, it goes on to the next stage.
    const reviewer = this.c.store.labelOf(issue.id, "review.block")
    if (reviewer && this.c.rows.has(reviewer)) return handedOff
    const fixing = this.c.store.labelOf(issue.id, "review.fix") !== null
    if (!fixing && !this.c.stagesFor(issue).agent) {
      await onward(this.c, issue, null)
      return handedOff
    }
    const round = fixing ? (Number(this.c.store.labelOf(issue.id, "review.round")) || 1) + 1 : 1
    const asked = fixing && this.c.store.labelOf(issue.id, "review.asked") !== null
    try {
      const last = fixing ? { findings: lastVerdict(await this.c.store.thread(issue.id))?.text ?? "", answer: text } : null
      await review(this.c, issue, round, this.c.repoOf(issue), last, asked)
    } catch (err) {
      this.c.fail(`${issue.key} is in review, but its reviewer didn't start, so it's yours: ${(err as Error).message}`)
      await this.c.label(issue.id, waitsForYou(), ["review.fix", ...APPROVED])
    }
    return handedOff
  }

  /** Whether the issue's branch is as its last reviewer read it (label review.head): the same
   *  commit, and nothing uncommitted then or now. Not when it can't be told. */
  private async reviewedAlready(issue: Issue): Promise<boolean> {
    const read = this.c.store.labelOf(issue.id, "review.head")
    const branch = this.c.store.labelOf(issue.id, "branch")
    if (!read || read.endsWith("+dirty") || !branch) return false
    return (await worktrees.tip(this.c.repoOf(issue), branch).catch(() => null)) === read
  }

  /** A Done issue's agent (brought back by Jacob writing to it) has work that needs another landing
   *  (DEV-828): a follow-up issue, linked to the Done one (label follows), In Progress with the same
   *  agent, which moves onto it (its pane, conversation and turn), so its hand-off goes to review
   *  from there. It works on the Done issue's branch while that's there, else on its own, in a new
   *  worktree. Made once per request, however often it's tried. */
  private async followUp(req: Extract<Request, { kind: "followUp" }>): Promise<string> {
    const issue = this.agentIssue(req)
    const { title, body } = splitText(req.text)
    if (!title) throw new Error("follow-up needs a title: what's left")
    const made = this.c.store.issues().find((i) => this.c.store.labelOf(i.id, "follows.req") === req.id)
    if (!made && issue.status !== "done") throw new Error(`${issue.key} isn't Done: hand off with \`issue ready\`, no follow-up needed`)
    const done = made ? (this.c.store.find(this.c.store.labelOf(made.id, "follows") ?? "") ?? issue) : issue
    // One follow-up per Done issue (DEV-10407): asked by branch, with no pane the runner knows (by
    // hand, or a lost pane label), each new request used to open another, with nobody on it.
    const followed = made ? null : this.c.store.labelOf(done.id, "followed")
    if (followed) throw new Error(`${done.key} already has a follow-up, ${this.c.store.keyOf(followed)}: carry on there, and hand off with \`issue ready\` from it`)
    const repo = this.c.repoOf(done)
    const project = this.c.projectOf(done)
    const old = this.c.store.labelOf(done.id, "branch")
    const keep = !!old && (await worktrees.hasBranch(repo, old))
    const l = (k: string) => this.c.store.labelOf(done.id, k)
    const follow =
      made ??
      (await persist(
        () =>
          this.c.store.createIssue(
            done.team,
            followUpText(title, body, done.key),
            {
              status: "progress",
              follows: done.id,
              "follows.req": req.id,
              ...(project ? { project } : {}),
              ...Object.fromEntries((["repo", "agent", "parent", RESUME, SENT_UPTO] as const).flatMap((k) => (l(k) ? [[k, l(k)!]] : []))),
            },
            { key: `follow-up:${req.id}` },
          ),
        this.c.deps.waits,
      ))
    const branch = keep ? old! : branchOf(follow.id)
    const wt = await checkout(this.c, follow, repo, branch, parentBranch(done), "the follow-up")
    const block = l("rex.block")
    // The agent and its open turn move over: its turn's reply goes on the follow-up's thread.
    await this.c.label(follow.id, { branch, ...(block ? { "rex.block": block, [TURN]: l(TURN) ?? new Date().toISOString() } : {}) })
    // The conversation is the follow-up's now: writing to the Done issue no longer brings it back.
    // Its pane and branch are the follow-up's too, so nothing of the Done one is left to clear up.
    await this.c.label(done.id, { followed: follow.id }, [...(block ? ["rex.block", TURN] : []), ...AFTER_DONE, ...WAITING])
    await this.c.note(done, `Follow-up: ${follow.key}, ${title}. ${done.agent ?? "Its agent"} carries on there.`, { author: "runner", kind: "follow-up" }, `follow-up-note:${req.id}`)
    this.c.log(`opened ${follow.key}, a follow-up to ${done.key}`)
    return `opened ${follow.key}, a follow-up linked to ${done.key}, and moved you onto it. Work on branch ${branch}${wt ? ` in ${wt.path}` : ""}, commit there, and hand off with \`issue ready "what changed"\`: it goes through review.`
  }

  /** What the start rule (src/starting.ts) reads of the board and Rex. */
  startFacts = (): StartFacts => ({
    hasAgent: (i) => {
      const block = this.c.blockOf(i)
      return (!!block && this.c.rows.has(block)) || this.c.starts.has(i.id)
    },
    started: (i) => !!this.c.blockOf(i),
    openNeeds: (i) => this.c.store.openNeeds(i.id),
    failed: (i) => this.c.store.labelOf(i.id, "start") === "failed" || this.c.unmarked.get(i.id) === i.version,
    group: (i) => sessionName(i, this.c.parentOf(i)),
    max: (g) => maxAgents(this.c.store.projectLabel(g, "agents")),
  })

  /** Starts the agents of assigned issues in Todo that nothing blocks, as many as their projects
   *  have room for (DEV-366). On every look, so one starts as soon as its last blocker completes or
   *  another agent hands off. A start that fails is marked (start=failed) and not tried again until
   *  Jacob assigns it or moves it to Todo again. */
  private autostart() {
    for (const issue of toStart(this.c.store.issues(), this.startFacts())) {
      const profile = issue.agent!
      try {
        this.start(issue, profile, this.c.repoOf(issue))
        this.c.log(`starting ${profile} on ${issue.key}: it's in Todo, assigned, and nothing blocks it`)
      } catch (err) {
        this.c.fail(`couldn't start ${profile} on ${issue.key}: ${(err as Error).message}`)
        void this.startFailed(issue)
      }
    }
  }

  /** Starts an agent on an issue in the background, since a new worktree's setup can take minutes
   *  (npm ci) and the runner keeps looking meanwhile. One start per issue at a time. One that fails
   *  is marked start=failed, so the start rule doesn't try it again by itself. */
  private start(issue: Issue, profileName: string, cwd: string) {
    if (this.c.starts.has(issue.id)) throw new Error(`${issue.key}'s agent is already starting`)
    if (!this.c.config.profiles[profileName]) throw new Error(`no agent profile named ${profileName}`)
    const job = this.assign(issue, profileName, cwd)
      .catch((err) => {
        this.c.fail(`couldn't start ${profileName} on ${issue.key}: ${(err as Error).message}`)
        return this.startFailed(issue)
      })
      .finally(() => this.c.starts.delete(issue.id))
    this.c.starts.set(issue.id, job)
  }

  /** Marks an issue whose agent didn't start, so the start rule leaves it until Jacob does something.
   *  Told only here when the board doesn't take the mark: otherwise every look would start it again,
   *  worktree, setup, tab and all. It's tried again once anything about the issue changes. */
  private async startFailed(issue: Issue) {
    this.c.unmarked.set(issue.id, this.c.store.find(issue.id)?.version ?? issue.version)
    try {
      await this.c.label(issue.id, { start: "failed" })
      this.c.unmarked.delete(issue.id)
    } catch (err) {
      this.c.fail(`couldn't mark that ${issue.key}'s agent didn't start: ${whyOf(err)}`)
    }
  }

  /** The starts in flight, for tests and for a clean stop. */
  started = () => Promise.all(this.c.starts.values()).then(() => undefined)

  /** Starts an agent on an issue, briefed with the issue and its thread so far. */
  private async assign(issue: Issue, profileName: string, cwd: string) {
    const profile = this.c.config.profiles[profileName]
    if (!profile) throw new Error(`no agent profile named ${profileName}`)
    await this.c.refuseNoRepo(issue, "start", waitsForYou())
    // Its own worktree on its own branch (a sub-issue's starts from its parent's), set up.
    const wt = await checkout(this.c, issue, cwd, branchOf(issue.id), parentBranch(issue), "the agent")
    const replies = await this.c.store.thread(issue.id)
    const brief = workerBrief({ issue, replies, blockers: await this.blockerWork(issue), worktree: wt, cli: ISSUE_CLI })
    const started = new Date().toISOString()
    const r = await this.c.openTab(() => this.c.deps.spawn({ profile, cwd: wt?.path ?? cwd, label: issue.key, brief, session: sessionName(issue, this.c.parentOf(issue)) }))
    const status = onceStarted(issue.status)
    const upto = replies.at(-1)?.id
    await this.c.attach(issue, r, { agent: profileName, "rex.block": r.block_id, [TURN]: started, ...(wt ? { branch: wt.branch } : {}), ...(upto ? { [SENT_UPTO]: upto } : {}), status }, [...WAITING, "start", RESUME, ...(upto ? [] : [SENT_UPTO])])
    this.c.log(`started ${profileName} on ${issue.key}`)
  }

  /** What the issue's finished blockers did, for its brief: each one's final summary (its hand-off,
   *  else its agent's last reply) and its commits (what its landing put on main, else what its
   *  branch has that main hasn't). One that can't be read is left out rather than stop the start. */
  async blockerWork(issue: Issue): Promise<BlockerWork[]> {
    const out: BlockerWork[] = []
    for (const id of issue.needs) {
      if (this.c.store.taskState(id) !== "completed") continue
      const b = this.c.store.find(id)
      try {
        const replies = await this.c.store.thread(id)
        const summary = replies.findLast((r) => r.summary) ?? replies.findLast((r) => r.agent && r.kind === null && r.who !== "runner")
        const landed = replies.findLast((r) => r.kind === "merged")
        const at = landed ? landedCommits(landed.text) : null
        const branch = this.c.store.labelOf(id, "branch")
        const repo = b ? this.c.repoOf(b) : this.c.config.cwd
        const commits = at ? await worktrees.commits(repo, { to: at.to, n: at.commits }) : branch ? await worktrees.commits(repo, { branch }) : []
        out.push({ key: b?.key ?? this.c.store.keyOf(id), title: b?.title ?? "", summary: summary?.text ?? null, commits })
      } catch (err) {
        this.c.fail(`couldn't read what ${this.c.store.keyOf(id)} did for ${issue.key}'s brief: ${(err as Error).message}`)
      }
    }
    return out
  }

  /** Brings back the issue's agent whose tab closed, in the same conversation: its resume command
   *  (label resume) in a new tab named after the issue, in the project's session and the issue's
   *  worktree (made again, and set up, when it's gone), told what Jacob wrote while it was down.
   *  A pane that's still open is only brought into view. In the background, as a start is. */
  private resurrect(issue: Issue, cwd: string) {
    // Jacob wrote again while it's coming back (a Done issue's agent comes back on every write,
    // DEV-828): that message goes to it once it's up (catchUp), not to a second one.
    // So does one written after it came back but before Rex lists its new pane.
    if (this.c.starts.has(issue.id) || this.c.catchUps.has(issue.id)) return void this.c.log(`${issue.key}'s agent is already coming back: what Jacob wrote meanwhile goes to it once it's up`)
    const job = this.bringBack(issue, cwd)
      .then(() => void this.c.catchUps.set(issue.id, Date.now()))
      .catch((err) => this.c.fail(`couldn't resurrect ${issue.key}'s agent: ${(err as Error).message}`))
      .finally(() => this.c.starts.delete(issue.id))
    this.c.starts.set(issue.id, job)
  }

  /** Sends each just-brought-back agent what Jacob wrote after its first message was made (while
   *  its worktree was set up and its tab opened): his replies after sent.upto, once its pane is
   *  listed, as a message he sent (a turn, sent.upto moved on). */
  async catchUp(now = Date.now()) {
    for (const [id, since] of this.c.catchUps) {
      const issue = this.c.store.find(id)
      const block = issue ? this.c.blockOf(issue) : null
      if (!issue || !block || now - since > CATCH_UP_FOR) {
        this.c.catchUps.delete(id)
        continue
      }
      if (!this.c.rows.has(block)) continue
      // Forgotten only once the board has taken it: a look that can't read or label leaves it to the next.
      let missed: ReturnType<typeof unsent>
      try {
        missed = unsent(await this.c.store.thread(id), this.c.store.labelOf(id, SENT_UPTO))
        if (missed.length) await this.c.store.label(id, { [TURN]: this.c.store.labelOf(id, TURN) ?? new Date(now).toISOString() }, WAITING)
      } catch (err) {
        if (forGood(err)) this.c.catchUps.delete(id)
        await this.c.notTaken(issue, `catch-up:${id}:${since}`, `send ${issue.key}'s agent what you wrote while it came back`, err)
        continue
      }
      this.c.catchUps.delete(id)
      if (!missed.length) continue
      const text = missed.map((m) => m.text.trim()).join("\n\n")
      void message(this.c, issue, block, { kind: "send", issue: id, text, upto: missed.at(-1)!.id }).catch((err) => this.c.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
      this.c.log(`sent ${issue.key}'s agent ${missed.length} message${missed.length === 1 ? "" : "s"} written while it came back`)
    }
  }

  private async bringBack(issue: Issue, cwd: string) {
    const block = this.c.blockOf(issue)
    // Only a pane its agent still runs in is brought into view. One left at a shell (the agent
    // exited, or Rex restored the pane without it) gets the resume line typed in, below.
    if (block && this.c.rows.has(block)) {
      await this.c.deps.focusBlock(block)
      return this.c.log(`${issue.key}'s agent is still running: brought it into view`)
    }
    const command = parseResume(this.c.store.labelOf(issue.id, RESUME))
    if (!command) throw new Error("it has no conversation to resume (A re-assigns it)")
    this.c.mustHaveRepo(issue)
    const branch = this.c.store.labelOf(issue.id, "branch")
    // A Done issue's (DEV-828) comes back on its branch while that's there, else in the main checkout.
    const done = issue.status === "done"
    const where = done ? doneWhere(!!branch && (await worktrees.hasBranch(cwd, branch))) : branch ? "worktree" : null
    const wt = where === "worktree" ? await checkout(this.c, issue, cwd, branch!, parentBranch(issue), "the agent") : null
    const home = where === "main" ? ((await worktrees.mainCheckout(cwd)) ?? cwd) : cwd
    const replies = await this.c.store.thread(issue.id)
    const missed = unsent(replies, this.c.store.labelOf(issue.id, SENT_UPTO))
    const unmerged = done && branch && where === "worktree" ? ((await worktrees.unmerged(cwd, branch).catch(() => null))?.commits ?? 0) : 0
    const text = done && missed.length ? doneBrief({ key: issue.key, branch, where: where!, dir: wt?.path ?? home, unmerged, messages: missed, cli: ISSUE_CLI }) : catchUp(missed)
    let file: string | null = null
    if (text) {
      const dir = join(this.c.stateDir ?? stateDir(), "prompts")
      mkdirSync(dir, { recursive: true })
      file = join(dir, `${issue.id}-${Date.now()}.md`)
      writeFileSync(file, text)
    }
    const dir = wt?.path ?? home
    const line = resumeShell(command, file)
    // Typed into its old pane only when a shell runs in front there; an agent Rex's list missed, any
    // other program, or not knowing gets a new tab, and the old pane is left as it is.
    const atShell = !!block && isShell(await this.c.deps.foreground(block).catch(() => null))
    const reused = atShell && (await this.c.deps.typeInto(block!, inPane(dir, line)))
    const r = reused ? { block_id: block! } : await this.c.openTab(() => this.c.deps.resume({ agent: command[0]!, cwd: dir, label: issue.key, line, session: sessionName(issue, this.c.parentOf(issue)) }))
    // Its first message opens a turn, as a sent one does; without one it waits for Jacob.
    const upto = missed.at(-1)?.id
    const status = onceStarted(issue.status)
    // A Done issue's (DEV-828) is labelled back, so what it answers comes to Home though it stays Done,
    // and seen.at says Jacob was just there (he wrote), which is what its quiet while counts from.
    const set = { "rex.block": r.block_id, status, ...(text ? { [TURN]: new Date().toISOString() } : {}), ...(upto ? { [SENT_UPTO]: upto } : {}), ...(done ? { [BACK]: "yes", [SEEN]: new Date().toISOString() } : {}) }
    const unset = [...(text ? WAITING : [TURN]), ...(done ? [LEFTOVER, LEFTOVER_AT] : [])]
    // Its old pane isn't the runner's to close, whatever the board says.
    await (reused ? this.c.label(issue.id, set, unset) : this.c.attach(issue, r, set, unset))
    this.c.log(`resurrected ${issue.key}'s agent${reused ? " in its open pane" : ""}${missed.length ? `, with ${missed.length} message${missed.length === 1 ? "" : "s"} from while it was down` : ""}`)
  }

  /** Clears up after one Done issue that may go (src/runner/clear-up.ts), as a look's last step does;
   *  at `now`, for tests. */
  clearLeftover(now?: number) {
    return clearLeftover(this.c, now)
  }

  /** Completes an issue's task (src/runner/done.ts), as a look does for one in Done. */
  complete(issue: Issue) {
    return complete(this.c, issue)
  }

  /** Jacob approved (src/runner/landing.ts), as a queued `approve` does. */
  approve(issue: Issue, repo: string, drop: string[] = []) {
    return approve(this.c, issue, repo, drop)
  }
}
