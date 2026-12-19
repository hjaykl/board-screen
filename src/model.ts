// The board's messages and tasks, turned into what the screen shows: issues, projects, and what
// needs Jacob. Pure functions, no board calls, so they can be tested without a terminal.
//
// Conventions on the board (docs/board.md has the full list):
//   a team         a channel named in the config
//   an issue       a task in a team's channel; labels: status, project, agent, parent, waiting
//   a project      a thread labelled kind=project (and project=<slug>); first line its name
//   a to-do        a task labelled kind=todo, assignee=jacob: Jacob's, not an issue (src/todos.ts)
//   agent replies  replies labelled author=<profile>, posted by the runner (src/runner.ts)

import type { MessageView } from "@vercel/board"
import type { Profile } from "./agents"
import { answered } from "./leftover"
import {
  asKind,
  type Stuck,
} from "./stuck"
import {
  AGENT,
  APPROVED,
  APPROVED_AT,
  AUTHOR,
  BACK,
  BRANCH,
  DONE_AT,
  KIND,
  KINDS,
  LANDED,
  LANDED_PUSHED,
  LEFTOVER,
  LEFTOVER_AT,
  LINEAR,
  LINEAR_ASK,
  LINEAR_ASK_AT,
  LINEAR_ASKS,
  LINEAR_MILESTONE,
  MERGE,
  MILESTONE,
  ORDER,
  PARENT,
  PARKED,
  PARKED_OPEN,
  PR,
  PR_ASK,
  PR_ASK_AT,
  PR_AT,
  PR_BY,
  PR_FEEDBACK,
  PR_FEEDBACK_WHAT,
  PR_STATE,
  PR_THEIRS,
  PROJECT,
  REPO,
  REVIEW,
  REVIEW_DUE,
  REVIEWS_OLD,
  ROUND,
  START,
  START_AT,
  START_WHY,
  STATUS,
  STATUSES,
  STUCK,
  STUCK_AT,
  STUCK_MSG,
  TARGET,
  TURN,
  VERDICT,
  WAITING,
  WAITING_AT,
  WAITINGS,
} from "./labels"

export type Status = (typeof STATUSES)[number]
export type LinearAsk = (typeof LINEAR_ASKS)[number]
// The board columns, in order. Backlog and canceled are out of sight on the board.
export const COLUMNS: { status: Status; name: string; icon: string }[] = [
  { status: "todo", name: "Todo", icon: "○" },
  { status: "progress", name: "In Progress", icon: "◐" },
  { status: "review", name: "In Review", icon: "◑" },
  { status: "done", name: "Done", icon: "✓" },
]

export type Team = { channel: string; key: string; name: string }

export type Issue = {
  id: string // the board's ID of the task's root
  key: string // TEAM-<id>, for showing
  team: Team
  title: string
  body: string
  status: Status
  project: string | null
  repo: string | null // where its agent works (label repo, a name from the config's repos)
  agent: string | null // the profile it is assigned to
  parent: string | null
  milestone: string | null // the slug of the milestone it serves, in its project (label milestone, DEV-13974)
  waitingYou: boolean // the agent's turn ended: Jacob's move
  waitingNeeds: boolean // the agent's turn ended waiting on an issue it needs: told when that lands, not Jacob's move (DEV-14988)
  waitingSince: string | null
  back: boolean // Done, and its agent was resurrected by Jacob writing to it (label back, DEV-828): its answers are his to read
  leftover: { why: string; at: string } | null // Done, but its clear-up was refused, and why (labels leftover, leftover.at; src/leftover.ts)
  review: string | null // who has its review (label review): agent (a reviewer), you, pr (approved, with pull requests on: its PR has it; `team` read as pr), handoff: cleared to land, once its agent's turn ends
  reviewDue: string | null // its reviewer waits for one of its project's agents to finish, since when (label review.due, DEV-13287): only while In Review with review=agent
  merging: boolean // approved, and the runner is landing it (label merge)
  parked: string | null // approved and parked, since when (label parked, pr.open=manual, DEV-17906): only while In Review with no review stage, so a label left behind by a move means nothing
  parkedOpen: string | null // Jacob asked to open its parked PR, since when (label parked.open, DEV-17906): kept until the PR opens
  landed: { into: string; pushed: boolean } | null // the main a landing fast-forwarded, and whether it pushed it (labels landed, landed.pushed, DEV-17906)
  pr: IssuePr | null // its pull request, with pull requests on
  prAsk: { number: number; linear: string | null; at: string } | null // asks him whether it's Done: the PR whose merge left none that close it open, while it wasn't its PR's (labels pr.ask, pr.ask.at, linear: DEV-12726)
  approved: string | null // when Jacob approved it, while that stands (labels approved, approved.at; src/approval.ts)
  startFailed: { why: string; at: string } | null // its agent didn't start, and why (labels start=failed, start.why, start.at; DEV-18131): only while assigned, in Todo or In Progress
  stuck: Stuck | null // its agent stopped making progress, and why (labels stuck, stuck.at, stuck.msg; src/stuck.ts)
  turnAt: string | null // when its agent's open turn started (label turn.at)
  linearAsk: { kind: LinearAsk; at: string } | null // a question about a change in Linear, and since when (labels linear.ask, linear.ask.at; DEV-13125)
  doneAt: string | null // when the runner completed its task, Done (label done.at, DEV-100): none before that label
  needs: string[] // the task IDs its task waits for (blocked by), done or not
  blockedBy: string[] // those that haven't completed: none unless the board says it's waiting (the store refines it)
  createdAt: string
  version: number
}

/** An issue's pull request (labels pr, pr.state, pr.at, pr.by: DEV-12682, DEV-12691, DEV-12700): the
 *  first in pr, and how many it has (`count`, pr=14,17); teammates' feedback waiting for Jacob's go,
 *  with its worker's view (pr.feedback, pr.feedback.what: when the view came, and what the feedback
 *  was, DEV-12718); who else pushed to its branch (`theirs`, pr.theirs: DEV-12697). */
export type IssuePr = {
  at: string | null
  by: string | null
  count: number
  feedback: { at: string; what: string } | null
  number: number
  state: string | null
  theirs: string | null
}

export type Project = {
  slug: string
  id: string // its thread's root
  name: string
  about: string
  branch: string | null // label branch: where its work collects (unset: its issues land on main)
  update: string | null // its latest reply
  updateAt: string | null
}

export type Reply = {
  agent: boolean
  at: string
  handOff?: boolean // the agent's hand-off to review (kind=summary)
  id: string
  kind: string | null
  labels?: Record<string, string> // all of them, which an event line reads (src/events.ts)
  round?: number // which review a verdict was
  text: string
  verdict?: string // a reviewer's: approve, changes, unclear
  version: number
  who: string
}

/** Kinds of a reply without an author that aren't Jacob's words: his approval isn't a message, Linear's
 *  events are the team's (DEV-13111), and a review is an agent's (it has an author; this keeps out one
 *  that hasn't). One a line, in name order. */
const NOT_HIS = new Set<string | null>([
  KINDS.approval,
  KINDS.linear,
  KINDS.review,
])

/** Whether a reply is Jacob's own words (DEV-15721): what an agent he hands the thread to is told he
 *  said (src/resurrect.ts unsent, src/review.ts reviewBrief). An unlabelled `Approved.`, from before the
 *  labels, is: it stays a message (docs/board.md), and each caller says whether it wants it. */
