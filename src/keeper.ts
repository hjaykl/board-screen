// The project keeper, step 1 (DEV-100; board-design brief: "The project keeper", 2026-12-14): an
// agent that keeps a project's update current. Home's line for a project is its thread's latest reply,
// and nobody wrote one: board-screen's said "First slice works…" for a day and about 120 issues.
//
// The runner (src/runner/keeper.ts) starts the keeper, a profile like the reviewer (the config's
// `keeper`), as a short turn in a tab of its own with no worktree, briefed with the project as the board
// has it. Its final reply is the update: the runner posts it in the project's thread (author=keeper,
// kind=update, keyed by the run) and closes its tab. It writes the update, and on its morning run
// suggestions (DEV-14020), nothing else: it starts no work, moves nothing and edits no issue (agreed
// 2026-12-14). It runs:
//   - after issues of the project land or move to Done (their done.at), once a burst has gone quiet
//     (KEEPER_QUIET without another), or once the oldest landing it hasn't covered is KEEPER_MAX_WAIT
//     old, so a busy stretch that never goes quiet still gets one (DEV-14988), and at most once every
//     KEEPER_EVERY;
//   - when Jacob asks (`u` on a project, `issue keeper <project>`), whenever no keeper is writing;
//   - once each morning, unless nothing changed (DEV-14017, src/keeper-morning.ts). That run also reads
//     the project's backlog and may file suggestions (`issue suggest`) for what is already built, filed
//     twice or overtaken (DEV-14020, src/keeper-backlog.ts); the others write the update and nothing else.
// After KEEPER_TRIES runs in a row that posted nothing, it runs unasked again only once something lands
// after the last of them (DEV-14132); Jacob's `u` still runs it.
// It isn't an issue's agent, so it doesn't count against the project's `agents` limit.
//
// On the project's root: keeper.block (its pane, while it writes) and keeper.opened (when that was
// written), keeper.at (when its last run started: written before its tab opens, so a start that fails
// waits the hour too), keeper.failed (how many runs in a row posted nothing) and keeper.posted (when
// the last run whose update was posted started: a run that posted nothing covers nothing).
// Pure: the rule, the facts and the brief; the runner acts on them. What any short run has (whether it
// still writes, its failures counted) is in src/short-run.ts (DEV-16994).

import {
  countsAs,
  type Issue,
  type Milestone,
  milestoneRank,
  type NeedsYou,
  needsYou,
  type Project,
  projectOf,
  type Reply,
  subIssues,
} from "./model"
import { startOrder } from "./starting"
import {
  backlogBrief,
  type BacklogLook,
} from "./keeper-backlog"
import type { Todo } from "./todos"
import { KINDS } from "./labels"

/** How long after the last landing of a burst the keeper waits, so a burst gets one run. */
export const KEEPER_QUIET = 10 * 60_000
/** How old the oldest landing not yet covered may get before the keeper runs anyway, quiet or not:
 *  during a busy stretch (a landing every few minutes) it waited for quiet and never ran (DEV-14988). */
export const KEEPER_MAX_WAIT = 3600_000
/** The least time between two of a project's runs that weren't asked for. */
export const KEEPER_EVERY = 3600_000
/** How long a run may take before the runner gives up on it and closes its tab: a short turn. */
export const KEEPER_LIMIT = 30 * 60_000
/** How many runs in a row may end without an update before the keeper stops running unasked until
 *  something new lands (DEV-14132): one that always fails (a broken profile, an agent that errors)
 *  ran a real agent turn every hour for ever, since it never moved keeper.posted. */
export const KEEPER_TRIES = 3

/** What the keeper's last update covered up to: when the last run that posted one started (it was
 *  briefed then), else the project's latest reply (an update written by hand, before there was a
 *  keeper). A run that posted nothing (its tab closed, an error, past its time) covers nothing. */
export const keeperSince = (posted: string | null, updateAt: string | null) => posted ?? updateAt

/** Whether a landing at `doneAt` came after `since`. At the same millisecond counts as after: a
 *  landing told twice is harmless, one never told is lost. */
const after = (doneAt: string | null, since: string | null): doneAt is string => doneAt !== null && (since === null || doneAt >= since)

/** Whether a project's keeper should run now, unasked: an issue of the project landed since its last
 *  update was posted, the last landing was KEEPER_QUIET ago (so a burst of landings gets one run) or
 *  the first one not yet covered KEEPER_MAX_WAIT ago (so a burst that never goes quiet gets one), its
 *  last run (or start that failed) was KEEPER_EVERY ago, none is writing now, and, after KEEPER_TRIES
 *  runs in a row that posted nothing, something landed after the last of them. `doneAts`: its
 *  issues' done.at labels; `lastRun`: keeper.at; `posted`: keeper.posted; `failed`: keeper.failed. */
