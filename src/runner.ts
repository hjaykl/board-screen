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
import { doneBrief, doneWhere, followUpText, inPane, isShell, parseResume, RESUME, resumeCommand, resumeShell, SENT_UPTO, unsent } from "./resurrect"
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
import { approve, unstick } from "./runner/landing"
import { keepResume, turns } from "./runner/turns"
import { autostart, blockerWork, start, startFacts } from "./runner/starts"
import { catchUp, resurrect } from "./runner/resurrect"
import { agentRequest } from "./runner/agent-requests"
import { ASKED_TO, Ctx, defaultDeps, ISSUE_CLI, onceStarted, refusal, TURN_NOTE, WAITING, waitsForYou, yourReview, type RunnerConfig, type RunnerDeps } from "./runner/context"

export type { RunnerDeps }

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
    await this.step("keep how agents are resumed", () => keepResume(this.c))
    await this.step("follow the agents' turns", () => turns(this.c, now))
    await this.step("tell which agents are stuck", () => stuck(this.c, now))
    await this.step("free merges that were cut off", () => unstick(this.c))
    await this.step("complete Done issues", () => settle(this.c, now))
    await this.step("start waiting agents", () => autostart(this.c))
    await this.step("follow the reviews", () => reviews(this.c, now))
    await this.step("catch up agents brought back", () => catchUp(this.c, now))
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

  // ---- Jacob's approval

  /** The landings in flight, for tests and for a clean stop. */
  landed = () => Promise.all(this.c.landings.values()).then(() => undefined)

  async handle(req: Request) {
    if (req.kind === "ready" || req.kind === "thread" || req.kind === "file" || req.kind === "followUp") return agentRequest(this.c, req)
    const issue = this.c.store.find(req.issue)
    if (!issue) throw new Error("no such issue on the board")
    if (req.kind === "assign") return start(this.c, issue, req.profile, req.cwd)
    if (req.kind === "clearUp") return clearUp(this.c, issue, req.cwd)
    if (req.kind === "review") return askedReview(this.c, issue, req.cwd)
    if (req.kind === "approve") return approve(this.c, issue, req.cwd, req.drop)
    if (req.kind === "resurrect") return resurrect(this.c, issue, req.cwd)
    const block = this.c.blockOf(issue)
    if (!block || !this.c.rows.has(block)) {
      // A Done issue's, cleared up between his writing and now: it comes back with what he wrote,
      // which is in the thread, as if its tab had been gone already.
      const back = req.kind === "send" && issue.status === "done" && !this.c.store.labelOf(issue.id, "followed") && parseResume(this.c.store.labelOf(issue.id, RESUME))
      if (back) return resurrect(this.c, issue, this.c.repoOf(issue))
      throw new Error(`${issue.key}'s agent isn't running`)
    }
    if (req.kind !== "send" && req.kind !== "command") throw new Error(`no request ${(req as { kind: string }).kind}`) // a newer version's: refused, not sent as a message
    return send(this.c, issue, block, req)
  }

  /** Every message being delivered, done (for tests). */
  async delivered() {
    while (this.c.sends.size) await Promise.allSettled(this.c.sends.values())
  }

  /** The starts in flight, for tests and for a clean stop. */
  started = () => Promise.all(this.c.starts.values()).then(() => undefined)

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

  /** What the start rule reads of the board and Rex (src/runner/starts.ts). */
  startFacts() {
    return startFacts(this.c)
  }

  /** What the issue's finished blockers did, for its brief (src/runner/starts.ts). */
  blockerWork(issue: Issue) {
    return blockerWork(this.c, issue)
  }

  /** Sends each just-resurrected agent what Jacob wrote while it came back (src/runner/resurrect.ts),
   *  as a look does; at `now`, for tests. */
  catchUp(now?: number) {
    return catchUp(this.c, now)
  }
}
