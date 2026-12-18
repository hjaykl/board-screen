// The runner: the always-on half of the screen (DEV-176), so agents' work reaches the board with the
// screen closed. Once a second it lists the agent panes (Rex) and looks over the board: it follows
// each agent's turns and posts their replies, judges agents stuck, completes Done issues' tasks,
// starts agents waiting to start, follows reviews, and works through the queue of what the screen
// and the agents ask (src/requests.ts).
//
// This file is the core (DEV-10480): the look (tick: its steps, in order, each with its own catch),
// the queue, and starting, pausing and stopping. What the steps and requests do is one module per
// concern in src/runner/, each a set of functions of the context they share (src/runner/context.ts:
// the store, config, Rex, the agents listed, the work in flight, the runner's error):
//
//   turns.ts           an agent's turns and their replies; its resume record (keepResume)
//   stuck.ts           which agents are stuck
//   done.ts            Done completes the issue's task
//   starts.ts          starting agents (the start rule, the brief)
//   reviews.ts         the reviewer agent, reviews waiting for room, and the stages a hand-off goes through
//   landing.ts         Jacob's approval: landing on main, and what a failed landing does
//   pr.ts              with pull requests on, Jacob's approval opens a draft pull request instead
//   pr-poll.ts         its PR followed on GitHub: draft, ready, merged (Done), closed (DEV-12691)
//   resurrect.ts       resurrecting a stopped agent, and what Jacob wrote meanwhile (catchUp)
//   agent-requests.ts  `issue ready|thread|new|follow-up|log|suggest`
//   messages.ts        Jacob's messages and the runner's own to an agent, one at a time per pane
//   worktree.ts        an issue's worktree, made and set up
//   clear-up.ts        what a Done or canceled issue leaves behind: its tab and worktree
//   log-export.ts      the daily log's nightly export to Markdown (DEV-133)
//   outage.ts          a board that can't be reached: waited for, and said (DEV-18137)
//   log-entries.ts     the daily log's `done` entries, from an issue done or handed off (DEV-12637)
//   keeper.ts          the project keeper: a project's update after its issues land, each morning, or on `u` (DEV-100, DEV-14017)
//   lead.ts            the lead: what's next across the projects, when Jacob asks or writes to it (DEV-135, DEV-149)
//   short-run.ts       a short run in a tab of its own, its reply posted once: the keeper's and the lead's (DEV-16994)
//   suggestions.ts     `issue suggest`, and ending suggestions that are made or no longer stand (DEV-147)
//   linear.ts          the look in Linear: imported issues' comments and changes as events, questions (DEV-13125)
//
// It runs in a Rex tab, and stops (lock released) when that tab is gone (DEV-449): a runner whose
// pane closed is no use to anyone looking for it, and runner-main starts its replacement in a new tab. Its rex calls
// don't lean on its pane (src/agents.ts), so until it notices it still works.
//
// When it starts it checks that the dotfiles have what it calls (DEV-10490, src/dotfiles.ts), and says
// what they lack in its tab and in its heartbeat for the screen's top line (not as its error). It
// checks gh's login the same way for each repo with pull requests on (DEV-12611, src/runner/github.ts).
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