export function keeperDue(o: {
  doneAts: (string | null)[]
  failed: number
  lastRun: string | null
  now: number
  posted: string | null
  running: boolean
  updateAt: string | null
}): boolean {
  if (o.running) return false
  const since = keeperSince(o.posted, o.updateAt)
  const landed = o.doneAts.filter((d) => after(d, since))
  if (!landed.length) return false
  if (o.failed >= KEEPER_TRIES && !landed.some((d) => after(d, o.lastRun))) return false
  const times = landed.map((d) => Date.parse(d))
  if (o.now - Math.max(...times) < KEEPER_QUIET && o.now - Math.min(...times) < KEEPER_MAX_WAIT) return false
  return o.lastRun === null || o.now - Date.parse(o.lastRun) >= KEEPER_EVERY
}

type Line = { key: string; title: string; at?: string }

/** The project as the keeper is briefed with it, counted from its issues (never by the agent):
 *  progress as Home counts it (top-level issues, a parent by its sub-issues), what landed since its
 *  last update, what's in flight and with whom, what waits on Jacob, and what starts next. */
export type KeeperFacts = {
  done: number
  total: number
  since: string | null
  landed: Line[]
  inFlight: (Line & { where: string })[]
  waiting: (Line & { why: string })[]
  todos: Line[]
  next: Line[]
  todo: number
  backlog: number
}

const LIST_MAX = 15

const WHERE: Record<string, string> = { agent: "agent review", you: "your review", pr: "its pull request", handoff: "landing" }
/** What a Needs-you row waits for, as a brief says it: the keeper's, and the lead's (src/lead.ts). */
export const WAITS_FOR: Record<NeedsYou["kind"], string> = {
  answer: "an answer to read",
  leftover: "not cleared up",
  linear: "a change in Linear to answer",
  merged: "whether a merged PR finishes it",
  pr: "its pull request",
  question: "a question in its tab",
  reply: "its agent asked you something",
  review: "your review",
  start: "its agent didn't start",
  stuck: "its agent is stuck",
}

/** Where an issue in flight is, for the keeper's brief. A review that waits for room in its project
 *  (review.due, DEV-13287) has no reviewer at work yet, as its card says (DEV-14988). A parked one
 *  (DEV-17906) is approved and waits for Jacob's O, not his review. */
export function whereOf(i: Issue): string {
  if (i.status === "progress") return "In Progress"
  if (i.parked) return "Parked: approved, its pull request opened when Jacob says (O)" // DEV-17906
  if (i.review === "agent" && i.reviewDue) return "In Review, its reviewer waits for room"
  return `In Review, ${WHERE[i.review ?? "you"] ?? "your review"}`
}

/** What keeperFacts() is told: a field a line, in name order. */
type KeeperFactsOptions = {
  /** The issues whose agent waits at a question in its tab (live, from Rex), so Waiting on you counts
   *  what Home counts. None unless it says. */
  blocked?: Map<string, { msg: string; since: string }>
  /** Every issue on the board. */
  issues: Issue[]
  /** The milestones, which order what's next. None unless it says. */
  milestones?: Milestone[]
  /** What its last update covered (keeperSince). */
  since: string | null
  /** The project's slug. */
  slug: string
  /** Jacob's to-dos, of which the project's open ones go in. None unless it says. */
  todos?: Todo[]
}

/** The facts for a project from every issue on the board. */
export function keeperFacts({ blocked = new Map(), issues, milestones = [], since, slug, todos = [] }: KeeperFactsOptions): KeeperFacts {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const kids = subIssues(issues)
  const isKid = new Set([...kids.values()].flat().map((k) => k.id))
  const all = issues.filter((i) => i.status !== "canceled" && projectOf(i, byId) === slug)
  const top = all.filter((i) => !isKid.has(i.id))
  const line = (i: Issue): Line => ({ key: i.key, title: i.title })
  const landed = all
    .filter((i) => i.status === "done" && after(i.doneAt, since))
    .sort((a, b) => b.doneAt!.localeCompare(a.doneAt!))
    .map((i) => ({ ...line(i), at: i.doneAt! }))
  const todo = all.filter((i) => i.status === "todo")
  return {
    done: top.filter((i) => countsAs(i, kids) === "done").length, // parked work isn't done (DEV-17906)
    total: top.length,
    since,
    landed,
    inFlight: all.filter((i) => i.status === "progress" || i.status === "review").map((i) => ({ ...line(i), where: whereOf(i) })),
    waiting: needsYou(all, blocked).map((n) => ({ ...line(n.issue), why: WAITS_FOR[n.kind] })),
    todos: todos.filter((t) => !t.done && t.project === slug).map((t) => ({ key: t.key, title: t.title })),
    // In the order the runner starts them (DEV-13974): the current milestone's first, then oldest.
    next: todo.filter((i) => !i.blockedBy.length).sort(startOrder(milestoneRank(milestones, issues, todos))).map(line),
    todo: todo.length,
    backlog: all.filter((i) => i.status === "backlog").length,
  }
}