export const fromJacob = (r: Reply): boolean => !r.agent && !NOT_HIS.has(r.kind)

const asStatus = (s: string | undefined): Status => ((STATUSES as readonly string[]).includes(s ?? "") ? (s as Status) : "todo")

export function teamOf(channel: string, teams: Team[]): Team | undefined {
  return teams.find((t) => t.channel === channel)
}

export function splitText(text: string): { title: string; body: string } {
  const [first, ...rest] = text.trim().split("\n")
  return { title: (first ?? "").trim(), body: rest.join("\n").trim() }
}

/** The issue a task's root is, or null. A to-do (kind=todo, src/todos.ts) is a task too, but work for
 *  Jacob rather than an agent: never an issue (DEV-160). Nor is a suggestion (kind=suggestion), which
 *  nothing files any more (DEV-18141) but the board still has: read as one, each would show as a Todo
 *  issue and start an agent. */
export function toIssue(m: MessageView, teams: Team[]): Issue | null {
  if (m.re !== null || !m.task || m.deleted || m.labels?.[KIND] === KINDS.todo || m.labels?.[KIND] === KINDS.suggestion) return null
  const team = teamOf(m.channel, teams)
  if (!team) return null
  const l = m.labels ?? {}
  // A canceled task is canceled, and a completed one done, whatever its status label says.
  const status = m.task.state === "canceled" ? "canceled" : m.task.state === "completed" ? "done" : asStatus(l[STATUS])
  return {
    id: m.id,
    key: `${team.key}-${m.id}`,
    team,
    ...splitText(m.text),
    status,
    project: l[PROJECT] ?? null,
    repo: l[REPO] ?? null,
    agent: l[AGENT] ?? null,
    parent: parentId(l[PARENT]),
    milestone: l[MILESTONE]?.trim() || null,
    waitingYou: l[WAITING] === WAITINGS.you,
    waitingNeeds: l[WAITING] === WAITINGS.needs,
    waitingSince: l[WAITING_AT] ?? null,
    back: !!l[BACK],
    leftover: l[LEFTOVER] ? { why: l[LEFTOVER], at: l[LEFTOVER_AT] ?? m.createdAt } : null,
    review: l[REVIEW] ? (REVIEWS_OLD[l[REVIEW]] ?? l[REVIEW]) : null,
    reviewDue: (status === "review" && l[REVIEW] === "agent" && l[REVIEW_DUE]) || null,
    merging: !!l[MERGE],
    parked: (status === "review" && !l[REVIEW] && l[PARKED]) || null,
    parkedOpen: l[PARKED_OPEN] ?? null,
    landed: l[LANDED] ? { into: l[LANDED], pushed: l[LANDED_PUSHED] === "yes" } : null,
    pr: prOf(l),
    prAsk: Number.parseInt(l[PR_ASK] ?? "", 10) > 0 ? { number: Number.parseInt(l[PR_ASK]!, 10), linear: l[LINEAR] ?? null, at: l[PR_ASK_AT] ?? m.createdAt } : null,
    approved: l[APPROVED] ? (l[APPROVED_AT] ?? m.createdAt) : null,
    startFailed: l[START] === "failed" && l[AGENT] && (status === "todo" || status === "progress") ? { why: l[START_WHY] ?? "its thread may say why", at: l[START_AT] ?? m.createdAt } : null,
    stuck: asKind(l[STUCK] ?? null) ? { kind: asKind(l[STUCK]!)!, at: l[STUCK_AT] ?? m.createdAt, msg: l[STUCK_MSG] ?? null } : null,
    turnAt: l[TURN] ?? null,
    linearAsk: (LINEAR_ASKS as readonly string[]).includes(l[LINEAR_ASK] ?? "") ? { kind: l[LINEAR_ASK] as LinearAsk, at: l[LINEAR_ASK_AT] ?? m.createdAt } : null,
    doneAt: l[DONE_AT] ?? null,
    needs: m.task.needs ?? [],
    blockedBy: m.task.state === "waiting" ? (m.task.needs ?? []) : [],
    createdAt: m.createdAt,
    version: m.version,
  }
}

/** A parent label as the parent's id: `DEV-90` and `90` both name task 90 (ids are unique across
 *  teams, as `issueBranch` relies on). */
export const parentId = (label: string | undefined | null): string | null => (label ? label.trim().replace(/^[A-Za-z]+-(?=\d+$)/, "") || null : null)

export function toProject(root: MessageView, last: MessageView | null): Project | null {
  const l = root.labels ?? {}
  if (root.re !== null || l[KIND] !== KINDS.project || !l[PROJECT] || root.deleted) return null
  const { title, body } = splitText(root.text)
  const update = last && !last.deleted ? last : null
  return { slug: l[PROJECT], id: root.id, name: title || l[PROJECT], about: body, branch: l[BRANCH] ?? null, update: update?.text ?? null, updateAt: update?.createdAt ?? null }
}

export function toReply(m: MessageView): Reply | null {
  if (m.deleted) return null
  const l = m.labels ?? {}
  const agent = l[AUTHOR] ?? null
  const kind = l[KIND] ?? null
  return {
    agent: agent !== null,
    at: m.createdAt,
    ...(kind === KINDS.handOff ? { handOff: true } : {}),
    id: m.id,
    kind,
    labels: m.labels ?? {},
    ...(kind === KINDS.review && Number(l[ROUND]) ? { round: Number(l[ROUND]) } : {}),
    text: m.text,
    ...(kind === KINDS.review && l[VERDICT] ? { verdict: l[VERDICT] } : {}),
    version: m.version,
    who: agent ?? m.author?.handle ?? m.by?.actor ?? "?",
  }
}

/** Keep the newer of each message, by `version` (the board's guide: views arrive in any order). */
export function newest(known: Map<string, MessageView>, views: MessageView[]): boolean {
  let changed = false
  for (const v of views) {
    const had = known.get(v.id)
    if (had && had.version > v.version) continue
    known.set(v.id, v)
    changed = true
  }
  return changed
}

/** Whether the issue waits on Jacob's own review: In Review, and nobody else has it (a reviewer
 *  agent, its pull request) nor is it landing (cleared to land, or merging), nor parked (DEV-17906:
 *  approved, its PR opened when he says). Any other review label, or
 *  none, is his, as Needs you shows it. The screen asks this of his message (a question, or changes)
 *  and the runner of a worker that starts on its own (back to In Progress); DEV-10480 made the
 *  runner's one, which named the values that are his instead, this one. */
export const hisReview = (i: Issue) => i.status === "review" && !i.parked && i.review !== "agent" && (i.review !== "pr" || prDraft(i) || prFeedback(i)) && i.review !== "handoff" && !i.merging

/** Whether its pull request is a draft, his until he marks it ready (DEV-12700): his review, where
 *  writing asks the worker, `x` asks for changes and `a` marks it ready. */
export const prDraft = (i: Issue) => i.status === "review" && i.review === "pr" && i.pr?.state === "draft"

/** Whether teammates' feedback on its pull request waits for his go, with its worker's view (DEV-12718):
 *  his review, where `x` sends the worker to make the changes it proposed, writing asks it more, and `a`
 *  keeps the PR as it is. */
export const prFeedback = (i: Issue) => i.status === "review" && i.review === "pr" && feedbackWaits(i.pr)

/** Whether the feedback on its PR waits for his go: only while the PR is ready (the team's). A draft
 *  again, or closed, says so first (review 1); reopened ready, the feedback waits again. */