import { basename } from "node:path"
import type { AgentRow } from "./agents"
import { missingText } from "./dotfiles"
import type { Issue } from "./model"
import {
  done,
  pending,
  type Request,
  writeStatus,
} from "./requests"
import { parseResume } from "./resurrect"
import type { Store } from "./store"
import { forGood } from "./writes"
import * as worktrees from "./worktrees"
import { agentRequest } from "./runner/agent-requests"
import {
  clearLeftover,
  clearUp,
} from "./runner/clear-up"
import {
  ASKED_TO,
  Ctx,
  defaultDeps,
  type RunnerConfig,
  type RunnerDeps,
} from "./runner/context"
import {
  complete,
  settle,
} from "./runner/done"
import { needsLanded } from "./runner/needs"
import {
  markReady,
  readyAgain,
} from "./runner/pr-ready"
import {
  approve,
  unstick,
} from "./runner/landing"
import {
  openParked,
  parkedLook,
} from "./runner/parked"
import { unasked } from "./runner/pr"
import { pushedSince } from "./runner/pushed"
import { send } from "./runner/messages"
import {
  awaitBoard,
  awaitingError,
  boardAnswers,
  followBoard,
  keptDown,
} from "./runner/outage"
import {
  catchUp,
  resurrect,
} from "./runner/resurrect"
import {
  askedReview,
  reviews,
  startWaiting,
} from "./runner/reviews"
import {
  autostart,
  blockerWork,
  start,
  startFacts,
} from "./runner/starts"
import { stuck } from "./runner/stuck"
import { keepAwake } from "./runner/awake"
import {
  keptWoke,
  noticeWaking,
} from "./runner/waking"
import {
  keepResume,
  turns,
} from "./runner/turns"
import {
  answerLead,
  askedLead,
  followLead,
  leadsMorning,
} from "./runner/lead"
import { exportLog } from "./runner/log-export"
import { keepSuggestions } from "./runner/suggestions"
import { countSuggestions } from "./runner/counted"
import {
  askedKeeper,
  keepers,
} from "./runner/keeper"
import {
  checkGitHub,
  githubProblems,
} from "./runner/github"
import { viewUnasked } from "./runner/pr-feedback"
import { pollPrs } from "./runner/pr-poll"
import {
  linearProblems,
  lookInLinear,
} from "./runner/linear"
import {
  AUTHOR,
  FOLLOWED,
  KIND,
  KINDS,
  RESUME,
} from "./labels"

export type { RunnerDeps }