const list = <T extends Line>(xs: T[], say: (x: T) => string) => (xs.length ? [...xs.slice(0, LIST_MAX).map((x) => `  - ${say(x)}`), ...(xs.length > LIST_MAX ? [`  - and ${xs.length - LIST_MAX} more`] : [])].join("\n") : "  - none")

/** The keeper's brief: its job and limits, the project counted from its issues, its thread's last
 *  update and recent replies, and the shape of the update. `cli`: the `issue` command, for reading.
 *  `look`: the morning run's look at the backlog (DEV-14020, src/keeper-backlog.ts), given to that run
 *  only, which may then file suggestions as well; the runs after landings and on `u` write the update
 *  and nothing else. */
export function keeperBrief(o: { project: Project; facts: KeeperFacts; replies: Reply[]; cli: string; look?: BacklogLook }): string {
  const f = o.facts
  const p = o.project
  const last = o.replies.findLast((r) => r.kind === KINDS.update) ?? null
  const recent = o.replies.filter((r) => r !== last).slice(-5)
  const reading = `Reading is fine: \`${o.cli} show DEV-n\` prints an issue's thread with its hand-off, \`${o.cli} list --project ${p.slug} --all\` its issues, and \`git log\` here what landed.`
  const hands = "Don't edit, commit, stash or check out anything in this folder, and start no agent."
  return [
    o.look
      ? `You're the project keeper for ${p.name} (project ${p.slug}), on its morning run. Two jobs: read the backlog for what is already built, filed twice or overtaken, and suggest what to do about it; then write the project's update. The runner posts your final message as it is in the project's thread, and its first line is what Jacob's Home shows for the project.`
      : `You're the project keeper for ${p.name} (project ${p.slug}). Your one job: write the project's update. The runner posts your final message as it is in the project's thread, and its first line is what Jacob's Home shows for the project.`,
    o.look
      ? `Your limits: the update, and suggestions with \`${o.cli} suggest\` (below), nothing else. Don't change the board yourself: no \`issue move\`, \`reply\`, \`new\`, \`edit\`, \`assign\`, \`needs\`, \`cancel\`, \`send\`, \`resurrect\` or \`log\`; a suggestion is how you ask Jacob for one. ${hands} ${reading}`
      : `Your limits: you write the update and nothing else. Don't change the board: no \`issue move\`, \`reply\`, \`new\`, \`edit\`, \`assign\`, \`needs\`, \`cancel\`, \`send\`, \`resurrect\`, \`suggest\` or \`log\`. ${hands} ${reading}`,
    [
      "The project as the board has it now, counted by the runner. Use these numbers and keys as they are; never count or make up your own:",
      `- Progress: ${f.done}/${f.total} done (top-level issues; a parent counts by its sub-issues)`,
      `- Landed since the last update${f.since ? ` (${f.since.slice(0, 16).replace("T", " ")} UTC)` : ""}:\n${list(f.landed, (x) => `${x.key} ${x.title}`)}`,
      `- In flight:\n${list(f.inFlight, (x) => `${x.key} ${x.title} · ${x.where}`)}`,
      `- Waiting on Jacob:\n${list(f.waiting, (x) => `${x.key} ${x.title} · ${x.why}`)}`,
      `- Jacob's open to-dos in this project:\n${list(f.todos, (x) => `${x.key} ${x.title}`)}`,
      `- Todo: ${f.todo}; next to start, in the order the runner starts them (the current milestone's first, then oldest first):\n${list(f.next, (x) => `${x.key} ${x.title}`)}`,
      `- Backlog: ${f.backlog}`,
    ].join("\n"),
    last ? `The last update in the project's thread (${last.at.slice(0, 10)}, by ${last.who}):\n\n${last.text}` : "The project has no update yet.",
    recent.length ? "Lately in the project's thread:\n\n" + recent.map((r) => `${r.who} (${r.at.slice(0, 10)}): ${r.text.slice(0, 600)}`).join("\n\n") : "",
    o.look ? backlogBrief({ look: o.look, slug: p.slug, cli: o.cli }) : "",
    [
      "Write the update in Jacob's plain style: short sentences, plain words, issue keys rather than links, no headings with #, no emoji, no praise or filler. Under 20 lines. Its shape:",
      "",
      "One first line that stands alone on Home: where the project is now, in a sentence (no key, no count).",
      "",
      "**Built**: what landed since the last update, one line each, things that belong together on one line.",
      "**In flight**: what's being worked on or reviewed, and by whom where it matters.",
      "**Next**: what starts next from Todo.",
      "**Waiting on you**: what needs Jacob, by key, his to-dos included. Say \"Nothing.\" under any heading with nothing in it.",
      "",
      "Your final message is the update itself: nothing before or after it.",
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n")
}