const feedbackWaits = (pr: Issue["pr"]) => !!pr?.feedback && pr.state === "ready"

export type NeedsYou = {
  issue: Issue
  kind:
    | "answer"
    | "leftover"
    | "linear"
    | "merged"
    | "pr"
    | "question"
    | "reply"
    | "review"
    | "start"
    | "stuck"
  since: string
  msg?: string
}

/** What a pull request's Needs-you row says, while its PR is his (DEV-12691): teammates' feedback with
 *  its worker's view, waiting for his go (DEV-12718), a draft (his until he marks it ready), made a
 *  draft again by someone (DEV-12700: who, pr.by), or closed without merging (nothing moves until he
 *  says; who, when GitHub said). Null while it's the team's, or merged. */
export function prWhat(pr: Issue["pr"]): string | null {
  if (feedbackWaits(pr)) return `${pr!.feedback!.what}: x to make changes, a for none`
  if (pr?.state === "draft") return pr.by ? `${pr.by} made PR #${pr.number} a draft: mark it ready` : `draft PR #${pr.number}: mark it ready`
  if (pr?.state === "closed") return `PR #${pr.number} closed without merging${pr.by ? ` (by ${pr.by})` : ""}`
  return null
}

/** Its PRs as the pr label holds them (pr=14, or pr=14,17 with several: DEV-12726 links them): the
 *  first, whose are pr.state, pr.at and pr.by (the runner's PR), and how many. */
function prOf(l: Record<string, string>): Issue["pr"] {
  const numbers = (l[PR] ?? "").split(",").map((n) => Number.parseInt(n, 10)).filter((n) => n > 0)
  if (!numbers.length) return null
  const at = l[PR_FEEDBACK]
  const feedback = at ? { at, what: l[PR_FEEDBACK_WHAT] ?? `feedback on PR #${numbers[0]}` } : null
  return { number: numbers[0]!, state: l[PR_STATE] ?? null, at: l[PR_AT] ?? null, by: l[PR_BY] ?? null, count: numbers.length, feedback, theirs: l[PR_THEIRS] ?? null }
}
/** What the row asking whether a merged PR finishes the issue says (DEV-12726). */
export const prAskWhat = (ask: NonNullable<Issue["prAsk"]>) => `PR #${ask.number} merged and closes ${ask.linear ?? "it"}: Done?`

/** What a pull request's Needs-you row says when someone else pushed to it (DEV-12697): the runner
 *  never pushes over them, fetched their commits and told its agent. */
export const theirsWhat = (by: string, number: number) => `${by} pushed to PR #${number}: its agent has it`

/** What a Linear question's row says (DEV-13125). */
export const LINEAR_ASK_WHAT: Record<LinearAsk, string> = { canceled: "canceled in Linear", done: "done in Linear", reassigned: "reassigned in Linear" }

/** What waits for Jacob: an agent stopped at a question in its tab, a question about a change in
 *  Linear (DEV-13125: in any open column, Backlog included, since Backlog is where imports wait), or
 *  whether a merged PR he didn't open finishes it (DEV-12726, the same columns), a
 *  stuck agent (the runner's label, src/stuck.ts), an agent's turn that ended, or a review (not while
 *  a reviewer agent has it, nor its pull request while that's the team's: a draft, or one closed
 *  without merging, is his, DEV-12691).
 *  Of a Done issue, only its resurrected agent's answer until he has seen it, and a clear-up that
 *  was refused until it goes (src/leftover.ts); of a canceled one, only that clear-up (DEV-10407).
 *  An agent that didn't start (DEV-18131) is his too, with the reason.
 *  Oldest first. `blocked` and `dead` are live (from Rex), never on the board: `dead` is the agents whose
 *  pane is gone with no turn open, and since when. The runner's own mark (stuck=gone) comes 2 minutes
 *  later, and until then Home said "nothing needs you" over a card that said it had stopped. */
export function needsYou(issues: Issue[], blocked: Map<string, { msg: string; since: string }> = new Map(), dead: Map<string, string> = new Map()): NeedsYou[] {
  const out: NeedsYou[] = []
  for (const i of issues) {
    const q = blocked.get(i.id)
    if (q) out.push({ issue: i, kind: "question", since: q.since, msg: q.msg })
    // A Done issue's resurrected agent answered (DEV-828): his to read; opening its thread is all it takes.
    else if (answered(i)) out.push({ issue: i, kind: "answer", since: i.waitingSince ?? i.createdAt })
    // Not while its agent is at it: he may have asked it to sort that out.
    else if ((i.status === "done" || i.status === "canceled") && i.leftover && !i.turnAt) out.push({ issue: i, kind: "leftover", since: i.leftover.at })
    else if (i.linearAsk && i.status !== "done" && i.status !== "canceled") out.push({ issue: i, kind: "linear", since: i.linearAsk.at, msg: LINEAR_ASK_WHAT[i.linearAsk.kind] })
    // A PR he didn't open merged and closes it (DEV-12726): whether that's Done is his, in any open column.
    else if (i.prAsk && i.status !== "done" && i.status !== "canceled") out.push({ issue: i, kind: "merged", since: i.prAsk.at, msg: prAskWhat(i.prAsk) })
    else if (i.status === "done" || i.status === "canceled" || i.status === "backlog" || i.merging) continue
    // Parked (DEV-17906): approved, its PR opened when he says; the card's age is the only reminder.
    // Its agent's answer to something he wrote still comes to him.
    else if (i.parked && !i.waitingYou) continue
    else if (i.startFailed) out.push({ issue: i, kind: "start", since: i.startFailed.at, msg: i.startFailed.why })
    else if (i.stuck) out.push({ issue: i, kind: "stuck", since: i.stuck.at })
    // Its pull request has it: his while it's a draft or closed unmerged (DEV-12691), else the team's.
    else if (i.status === "review" && i.review === "pr") {
      // Someone else pushed to it (DEV-12697): his to know, until he writes or it's pushed again.
      const what = prWhat(i.pr) ?? (i.waitingYou && i.pr?.theirs ? theirsWhat(i.pr.theirs, i.pr.number) : null)
      // Since it became his (pr.at, or when the view of the feedback came): the issue's own age says
      // nothing of its PR's.
      if (what) out.push({ issue: i, kind: "pr", since: (prFeedback(i) ? i.pr?.feedback?.at : null) ?? i.pr?.at ?? i.waitingSince ?? i.createdAt, msg: what })
    }
    else if (i.status === "review" && i.review === "handoff") continue // lands once its agent's turn ends
    else if (i.waitingYou) out.push({ issue: i, kind: i.status === "review" && !i.parked ? "review" : "reply", since: i.waitingSince ?? i.createdAt })
    else if (i.status === "review" && i.review !== "agent") out.push({ issue: i, kind: "review", since: i.createdAt })
    // Drawn as the runner's mark will be, so the row doesn't change when that comes.
    else if (i.status === "progress" && dead.has(i.id)) out.push({ issue: { ...i, stuck: { kind: "gone", at: dead.get(i.id)!, msg: null } }, kind: "stuck", since: dead.get(i.id)! })
  }
  return out.sort((a, b) => a.since.localeCompare(b.since))
}

/** `stale`: its update is over a day old and issues have landed since (DEV-100): Home dims it. */
export type ProjectRow = {
  done: number
  milestone: MilestoneRow | null
  project: Project
  stale: boolean
  total: number
  working: number
  youCount: number
}

