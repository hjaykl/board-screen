// Jacob's actions (DEV-10480, out of src/watch.ts): assign, move, what an issue waits on, a new
// issue, edit, cancel, approve, message, ask for changes, ask for a review, resurrect, a /command, go
// to an agent's tab, open the diff, ask the keeper for a project's update, ask the lead
// what's next or write to it, set the focus note, import from Linear. Each writes his own change to the board and, for anything that
// touches an agent, queues a request the runner does (src/requests.ts). The screen's keys call them,
// and so does `issue` (src/issue-cmd.ts, DEV-334), so a change made from a shell is the same change
// as the key's: a move to Done completes the task and clears up, as `>` does. What they need to know
// of the agents (whether one runs) and where they say what went wrong is `Eyes`: the screen's Watcher,
// or `issue`'s one look at the panes.

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  type AgentRow,
  focus,
  hasTab,
  mySession,
} from "./agents"
import { verdictMark } from "./events"
import {
  forAgent,
  tooLong,
} from "./field"
import type { LinearConfig } from "./config"
import type { Cap } from "./starting"
import { answered } from "./leftover"
import { prMerged } from "./pr-state"
import {
  type Linear,
  LinearError,
  type LinearIssue,
  type LinearIssueRef,
  linearRef,
  type LinearTrouble,
} from "./linear"
import { finishImport } from "./linear-finish"
import {
  importPlace,
  importText,
  linearKeyOf,
  linearLabels,
  parentLine,
} from "./linear-import"
import {
  andList,
  cantMove,
  hisReview,
  inLoop,
  inOrder,
  type Issue,
  type Milestone,
  milestoneOf,
  type MilestoneRow,
  milestoneRows,
  milestoneSlug,
  parentCantMove,
  prDraft,
  prFeedback,
  projectOf,
  reorder,
  repoOf,
  type Status,
  subIssues,
  type Team,
} from "./model"
import { cantOpen } from "./parked"
import { enqueue } from "./requests"
import { badFocus } from "./lead-thread"
import {
  belongs,
  boardMilestone,
  bringMilestones,
} from "./linear-milestones"
import {
  milestoneReply,
  renumber,
} from "./milestone-writes"
import { runWrites } from "./short-run"
import {
  type Choice,
  onWrite,
  parseResume,
} from "./resurrect"
import {
  cantReview,
  DEFAULT_ROUNDS,
  stagesOf,
} from "./review"
import type { Store } from "./store"
import type { AcceptedParts } from "./next"
import {
  acceptOrder,
  dropOf,
  judge,
  type Part,
  partText,
  START_DROP_DAYS,
  type Suggestion,
  tied,
  worldOf,
} from "./suggestions"
import {
  type Todo,
  todoDoneText,
  todoWaiters,
} from "./todos"
import * as worktrees from "./worktrees"
import {
  usedKey,
  whyOf,
} from "./writes"
import {
  AGENT,
  APPROVED_HEAD,
  APPROVED_LABELS,
  BRANCH,
  BY,
  FOCUS_AT,
  FOLLOWED,
  FOLLOWS,
  FROM,
  KEEPER_AT,
  KEEPER_BLOCK,
  KEEPER_OPENED,
  KIND,
  KINDS,
  type Label,
  LEAD_AT,
  LEAD_BLOCK,
  LEAD_OPENED,
  LINEAR,
  LINEAR_ASK_LABELS,
  LINEAR_AT,
  LINEAR_BRANCH,
  LINEAR_GONE,
  LINEAR_ID,
  LINEAR_MILESTONE,
  LINEAR_QUESTION_LABELS,
  MILESTONE,
  ORDER,
  PARENT,
  PARKED,
  PARKED_BLOCK,
  PARKED_HEAD,
  PARKED_LABELS,
  PARKED_OPEN,
  PR,
  PR_ASK_LABELS,
  PR_BRANCH,
  PR_EVENT,
  PR_FEEDBACK_LABELS,
  PROJECT,
  REPO,
  RESUME,
  REVIEW,
  REVIEW_ASKED,
  REVIEW_BLOCK,
  REVIEW_DUE,
  REVIEW_FIX,
  REX_BLOCK,
  SEEN,
  START,
  START_LABELS,
  STATUS,
  TARGET,
  TODO_DONE,
  WAITING_LABELS,
} from "./labels"

/** What Actions asks of whoever watches the agents' panes, and where it says what went wrong: the
 *  screen's Watcher (src/watch.ts), or `issue`'s one look (src/issue-main.ts), which prints it. */
export type Eyes = {
  say(why: string): void
  /** Whether Rex listed the pane `block` on the last look. */
  listed(block: string): boolean
  /** Whether the issue's agent's pane is open. */
  running(issue: Issue): boolean
  agentRow(issue: Issue): AgentRow | null
  /** What resurrecting the issue's agent offers (src/resurrect.ts). */
  choice(issue: Issue): Choice
  /** What to say of an issue just moved or assigned: whether its agent starts now (src/starting.ts). */
  startNote(issue: Issue, moved?: boolean): string
  /** The cap an issue ready to start waits on, its project's or its repo's (DEV-16777); null when both
   *  have room. */
  fullFor(issue: Issue): Cap | null
  /** Issues whose agent waits at a question in its tab, with the question and since when. */
  blocked(): Map<string, { msg: string; since: string }>
  /** Issues whose agent's pane is gone with no turn open, and since when (DEV-18131). None unless it says. */
  dead?(): Map<string, string>
}

/** What came of one of the actions that say it rather than through Eyes: the line to show, or why
 *  nothing changed. */
export type Outcome = { text: string } | { refused: string }

/** What came of accepting a suggestion: what was done (ended: it is accepted, not left open with what is
 *  left), why nothing was, or the question a move to Done asks first. */
export type Accepted = ({ text: string; ended: boolean } & AcceptedParts) | { refused: string } | { question: string }

export class Actions {
  constructor(
    private store: Store,
    private watcher: Eyes,
    private rex: HunkDeps = { mySession, hasTab, hunkOpen: "hunk-open" },
  ) {}

  private blockOf = (issue: Issue) => this.store.labelOf(issue.id, REX_BLOCK)

  /** Whether the issue's project has pull requests on (a sub-issue with no project, its parent's;
   *  else its repo's setting, DEV-16777): then its work is compared with origin/main, not local main
   *  (DEV-12755). */
  private prsOn(issue: Issue): boolean {
    return stagesOf(this.store.settingsFor(issue)).prs
  }

