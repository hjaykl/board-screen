// The lead (DEV-135, step 7 of docs/proposals/lead.md): the answer to "what's next?" across every
// project. What is true now, Home shows; what Jacob should do and why takes judgment, and that is this:
// one short turn with a fresh context, weighed against his focus note (src/lead-thread.ts), answered in
// the lead's own thread. It files at most OPEN_MAX open suggestions (`issue suggest`) and changes nothing
// else. It isn't the `[lead]` Claude Code session that messages workers (DEV-14988), and never messages one.
//
// It runs when Jacob asks (`issue lead`) or writes to it in its thread (DEV-149, src/lead-asked.ts: then
// its brief has the thread's last messages and says which are his to answer), one at a time, and isn't an issue's agent, so it counts against
// no project's `agents`. The run's labels are on its thread's root (LEAD_AT and the others).
//
// Pure: the limits, the facts counted from the board, and the brief. src/lead-read.ts reads the board for
// them and src/runner/lead.ts runs it. Most of this step is the brief: it must say what Home doesn't, so it
// is given what Home shows, to leave out, and every number, since it may make up none. Every list cut to a
// cap says how many it left out, and how to list them where an `issue` command does.

import { hasOpenSubs } from "./counted"
import { textStart } from "./keeper-backlog"
import {
  type Said,
  thread,
} from "./lead-asked"
import {
  keeperFacts,
  WAITS_FOR,
  whereOf,
} from "./keeper"
import {
  focusAge,
  type Lead,
} from "./lead-thread"
import {
  dayOf,
  daysBefore,
  dayTitle,
  type EntryKind,
  localTime,
  type LogEntry,
} from "./log"
import {
  ago,
  andList,
  currentMilestone,
  firstLine,
  fromJacob,
  type Issue,
  type Milestone,
  milestoneOf,
  milestoneRows,
  needsYou,
  type Project,
  projectOf,
  type Reply,
  subIssues,
} from "./model"
import {
  needsYouWhat,
  nextRows,
} from "./next"
import { whereThingsStand } from "./stand"
import {
  capsOf,
  fullCap,
  ready,
  type StartFacts,
  startOrder,
  taken,
  working,
} from "./starting"
import {
  dayText,
  OPEN_MAX,
  type Suggestion,
  type World,
} from "./suggestions"
import {
  sortTodos,
  type Todo,
  waitsOnYou,
} from "./todos"

/** How long a run may take before its tab is closed with nothing posted: it reads a few issues. */
export const LEAD_LIMIT = 30 * 60_000
/** After how many runs in a row that posted nothing the runner says it has stopped answering. */
export const LEAD_TRIES = 3
/** How many of its own last answers it is given, so it doesn't say the same again. */
export const ANSWERS = 3
/** The kinds of the log's entries it is given: what Jacob and the agents wrote. Not `done`, which the board says. */
const LOGGED: readonly EntryKind[] = ["decision", "meeting", "note"]
/** How far back what Jacob accepted and dropped goes. */
export const ENDED_DAYS = 14

/** The caps of the brief's lists, for about 6,000 tokens in all (docs/proposals/lead.md): board-screen's
 *  67 backlog titles were about 1,900 on 17 Dec. */
export const BACKLOG_MAX = 100
export const LOG_MAX = 40
export const ENDED_MAX = 25
const LIST_MAX = 20
/** How much of a text the brief holds: a log entry, a suggestion's why, an earlier answer. */
const ENTRY_TEXT = 240
const WHY_TEXT = 160
const ANSWER_TEXT = 1200

const DAY = 86400e3

type Line = { key: string; title: string }
/** Some of a list, and how many were left out. */
type Cut<T> = { lines: T[]; left: number }

/** A project as the lead reads it: its counts, what it is working toward, and what its keeper last said. */
export type LeadProject = {
  backlog: number
  done: number
  inFlight: number
  /** Its current milestone, and how far it is. */
  milestone: { name: string; done: number; total: number; doneWhen: string } | null
  name: string
  slug: string
  todo: number
  total: number
  /** The first line of its latest update, and its age. */
  update: { text: string; age: string } | null
}

/** Room for agents under one cap: how many are at work, the cap, and how many more could start once the
 *  issues about to start by themselves have. */
export type Room = { name: string; kind: "project" | "repo"; working: number; max: number; left: number }