/** How old an update may get, while issues land after it, before Home calls it stale (DEV-100). */
export const STALE_AFTER = 24 * 3600_000

/** Whether a project's update is stale: older than STALE_AFTER, and an issue of the project has
 *  landed (done.at) since it was written. One with no update isn't: Home says there's none. */
export function staleUpdate(updateAt: string | null, doneAts: (string | null)[], now: number): boolean {
  if (!updateAt || now - Date.parse(updateAt) <= STALE_AFTER) return false
  return doneAts.some((d) => d !== null && d > updateAt)
}

/** What projectRows() is told: a field a line, in name order. */
type ProjectRowsOptions = {
  /** The issues whose agent waits at a question in its tab (live, from Rex). None unless it says. */
  blocked?: Map<string, { msg: string; since: string }>
  /** The issues whose agent's pane is gone, since when (live, from Rex). None unless it says. */
  dead?: Map<string, string>
  /** Every issue on the board. */
  issues: Issue[]
  /** The milestones, for each project's current one. None unless it says. */
  milestones?: Milestone[]
  /** The time now. */
  now?: number
  /** The projects. */
  projects: Project[]
  /** The to-dos, which count towards a milestone. None unless it says. */
  todos?: MilestoneTodo[]
  /** The issues with an agent at work. */
  working: Set<string>
}

/** The home view's projects: counted from their issues. Progress counts the top-level ones (a
 *  parent by its sub-issues' column, countsAs: parked work isn't done, DEV-17906); the marks count sub-issues too, a sub-issue with
 *  no project of its own being its parent's (DEV-10063), so a sub-issue that waits for Jacob or has
 *  an agent at work shows on its project's row. Each has its current milestone (DEV-13974), when
 *  it has one. Projects with nothing open drop out. */
export function projectRows({ blocked = new Map(), dead = new Map(), issues, milestones = [], now = Date.now(), projects, todos = [], working }: ProjectRowsOptions): ProjectRow[] {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const kids = subIssues(issues)
  const isKid = new Set([...kids.values()].flat().map((k) => k.id))
  return projects
    .map((project) => {
      const all = issues.filter((i) => i.status !== "canceled" && projectOf(i, byId) === project.slug)
      const mine = all.filter((i) => !isKid.has(i.id))
      return {
        project,
        done: mine.filter((i) => countsAs(i, kids) === "done").length,
        total: mine.length,
        youCount: needsYou(all, blocked, dead).length,
        working: all.filter((i) => working.has(i.id)).length,
        stale: staleUpdate(project.updateAt, all.map((i) => i.doneAt), now),
        milestone: currentMilestone(milestoneRows(project.slug, milestones, issues, todos)),
      }
    })
    .filter((r) => r.total > r.done)
}

/** The first line of a message that says something, its Markdown marks (#, *, -, **) dropped: what
 *  one line shows of a longer text. */
