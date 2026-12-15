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
import { passedEnv } from "./start"
import { issueCommand, landedCommits, maxAgents, repoRefusedText, toStart, workerBrief, type BlockerWork, type StartFacts } from "./starting"
import { catchUp, doneBrief, doneWhere, followUpText, inPane, isShell, parseResume, RESUME, resumeCommand, resumeShell, SENT_UPTO, unsent } from "./resurrect"
import { approvalNoteForWorker, cantReview, findingsForWorker, lastVerdict, next, parseVerdict, REVIEW_LABELS, reviewBrief, stageAfter, stagesOf, verdictText, type Stage, type Stages, type Verdict } from "./review"
import type { Store } from "./store"
import { forGood, persist, WAITS, whyOf, WriteError } from "./writes"
import { ASKED, asks, goneFrom, STUCK, STUCK_AT, STUCK_MSG, stuckLabels, stuckNow, workingLimit } from "./stuck"
import { judge, openedAt, replyKey, TURN } from "./turns"
import * as worktrees from "./worktrees"

/** The turn an approval note opened (its turn.at), so its answer isn't counted as a reply for Jacob. */
const TURN_NOTE = "turn.note"
const CATCH_UP_FOR = 120_000 // how long a brought-back agent's pane may take to be listed, for what Jacob wrote meanwhile

// What agents are told to run to hand off: by the link to the runner's own checkout when it runs from
// there (DEV-1071), so a brief stays right after the runner moves to a new version. A runner with a
// state folder of its own ($BOARD_SCREEN_STATE) puts its overrides in the command: an agent's pane
// doesn't have them, and its `issue ready` went to the default folder's runner instead (DEV-1258).
const ISSUE_CLI = (() => {
  const here = new URL("..", import.meta.url).pathname
  const cli = (() => {
    try {
      const link = pinnedLink(stateDir())
      if (realpathSync(here).startsWith(realpathSync(join(stateDir(), "runner")))) return join(link, "bin/issue")
    } catch {}
    return join(here, "bin/issue")
  })()
  return issueCommand(cli, passedEnv())
})()

/** The labels that say an issue waits for Jacob, since `at`; WAITING names them, to unset. */
const waitsForYou = (at = new Date().toISOString()) => ({ waiting: "you", "waiting.at": at })
const WAITING = ["waiting", "waiting.at"]
/** The labels of an issue in Jacob's review, waiting for him. */
const yourReview = (at?: string) => ({ review: "you", status: "review", ...waitsForYou(at) })
/** What a thread says of a write the board will never take, as a sentence of its own. */
const refusal = (err: unknown) => `the board refused it (${whyOf(err).replace(/\.$/, "")}).`
/** What Jacob asked for, for a thread that says it couldn't be done. */
const ASKED_TO: Partial<Record<Request["kind"], string>> = { assign: "start an agent on", send: "send your message on", resurrect: "bring back the agent of", command: "send the command on", clearUp: "clear up after", review: "start a review of", approve: "approve" }
/** An issue's status once its agent runs: In Progress, unless it was further on. */
const onceStarted = (s: Status): Status => (s === "todo" || s === "backlog" ? "progress" : s)

/** Everything the runner asks Rex, swappable in tests (which pass fakes here rather than mocking
 *  src/agents.ts for the whole test process). `pane`: its own pane ($REX_BLOCK), whose closing
 *  stops it; none when it runs outside Rex. */
export type RunnerDeps = {
  pane: string | null
  listAgents: () => Promise<AgentRow[]>
  paneExists: (block: string) => Promise<boolean>
  // A new agent's tab (a worker's or a reviewer's), a pane's last finished reply, a tab closed.
  spawn: typeof spawn
  answer: (block: string) => Promise<string>
  closeTab: (block: string, hint?: string) => Promise<boolean>
  // Resurrecting an agent (DEV-96): a new tab running a resume line, what runs in front in a pane
  // (null when it's gone), a line typed into an open pane (false when it's gone), a pane brought into view.
  resume: typeof resume
  foreground: typeof foreground
  typeInto: (block: string, text: string) => Promise<boolean>
  focusBlock: (block: string) => Promise<boolean>
  // Jacob's message, sent to the agent and checked to have arrived (throws Undelivered when not).
  deliver: (row: AgentRow, text: string, o?: { check?: boolean }) => Promise<void>
  /** Whether it still holds the lock: one that lost it (a new version took over and then lost its
   *  trial) stops. None in tests. */
  ownsLock?: () => boolean
  /** How long to wait before each further try of a write the board couldn't take just then. */
  waits: readonly number[]
}

export class Runner {
  private rows = new Map<string, AgentRow>()
  private posting = new Set<string>() // blocks whose reply is being posted
  private completing = new Set<string>() // issues whose task is being completed
  private retryAt = new Map<string, number>() // issues whose task couldn't complete: when to try again
  private clearAt = new Map<string, number>() // Done issues whose clear-up was refused: when to try again
  private told = new Set<string>() // done issues still waiting, told in their thread: <id>:<needs>
  private refused = new Set<string>() // what the board will never take, said in the issue's thread: not tried again while this runs
  private unmarked = new Map<string, number>() // failed starts the board couldn't be told of (start=failed): the issue's version then
  private merging = new Set<string>() // issues being landed (approved), by ID
  private landings = new Map<string, Promise<void>>() // the last landing queued per repo: one at a time there
  private starts = new Map<string, Promise<void>>() // agents being started (worktree, setup, tab), by issue ID
  private lastTab: Promise<unknown> = Promise.resolve() // the last agent's tab queued to open: one at a time (openTab)
  private goneSince = new Map<string, number>() // issues whose agent's pane Rex no longer lists: since when (ms)
  // Issues whose agent was just brought back: what Jacob wrote after its first message (while it
  // came back) is sent once its pane is listed, or dropped after CATCH_UP_FOR. By issue ID: since when.
  private catchUps = new Map<string, number>()
  private sends = new Map<string, Promise<void>>() // the last message queued per agent pane: one at a time there
  private running = false
  private paused = false // while a new version is tried beside it (src/update.ts): no looks
  private ticking: Promise<void> | null = null
  private error: string | null = null
  private errorAt: number | null = null
  private since = Date.now()
  private okAt: number | null = null // the last look that could list the agents
  private deps: RunnerDeps
  /** Its pane closed, so it stopped. */
  orphaned = false
  /** Another runner holds the lock, so it stopped. */
  lostLock = false

  constructor(
    private store: Store,
    private config: Pick<Config, "profiles" | "reviewer" | "repos" | "cwd" | "hooks">,
    private stateDir?: string,
    private worktreeRoot = worktrees.ROOT,
    deps: Partial<RunnerDeps> = {},
  ) {
    this.deps = { pane: null, listAgents, paneExists, spawn, answer, closeTab, resume, foreground, typeInto, focusBlock, deliver, waits: WAITS, ...deps }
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
    return !this.merging.size && !this.landingsBusy && !this.starts.size && !this.posting.size && !this.completing.size && !this.sends.size && pending(this.stateDir).length === 0
  }
  private get landingsBusy() {
    return this.store.issues().some((i) => i.merging)
  }

  /** The runner didn't move to a new version (src/update.ts): says so in the merged issue's thread,
   *  the newest of `keys` (from the commits' subjects) on the board. (Needs you shows it from
   *  runner.update.json: the merged issue is Done.) Its key, or null when none is on the board. */
  async updateFailed(to: string, why: string, keys: string[]): Promise<string | null> {
    const issue = keys.map((k) => this.store.find(k)).find((i): i is Issue => !!i)
    this.fail(`the runner didn't move to ${to.slice(0, 7)}: ${why}`)
    if (!issue) return null
    const text = `**The runner didn't move to ${to.slice(0, 7)}**, which this merge brought: ${why}. The old version is still running, so nothing stopped; it tries again when main next moves, or on \`issue runner restart\`.`
    return (await this.note(issue, text, { author: "runner", kind: "update-failed" }, `update-failed:${to}`)) ? issue.key : null
  }

  private fail(why: string) {
    this.error = why
    this.errorAt = Date.now()
    console.error(`${new Date().toISOString()} ${why}`)
  }
  private log(what: string) {
    console.log(`${new Date().toISOString()} ${what}`)
  }

  // ---- writes. Each throws when the board doesn't take it, unless it says otherwise.

  /** Labels an issue, tried again a moment later when the board couldn't be reached: for a step that
   *  no later look would do again. */
  private label = (id: string, set: Record<string, string>, unset: string[] = []) => persist(() => this.store.label(id, set, unset), this.deps.waits)
  /** The same for a reply, with one key for every try, so it's posted once. */
  private reply = (id: string, text: string, labels: Record<string, string>, key: string = crypto.randomUUID()) => persist(() => this.store.reply(id, text, labels, key), this.deps.waits)

  /** A reply that only tells what has happened: when the board doesn't take it, that's an error of the
   *  runner's and nothing more, since what it tells stands. Whether it was posted. */
  private async note(issue: Issue, text: string, labels: Record<string, string>, key?: string): Promise<boolean> {
    return this.reply(issue.id, text, labels, key).then(
      () => true,
      (err) => (this.fail(`couldn't note in ${issue.key}'s thread what happened: ${whyOf(err)}`), false),
    )
  }

  /** A label a look writes in passing: the next look writes it again if the board couldn't take it.
   *  `key` names it, so one the board never will take isn't tried for ever; `what` finishes "couldn't". */
  private mark(issue: Issue, key: string, what: string, set: Record<string, string>, unset: string[] = []) {
    if (this.refused.has(key)) return
    void this.store.label(issue.id, set, unset).catch((err) => this.notTaken(issue, key, what, err))
  }