/** What the lead is briefed with, counted from the board. */
export type LeadFacts = {
  answers: { at: string; text: string }[]
  backlog: { project: string | null; lines: (Line & { notes: string[] })[]; left: number }[]
  /** What Jacob accepted and dropped lately, newest first. */
  ended: Cut<{ at: string; by: string; how: "accepted" | "dropped"; line: string; why: string }>
  focus: string | null
  focusAge: string | null
  inFlight: Cut<Line & { project: string | null; where: string }>
  /** The log's notes, meetings and decisions of two days, oldest first; or why it couldn't be read. */
  log: Cut<{ author: string | null; entry: EntryKind; project: string | null; text: string; when: string }> | { unread: string }
  /** How many suggestions of its own are open. */
  mine: number
  needsYou: (Line & { why: string })[]
  /** Home's Next: those it shows, then the open ones it has no room for. */
  next: { hidden: { by: string; key: string; line: string }[]; shown: { by: string; key: string; line: string; why: string }[] }
  now: number
  projects: LeadProject[]
  /** In Todo with nothing in the way. */
  ready: Cut<Line & { how: string; project: string | null }>
  room: Room[]
  /** Where things stand, the line Next shows (src/stand.ts). */
  stand: string
  /** Its thread with Jacob, when he has written in it and the run was asked (DEV-149): the last messages,
   *  his and its own, oldest first, those of his with no answer marked; null otherwise, when its own last
   *  answers (`answers`) are what it said before. */
  talk: { lines: Said[]; left: number } | null
  todos: Cut<Line>
  /** In Todo, waiting on something. */
  waiting: Cut<Line & { on: string[] }>
}

/** What leadFacts() is told: a field a line, in name order. */
export type LeadFactsOptions = {
  /** The run's lead.asked (DEV-149, src/lead-asked.ts): his messages in its thread up to that id are what
   *  it answers, null when there is none. Left out for a morning run, which nobody asked. */
  asked?: string | null
  /** The issues whose agent waits at a question in its tab (live, from Rex). */
  blocked: Map<string, { msg: string; since: string }>
  issues: Issue[]
  /** The lead's thread; null before there is one. */
  lead: Lead | null
  /** The log's entries of today and yesterday, in any order; or why they couldn't be read. */
  log: LogEntry[] | { unread: string }
  milestones: Milestone[]
  now: number
  projects: Project[]
  /** The lead's thread's replies, oldest first. */
  replies: Reply[]
  /** What the start rule reads (src/starting.ts): for what is ready, the room, and where things stand. */
  start: StartFacts
  suggestions: Suggestion[]
  todos: Todo[]
  /** The open issues that wait on a to-do (src/todos.ts todoWaiters). */
  waiters: (todo: string) => Issue[]
  world: Pick<World, "issue" | "keyOf" | "taskState">
}

const cut = <T>(xs: T[], max: number): Cut<T> => ({ lines: xs.slice(0, max), left: Math.max(0, xs.length - max) })

