// Jacob's actions on the screen (DEV-10480, out of src/watch.ts): assign, move, approve, message,
// ask for changes, ask for a review, resurrect, a /command, go to an agent's tab, open the diff. Each
// writes his own change to the board and, for anything that touches an agent, queues a request the
// runner does (src/requests.ts). What the screen observes (agents' live state, the runner's health)
// is the Watcher's, which these ask whether an agent runs and through which they say what went wrong.

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { focus, mySession, hasTab } from "./agents"
import { verdictMark } from "./events"
import { answered } from "./leftover"
import { andList, branchOf, cantMove, hisReview, parentBranch, type Issue, type Status } from "./model"
import { enqueue } from "./requests"
import { onWrite, parseResume } from "./resurrect"
import { cantReview, stageAfter, stagesOf } from "./review"
import type { Store } from "./store"
import type { Watcher } from "./watch"
import * as worktrees from "./worktrees"
import { whyOf } from "./writes"
import { AGENT, APPROVED_LABELS, BRANCH, BY, FOLLOWED, KIND, KINDS, RESUME, REVIEW, REVIEW_BLOCK, REVIEW_FIX, REX_BLOCK, SEEN, START, STATUS, WAITING_LABELS, type Label } from "./labels"

export class Actions {
  constructor(
    private store: Store,
    private watcher: Watcher,
    private rex: HunkDeps = { mySession, hasTab, hunkOpen: "hunk-open" },
  ) {}

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, REX_BLOCK)

  /** Opens the issue's diff in Hunk (hunk-open: the "hunk" tab of this Rex session). Jacob's notes
   *  go to the issue's agent (HUNK_AGENT, read by the dotfiles' agent-send), which starts a turn,
   *  so the runner moves it back to In Progress. `repo` is the issue's repo folder. Resolves once the screen
   *  has said what went wrong, if anything.
   *  hunk-open finds the session from $REX_SESSION, which Rex doesn't set in a pane; without it,
   *  it runs hunk inline, printing the diff into our pipe and exiting 0 (DEV-10181). So the screen
   *  gives it the session its own pane is in, and takes output on its stdout (it prints nothing when
   *  it opens a tab) or no tab afterwards as Hunk not shown. Hunk in its tab exits at once on an
   *  empty diff, taking the tab with it, so that is checked first and said as it is (DEV-11046). */
  async openDiff(issue: Issue, repo: string): Promise<void> {
    const say = (e: string) => void this.watcher.say(e)
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (!branch) return say(`${issue.key} has no branch to diff`)
    let base: string, dir: string
    try {
      base = await worktrees.baseOf(repo, parentBranch(issue))
      dir = (await worktrees.list(repo)).find((c) => c.branch === branch)?.path ?? repo
    } catch (err) {
      return say(`couldn't diff ${issue.key}: ${(err as Error).message}`)
    }
    const stat = await worktrees.diffStat(dir, branch, base)
    if (!stat) return say(`couldn't diff ${issue.key}: git can't compare ${branch} with ${base}`)
    if (!stat.files) return say(`nothing to show: ${branch} has no changes since ${base}`)
    const session = await this.rex.mySession()
    if (!session) return say("couldn't open Hunk: no Rex session for this screen")
    const block = this.blockOf(issue)
    const running = !!block && this.watcher.listed(block)
    const env = { ...process.env, REX_SESSION: session, ...(running ? { HUNK_AGENT: block! } : {}) }
    const warn = notesWarning(issue, running, hunkOpenScript(this.rex.hunkOpen))
    const ran = await new Promise<{ err: Error | null; stdout: string; stderr: string }>((resolve) =>
      execFile(this.rex.hunkOpen, ["diff", `${base}...${branch}`], { cwd: dir, env, timeout: 20000 }, (err, stdout, stderr) => resolve({ err, stdout, stderr })),
    )
    if (ran.err) return say(`couldn't open Hunk: ${(ran.stderr || ran.err.message).trim().split("\n").pop()}`)
    // A clean exit isn't proof (above): the review is open when its tab is.
    if (ran.stdout.trim()) return say("couldn't open Hunk: hunk-open ran it here instead of in a tab")
    const open = await this.rex.hasTab(session, "hunk").catch(() => true) // Rex can't say: trust the exit
    if (!open) say(`Hunk closed straight away: its tab in this screen's session is gone`)
    else if (warn) say(warn)
  }

  /** Jacob approves an issue in review. The runner lands it (or hands it to the team stage), and
   *  the thread keeps his approval: one the board doesn't take isn't acted on. False, with the screen
   *  saying why, when it isn't approved. `drop`: needs he said to drop. `repo` is the issue's repo folder. */
  async approve(issue: Issue, repo: string, drop: string[] = []): Promise<boolean> {
    const no = (why: string) => (this.watcher.say(why), false)
    if (issue.status !== "review") return no(`${issue.key} isn't in review`)
    if (issue.merging) return no(`${issue.key} is already being merged`)
    // An event, not a message (DEV-608): the thread shows it as `✓ you approved`. Keyed by the issue's
    // version, so two screens approving the same review at once post it once (DEV-10160); after a
    // landing that failed the issue has moved on, and approving again is a new one.
    try {
      await this.store.reply(issue.id, "Approved.", { [KIND]: KINDS.approval, [BY]: "jacob" }, `approval:${issue.id}:${issue.version}`)
    } catch (err) {
      return no(`${issue.key} isn't approved: ${whyOf(err)}`)
    }
    enqueue({ kind: "approve", issue: issue.id, repo, ...(drop.length ? { drop } : {}) })
    return true
  }

  /** What stands in the way of approving: what the issue still waits on (a yes drops it once it
   *  lands), or that it would go to Done with nothing to land against the reviewer's verdict
   *  (DEV-10450), since Done can't be taken back. Unmerged commits don't: approving merges them.
   *  `repo` is the issue's repo folder. */
  async beforeApprove(issue: Issue, repo: string): Promise<{ question: string; drop: string[] } | null> {
    const drop = this.store.openNeeds(issue.id)
    const waits = drop.length ? `${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}` : null
    const empty = await this.nothingToLand(issue, repo)
    if (empty) return { question: `${waits ? `${waits}, there's ` : ""}nothing to land, and ${empty}: Done anyway?`, drop }
    return waits ? { question: `${waits}: approve and merge anyway?`, drop } : null
  }

  /** Why approving an issue with nothing to land needs a yes: the reviewer asked for changes and
   *  nothing was handed off since (or its thread can't be read to tell). Null when it has commits to
   *  land, when approving hands it to the team rather than to Done, and when the reviewer had no
   *  objection: work that's already on main is simply Done (DEV-510). */
  private async nothingToLand(issue: Issue, repo: string): Promise<string | null> {
    const project = issue.project ?? this.store.issues().find((i) => i.id === issue.parent)?.project ?? null
    if (stageAfter("you", stagesOf((k) => this.store.projectLabel(project, k))) === "team") return null
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (branch) {
      // A branch that can't be compared doesn't land either: the landing says why.
      const u = await worktrees.unmerged(repo, branch, parentBranch(issue)).catch(() => null)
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
   *  says; null, with the screen saying why, when the board doesn't take it. `repo` is the issue's repo folder. */
  async assign(issue: Issue, profileName: string, repo: string): Promise<string | null> {
    if (issue.status === "done" || issue.status === "canceled") return `${issue.key} is ${issue.status}: nothing to start`
    if (issue.status === "backlog" || issue.status === "todo") {
      try {
        await this.store.label(issue.id, { [AGENT]: profileName }, [START])
      } catch (err) {
        return this.watcher.say(`${profileName} isn't assigned to ${issue.key}: ${whyOf(err)}`), null
      }
      return this.watcher.startNote({ ...issue, agent: profileName })
    }
    enqueue({ kind: "assign", issue: issue.id, profile: profileName, repo })
    return `starting ${profileName} on ${issue.key}`
  }

  /** Asks the reviewer to review the issue now (the runner starts it): a first review. Its verdict
   *  is Jacob's, so an approval of his that stood through a fix doesn't any more (src/approval.ts),
   *  even when a reviewer is already on it or this is refused: taken back before git is asked, so it
   *  can't land meanwhile (nothing is asked when the board won't take it back). False, with the screen saying why, when one is on it already or there's
   *  nothing to review (cantReview). `repo` is the issue's repo folder. */
  async review(issue: Issue, repo: string): Promise<boolean> {
    const no = (why: string) => (this.watcher.say(why), false)
    const block = this.store.labelOf(issue.id, REVIEW_BLOCK)
    if (issue.approved) {
      try {
        await this.store.label(issue.id, {}, APPROVED_LABELS)
      } catch (err) {
        return no(`couldn't take back your approval of ${issue.key}, so no review was asked for: ${whyOf(err)}`)
      }
    }
    if (block && this.watcher.listed(block)) return no(`${issue.key} is already being reviewed${issue.approved ? ": your approval no longer stands, so it comes to you after" : ""}`)
    const back = issue.approved ? "; your approval no longer stands" : ""
    try {
      const why = cantReview(issue, await worktrees.work(repo, this.store.labelOf(issue.id, BRANCH) ?? branchOf(issue.id), parentBranch(issue)))
      if (why) return no(why + back)
    } catch (err) {
      return no(`couldn't tell whether ${issue.key} has work to review: ${(err as Error).message}${back}`)
    }
    enqueue({ kind: "review", issue: issue.id, repo })
    return true
  }

  /** What stands in the way of moving an issue to Done, as a question for Jacob, and the needs a
   *  yes drops: its task still waits on others (DEV-15 still waits on DEV-12), or its branch has
   *  commits that aren't on main, so its work would be left on a branch nobody looks at. Null when
   *  nothing does. `repo` is the issue's repo folder; `noRepo`, why it isn't there (repoProblem), so the
   *  branch can't be read: asked about, not skipped without a word (DEV-9967). */
  async beforeDone(issue: Issue, repo: string, noRepo: string | null = null): Promise<{ question: string; drop: string[] } | null> {
    const why: string[] = []
    const drop = this.store.openNeeds(issue.id)
    if (drop.length) why.push(`${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}`)
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (branch && noRepo) why.push(`couldn't tell whether ${branch} is on main (${noRepo})`)
    else if (branch) {
      try {
        const u = await worktrees.unmerged(repo, branch)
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
   *  says (DEV-10152). `repo` is the issue's repo folder. */
  async move(issue: Issue, status: Status, repo: string, drop: string[] = []): Promise<boolean> {
    const no = (why: string) => (this.watcher.say(why), false)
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
      await this.store.reply(issue.id, `Moved to Done while it still waited on ${them}: ${drop.length === 1 ? "that need was" : "those needs were"} dropped, so its task completes.`).catch((err) => this.watcher.say(`couldn't note in ${issue.key}'s thread what was dropped: ${whyOf(err)}`))
    }
    // Into Todo it may start (the runner's start rule): a start that failed before is tried again.
    const unset = status === "done" ? [...WAITING_LABELS, REVIEW, REVIEW_FIX] : status === "todo" ? [START] : []
    try {
      await this.store.label(issue.id, { [STATUS]: status }, [...unset, ...(issue.approved ? APPROVED_LABELS : [])])
    } catch (err) {
      return no(`${issue.key} stays where it is: ${whyOf(err)}`)
    }
    const leftover = this.blockOf(issue) || this.store.labelOf(issue.id, BRANCH) || this.store.labelOf(issue.id, REVIEW_BLOCK)
    if (status === "done" && leftover) enqueue({ kind: "clearUp", issue: issue.id, repo })
    return true
  }

  /** Jacob's message: onto the board, then (by the runner) to the issue's agent if it has one (as
   *  `agentText` when given: his words plus what his @mentions refer to). Writing during his review
   *  is a question: the issue stays In Review, waiting for him (DEV-830); requestChanges() is what
   *  sends it back. Writing to a Done issue resurrects its agent (DEV-828): "resurrected". When the
   *  board doesn't take it, why (`refused`): the agent isn't told and nothing changes. Whatever he writes
   *  takes back an approval of his standing through a fix (src/approval.ts). `repo` is the issue's
   *  repo. */
  async message(issue: Issue, text: string, agentText = text, repo?: string): Promise<Written> {
    return this.write(issue, text, hisReview(issue) ? questionForWorker(agentText) : agentText, false, repo)
  }

  /** Jacob asks for changes (x, /changes): his words go on the board and to the same agent, and an
   *  issue in his review goes back to In Progress, its context intact. Elsewhere it's a message. */
  async requestChanges(issue: Issue, text: string, agentText = text, repo?: string): Promise<Written> {
    if (!hisReview(issue)) return this.message(issue, text, agentText, repo)
    return this.write(issue, text, changesForWorker(agentText), true, repo)
  }

  private async write(issue: Issue, text: string, agentText: string, changes: boolean, repo?: string): Promise<Written> {
    let m: { id: string }
    try {
      m = await this.store.reply(issue.id, text, changes ? { [KIND]: KINDS.changes } : undefined)
    } catch (err) {
      // Not on the board, so not said (DEV-10164): the thread holds what Jacob wrote, and an agent told
      // something that isn't there would answer nobody.
      return { refused: whyOf(err) }
    }
    const block = this.blockOf(issue)
    const back = issue.approved ? APPROVED_LABELS : []
    // His words are on the board, so the agent gets them whether or not the labels follow.
    const label = (set: Record<string, string>, unset: readonly Label[]) => this.store.label(issue.id, set, unset).catch((err) => this.watcher.say(`your message is on the board, but ${issue.key}'s labels didn't change: ${whyOf(err)}`))
    if (changes) await label({ [STATUS]: "progress" }, [REVIEW, REVIEW_FIX, ...WAITING_LABELS, ...back])
    // Writing to a Done issue's agent is being there too: its tab doesn't go for being quiet now.
    else if (issue.status === "done" && block) await label({ [SEEN]: new Date().toISOString() }, [...WAITING_LABELS, ...back])
    else if (issue.waitingYou || issue.approved) await label({}, [...(issue.waitingYou ? WAITING_LABELS : []), ...back])
    const resume = this.watcher.choice(issue).resurrect && !(issue.status === "done" && this.store.labelOf(issue.id, FOLLOWED))
    const what = onWrite({ status: issue.status, block, running: !!block && this.watcher.listed(block), resume })
    if (what === "send") {
      enqueue({ kind: "send", issue: issue.id, text: agentText, upto: m.id })
      return "sent"
    }
    // Its tab closed: the screen asks whether to resurrect it or re-assign it, and either gets this.
    if (what === "ask") return "stopped"
    // Done, its tab closed by the clear-up: it comes back, told so, with what he wrote (the runner).
    if (what === "resurrect" && repo) return enqueue({ kind: "resurrect", issue: issue.id, repo }), "resurrected"
    return null
  }

  /** Jacob has a Done issue's answer on his screen (DEV-10120): reading it was all there was to do, so
   *  it leaves Needs you, and the runner clears up after a quiet while (src/leftover.ts). */
  async seen(issue: Issue) {
    if (answered(issue)) await this.store.label(issue.id, { [SEEN]: new Date().toISOString() }, WAITING_LABELS).catch((err) => this.watcher.say(`couldn't mark ${issue.key}'s answer read: ${whyOf(err)}`))
  }

  /** Resurrects the issue's agent in the same conversation (queued: the runner does it): one still
   *  running is only brought into view (focused). Null, with the screen saying why, when it can't. */
  resurrect(issue: Issue, repo: string): "queued" | "focused" | null {
    if (this.watcher.running(issue)) return void this.goTo(issue), "focused"
    if (!parseResume(this.store.labelOf(issue.id, RESUME))) {
      this.watcher.say(`${issue.key}'s agent has no conversation to resume: A re-assigns it`)
      return null
    }
    enqueue({ kind: "resurrect", issue: issue.id, repo })
    return "queued"
  }

  /** One of the agent's own commands (/model opus): typed into its pane by the runner, never put on
   *  the board. It isn't a turn, so the issue isn't marked working. */
  async command(issue: Issue, text: string): Promise<boolean> {
    if (!this.watcher.running(issue)) {
      this.watcher.say(`${issue.key} has no running agent for ${text.split(" ")[0]}`)
      return false
    }
    enqueue({ kind: "command", issue: issue.id, text })
    return true
  }

  async goTo(issue: Issue) {
    const row = this.watcher.agentRow(issue)
    if (!row) return void this.watcher.say(`${issue.key} has no running agent`)
    await focus(row).catch((err) => this.watcher.say((err as Error).message))
  }
}

/** What became of a message to an issue's agent: sent; its tab closed (the screen asks what to do);
 *  a Done issue's agent being resurrected (DEV-828); the board didn't take it, and why, so nothing
 *  happened (DEV-10164); or nothing more (only posted). */
export type Written = "sent" | "stopped" | "resurrected" | { refused: string } | null

/** What the worker gets of a question Jacob asks while he has its review: answer it, and leave the
 *  work as it is, since he hasn't asked for changes. */
export const questionForWorker = (text: string) => `${text}\n\n(Your work is in Jacob's review. This is a question, not a request for changes: answer it, and change nothing unless he asks.)`

/** What the worker gets when Jacob asks for changes in his review. */
export const changesForWorker = (text: string) => `Jacob asks for changes:\n\n${text}`

/** What openDiff asks of Rex, and the hunk-open it runs: a test passes its own (DEV-11046), since
 *  no test reaches Rex and mock.module would replace src/agents.ts for every file after it. */
export type HunkDeps = {
  mySession: () => Promise<string | null>
  hasTab: (session: string, label: string) => Promise<boolean>
  hunkOpen: string
}

/** The text of hunk-open (`cmd`: a path, or a name found on the PATH), or null when there is none. */
function hunkOpenScript(cmd: string): string | null {
  if (cmd.includes("/")) {
    try {
      return readFileSync(cmd, "utf8")
    } catch {
      return null
    }
  }
  for (const d of (process.env.PATH ?? "").split(":")) {
    try {
      return readFileSync(join(d, cmd), "utf8")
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