const DOTFILES_AGAIN = 30000 // how soon it checks the dotfiles again when Rex couldn't answer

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
    this.c.boardDown = keptDown(stateDir, Date.now())
    this.c.woke = keptWoke(stateDir)
  }

  /** The board couldn't be reached when it started (`err`, DEV-18137): its looks try `load` again, for
   *  ever, and do nothing else until it has answered. Called before run(). */
  awaitBoard(err: unknown, load: () => Promise<void>) {
    awaitBoard(this.c, err, load, Date.now())
  }

  /** Looks once a second until stopped. Never two looks at once: a slow start waits for the last. */
  async run() {
    this.running = true
    void (async () => {
      while (this.running && !(await this.checkDotfiles())) await Bun.sleep(DOTFILES_AGAIN)
    })()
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
    this.c.lastLook = null // the pause was no sleep
  }

  /** Nothing of its own in flight and nothing queued: a moment it can hand over to a new version without
   *  cutting anything off. A new kind of work in flight is a line of the list, in name order, and one of
   *  test/idle.test.ts's. */
  idle(): boolean {
    const c = this.c
    const inFlight = [
      c.boardDown !== null, // the board is away, or its outage isn't told of yet: a new version's trial would fail on it
      c.completing.size, // tasks completing
      c.keeperStarts.size, // project keepers starting
      this.landingsBusy, // an issue labelled as landing, whoever lands it
      c.leadStarts.size, // the lead starting
      c.linearLook, // a look in Linear
      c.logExport, // the log's export
      c.merging.size, // landings
      c.nudging.size, // agents being told that what they waited on landed, and the labels and notes after
      c.posting.size, // replies being posted
      c.prAsking.size, // workers being asked for a pull request's description
      c.prPolls.size, // reads of GitHub's pull requests
      c.prReadies.size, // draft pull requests being marked ready
      c.prViewing.size, // workers being asked for their view of teammates' feedback
      c.reviewStarts.size, // reviewers starting
      c.sends.size, // messages being delivered
      c.starts.size, // agents starting
    ]
    return !inFlight.some(Boolean) && pending(c.stateDir).length === 0 // the queue last: it reads the folder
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
    const text = `**The runner didn't move to ${to.slice(0, 7)}**, which this merge brought: ${why}. The old version is still running, so nothing stopped; it tries again when main next changes the runner, or on \`issue runner restart\`.`
    return (await this.c.note(issue, text, { [AUTHOR]: "runner", [KIND]: KINDS.updateFailed }, `update-failed:${to}`)) ? issue.key : null
  }

  /** Looks whether the dotfiles have what it calls (DEV-10490): what they lack is said in its tab and
   *  kept in its heartbeat (`missing`) for the screen's top line until it restarts. Not as its error:
   *  a trial fails a new version on any, and this fault isn't the new version's. False when Rex
   *  couldn't answer, so nothing is known yet: run() asks again a little later. */
  async checkDotfiles(): Promise<boolean> {
    try {
      this.c.missing = await this.c.deps.dotfiles()
    } catch (err) {
      this.c.log(`couldn't check the dotfiles yet: ${(err as Error).message}`)
      return false
    }
    if (this.c.missing.length) this.c.warn(missingText(this.c.missing))
    return true
  }

  /** Its pane is gone, as far as Rex can say (a Rex that can't answer isn't proof). */
  private async paneGone(): Promise<boolean> {
    const pane = this.c.deps.pane
    return !!pane && (await this.c.deps.paneExists(pane).then((yes) => !yes, () => false))
  }

  async tick() {
    noticeWaking(this.c, Date.now())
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
    await this.step("follow the board", () => followBoard(this.c, Date.now()))
    if (!this.c.awaiting && (await this.step("list agents", async () => void (this.c.rows = new Map((await this.c.deps.listAgents()).map((r) => [r.block_id, r])))))) {
      this.okAt = Date.now()
      await this.steps()
    }
    if (this.c.store.readError) {
      this.c.fail(this.c.store.readError)
      this.c.store.clearReadError()
    }
    const status = {
      beat: Date.now(),
      block: this.c.deps.pane,
      boardDown: this.c.boardDown,
      error: this.c.error,
      errorAt: this.c.errorAt,
      github: githubProblems(this.c),
      linear: linearProblems(this.c),
      missing: this.c.missing,
      okAt: this.okAt,
      pid: process.pid,
      since: this.since,
      woke: this.c.woke,
      ...awaitingError(this.c),
    }
    writeStatus(status, this.c.stateDir)
  }

  /** One look with `rows` as the agents Rex lists, at `now` (each step's own time when not given): what
   *  a tick does once it has listed them, without the lock, its pane or its heartbeat. For tests, which
   *  drive a look without Rex. */
  async look(rows: AgentRow[], now?: number) {
    noticeWaking(this.c, now ?? Date.now())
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
    await this.step("keep the Mac awake while agents work", () => keepAwake(this.c))
    await this.step("free merges that were cut off", () => unstick(this.c))
    await this.step("give back descriptions never asked for", () => unasked(this.c))
    await this.step("complete Done issues", () => settle(this.c, now))
    await this.step("see which landings have been pushed since", () => pushedSince(this.c, now))
    await this.step("tell agents what they waited on landed", () => needsLanded(this.c, now))
    await this.step("start waiting reviews", () => startWaiting(this.c))
    await this.step("start waiting agents", () => autostart(this.c))
    await this.step("follow the reviews", () => reviews(this.c, now))
    await this.step("keep the projects' updates", () => keepers(this.c, now))
    await this.step("follow the lead", () => followLead(this.c, now))
    await this.step("write the lead's morning brief", () => leadsMorning(this.c, now))
    await this.step("answer what Jacob wrote to the lead", () => answerLead(this.c, now))
    await this.step("end the suggestions made or no longer standing", () => keepSuggestions(this.c, now))
    await this.step("suggest what the counted rules find", () => countSuggestions(this.c, now))
    await this.step("catch up agents brought back", () => catchUp(this.c, now))
    await this.step("open the pull requests of parked issues", () => parkedLook(this.c))
    await this.step("work through the queue", () => this.queue())
    await this.step("clear up after Done issues", () => clearLeftover(this.c, now))
    await this.step("export the log", () => exportLog(this.c, now))
    await this.step("check gh for pull requests", () => checkGitHub(this.c, now))
    await this.step("follow the pull requests", () => pollPrs(this.c, now))
    await this.step("mark pull requests ready", () => readyAgain(this.c))
    await this.step("ask again for views never asked for", () => viewUnasked(this.c))
    await this.step("look in Linear", () => lookInLinear(this.c, now))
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
   *  again; in its issue's thread too when that's because the board will never take it. They wait while
   *  the board can't be reached. */
  private async queue() {
    if (!boardAnswers(this.c)) return // one tried now would fail and be gone (DEV-18137)
    for (const q of pending(this.c.stateDir)) {
      const { kind } = q.req
      const issue = "issue" in q.req ? q.req.issue : ""
      await this.handle(q.req).catch(async (err) => {
        const on = q.req.kind === "keeper" || !issue ? null : this.c.store.find(issue)
        if (on && forGood(err)) await this.c.notTaken(on, `request:${basename(q.file)}`, `${ASKED_TO[kind] ?? kind} ${on.key}`, err)
        else this.c.fail(q.req.kind === "keeper" ? `couldn't start the keeper for ${q.req.project}: ${(err as Error).message}` : q.req.kind === "lead" ? `couldn't start the lead: ${(err as Error).message}` : `couldn't ${kind} on #${issue}: ${(err as Error).message}`)
      })
      done(q)
    }
  }

  /** The landings in flight, for tests and for a clean stop. */
  landed = () => Promise.all(this.c.landings.values()).then(() => undefined)

  /** Does one request, from the queue (or a test). An agent's is answered in answers/<id>.json; any
   *  other throws why it couldn't be done. */
  async handle(req: Request) {
    if (req.kind === "ready" || req.kind === "thread" || req.kind === "file" || req.kind === "followUp" || req.kind === "log" || req.kind === "suggest") return agentRequest(this.c, req)
    if (req.kind === "keeper") return askedKeeper(this.c, req.project)
    if (req.kind === "lead") return askedLead(this.c)
    const issue = this.c.store.find(req.issue)
    if (!issue) throw new Error("no such issue on the board")
    if (req.kind === "assign") return start(this.c, issue, req.profile, req.repo)
    if (req.kind === "clearUp") return clearUp(this.c, issue, req.repo)
    if (req.kind === "review") return askedReview(this.c, issue, req.repo)
    if (req.kind === "approve") return approve(this.c, issue, req.repo, req.drop)
    if (req.kind === "prReady") return markReady(this.c, issue, req.id)
    if (req.kind === "openPr") return openParked(this.c, issue)
    if (req.kind === "resurrect") return resurrect(this.c, issue, req.repo)
    const block = this.c.blockOf(issue)
    if (!block || !this.c.rows.has(block)) {
      // A Done issue's, cleared up between his writing and now: it comes back with what he wrote,
      // which is in the thread, as if its tab had been gone already.
      const back = req.kind === "send" && issue.status === "done" && !this.c.store.labelOf(issue.id, FOLLOWED) && parseResume(this.c.store.labelOf(issue.id, RESUME))
      if (back) return resurrect(this.c, issue, this.c.repoOf(issue))
      throw new Error(`${issue.key}'s agent isn't running`)
    }
    if (req.kind !== "send" && req.kind !== "command") throw new Error(`no request ${(req as { kind: string }).kind}`) // a newer version's: refused, not sent as a message
    return send(this.c, issue, block, req)
  }

  /** The draft pull requests being marked ready, done (for tests). */
  readied = () => Promise.all(this.c.prReadies.values()).then(() => undefined)

  /** The reads of GitHub's pull requests under way, done (for tests). */
  polled = () => Promise.all(this.c.prPolls.values()).then(() => undefined)

  /** The look in Linear under way, done (for tests). */
  linearLooked = () => this.c.linearLook ?? Promise.resolve()

  /** The log's export under way, done (for tests). */
  exported = () => this.c.logExport ?? Promise.resolve()

  /** Every message being delivered, done (for tests). */
  async delivered() {
    while (this.c.sends.size) await Promise.allSettled(this.c.sends.values())
  }

  /** The starts in flight, workers' and reviewers', for tests and for a clean stop. */
  started = () => Promise.all([...this.c.starts.values(), ...this.c.reviewStarts.values()]).then(() => undefined)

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