/** The facts, from everything on the board. */
export function leadFacts(o: LeadFactsOptions): LeadFacts {
  const { issues, now, start, world } = o
  const byId = new Map(issues.map((i) => [i.id, i]))
  const kids = subIssues(issues)
  const projectIn = (i: Issue) => projectOf(i, byId)
  const line = (i: Issue): Line => ({ key: i.key, title: i.title })
  const order = startOrder(start.rank)

  const rows = needsYou(issues, o.blocked)
  const next = nextRows(o.suggestions, world)
  const { waited, yours } = sortTodos(o.todos, (id) => o.waiters(id).filter(waitsOnYou))
  // What is Jacob's move, as Home has it (src/ui/use-next.ts).
  const his = new Set([...rows.map((n) => n.issue.id), ...waited.map((w) => w.todo.id), ...next.needsYou.map((x) => x.issue.id)])

  // A parent with open sub-issues and nobody on it isn't work to start: they are (as `issue next` has it).
  const todo = issues.filter((i) => i.status === "todo" && !start.hasAgent(i) && (!!i.agent || !hasOpenSubs(i, kids))).sort(order)
  const open = o.suggestions.filter((s) => !s.ended)
  const ended = o.suggestions
    .filter((s) => (s.ended === "accepted" || s.ended === "dropped") && s.endedAt && now - Date.parse(s.endedAt) < ENDED_DAYS * DAY)
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))

  return {
    answers: o.replies.filter((r) => r.who === "lead").slice(-ANSWERS).map((r) => ({ at: r.at, text: clip(r.text, ANSWER_TEXT) })),
    backlog: backlogOf(issues.filter((i) => i.status === "backlog"), {
      notes: (i) => {
        const milestone = milestoneOf(i, byId)
        const needs = start.openNeeds(i)
        const parent = i.parent ? byId.get(i.parent) : undefined
        return [...(milestone ? [`milestone ${milestone}`] : []), ...(needs.length ? [`waits on ${andList(needs.map(world.keyOf))}`] : []), ...(parent ? [`under ${parent.key}`] : [])]
      },
      order: (a, b) => rankFirst(a, b, start.rank),
      projectIn,
    }),
    ended: cut(ended.map((s) => ({ at: s.endedAt!, by: s.by ?? "?", how: s.ended as "accepted" | "dropped", line: s.line, why: textStart(s.why, WHY_TEXT) })), ENDED_MAX),
    focus: o.lead?.focus ?? null,
    focusAge: focusAge(o.lead, now),
    inFlight: cut(issues.filter((i) => i.status === "progress" || i.status === "review").map((i) => ({ ...line(i), project: projectIn(i), where: whereOf(i) })), LIST_MAX),
    log: "unread" in o.log ? o.log : logOf(o.log, issues, now),
    mine: open.filter((s) => s.by === "lead").length,
    needsYou: [
      ...rows.map((n) => ({ ...line(n.issue), why: WAITS_FOR[n.kind] })),
      ...next.needsYou.map((x) => ({ ...line(x.issue), why: needsYouWhat(x.s, world.keyOf) })),
      ...waited.map((w) => ({ key: w.todo.key, title: w.todo.title, why: `his to-do, which ${andList(w.issues.map((i) => i.key))} ${w.issues.length === 1 ? "waits" : "wait"} on` })),
    ],
    next: {
      shown: next.shown.map((s) => ({ by: s.by ?? "?", key: s.key, line: s.line, why: textStart(s.why, WHY_TEXT) })),
      hidden: open.filter((s) => !next.shown.includes(s) && !next.needsYou.some((x) => x.s === s)).map((s) => ({ by: s.by ?? "?", key: s.key, line: s.line })),
    },
    now,
    projects: o.projects.map((p) => projectFacts(p, o)),
    ready: cut(todo.filter((i) => !start.openNeeds(i).length).map((i) => ({ ...line(i), how: !i.agent ? "nobody on it" : start.failed(i) ? `${i.agent} didn't start` : `${i.agent} starts by itself`, project: projectIn(i) })), LIST_MAX),
    room: roomNow(issues, start),
    stand: whereThingsStand(issues, { ...start, issue: world.issue, keyOf: world.keyOf, yours: (id) => his.has(id) }).text,
    talk: o.asked !== undefined && o.replies.some(fromJacob) ? clipped(thread(o.replies, o.asked)) : null,
    todos: cut(yours.map((t) => ({ key: t.key, title: t.title })), LIST_MAX),
    waiting: cut(todo.filter((i) => start.openNeeds(i).length).map((i) => ({ ...line(i), on: start.openNeeds(i).map(world.keyOf) })), LIST_MAX),
  }
}

function projectFacts(p: Project, o: LeadFactsOptions): LeadProject {
  const f = keeperFacts({ blocked: o.blocked, issues: o.issues, milestones: o.milestones, since: null, slug: p.slug, todos: o.todos })
  const m = currentMilestone(milestoneRows(p.slug, o.milestones, o.issues, o.todos))
  return {
    backlog: f.backlog,
    done: f.done,
    inFlight: f.inFlight.length,
    milestone: m ? { name: m.milestone.name, done: m.done, total: m.total, doneWhen: m.milestone.doneWhen } : null,
    name: p.name,
    slug: p.slug,
    todo: f.todo,
    total: f.total,
    update: p.update ? { text: firstLine(p.update), age: ago(p.updateAt, o.now) } : null,
  }
}

/** The backlog's order in the brief: the current milestone's first, then the next's, then the newest. */
function rankFirst(a: Issue, b: Issue, rank: (i: Issue) => number = () => 0): number {
  const [ra, rb] = [rank(a), rank(b)]
  return ra === rb ? b.createdAt.localeCompare(a.createdAt) || Number(b.id) - Number(a.id) : ra < rb ? -1 : 1
}