export function firstLine(text: string): string {
  return (text.split("\n").find((l) => l.trim()) ?? "").replace(/^[#>*\s-]+/, "").replace(/\*\*/g, "").trim()
}

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return ""
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

export function nextStatus(s: Status, dir: 1 | -1): Status {
  const order: Status[] = ["backlog", "todo", "progress", "review", "done"]
  const i = order.indexOf(s)
  if (i < 0 || s === "done") return s // done is final: see cantMove
  return order[Math.max(0, Math.min(order.length - 1, i + dir))]!
}

/** Why an issue can't move from one status to another, or null when it can. Done completes the
 *  issue's task, and the board can't reopen a completed task: more work is a follow-up issue, so
 *  In Review is the last column an issue moves back out of. */
export function cantMove(from: Status, to: Status): string | null {
  if (from === "done" && to !== "done") return "is done, and a done issue can't reopen: make a follow-up issue"
  return null
}

/** "A", "A and B", "A, B and C". */
export function andList(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`
}

/** A task's state, as the board keeps it. */
export type TaskState = NonNullable<MessageView["task"]>["state"]

/** Whether an issue's task still needs completing: it's in Done (by its label) and its task is
 *  neither completed nor canceled. */
export const needsCompleting = (status: Status, task: TaskState | null) => status === "done" && task !== null && task !== "completed" && task !== "canceled"

/** The Rex session an issue's agent works in: its project's (board-screen), else its parent's
 *  project's, else its team's (dev). One per project, so an issue's tab sits with its project's. */
export function sessionName(issue: Issue, parent?: Issue | null): string {
  return issue.project ?? parent?.project ?? issue.team.key.toLowerCase()
}

/** The branch of an issue started before its branch was named by its project's rule, and of every
 *  issue in a project with pull requests off: issue-94 for DEV-94 (board message ids are unique
 *  across teams). Takes an id or a key. */
export const issueBranch = (id: string | number) => `issue-${String(id).match(/(\d+)$/)?.[1] ?? id}`

/** An issue's branch: its `branch` label, the only source of the name since DEV-12673 (written when
 *  its agent starts, by branchName), else issue-<n> for one started before. `label` reads an
 *  issue's branch label by its id. */
export const branchOf = (id: string, label: (id: string) => string | null) => label(id) ?? issueBranch(id)

/** The branch above a sub-issue's: its parent's, from the parent's label (where it starts from, is
 *  diffed against and lands). Null for an issue with no parent, or whose parent label loops
 *  (inLoop): the screen shows such an issue as a card of its own, so it starts from, is diffed
 *  against and lands on main, rather than 110 landing on issue-111 and 111 then counting as
 *  already on issue-110, with main getting neither (DEV-12532). */
export const parentBranch = (i: Pick<Issue, "id" | "parent">, label: (id: string) => string | null, byId: ById) => {
  const id = parentId(i.parent)
  return id && !inLoop({ id: i.id, parent: id }, byId) ? branchOf(id, label) : null
}

const SLUG_MAX = 40

/** A title as a branch's words: lower case, accents dropped, anything but letters and digits
 *  between words a single `-`, at most 40 characters cut at a word (a first word longer than that
 *  is cut where it reaches 40). */
export function titleSlug(title: string): string {
  const s = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  if (s.length <= SLUG_MAX) return s
  const cut = s.slice(0, SLUG_MAX + 1).lastIndexOf("-")
  return cut > 0 ? s.slice(0, cut) : s.slice(0, SLUG_MAX)
}

/** The name a new issue's branch gets when its agent starts, by its project's rule
 *  (docs/proposals/pr-stage.md, "The board stays private"; DEV-12673). Pull requests off:
 *  issue-<n>, as before. On, the team sees the branch, so it never names the board's key: an issue
 *  imported from Linear takes Linear's suggested name (`linearBranch`, its `linear.branch` label,
 *  DEV-13111) as it is, user prefix and all, since that is the name Linear links to the issue;
 *  else, with a Linear key (`linear=ENG-482`), `eng-482-<slug>`, what Linear's "copy git branch name" makes and
 *  which links the PR to the Linear issue; without, the slug alone. Either after the config's
 *  `branchPrefix` (`jacob/`), and `-2`, `-3` while `taken` says the name is a branch already
 *  (here, on the remote, or another issue's label). A board key in the title (`keys`, the config's
 *  teams': `DEV-31`, any case) is left out of the slug, or "Fix what DEV-31 broke" would put it in
 *  the branch. A title with no letters or digits left names it `change`. */
export function branchName(o: {
  id: string
  keys?: string[]
  linear?: string | null
  linearBranch?: string | null
  prefix?: string | null
  prs: boolean
  title: string
}, taken: (name: string) => boolean = () => false): string {
  if (!o.prs) return issueBranch(o.id)
  const free = (name: string) => {
    for (let n = 1; ; n++) {
      const it = n === 1 ? name : `${name}-${n}`
      if (!taken(it)) return it
    }
  }
  const linear = o.linearBranch?.trim()
  if (linear && isBranchName(linear)) return free(linear)
  const key = o.linear?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
  const keys = (o.keys ?? []).filter(Boolean).map((k) => k.replace(/[^A-Za-z0-9]/g, ""))
  const title = keys.length ? o.title.replace(new RegExp(`(?<![A-Za-z0-9])(?:${keys.join("|")})-\\d+(?![A-Za-z0-9])`, "gi"), " ") : o.title
  const words = [key, titleSlug(title)].filter(Boolean).join("-") || "change"
  return free(`${o.prefix ?? ""}${words}`)
}

/** Whether git takes `name` as a branch's name (git check-ref-format's rules, without asking git):
 *  no space, control character or any of ~^:?*[\, no `..`, `@{` or `//`, no part starting with `.`
 *  or ending `.lock`, not starting with `-` or ending with `/` or `.`, and not `@`. Linear's suggested
 *  name always is one; this is for one that isn't, which branchName passes over. */
export function isBranchName(name: string): boolean {
  if (!name || name === "@" || name.startsWith("-") || name.endsWith("/") || name.endsWith(".")) return false
  if (/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\//.test(name)) return false
  return name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
}

/** A profile as the screen describes it: its harness, then its model and effort when it names
 *  them (`claude · opus · high`). */
export const profileText = (p: Profile) => [p.agent, p.model, p.effort].filter(Boolean).join(" · ")

/** A project setting that is on: its label set to anything but off/false/no. */
export const isOn = (v: string | null) => v !== null && !/^(off|false|no|0)$/i.test(v.trim())

/** What Jacob's review row shows of a review: the worker's hand-off (its first line), the
 *  reviewer's latest verdict. From the issue's thread, oldest first. */
export function reviewFacts(replies: Reply[]): { handOff: string | null; verdict: string | null; reviewer: string | null } {
  const handOff = replies.findLast((r) => r.handOff)
  const verdict = replies.findLast((r) => r.kind === KINDS.review)
  return { handOff: handOff ? firstLine(handOff.text) : null, verdict: verdict ? (verdict.verdict ?? "unclear") : null, reviewer: verdict?.who ?? null }
}

/** The card's blocked mark: `⊘ DEV-12` for one open blocker, `⊘ 2` for several; none for a
 *  finished issue or one that waits on nothing. */
export function blockedMark(i: Issue, keyOf: (id: string) => string): string | null {
  if (!i.blockedBy.length || i.status === "done" || i.status === "canceled") return null
  return i.blockedBy.length === 1 ? `⊘ ${keyOf(i.blockedBy[0]!)}` : `⊘ ${i.blockedBy.length}`
}

/** The issues the B picker offers for `self`'s blockers, best first: its blockers (those it waits
 *  on now), then the others that match `query` (matchesQuery). Of those, an issue whose number is the
 *  typed digits comes first, then others whose number starts with them, then title matches, each
 *  newest first: `12` must select DEV-12, not a newer "Fix the 12 hour clock" (DEV-10160). Never
 *  itself or a canceled issue; a done one only while it's a blocker (waiting on done work waits on
 *  nothing). Sub-issues and backlog issues are offered too. */
export function blockerChoices(issues: Issue[], self: Issue, query: string, max = 8): Issue[] {
  const has = new Set(self.needs)
  const match = (i: Issue) => matchesQuery(i, query)
  const ok = (i: Issue) => i.id !== self.id && i.status !== "canceled" && (i.status !== "done" || has.has(i.id))
  const mine = issues.filter((i) => has.has(i.id) && match(i))
  const rest = issues
    .filter((i) => !has.has(i.id) && ok(i) && match(i))
    .sort((a, b) => keyRank(a, query) - keyRank(b, query) || Number(b.id) - Number(a.id)) // newest first: what's being planned now
  return [...mine, ...rest].slice(0, max)
}

/** How well an issue's number matches a search of digits: 0 it is them, 1 it starts with them, 2
 *  neither (a title match, or a search of words). */
function keyRank(i: Issue, query: string): number {
  const q = query.trim().toLowerCase().replace(/^[a-z]+-(?=\d)/, "").replace(/^#/, "")
  if (!/^\d+$/.test(q)) return 2
  return i.id === q ? 0 : i.id.startsWith(q) ? 1 : 2
}

/** Whether an issue matches a search, as / and the B picker take one: a number marked as one (`#12`,
 *  `DEV-12`) matches the key's digits from the start; bare digits (`404`) match those or the title
 *  ("Fix 404 page", DEV-10160); words match the key and title, each somewhere, case aside. An empty
 *  search matches everything. */
export function matchesQuery(i: Issue, query: string): boolean {
  const raw = query.trim().toLowerCase()
  const q = raw.replace(/^[a-z]+-(?=\d)/, "")
  if (!q) return true
  if (/^#?\d+$/.test(q)) return i.id.startsWith(q.replace("#", "")) || (q === raw && i.title.toLowerCase().includes(q))
  const t = `${i.key} ${i.title}`.toLowerCase()
  return q.split(/\s+/).every((w) => t.includes(w))
}

/** The board's filter row: a team (its key), a project (its slug), a repo, a milestone (milestoneKey,
 *  or NO_MILESTONE), a parent (its ID: it and every issue under it, DEV-17928), each null for all,
 *  and the / search. The milestone and the parent come last in the row, so f then l still reaches
 *  the repo, as before milestones (DEV-13974). */
export type Filter = {
  milestone?: string | null
  parent?: string | null
  project: string | null
  query: string
  repo: string | null
  /** Where its work stands, across projects (DEV-17906): `parked` lists the parked issues only. */
  state?: string | null
  team: string | null
}
export const FILTER_FIELDS = ["team", "project", "repo", "milestone", "parent", "state"] as const
export type FilterField = (typeof FILTER_FIELDS)[number]

/** A milestone as the filter names it: its project and slug, since a slug is only its project's. */
export const milestoneKey = (project: string, slug: string) => `${project}/${slug}`
/** The milestone filter's value for issues that serve none. */
export const NO_MILESTONE = "none"
/** The state filter's value for parked issues (DEV-17906). */
export const PARKED_STATE = "parked"

/** Whether an issue passes the filter. A sub-issue with no project, milestone or repo of its own
 *  takes its parent's (`parent`), as its Rex session does; with `byId`, the nearest of its parents'
 *  that has one, at any depth (DEV-17928: a sub-issue's sub-issue made with C has no project label,
 *  and flat mode on a project's board lost it). The parent field lets through that parent and every
 *  issue under it, at any depth (without `byId`, only its own sub-issues). */
export function passes(i: Issue, f: Filter, parent?: Issue | null, byId?: ById): boolean {
  if (f.team && i.team.key !== f.team) return false
  if (f.parent && i.id !== f.parent && parent?.id !== f.parent && !(byId && ancestorIs(i, byId, (p) => p.id === f.parent))) return false
  const project = byId ? projectOf(i, byId) : (i.project ?? parent?.project ?? null)
  if (f.project && project !== f.project) return false
  if (f.milestone) {
    const slug = byId ? milestoneOf(i, byId) : (i.milestone ?? parent?.milestone ?? null)
    if (f.milestone === NO_MILESTONE ? slug !== null : !project || !slug || milestoneKey(project, slug) !== f.milestone) return false
  }
  if (f.repo && (byId ? repoOf(i, byId) : (i.repo ?? parent?.repo ?? null)) !== f.repo) return false
  if (f.state === PARKED_STATE && !i.parked) return false
  return matchesQuery(i, f.query)
}

/** What filterValues() is told: a field a line, in name order. */
type FilterValuesOptions = {
  /** The field. */
  field: FilterField
  /** Every issue on the board. */
  issues: Issue[]
  /** The milestones, for the milestone field. None unless it says. */
  milestones?: Milestone[]
  /** The board's project, whose milestones the milestone field offers; null for every project's. Null
   *  unless it says. */
  project?: string | null
  /** The projects. */
  projects: Project[]
  /** The repos in the config. */
  repos: string[]
  /** The config's teams. */
  teams: Team[]
}

/** What a filter field can be set to, after "all" (null): the config's teams; the projects (those
 *  with a thread first, by name, then slugs only issues name); the repos in the config, then those
 *  only issues name; the parents (parentValues). Each with the name the row shows. A repo the config doesn't have (a typo like
 *  `repo=nope`) is still there to filter by, but marked `stray` and named so, since starts, reviews
 *  and landings refuse its issues (DEV-9967, DEV-11316). The state: parked (DEV-17906). */
export function filterValues({ field, issues, milestones = [], project = null, projects, repos, teams }: FilterValuesOptions): { value: string; name: string; stray?: true }[] {
  if (field === "team") return teams.map((t) => ({ value: t.key, name: t.name }))
  if (field === "milestone") return milestoneValues(issues, projects, milestones, project)
  if (field === "parent") return parentValues(issues, project)
  if (field === "state") return [{ value: PARKED_STATE, name: "parked" }]
  if (field === "project") {
    const named = [...projects].sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ value: p.slug, name: p.name }))
    const known = new Set(named.map((p) => p.value))
    const loose = [...new Set(issues.map((i) => i.project).filter((p): p is string => !!p && !known.has(p)))].sort()
    return [...named, ...loose.map((p) => ({ value: p, name: p }))]
  }
  const known = new Set(repos)
  const stray = [...new Set(issues.map((i) => i.repo).filter((r): r is string => !!r && !known.has(r)))].sort()
  return [...[...known].sort().map((r) => ({ value: r, name: r })), ...stray.map((r) => ({ value: r, name: `${r} ✕ not in config`, stray: true as const }))]
}

/** The parent filter's values (DEV-17928): every issue with sub-issues, those of the board's project
 *  only when it has one; each named by its key and title. Open ones first, oldest first, then those
 *  in Done (by the column their sub-issues put them in), newest first, so a long history doesn't
 *  push today's work below the picker's rows. A canceled parent has none to follow. */
function parentValues(issues: Issue[], project: string | null): { value: string; name: string }[] {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const kids = subIssues(issues)
  const parents = issues.filter((i) => kids.has(i.id) && i.status !== "canceled" && (!project || projectOf(i, byId) === project))
  const done = (i: Issue) => countsAs(i, kids) === "done"
  const open = parents.filter((i) => !done(i)).sort((a, b) => Number(a.id) - Number(b.id))
  const finished = parents.filter(done).sort((a, b) => Number(b.id) - Number(a.id))
  return [...open, ...finished].map((i) => ({ value: i.id, name: `${i.key} ${i.title}` }))
}

/** The milestone filter's values (DEV-13974): the project's milestones in order, then those its
 *  issues name that it doesn't define (stray), then "no milestone". With no project set, every
 *  project's, each named with its project. */
function milestoneValues(issues: Issue[], projects: Project[], milestones: Milestone[], project: string | null): { value: string; name: string; stray?: true }[] {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const slugs = project ? [project] : [...new Set([...projects.map((p) => p.slug), ...milestones.map((m) => m.project)])].sort()
  const out: { value: string; name: string; stray?: true }[] = []
  for (const p of slugs) {
    const named = projects.find((x) => x.slug === p)?.name ?? p
    const defined = inOrder(milestones, p)
    const known = new Set(defined.map((m) => m.slug))
    const strays = [...new Set(issues.filter((i) => i.milestone && projectOf(i, byId) === p).map((i) => i.milestone!))].filter((s) => !known.has(s)).sort()
    const where = project ? "" : ` (${named})`
    out.push(...defined.map((m) => ({ value: milestoneKey(p, m.slug), name: `${m.name}${where}` })))
    out.push(...strays.map((s) => ({ value: milestoneKey(p, s), name: `${s}${where} ✕ unknown`, stray: true as const })))
  }
  return [...out, { value: NO_MILESTONE, name: "no milestone" }]
}

// ---- sub-issues and folds

/** Each parent's sub-issues (label parent=<its id>), canceled ones aside, oldest first. A parent
 *  label that names no issue, or whose chain of parents loops back to the issue (`parent=111` on
 *  110 and `parent=110` on 111), makes no sub-issue: such an issue is a card of its own (DEV-10063). */
export function subIssues(issues: Issue[]): Map<string, Issue[]> {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const out = new Map<string, Issue[]>()
  for (const i of issues) {
    if (!i.parent || i.status === "canceled" || !byId.has(i.parent) || inLoop(i, byId)) continue
    const kids = out.get(i.parent) ?? out.set(i.parent, []).get(i.parent)!
    kids.push(i)
  }
  for (const kids of out.values()) kids.sort((a, b) => Number(a.id) - Number(b.id))
  return out
}

/** Whether an issue is a parent with a sub-issue not yet done: its work is theirs for now, so `issue next`
 *  doesn't list one nobody is on (DEV-14023, DEV-16591). One whose sub-issues are all done may have work
 *  of its own left (its branch not landed). */
export const hasOpenSubs = (i: Issue, kids: Map<string, Issue[]>) => (kids.get(i.id) ?? []).some((k) => k.status !== "done")

/** The column a parent is in (DEV-10063). The brief: a parent follows its sub-issues, done when
 *  all are done, in review when all are done or in review, in progress once any has started. A
 *  parent with work of its own in flight (In Progress or In Review: its own agent, review or
 *  landing) stays in its own column, so pressing C on an issue being worked on moves nothing and
 *  nothing it does hides in Todo or Done. A Done parent with open sub-issues goes where they put
 *  it (Todo when none has started), so it never hides open work in Done. Counted here, never
 *  written to the board. An issue with no sub-issues, or a canceled one, is in its own column. A parked
 *  one (DEV-17906) is drawn in Done: approved and finished, though its task stays open until its PR
 *  merges. This is where a card is drawn; what it counts as is countsAs. */
export function columnOf(i: Issue, kids: Map<string, Issue[]>, seen = new Set<string>()): Status {
  return column(i, kids, seen, true)
}

/** The column an issue counts as in every count (DEV-17906): a project's progress, a milestone's and
 *  whether it's finished, a parent's sub-issues done and its parent's column, the keeper's and the
 *  lead's counts. As columnOf, except that a parked issue counts as what it is, In Review, its PR not
 *  merged: a milestone whose last open issue is parked isn't finished, and a project with only parked
 *  work left still has work in flight. */
export function countsAs(i: Issue, kids: Map<string, Issue[]>, seen = new Set<string>()): Status {
  return column(i, kids, seen, false)
}

function column(i: Issue, kids: Map<string, Issue[]>, seen: Set<string>, drawn: boolean): Status {
  if (i.parked && drawn) return "done" // finished but not shipped (DEV-17906): shown in Done, its task still open
  const mine = kids.get(i.id)
  const own = i.status
  if (!mine?.length || own === "canceled" || own === "progress" || own === "review" || seen.has(i.id)) return own
  seen.add(i.id)
  const cols = mine.map((k) => column(k, kids, seen, drawn))
  const theirs: Status | null = cols.every((s) => s === "done") ? "done" : cols.every((s) => s === "done" || s === "review") ? "review" : cols.some((s) => s === "progress" || s === "review" || s === "done") ? "progress" : null
  return theirs ?? (own === "done" ? "todo" : own)
}

/** Why a parent can't move to `to` (`<` `>`, /move), or null when it can (DEV-10063): into Done
 *  while a sub-issue is open (it's done when they are), or any move its card wouldn't show, since
 *  its column follows its sub-issues and a press with nothing moving gets pressed again. */
export function parentCantMove(i: Issue, to: Status, kids: Map<string, Issue[]>): string | null {
  const mine = kids.get(i.id)
  if (!mine?.length || to === "canceled") return null
  if (to === "done") return mine.every((k) => countsAs(k, kids) === "done") ? null : "has open sub-issues: it's done when they are"
  // A move drops parked (DEV-17906), so where it would go is counted without it.
  if (columnOf({ ...i, status: to, parked: null }, kids) === columnOf(i, kids)) return "follows its sub-issues, so it stays in the column they put it in"
  return null
}

/** What a parent's card counts: its sub-issues done of all of them (canceled ones aside), whether
 *  it or any issue under it waits for Jacob (`you`: the ids in Needs you), and whether an agent is
 *  at work under it (`working`: the Watcher's ids, a worker, a reviewer or a landing), so a folded
 *  parent doesn't hide work in flight (DEV-10063); and its column (columnOf). Done counts by countsAs,
 *  so a parked sub-issue isn't done, and `parked` says how many are (DEV-17906: `3/4 · 1 parked`). */
export function family(i: Issue, kids: Map<string, Issue[]>, you: Set<string>, working: Set<string> = new Set()): { done: number; total: number; parked: number; you: boolean; working: boolean; column: Status } | null {
  const mine = kids.get(i.id)
  if (!mine?.length) return null
  const under: Issue[] = []
  const walk = (p: Issue) => {
    for (const k of kids.get(p.id) ?? []) if (!under.includes(k)) under.push(k), walk(k)
  }
  walk(i)
  return {
    done: mine.filter((k) => countsAs(k, kids) === "done").length, // a parked one isn't (DEV-17906)
    total: mine.length,
    parked: mine.filter((k) => k.parked).length,
    you: you.has(i.id) || under.some((k) => you.has(k.id)),
    working: under.some((k) => working.has(k.id)),
    column: columnOf(i, kids),
  }
}

/** Issues by their ID: a Map, or anything that looks one up. */
export type ById = { get(id: string): Issue | undefined }

/** Where an issue's agent works: its own `repo` label, else its parent's (and so on up), as a
 *  sub-issue made with C carries none of its own. Null when none says. */
export function repoOf(i: Issue, byId: ById): string | null {
  if (i.repo) return i.repo
  let found: string | null = null
  ancestorIs(i, byId, (p) => !!(found = p.repo))
  return found
}

/** An issue's project: its own `project` label, else its parent's (and so on up). Null when none says. */
export function projectOf(i: Issue, byId: ById): string | null {
  if (i.project) return i.project
  let found: string | null = null
  ancestorIs(i, byId, (p) => !!(found = p.project))
  return found
}

/** Whether an issue's chain of parents leads back to itself (`parent=111` on 110, `parent=110` on
 *  111, or its own id): a slip when labelling by hand. Such a parent label counts as none. */
export function inLoop(i: Pick<Issue, "id" | "parent">, byId: ById): boolean {
  const seen = new Set<string>()
  for (let id = i.parent; id && !seen.has(id); id = byId.get(id)?.parent ?? null) {
    if (id === i.id) return true
    seen.add(id)
  }
  return false
}

const parentIn = (i: Issue, byId: ById) => (i.parent && !inLoop(i, byId) ? byId.get(i.parent) : undefined)

/** Whether any of an issue's parents, grandparents and so on is `on`. A parent label that loops
 *  counts as none (inLoop), so an issue in a loop has no ancestors and is a card of its own,
 *  rather than each hiding under the other (DEV-10063). */
export function ancestorIs(i: Issue, byId: ById, on: (p: Issue) => boolean): boolean {
  const seen = new Set([i.id])
  for (let p = parentIn(i, byId); p && !seen.has(p.id); p = parentIn(p, byId)) {
    if (on(p)) return true
    seen.add(p.id)
  }
  return false
}

/** A board column's rows with folds: each of `top` (the column's own cards, in order), and under a
 *  parent that is open its sub-issues, whatever their status, one level deeper each (so a fold opens
 *  in place, as in vim, and a sub-issue's own status shows on its card). */
export function foldRows(top: Issue[], kids: Map<string, Issue[]>, open: Set<string>): { issue: Issue; depth: number }[] {
  const out: { issue: Issue; depth: number }[] = []
  const seen = new Set<string>()
  const add = (i: Issue, depth: number) => {
    if (seen.has(i.id)) return
    seen.add(i.id)
    out.push({ issue: i, depth })
    if (open.has(i.id)) for (const k of kids.get(i.id) ?? []) add(k, depth + 1)
  }
  for (const i of top) add(i, 0)
  return out
}

// ---- milestones (DEV-13974, the board-design brief's "Milestones")
//
// A milestone is a goal inside a project: a reply in the project's thread labelled kind=milestone,
// milestone=<slug>, order=<n> and maybe target=<YYYY-MM-DD>; its text is the name, then the "done
// when" line. An issue (or a to-do of Jacob's) serves at most one, by its own label milestone=<slug>.
// What a milestone has done, whether it is finished and which one is current are counted here from
// the issues, never written: a written count would go stale the moment an issue moved.

export type Milestone = {
  id: string // its reply's ID
  project: string // the slug of the project whose thread it is in
  slug: string
  name: string
  doneWhen: string // what makes it finished, in words (the reply's text after the name)
  order: number // its place among the project's milestones, lowest first
  target: string | null // a date it aims for, YYYY-MM-DD: shown, nothing enforced
  createdAt: string
  linear?: string | null // the Linear milestone it was made from (label linear.milestone, DEV-16779)
}

/** The milestone a reply in `project`'s thread is, or null: not kind=milestone, no slug, or deleted.
 *  An order that isn't a number counts as last, so a hand-made reply still shows. The "done when"
 *  line may start with "Done when:", as Jacob might type it by hand; that is left off. */
export function toMilestone(m: MessageView, project: string): Milestone | null {
  const l = m.labels ?? {}
  if (m.re === null || m.deleted || l[KIND] !== KINDS.milestone || !l[MILESTONE]?.trim()) return null
  const { title, body } = splitText(m.text)
  const order = Number(l[ORDER])
  const target = l[TARGET]?.trim() ?? ""
  return {
    id: m.id,
    project,
    slug: l[MILESTONE].trim(),
    name: title || l[MILESTONE].trim(),
    doneWhen: body.replace(/^done when:\s*/i, "").trim(),
    order: Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER,
    target: /^\d{4}-\d{2}-\d{2}$/.test(target) ? target : null,
    createdAt: m.createdAt,
    linear: l[LINEAR_MILESTONE]?.trim() || null,
  }
}

/** A project's milestones in their order (then oldest first, for two with the same order). Two
 *  replies with the same slug are one milestone: the older, so a slug always names the same goal. */
export function inOrder(milestones: Milestone[], project: string): Milestone[] {
  const mine = milestones.filter((m) => m.project === project).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id))
  const seen = new Set<string>()
  return mine.filter((m) => !seen.has(m.slug) && seen.add(m.slug)).sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id))
}

