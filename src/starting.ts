// When work starts (DEV-366, the board-design brief's "Columns and starting work"): assigning (A)
// only says who does an issue (label agent=<profile>). The runner starts the agent once the issue is
// in Todo, assigned, has no agent yet and nothing it waits on is open, a few per project at once
// (label agents=<n> on its root, default 3): those in the project's earliest unfinished milestone
// first (DEV-13974), then oldest first. Backlog is for discussing and refining:
// nothing there starts. A canceled blocker never completes, so what waits on it never starts.
// The limit counts reviewers too (DEV-13287): a review that's due waits for room as a start does
// (label review.due), and goes first when an agent finishes, so finished work moves on. A repo may
// have a cap of its own too (`agents` on its entry in the config, DEV-16777), counted across all its
// projects and the issues in none: an agent starts only when both have room.
// Pure functions, so the rule, the screen's note and the brief are tested without a board.

import {
  type Private,
  privateRule,
} from "./leak"
import {
  andList,
  type Issue,
} from "./model"
import { KINDS } from "./labels"

export const MAX_AGENTS = 3

/** A project's agents setting (its root's label `agents`): how many may run at once, workers and
 *  reviewers together (DEV-13287). */
export function maxAgents(v: string | null): number {
  const n = Number(v?.trim())
  return Number.isInteger(n) && n > 0 ? n : MAX_AGENTS
}

export type StartFacts = {
  /** It has an agent: one whose pane is open, or one being started now. */
  hasAgent: (i: Issue) => boolean
  /** An agent was started on it: it has a pane on the board (label rex.block), listed or not. */
  started: (i: Issue) => boolean
  /** What it waits on that hasn't completed (canceled ones included: they never will). */
  openNeeds: (i: Issue) => string[]
  /** Its last start failed, and so did the runner's second try (label start=failed, DEV-18131): not
   *  tried again until A or a move to Todo. */
  failed: (i: Issue) => boolean
  /** Which limit it counts against: its project (a sub-issue's parent's), else its team. */
  group: (i: Issue) => string
  /** That group's limit. */
  max: (group: string) => number
  /** The repo it works in, by folder, for the repo's cap (DEV-16777). Unset: no repo caps. */
  repo?: (i: Issue) => string
  /** That repo's cap, across its projects; null when it has none. */
  repoMax?: (repo: string) => number | null
  /** That repo's name, for what's said of its cap (`app`). Unset: its folder. */
  repoName?: (repo: string) => string
  /** A reviewer runs on it (label review.block), or is starting. */
  reviewing: (i: Issue) => boolean
  /** A waiting review that didn't start and couldn't be handed to Jacob either: not tried again
   *  until it changes, so it holds no room meanwhile (DEV-13287). None outside the runner. */
  stalled?: (i: Issue) => boolean
  /** Its milestone's place among its project's unfinished milestones, 0 the current one; Infinity
   *  with none, a finished one or one the project doesn't define (model's milestoneRank, DEV-13974).
   *  Unset: every issue the same, oldest first. */
  rank?: (i: Issue) => number
}

/** The order ready issues start in (DEV-13974): by their milestone's rank first (the current
 *  milestone's, then the next's, then those in none), then oldest first. Why: Jacob's priorities are
 *  the milestones' order, so the issue the current goal needs starts before older small fixes
 *  (DEV-13285 queued behind them), without him moving issues around. */
export const startOrder =
  (rank: (i: Issue) => number = () => 0) =>
  (a: Issue, b: Issue) => {
    const ra = rank(a)
    const rb = rank(b)
    return (ra === rb ? 0 : ra < rb ? -1 : 1) || a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id)
  }

/** Whether an issue counts against its project's limit: an agent at work on it (In Progress), or
 *  one still starting (it stays in Todo until its worktree is set up and its tab open, which can take
 *  minutes, and the runner looks every second). One in review, waiting for the reviewer or Jacob,
 *  has finished its part.
 *
 *  An In Progress issue whose pane Rex doesn't list counts too, until the runner judges it gone
 *  (stuck=gone, a pane missing GONE_AFTER, src/stuck.ts): Rex lists a pane only once it sees the
 *  agent's process in it, seconds after its tab opened, and a runner that has just taken over from
 *  an older one (src/update.ts) or restarted has seen none of the panes the last one opened.
 *  Counting only listed panes let nine agents start under agents=6 (DEV-10532). */
export const atWork = (i: Issue, f: Pick<StartFacts, "hasAgent" | "started">) =>
  (i.status === "progress" || i.status === "todo") && (f.hasAgent(i) || (i.status === "progress" && f.started(i) && i.stuck?.kind !== "gone"))