/** The backlog by project (those in none last), BACKLOG_MAX in all, a place each in turn, so a long
 *  backlog in one project doesn't leave another's out. */
function backlogOf(backlog: Issue[], o: { notes: (i: Issue) => string[]; order: (a: Issue, b: Issue) => number; projectIn: (i: Issue) => string | null }): LeadFacts["backlog"] {
  const by = new Map<string | null, Issue[]>()
  for (const i of [...backlog].sort(o.order)) by.set(o.projectIn(i), [...(by.get(o.projectIn(i)) ?? []), i])
  const groups = [...by].sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
  const take = new Map(groups.map(([p]) => [p, 0]))
  for (let left = Math.min(BACKLOG_MAX, backlog.length); left > 0; )
    for (const [p, is] of groups) if (left > 0 && take.get(p)! < is.length) take.set(p, take.get(p)! + 1), left--
  return groups.map(([project, is]) => ({ project, lines: is.slice(0, take.get(project)!).map((i) => ({ key: i.key, title: i.title, notes: o.notes(i) })), left: is.length - take.get(project)! }))
}

/** The two days' notes, meetings and decisions, oldest first: the newest LOG_MAX of them. An agent's starts
 *  with its issue's key and title (src/log.ts): the key is enough, and the title took half the room. */
function logOf(entries: LogEntry[], issues: Issue[], now: number): Exclude<LeadFacts["log"], { unread: string }> {
  const today = dayOf(new Date(now))
  const days = new Map([[today, "today"], [daysBefore(today, 1), "yesterday"]])
  const all = entries
    .filter((e) => LOGGED.includes(e.entry) && days.has(dayOf(new Date(e.at))))
    .sort((a, b) => a.at.localeCompare(b.at) || Number(a.id) - Number(b.id))
  const shown = all.slice(-LOG_MAX)
  const titles = new Map(issues.map((i) => [i.key, i.title]))
  const short = (text: string) => {
    const key = text.split(" ", 1)[0]!
    const start = `${key} ${titles.get(key)}: `
    return titles.has(key) && text.startsWith(start) ? `${key}: ${text.slice(start.length)}` : text
  }
  return { lines: shown.map((e) => ({ author: e.author, entry: e.entry, project: e.project, text: textStart(short(e.text), ENTRY_TEXT), when: `${days.get(dayOf(new Date(e.at)))} ${localTime(e.at)}` })), left: all.length - shown.length }
}

/** The room under each cap that open work counts against: what the agents at work, the reviews waiting
 *  for room and the issues about to start by themselves leave, counted as the runner counts it. */