/** What a milestone counts of a to-do of Jacob's (src/todos.ts): its project and milestone labels,
 *  and whether it is done or was canceled. */
export type MilestoneTodo = { project: string | null; milestone: string | null; done: boolean; canceled: boolean }

/** A milestone with what it has done: its issues and to-dos done of all of them, canceled ones left
 *  out. `finished` when it has some and all are done, Jacob's to-dos included (an empty one has
 *  nothing done yet, so it isn't). `current`: the project's first by order that isn't finished.
 *  `unknown`: issues name it but the project's thread doesn't define it, shown so as not to drop
 *  them (its name is its slug). */
export type MilestoneRow = {
  current: boolean
  done: number
  finished: boolean
  milestone: Milestone
  total: number
  unknown?: true
}

/** An issue's milestone: its own label, else its parent's (and so on up), as its project is, so a
 *  sub-issue made under a milestone's issue starts with it. Progress counts only an issue's own
 *  label (milestoneRows), or a parent and its sub-issues would each count. */
export function milestoneOf(i: Issue, byId: ById): string | null {
  if (i.milestone) return i.milestone
  let found: string | null = null
  ancestorIs(i, byId, (p) => !!(found = p.milestone))
  return found
}

/** A project's milestones in order with their progress, then any its issues name that it doesn't
 *  define (unknown, by slug). An issue counts toward the milestone its own label names, when it is in
 *  the project (its own label or its parent's: projectOf); a parent counts as done when its column is
 *  (countsAs: when its sub-issues are; a parked one isn't, DEV-17906). A to-do counts when its project label is the project. */