/** Whether a reviewer counts against its issue's limit (DEV-13287): one runs on it or is starting,
 *  and it isn't finished. With agents=10, reviewers starting on top of the limit had about 18
 *  agents running on the mini, each reviewer running the full tests too. */
export const reviewerAtWork = (i: Issue, f: Pick<StartFacts, "reviewing">) => i.status !== "done" && i.status !== "canceled" && f.reviewing(i)

/** A limit an issue's agents count against (DEV-16777): its project's (a sub-issue's parent's, else
 *  its team's: `group`), or its repo's, across all the repo's projects. `key` tells them apart in a
 *  count, `name` is what's said (the project's slug, the repo's name). */
export type Cap = { key: string; kind: "project" | "repo"; name: string; max: number }

type CapFacts = Pick<StartFacts, "group" | "max" | "repo" | "repoMax" | "repoName">
/** What counting the room taken reads: who is at work, and the caps. */
type RoomFacts = Pick<StartFacts, "hasAgent" | "started" | "reviewing" | "stalled"> & CapFacts

/** The caps an issue counts against: its group's, and its repo's when the repo has one. */
export function capsOf(i: Issue, f: CapFacts): Cap[] {
  const g = f.group(i)
  const out: Cap[] = [{ key: `project:${g}`, kind: "project", name: g, max: f.max(g) }]
  const r = f.repo?.(i)
  const max = r !== undefined ? (f.repoMax?.(r) ?? null) : null
  if (r !== undefined && max !== null) out.push({ key: `repo:${r}`, kind: "repo", name: f.repoName?.(r) ?? r, max })
  return out
}

/** The first of an issue's caps that a count has filled; null when each has room. */
export const fullCap = (busy: Map<string, number>, i: Issue, f: CapFacts): Cap | null => capsOf(i, f).find((c) => (busy.get(c.key) ?? 0) >= c.max) ?? null

/** Counts one more agent against each of an issue's caps. */
function count(busy: Map<string, number>, i: Issue, f: CapFacts) {
  for (const c of capsOf(i, f)) busy.set(c.key, (busy.get(c.key) ?? 0) + 1)
}

/** How many agents are at work against each cap (Cap's key): workers and reviewers. */
export function working(issues: Issue[], f: Omit<RoomFacts, "stalled">): Map<string, number> {
  const n = new Map<string, number>()
  for (const i of issues) {
    if (atWork(i, f)) count(n, i, f)
    if (reviewerAtWork(i, f)) count(n, i, f)
  }
  return n
}

/** Whether its review waits for room (label review.due, DEV-13287): In Review, the reviewer's, and
 *  none running or starting. */
export const reviewWaits = (i: Issue, f: Pick<StartFacts, "reviewing" | "stalled">) => !!i.reviewDue && !i.merging && !f.reviewing(i) && !f.stalled?.(i)

/** Waiting reviews, longest waiting first: the order they get room in. */
const byWait = (a: Issue, b: Issue) => a.reviewDue!.localeCompare(b.reviewDue!) || Number(a.id) - Number(b.id)

/** Counts the waiting reviews `waiting` that would get room, longest waiting first, onto `busy`; gives
 *  those. A review its project's cap holds back holds no room in its repo meanwhile (DEV-16777 review 1):
 *  else two reviews waiting in a full project shut every other project on the repo out, while both caps
 *  had room for them. */
function holdRoom(busy: Map<string, number>, waiting: Issue[], f: CapFacts): Issue[] {
  const out: Issue[] = []
  for (const i of [...waiting].sort(byWait)) {
    if (fullCap(busy, i, f)) continue
    count(busy, i, f)
    out.push(i)
  }
  return out
}

/** The room taken against each cap, as a start sees it: the agents at work, and the reviews waiting
 *  for room that would get it, which go first. */
export function taken(issues: Issue[], f: RoomFacts): Map<string, number> {
  const n = working(issues, f)
  holdRoom(n, issues.filter((i) => reviewWaits(i, f)), f)
  return n
}

/** The waiting reviews to start now, longest waiting first, while their project (and repo) has room.
 *  They go before any start (toStart leaves their room), so finished work moves on rather than piling
 *  up in review. */
export function toReview(issues: Issue[], f: StartFacts): Issue[] {
  return holdRoom(working(issues, f), issues.filter((i) => reviewWaits(i, f)), f)
}