export function roomNow(issues: Issue[], f: StartFacts): Room[] {
  const at = working(issues, f)
  const busy = taken(issues, f)
  for (const i of issues.filter((x) => ready(x, f)).sort(startOrder(f.rank))) if (!fullCap(busy, i, f)) for (const c of capsOf(i, f)) busy.set(c.key, (busy.get(c.key) ?? 0) + 1)
  const caps = new Map(issues.filter((i) => i.status !== "done" && i.status !== "canceled").flatMap((i) => capsOf(i, f)).map((c) => [c.key, c]))
  return [...caps.values()]
    .map((c) => ({ name: c.name, kind: c.kind, working: at.get(c.key) ?? 0, max: c.max, left: Math.max(0, c.max - (busy.get(c.key) ?? 0)) }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

/** A text of several lines, at most `max` characters. */
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text)

/** The thread's messages, each at most ANSWER_TEXT, as its answers are; but his with no answer whole,
 *  which the board holds to 10,000 characters: a pasted argument's question is often at its end (review 1). */
const clipped = (t: { lines: Said[]; left: number }) => ({ ...t, lines: t.lines.map((l) => (l.open ? l : { ...l, text: clip(l.text, ANSWER_TEXT) })) })

// ---- the brief

/** What the lead says, whole, when Home says it all. */
export const NOTHING = "Nothing to add."

/** The lead's brief: its job and limits, the focus note, the board as the runner counts it, what it said
 *  and what came of it, and how to answer. `cli`: the `issue` command. `morning`: the run is the morning
 *  brief (DEV-145, src/lead-morning.ts), nobody asked, and its first line goes on Home. When Jacob wrote
 *  to it (DEV-149), what it said before is its thread with him, and it answers what he wrote. */
export function leadBrief(o: { cli: string; facts: LeadFacts; morning?: boolean }): string {
  const { cli, facts: f } = o
  const may = Math.max(0, OPEN_MAX - f.mine)
  const wrote = !o.morning && !!f.talk?.lines.some((l) => l.open)
  const why = o.morning
    ? `Nobody asked: this is your morning brief, once a day, after the projects' keepers have written their morning updates. Say what changed since yesterday that matters, what to do first today, and why. Your final message is posted as it is in your own thread, and its first line is shown at the top of his Home screen until he opens your thread.`
    : wrote
      ? `He wrote to you in your own thread: what he wrote that you haven't answered is marked below ("answer this"). Answer it. Your final message is posted as it is in that thread, under what he wrote, and he reads it beside his Home screen.`
      : `He asked what's next. Your final message is posted as it is in your own thread, and he reads it beside his Home screen.`
  return [
    `You're the lead of Jacob's board: the one agent that looks across all his projects. ${why}`,
    `Home already shows him what is true: what waits on him, the open suggestions, where things stand. Read that again to him and you've wasted his time. You're there for what takes judgment: which one thing first and why, what can run side by side, and what should wait for a reason the board can't see.`,
    `Your limits: you answer, and you file suggestions with \`${cli} suggest\` (below). Nothing else. Don't change the board yourself (no \`issue move\`, \`assign\`, \`new\`, \`edit\`, \`needs\`, \`cancel\`, \`reply\`, \`send\`, \`focus\` or \`log\`: they're Jacob's), edit no file, start no agent and write to none. You may read more: \`${cli} show DEV-n\` prints an issue with its thread, \`${cli} list --project <slug>\` a project's open issues.`,
    `When he tells you to change something ("start it", "cancel that"), you still don't: you file it as a suggestion, and he says yes to it with \`y\` on his Home screen. That is how he wants it done.`,
    focusText(f),
    boardText(f, cli),
    f.talk ? talkText(f, f.talk) : [
      "What you said before, oldest first. Don't say it again unless something changed; if he didn't act on it, weigh why:",
      f.answers.length ? f.answers.map((a) => `--- ${ago(a.at, f.now)} ago\n${a.text}`).join("\n") : "(nothing yet)",
    ].join("\n"),
    `What he accepted and dropped in the last ${ENDED_DAYS} days, newest first${leftOut(f.ended.left, `${cli} suggestions --ended`)}. Don't suggest a dropped one again, in these words or others, and learn from both what he wants:\n${list(f.ended.lines, (s) => `${s.how} ${dayText(s.at)} (${s.by}'s): ${s.line}${s.why ? ` · ${s.why}` : ""}`)}`,
    thinkText(cli),
    suggestText(cli, f, may),
    answerText(f, o.morning ? "morning" : wrote ? "wrote" : "asked"),
  ].join("\n\n")
}

const list = <T>(xs: T[], say: (x: T) => string) => (xs.length ? xs.map((x) => `- ${say(x)}`).join("\n") : "- none")
/** How many a list left out, and the `issue` command that lists them; null when there is none the lead can
 *  run: his to-dos are listed on the screen, and the log by `log`, which also writes it. */
const leftOut = (n: number, how: string | null) => (!n ? "" : how ? ` (${n} more left out: \`${how}\` lists them)` : ` (${n} more left out)`)
const inProject = (p: string | null) => (p ? ` · ${p}` : "")

function focusText(f: LeadFacts): string {
  if (f.focus) return `**Jacob's focus note**${f.focusAge ? `, set ${f.focusAge} ago` : ""}. Weigh everything against it: what serves it comes first, and what doesn't needs a reason to be named at all.\n\n> ${f.focus.replaceAll("\n", "\n> ")}`
  return "**Jacob has no focus note.** Go by the projects' current milestones, where they have one. If none of your answers below says he has none, say so once, in a few words at the end (`issue focus \"…\"` sets one); if one does, don't mention it."
}

/** The board now: the projects, the room, what Home shows, what is ready, in flight and waiting, the backlog, the log. */
function boardText(f: LeadFacts, cli: string): string {
  const project = (p: LeadProject) =>
    [
      `- ${p.slug} (${p.name}): ${p.done}/${p.total} done, ${p.inFlight} in flight, ${p.todo} in Todo, ${p.backlog} in Backlog`,
      p.milestone ? `  current milestone: ${p.milestone.name}, ${p.milestone.done}/${p.milestone.total}${p.milestone.doneWhen ? `; done when: ${textStart(p.milestone.doneWhen, ENTRY_TEXT)}` : ""}` : "  no milestone",
      ...(p.update ? [`  its keeper, ${p.update.age} ago: ${textStart(p.update.text, ENTRY_TEXT)}`] : []),
    ].join("\n")
  const room = (r: Room) => `${r.kind === "repo" ? `the ${r.name} repo, across its projects` : r.name}: ${r.working} of ${r.max} at work, room for ${r.left} more`
  const shown = (s: { by: string; key: string; line: string; why: string }) => `${s.key} (${s.by}'s): ${s.line}${s.why ? ` · ${s.why}` : ""}`
  const backlog = f.backlog.map((b) => {
    const how = b.project ? `${cli} list --project ${b.project} --status backlog` : `${cli} list --status backlog`
    return `${b.project ?? "in no project"}${leftOut(b.left, how)}:\n${list(b.lines, (i) => [`${i.key} ${i.title}`, ...i.notes].join(" · "))}`
  })
  const log = "unread" in f.log ? `(it couldn't be read: ${f.log.unread})` : list(f.log.lines, (e) => `${e.when} ${e.entry}${[e.project, e.author].some(Boolean) ? ` (${[e.project, e.author].filter(Boolean).join(", ")})` : ""}: ${e.text}`)
  return [
    `**The board now** (${dayTitle(dayOf(new Date(f.now)))}, ${localTime(new Date(f.now).toISOString())}), counted for you. Use these numbers as they are; never count, estimate or make up one.`,
    `Projects:\n${list(f.projects, (p) => project(p).slice(2))}`,
    `Room for agents, once those about to start by themselves have:\n${list(f.room, room)}`,
    [
      "**What Home shows him now.** Never repeat it:",
      `Needs you:\n${list(f.needsYou, (n) => `${n.key} ${n.title} · ${n.why}`)}`,
      `Next:\n${list(f.next.shown, shown)}\n- where things stand: ${f.stand}`,
      ...(f.next.hidden.length ? [`Open, but behind those three:\n${list(f.next.hidden, (s) => `${s.key} (${s.by}'s): ${s.line}`)}`] : []),
      `His to-dos${leftOut(f.todos.left, null)}:\n${list(f.todos.lines, (t) => `${t.key} ${t.title}`)}`,
    ].join("\n\n"),
    `In flight${leftOut(f.inFlight.left, `${cli} list --status progress,review`)}:\n${list(f.inFlight.lines, (i) => `${i.key} ${i.title}${inProject(i.project)} · ${i.where}`)}`,
    `Ready in Todo${leftOut(f.ready.left, `${cli} next`)}:\n${list(f.ready.lines, (i) => `${i.key} ${i.title}${inProject(i.project)} · ${i.how}`)}`,
    `Waiting in Todo, which start by themselves when what they wait on lands${leftOut(f.waiting.left, `${cli} list --status todo`)}:\n${list(f.waiting.lines, (i) => `${i.key} ${i.title} · waits on ${andList(i.on)}`)}`,
    `Backlog, which nothing starts until he says so; a project's current milestone first, then the newest:\n\n${backlog.length ? backlog.join("\n\n") : "- none"}`,
    `His log, today and yesterday (notes, meetings, decisions)${"left" in f.log ? leftOut(f.log.left, null) : ""}:\n${log}`,
  ].join("\n\n")
}

/** Its thread with him (DEV-149): what each said, oldest first, his with no answer marked. */
function talkText(f: LeadFacts, talk: NonNullable<LeadFacts["talk"]>): string {
  const head = `Your thread with him, oldest first${leftOut(talk.left, null)}. What you said, don't say again unless something changed; if he didn't act on it, weigh why:`
  const said = talk.lines.map((l) => `--- ${l.who === "lead" ? "you" : "Jacob"}, ${ago(l.at, f.now)} ago${l.open ? " (answer this)" : ""}\n${l.text}`)
  return [head, ...said].join("\n")
}

function thinkText(cli: string): string {
  return [
    "**How to think about it**",
    "- What moves his focus furthest for the least of his time? What is it all waiting for, and who can unblock it?",
    `- Pick a few candidates from the titles, then read each with \`${cli} show\` before you name it: what it really asks, what it would change, whether it still holds. Six or so, not the whole board.`,
    "- **Side by side:** issues that change different code can run at the same time. That is one suggestion, for at most as many as there is room for, and its why says what keeps them apart.",
    "- **Waiting:** what already waits on what, Home says by itself. Yours is what the board can't see: two issues that would change the same code, one of them ready or in flight. When the second is worth doing next, suggest it behind the first, and say what they share: he says yes now, and it starts when the first lands. When it isn't, leave it out.",
    "- The current work may be the right work: more agents isn't better. Duplicates and old issues are the keepers' to find.",
  ].join("\n")
}

function suggestText(cli: string, f: LeadFacts, may: number): string {
  if (!may) return `**Suggestions:** you have ${f.mine} open, the most you may, so file none now.`
  return [
    `**Suggestions:** what he could say yes to with one key goes in a suggestion, filed before you answer. ${f.mine ? `You have ${f.mine} open, so at most ${may} more.` : `At most ${may}; often one, or none.`}`,
    `- Start several together: \`${cli} suggest move DEV-a todo --and move DEV-b todo --why "…"\``,
    `- Start one behind another: \`${cli} suggest needs DEV-b +DEV-a --and move DEV-b todo --why "…"\``,
    `- Also, when it's plainly what's next: \`assign DEV-n [profile]\`, \`milestone DEV-n <slug>\`, \`cancel DEV-n <reason>\`, \`new "title" --project <slug>\`, \`todo "title"\` (something only Jacob can do).`,
    "- --why is one or two short sentences: why this, and why now. Home shows it under the change, which is written for you, so don't repeat the change.",
    "- If one is refused, read why: correct it, or leave it. Don't file what Needs you or Next has already.",
  ].join("\n")
}

/** How to answer: `morning`, the morning brief; `wrote`, what he wrote in its thread (DEV-149); `asked`, `u`. */
function answerText(f: LeadFacts, run: "morning" | "wrote" | "asked"): string {
  const morning = run === "morning"
  return [
    "**Your answer**",
    "- Your last message is the answer and nothing else, from its first word: no \"here's my answer\", nothing about what you read.",
    morning
      ? "- The first line stands alone, and it is the line on his Home screen, cut to its width: the one thing to do first today, by its key and a few words of what it is, and why, in one short sentence. He may read only that."
      : run === "wrote"
        ? "- The first line stands alone and answers what he wrote, straight: yes or no, or the one thing, and why, in a sentence or two. He may read only that. If he wrote more than once since your last answer, answer all of it together: the newest may change what he asked."
        : "- The first line stands alone: the one thing to do first, by its key and a few words of what it is, and why it comes before the others, in a sentence or two. He may read only that.",
    ...(run === "wrote" ? ["- If he told you to change something, file it as a suggestion first, then say in a few words that it is on his Home screen for his `y`. Never say you did it."] : []),
    ...(morning ? ["- Then what changed since yesterday that matters to what he does today, if anything does: a landing that frees something, a keeper's update that moves the plan, a decision in his log. Not a list of what landed: Home and the keepers say that."] : []),
    "- Then at most three more lines, a sentence or two each, only for what changes what he does: what should wait and for what, a choice only he can make, a risk he can't see from Home. Under 100 words in all: leave out the least useful, don't squeeze it in.",
    "- What you filed shows on Home as its own row with its why. Past the first line, don't list it or explain it again.",
    "- Every number is one printed above. No tally of your own, not even of issues you read (not \"seven issues wait on it\": \"most of the MacBook work waits on it\").",
    "- Write to him, as \"you\". Plain, short sentences, as he writes. No headings, no bullets, no praise, no summary of the board (not even that nothing needs him), nothing about how you worked or what you couldn't check.",
    run === "wrote"
      ? `- He asked you something, so never answer only "${NOTHING}"`
      : `- If Home says it all and you filed nothing, your whole message is exactly: ${NOTHING}${f.focus ? "" : " (Then leave out the focus note too.)"}`,
  ].join("\n")
}