export function milestoneRows(project: string, milestones: Milestone[], issues: Issue[], todos: MilestoneTodo[] = []): MilestoneRow[] {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const kids = subIssues(issues)
  const mine = issues.filter((i) => i.milestone && i.status !== "canceled" && projectOf(i, byId) === project)
  const myTodos = todos.filter((t) => t.milestone && !t.canceled && t.project === project)
  const count = (slug: string) => {
    const is = mine.filter((i) => i.milestone === slug)
    const ts = myTodos.filter((t) => t.milestone === slug)
    const done = is.filter((i) => countsAs(i, kids) === "done").length + ts.filter((t) => t.done).length
    const total = is.length + ts.length
    return { done, total, finished: total > 0 && done === total }
  }
  const defined = inOrder(milestones, project)
  const known = new Set(defined.map((m) => m.slug))
  const strays = [...new Set([...mine.map((i) => i.milestone!), ...myTodos.map((t) => t.milestone!)])].filter((s) => !known.has(s)).sort()
  let current = false
  const rows: MilestoneRow[] = defined.map((m) => {
    const c = count(m.slug)
    const isCurrent = !current && !c.finished
    if (isCurrent) current = true
    return { milestone: m, ...c, current: isCurrent }
  })
  const unknown = strays.map((slug): MilestoneRow => ({ milestone: { id: "", project, slug, name: slug, doneWhen: "", order: Number.MAX_SAFE_INTEGER, target: null, createdAt: "" }, ...count(slug), current: false, unknown: true }))
  return [...rows, ...unknown]
}