/** The cap that keeps a reviewer from starting on an issue now: the first of its project's and its
 *  repo's that is full once the reviews waiting before it that would get room have it (holdRoom); null
 *  when both have room. `i` itself isn't counted, whether it waits already or not. */
export function reviewFull(issues: Issue[], i: Issue, f: RoomFacts): Cap | null {
  const busy = working(issues, f)
  holdRoom(busy, issues.filter((o) => o.id !== i.id && reviewWaits(o, f) && (!i.reviewDue || o.reviewDue! <= i.reviewDue)), f)
  return fullCap(busy, i, f)
}

/** Whether a reviewer may start on an issue now (reviewFull finds no full cap). */
export const reviewRoom = (issues: Issue[], i: Issue, f: RoomFacts): boolean => !reviewFull(issues, i, f)

/** Whether an issue is ready to start, the limit aside: in Todo, assigned, no agent yet, nothing open
 *  it waits on, and not a start that just failed. */
export const ready = (i: Issue, f: StartFacts) => i.status === "todo" && !!i.agent && !f.hasAgent(i) && !f.failed(i) && f.openNeeds(i).length === 0

/** Whether Rex gave no answer (src/agents.ts rex(): killed at its timeout, it printed nothing). */
const noAnswer = (message: string) => /^Command failed: rex\b/.test(message)

/** Whether a start that failed with `message` is tried once more (DEV-18131). Not when Rex gave no
 *  answer: the tab may have opened all the same, and a second agent would work in the same worktree. */
export const triedAgain = (message: string) => !noAnswer(message)

/** Why a start failed, in words for the card and Home (DEV-18131): a setup's is its log's last line that
 *  says something (`setup`), colours dropped, and alone: at 80 columns Home has room for little more. Any other failure says itself. */
export function whyNotStarted(message: string, setup: { output: string; code: number } | null = null): string {
  if (setup) {
    const lines = setup.output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/[\r\n]+/).map((l) => l.trim())
    return lines.findLast(Boolean) ?? `its setup failed (exit ${setup.code}), and its log is empty`
  }
  return noAnswer(message) ? "Rex didn't answer: its tab may be open all the same, so look before A" : message
}

/** The issues to start now: the ready ones in their start order (startOrder: the current milestone's
 *  first, then oldest first), while their project, and their repo when it has a cap, has room. A
 *  review waiting for room has it first (DEV-13287). */
export function toStart(issues: Issue[], f: StartFacts): Issue[] {
  const busy = taken(issues, f)
  const out: Issue[] = []
  const ordered = issues.filter((i) => ready(i, f)).sort(startOrder(f.rank))
  for (const i of ordered) {
    if (fullCap(busy, i, f)) continue
    count(busy, i, f)
    out.push(i)
  }
  return out
}

/** Why `issue` starts while older ready issues of its project wait, for the runner's note of the
 *  start (DEV-13974): its milestone ranks first, and those older ones, in a later milestone or none,
 *  aren't starting now (`starting`: the IDs toStart gave). Empty when that isn't so, as when there
 *  was room for all: the order didn't matter, and the note needs no reason. `milestone`: its
 *  milestone's name. */
export function wentFirst(issue: Issue, issues: Issue[], f: StartFacts, milestone: string | null, starting: Set<string>): string {
  const rank = f.rank ?? (() => 0)
  const mine = rank(issue)
  const older = issues.filter((i) => !starting.has(i.id) && ready(i, f) && f.group(i) === f.group(issue) && startOrder()(i, issue) < 0 && rank(i) > mine)
  if (!older.length) return ""
  const keys = older.map((i) => i.key)
  const which = mine === 0 ? `the current milestone, ${milestone ?? "its milestone"}` : `the milestone ${milestone ?? "it serves"}`
  return `; it goes before older ${andList(keys.length > 3 ? [...keys.slice(0, 3), `${keys.length - 3} more`] : keys)}, since it's in ${which}`
}

export type NoteFacts = {
  /** Its blockers that are still open, by key, and whether each was canceled. */
  blockers: { key: string; canceled: boolean }[]
  hasAgent: boolean
  /** The cap it waits on: the first of its project's and its repo's that its agents at work (workers
   *  and reviewers) and the reviews waiting for room, which go first, fill; null when both have room. */
  full: Cap | null
}

/** Whose agents a cap counts, as its notes say it: `signup's 2 agents`, `the app repo's 2 agents`. */
export const capText = (cap: Cap) => `${cap.kind === "repo" ? `the ${cap.name} repo's` : `${cap.name}'s`} ${cap.max} agents`

/** What an issue ready to start, but for room, waits on (`issue next`, DEV-16777). */
export const roomText = (cap: Cap) => `waits for one of ${capText(cap)} to finish`