  /** Opens the issue's diff in Hunk (hunk-open: the "hunk" tab of this Rex session). Jacob's notes
   *  go to the issue's agent (HUNK_AGENT, read by the dotfiles' agent-send), which starts a turn,
   *  so the runner moves it back to In Progress. `repo` is the issue's repo folder. Resolves once the screen
   *  has said what went wrong, if anything.
   *  hunk-open finds the session from $REX_SESSION, which Rex doesn't set in a pane; without it,
   *  it runs hunk inline, printing the diff into our pipe and exiting 0 (DEV-10181). So the screen
   *  gives it the session its own pane is in, and takes output on its stdout (it prints nothing when
   *  it opens a tab) or no tab afterwards as Hunk not shown. Hunk in its tab exits at once on an
   *  empty diff, taking the tab with it, so that is checked first and said as it is (DEV-11046).
   *  With pull requests on, the diff is from origin/main, fetched first (DEV-12755); a fetch that
   *  fails is said with what was shown, from origin/main as last fetched. */
  async openDiff(issue: Issue, repo: string): Promise<void> {
    const say = (e: string) => void this.watcher.say(e)
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (!branch) return say(`${issue.key} has no branch to diff`)
    const remote = this.prsOn(issue)
    let unfetched: string | null = null
    const parent = this.store.parentBranchOf(issue)
    if (remote && !(parent && (await worktrees.hasBranch(repo, parent)))) await worktrees.fetchOrigin(repo).catch((err) => (unfetched = `couldn't fetch origin (${(err as Error).message}), so this is from origin/main as last fetched`))
    let base: string, dir: string
    try {
      base = await worktrees.baseOf(repo, parent, remote)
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
    else if (unfetched) say(unfetched)
  }

  /** Jacob approves an issue in review. The runner lands it (or, with pull requests on, gives it to its pull request), and
   *  the thread keeps his approval: one the board doesn't take isn't acted on. False, with the screen
   *  saying why, when it isn't approved. `drop`: needs he said to drop. `repo` is the issue's repo folder.
   *  On a draft pull request it marks it ready instead (markReady); on teammates' feedback waiting for
   *  his go, it says no changes (noChanges). */
  async approve(issue: Issue, repo: string, drop: string[] = []): Promise<boolean> {
    if (prFeedback(issue)) return this.noChanges(issue)
    if (prDraft(issue)) return this.markReady(issue)
    const no = (why: string) => (this.watcher.say(why), false)
    if (issue.parked) return no(`${issue.key} is approved and parked: O opens its pull request`)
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

  /** Jacob opens parked issues' pull requests (`O`, `issue pr`, DEV-17906): each one parked and not
   *  being opened already is queued for the runner, which brings its agent back to write the
   *  description, then rebases onto the latest main, tests and checks it before anything is pushed.
   *  One that isn't parked is said and left. `repo` gives each issue's repo folder. How many were
   *  queued. */
  openPrs(issues: Issue[], repo: (i: Issue) => string): number {
    let n = 0
    for (const issue of issues) {
      const why = cantOpen({ key: issue.key, parked: !!issue.parked, asked: !!issue.parkedOpen, merging: issue.merging })
      if (why) {
        this.watcher.say(why)
        continue
      }
      enqueue({ kind: "openPr", issue: issue.id, repo: repo(issue) })
      n++
    }
    return n
  }

  /** Jacob marks an issue's draft pull request ready for review (`a` on one, DEV-12700; the proposal's
   *  "The draft is Jacob's"): `a` already means "I'm happy, move it on". The runner runs `gh pr ready`,
   *  and its poll says so in the thread, as for one marked ready on GitHub. Nothing is posted here: the
   *  PR's own event, naming who, is the record. False, with the screen saying why, when it isn't one. */
  markReady(issue: Issue): boolean {
    if (!prDraft(issue)) return (this.watcher.say(`${issue.key} has no draft pull request to mark ready`), false)
    enqueue({ kind: "prReady", issue: issue.id, id: crypto.randomUUID() })
    return true
  }

  /** Jacob wants no changes for teammates' feedback on an issue's pull request (`a` on it, DEV-12718):
   *  the PR stays as it is, the team's again (◇ PR #14), and the thread says so. Answering the team is
   *  his, on GitHub: nothing here writes there. The event is keyed by the view it answers, so two
   *  screens saying it at once post it once. False, with the screen saying why, when there's no such
   *  feedback or the board doesn't take it. */
  async noChanges(issue: Issue): Promise<boolean> {
    const fb = prFeedback(issue) ? issue.pr!.feedback! : null
    if (!fb) return (this.watcher.say(`${issue.key} has no feedback on its pull request waiting for you`), false)
    const n = issue.pr!.number
    try {
      await this.store.reply(issue.id, `No changes for ${fb.what}: PR #${n} stays as it is, the team's again.`, { [BY]: "jacob", [KIND]: KINDS.pr, [PR]: String(n), [PR_EVENT]: "kept" }, `pr-kept:${issue.id}:${n}:${fb.at}`)
      await this.store.label(issue.id, {}, PR_FEEDBACK_LABELS)
    } catch (err) {
      return (this.watcher.say(`${issue.key}'s feedback is still yours: ${whyOf(err)}`), false)
    }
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
   *  land, when approving gives it to a pull request rather than to Done, and when the reviewer had no
   *  objection: work that's already on main is simply Done (DEV-510). */
  private async nothingToLand(issue: Issue, repo: string): Promise<string | null> {
    if (this.prsOn(issue)) return null
    const branch = this.store.labelOf(issue.id, BRANCH)
    if (branch) {
      // A branch that can't be compared doesn't land either: the landing says why.
      const u = await worktrees.unmerged(repo, branch, this.store.parentBranchOf(issue)).catch(() => null)
      if (!u || u.commits) return null
    }
    try {
      // Only its verdict is read, not its rounds: any will do.
      return verdictMark(await this.store.thread(issue.id), DEFAULT_ROUNDS)?.verdict === "changes" ? "the reviewer asked for changes" : null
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
        // A failed start goes with its reason, and with the setup's "waits for you" (DEV-18131).
        await this.store.label(issue.id, { [AGENT]: profileName }, [...START_LABELS, ...(issue.startFailed ? WAITING_LABELS : [])])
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
    if (this.approvalKept(issue)) {
      try {
        await this.store.label(issue.id, {}, APPROVED_LABELS)
      } catch (err) {
        return no(`couldn't take back your approval of ${issue.key}, so no review was asked for: ${whyOf(err)}`)
      }
    }
    if (block && this.watcher.listed(block)) return no(`${issue.key} is already being reviewed${issue.approved ? ": your approval no longer stands, so it comes to you after" : ""}`)
    const back = issue.approved ? "; your approval no longer stands" : ""
    try {
      const why = cantReview(issue, await worktrees.work(repo, this.store.branchOf(issue.id), this.store.parentBranchOf(issue), this.prsOn(issue)))
      if (why) return no(why + back)
    } catch (err) {
      return no(`couldn't tell whether ${issue.key} has work to review: ${(err as Error).message}${back}`)
    }
    enqueue({ kind: "review", issue: issue.id, repo })
    return true
  }

  /** What stands before moving an issue to `status` (the screen's < > and /move, `issue move`): why
 *  it can't (a done or canceled issue; a parent, whose column its sub-issues decide, DEV-10063), or a
 *  question a yes answers (into Done: beforeDone), or null when it moves now. `repo` and `noRepo`
 *  are beforeDone's. */
  async beforeMove(issue: Issue, status: Status, repo: string, noRepo: string | null = null): Promise<{ refused: string } | { question: string; drop: string[] } | null> {
    if (issue.status === "canceled") return { refused: `${issue.key} is canceled: it moves no further` }
    const why = cantMove(issue.status, status) ?? parentCantMove(issue, status, subIssues(this.store.issues()))
    if (why) return { refused: `${issue.key} ${why}` }
    return status === "done" && issue.status !== "done" ? this.beforeDone(issue, repo, noRepo) : null
  }

  /** Changes what an issue waits on (B, `issue needs`): adds `add` and takes off `remove`, task IDs.
   *  A done or canceled issue's can't change; the board refuses a cycle and a task someone holds. */
  async changeNeeds(issue: Issue, add: string[], remove: string[] = []): Promise<Outcome> {
    if (issue.status === "done" || issue.status === "canceled") return { refused: `${issue.key} is ${issue.status}: what it waits on can't change` }
    const keys = (ids: string[]) => andList(ids.map((n) => this.store.keyOf(n)))
    // A canceled task never completes: B never offers one, and waiting on it would be for good.
    const gone = add.filter((n) => !issue.needs.includes(n) && this.store.taskState(n) === "canceled")
    if (gone.length) return { refused: `${issue.key} can't wait on ${keys(gone)}: ${gone.length === 1 ? "it's" : "they're"} canceled, so ${gone.length === 1 ? "it" : "they"} would never complete` }
    const never = remove.filter((n) => !issue.needs.includes(n))
    if (never.length) return { refused: `${issue.key} doesn't wait on ${keys(never)}` }
    const needs = [...issue.needs.filter((n) => !remove.includes(n)), ...add.filter((n) => !issue.needs.includes(n))]
    const why = await this.store.setNeeds(issue.id, needs)
    if (why) return { refused: add.length + remove.length === 1 ? `${issue.key} can't wait on ${keys([...add, ...remove])}: ${why}` : `what ${issue.key} waits on didn't change: ${why}` }
    const said = [...(add.length ? [`waits on ${keys(add)}`] : []), ...(remove.length ? [`no longer waits on ${keys(remove)}`] : [])]
    return { text: `${issue.key} ${said.join(", and ")}` }
  }

  /** Makes an issue (c, C, `issue new`), in Todo unless `labels` say. `parent`: a sub-issue of it,
   *  in its team, labelled parent=<id> and with its repo (so its agent works where the parent's
   *  branch is), its project coming from the parent, waiting in Backlog with a Backlog parent. A done
   *  or canceled parent takes none (noSubIssue). `needs`: task IDs it waits on. Throws a WriteError
   *  when the board doesn't take it. */
  async create(title: string, o: { team: Team; labels?: Record<string, string>; parent?: Issue | null; needs?: string[]; key?: string }): Promise<Issue> {
    const p = o.parent
    const why = p ? noSubIssue(p) : null
    if (why) throw new Error(why)
    const repo = p ? repoOf(p, new Map(this.store.issues().map((i) => [i.id, i]))) : null
    const labels = p ? { ...o.labels, [PARENT]: p.id, ...(repo ? { [REPO]: repo } : {}), ...(p.status === "backlog" ? { [STATUS]: "backlog" } : {}) } : (o.labels ?? {})
    return this.store.createIssue(p ? p.team : o.team, title, labels, { ...(o.needs?.length ? { needs: o.needs } : {}), ...(o.key ? { key: o.key } : {}) })
  }

  /** Imports one Linear issue (`issue linear`, and the screen's key, DEV-13114; DEV-13111 from
   *  DEV-12679's proposal, docs/proposals/linear.md sections 2, 3 and 5). `ref`: its key, link or
   *  UUID, or a branch name with its key in it. It is read first, so a Linear that can't be read
   *  changes nothing on the board. What it does is importIssue's. */
  async importLinear(ref: string, o: ImportOptions): Promise<Imported> {
    const li = await readLinear(o.linear, ref)
    return "refused" in li ? li : this.importIssue(li, o)
  }

  /** Imports a Linear issue already read. Into Backlog unless `o.status`, with its text and labels
   *  (src/linear-import.ts), in the team and project `o` or the config says, by one createIssue keyed
   *  `linear:<uuid>`, so a retry after a crash makes one. Then what it blocks on the board waits on it,
   *  then the comments so far, as one event keyed under the board issue, and only then `linear.at`
   *  (finishImport), so an issue with `linear.id` and no `linear.at` is an import that stopped, and the
   *  next import redoes those steps (each harmless twice) before showing it.
   *  - An open board issue labelled with its `linear.id` is shown, not made again. A Done or canceled
   *    one is a question (`o.yes` answers it): a follow-up, labelled follows=<it>, keyed
   *    `linear:<uuid>:after:<its ID>`, since the board keeps a key for good and hands back the post it
   *    first made, the closed issue. The same when the key hands back an issue that isn't this Linear
   *    issue's any more (tied to another by `issue edit --linear`): keyed after that one.
   *  - Its Linear parent on the board as an open issue: a sub-issue of it, in its team and project
   *    (`o.parent` wins). Not: an issue of its own, whose text names its Linear parent.
   *  - Its blockers on the board are what it waits on, and what it blocks there waits on it: at import
   *    only, since Linear's relations change freely and the board's needs can't once claimed. Never
   *    between an issue and one above it on the board: a parent can't be Done while its sub-issue is
   *    open, so a sub-issue waiting on it would wait for ever.
   *  - Its sub-issues are listed, or with `o.withSubs` the open ones imported as its board sub-issues.
   *  - In a Linear project milestone, it is in the board milestone made from it (made first when there
   *    is none), in the same createIssue (linearMilestone, DEV-16779). */
  async importIssue(li: LinearIssue, o: ImportOptions): Promise<Imported> {
    const tied = this.linearIssues(li.id)
    const open = tied.find((i) => i.status !== "done" && i.status !== "canceled")
    const notes: string[] = []
    if (open) {
      if (!this.store.labelOf(open.id, LINEAR_AT)) notes.push(...(await this.blocksOnBoard(open, li)))
      const finished = await finishImport(this.store, open, li, open.createdAt)
      if (finished !== null && typeof finished === "object") return finished
      if (finished) notes.unshift(finished)
      notes.push(...(o.withSubs ? await this.importSubs(li, open, o) : this.subsNote(li)))
      return { issue: open, made: false, text: [`${li.identifier} is ${open.key} already: ${open.title} (${STATUS_NAMES[open.status]})`, ...notes].join("\n") }
    }
    const closed = tied.at(-1) ?? null
    if (closed && !o.yes) return { question: `${li.identifier} was imported as ${closed.key}, which is ${closed.status === "done" ? "done" : "canceled"}: make a follow-up of it?` }
    const place = importPlace(li, o.config, { ...(o.team ? { team: o.team } : {}), ...(o.project ? { project: o.project } : {}) })
    if (typeof place === "string") return { refused: place }
    const linearParent = li.parent ? (this.linearIssues(li.parent.id).find((i) => i.status !== "done" && i.status !== "canceled") ?? null) : null
    const parent = o.parent ?? linearParent
    const why = parent ? noSubIssue(parent) : null
    if (why) return { refused: why }
    const above = parent ? new Set([parent.id, ...this.ancestors(parent)]) : new Set<string>()
    const blockers = this.onBoard(li.blockedBy)
    const needs = blockers.filter((i) => !above.has(i.id)).map((i) => i.id)
    const over = blockers.filter((i) => above.has(i.id))
    if (over.length) notes.push(`${li.identifier} is blocked by ${andList(over.map((i) => i.key))} in Linear, above it here: it doesn't wait on ${over.length === 1 ? "it" : "them"}, since a parent can't be Done before its sub-issues`)
    const text = importText(li, li.parent && li.parent.id !== (parent && this.store.labelOf(parent.id, LINEAR_ID)) ? parentLine(li.parent) : null)
    const milestone = await this.linearMilestone(li, parent ? projectOf(parent, this.byId) : place.project, parent, o)
    if (milestone.note) notes.push(milestone.note)
    const labels = {
      ...(closed ? { [FOLLOWS]: closed.id } : {}),
      ...(place.project && !parent ? { [PROJECT]: place.project } : {}),
      [STATUS]: o.status ?? "backlog",
      ...linearLabels(li),
      ...milestone.labels,
    }
    let made: Issue | null = null
    let key = closed ? `linear:${li.id}:after:${closed.id}` : `linear:${li.id}`
    const channel = (parent ? parent.team : place.team).channel
    try {
      for (let n = 0; n < KEY_TRIES && !made; n++) {
        let got: Issue
        try {
          got = await this.create(text, { team: place.team, labels, parent, needs, key })
        } catch (err) {
          // The key was first used in another team's channel (an import deleted or tied away there,
          // now brought into this team): the board refuses it there for good, so one of this team's.
          if (!usedKey(err) || key.endsWith(`:in:${channel}`)) throw err
          key = `${key}:in:${channel}`
          continue
        }
        if (this.store.labelOf(got.id, LINEAR_ID) === li.id) made = got
        else key = `linear:${li.id}:after:${got.id}` // the key's issue is another Linear issue's now
      }
    } catch (err) {
      return { refused: `${li.identifier} isn't imported: ${whyOf(err)}` }
    }
    if (!made) return { refused: `${li.identifier} isn't imported: each key it tried was taken by another issue` }
    notes.push(...(await this.blocksOnBoard(made, li)))
    const finished = await finishImport(this.store, made, li)
    if (finished !== null && typeof finished === "object") return { refused: `${li.identifier} is ${made.key}, but ${finished.refused}: importing it again finishes it` }
    if (finished) notes.unshift(finished)
    notes.push(...(o.withSubs ? await this.importSubs(li, made, o) : this.subsNote(li)))
    const now = this.store.find(made.id) ?? made
    const where = [STATUS_NAMES[now.status], ...(now.project ? [`project ${now.project}`] : []), ...(now.milestone ? [`milestone ${now.milestone}`] : []), ...(parent ? [`a sub-issue of ${parent.key}`] : []), ...(closed ? [`a follow-up of ${closed.key}`] : []), ...(needs.length ? [`waits on ${andList(needs.map((n) => this.store.keyOf(n)))}`] : [])]
    return { issue: now, made: true, text: [`made ${now.key} from ${li.identifier}: ${now.title} (${where.join(", ")})`, ...notes].join("\n") }
  }

  /** Ties an issue to a Linear issue by hand (`issue edit --linear`): reads it as an import does, sets
   *  its labels, and takes off `linear.gone` so the look asks for it again. Tied to another Linear
   *  issue before, the time read goes with it, and so do its questions about that one's changes
   *  (DEV-14985); then the comments so far come in as an import's do
   *  (finishImport, keyed by this Linear issue, so the first one's event doesn't stand in for them).
   *  Refused when another open issue is that Linear issue's already, and when Linear says there's no
   *  such issue. `linear` null: Linear isn't set up here. When it can't be read (not set up, no key or
   *  one refused, its rate limit, not reached), it's the floor the proposal keeps for a machine with no
   *  key: `linear=<key>` alone (tieByHand), which is all the PR flow needs. */
  async linkLinear(issue: Issue, ref: string, linear: LinearReader | null): Promise<Outcome> {
    const li = linear ? await readLinear(linear, ref) : { refused: "Linear isn't set up here", trouble: "key" as const }
    if ("refused" in li) return li.trouble === "notFound" || li.trouble === "bad" ? li : this.tieByHand(issue, ref, li.refused)
    const other = this.linearIssues(li.id).find((i) => i.id !== issue.id && i.status !== "done" && i.status !== "canceled")
    if (other) return { refused: `${li.identifier} is ${other.key}'s already` }
    const labels = linearLabels(li)
    const moved = this.store.labelOf(issue.id, LINEAR_ID) !== li.id
    try {
      await this.store.label(issue.id, labels, [LINEAR_GONE, ...(labels[LINEAR_BRANCH] ? [] : [LINEAR_BRANCH]), ...(moved ? [LINEAR_AT, ...LINEAR_QUESTION_LABELS] : [])])
    } catch (err) {
      return { refused: `${issue.key} isn't tied to ${li.identifier}: ${whyOf(err)}` }
    }
    const finished = await finishImport(this.store, this.store.find(issue.id) ?? issue, li)
    if (finished !== null && typeof finished === "object") return { refused: `${issue.key} is tied to ${li.identifier}, but ${finished.refused}: \`issue edit ${issue.key} --linear ${li.identifier}\` again finishes it` }
    return { text: `${issue.key} is ${li.identifier} in Linear${finished ? `; ${finished}` : ""}` }
  }

  /** Ties an issue to a Linear issue by its key alone, Linear unread (`unread`, why): `linear=<key>`,
   *  and `linear.gone` off. Tied to another Linear issue before, what was read of that one goes
   *  (`linear.id`, `linear.branch`, `linear.at`), and its questions about that one's changes, which
   *  nothing would withdraw (DEV-14985): with no `linear.id` nothing watches it in Linear,
   *  and its branch is named from the key and title (branchName). Needs the key, which a link or a
   *  branch name holds and a UUID doesn't. */
  private async tieByHand(issue: Issue, ref: string, unread: string): Promise<Outcome> {
    const key = linearRef(linearKeyOf(ref))
    if (!key || !/^[A-Z][A-Z0-9]*-\d+$/.test(key)) return { refused: `${unread}, so ${issue.key} can be tied only by the issue's key (ENG-482), its link or its branch's name` }
    const other = this.store.issues().find((i) => i.id !== issue.id && i.status !== "done" && i.status !== "canceled" && this.store.labelOf(i.id, LINEAR) === key)
    if (other) return { refused: `${key} is ${other.key}'s already` }
    const same = this.store.labelOf(issue.id, LINEAR) === key
    try {
      await this.store.label(issue.id, { [LINEAR]: key }, [LINEAR_GONE, ...(same ? [] : [LINEAR_AT, LINEAR_BRANCH, LINEAR_ID, ...LINEAR_QUESTION_LABELS])])
    } catch (err) {
      return { refused: `${issue.key} isn't tied to ${key}: ${whyOf(err)}` }
    }
    const read = same && this.store.labelOf(issue.id, LINEAR_ID) ? "what was read of it before stays" : "nothing else was read: no branch name or comments, and nothing watches it in Linear"
    return { text: `${issue.key} is ${key} in Linear, by hand: ${unread}, so ${read}; \`issue edit ${issue.key} --linear ${key}\` again once Linear can be read` }
  }

  /** The board's milestone for a Linear issue's project milestone, as labels for its import
   *  (DEV-16779): `milestone=<slug>`, the board milestone made from Linear's in `project` (made now
   *  when there is none, placed by Linear's order), unless its board parent is in it already (a
   *  sub-issue takes its parent's, so progress counts it once); and `linear.milestone=<UUID>`, what
   *  the look follows a move by. With no project here, or a Linear project the config's map doesn't
   *  send to its project (belongs: the team's strays project, say), a note and no labels at all, so
   *  the look gives it Linear's once it has a project that's right. A milestone that can't be made is
   *  a note and no labels, so the look tries again. */
  private async linearMilestone(li: LinearIssue, project: string | null, parent: Issue | null, o: Pick<ImportOptions, "config" | "linear">): Promise<{ labels: Record<string, string>; note: string | null }> {
    const lm = li.milestone
    if (!lm || !li.project) return { labels: {}, note: null }
    if (!project) return { labels: {}, note: `${li.identifier} is in the milestone ${lm.name} in Linear, but has no project here, so no milestone` }
    if (!belongs(o.config.linear?.projects, project, li.project.name, inOrder(this.store.milestones(), project), lm.id)) return { labels: {}, note: `${li.identifier} is in the milestone ${lm.name} of ${li.project.name} in Linear, which the config doesn't send to ${project}, so no milestone` }
    const r = await boardMilestone(this.store, project, lm, () => o.linear.milestones(li.project!.id)).catch((err): { refused: string } => ({ refused: err instanceof LinearError ? err.message : (err as Error).message }))
    if ("refused" in r) return { labels: {}, note: `${li.identifier} is in the milestone ${lm.name} in Linear, but it isn't here: ${r.refused}` }
    const inherited = parent ? milestoneOf(parent, this.byId) : null
    const note = r.made === "made" ? `made the milestone ${r.milestone.name} (${r.milestone.slug}) in ${project}, from Linear's` : r.made === "taken" ? `${r.milestone.name} in ${project} is Linear's ${lm.name} now` : null
    return { labels: { [LINEAR_MILESTONE]: lm.id, ...(inherited === r.milestone.slug ? {} : { [MILESTONE]: r.milestone.slug }) }, note }
  }

  /** Brings a Linear project's milestones into a board project without its issues (`issue milestone
   *  linear`, DEV-16779): the Linear projects the config's map gives `project`, each read whole, then
   *  bringMilestones. Nothing is read from Linear when the map names none. */
  async linearMilestones(project: string, o: Pick<ImportOptions, "config" | "linear">): Promise<Outcome> {
    if (!this.store.projectRoot(project)) return { refused: `no project ${project} on the board: it has ${andList(this.store.projects().map((p) => p.slug)) || "none"}` }
    const names = Object.entries(o.config.linear?.projects ?? {})
      .filter(([, to]) => to === project)
      .map(([name]) => name)
      .sort()
    if (!names.length) return { refused: `no Linear project goes to ${project}: add "projects": { "<its name in Linear>": "${project}" } to the config's linear (docs/linear.md)` }
    const out: string[] = []
    for (const name of names) {
      try {
        const found = await o.linear.projects(name)
        if (!found.length) {
          out.push(`Linear has no project named ${name}, or its key can't see it`)
          continue
        }
        for (const p of found) {
          const list = await o.linear.milestones(p.id)
          const r = await bringMilestones(this.store, project, list)
          if ("refused" in r) return { refused: [...out, `${name}: ${r.refused}`].join("\n") }
          out.push(`${name}: ${list.length ? `${list.length} milestone${list.length === 1 ? "" : "s"} in Linear` : "no milestones in Linear"}${r.lines.length ? "" : list.length ? ", all here already" : ""}`, ...r.lines.map((l) => `  ${l}`))
        }
      } catch (err) {
        return { refused: [...out, `${name}: ${err instanceof LinearError ? err.message : (err as Error).message}`].join("\n") }
      }
    }
    return { text: out.join("\n") }
  }

  /** The board's issues by ID, for the rules that walk up to a parent (projectOf, milestoneOf). */
  private byId = { get: (id: string) => this.store.find(id) ?? undefined }

  /** The issues labelled with a Linear issue's UUID, oldest first. */
  private linearIssues(uuid: string): Issue[] {
    return this.store.issues().filter((i) => this.store.labelOf(i.id, LINEAR_ID) === uuid)
  }

  /** The board issues these Linear issues are (the newest of each, not canceled). */
  private onBoard(uuids: string[]): Issue[] {
    return uuids.flatMap((u) => this.linearIssues(u).filter((i) => i.status !== "canceled").slice(-1))
  }

  /** The IDs above an issue on the board: its parent, its parent's, and so on (a loop stops it). */
  private ancestors(issue: Issue): string[] {
    const out: string[] = []
    for (let p = issue.parent ? this.store.find(issue.parent) : null; p && !out.includes(p.id) && p.id !== issue.id; p = p.parent ? this.store.find(p.parent) : null) out.push(p.id)
    return out
  }

  /** What `li` blocks on the board waits on its import `issue`, as in Linear: not one that's done, nor
   *  one under it (a sub-issue it would hold up for good, as a parent can't be Done before it). Done
   *  again by an import that finishes a stopped one: one that waits on it already is left as it is.
   *  What it did, a line each. */
  private async blocksOnBoard(issue: Issue, li: LinearIssue): Promise<string[]> {
    const out: string[] = []
    for (const b of this.onBoard(li.blocks).filter((i) => i.id !== issue.id && i.status !== "done" && !i.needs.includes(issue.id))) {
      if (this.ancestors(b).includes(issue.id)) {
        out.push(`${b.key} is blocked by it in Linear, but is under it here: it doesn't wait on it, since a parent can't be Done before its sub-issues`)
        continue
      }
      const no = await this.store.setNeeds(b.id, [...b.needs, issue.id])
      out.push(no ? `${b.key} is blocked by it in Linear, but couldn't wait on it here: ${no}` : `${b.key} waits on it, as in Linear`)
    }
    return out
  }

  /** What an import says of the issue's Linear sub-issues: which, which are on the board, and that
   *  --with-subs brings the open ones not there yet. */
  private subsNote(li: LinearIssue): string[] {
    if (!li.children.length) return []
    const kids = li.children.map((k) => {
      const on = this.linearIssues(k.id).at(-1)
      return `${k.identifier} ${k.title}${on ? ` (${on.key})` : closedInLinear(k) ? ` (${k.state!.name.toLowerCase() || "closed"} in Linear)` : ""}`
    })
    const left = li.children.filter((k) => !this.linearIssues(k.id).length && !closedInLinear(k)).length
    return [`${li.identifier} has ${li.children.length} sub-issue${li.children.length === 1 ? "" : "s"} in Linear: ${kids.join("; ")}${left ? `; --with-subs imports ${left === li.children.length ? "them" : "the open ones not here"} as its sub-issues` : ""}`]
  }

  /** Imports each open Linear sub-issue of `li` not on the board yet, as a board sub-issue of its
   *  import `parent` (it finds its parent by `linear.id`); one level: theirs are listed. One done or
   *  canceled in Linear is named, not imported. One on the board already is finished when its import
   *  stopped (no `linear.at`), and named when it isn't under `parent`. What each import said. */
  private async importSubs(li: LinearIssue, parent: Issue, o: ImportOptions): Promise<string[]> {
    const out: string[] = []
    for (const k of li.children) {
      const on = this.linearIssues(k.id).find((i) => i.status !== "done" && i.status !== "canceled")
      if (on) {
        if (!this.store.labelOf(on.id, LINEAR_AT)) {
          const r = await this.importLinear(k.id, { ...o, parent: undefined, withSubs: false, yes: false })
          out.push("refused" in r ? `${k.identifier}: ${r.refused}` : "question" in r ? r.question : r.text)
        }
        if (on.parent !== parent.id) out.push(`${k.identifier} is ${on.key} already, not a sub-issue of ${parent.key} here`)
        continue
      }
      if (closedInLinear(k)) {
        out.push(`${k.identifier} isn't imported: it's ${k.state!.name.toLowerCase() || "closed"} in Linear`)
        continue
      }
      const r = await this.importLinear(k.id, { ...o, parent: undefined, withSubs: false, yes: false })
      out.push("refused" in r ? `${k.identifier}: ${r.refused}` : "question" in r ? `${k.identifier} isn't imported: ${r.question.replace(/: make a follow-up of it\?$/, "")}` : r.text)
    }
    return out
  }

  /** Jacob's answer to a question about a change in Linear (DEV-13125, `linear.ask`, enter on its row in
   *  Needs you, or `issue answer`, DEV-14909): yes does what it asks (canceled: cancels the issue with the reason; done: moves it to
   *  Done; reassigned: nothing, its agent carries on), no does nothing; either way the question goes.
   *  A yes the board doesn't take leaves the question, to be answered again. The look doesn't ask it
   *  again (`linear.asked`), even when the entry it came from grows. `repo`: the issue's repo folder.
   *  A yes to Done is a move to Done like any other: what stands before it (beforeMove) is refused or
   *  asked first, and `drop`, the needs a yes to that drops, answers it; `noRepo`, why the issue's repo
   *  isn't the config's, is asked about as a move asks it, never a silent Done (DEV-9967). `issue` is as he was asked
   *  (the screen keeps it from enter): the answer is to that question, so one the look replaced or
   *  withdrew in the meantime is refused, never cleared unseen (DEV-14985). */
  async answerLinear(asked: Issue, yes: boolean, repo: string, drop?: string[], noRepo: string | null = null): Promise<Outcome | { question: string; drop: string[] }> {
    const issue = this.store.find(asked.id) ?? asked
    const ask = issue.linearAsk
    if (!asked.linearAsk) return { refused: `${issue.key} has no question about Linear` }
    if (!ask) return { refused: `${issue.key}'s question about Linear was withdrawn while it was asked` }
    if (ask.kind !== asked.linearAsk.kind || ask.at !== asked.linearAsk.at) return { refused: `${issue.key}'s question about Linear changed while it was asked: answer the one there now` }
    const linear = this.store.labelOf(issue.id, LINEAR) ?? "its Linear issue"
    let did = `${issue.key} stays as it is`
    if (yes && ask.kind === "canceled") {
      const r = await this.cancel(issue, `canceled in Linear (${linear})`)
      if ("refused" in r) return r
      did = r.text
    } else if (yes && ask.kind === "done") {
      if (!drop) {
        const q = await this.beforeMove(issue, "done", repo, noRepo)
        if (q) return q
      }
      if (!(await this.move(issue, "done", repo, drop ?? []))) return { refused: `${issue.key} isn't Done: the question stays` } // the watcher said why
      did = `${issue.key} is Done`
    } else if (yes) did = `${issue.key} carries on`
    try {
      await this.store.label(issue.id, {}, [...LINEAR_ASK_LABELS])
    } catch (err) {
      return { refused: `${did}, but the question stays: ${whyOf(err)}` }
    }
    return { text: did }
  }

  /** Jacob's answer to whether a merged PR finishes the issue (DEV-12726, `pr.ask`, enter on its row in
   *  Needs you): yes moves it to Done (a move like any other: what stands before it is refused or
   *  asked first, and `drop` answers that), no leaves it where it is; either way the question goes,
   *  and isn't asked again (it comes from that PR's merge, which is seen once). A yes the board
   *  doesn't take leaves the question. `repo`: the issue's repo folder; `noRepo`, as answerLinear's. */
  async answerMerged(issue: Issue, yes: boolean, repo: string, drop?: string[], noRepo: string | null = null): Promise<Outcome | { question: string; drop: string[] }> {
    if (!issue.prAsk) return { refused: `${issue.key} has no question about a merged PR` }
    let did = `${issue.key} stays as it is`
    if (yes) {
      if (!drop) {
        const q = await this.beforeMove(issue, "done", repo, noRepo)
        if (q) return q
      }
      if (!(await this.move(issue, "done", repo, drop ?? []))) return { refused: `${issue.key} isn't Done: the question stays` } // the watcher said why
      did = `${issue.key} is Done`
    }
    try {
      await this.store.label(issue.id, {}, [...PR_ASK_LABELS])
    } catch (err) {
      return { refused: `${did}, but the question stays: ${whyOf(err)}` }
    }
    return { text: did }
  }

  /** Changes an issue (`issue edit`): its title or description (its task's text, the first line the
 *  title), and its project, repo and parent labels (null takes one off). A parent that is the issue
 *  or under it is refused, since it would loop (inLoop). */
  async edit(issue: Issue, o: { title?: string; body?: string; project?: string | null; repo?: string | null; parent?: Issue | null }): Promise<Outcome> {
    const title = (o.title ?? issue.title).trim()
    const body = (o.body ?? issue.body).trim()
    if (!title) return { refused: `${issue.key} needs a title` }
    // A finished parent's branch is kept, and a sub-issue lands on it: its work would never reach main.
    const finished = o.parent ? noSubIssue(o.parent) : null
    if (finished) return { refused: finished }
    if (o.parent && inLoop({ ...issue, parent: o.parent.id }, new Map(this.store.issues().map((i) => [i.id, i])))) return { refused: `${o.parent.key} can't be ${issue.key}'s parent: it is ${o.parent.id === issue.id ? "the issue itself" : "under it"}` }
    const said: string[] = []
    const texted = o.title !== undefined || o.body !== undefined
    if (texted) {
      try {
        await this.store.edit(issue.id, body ? `${title}\n\n${body}` : title)
      } catch (err) {
        return { refused: `${issue.key} didn't change: ${whyOf(err)}` }
      }
      said.push(o.title !== undefined && title !== issue.title ? `titled "${title}"` : "its description changed")
    }
    const set: Record<string, string> = {}
    const unset: Label[] = []
    const labels: [Label, string | null | undefined, string][] = [
      [PROJECT, o.project, "project"],
      [REPO, o.repo, "repo"],
      [PARENT, o.parent === undefined ? undefined : (o.parent?.id ?? null), "parent"],
    ]
    for (const [k, v, name] of labels) {
      if (v === undefined) continue
      if (v === null) unset.push(k), said.push(`no ${name}`)
      else (set[k] = v), said.push(`${name} ${k === PARENT ? o.parent!.key : v}`)
    }
    if (Object.keys(set).length || unset.length) {
      try {
        await this.store.label(issue.id, set, unset)
      } catch (err) {
        return { refused: `${issue.key}${texted ? "'s text changed, but" : ""} its labels didn't change: ${whyOf(err)}` }
      }
    }
    return said.length ? { text: `${issue.key}: ${said.join(", ")}` } : { refused: "nothing to change: give --title, --body, --project, --repo, --parent or --linear" }
  }

  /** Cancels an issue (`issue cancel`): its task is canceled, so it never completes, and what waits on
   *  it keeps waiting (the board's rule) until Jacob drops that need. Not a parent with open
   *  sub-issues: they would still start, and land on its kept branch, never reaching main (as Done
   *  refuses one, parentCantMove). Its agent's tab is closed by the
   *  runner's clear-up of canceled issues (src/runner/clear-up.ts, DEV-10407); its branch stays. */
  async cancel(issue: Issue, reason = "canceled"): Promise<Outcome> {
    if (issue.status === "done" || issue.status === "canceled") return { refused: `${issue.key} is ${issue.status}: there's nothing to cancel` }
    const open = (subIssues(this.store.issues()).get(issue.id) ?? []).filter((k) => k.status !== "done")
    if (open.length) return { refused: `${issue.key} has open sub-issues (${andList(open.map((k) => k.key))}): cancel or finish them first` }
    try {
      await this.store.cancel(issue.id, reason)
    } catch (err) {
      return { refused: `${issue.key} isn't canceled: ${whyOf(err)}` }
    }
    const waiting = this.store.dependents(issue.id)
    return { text: `canceled ${issue.key}${waiting.length ? `; ${andList(waiting.map((n) => this.store.keyOf(n)))} still wait${waiting.length === 1 ? "s" : ""} on it` : ""}` }
  }

  // ---- milestones (DEV-13974, the board-design brief's "Milestones")

  /** A project's milestones in order with their progress, then any its issues name that it doesn't
   *  define (model's milestoneRows). */
  milestoneRows(project: string): MilestoneRow[] {
    return milestoneRows(project, this.store.milestones(), this.store.issues(), this.store.todos())
  }

  /** Puts an issue, or a to-do of Jacob's, in one of its project's milestones (M, `issue milestone
   *  set`), or in none (null): its label milestone. A milestone is its project's, so one with no
   *  project (a sub-issue's comes from its parent) has none to be in; a slug its project doesn't
   *  define is refused, with the ones it does, since a typo would count toward nothing. */
  async setMilestone(item: Issue | Todo, slug: string | null): Promise<Outcome> {
    const project = "status" in item ? projectOf(item, new Map(this.store.issues().map((i) => [i.id, i]))) : item.project
    const had = item.milestone
    if (slug === null) {
      if (!had) return { text: `${item.key} is in no milestone` }
    } else {
      if (!project) return { refused: `${item.key} has no project, and a milestone is a project's: give it one first` }
      const all = inOrder(this.store.milestones(), project)
      const m = all.find((x) => x.slug === slug)
      if (!m) return { refused: all.length ? `${project} has no milestone ${slug}: it has ${andList(all.map((x) => x.slug))}` : `${project} has no milestones yet (issue milestone new ${project} "name")` }
      if (had === slug) return { text: `${item.key} is in ${m.name} already` }
    }
    try {
      await this.store.label(item.id, slug ? { [MILESTONE]: slug } : {}, slug ? [] : [MILESTONE])
    } catch (err) {
      return { refused: `${item.key}'s milestone didn't change: ${whyOf(err)}` }
    }
    const name = (s: string) => (project ? inOrder(this.store.milestones(), project).find((x) => x.slug === s)?.name : null) ?? s
    return { text: slug ? `${item.key} is in ${name(slug)}` : `${item.key} is in no milestone (it was in ${name(had!)})` }
  }

  /** A new milestone in a project (`issue milestone new`): a reply in its thread labelled
   *  kind=milestone, its slug made from the name, last in order unless `after` names the one it
   *  follows (null: first), which renumbers those after it. Its text is the name, then the "done
   *  when" line. `target`, a date it aims for, is only shown. */
  async newMilestone(project: string, name: string, o: { doneWhen?: string; target?: string | null; after?: string | null } = {}): Promise<Outcome & { milestone?: Milestone }> {
    const root = this.store.projectRoot(project)
    if (!root) return { refused: `no project ${project} on the board: it has ${andList(this.store.projects().map((p) => p.slug)) || "none"}` }
    const title = name.replace(/\s+/g, " ").trim()
    if (!title) return { refused: "a milestone needs a name" }
    const target = o.target?.trim() || null
    if (target && !isDate(target)) return { refused: `a target is a date like 2026-12-20, not ${target}` }
    const all = inOrder(this.store.milestones(), project)
    if (o.after && !all.some((m) => m.slug === o.after)) return { refused: `${project} has no milestone ${o.after} to go after: it has ${andList(all.map((m) => m.slug)) || "none"}` }
    const slug = milestoneSlug(title, new Set(all.map((m) => m.slug)))
    const last = all.reduce((n, m) => Math.max(n, m.order === Number.MAX_SAFE_INTEGER ? n : m.order), 0)
    const draft: Milestone = { id: "", project, slug, name: title, doneWhen: o.doneWhen?.trim() ?? "", order: last + 1, target, createdAt: "" }
    const orders = o.after === undefined ? new Map([[slug, last + 1]]) : reorder([...all, draft], slug, o.after)
    const moved = await renumber(this.store, all, orders)
    if ("refused" in moved) return moved
    const labels = {
      [KIND]: KINDS.milestone,
      [MILESTONE]: slug,
      [ORDER]: String(orders.get(slug)),
      ...(target ? { [TARGET]: target } : {}),
    }
    try {
      await this.store.postMilestone(root, milestoneReply(title, draft.doneWhen), labels, `milestone-${project}-${slug}`)
    } catch (err) {
      return { refused: `the milestone wasn't made: ${whyOf(err)}` }
    }
    const made = inOrder(this.store.milestones(), project).find((m) => m.slug === slug)
    if (!made) return { refused: `the milestone wasn't made: the board took the reply, but it isn't one of ${project}'s milestones` }
    return { text: `made the milestone ${title} (${slug}) in ${project}${target ? `, aiming for ${target}` : ""}`, milestone: made }
  }

  /** Changes a milestone (`issue milestone edit`): its name or "done when" line (its reply's text), its
   *  target (null takes it off), its place (`after`, null for first). Its slug stays, so the issues
   *  that name it still do. */
  async editMilestone(m: Milestone, o: { name?: string; doneWhen?: string; target?: string | null; after?: string | null }): Promise<Outcome> {
    const name = o.name === undefined ? m.name : o.name.replace(/\s+/g, " ").trim()
    if (!name) return { refused: "a milestone needs a name" }
    const target = o.target === undefined ? undefined : o.target?.trim() || null
    if (target && !isDate(target)) return { refused: `a target is a date like 2026-12-20, not ${target}` }
    const all = inOrder(this.store.milestones(), m.project)
    if (o.after && (o.after === m.slug || !all.some((x) => x.slug === o.after))) return { refused: o.after === m.slug ? `${m.slug} can't go after itself` : `${m.project} has no milestone ${o.after} to go after: it has ${andList(all.map((x) => x.slug))}` }
    const said: string[] = []
    const text = o.name !== undefined || o.doneWhen !== undefined ? milestoneReply(name, o.doneWhen?.trim() ?? m.doneWhen) : null
    const set: Record<string, string> = target ? { [TARGET]: target } : {}
    try {
      if (text !== null || target !== undefined) await this.store.changeMilestone(m, text, set, target === null ? [TARGET] : [])
    } catch (err) {
      return { refused: `${m.name} didn't change: ${whyOf(err)}` }
    }
    if (o.name !== undefined && name !== m.name) said.push(`named ${name}`)
    if (o.doneWhen !== undefined) said.push("its done-when line changed")
    if (target !== undefined) said.push(target ? `aiming for ${target}` : "no target")
    if (o.after !== undefined) {
      const moved = await renumber(this.store, all, reorder(all, m.slug, o.after))
      if ("refused" in moved) return { refused: said.length ? `${m.name}: ${said.join(", ")}, but ${moved.refused}` : moved.refused }
      said.push(o.after === null ? "first" : `after ${all.find((x) => x.slug === o.after)!.name}`)
    }
    return said.length ? { text: `${m.name}: ${said.join(", ")}` } : { refused: "nothing to change: give --name, --done-when, --target or --after" }
  }

  /** What stands in the way of moving an issue to Done, as a question for Jacob, and the needs a
   *  yes drops: its task still waits on others (DEV-15 still waits on DEV-12), or its branch has
   *  commits that aren't on main, so its work would be left on a branch nobody looks at. Null when
   *  nothing does. Its pull request still open is asked about instead of its commits (DEV-12691), and
   *  one that merged means its work is on main, so neither is asked (DEV-12694).
   *  `repo` is the issue's repo folder; `noRepo`, why it isn't there (repoProblem), so the
   *  branch can't be read: asked about, not skipped without a word (DEV-9967). With pull requests on
   *  it's origin/main, fetched first, so a PR merged a moment ago isn't asked about (DEV-12755); a
   *  fetch that fails falls back to the last one, and the question says so. */
  async beforeDone(issue: Issue, repo: string, noRepo: string | null = null): Promise<{ question: string; drop: string[] } | null> {
    const why: string[] = []
    const drop = this.store.openNeeds(issue.id)
    if (drop.length) why.push(`${issue.key} still waits on ${andList(drop.map((n) => this.store.keyOf(n)))}`)
    const branch = this.store.labelOf(issue.id, BRANCH)
    // Its pull request still open (DEV-12691): Done doesn't close it, and its commits are on it.
    const pr = issue.pr && (issue.pr.state === "draft" || issue.pr.state === "ready") ? issue.pr : null
    if (await this.prMergedOf(issue)) {
      // Its PR merged (DEV-12694): its work is on main, whatever git's ancestry says. Nothing to ask.
    } else if (pr) why.push(`PR #${pr.number} is still open (it stays open on GitHub)`)
    else if (branch && noRepo) why.push(`couldn't tell whether ${branch} is on main (${noRepo})`)
    else if (branch) {
      try {
        const remote = this.prsOn(issue)
        const stale = remote ? await worktrees.fetchOrigin(repo).then(() => "", () => " as last fetched") : ""
        const u = await worktrees.unmerged(repo, branch, null, remote)
        if (u?.commits) why.push(`${branch} has ${u.commits} commit${u.commits === 1 ? "" : "s"} not on ${u.base}${stale}`)
      } catch (err) {
        why.push(`couldn't tell whether ${branch} is on main (${(err as Error).message})`)
      }
    }
    return why.length ? { question: `${why.join(", and ")}: Done anyway?`, drop } : null
  }

  /** Whether the issue's pull request merged, in a project with pull requests on (DEV-12694): its
   *  pr.state, else its merged event in its thread (a runner stopped between the event and the
   *  label). A thread that can't be read counts as not merged, so the question goes by git as before. */
  private async prMergedOf(issue: Issue): Promise<boolean> {
    if (!issue.pr || !this.prsOn(issue)) return false
    if (prMerged(issue.pr)) return true
    const onBranch = Number(this.store.labelOf(issue.id, PR_BRANCH)) || null
    return prMerged(issue.pr, await this.store.thread(issue.id).catch(() => []), onBranch)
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
    // Out of review a review waiting for room doesn't wait any more (DEV-13287): a later one starts
    // afresh. Its review=agent goes too, with no reviewer behind it to clear it: left, the worker's
    // turns would be taken as the reviewer's (no waiting=you), and back in review nothing would start.
    // His R (review.asked) goes with it, unless review.fix stays: then the wait was a fix round, and
    // the next hand-off's review is still the one he asked for, its verdict his (DEV-14082).
    const waited = status !== "review" && this.store.labelOf(issue.id, REVIEW_DUE) !== null
    const fixStays = status !== "done" && this.store.labelOf(issue.id, REVIEW_FIX) !== null
    const waitingReview = this.store.labelOf(issue.id, REVIEW) === "agent" && this.store.labelOf(issue.id, REVIEW_BLOCK) === null
    const due = waited ? [REVIEW_DUE, ...(waitingReview ? [REVIEW, ...(fixStays ? [] : [REVIEW_ASKED])] : [])] : []
    const done = [
      REVIEW,
      REVIEW_FIX,
      ...LINEAR_QUESTION_LABELS,
      ...WAITING_LABELS,
    ]
    // Out of review, teammates' feedback waits for his go no more (DEV-12718): he has moved on from it.
    const feedback = status !== "review" && issue.pr?.feedback ? PR_FEEDBACK_LABELS : []
    // A move ends parking (DEV-17906): back to work, Done by hand, or into review again, where a parked
    // label left over would read as approved and parked. Out of review, the opening asked for goes too.
    const parked = [...PARKED_LABELS, ...(status !== "review" ? [PARKED_OPEN] : [])].filter((k) => this.store.labelOf(issue.id, k) !== null)
    const unset = [...(status === "done" ? done : status === "todo" ? [...START_LABELS, ...(this.store.labelOf(issue.id, START) === "failed" ? WAITING_LABELS : [])] : []), ...due, ...feedback, ...parked]
    try {
      await this.store.label(issue.id, { [STATUS]: status }, [...unset, ...(this.approvalKept(issue) ? APPROVED_LABELS : [])])
    } catch (err) {
      return no(`${issue.key} stays where it is: ${whyOf(err)}`)
    }
    const leftover = this.blockOf(issue) || this.store.labelOf(issue.id, BRANCH) || this.store.labelOf(issue.id, REVIEW_BLOCK)
    if (status === "done" && leftover) enqueue({ kind: "clearUp", issue: issue.id, repo })
    return true
  }

  /** Whether the issue keeps an approval that what Jacob does takes back: his own standing through a
   *  fix (src/approval.ts), or what a failed rebase kept of the reviewer's for a lighter review of
   *  the worker's rebase (approved.head, DEV-14231). */
  private approvalKept(issue: Issue): boolean {
    return !!issue.approved || this.store.labelOf(issue.id, APPROVED_HEAD) !== null
  }

  // ---- suggestions (DEV-147, src/suggestions.ts)

  /** Jacob accepts a suggestion (`issue accept`, and `y` on Home from DEV-1095): each part is checked
   *  (judge) before anything changes, then made through the same method its own key calls, issue by
   *  issue in acceptOrder. A part the board refuses halfway takes with it the parts still to do that are
   *  tied to it (the same rule), and the rest go on; nothing already changed is undone. With every part
   *  made, or left out by the rule, the suggestion ends as accepted; stopped halfway it stays open, and
   *  the parts already made count as done next time. Either way the answer, also posted on the
   *  suggestion, says what was done and what wasn't. A move to Done asks what `>` asks first
   *  (beforeMove, told why its repo can't be read, `noRepo`, as `>` and `issue move` tell it: DEV-9967):
   *  `yes` answers it, dropping what it waits on. `profiles`: the config's. */
  async acceptSuggestion(s: Suggestion, o: { profiles: readonly string[]; noRepo: (i: Issue) => string | null; yes?: boolean; now?: number }): Promise<Accepted> {
    if (s.ended) return { refused: `${s.key} was ${s.ended} already` }
    const now = o.now ?? Date.now()
    const w = worldOf(this.store, o.profiles, now)
    const plan = judge(s, w)
    if (plan.may === "none") return { refused: `${s.key} can't be done: ${plan.why}` }
    const text = (p: Part) => partText(p, w.keyOf)
    const drops = new Map<string, string[]>()
    const questions: string[] = []
    for (const p of plan.todo.filter((p) => p.act === "move" && p.value.split(" ")[0] === "done")) {
      const i = w.issue(p.issue!)!
      const q = await this.beforeMove(i, "done", this.store.repoFolderOf(i), o.noRepo(i))
      if (q && "refused" in q) return { refused: `${s.key} can't be done: ${q.refused}` }
      if (q) (questions.push(q.question), drops.set(i.id, q.drop))
    }
    if (questions.length && !o.yes) return { question: questions.join("; ") }
    const did: Part[] = []
    const failed: { part: Part; why: string }[] = []
    const skipped: { part: Part; why: string }[] = []
    for (const p of acceptOrder(plan.todo)) {
      const with_ = failed.map((f) => ({ f, tie: tied(p, f.part, s, w) })).find((x) => x.tie)
      if (with_) {
        skipped.push({ part: p, why: `it goes with ${text(with_.f.part)}: ${with_.tie}` })
        continue
      }
      const why = await this.makePart(s, p, drops)
      if (why) failed.push({ part: p, why })
      else did.push(p)
    }
    const whole = !failed.length && !skipped.length
    const lines = [
      ...(did.length ? [`Done: ${did.map(text).join("; ")}.`] : plan.may === "done" ? ["Every change was made already."] : []),
      ...failed.map((f) => `Not done: ${text(f.part)} (${f.why}).`),
      ...skipped.map((x) => `Not done: ${text(x.part)} (${x.why}).`),
      ...(plan.leftOut.length ? [`Left out: ${plan.leftOut.map((r) => `${text(r.part)} (${r.why})`).join("; ")}.`] : []),
    ]
    let ended = whole
    if (whole) {
      try {
        await this.store.endSuggestion(s.id, "accepted", new Date(now).toISOString())
      } catch (err) {
        ended = false
        lines.push(`It isn't marked accepted yet (${whyOf(err)}): the runner does that on its next look.`)
      }
    } else lines.push(`${s.key} stays open with what is left: accept it again once that can be done, or drop it.`)
    const answer = `${ended ? `Accepted ${s.key}` : `${s.key}, partly`}. ${lines.join(" ")}`
    await this.store.reply(s.id, answer).catch((err) => this.watcher.say(`couldn't note on ${s.key} what was done: ${whyOf(err)}`))
    return { text: answer, ended, did, notDone: [...failed, ...skipped], leftOut: plan.leftOut }
  }

  /** One part of a suggestion, made as its key makes it: null once made, else why not (what the
   *  method said through Eyes, or its refusal). What `new` and `todo` make carries the suggestion's ID
   *  as its key and its key as `from`, so it is made once, and the next look sees it made. `drops`: the
   *  needs Jacob's yes to a move to Done drops, by issue. */
  private async makePart(s: Suggestion, p: Part, drops: Map<string, string[]>): Promise<string | null> {
    const said: string[] = []
    const eyes = Object.create(this.watcher, { say: { value: (why: string) => void said.push(why) } }) as Eyes
    const as = new Actions(this.store, eyes, this.rex)
    const heard = (or: string) => said.join("; ") || or
    try {
      if (p.act === "new") {
        const labels = { [FROM]: s.key, ...(s.project ? { [PROJECT]: s.project } : {}), [STATUS]: "backlog" }
        await as.create(s.why ? `${p.value}\n\n${s.why}` : p.value, { team: s.team, labels, key: `suggested:${s.id}` })
        return null
      }
      if (p.act === "todo") {
        await this.store.createTodo(s.team, p.value, { project: s.project, from: s.key, key: `suggested:${s.id}` })
        return null
      }
    } catch (err) {
      return whyOf(err)
    }
    const i = this.store.find(p.issue ?? "")
    if (!i) return `there's no issue #${p.issue} on the board`
    const repo = this.store.repoFolderOf(i)
    const outcome = (r: Outcome) => ("refused" in r ? r.refused : null)
    if (p.act === "assign") return (await as.assign(i, p.value, repo)) === null ? heard(`${p.value} isn't assigned to ${i.key}`) : null
    if (p.act === "cancel") return outcome(await as.cancel(i, p.value || `canceled, as ${s.key} suggested`))
    if (p.act === "milestone") return outcome(await as.setMilestone(i, p.value === "none" ? null : p.value))
    if (p.act === "needs") return outcome(await as.changeNeeds(i, p.value.startsWith("+") ? [p.value.slice(1)] : [], p.value.startsWith("-") ? [p.value.slice(1)] : []))
    const [to, profile] = p.value.split(" ") as [Status, string | undefined]
    if (to === "todo" && !i.agent && profile && (await as.assign(i, profile, repo)) === null) return heard(`${profile} isn't assigned to ${i.key}`)
    const now = this.store.find(i.id) ?? i
    if (now.status === to) return null
    return (await as.move(now, to, repo, drops.get(i.id) ?? [])) ? null : heard(`${i.key} didn't move`)
  }

  /** Jacob drops a suggestion (`issue drop`, `x` on Home from DEV-1095): it ends as dropped, and each of
   *  its parts with it, wherever one turns up next (src/suggestions.ts droppedAt): for good, but starting
   *  an issue only for START_DROP_DAYS. */
  async dropSuggestion(s: Suggestion, now = Date.now()): Promise<Outcome> {
    if (s.ended) return { refused: `${s.key} was ${s.ended} already` }
    try {
      await this.store.endSuggestion(s.id, "dropped", new Date(now).toISOString())
    } catch (err) {
      return { refused: `${s.key} isn't dropped: ${whyOf(err)}` }
    }
    const starts = s.parts.filter((p) => dropOf(p).days !== null).length
    const holds = starts === s.parts.length ? `for ${START_DROP_DAYS} days` : starts ? `for good (starting work, for ${START_DROP_DAYS} days)` : "for good"
    return { text: `dropped ${s.key}: ${s.line}. It isn't suggested again ${holds}` }
  }

  /** Jacob's message: onto the board, then (by the runner) to the issue's agent if it has one, as
   *  forAgent makes it: his words plus what his @mentions refer to, and one starting with / said to be
   *  his rather than a command. Made here, so the screen and `issue reply` send the same (DEV-334). Writing during his review
   *  is a question: the issue stays In Review, waiting for him (DEV-830); requestChanges() is what
   *  sends it back. Writing to a Done issue resurrects its agent (DEV-828): "resurrected". When the
   *  board doesn't take it, why (`refused`): the agent isn't told and nothing changes. Whatever he writes
   *  takes back an approval of his standing through a fix (src/approval.ts). `repo` is the issue's
   *  repo. */
  async message(issue: Issue, text: string, repo?: string): Promise<Written> {
    const agentText = forAgent(text, this.store.issues())
    return this.write(issue, text, hisReview(issue) ? questionForWorker(agentText) : agentText, false, repo)
  }

  /** Jacob asks for changes (x, /changes): his words go on the board and to the same agent, and an
   *  issue in his review goes back to In Progress, its context intact. Elsewhere it's a message. */
  async requestChanges(issue: Issue, text: string, repo?: string): Promise<Written> {
    if (!hisReview(issue)) return this.message(issue, text, repo)
    return this.write(issue, text, changesForWorker(forAgent(text, this.store.issues())), true, repo)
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
    const kept = this.approvalKept(issue)
    const back = kept ? APPROVED_LABELS : []
    // His words are on the board, so the agent gets them whether or not the labels follow.
    const label = (set: Record<string, string>, unset: readonly Label[]) => this.store.label(issue.id, set, unset).catch((err) => this.watcher.say(`your message is on the board, but ${issue.key}'s labels didn't change: ${whyOf(err)}`))
    const due = this.store.labelOf(issue.id, REVIEW_DUE) !== null ? [REVIEW_DUE] : [] // a review waiting for room no longer does (DEV-13287)
    // His go on teammates' feedback (DEV-12718) is these changes: it waits for him no more.
    const feedback = issue.pr?.feedback ? PR_FEEDBACK_LABELS : []
    if (changes) await label({ [STATUS]: "progress" }, [
      ...PARKED_LABELS.filter((k) => this.store.labelOf(issue.id, k) !== null), // changes asked for end parking (DEV-17906)
      REVIEW,
      REVIEW_FIX,
      ...back,
      ...due,
      ...feedback,
      ...WAITING_LABELS,
    ])
    // Writing to a Done issue's agent is being there too: its tab doesn't go for being quiet now.
    else if (issue.status === "done" && block) await label({ [SEEN]: new Date().toISOString() }, [...WAITING_LABELS, ...back])
    else if (issue.waitingYou || kept) await label({}, [...(issue.waitingYou ? WAITING_LABELS : []), ...back])
    const resume = this.watcher.choice(issue).resurrect && !(issue.status === "done" && this.store.labelOf(issue.id, FOLLOWED))
    const what = onWrite({ status: issue.status, block, running: !!block && this.watcher.listed(block), resume, parked: !!issue.parked })
    if (what === "send") {
      enqueue({ kind: "send", issue: issue.id, text: agentText, upto: m.id })
      return "sent"
    }
    // Its tab closed: the screen asks whether to resurrect it or re-assign it, and either gets this.
    if (what === "ask") return "stopped"
    // Done, its tab closed by the clear-up, or parked, its tab closed at parking (DEV-17906): it comes
    // back with what he wrote (the runner).
    if (what === "resurrect" && repo) return enqueue({ kind: "resurrect", issue: issue.id, repo }), "resurrected"
    return null
  }

  /** Jacob has a Done issue's answer on his screen (DEV-10120): reading it was all there was to do, so
   *  it leaves Needs you, and the runner clears up after a quiet while (src/leftover.ts). */
  async seen(issue: Issue) {
    if (answered(issue)) await this.store.label(issue.id, { [SEEN]: new Date().toISOString() }, WAITING_LABELS).catch((err) => this.watcher.say(`couldn't mark ${issue.key}'s answer read: ${whyOf(err)}`))
  }

  /** Jacob finished a to-do (x, DEV-160), with an optional note. The note goes on the to-do's thread;
   *  then each unfinished issue that waits on it is told in its own thread (tellOfTodo); and only when
   *  every one was, the to-do's task completes, so those issues turn ready: an agent that starts on the
   *  completion has the note in its brief, and none starts without it. Pressed again after a refusal,
   *  an issue isn't told the same thing twice, but a corrected or added note reaches it as it does the
   *  to-do's thread (DEV-12950: each note has its own key). What became of each issue, and whether the
   *  to-do is done; the screen has said why when not. */
  async finishTodo(todo: Todo, note: string): Promise<{ done: boolean; told: { key: string; how: Told }[] }> {
    const told: { key: string; how: Told }[] = []
    const no = (why: string) => (this.watcher.say(why), { done: false, told })
    const text = note.trim()
    if (text) {
      try {
        await this.store.reply(todo.id, text, undefined, `todo-note:${todo.id}:${Bun.hash(text).toString(36)}`)
      } catch (err) {
        return no(`${todo.key} isn't finished: your note didn't go on the board: ${whyOf(err)}`)
      }
    }
    for (const i of todoWaiters(this.store, todo.id)) {
      const how = await this.tellOfTodo(i, todo, text)
      if (typeof how === "object") return no(`${todo.key} isn't finished, so ${i.key} doesn't start without your note: it wasn't told: ${how.refused}`)
      told.push({ key: i.key, how })
    }
    try {
      await this.store.completeTask(todo.id, "done")
    } catch (err) {
      return no(`${todo.key} isn't finished: ${(err as Error).message}`)
    }
    return { done: true, told }
  }

  /** Tells an issue that a to-do it waits on is done, in its thread: a reply labelled todo=<the
   *  to-do's ID>. Pressing x again after a refusal finds one with this same text there and doesn't
   *  tell it twice ("already", or "stopped" while its tab is still closed, so the bottom line keeps
   *  saying so); a changed note is a new reply, keyed by its text, and sent on like the first
   *  (DEV-12950: the agent would otherwise start with no note or the wrong one, since its brief leaves
   *  to-dos out). Sent on to its agent when that runs ("sent"); with its tab closed only posted, and
   *  said so ("stopped": writing in its thread resurrects it, and nothing here clears its waiting=you,
   *  so it stays in Needs you); with no agent yet, posted for the brief it starts with ("posted").
   *  Unlike message(), it changes no label: Jacob's standing approval stays, and a turn the message
   *  starts clears waiting=you as any does (src/runner/turns.ts). */
  private async tellOfTodo(issue: Issue, todo: Todo, note: string): Promise<Told | { refused: string }> {
    const text = todoDoneText(todo, note)
    const block = this.blockOf(issue)
    const running = !!block && this.watcher.listed(block)
    let m: { id: string }
    try {
      if ((await this.store.thread(issue.id)).some((r) => r.labels?.[TODO_DONE] === todo.id && r.text.trim() === text)) return block && !running ? "stopped" : "already"
      m = await this.store.reply(issue.id, text, { [TODO_DONE]: todo.id }, `todo-done:${todo.id}:${issue.id}:${Bun.hash(text).toString(36)}`)
    } catch (err) {
      return { refused: whyOf(err) }
    }
    if (running) {
      enqueue({ kind: "send", issue: issue.id, text: hisReview(issue) ? questionForWorker(text) : text, upto: m.id })
      return "sent"
    }
    return block ? "stopped" : "posted"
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

  /** Asks the project keeper for the project's update now (`u`, `issue keeper`, DEV-100): queued, the
   *  runner starts it, whatever the hour since its last run. Refused while one writes it already. */
  keeper(slug: string): Outcome {
    const project = this.store.projects().find((p) => p.slug === slug)
    if (!project) return { refused: `no project ${slug} on the board` }
    // Listed, or opened so lately Rex may not list it yet: two quick u's start one keeper.
    if (runWrites(this.store.labelOf(project.id, KEEPER_BLOCK), this.store.labelOf(project.id, KEEPER_OPENED) ?? this.store.labelOf(project.id, KEEPER_AT), this.watcher.listed)) return { refused: `the keeper is already writing ${project.name}'s update` }
    enqueue({ kind: "keeper", issue: project.id, project: slug })
    return { text: `asked the keeper for ${project.name}'s update: it's posted in the project's thread` }
  }

  /** Asks the lead what's next (`issue lead`, DEV-135): queued, the runner starts it. Refused while one
   *  is at it already. */
  lead(): Outcome {
    const lead = this.store.lead()
    const label = (k: Label) => (lead ? this.store.labelOf(lead.id, k) : null)
    if (runWrites(label(LEAD_BLOCK), label(LEAD_OPENED) ?? label(LEAD_AT), this.watcher.listed)) return { refused: "the lead is already at it: its answer is posted in its thread" }
    enqueue({ kind: "lead" })
    return { text: "asked the lead what's next: its answer is posted in its thread" }
  }

  /** Jacob writes to the lead (`i` in its view, `issue lead "…"`, DEV-149): his message is posted in its
   *  thread, made when there is none, and the runner's look starts a run that answers it there, or one
   *  after the run at it now (src/lead-asked.ts). Nothing is queued: what has no answer is told from the
   *  thread, so a runner that is down or restarts still answers it. Refused when empty, too long, or not
   *  taken by the board, when nothing was posted. */
  async writeLead(text: string): Promise<Outcome> {
    const said = text.trim()
    if (!said) return { refused: "a message to the lead needs some words" }
    const long = tooLong(said)
    if (long) return { refused: long }
    const lead = this.store.lead()
    const label = (k: Label) => (lead ? this.store.labelOf(lead.id, k) : null)
    const busy = runWrites(label(LEAD_BLOCK), label(LEAD_OPENED) ?? label(LEAD_AT), this.watcher.listed)
    try {
      const { id } = lead ?? (await this.store.leadThread())
      await this.store.reply(id, said)
    } catch (err) {
      return { refused: `not posted: ${whyOf(err)}` }
    }
    return { text: busy ? "posted: the lead answers it once it has finished what it's on" : "posted: the lead answers it in its thread" }
  }

  /** Jacob opened the lead's view with its morning brief on Home (DEV-145): it goes from Home, here and in
   *  any other screen, since seen.at is on the lead's root. */
  async seenLead() {
    const lead = this.store.lead()
    if (lead) await this.store.label(lead.id, { [SEEN]: new Date().toISOString() }).catch((err) => this.watcher.say(`couldn't mark the lead's morning brief read: ${whyOf(err)}`))
  }

  /** Sets Jacob's focus note (`issue focus "…"`, DEV-135): the first message of the lead's thread, made
   *  when there is none, then when he set it. Refused when it is empty or over FOCUS_MAX. */
  async setFocus(note: string): Promise<Outcome> {
    const bad = badFocus(note)
    if (bad) return { refused: bad }
    let set = false
    try {
      const { id } = await this.store.leadThread()
      await this.store.edit(id, note.trim())
      set = true
      await this.store.label(id, { [FOCUS_AT]: new Date().toISOString() })
    } catch (err) {
      const why = (err as Error).message
      return { refused: set ? `the focus note is set, but not when: ${why}; set it again` : `the focus note isn't set: ${why}` }
    }
    return { text: "your focus note is set: the lead weighs what's next against it" }
  }

  async goTo(issue: Issue) {
    const row = this.watcher.agentRow(issue)
    if (!row) return void this.watcher.say(`${issue.key} has no running agent`)
    await focus(row).catch((err) => this.watcher.say((err as Error).message))
  }
}

/** Whether `s` is a date as a target takes it, 2026-12-20, and a real one. */
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)

/** What importing from Linear needs: the reads (src/linear.ts's Linear, or a test's over a fake API)
 *  and the config's teams and Linear map. `team`, `project`, `parent`, `status`: as `issue new` takes
 *  them, over the config's map. `withSubs`: bring its sub-issues as board sub-issues. `yes`: make a
 *  follow-up when its import is Done or canceled. */
export type ImportOptions = {
  config: { teams: Team[]; linear?: LinearConfig }
  linear: LinearReader
  parent?: Issue
  project?: string
  status?: "backlog" | "todo"
  team?: string
  withSubs?: boolean
  yes?: boolean
}
export type LinearReader = Pick<Linear, "issue" | "milestones" | "projects">

/** What came of an import: the issue made, or the one it is already (`made` false), with what to say;
 *  a question (its import is closed: a follow-up?); or why nothing was made. */
export type Imported = { issue: Issue; made: boolean; text: string } | { question: string } | { refused: string }

/** The Linear issue `ref` names, or why it can't be read, as Jacob reads it, and what kind of trouble
 *  that is (src/linear.ts). */
async function readLinear(linear: LinearReader, ref: string): Promise<LinearIssue | { refused: string; trouble: LinearTrouble }> {
  try {
    return await linear.issue(linearKeyOf(ref))
  } catch (err) {
    return err instanceof LinearError ? { refused: err.message, trouble: err.trouble } : { refused: `couldn't read it from Linear: ${(err as Error).message}`, trouble: "failed" }
  }
}

/** How many keys an import tries when each hands back an issue tied to another Linear issue since. */
const KEY_TRIES = 5

/** Whether a Linear issue is done or canceled there: --with-subs leaves it be. */
const closedInLinear = (k: LinearIssueRef) => k.state?.type === "completed" || k.state?.type === "canceled"

const STATUS_NAMES: Record<Status, string> = { backlog: "Backlog", todo: "Todo", progress: "In Progress", review: "In Review", done: "Done", canceled: "Canceled" }

/** Why `of` can't take a sub-issue, or null when it can: a done or canceled issue's work is over,
 *  so more is a follow-up issue (C, `issue new --parent`). */
export const noSubIssue = (of: Issue): string | null => (of.status === "done" || of.status === "canceled" ? `${of.key} is ${of.status === "done" ? "done" : "canceled"}: more work is a follow-up issue, not a sub-issue` : null)

/** What became of telling a waiting issue its to-do is done: sent to its running agent; posted, for
 *  the brief an agent starts with; posted with its agent's tab closed; or nothing, since it had been
 *  told this already (DEV-12950). */
export type Told = "sent" | "posted" | "stopped" | "already"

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