  /** What a look tried for an issue failed. It's tried again on a later look, unless the board will
   *  never take it: then `key` is left alone (until the runner restarts) and the thread says so. */
  private async notTaken(issue: Issue, key: string, what: string, err: unknown) {
    if (!forGood(err)) return this.fail(`couldn't ${what}: ${whyOf(err)}`)
    this.refused.add(key)
    await this.tellRefused(issue, key, `Couldn't ${what}: ${refusal(err)} It isn't tried again.`).catch((e) => this.fail(`couldn't note in ${issue.key}'s thread what the board refused: ${whyOf(e)}`))
  }

  /** Says in an issue's thread, once for `key`, what the board will never take. Throws when the thread
   *  can't take this now either but may later. */
  private async tellRefused(issue: Issue, key: string, text: string) {
    this.fail(`${issue.key}: ${text}`)
    await this.reply(issue.id, text, { author: "runner", kind: "refused" }, `refused:${key}`.slice(0, 200)).catch((err) => {
      if (!forGood(err)) throw err // refused there too: the runner's error is all there is
    })
  }

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, "rex.block")

  /** Its pane is gone, as far as Rex can say (a Rex that can't answer isn't proof). */
  private async paneGone(): Promise<boolean> {
    const pane = this.deps.pane
    return !!pane && (await this.deps.paneExists(pane).then((yes) => !yes, () => false))
  }

  async tick() {
    if (this.deps.ownsLock && !this.deps.ownsLock()) {
      this.lostLock = true
      this.stop()
      return this.log("stopping: another runner holds the lock")
    }
    if (await this.paneGone()) {
      this.orphaned = true
      this.stop()
      return this.log(`stopping: its pane (${this.deps.pane}) is gone`)
    }
    if (await this.step("list agents", async () => void (this.rows = new Map((await this.deps.listAgents()).map((r) => [r.block_id, r]))))) {
      this.okAt = Date.now()
      await this.step("keep how agents are resumed", () => this.keepResume())
      await this.step("follow the agents' turns", () => this.turns())
      await this.step("tell which agents are stuck", () => this.stuck())
      await this.step("free merges that were cut off", () => this.unstick())
      await this.step("complete Done issues", () => this.settle())
      await this.step("start waiting agents", () => this.autostart())
      await this.step("follow the reviews", () => this.reviews())
      await this.step("catch up agents brought back", () => this.catchUp())
      await this.step("work through the queue", () => this.queue())
      await this.step("clear up after Done issues", () => this.clearLeftover())
    }
    if (this.store.readError) {
      this.fail(this.store.readError)
      this.store.clearReadError()
    }
    writeStatus({ pid: process.pid, beat: Date.now(), error: this.error, errorAt: this.errorAt, since: this.since, okAt: this.okAt, block: this.deps.pane }, this.stateDir)
  }

  /** One step of a look. What it throws is its own failure, by its name, and the steps after it still
   *  run (DEV-10484: one catch around them all called every failure "couldn't list agents"). */
  private async step(name: string, run: () => unknown): Promise<boolean> {
    try {
      await run()
      return true
    } catch (err) {
      this.fail(`couldn't ${name}: ${(err as Error).message}`)
      return false
    }
  }

  /** The requests waiting, in order, each deleted once handled. One that fails is said and not tried
   *  again; in its issue's thread too when that's because the board will never take it. */
  private async queue() {
    for (const q of pending(this.stateDir)) {
      const { kind, issue } = q.req
      await this.handle(q.req).catch(async (err) => {
        const on = this.store.find(issue)
        if (on && forGood(err)) await this.notTaken(on, `request:${basename(q.file)}`, `${ASKED_TO[kind] ?? kind} ${on.key}`, err)
        else this.fail(`couldn't ${kind} on #${issue}: ${(err as Error).message}`)
      })
      done(q)
    }
  }

  /** Copies each running agent's resume record onto its issue (label resume), since Rex forgets it
   *  once the pane closes, and that's when it's needed (DEV-96). */
  private keepResume() {
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      const row = block ? this.rows.get(block) : undefined
      const c = row ? resumeCommand(row.resume) : null
      if (!c) continue
      const label = JSON.stringify(c)
      if (this.store.labelOf(issue.id, RESUME) !== label) this.mark(issue, `resume:${issue.id}:${label}`, `keep how ${issue.key}'s agent is resumed`, { [RESUME]: label })
    }
  }

  private turns() {
    const now = Date.now()
    for (const issue of this.store.issues()) {
      const block = this.blockOf(issue)
      if (!block || this.posting.has(block)) continue
      const row = this.rows.get(block)
      const turnAt = this.store.labelOf(issue.id, TURN)
      const what = judge({ turnAt, state: row ? (row.state ?? "idle") : "gone", since: row?.since, now })
      // The worker started on its own while Jacob has its review: his notes from Hunk (gd), or words
      // typed in its tab. That asks for changes, so the issue goes back to In Progress.
      const hisReview = issue.status === "review" && (issue.review === null || issue.review === "you") && !issue.merging && !this.merging.has(issue.id)
      const opens = `turn-start:${issue.id}:${block}`
      const opening = `mark that ${issue.key}'s agent is working`
      const key = replyKey(block, turnAt ?? "")
      if (what === "start" && hisReview) this.mark(issue, opens, opening, { [TURN]: openedAt(row?.since, now), status: "progress" }, ["review", "review.fix", ...WAITING])
      else if (what === "start") this.mark(issue, opens, opening, { [TURN]: openedAt(row?.since, now) })
      else if (what === "end" && !this.refused.has(key)) {
        this.posting.add(block)
        void this.finished(issue, block, row?.state ?? "gone", turnAt!)
          .catch((err) => this.notTaken(issue, key, `finish ${issue.key}'s turn`, err))
          .finally(() => this.posting.delete(block))
      }
    }
  }

  /** A turn ended: its reply goes on the thread, then the turn closes. Throws when the board doesn't
   *  take it: the turn stays open, so the next look does it again (its key posts it once). A reply the
   *  board will never take (over its limit, DEV-1247) is said in the thread instead. */
  private async finished(issue: Issue, block: string, state: string, turnAt: string) {
    let text = await this.lastReply(issue, block, state, "reply")
    if (state === "error" && !text) text = "(the agent stopped with an error; its tab has the details)"
    if (state === "gone" && !text) {
      if (this.store.labelOf(issue.id, "review") === "handoff") return this.landWaiting(issue) // its tab closed mid-turn: what was handed off still lands
      return this.store.label(issue.id, {}, [TURN])
    }
    if (!text) this.fail(`couldn't read ${issue.key}'s reply from its transcript; gt shows its tab`)
    if (text) {
      const key = replyKey(block, turnAt)
      try {
        await this.store.reply(issue.id, text, { author: issue.agent ?? "agent" }, key)
        this.log(`posted ${issue.key}'s reply`)
      } catch (err) {
        if (!forGood(err)) throw err
        await this.tellRefused(issue, key, `${issue.agent ?? "The agent"} replied, but not here: ${refusal(err)} The reply is only in its tab (\`gt\`).`)
      }
    }
    // Handed off during the turn, and a reviewer has it now: not Jacob's move yet.
    const stage = this.store.labelOf(issue.id, "review")
    if (stage === "agent") return this.store.label(issue.id, {}, [TURN])
    if (stage === "handoff") return this.landWaiting(issue)
    // The answer to a reviewer's approval note (DEV-10407): in the thread, but nothing new for
    // Jacob. The issue waits for him as it did (his review), not as for a reply.
    if (this.store.labelOf(issue.id, TURN_NOTE) === turnAt) return this.store.label(issue.id, {}, [TURN, TURN_NOTE])
    // Whether it asked him anything: a turn that ended In Progress with neither that nor a hand-off
    // is stuck after a while (src/stuck.ts).
    await this.store.label(issue.id, { ...waitsForYou(), [ASKED]: text && asks(text) ? "yes" : "no" }, [TURN, ...(this.store.labelOf(issue.id, TURN_NOTE) !== null ? [TURN_NOTE] : [])])
  }

  /** The last finished reply of the agent in `block`, from its transcript: empty when it has none
   *  or it can't be read (said as an error, unless its pane is gone). `what`: a worker's reply, or a
   *  reviewer's review. */
  private async lastReply(issue: Issue, block: string, state: string, what: "reply" | "review"): Promise<string> {
    try {
      return (await this.deps.answer(block)).trim()
    } catch (err) {
      if (state !== "gone") this.fail(`couldn't read ${issue.key}'s ${what}: ${(err as Error).message}`)
      return ""
    }
  }

  /** Judges each issue's agent stuck or not (src/stuck.ts) and keeps the labels saying so: set when
   *  it gets stuck, the reason changed when it changes, gone once it moves on. */
  private stuck() {
    const now = Date.now()
    const at = new Date(now).toISOString()
    for (const issue of this.store.issues()) {
      const had = this.store.labelOf(issue.id, STUCK)
      const block = this.blockOf(issue)
      if (!had && (!block || issue.status === "done" || issue.status === "canceled")) {
        this.goneSince.delete(issue.id)
        continue
      }
      const row = block ? this.rows.get(block) : undefined
      if (block && !row && !this.goneSince.has(issue.id)) this.goneSince.set(issue.id, had === "gone" ? goneFrom(this.store.labelOf(issue.id, STUCK_AT), now) : now)
      if (row) this.goneSince.delete(issue.id)
      const verdict = stuckNow({
        status: issue.status,
        block,
        starting: this.starts.has(issue.id),
        state: row ? (row.state ?? "idle") : "gone",
        since: row?.since,
        msg: row?.msg,
        goneSince: this.goneSince.get(issue.id) ?? null,
        turnAt: this.store.labelOf(issue.id, TURN),
        waitingYou: issue.waitingYou,
        waitingAt: issue.waitingSince,
        asked: this.store.labelOf(issue.id, ASKED),
        limit: workingLimit(this.store.projectLabel(this.projectOf(issue), "working.limit")),
        now,
      })
      const change = stuckLabels({ kind: had, msg: this.store.labelOf(issue.id, STUCK_MSG) }, verdict, at)
      if (!change) continue
      if (verdict && verdict.kind !== had) this.log(`${issue.key} is stuck: ${verdict.kind}${verdict.msg ? ` (${verdict.msg})` : ""}`)
      if (!verdict) this.log(`${issue.key} moved on: no longer stuck (${had})`)
      this.mark(issue, `stuck:${issue.id}:${verdict?.kind ?? ""}:${verdict?.msg ?? ""}`, verdict ? `mark ${issue.key} stuck` : `clear ${issue.key}'s stuck mark`, change.set, change.unset)
    }
  }

  /** An issue cleared to land while its worker was mid-turn (review=handoff) lands once that turn is
   *  over, its reply posted or its tab gone. One cleared by Jacob's standing approval is his again
   *  when he took that back meanwhile. The turn closes in the same write, so one the board doesn't
   *  take leaves the turn open and the next look does all of it again. */
  private async landWaiting(issue: Issue) {
    const who = this.store.labelOf(issue.id, "review.by")
    const stands = this.standing(issue)
    if (who === "jacob" && !stands) return this.store.label(issue.id, yourReview(), ["review.by", TURN, ...APPROVED])
    const by: Approver = who === "jacob" ? { stands: stands! } : who === "agent" ? "agent" : "none"
    await this.startLanding(issue, this.repoOf(issue), by, [], ["review", "review.by", TURN])
  }

  // Its own repo label, else its parent's: a sub-issue works where its parent does.
  private repoOf = (issue: Issue) => cwdFor(this.config, this.repoName(issue))
  /** The repo the issue names: its own label, else its parent's (and so on up). */
  private repoName = (issue: Issue) => this.store.labelOf(issue.id, "repo") ?? repoOf(issue, { get: (id) => this.store.find(id) ?? undefined })
  /** Throws when the issue names a repo the config hasn't, or whose folder is gone (DEV-9967): what
   *  starts in it or works on its branch doesn't, rather than run in the config's cwd or the home folder. */
  private mustHaveRepo(issue: Issue) {
    const why = repoProblem(this.config, this.repoName(issue))
    if (why) throw new Error(why)
  }
  /** The same, for a start or a landing, whose failure otherwise shows only in the runner's errors:
   *  its thread says why too, and it's Jacob's (`set`, and `unset` in the same write). */
  private async refuseNoRepo(issue: Issue, what: "start" | "merge", set: Record<string, string>, unset: string[] = []) {
    const why = repoProblem(this.config, this.repoName(issue))
    if (!why) return
    await this.note(issue, repoRefusedText(what, why), { author: "runner", kind: "repo-missing" }, `repo-missing:${what}:${issue.id}:${issue.version}`)
    await this.label(issue.id, set, unset)
    throw new Error(why)
  }

  /** Watches each reviewer's turn as turns() does a worker's: when it ends, its verdict is acted on. */
  private reviews() {
    const now = Date.now()
    for (const issue of this.store.issues()) {
      const block = this.store.labelOf(issue.id, "review.block")
      if (!block || this.posting.has(block)) continue
      const row = this.rows.get(block)
      const at = this.store.labelOf(issue.id, "review.at") ?? ""
      const key = `review:${block}:${at}`.slice(0, 200)
      if (this.refused.has(key) || judge({ turnAt: at, state: row ? (row.state ?? "idle") : "gone", since: row?.since, now }) !== "end") continue
      this.posting.add(block)
      void this.reviewed(issue, block, row?.state ?? "gone", at)
        .catch((err) => this.notTaken(issue, key, `finish ${issue.key}'s review`, err))
        .finally(() => this.posting.delete(block))
    }
  }

  /** The reviewer's turn ended: its verdict goes on the board, its tab closes (its steps aren't
   *  kept), and the issue goes to the worker with the findings, or to Jacob. */
  private async reviewed(issue: Issue, block: string, state: string, at: string) {
    const text = await this.lastReply(issue, block, state, "review")
    const round = Number(this.store.labelOf(issue.id, "review.round")) || 1
    const reviewer = this.store.labelOf(issue.id, "reviewer") ?? this.config.reviewer
    const why = state === "gone" ? "the reviewer's tab closed before it gave a verdict" : state === "error" ? "the reviewer stopped with an error" : "couldn't read the reviewer's verdict from its transcript; its tab stays open"
    const v: Verdict = text ? parseVerdict(text) : { verdict: "unclear", findings: `(${why})` }
    const worker = this.blockOf(issue)
    const to = next(v, round, !!worker && this.rows.has(worker))
    const key = `review:${block}:${at}`.slice(0, 200)
    const now = new Date().toISOString()
    const toYou = () => this.label(issue.id, yourReview(now), ["review.block", "review.at", "review.fix", "review.asked", ...APPROVED])
    try {
      await this.reply(issue.id, verdictText(v, round, to), { author: reviewer, kind: "review", verdict: v.verdict, round: String(round), to }, key)
    } catch (err) {
      if (!forGood(err)) throw err // the review stays open, so the next look tries again
      // Never going on the board, so nobody acts on it but Jacob, who can read it in its tab.
      await this.tellRefused(issue, key, `${reviewer} finished review ${round}, but its review isn't here: ${refusal(err)} It's only in its tab, which stays open, and the issue is yours.`)
      return toYou()
    }
    this.log(`posted ${issue.key}'s review ${round}: ${v.verdict}`)
    // Once its labels are off the issue: a look that has to do this again reads the verdict from its
    // tab. Kept when its verdict couldn't be read, so its tab still shows it.
    const close = async () => {
      if (text || state !== "done") await this.deps.closeTab(block, this.rows.get(block)?.session_id).catch((err) => this.fail(`couldn't close ${issue.key}'s reviewer tab: ${(err as Error).message}`))
    }
    // An approval moves on to the project's next stage (past Jacob's when his own approval stands
    // through the fix just reviewed: onward), unless Jacob asked for this review (R): then it's his. Anything else that isn't the worker's is his whatever the stages.
    const asked = this.store.labelOf(issue.id, "review.asked") !== null
    // An approval's note goes to the worker as information (DEV-1280), so a non-blocking finding
    // isn't lost. It opens the worker's turn first: its answer isn't a request for changes, and a
    // landing waits for that turn to end (onward: handoff), as for the turn it handed off in.
    // Its turn is marked as the note's (turn.note), so its answer isn't a reply for Jacob (finished).
    if (v.verdict === "approve" && v.findings && worker && this.rows.has(worker)) {
      try {
        await this.label(issue.id, { [TURN]: now, [TURN_NOTE]: now })
        await this.toAgent(worker, approvalNoteForWorker(reviewer, round, v.findings, ISSUE_CLI, this.filedIn(issue)))
        this.log(`sent ${issue.key}'s approval note to its agent`)
      } catch (err) {
        await this.label(issue.id, {}, [TURN, TURN_NOTE])
        this.fail(`couldn't send ${issue.key}'s approval note to its agent (it's in the thread): ${(err as Error).message}`)
      }
    }
    if (to === "you" && v.verdict === "approve" && !asked) {
      await this.label(issue.id, {}, ["review.block", "review.at", "review.fix"])
      await close()
      return this.onward(issue, "agent")
    }
    if (to === "you") {
      await toYou()
      return close()
    }
    await this.label(issue.id, { status: "progress", "review.fix": "1", [TURN]: now }, ["review", "review.block", "review.at", ...WAITING])
    await close()
    try {
      await this.toAgent(worker!, findingsForWorker(reviewer, round, v.findings, ISSUE_CLI))
      this.log(`sent ${issue.key}'s findings to its agent`)
    } catch (err) {
      this.fail(`couldn't send ${issue.key}'s findings to its agent, so they're yours: ${(err as Error).message}`)
      await this.label(issue.id, {}, [TURN])
      await toYou()
    }
  }

  /** The open issues agents filed (label from) in the issue's project, newest first, for an
   *  approval note: what's filed already, so its worker doesn't file it again (DEV-10407). */
  private filedIn(issue: Issue): { key: string; title: string }[] {
    const project = this.projectOf(issue)
    if (!project) return []
    return this.store
      .issues()
      .filter((i) => i.id !== issue.id && i.status !== "done" && i.status !== "canceled" && this.store.labelOf(i.id, "from") !== null && this.projectOf(i) === project)
      .sort((a, b) => Number(b.id) - Number(a.id))
      .slice(0, 10)
      .map((i) => ({ key: i.key, title: i.title }))
  }

  /** Jacob asked for a review (R): refused when there's nothing to review (cantReview), before a
   *  worktree is made or a label written. The screen checks too, to say so at once; this is for what
   *  changed since it asked. */
  private async askedReview(issue: Issue, repo: string) {
    this.mustHaveRepo(issue)
    const why = cantReview(issue, await worktrees.work(repo, this.store.labelOf(issue.id, "branch") ?? branchOf(issue.id), parentBranch(issue)))
    if (why) throw new Error(why)
    return this.review(issue, 1, repo, null, true)
  }

  /** Starts the reviewer on an issue: in its worktree (made if it has none), briefed with the issue,
   *  where its work is, and on a later round the last findings and the worker's answer. */
  async review(issue: Issue, round: number, repo: string, last: { findings: string; answer: string } | null = null, asked = false) {
    const running = this.store.labelOf(issue.id, "review.block")
    if (running && this.rows.has(running)) throw new Error("a reviewer is already on it")
    const name = this.config.reviewer
    const profile = this.config.profiles[name]
    if (!profile) throw new Error(`no agent profile named ${name} to review`)
    this.mustHaveRepo(issue)
    const parent = parentBranch(issue)
    const branch = this.store.labelOf(issue.id, "branch") ?? branchOf(issue.id)
    const wt = await this.checkout(issue, repo, branch, parent, "the reviewer")
    if (!wt) throw new Error(`${repo} isn't a git repo, so there's no diff to review`)
    const base = await worktrees.baseOf(repo, parent)
    const replies = await this.store.thread(issue.id)
    const fixOf = !asked && this.standing(issue) ? (replies.findLast((r) => r.kind === "merge-failed")?.labels?.why ?? "landing it failed") : null
    const brief = reviewBrief({ issue, replies, branch: wt.branch, base, round, last, fixOf })
    const at = new Date().toISOString()
    // What it reads, so a second hand-off of the same work doesn't start another (ready).
    const head = await worktrees.tip(repo, wt.branch).catch(() => null)
    const r = await this.openTab(() => this.deps.spawn({ profile, cwd: wt.path, label: `${issue.key} review`, brief, session: sessionName(issue, this.parentOf(issue)) }))
    await this.attach(issue, r, { review: "agent", "review.block": r.block_id, "review.at": at, "review.round": String(round), reviewer: name, status: "review", branch: wt.branch, ...(asked ? { "review.asked": "1" } : {}), ...(head ? { "review.head": head } : {}) }, [...WAITING, "review.fix", ...(asked ? APPROVED : ["review.asked"]), ...(head ? [] : ["review.head"])])
    this.log(`started ${name} reviewing ${issue.key} (review ${round})`)
  }

  /** Labels an issue with the agent whose tab has just opened for it. When the board doesn't take that,
   *  nobody would follow the agent, so its tab closes again. Throws why. */
  private async attach(issue: Issue, tab: { block_id: string; session_id?: string }, set: Record<string, string>, unset: string[]) {
    try {
      await this.label(issue.id, set, unset)
    } catch (err) {
      await this.deps.closeTab(tab.block_id, tab.session_id).catch((e) => this.fail(`couldn't close the tab just opened for ${issue.key}: ${(e as Error).message}`))
      throw err
    }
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
      if (this.completing.has(issue.id) || this.refused.has(`complete:${issue.id}`) || (this.retryAt.get(issue.id) ?? 0) > now) continue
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
    void this.store.reply(issue.id, text, { author: "runner" }, `waits-${key}`).then(
      () => this.log(`told ${issue.key}'s thread it still waits on ${them}`),
      (err) => {
        if (!forGood(err)) this.told.delete(key) // the next look tells it
        this.fail(`couldn't tell ${issue.key}'s thread it still waits on ${them}: ${whyOf(err)}`)
      },
    )
  }

  /** Completes an issue's task. What needs it stays in its column: nothing leaves Backlog by itself. */
  async complete(issue: Issue) {
    try {
      await this.store.completeTask(issue.id)
      this.retryAt.delete(issue.id)
      this.log(`completed ${issue.key}'s task`)
    } catch (err) {
      if (forGood(err)) return this.notTaken(issue, `complete:${issue.id}`, `complete ${issue.key}'s task, so what needs it keeps waiting`, err)
      this.retryAt.set(issue.id, Date.now() + 60000)
      this.fail(`${issue.key} is done, but its task couldn't complete: ${(err as Error).message}`)
    }
  }

  // ---- Jacob's approval

  private projectOf = (issue: Issue) => issue.project ?? this.parentOf(issue)?.project ?? null

  /** A landing interrupted by a restart leaves its label behind: it goes, and the issue is Jacob's
   *  again (approve again). */
  private unstick() {
    for (const issue of this.store.issues()) {
      const key = `cut-off:${issue.id}:${this.store.labelOf(issue.id, "merge.at")}`
      if (!issue.merging || this.merging.has(issue.id) || this.refused.has(key)) continue
      this.merging.add(issue.id) // until the labels are written, so it's done once
      void this.store
        .label(issue.id, waitsForYou(), ["merge", "merge.at", ...APPROVED])
        .then(() => this.fail(`${issue.key}'s merge was cut off (the runner stopped): approve it again`))
        .catch((err) => this.notTaken(issue, key, `give ${issue.key} back to you after its merge was cut off`, err))
        .finally(() => this.merging.delete(issue.id))
    }
  }

  /** Who let it land, as a landing's `by` label says it (src/events.ts): jacob, the reviewer's
   *  profile, or none. */
  private approverName = (issue: Issue, by: Approver) => (by === "you" || typeof by === "object" ? "jacob" : by === "agent" ? (this.store.labelOf(issue.id, "reviewer") ?? this.config.reviewer) : "none")

  /** The project's review stages (its root's labels; a sub-issue with no project, its parent's). */
  stagesFor = (issue: Issue): Stages => stagesOf((k) => this.store.projectLabel(this.projectOf(issue), k))

  /** When Jacob approved it, if that approval stands (src/approval.ts): not taken back, and the
   *  project keeps approvals. Null otherwise. */
  private standing = (issue: Issue): string | null => (this.store.labelOf(issue.id, "approved") === "jacob" && this.keeps(issue) ? this.store.labelOf(issue.id, "approved.at") : null)
  private keeps = (issue: Issue) => keepsApproval(this.store.projectLabel(this.projectOf(issue), "approval"))

  /** Jacob approved. With the team stage on, it goes to the team; else it lands on main in the
   *  background (one at a time per repo), then Done. `cwd` is the issue's repo. */
  async approve(issue: Issue, cwd: string, drop: string[] = []) {
    if (issue.status !== "review") throw new Error(`${issue.key} isn't in review`)
    if (this.merging.has(issue.id) || issue.merging) throw new Error(`${issue.key} is already being merged`)
    if (stageAfter("you", this.stagesFor(issue)) === "team") return this.toTeam(issue, "Approved")
    return this.startLanding(issue, cwd, "you", drop)
  }

  /** Past stage `from` (null: just handed off), to the project's next stage that's on: the reviewer,
   *  Jacob, the team, or, when none is left, landing (then Done). The thread says what was skipped.
   *  Past the reviewer with Jacob's approval standing, his stage is passed too; with no reviewer
   *  nobody checked the fix, so it doesn't stand. */
  private async onward(issue: Issue, from: Stage | null) {
    const s = this.stagesFor(issue)
    const stands = from === "agent" ? this.standing(issue) : null
    if (stands && this.merging.has(issue.id)) return // he approved it again while the reviewer read it: it's landing
    const to = stageAfter(stands ? "you" : from, s)
    if (to === "agent") return this.review(issue, 1, this.repoOf(issue))
    if (to === "you") return this.label(issue.id, yourReview(), ["review.fix", "review.asked", ...APPROVED])
    const why = stands ? "The reviewer passed the fix, and your approval stands" : from === "agent" ? "The reviewer approved, and your review is off for this project" : s.you ? "" : "Review is off for this project"
    if (to === "team") return this.toTeam(issue, why)
    const by: Approver = stands ? { stands } : from === "agent" ? "agent" : "none"
    // Landing clears up at Done, closing the worker's tab: while the worker is still in a turn (the
    // one it handed off in), it waits for that turn to end (finished, landWaiting).
    const block = this.blockOf(issue)
    if (block && this.rows.has(block) && this.store.labelOf(issue.id, TURN) !== null)
      return this.label(issue.id, { review: "handoff", "review.by": typeof by === "object" ? "jacob" : by, status: "review" }, ["review.fix", "review.asked", ...WAITING])
    return this.startLanding(issue, this.repoOf(issue), by)
  }

  /** Over to the team stage (review=team), out of Jacob's hands. */
  private async toTeam(issue: Issue, why: string) {
    await this.label(issue.id, { review: "team", status: "review" }, [...WAITING, "review.fix", "review.asked", ...APPROVED])
    await this.note(issue, `${why}: over to the team stage. Its pull request is DEV-188's, not built yet, so it waits here.`, { author: "runner" }, `team:${issue.id}:${issue.version}`)
    this.log(`${issue.key}: over to the team`)
  }

  /** Lands it in the background (one at a time per repo), then Done. `by`: who approved it (Jacob,
   *  the reviewer, or nobody when no stage is on), which the thread says. Jacob's `a` is kept on the
   *  issue from here, so it can stand if this landing fails (src/approval.ts). `off`: labels that go
   *  in the same write. Throws, landing nothing, when the board doesn't take that. */
  private async startLanding(issue: Issue, cwd: string, by: Approver, drop: string[] = [], off: string[] = []) {
    const his = yourReview()
    await this.refuseNoRepo(issue, "merge", his, off.filter((k) => !(k in his)))
    this.merging.add(issue.id)
    const now = new Date().toISOString()
    const set: Record<string, string> = { merge: "running", "merge.at": now, ...(by === "you" && this.keeps(issue) ? approvedLabels(now, drop) : {}) }
    if (typeof by === "object") drop = dropsOf(this.store.labelOf(issue.id, "approved.drop"), this.store.openNeeds(issue.id))
    try {
      await this.label(issue.id, set, [...WAITING, ...off, ...(typeof by === "object" ? [] : APPROVED.filter((k) => !(k in set)))])
    } catch (err) {
      this.merging.delete(issue.id)
      throw err
    }
    const job = (this.landings.get(cwd) ?? Promise.resolve())
      .then(() => this.landIt(issue.id, cwd, by, drop))
      .catch((err) => this.fail(`couldn't merge ${issue.key}: ${(err as Error).message}`))
      .finally(() => this.merging.delete(issue.id))
    this.landings.set(cwd, job)
  }

  /** The landings in flight, for tests and for a clean stop. */
  landed = () => Promise.all(this.landings.values()).then(() => undefined)

  private async landIt(id: string, cwd: string, by: Approver, drop: string[]) {
    const issue = this.store.find(id)
    if (!issue) return
    // He took his standing approval back while this waited for another landing in the repo.
    if (typeof by === "object" && !this.standing(issue)) return this.label(id, yourReview(), ["merge", "merge.at", ...APPROVED])
    const branch = this.store.labelOf(id, "branch")
    if (!branch) {
      await this.note(issue, `${approvedBy(by)}. It has no branch, so there's nothing to merge.`, { author: "runner" })
      return this.toDone(issue, cwd, drop)
    }
    const project = this.projectOf(issue)
    let r: Landed
    try {
      this.log(`landing ${issue.key} (${branch})`)
      const parent = parentBranch(issue) // a sub-issue lands on its parent's branch
      r = await land({ repo: cwd, branch, parent, push: isOn(this.store.projectLabel(project, "push")), test: this.store.projectLabel(project, "test") })
    } catch (err) {
      const e = err instanceof LandError ? err : new LandError("repo", (err as Error).message)
      return this.notLanded(issue, branch, e, by)
    }
    await this.note(issue, landedText(branch, r, by), landedLabels(r, this.approverName(issue, by), typeof by === "object" ? by.stands : null), `merged:${id}:${r.to}`)
    this.log(r.already ? `${issue.key} was already on ${r.base}` : `landed ${issue.key} on ${r.base} (${r.to.slice(0, 7)})`)
    // It has landed whatever the board says now; an issue left in review is his to approve again, which
    // finds nothing more to merge (unstick).
    await this.toDone(issue, cwd, drop).catch((err) => this.fail(`${issue.key} landed, but not everything after it worked: ${(err as Error).message}`))
  }

  /** Into Done after landing: what Jacob said to drop goes first, then it clears up as a move to
   *  Done does. The task completes on the next look (settle). */
  private async toDone(issue: Issue, cwd: string, drop: string[]) {
    if (drop.length) {
      try {
        await persist(() => this.store.dropNeeds(issue.id), this.deps.waits)
        const them = andList(drop.map((n) => this.store.keyOf(n)))
        await this.note(issue, `Approved while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`, { author: "runner" })
      } catch (err) {
        this.fail(`${issue.key} landed, but what it waits on couldn't be dropped, so its task waits: ${(err as Error).message}`)
      }
    }
    await this.label(issue.id, { status: "done" }, [...WAITING, "review", "review.fix", "merge", "merge.at", ...APPROVED])
    await this.clearUp(issue, cwd)
  }

  /** It didn't land. A rebase that conflicts, tests that fail, or uncommitted work are the worker's
   *  to fix: back to In Progress, the error to the same agent. Anything else (main moved, a push
   *  refused) is Jacob's: it stays in his review, with the error in the thread. His approval stands
   *  through the worker's fix (src/approval.ts), until landing has failed too often: then it's his. */
  private async notLanded(issue: Issue, branch: string, e: LandError, by: Approver) {
    const out = e.output ? `\n\n\`\`\`\n${tail(e.output).replace(/```/g, "ˋˋˋ")}\n\`\`\`` : ""
    const worker = this.blockOf(issue)
    const running = !!worker && this.rows.has(worker)
    const workers = e.step === "rebase" || e.step === "tests" || e.step === "dirty"
    const fails = (Number(this.store.labelOf(issue.id, "approved.fails")) || 0) + 1
    const then = afterFailure({ approved: !!this.standing(issue), agentReview: this.stagesFor(issue).agent, fails })
    const where = !workers ? "It stays in your review: approve again once that's sorted." : afterNotLanded(then, running ? (issue.agent ?? "its agent") : null)
    await this.note(issue, `**${approvedBy(by)}, but it didn't merge**: ${e.message}. Nothing landed. ${where}${out}`, { author: "runner", kind: "merge-failed", why: e.message.slice(0, 200) })
    this.log(`${issue.key} didn't land: ${e.message}`)
    const now = new Date().toISOString()
    // His to sort out even where his review is off: there's no one else.
    if (!workers || then === "too-often") return this.label(issue.id, yourReview(now), ["merge", "merge.at", ...APPROVED])
    const stands = then === "stands"
    const set = { status: "progress", ...(stands ? { "approved.fails": String(fails) } : {}) }
    const unset = ["review", "review.fix", "review.round", "merge", "merge.at", ...(stands ? [] : APPROVED)]
    if (!running) return this.label(issue.id, { ...set, ...waitsForYou(now) }, unset)
    await this.label(issue.id, { ...set, [TURN]: now }, [...unset, ...WAITING])
    try {
      await this.toAgent(worker!, notLandedForWorker(issue.key, branch, parentBranch(issue) ?? "main", e, ISSUE_CLI, stands))
      this.log(`sent ${issue.key}'s merge error to its agent`)
    } catch (err) {
      this.fail(`couldn't send ${issue.key}'s merge error to its agent: ${(err as Error).message}`)
      await this.label(issue.id, waitsForYou(), [TURN])
    }
  }

  async handle(req: Request) {
    if (req.kind === "ready") return this.answer(req, () => this.ready(req))
    if (req.kind === "thread") return this.answer(req, () => this.thread(req))
    if (req.kind === "file") return this.answer(req, () => this.file(req))
    if (req.kind === "followUp") return this.answer(req, () => this.followUp(req))
    const issue = this.store.find(req.issue)
    if (!issue) throw new Error("no such issue on the board")
    if (req.kind === "assign") return this.start(issue, req.profile, req.cwd)
    if (req.kind === "clearUp") return this.clearUp(issue, req.cwd)
    if (req.kind === "review") return this.askedReview(issue, req.cwd)
    if (req.kind === "approve") return this.approve(issue, req.cwd, req.drop)
    if (req.kind === "resurrect") return this.resurrect(issue, req.cwd)
    const block = this.blockOf(issue)
    if (!block || !this.rows.has(block)) {
      // A Done issue's, cleared up between his writing and now: it comes back with what he wrote,
      // which is in the thread, as if its tab had been gone already.
      const back = req.kind === "send" && issue.status === "done" && !this.store.labelOf(issue.id, "followed") && parseResume(this.store.labelOf(issue.id, RESUME))
      if (back) return this.resurrect(issue, this.repoOf(issue))
      throw new Error(`${issue.key}'s agent isn't running`)
    }
    // A /command is pasted unchecked: the agent's transcript keeps it in a form of its own.
    if (req.kind !== "send" && req.kind !== "command") throw new Error(`no request ${(req as { kind: string }).kind}`) // a newer version's: refused, not sent as a message
    if (req.kind === "command") return void this.toAgent(block, req.text, { check: false }).catch((err) => this.fail(`couldn't send ${issue.key} ${req.text}: ${(err as Error).message}`))
    // A message opens a turn first, so the turn's end is after it. Delivering waits while someone
    // types in the agent's prompt: not something the runner's looks wait on.
    // To a Done issue's agent (still there: not cleared up yet), its answer is Jacob's to read, and
    // what kept it from being cleared up is judged afresh after it.
    const after = issue.status === "done"
    try {
      await this.label(issue.id, { [TURN]: new Date().toISOString(), ...(after ? { [BACK]: "yes" } : {}) }, after ? [LEFTOVER, LEFTOVER_AT] : [])
    } catch (err) {
      return this.undelivered(issue, `the board couldn't be told its turn started (${whyOf(err)})`) // nobody would wait for the answer
    }
    void this.message(issue, block, req).catch((err) => this.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
  }

  /** Sends `text` to the agent in `block` and checks it arrived (src/deliver.ts): after every
   *  message already queued for that pane, so two never go in together. */
  private toAgent(block: string, text: string, o?: { check?: boolean }): Promise<void> {
    const row = this.rows.get(block)
    if (!row) return Promise.reject(new Error(`no agent runs in ${block}`))
    const job = (this.sends.get(block) ?? Promise.resolve()).catch(() => {}).then(() => this.deps.deliver(row, text, o))
    this.sends.set(block, job)
    void job.catch(() => {}).finally(() => this.sends.get(block) === job && this.sends.delete(block))
    return job
  }

  /** Every message being delivered, done (for tests). */
  async delivered() {
    while (this.sends.size) await Promise.allSettled(this.sends.values())
  }

  /** Jacob's message to an issue's agent, its turn already open. One that doesn't arrive closes the
   *  turn again, and the thread says why (DEV-832). */
  private async message(issue: Issue, block: string, req: Extract<Request, { kind: "send" }>) {
    try {
      await this.toAgent(block, req.text)
    } catch (err) {
      await this.undelivered(issue, err instanceof Undelivered ? err.message : `the send failed (${(err as Error).message})`)
      return this.label(issue.id, {}, [TURN])
    }
    this.log(`sent ${issue.key} a message`)
    if (req.upto) await this.label(issue.id, { [SENT_UPTO]: req.upto }).catch((err) => this.fail(`sent ${issue.key} a message, but if its agent is brought back it's told it again: ${whyOf(err)}`))
  }

  /** Jacob's message didn't reach the agent: the runner's error and the thread say why. */
  private async undelivered(issue: Issue, why: string) {
    this.fail(`couldn't deliver ${issue.key} a message: ${why}`)
    await this.note(issue, `Couldn't deliver your message: ${why}. Send it again.`, { author: "runner", kind: "undelivered" })
  }

  /** The issue an agent's request is about: the one whose agent runs in its pane (with `reviewer`,
   *  or whose reviewer does), else its branch's (`req.issue`). */
  private agentIssue(req: { issue: string; block?: string }, reviewer = false): Issue {
    const mine = (i: Issue) => this.blockOf(i) === req.block || (reviewer && this.store.labelOf(i.id, "review.block") === req.block)
    const issue = (req.block ? this.store.issues().find(mine) : undefined) ?? this.store.find(req.issue)
    if (!issue) throw new Error(req.block ? `no issue has the agent in ${req.block}` : "no such issue on the board")
    return issue
  }

  /** Who in the issue's thread an agent's request is from: its reviewer when it runs in the
   *  reviewer's pane, else its agent. */
  private authorOf(issue: Issue, block?: string): string {
    if (block && this.store.labelOf(issue.id, "review.block") === block) return this.store.labelOf(issue.id, "reviewer") ?? this.config.reviewer
    return issue.agent ?? "agent"
  }

  /** Answers an agent's request (`issue ready|thread|new|follow-up`) in answers/<id>.json, which its
   *  `issue` prints: what it did, or why it couldn't. A refusal is the agent's to act on, not the
   *  runner's error; the board not taking a write is both. */
  private async answer(req: { kind: string; id: string; issue: string }, fn: () => Promise<string>) {
    try {
      writeAnswer(req.id, { ok: true, text: await fn() }, this.stateDir)
    } catch (err) {
      const error = (err as Error).message
      writeAnswer(req.id, { ok: false, error }, this.stateDir)
      if (err instanceof WriteError) this.fail(`couldn't do what an agent asked (${req.kind}, #${req.issue || "?"}): ${error}`)
      else this.log(`refused an agent's ${req.kind} (#${req.issue || "?"}): ${error}`)
    }
  }

  /** The issue's thread as Markdown, for its agent (`issue thread`). */
  private async thread(req: Extract<Request, { kind: "thread" }>): Promise<string> {
    const issue = this.agentIssue(req, true)
    return threadMarkdown(issue, await this.store.thread(issue.id), req.since)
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
      const n = this.store.find(want)
      if (!n) throw new Error(`no issue ${k} on the board`)
      return n.id
    })
    const project = this.projectOf(from)
    const repo = this.store.labelOf(from.id, "repo")
    const labels = { status: req.status, from: from.key, ...(project ? { project } : {}), ...(repo ? { repo } : {}) }
    const body = req.body?.trim()
    const made = await persist(() => this.store.createIssue(from.team, body ? `${title}\n\n${body}` : title, labels, { needs, key: `file:${req.id}` }), this.deps.waits)
    this.log(`${from.key}'s agent filed ${made.key}`)
    const noted = await this.note(from, `filed ${made.key}: ${title}`, { author: this.authorOf(from, req.block), kind: "filed", filed: made.id }, `filed:${req.id}`)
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
    const his = issue.status === "review" && this.store.labelOf(issue.id, "review") === "you" && this.store.labelOf(issue.id, "review.fix") === null
    if (issue.status === "done") throw new Error(`${issue.key} is already done: work that needs another landing goes on a follow-up issue (\`issue follow-up "what's left"\`), handed off from there`)
    if (issue.status === "canceled") throw new Error(`${issue.key} is already canceled`)
    const text = req.text.trim()
    if (!text) throw new Error("ready needs a summary of what changed")
    await this.reply(issue.id, text, { author: issue.agent ?? "agent", kind: "summary" }, `ready:${req.id}`)
    if (his && (await this.reviewedAlready(issue))) {
      this.log(`${issue.key} was handed off again with nothing new since its review: it stays in your review`)
      return "nothing changed since its review, so it stays in Jacob's review, with your summary on its thread"
    }
    await this.label(issue.id, { status: "review" })
    const handedOff = "handed off; it is In Review with your summary on its thread"
    this.log(`${issue.key} is ready for review`)
    // A hand-off that answers a review's findings is its next round, told what was asked and the
    // worker's summary, even where the project's agent review is off (the review was Jacob's R), and
    // still his when he asked for it. Otherwise, with agent review off, it goes on to the next stage.
    const reviewer = this.store.labelOf(issue.id, "review.block")
    if (reviewer && this.rows.has(reviewer)) return handedOff
    const fixing = this.store.labelOf(issue.id, "review.fix") !== null
    if (!fixing && !this.stagesFor(issue).agent) {
      await this.onward(issue, null)
      return handedOff
    }
    const round = fixing ? (Number(this.store.labelOf(issue.id, "review.round")) || 1) + 1 : 1
    const asked = fixing && this.store.labelOf(issue.id, "review.asked") !== null
    try {
      const last = fixing ? { findings: lastVerdict(await this.store.thread(issue.id))?.text ?? "", answer: text } : null
      await this.review(issue, round, this.repoOf(issue), last, asked)
    } catch (err) {
      this.fail(`${issue.key} is in review, but its reviewer didn't start, so it's yours: ${(err as Error).message}`)
      await this.label(issue.id, waitsForYou(), ["review.fix", ...APPROVED])
    }
    return handedOff
  }

  /** Whether the issue's branch is as its last reviewer read it (label review.head): the same
   *  commit, and nothing uncommitted then or now. Not when it can't be told. */
  private async reviewedAlready(issue: Issue): Promise<boolean> {
    const read = this.store.labelOf(issue.id, "review.head")
    const branch = this.store.labelOf(issue.id, "branch")
    if (!read || read.endsWith("+dirty") || !branch) return false
    return (await worktrees.tip(this.repoOf(issue), branch).catch(() => null)) === read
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
    const made = this.store.issues().find((i) => this.store.labelOf(i.id, "follows.req") === req.id)
    if (!made && issue.status !== "done") throw new Error(`${issue.key} isn't Done: hand off with \`issue ready\`, no follow-up needed`)
    const done = made ? (this.store.find(this.store.labelOf(made.id, "follows") ?? "") ?? issue) : issue
    // One follow-up per Done issue (DEV-10407): asked by branch, with no pane the runner knows (by
    // hand, or a lost pane label), each new request used to open another, with nobody on it.
    const followed = made ? null : this.store.labelOf(done.id, "followed")
    if (followed) throw new Error(`${done.key} already has a follow-up, ${this.store.keyOf(followed)}: carry on there, and hand off with \`issue ready\` from it`)
    const repo = this.repoOf(done)
    const project = this.projectOf(done)
    const old = this.store.labelOf(done.id, "branch")
    const keep = !!old && (await worktrees.hasBranch(repo, old))
    const l = (k: string) => this.store.labelOf(done.id, k)
    const follow =
      made ??
      (await persist(
        () =>
          this.store.createIssue(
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
        this.deps.waits,
      ))
    const branch = keep ? old! : branchOf(follow.id)
    const wt = await this.checkout(follow, repo, branch, parentBranch(done), "the follow-up")
    const block = l("rex.block")
    // The agent and its open turn move over: its turn's reply goes on the follow-up's thread.
    await this.label(follow.id, { branch, ...(block ? { "rex.block": block, [TURN]: l(TURN) ?? new Date().toISOString() } : {}) })
    // The conversation is the follow-up's now: writing to the Done issue no longer brings it back.
    // Its pane and branch are the follow-up's too, so nothing of the Done one is left to clear up.
    await this.label(done.id, { followed: follow.id }, [...(block ? ["rex.block", TURN] : []), ...AFTER_DONE, ...WAITING])
    await this.note(done, `Follow-up: ${follow.key}, ${title}. ${done.agent ?? "Its agent"} carries on there.`, { author: "runner", kind: "follow-up" }, `follow-up-note:${req.id}`)
    this.log(`opened ${follow.key}, a follow-up to ${done.key}`)
    return `opened ${follow.key}, a follow-up linked to ${done.key}, and moved you onto it. Work on branch ${branch}${wt ? ` in ${wt.path}` : ""}, commit there, and hand off with \`issue ready "what changed"\`: it goes through review.`
  }

  /** What the start rule (src/starting.ts) reads of the board and Rex. */
  startFacts = (): StartFacts => ({
    hasAgent: (i) => {
      const block = this.blockOf(i)
      return (!!block && this.rows.has(block)) || this.starts.has(i.id)
    },
    started: (i) => !!this.blockOf(i),
    openNeeds: (i) => this.store.openNeeds(i.id),
    failed: (i) => this.store.labelOf(i.id, "start") === "failed" || this.unmarked.get(i.id) === i.version,
    group: (i) => sessionName(i, this.parentOf(i)),
    max: (g) => maxAgents(this.store.projectLabel(g, "agents")),
  })

  /** Starts the agents of assigned issues in Todo that nothing blocks, as many as their projects
   *  have room for (DEV-366). On every look, so one starts as soon as its last blocker completes or
   *  another agent hands off. A start that fails is marked (start=failed) and not tried again until
   *  Jacob assigns it or moves it to Todo again. */
  private autostart() {
    for (const issue of toStart(this.store.issues(), this.startFacts())) {
      const profile = issue.agent!
      try {
        this.start(issue, profile, this.repoOf(issue))
        this.log(`starting ${profile} on ${issue.key}: it's in Todo, assigned, and nothing blocks it`)
      } catch (err) {
        this.fail(`couldn't start ${profile} on ${issue.key}: ${(err as Error).message}`)
        void this.startFailed(issue)
      }
    }
  }

  /** Starts an agent on an issue in the background, since a new worktree's setup can take minutes
   *  (npm ci) and the runner keeps looking meanwhile. One start per issue at a time. One that fails
   *  is marked start=failed, so the start rule doesn't try it again by itself. */
  private start(issue: Issue, profileName: string, cwd: string) {
    if (this.starts.has(issue.id)) throw new Error(`${issue.key}'s agent is already starting`)
    if (!this.config.profiles[profileName]) throw new Error(`no agent profile named ${profileName}`)
    const job = this.assign(issue, profileName, cwd)
      .catch((err) => {
        this.fail(`couldn't start ${profileName} on ${issue.key}: ${(err as Error).message}`)
        return this.startFailed(issue)
      })
      .finally(() => this.starts.delete(issue.id))
    this.starts.set(issue.id, job)
  }

  /** Marks an issue whose agent didn't start, so the start rule leaves it until Jacob does something.
   *  Told only here when the board doesn't take the mark: otherwise every look would start it again,
   *  worktree, setup, tab and all. It's tried again once anything about the issue changes. */
  private async startFailed(issue: Issue) {
    this.unmarked.set(issue.id, this.store.find(issue.id)?.version ?? issue.version)
    try {
      await this.label(issue.id, { start: "failed" })
      this.unmarked.delete(issue.id)
    } catch (err) {
      this.fail(`couldn't mark that ${issue.key}'s agent didn't start: ${whyOf(err)}`)
    }
  }

  /** Opens an agent's tab (a worker's, a reviewer's, a resurrected one's) once the one before has
   *  opened or failed: never two at once (DEV-10385). Opening one trusts its folder first, by
   *  rewriting ~/.claude.json with no lock, so of four opened together one kept its trust and three
   *  sat at Claude Code's "trust this folder"; and two that each find their project's Rex session
   *  missing would each make it. Only the opening waits (a fraction of a second each): worktrees
   *  are still made and set up side by side. */
  private openTab<T>(open: () => Promise<T>): Promise<T> {
    const tab = this.lastTab.then(open)
    this.lastTab = tab.catch(() => {}) // its own caller says it failed; the next one opens all the same
    return tab
  }

  /** The starts in flight, for tests and for a clean stop. */
  started = () => Promise.all(this.starts.values()).then(() => undefined)

  /** Starts an agent on an issue, briefed with the issue and its thread so far. */
  private async assign(issue: Issue, profileName: string, cwd: string) {
    const profile = this.config.profiles[profileName]
    if (!profile) throw new Error(`no agent profile named ${profileName}`)
    await this.refuseNoRepo(issue, "start", waitsForYou())
    // Its own worktree on its own branch (a sub-issue's starts from its parent's), set up.
    const wt = await this.checkout(issue, cwd, branchOf(issue.id), parentBranch(issue), "the agent")
    const replies = await this.store.thread(issue.id)
    const brief = workerBrief({ issue, replies, blockers: await this.blockerWork(issue), worktree: wt, cli: ISSUE_CLI })
    const started = new Date().toISOString()
    const r = await this.openTab(() => this.deps.spawn({ profile, cwd: wt?.path ?? cwd, label: issue.key, brief, session: sessionName(issue, this.parentOf(issue)) }))
    const status = onceStarted(issue.status)
    const upto = replies.at(-1)?.id
    await this.attach(issue, r, { agent: profileName, "rex.block": r.block_id, [TURN]: started, ...(wt ? { branch: wt.branch } : {}), ...(upto ? { [SENT_UPTO]: upto } : {}), status }, [...WAITING, "start", RESUME, ...(upto ? [] : [SENT_UPTO])])
    this.log(`started ${profileName} on ${issue.key}`)
  }

  /** What the issue's finished blockers did, for its brief: each one's final summary (its hand-off,
   *  else its agent's last reply) and its commits (what its landing put on main, else what its
   *  branch has that main hasn't). One that can't be read is left out rather than stop the start. */
  async blockerWork(issue: Issue): Promise<BlockerWork[]> {
    const out: BlockerWork[] = []
    for (const id of issue.needs) {
      if (this.store.taskState(id) !== "completed") continue
      const b = this.store.find(id)
      try {
        const replies = await this.store.thread(id)
        const summary = replies.findLast((r) => r.summary) ?? replies.findLast((r) => r.agent && r.kind === null && r.who !== "runner")
        const landed = replies.findLast((r) => r.kind === "merged")
        const at = landed ? landedCommits(landed.text) : null
        const branch = this.store.labelOf(id, "branch")
        const repo = b ? this.repoOf(b) : this.config.cwd
        const commits = at ? await worktrees.commits(repo, { to: at.to, n: at.commits }) : branch ? await worktrees.commits(repo, { branch }) : []
        out.push({ key: b?.key ?? this.store.keyOf(id), title: b?.title ?? "", summary: summary?.text ?? null, commits })
      } catch (err) {
        this.fail(`couldn't read what ${this.store.keyOf(id)} did for ${issue.key}'s brief: ${(err as Error).message}`)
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
    if (this.starts.has(issue.id) || this.catchUps.has(issue.id)) return void this.log(`${issue.key}'s agent is already coming back: what Jacob wrote meanwhile goes to it once it's up`)
    const job = this.bringBack(issue, cwd)
      .then(() => void this.catchUps.set(issue.id, Date.now()))
      .catch((err) => this.fail(`couldn't resurrect ${issue.key}'s agent: ${(err as Error).message}`))
      .finally(() => this.starts.delete(issue.id))
    this.starts.set(issue.id, job)
  }

  /** Sends each just-brought-back agent what Jacob wrote after its first message was made (while
   *  its worktree was set up and its tab opened): his replies after sent.upto, once its pane is
   *  listed, as a message he sent (a turn, sent.upto moved on). */
  async catchUp(now = Date.now()) {
    for (const [id, since] of this.catchUps) {
      const issue = this.store.find(id)
      const block = issue ? this.blockOf(issue) : null
      if (!issue || !block || now - since > CATCH_UP_FOR) {
        this.catchUps.delete(id)
        continue
      }
      if (!this.rows.has(block)) continue
      // Forgotten only once the board has taken it: a look that can't read or label leaves it to the next.
      let missed: ReturnType<typeof unsent>
      try {
        missed = unsent(await this.store.thread(id), this.store.labelOf(id, SENT_UPTO))
        if (missed.length) await this.store.label(id, { [TURN]: this.store.labelOf(id, TURN) ?? new Date(now).toISOString() }, WAITING)
      } catch (err) {
        if (forGood(err)) this.catchUps.delete(id)
        await this.notTaken(issue, `catch-up:${id}:${since}`, `send ${issue.key}'s agent what you wrote while it came back`, err)
        continue
      }
      this.catchUps.delete(id)
      if (!missed.length) continue
      const text = missed.map((m) => m.text.trim()).join("\n\n")
      void this.message(issue, block, { kind: "send", issue: id, text, upto: missed.at(-1)!.id }).catch((err) => this.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
      this.log(`sent ${issue.key}'s agent ${missed.length} message${missed.length === 1 ? "" : "s"} written while it came back`)
    }
  }

  private async bringBack(issue: Issue, cwd: string) {
    const block = this.blockOf(issue)
    // Only a pane its agent still runs in is brought into view. One left at a shell (the agent
    // exited, or Rex restored the pane without it) gets the resume line typed in, below.
    if (block && this.rows.has(block)) {
      await this.deps.focusBlock(block)
      return this.log(`${issue.key}'s agent is still running: brought it into view`)
    }
    const command = parseResume(this.store.labelOf(issue.id, RESUME))
    if (!command) throw new Error("it has no conversation to resume (A re-assigns it)")
    this.mustHaveRepo(issue)
    const branch = this.store.labelOf(issue.id, "branch")
    // A Done issue's (DEV-828) comes back on its branch while that's there, else in the main checkout.
    const done = issue.status === "done"
    const where = done ? doneWhere(!!branch && (await worktrees.hasBranch(cwd, branch))) : branch ? "worktree" : null
    const wt = where === "worktree" ? await this.checkout(issue, cwd, branch!, parentBranch(issue), "the agent") : null
    const home = where === "main" ? ((await worktrees.mainCheckout(cwd)) ?? cwd) : cwd
    const replies = await this.store.thread(issue.id)
    const missed = unsent(replies, this.store.labelOf(issue.id, SENT_UPTO))
    const unmerged = done && branch && where === "worktree" ? ((await worktrees.unmerged(cwd, branch).catch(() => null))?.commits ?? 0) : 0
    const text = done && missed.length ? doneBrief({ key: issue.key, branch, where: where!, dir: wt?.path ?? home, unmerged, messages: missed, cli: ISSUE_CLI }) : catchUp(missed)
    let file: string | null = null
    if (text) {
      const dir = join(this.stateDir ?? stateDir(), "prompts")
      mkdirSync(dir, { recursive: true })
      file = join(dir, `${issue.id}-${Date.now()}.md`)
      writeFileSync(file, text)
    }
    const dir = wt?.path ?? home
    const line = resumeShell(command, file)
    // Typed into its old pane only when a shell runs in front there; an agent Rex's list missed, any
    // other program, or not knowing gets a new tab, and the old pane is left as it is.
    const atShell = !!block && isShell(await this.deps.foreground(block).catch(() => null))
    const reused = atShell && (await this.deps.typeInto(block!, inPane(dir, line)))
    const r = reused ? { block_id: block! } : await this.openTab(() => this.deps.resume({ agent: command[0]!, cwd: dir, label: issue.key, line, session: sessionName(issue, this.parentOf(issue)) }))
    // Its first message opens a turn, as a sent one does; without one it waits for Jacob.
    const upto = missed.at(-1)?.id
    const status = onceStarted(issue.status)
    // A Done issue's (DEV-828) is labelled back, so what it answers comes to Home though it stays Done,
    // and seen.at says Jacob was just there (he wrote), which is what its quiet while counts from.
    const set = { "rex.block": r.block_id, status, ...(text ? { [TURN]: new Date().toISOString() } : {}), ...(upto ? { [SENT_UPTO]: upto } : {}), ...(done ? { [BACK]: "yes", [SEEN]: new Date().toISOString() } : {}) }
    const unset = [...(text ? WAITING : [TURN]), ...(done ? [LEFTOVER, LEFTOVER_AT] : [])]
    // Its old pane isn't the runner's to close, whatever the board says.
    await (reused ? this.label(issue.id, set, unset) : this.attach(issue, r, set, unset))
    this.log(`resurrected ${issue.key}'s agent${reused ? " in its open pane" : ""}${missed.length ? `, with ${missed.length} message${missed.length === 1 ? "" : "s"} from while it was down` : ""}`)
  }

  /** The issue's worktree (null when `repo` isn't a git checkout), made if need be. A new one is set
   *  up first by the repo's "worktree created" hook (src/hooks.ts), so what works in it finds its
   *  packages; so is one whose setup didn't finish (it failed, or the runner stopped mid-way). When
   *  the setup fails the issue's thread says so, with its log's end, it's Jacob's, and this throws:
   *  `who` doesn't start. */
  private async checkout(issue: Issue, repo: string, branch: string, base: string | null, who: string): Promise<worktrees.Worktree | null> {
    const wt = await worktrees.ensure(repo, branch, base, this.worktreeRoot)
    if (!wt) return null
    const main = (await worktrees.list(repo))[0]!.path
    const log = join(this.stateDir ?? stateDir(), "worktrees", basename(main), `${worktrees.slug(branch)}.log`)
    const unfinished = log.replace(/\.log$/, ".unfinished")
    if (!wt.created && !existsSync(unfinished)) return wt
    mkdirSync(join(log, ".."), { recursive: true })
    writeFileSync(unfinished, "")
    const configured = this.config.hooks?.[repo] ?? this.config.hooks?.[main]
    const r = await runHook("worktree created", { cwd: wt.path, repo: main, env: { BOARD_BRANCH: branch }, configured, log })
    if (r && r.code !== 0) {
      await this.note(issue, setupFailedText(who, r), { author: "runner", kind: "setup-failed" })
      await this.label(issue.id, waitsForYou()).catch((err) => this.fail(`couldn't mark ${issue.key} as waiting for you: ${whyOf(err)}`))
      throw new Error(`its worktree's setup (${r.source}) failed with exit ${r.code}; see ${log}`)
    }
    rmSync(unfinished)
    if (r) this.log(`set up ${issue.key}'s worktree (${r.source})`)
    return wt
  }

  private parentOf = (issue: Issue): Issue | null => (issue.parent ? this.store.find(issue.parent) : null)

  /** Clears up after a Done issue that still holds its agent's tab, or whose clear-up was refused,
   *  and after a canceled one that still holds an agent's or a reviewer's tab (DEV-10407)
   *  (src/leftover.ts has the rule). One a look, after the queue, so it never runs beside a request
   *  about the same issue and a long list of them doesn't hold the look up. */
  async clearLeftover(now = Date.now()) {
    const issues = this.store.issues()
    const l = (id: string, k: string) => this.store.labelOf(id, k)
    for (const issue of issues) {
      if ((issue.status !== "done" && issue.status !== "canceled") || (this.clearAt.get(issue.id) ?? 0) > now) continue
      const block = this.blockOf(issue)
      const reviewer = issue.status === "canceled" && l(issue.id, "review.block") !== null
      // Most Done and canceled issues: cleared up already. Out before `shared`, which reads every issue.
      if (!block && !reviewer && l(issue.id, LEFTOVER) === null) continue
      const branch = l(issue.id, "branch")
      const row = block ? this.rows.get(block) : undefined
      const may = mayClear({
        status: issue.status,
        block,
        reviewer,
        leftover: l(issue.id, LEFTOVER) !== null,
        back: l(issue.id, BACK) !== null,
        waitingYou: l(issue.id, "waiting") === "you",
        seenAt: l(issue.id, SEEN),
        turnAt: l(issue.id, TURN),
        state: row ? (row.state ?? "idle") : null,
        busy: this.starts.has(issue.id) || this.catchUps.has(issue.id) || this.merging.has(issue.id) || (!!block && (this.posting.has(block) || this.sends.has(block))),
        shared: issues.some((o) => o.id !== issue.id && o.status !== "done" && o.status !== "canceled" && ((!!block && this.blockOf(o) === block) || (!!branch && l(o.id, "branch") === branch))),
        now,
      })
      if (!may) continue
      return this.clearUp(issue, this.repoOf(issue)).catch((err) => {
        this.clearAt.set(issue.id, now + RETRY_EVERY)
        this.fail(`couldn't clear up after ${issue.key}: ${(err as Error).message}`)
      })
    }
  }

  /** The issue is done, so its agent's work is over: its tab closes (that one tab, never its
   *  session) and its worktree goes (the branch stays). A worktree with uncommitted changes stays,
   *  and so does its tab: the issue says why, and it's tried again (clearLeftover). Its labels go
   *  last, so a runner stopped half-way finishes it on its next look. `cwd` is the issue's repo.
   *  A canceled issue's agent is stopped all the same (DEV-10407): its tab closes first, and only a
   *  worktree with uncommitted changes stays. */
  private async clearUp(issue: Issue, cwd: string) {
    const block = this.blockOf(issue)
    const branch = this.store.labelOf(issue.id, "branch")
    if (branch && issue.status !== "canceled") {
      // Before the tab closes, so a worktree that can't go keeps its agent too.
      try {
        await worktrees.removable(cwd, branch)
      } catch (err) {
        return this.staysBehind(issue, "its worktree couldn't be checked", err as Error)
      }
    }
    if (block) {
      try {
        await this.deps.closeTab(block, this.rows.get(block)?.session_id)
      } catch (err) {
        return this.staysBehind(issue, "its tab didn't close", err as Error)
      }
    }
    const reviewer = this.store.labelOf(issue.id, "review.block")
    if (reviewer) await this.deps.closeTab(reviewer, this.rows.get(reviewer)?.session_id).catch((err) => this.fail(`${issue.key} is done, but its reviewer's tab didn't close: ${(err as Error).message}`))
    const drop = (keys: string[]) => {
      const had = keys.filter((k) => this.store.labelOf(issue.id, k) !== null)
      return had.length ? this.label(issue.id, {}, had) : undefined
    }
    if (branch) {
      try {
        await worktrees.remove(cwd, branch)
      } catch (err) {
        await drop(["rex.block", TURN, ...REVIEW_LABELS]) // its tab is gone already
        return this.staysBehind(issue, "its worktree couldn't be removed", err as Error)
      }
    }
    await drop(["rex.block", TURN, TURN_NOTE, ...WAITING, ...REVIEW_LABELS, ...AFTER_DONE])
    this.clearAt.delete(issue.id)
    this.log(`cleared up after ${issue.key}${issue.status === "canceled" ? ", canceled" : ""}`)
  }

  /** A Done issue's clear-up was refused: the reason goes on the issue (a Needs-you row until it's
   *  gone) and once in its thread, and it's tried again in a while. Said again only when it changes. */
  private async staysBehind(issue: Issue, what: string, err: Error) {
    this.clearAt.set(issue.id, Date.now() + RETRY_EVERY)
    const no = err instanceof worktrees.NotRemovable ? err : null
    const why = (no?.why ?? `${what}: ${firstLine(err.message)}`).slice(0, 200)
    const had = this.store.labelOf(issue.id, LEFTOVER)
    if (had === why) return
    const status = issue.status === "canceled" ? "canceled" : "done"
    this.fail(`${issue.key} is ${status}, but ${why}, so it isn't cleared up`)
    const key = `leftover:${issue.id}:${this.blockOf(issue) ?? ""}:${why}`.slice(0, 200)
    await this.note(issue, leftoverText(issue.key, issue.agent, no ? err.message : `${what} (${firstLine(err.message)})`, !!no?.dirty, status), { author: "runner", kind: "leftover" }, key)
    await this.label(issue.id, { [LEFTOVER]: why, ...(had ? {} : { [LEFTOVER_AT]: new Date().toISOString() }) })
  }
}