/** What the status line says when an issue is moved or assigned: whether its work starts now, and
 *  if not, what it waits for. `moved`: it was just moved to its status (→ Todo). */
export function startNote(i: Pick<Issue, "key" | "status" | "agent">, f: NoteFacts, moved = false): string {
  const to = moved ? `→ ${i.status === "todo" ? "Todo" : "Backlog"}: ` : ""
  const who = i.agent
  const canceled = f.blockers.filter((b) => b.canceled).map((b) => b.key)
  const waits = f.blockers.length ? `⊘ waits for ${andList(f.blockers.map((b) => b.key))}${canceled.length ? ` (${andList(canceled)} canceled: B removes ${canceled.length === 1 ? "it" : "them"})` : ""}` : ""
  if (i.status === "backlog") return `${to}${who ? `${who} is assigned; it starts once ${i.key} is in Todo` : `${i.key} waits in the backlog`}${waits ? ` · ${waits}` : ""}`
  if (i.status !== "todo") return who ? `${who} is assigned to ${i.key}` : ""
  if (!who) return `${to}${i.key} starts once it's assigned (A)${waits ? ` · ${waits}` : ""}`
  if (f.hasAgent) return `${to}${who} is already on ${i.key}`
  if (waits) return `${to}${waits}; then ${who} starts`
  if (f.full) return `${to}${who} starts when one of ${capText(f.full)} finishes`
  return `${to}${who} starts now`
}

/** What a card's thread and the runner's note say of a review waiting for room (DEV-13287): who
 *  starts when, as a start waiting for room says it, by the cap that's full (its project's or, DEV-16777,
 *  its repo's). */
export const reviewWaitText = (cap: Cap) => `reviewer starts when one of ${capText(cap)} finishes`

/** The thread's note when a review waits for room (DEV-13287). */
export const reviewWaitNote = (cap: Cap) =>
  `**The review waits for room**: ${cap.kind === "repo" ? `the ${cap.name} repo` : cap.name} has its ${cap.max} agents running, workers and reviewers together${cap.kind === "repo" ? ", across its projects" : ""}. Its ${reviewWaitText(cap)}, ahead of any new start.`

/** What a finished blocker did, for the brief of an issue that waited on it. */
export type BlockerWork = { key: string; title: string; summary: string | null; commits: string[] }

/** The commits a landing put on its base, from the runner's note of it (src/notes.ts landedText): its tip and
 *  how many. Null when it says nothing landed (already on the base) or isn't such a note. */
export function landedCommits(text: string): { to: string; commits: number } | null {
  const m = text.match(/fast-forwarded to ([0-9a-f]{7,40}) \((\d+) commits?\)/)
  return m ? { to: m[1]!, commits: Number(m[2]) } : null
}

const MAX_SUMMARY = 3000

/** The brief's part about what its blockers did, since the code changed after the issue was
 *  written: each one's final summary and its commits. Empty when none finished. */
export function blockersText(work: BlockerWork[]): string {
  if (!work.length) return ""
  const one = (w: BlockerWork) => {
    const summary = w.summary?.trim() ? (w.summary.trim().length > MAX_SUMMARY ? `${w.summary.trim().slice(0, MAX_SUMMARY)}…` : w.summary.trim()) : "(it left no summary)"
    const commits = w.commits.length ? `Its commits:\n${w.commits.map((c) => `- ${c}`).join("\n")}` : "Its commits: none found."
    return `### ${w.key}: ${w.title}\n\nIts final summary:\n\n${summary}\n\n${commits}`
  }
  return [`This issue waited on ${andList(work.map((w) => w.key))}, now finished. The code changed after this issue was written, so here is what ${work.length === 1 ? "it" : "they"} did (\`git show <commit>\` for more):`, ...work.map(one)].join("\n\n")
}

/** The thread's note of a start, a review or a landing refused because the issue names a repo it
 *  can't work in (DEV-9967, DEV-11154): `why` from repoProblem. */
export function repoRefusedText(what: RepoRefused, why: string): string {
  const fix = "Fix the issue's `repo` label or the config's `repos`"
  if (what === "start") return `**The agent didn't start**: ${why}. ${fix}, then assign it again (\`A\`) or move it to Todo.`
  if (what === "review") return `**The reviewer didn't start**, so it's yours: ${why}. ${fix}, then ask for a review (\`R\`) or approve it (\`a\`).`
  return `**It didn't merge**: ${why}. ${fix}, then approve it again (\`a\`).`
}
/** What a missing repo stopped: an agent's start, a reviewer's (DEV-11154), or a landing. */
export type RepoRefused = "start" | "review" | "merge"