/** A project's current milestone: the first by order that isn't finished; null when it has none or
 *  all are. */
export const currentMilestone = (rows: MilestoneRow[]): MilestoneRow | null => rows.find((r) => r.current) ?? null

/** A milestone as one line shows it: its sign, name and progress, `◆ Work laptop · 9/17`. The sign
 *  says what colour would, so it reads under NO_COLOR: ◆ the current one, ✓ finished, ◇ one still to
 *  come, ✕ one its project doesn't define. */
export function milestoneText(r: MilestoneRow, o: { count?: boolean; width?: number } = {}): string {
  const sign = r.unknown ? "✕" : r.current ? "◆" : r.finished ? "✓" : "◇"
  const name = r.unknown ? `${r.milestone.slug} (unknown)` : r.milestone.name
  const tail = o.count === false ? "" : ` · ${r.done}/${r.total}`
  // In `width` cells the name is cut, never the count: the count is what the line is for (review 1).
  const room = (o.width ?? Infinity) - 2 - Bun.stringWidth(tail)
  if (Bun.stringWidth(name) <= room) return `${sign} ${name}${tail}`
  if (room < 2) return `${sign}${tail}`
  let cut = ""
  for (const ch of name) {
    if (Bun.stringWidth(cut + ch) > room - 1) break
    cut += ch
  }
  return `${sign} ${cut.trimEnd()}…${tail}`
}

/** The runner's start order by milestone (DEV-13974): for each issue, its milestone's place among its
 *  project's milestones that aren't finished, 0 for the current one; issues with no milestone, one
 *  that is finished or one the project doesn't define come after every milestone's (Infinity). A
 *  sub-issue goes by its parent's milestone when it has none (milestoneOf). `projectOf` names an
 *  issue's project as the runner groups it. */
export function milestoneRank(milestones: Milestone[], issues: Issue[], todos: MilestoneTodo[] = []): (i: Issue) => number {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const ranks = new Map<string, Map<string, number>>()
  const of = (project: string) => {
    let r = ranks.get(project)
    if (!r) {
      r = new Map(
        milestoneRows(project, milestones, issues, todos)
          .filter((x) => !x.finished && !x.unknown)
          .map((x, n) => [x.milestone.slug, n]),
      )
      ranks.set(project, r)
    }
    return r
  }
  return (i) => {
    const project = projectOf(i, byId)
    const slug = milestoneOf(i, byId)
    return project && slug ? (of(project).get(slug) ?? Infinity) : Infinity
  }
}

/** A new milestone's slug from its name: its words as a branch's are (titleSlug), `-2`, `-3` while
 *  `taken` has it; `milestone` when the name has no letters or digits. */
export function milestoneSlug(name: string, taken: Set<string>): string {
  const base = titleSlug(name) || "milestone"
  for (let n = 1; ; n++) {
    const it = n === 1 ? base : `${base}-${n}`
    if (!taken.has(it)) return it
  }
}

/** The orders a project's milestones get when `slug` goes after `after` (null: first), as 1, 2,
 *  3…, by slug: those whose order changes, and `slug` itself always (a new milestone is in `ordered`
 *  with no ID yet, and comes back with the order it takes). */
export function reorder(ordered: Milestone[], slug: string, after: string | null): Map<string, number> {
  const rest = ordered.filter((m) => m.slug !== slug)
  const me = ordered.find((m) => m.slug === slug)
  if (!me) return new Map()
  const at = after === null ? 0 : rest.findIndex((m) => m.slug === after) + 1
  const list = [...rest.slice(0, at), me, ...rest.slice(at)]
  const out = new Map<string, number>()
  list.forEach((m, n) => {
    if (m.order !== n + 1 || m === me) out.set(m.slug, n + 1)
  })
  return out
}