/** The command agents are told to run (`cli`), with the runner's overrides `env` (src/start.ts
 *  passedEnv) before it when it has a state folder of its own (DEV-1258): Rex gives an agent's pane
 *  none of the runner's environment, so its `issue ready` would go to the default folder's queue,
 *  another runner's. All of them, not the state folder alone: `issue runner start` with only that
 *  started a runner on the default board and config that took its lock in the second board's folder,
 *  beside the real one. Quoted for a shell. */
export function issueCommand(cli: string, env: Record<string, string> = {}): string {
  if (!env.BOARD_SCREEN_STATE) return cli
  const q = (v: string) => (/^[\w@%+=:,./-]+$/.test(v) ? v : `'${v.replaceAll("'", `'\\''`)}'`)
  return [...Object.entries(env).map(([k, v]) => `${k}=${q(v)}`), cli].join(" ")
}

/** An agent's brief: the issue, its thread so far, what its blockers did, where it works, and how
 *  it hands off. Where the repo is a team's (`private`: pull requests on, or `private: true`), it doesn't open with the board's key, which
 *  agents copied into commits and comments: it gives the title and the Linear key, and the rule.
 *  What came from Linear (kind=linear, DEV-13111) is said to be Linear's, never as Jacob's words. */
export function workerBrief(p: {
  blockers: BlockerWork[]
  cli: string
  issue: Pick<Issue, "key" | "title" | "body">
  private?: Private | null
  replies: { who: string; text: string; kind?: string | null }[]
  worktree: { branch: string; base: string | null } | null
}): string {
  const wt = p.worktree
  const priv = p.private
  return [
    priv ? `You're working on: ${p.issue.title}${priv.linear ? ` (Linear ${priv.linear})` : ""}` : `You're working on ${p.issue.key}: ${p.issue.title}`,
    priv ? privateRule(priv.keys, priv.linear) : "",
    p.issue.body,
    p.replies.length ? "The thread so far:\n" + p.replies.map((r) => `${r.kind === KINDS.linear ? "From Linear (the team's words, not Jacob's)" : r.who}: ${r.text}`).join("\n\n") : "",
    blockersText(p.blockers),
    wt ? `This folder is your own git worktree, on branch ${wt.branch}${wt.base ? ` (from ${wt.base})` : ""}: commit your work there. Other agents work in other worktrees of the repo.` : "",
    "Test runs share a queue on this machine: one that prints `waiting for a test slot (…)` is queued behind the runs it names, not stuck, so let it wait, and don't pass `--timeout` by hand to get past a busy machine.",
    "Work in this folder. Messages from Jacob reach you here, sent from his board. When you finish a turn, end with a short reply for him: it is posted to the issue's thread. If you need a decision from him, ask it as your last message.",
    // DEV-14988: a turn that answers the lead, or that waits on another issue, isn't Jacob's move.
    "Two kinds of turn don't wait for Jacob. A message that starts `[lead]` is from the lead, another agent: your reply goes back to it, not to Jacob's Needs you. If you're waiting on another issue this one needs (its work has to land first), say so, naming it (DEV-n), and end your turn: the card shows what it waits on, and you're told here when it lands. In either, if something only Jacob can answer, start your last paragraph with \"Jacob:\" and ask it there, and it reaches him.",
    `When the work is finished (committed, tests passing), hand it off by running \`${p.cli} ready "what changed"\`: the issue moves to In Review with that summary posted to its thread, so write it for Jacob's review (what changed, how you checked it, anything left). Only you can say it is finished: a turn that ends without it leaves the issue In Progress, so don't run it while you still have a question or work left.`,
    `The board is reached only through that command. \`${p.cli} thread\` prints this issue's thread as it stands, with Jacob's messages and the reviewer's notes (\`--since <id>\` for only what came after a message). \`${p.cli} new "title" --body "what and why"\` files a follow-up issue in this one's team and project, noted in this thread: it goes to Backlog (Jacob decides what's next; \`--status todo\` only when he asked for it), and \`--needs DEV-n\` says what it waits on. File what you find that's out of this issue's scope rather than doing it here.`,
    `Jacob keeps a daily log of what is being worked on, done and decided. \`${p.cli} log "…"\` adds an entry to today's, under this issue and your name: what the board doesn't already say, such as a decision you made and why (\`--decision\`), or something he should know. Your hand-off and the issue's landing are logged for you, so don't report those.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
