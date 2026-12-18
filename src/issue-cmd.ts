// Jacob's side of `issue` (DEV-334): what he does on the board, from a shell, for the lead, a Claude
// Code session helping him, or an agent working an issue. Each change goes through the same Actions
// the screen's keys call (src/actions.ts), so `issue move DEV-3 done` is the screen's `>`: its task
// completes and the runner clears up after its agent, where a hand-written label left what waited on
// it blocked. Reading is the Store's and the model's, as the screen reads them.
//   list [--status s,…] [--project p] [--team T] [--waiting] [--all]
//   show DEV-n                 its labels, what it waits on and blocks, its sub-issues, the thread
//   next [--project p]         Todo with nothing open it waits on (a parent with open sub-issues nobody is on aside), in the order the runner starts them,
//                              and which cap one waits on: its project's or its repo's (DEV-16777)
//   new "title" [--body …|-] [--status backlog|todo] [--project p] [--team T] [--parent DEV-n]
//       [--repo r] [--needs DEV-a,DEV-b]
//   edit DEV-n [--title …] [--body …|-] [--project p|none] [--repo r|none] [--parent DEV-n|none]
//       [--linear ENG-482]     --linear ties it to a Linear issue by hand, as an import would (DEV-13111)
//   linear ENG-482|<link>|<branch> [--team T] [--project p] [--parent DEV-n] [--status backlog|todo]
//       [--with-subs] [--yes]  imports one Linear issue (DEV-13111): --yes answers its question (its
//                              import is Done or canceled: a follow-up)
//   move DEV-n <status> [--yes]   --yes answers the screen's question (into Done while it waits, or
//                                 with commits not on main): its needs are dropped
//   needs DEV-n +DEV-a -DEV-b
//   cancel DEV-n [--reason …]
//   answer DEV-n yes|no [--yes]   its question about Linear (DEV-14909), as enter on its Needs-you
//                                 row answers it; a yes to Done asks what a move there asks: --yes
//                                 answers that yes too, dropping what it waits on
//   reply DEV-n "text"|- [--changes]   as Jacob, as writing in its thread does: on to its agent
//   send DEV-n "/command"      one of its agent's own /commands, typed into its pane, never on the
//                              board; words go by reply, which posts them and checks they arrive
//   assign DEV-n [--profile p]
//   pr DEV-n [DEV-m …]         opens parked issues' pull requests (pr.open=manual, DEV-17906), as O does
//   resurrect DEV-n
//   keeper <project>           the project's update, written now by the keeper (DEV-100), as `u` asks
//   lead                       what's next, across every project: the lead's answer, in its own thread (DEV-135)
//   lead "…"|-                 writes to the lead, in its thread: it answers there (DEV-149). From a shell of
//                              his, never an agent's pane
//   lead --brief [--focus "…"] prints the brief it would be given now, with that focus note in place of
//                              his, and runs nothing: how a change to the brief is tried
//   focus ["…"|-]              sets his focus note, which the lead weighs everything against (DEV-135);
//                              with nothing after it, prints it. Set from a shell of his, never an agent's pane
//   cost [--project p] [--since YYYY-MM-DD] [--by day|month]   what agents spent (DEV-16807, src/cost-cmd.ts)
//   milestone new <project> "name" [--done-when "…"] [--target YYYY-MM-DD] [--after <slug>|first]
//   milestone list [--project p]          each project's milestones in order, with their progress
//   milestone edit <slug> [--project p] [--name "…"] [--done-when "…"] [--target date|none] [--after <slug>|first]
//   milestone set DEV-n <slug>|none       (DEV-13974; a to-do of Jacob's too)
//   milestone linear <project>            its Linear project's milestones, without their issues (DEV-16779)
//   suggestions [--project p] [--ended]   the suggestions put to him (DEV-147, src/suggestions.ts), open
//                              ones with what accepting would leave out, or why it can't be done
//   accept DEV-n [--yes]       a suggestion: its changes made, as their keys make them (--yes: as move's)
//   drop DEV-n                 a suggestion: it ends, and its changes aren't suggested again
// From a keeper's pane, or the lead's, only the reading ones run (refusedInPane, DEV-147).
// Every one takes --json. This module never exits or prints: src/issue-main.ts does, so tests run
// it over the fake board (test/issue-cmd.test.ts).

import type {
  Actions,
  Eyes,
  LinearReader,
} from "./actions"
import {
  type Config,
  cwdFor,
  repoProblem,
} from "./config"
import {
  COST_USAGE,
  costCommand,
} from "./cost-cmd"
import { tooLong } from "./field"
import {
  badFocus,
  focusAge,
} from "./lead-thread"
import {
  asKey,
  asStatus,
  parseNeeds,
  parseOptions,
} from "./issue-args"
import {
  andList,
  hisReview,
  inOrder,
  type Issue,
  type Milestone,
  milestoneKey,
  milestoneRank,
  type MilestoneRow,
  milestoneText,
  type NeedsYou,
  needsYou,
  NO_MILESTONE,
  passes,
  projectOf,
  repoOf,
  type Status,
  subIssues,
} from "./model"
import type { Store } from "./store"
import {
  dayText,
  inShowOrder,
  judge,
  type Suggestion,
  type Who,
  worldOf,
} from "./suggestions"
import { threadMarkdown } from "./thread"
import {
  needsYouWhat,
  nextRows,
} from "./next"
import { linearNotSetUp } from "./linear-import"
import {
  sortTodos,
  todoWaiters,
  waitsOnYou,
} from "./todos"
import { hasOpenSubs } from "./counted"
import {
  roomText,
  startOrder,
} from "./starting"
import { linearQuestion } from "./linear-look"
import {
  LINEAR,
  MILESTONE,
  REPO,
  REVIEW_BLOCK,
  REX_BLOCK,
  STATUS,
} from "./labels"

/** Jacob's commands, beside the agents' own (ready, thread, follow-up, runner) and `new`, which is the
 *  agent's when it's run in an agent's worktree or pane (src/issue-main.ts). One a line, in name order. */
export const JACOB_COMMANDS = [
  "accept",
  "answer",
  "assign",
  "cancel",
  "cost",
  "drop",
  "edit",
  "focus",
  "keeper",
  "lead",
  "linear",
  "list",
  "milestone",
  "move",
  "needs",
  "new",
  "next",
  "pr",
  "reply",
  "resurrect",
  "send",
  "show",
  "suggestions",
] as const
export type JacobCommand = (typeof JACOB_COMMANDS)[number]
export const isJacobCommand = (c: string | undefined): c is JacobCommand => (JACOB_COMMANDS as readonly string[]).includes(c ?? "")

/** Commands that ask Rex which agents run before they act (Eyes, src/actions.ts). */
export const NEEDS_PANES: readonly JacobCommand[] = [
  "accept",
  "answer",
  "assign",
  "lead",
  "move",
  "next",
  "reply",
  "resurrect",
  "send",
]

/** Jacob's commands that only read the board: all a keeper's pane, or the lead's, may run of his
 *  (DEV-147). Beside them, `milestone list`, `focus` with nothing to set and `lead --brief`. One a line,
 *  in name order. */
export const READING: readonly JacobCommand[] = [
  "list",
  "next",
  "show",
  "suggestions",
]

/** What `focus` and `lead` were typed with, for the command and for `reads`. One reading of it for both: when
 *  the guard had its own, a note starting with `--` was an option to it and a note to the command, so the
 *  lead's pane could set the focus note (DEV-135 review 1). */
const focusOptions = (args: string[]) => parseOptions(args, [])
const leadOptions = (args: string[]) => parseOptions(args, ["focus"], ["brief"])

/** Whether a command, as typed, only reads the board. What can't be read as typed isn't said to. */
function reads(cmd: JacobCommand, typed: string[]): boolean {
  const args = typed.filter((a) => a !== "--json") // as src/issue-main.ts gives them to the command
  if (cmd === "milestone") return args[0] === "list"
  if (cmd === "focus" || cmd === "lead") {
    const o = cmd === "focus" ? focusOptions(args) : leadOptions(args)
    return typeof o !== "string" && (cmd === "focus" ? !o.words.length : o.on.has("brief"))
  }
  return READING.includes(cmd)
}

/** Why one of Jacob's commands is refused from `who`'s pane (a project's keeper, or the lead: see
 *  src/suggestions.ts suggesterPanes), or null: there only reading runs, and a change is a suggestion
 *  for him to accept (DEV-147). It stops a mistake, not an agent set on getting round it: these agents
 *  run as Jacob on his machine, and one could run the board's own tools with his credentials. */
export function refusedInPane(cmd: JacobCommand, args: string[], who: Who | null): string | null {
  if (!who || reads(cmd, args)) return null
  const you = who.by === "keeper" ? `${who.project}'s keeper` : `the ${who.by}`
  return `you're ${you}: \`issue ${cmd}\` is Jacob's, and from here only reading runs (${READING.join(", ")}, milestone list). To change something, \`issue suggest\` it, for him to accept or drop`
}

/** Whether this command lists the agents' panes first: NEEDS_PANES, `list --waiting`, whose questions
 *  waiting in a tab only Rex knows, and setting the focus note, which no agent's pane may. */
export const needsPanes = (cmd: JacobCommand, args: string[]) => NEEDS_PANES.includes(cmd) || (cmd === "list" && args.includes("--waiting")) || (cmd === "focus" && !reads(cmd, args))

export type Ctx = {
  store: Store
  actions: Actions
  /** The Actions' Eyes: whether an agent runs, what starting it waits for. */
  eyes: Eyes
  config: Pick<Config, "teams" | "profiles" | "defaultProfile" | "repos" | "cwd" | "linear"> & Partial<Pick<Config, "reviewer" | "keeper">>
  /** Linear, read only (src/linear.ts): made when a command first needs it. */
  linear?: () => LinearReader
  /** What Actions said went wrong (its Eyes' say), in order. */
  said: string[]
  /** Why the agents' panes couldn't be listed, when they couldn't: what depends on whether an agent
   *  runs isn't done blind. */
  noPanes: string | null
  /** The Rex pane this runs in ($REX_BLOCK); unset outside Rex. */
  pane?: string
  /** The lead's brief as it would be now, with a focus note in place of Jacob's when one is given
   *  (src/lead-read.ts). */
  brief?: (focus?: string) => Promise<string>
  json: boolean
  stdin: () => Promise<string>
}

/** What to print, on stdout when `code` is 0, else on stderr. */
export type Result = { out: string; code: number }

/** `issue help`'s lines for them, in the order it shows them, not name order: reading first, and what
 *  belongs together side by side. */
export const USAGE_JACOB = [
  "       issue list [--status todo,review] [--project p] [--milestone slug|none] [--team DEV] [--waiting] [--all]",
  "       issue show DEV-n",
  "       issue next [--project p]",
  '       issue new "title" [--body "text" | -] [--status backlog|todo] [--project p] [--milestone slug] [--team DEV] [--parent DEV-n] [--repo r] [--needs DEV-a,DEV-b]',
  '       issue edit DEV-n [--title "…"] [--body "…" | -] [--project p|none] [--repo r|none] [--parent DEV-n|none] [--linear ENG-482]',
  "       issue linear ENG-482|<Linear link>|<branch> [--team DEV] [--project p] [--parent DEV-n] [--status backlog|todo] [--with-subs] [--yes]",
  "       issue move DEV-n backlog|todo|progress|review|done [--yes]",
  "       issue needs DEV-n +DEV-a -DEV-b",
  '       issue cancel DEV-n [--reason "…"]',
  "       issue answer DEV-n yes|no [--yes]    (its question about Linear)",
  '       issue reply DEV-n "text" [--changes]   (as Jacob; `-` reads stdin)',
  '       issue send DEV-n "/model opus"       (typed into its agent\'s pane, not posted)',
  "       issue assign DEV-n [--profile p]",
  "       issue pr DEV-n [DEV-m …]            (opens parked issues' pull requests: rebased, tested and checked first)",
  "       issue resurrect DEV-n",
  "       issue keeper <project>               (its update, written now by the keeper)",
  '       issue lead ["what you ask" | -] [--brief [--focus "…"]]   (what\'s next, or an answer to what you write, in its thread; --brief only prints what it would be told)',
  '       issue focus ["what you\'re on" | -]   (your focus note, which the lead goes by; alone, prints it)',
  COST_USAGE,
  '       issue milestone new <project> "name" [--done-when "…"] [--target 2026-12-20] [--after <slug>|first]',
  "       issue milestone list [--project p]",
  '       issue milestone edit <slug> [--project p] [--name "…"] [--done-when "…"] [--target date|none] [--after <slug>|first]',
  "       issue milestone set DEV-n <slug>|none",
  "       issue milestone linear <project>",
  "       issue suggestions [--project p] [--ended]   (the changes put to you, open unless --ended)",
  "       issue accept DEV-n [--yes]           (a suggestion: makes its changes; --yes answers what a move to Done asks)",
  "       issue drop DEV-n                     (a suggestion: it isn't suggested again)",
  "       any of these with --json",
].join("\n")

const usage = (why: string): Result => ({ out: `${why}\n${USAGE_JACOB}`, code: 2 })

/** Runs one of Jacob's commands. */
export async function jacob(cmd: JacobCommand, args: string[], c: Ctx): Promise<Result> {
  const done = (text: string, data: Record<string, unknown> = {}): Result => ({ out: c.json ? JSON.stringify({ ok: true, text, ...data }) : text, code: 0 })
  const no = (why: string, data: Record<string, unknown> = {}): Result => ({ out: c.json ? JSON.stringify({ ok: false, error: why, ...data }) : why, code: 1 })
  const find = (k: string): Issue | string => c.store.find(asKey(k)) ?? `no issue ${k} on the board`
  const byId = () => new Map(c.store.issues().map((i) => [i.id, i]))
  const repoName = (i: Issue) => c.store.labelOf(i.id, REPO) ?? repoOf(i, byId())
  const folder = (i: Issue) => cwdFor(c.config, repoName(i))
  // What Actions said, else what to say when it said nothing.
  const said = (or: string) => c.said.join("; ") || or
  const blind = (i: Issue, what: string) => (c.noPanes ? no(`${what}: couldn't tell whether ${i.key}'s agent runs (${c.noPanes})`) : null)
  const text = async (words: string[]) => (words.length === 1 && words[0] === "-" ? await c.stdin() : words.join(" ")).trim()

  /** The one issue a command names first, and the rest of its words. */
  const one = (o: { words: string[] }): [Issue, string[]] | Result => {
    const [k, ...rest] = o.words
    if (!k) return usage(`${cmd} needs an issue, like DEV-12`)
    const i = find(k)
    return typeof i === "string" ? no(i) : [i, rest]
  }

  if (cmd === "list") {
    const o = parseOptions(args, ["status", "project", "team", "milestone"], ["waiting", "all"])
    if (typeof o === "string") return usage(o)
    if (o.words.length) return usage(`list takes options only, not ${o.words[0]}`)
    const milestone = o.opts.milestone ? milestoneFilter(c.store, o.opts.milestone, o.opts.project ?? null) : null
    if (milestone && typeof milestone === "object") return no(milestone.unknown)
    const statuses = o.opts.status?.split(",").filter(Boolean).map((s) => [s, asStatus(s)] as const) ?? []
    const bad = statuses.find(([, s]) => !s)
    if (bad) return usage(`--status takes backlog, todo, progress, review, done or canceled, not ${bad[0]}`)
    const want = new Set(statuses.map(([, s]) => s!))
    const all = c.store.issues()
    const ids = byId()
    const shown0 = all.filter((i) => passes(i, { team: o.opts.team?.toUpperCase() ?? null, project: o.opts.project ?? null, milestone, repo: null, query: "" }, i.parent ? ids.get(i.parent) : null))
    if (o.on.has("waiting")) {
      // Needs you, as Home has it: a Done issue's unread answer and a refused clear-up count too, and
      // an agent stopped at a question in its tab, which only Rex knows (the panes, listed first);
      // then a to-do of Jacob's an issue here waits on (DEV-160), a row each, as its waiting issue.
      const pool = want.size ? shown0.filter((i) => want.has(i.status)) : shown0
      const rows = needsYou(pool, c.eyes.blocked(), c.eyes.dead?.())
      const inPool = new Set(pool.map((i) => i.id))
      // A suggestion to drop a canceled need of an issue in Todo or later is a Needs-you row (DEV-1095).
      const sugs = nextRows(c.store.suggestions(), worldOf(c.store, Object.keys(c.config.profiles))).needsYou.filter((x) => inPool.has(x.issue.id))
      const todos = sortTodos(c.store.todos(), (id) => todoWaiters(c.store, id).filter((i) => waitsOnYou(i) && inPool.has(i.id))).waited
      const unsure = c.noPanes ? `couldn't check for questions in agents' tabs (${c.noPanes})` : null
      const sugJson = sugs.map((x) => ({ ...issueJson(c.store, x.issue), waiting: "suggestion", since: x.s.createdAt, suggestion: { key: x.s.key, line: x.s.line } }))
      const todoJson = todos.map((w) => ({ ...issueJson(c.store, w.issues[0]!), waiting: "todo", since: w.todo.createdAt, todo: { key: w.todo.key, title: w.todo.title, for: w.issues.map((i) => i.key) } }))
      const count = rows.length + sugs.length + todos.length
      if (c.json) return done(`${count} waiting`, { issues: [...rows.map((r) => ({ ...issueJson(c.store, r.issue), waiting: r.kind, since: r.since, ...(r.msg ? { question: r.msg } : {}) })), ...sugJson, ...todoJson], ...(unsure ? { unsure } : {}) })
      const notes = [
        ...rows.map((r) => `← ${WAITING[r.kind]}${r.msg ? `: ${r.msg}` : ""}`),
        ...sugs.map((x) => `← ${needsYouWhat(x.s, (id) => c.store.keyOf(id))}: issue accept ${x.s.key} drops it`),
        ...todos.map((w) => `← your to-do ${w.todo.key}: ${w.todo.title}${w.issues.length > 1 ? ` (and ${andList(w.issues.slice(1).map((i) => i.key))})` : ""}`),
      ]
      const list = count ? table(c.store, [...rows.map((r) => r.issue), ...sugs.map((x) => x.issue), ...todos.map((w) => w.issues[0]!)], notes) : "nothing waits for you"
      return done(unsure ? `${list}\n(${unsure})` : list)
    }
    const shown = want.size ? shown0.filter((i) => want.has(i.status)) : o.on.has("all") ? shown0 : shown0.filter((i) => i.status !== "done" && i.status !== "canceled")
    return c.json ? done(`${shown.length} issues`, { issues: shown.map((i) => issueJson(c.store, i)) }) : done(shown.length ? table(c.store, shown) : "no issues")
  }

  if (cmd === "next") {
    const o = parseOptions(args, ["project", "team"])
    if (typeof o === "string") return usage(o)
    if (o.words.length) return usage(`next takes options only, not ${o.words[0]}`)
    const ids = byId()
    // A parent with open sub-issues and nobody on it isn't work to start: they are (DEV-14023, DEV-16591).
    const kids = subIssues(c.store.issues())
    const next = c.store
      .issues()
      .filter((i) => i.status === "todo" && !c.store.labelOf(i.id, REX_BLOCK) && !c.store.openNeeds(i.id).length && (!!i.agent || !hasOpenSubs(i, kids)))
      .filter((i) => passes(i, { team: o.opts.team?.toUpperCase() ?? null, project: o.opts.project ?? null, repo: null, query: "" }, i.parent ? ids.get(i.parent) : null))
      .sort(startOrder(milestoneRank(c.store.milestones(), c.store.issues(), c.store.todos()))) // the runner's order (src/starting.ts)
    // Which cap each assigned one waits on, its project's or its repo's (DEV-16777): none when it starts.
    const full = new Map(next.map((i) => [i.id, i.agent ? c.eyes.fullFor(i) : null]))
    const why = (i: Issue) => (!i.agent ? "unassigned" : full.get(i.id) ? roomText(full.get(i.id)!) : "")
    if (c.json) return done(`${next.length} ready`, { issues: next.map((i) => ({ ...issueJson(c.store, i), ...(full.get(i.id) ? { waitsFor: { cap: full.get(i.id)!.kind, name: full.get(i.id)!.name, max: full.get(i.id)!.max } } : {}) })) })
    return done(next.length ? table(c.store, next, next.map(why)) : "nothing in Todo is ready")
  }

  if (cmd === "show") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i] = got
    let replies
    try {
      replies = await c.store.thread(i.id)
    } catch (err) {
      return no(`couldn't read ${i.key}'s thread: ${(err as Error).message}`)
    }
    const labels = c.store.labelsOf(i.id)
    if (c.json) return done(i.key, { issue: { ...issueJson(c.store, i), body: i.body, labels }, thread: replies.map((r) => ({ id: r.id, who: r.who, kind: r.kind, at: r.at, text: r.text })) })
    return done(threadMarkdown(i, replies, undefined, facts(c.store, i)))
  }

  if (cmd === "new") {
    const o = parseOptions(args, ["body", "status", "project", "team", "parent", "repo", "needs", "milestone"])
    if (typeof o === "string") return usage(o)
    const title = o.words.join(" ").replace(/\s+/g, " ").trim()
    if (!title) return usage("new needs a title")
    const body = o.opts.body === "-" ? (await c.stdin()).trim() : o.opts.body?.trim()
    const status = asStatus(o.opts.status ?? "backlog")
    if (status !== "backlog" && status !== "todo") return usage(`--status is backlog or todo, not ${o.opts.status}`)
    const team = o.opts.team ? c.config.teams.find((t) => t.key === o.opts.team!.toUpperCase()) : c.config.teams[0]
    if (!team) return no(`no team ${o.opts.team}: the config has ${andList(c.config.teams.map((t) => t.key))}`)
    const project = o.opts.project ? knownProject(c.store, o.opts.project) : null
    if (typeof project === "object" && project) return no(project.unknown)
    let parent: Issue | null = null
    if (o.opts.parent) {
      const p = find(o.opts.parent)
      if (typeof p === "string") return no(p)
      parent = p
    }
    if (o.opts.repo) {
      const why = repoProblem(c.config, o.opts.repo)
      if (why) return no(why)
    }
    const needs: string[] = []
    for (const k of o.opts.needs?.split(/[,\s]+/).filter(Boolean) ?? []) {
      const n = find(k)
      if (typeof n === "string") return no(n)
      if (n.status === "canceled") return no(`not created: ${n.key} is canceled, so it would never complete`)
      needs.push(n.id)
    }
    const whole = body ? `${title}\n\n${body}` : title
    const long = tooLong(whole, "an issue's text")
    if (long) return no(`not created: ${long}`)
    // A milestone is its project's: the one given, else the parent's.
    const slug = o.opts.milestone?.trim()
    if (slug) {
      const where = project || (parent ? projectOf(parent, byId()) : null)
      if (!where) return no("not created: a milestone is a project's, so --milestone needs --project (or a --parent in one)")
      const all = inOrder(c.store.milestones(), where)
      if (!all.some((m) => m.slug === slug)) return no(`not created: ${where} has no milestone ${slug}${all.length ? `: it has ${andList(all.map((m) => m.slug))}` : ""}`)
    }
    const labels: Record<string, string> = {
      ...(slug ? { [MILESTONE]: slug } : {}),
      ...(project ? { project } : {}),
      ...(o.opts.repo ? { [REPO]: o.opts.repo } : {}),
      [STATUS]: status,
    }
    let made: Issue
    try {
      made = await c.actions.create(whole, { team, labels, parent, needs })
    } catch (err) {
      return no(`not created: ${(err as Error).message}`)
    }
    const where = [made.status === "backlog" ? "Backlog" : "Todo", ...(made.project ? [`project ${made.project}`] : []), ...(made.milestone ? [`milestone ${made.milestone}`] : []), ...(parent ? [`a sub-issue of ${parent.key}`] : []), ...(needs.length ? [`waits on ${andList(needs.map((n) => c.store.keyOf(n)))}`] : [])]
    return done(`made ${made.key}: ${made.title} (${where.join(", ")})`, { issue: issueJson(c.store, made) })
  }

  if (cmd === "edit") {
    const o = parseOptions(args, ["title", "body", "project", "repo", "parent", "linear"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    if (rest.length) return usage(`edit takes options after the issue, not ${rest[0]}`)
    const none = (v: string | undefined) => (v === undefined ? undefined : /^(none|-)$/i.test(v.trim()) ? null : v.trim())
    const project = none(o.opts.project)
    if (project) {
      const p = knownProject(c.store, project)
      if (typeof p === "object" && p) return no(p.unknown)
    }
    const repo = none(o.opts.repo)
    if (repo) {
      const why = repoProblem(c.config, repo)
      if (why) return no(why)
    }
    let parent: Issue | null | undefined = undefined
    const pk = none(o.opts.parent)
    if (pk === null) parent = null
    else if (pk) {
      const p = find(pk)
      if (typeof p === "string") return no(p)
      parent = p
    }
    const linear = o.opts.linear?.trim()
    if (linear !== undefined && !linear) return no("--linear needs a Linear issue's key or link")
    const body = o.opts.body === "-" ? await c.stdin() : o.opts.body
    if (o.opts.title !== undefined || body !== undefined) {
      const long = tooLong(`${o.opts.title ?? i.title}\n\n${body ?? i.body}`, "an issue's text")
      if (long) return no(`not changed: ${long}`)
    }
    const changes = { ...(o.opts.title !== undefined ? { title: o.opts.title } : {}), ...(body !== undefined ? { body } : {}), ...(project !== undefined ? { project } : {}), ...(repo !== undefined ? { repo } : {}), ...(parent !== undefined ? { parent } : {}) }
    const edited = Object.keys(changes).length || !linear ? await c.actions.edit(i, changes) : null
    if (edited && "refused" in edited) return no(edited.refused)
    if (!linear) return done(edited!.text)
    const tied = await c.actions.linkLinear(c.store.find(i.id) ?? i, linear, c.config.linear && c.linear ? c.linear() : null)
    if ("refused" in tied) return no(edited ? `${edited.text}; but ${tied.refused}` : tied.refused)
    return done(edited ? `${edited.text}\n${tied.text}` : tied.text)
  }

  if (cmd === "move") {
    const o = parseOptions(args, [], ["yes"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    if (rest.length !== 1) return usage("move takes an issue and where to: backlog, todo, progress, review or done")
    const to = asStatus(rest[0]!)
    if (!to) return usage(`move goes to backlog, todo, progress, review or done, not ${rest[0]}`)
    if (to === "canceled") return usage(`to cancel ${i.key}, \`issue cancel ${i.key}\``)
    if (to === i.status) return done(`${i.key} is already in ${STATUS_NAME[to]}`)
    const b = blind(i, `${i.key} didn't move`)
    if (b) return b
    const q = await c.actions.beforeMove(i, to, folder(i), repoProblem(c.config, repoName(i)))
    if (q && "refused" in q) return no(q.refused)
    if (q && !o.on.has("yes")) return no(`${q.question} (--yes moves it all the same${q.drop.length ? ", dropping what it waits on" : ""})`, { question: q.question })
    const moved = await c.actions.move(i, to, folder(i), q?.drop ?? [])
    if (!moved) return no(said(`${i.key} didn't move`))
    const after = to === "done" ? "; the runner completes its task and clears up after its agent" : to === "todo" || to === "backlog" ? `\n${c.eyes.startNote({ ...i, status: to }, true)}` : ""
    return done(`moved ${i.key} to ${STATUS_NAME[to]}${after}${c.said.length ? ` (${said("")})` : ""}`)
  }

  if (cmd === "needs") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    const n = parseNeeds(rest)
    if (typeof n === "string") return usage(n)
    const ids = (keys: string[]): string[] | string => {
      const out: string[] = []
      for (const k of keys) {
        const f = find(k)
        if (typeof f === "string") return f
        out.push(f.id)
      }
      return out
    }
    const add = ids(n.add)
    const remove = ids(n.remove)
    if (typeof add === "string") return no(add)
    if (typeof remove === "string") return no(remove)
    const r = await c.actions.changeNeeds(i, add, remove)
    return "refused" in r ? no(r.refused) : done(r.text)
  }

  if (cmd === "cancel") {
    const o = parseOptions(args, ["reason"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    if (rest.length) return usage(`cancel takes --reason "…", not ${rest[0]}`)
    const r = await c.actions.cancel(i, o.opts.reason?.trim() || "canceled")
    return "refused" in r ? no(r.refused) : done(r.text)
  }

  if (cmd === "answer") {
    const o = parseOptions(args, [], ["yes"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    const asked = i.linearAsk ? linearQuestion(i.linearAsk.kind, c.store.labelOf(i.id, LINEAR) ?? "its Linear issue", i.key) : null
    const yes = rest.length === 1 ? { yes: true, no: false }[rest[0]!.toLowerCase()] : undefined
    if (!asked) return no(`${i.key} has no question about Linear`)
    if (yes === undefined) return usage(`${asked} Answer yes or no: issue answer ${i.key} yes|no`)
    // A yes to Done moves it, which touches its agent, as `move` does: not blind to the panes.
    const b = yes && i.linearAsk?.kind === "done" ? blind(i, `${i.key} isn't Done: the question stays`) : null
    if (b) return b
    const noRepo = repoProblem(c.config, repoName(i))
    let r = await c.actions.answerLinear(i, yes, folder(i), undefined, noRepo)
    if ("question" in r) {
      if (!o.on.has("yes")) return no(`${r.question} (--yes moves it all the same${r.drop.length ? ", dropping what it waits on" : ""})`, { question: r.question })
      r = await c.actions.answerLinear(i, true, folder(i), r.drop, noRepo)
    }
    if ("question" in r) return no(r.question) // never: with a drop given, it asks nothing
    if ("refused" in r) return no(c.said.length ? `${r.refused} (${said("")})` : r.refused)
    return done(`answered "${asked}" ${yes ? "yes" : "no"}: ${r.text}${c.said.length ? ` (${said("")})` : ""}`)
  }

  if (cmd === "reply") {
    const o = parseOptions(args, [], ["changes"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    const words = await text(rest)
    if (!words) return usage('reply needs what to say: issue reply DEV-n "text" (or - to read it from stdin)')
    const long = tooLong(words)
    if (long) return no(`not posted: ${long}`)
    const b = blind(i, "nothing was posted")
    if (b) return b
    const changes = o.on.has("changes")
    if (changes && !hisReview(i)) return no(`${i.key} isn't in your review, so there are no changes to ask for: reply without --changes`)
    const r = changes ? await c.actions.requestChanges(i, words, folder(i)) : await c.actions.message(i, words, folder(i))
    if (r !== null && typeof r === "object") return no(`not posted to ${i.key}: ${r.refused}`)
    const agent = i.agent ?? "its agent"
    const what =
      r === "sent" ? `posted to ${i.key}'s thread and sent to ${agent}`
      : r === "resurrected" ? `posted to ${i.key}'s thread; bringing back ${agent} with it (it stays ${i.parked ? "parked" : "Done"})`
      : r === "stopped" ? `posted to ${i.key}'s thread, but ${agent}'s tab is closed: ${c.eyes.choice(i).resurrect ? `\`issue resurrect ${i.key}\` resumes its conversation, told this; ` : ""}\`issue assign ${i.key}\` starts a new one`
      : `posted to ${i.key}'s thread`
    const back = changes && c.store.labelOf(i.id, STATUS) === "progress" ? "; it's back In Progress" : ""
    return done(`${what}${back}${c.said.length ? ` (${said("")})` : ""}`, { result: r ?? "posted" })
  }

  if (cmd === "send") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    const words = await text(rest)
    if (!words) return usage('send needs what to type: issue send DEV-n "/model opus"')
    // The runner types a /command in unchecked and opens no turn (src/runner/messages.ts): fine for
    // the agent's own commands, wrong for words, which the screen always posts and checks arrived.
    if (!words.startsWith("/")) return usage(`send types one of the agent's own /commands into its pane; to write to ${i.key}'s agent, \`issue reply ${i.key} "…"\` (posted, and checked to arrive)`)
    const b = blind(i, "nothing was sent")
    if (b) return b
    return (await c.actions.command(i, words)) ? done(`sent to ${i.key}'s ${i.agent ?? "agent"}: ${words}`) : no(said(`nothing was sent to ${i.key}`))
  }

  // O on a parked issue (DEV-17906), several at once: each is queued, or said why not.
  if (cmd === "pr") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    if (!o.words.length) return usage("pr needs a parked issue, like DEV-12 (several, each after the last)")
    const issues: Issue[] = []
    for (const k of o.words) {
      const i = find(k)
      if (typeof i === "string") return no(i)
      issues.push(i)
    }
    const n = c.actions.openPrs(issues, folder)
    const keys = (xs: Issue[]) => andList(xs.map((i) => i.key))
    if (!n) return no(said(`no pull request is opened for ${keys(issues)}`))
    const sent = issues.filter((i) => i.parked && !i.parkedOpen && !i.merging)
    return done(`opening the pull request of ${keys(sent)}: its agent writes the description, then it's rebased onto the latest main, tested and checked first${c.said.length ? `; ${c.said.join("; ")}` : ""}`, { opening: sent.map((i) => i.key) })
  }

  if (cmd === "assign") {
    const o = parseOptions(args, ["profile"])
    if (typeof o === "string") return usage(o)
    const got = one(o)
    if (!Array.isArray(got)) return got
    const [i, rest] = got
    const profile = o.opts.profile ?? rest[0] ?? c.config.defaultProfile
    if (!c.config.profiles[profile]) return no(`no profile ${profile}: the config has ${andList(Object.keys(c.config.profiles))}`)
    const b = blind(i, `${profile} isn't assigned`)
    if (b) return b
    const why = repoProblem(c.config, repoName(i))
    const r = await c.actions.assign(i, profile, folder(i))
    if (r === null) return no(said(`${profile} isn't assigned to ${i.key}`))
    return done(why && i.status !== "done" && i.status !== "canceled" ? `assigned ${profile}, but ${i.key} won't start: ${why}` : r)
  }

  if (cmd === "linear") {
    const o = parseOptions(args, ["team", "project", "parent", "status"], ["with-subs", "yes"])
    if (typeof o === "string") return usage(o)
    if (o.words.length !== 1) return usage("linear takes one Linear issue: its key (ENG-482), its link, or its branch's name")
    const unset = linearUnset(c)
    if (unset) return no(unset)
    const status = asStatus(o.opts.status ?? "backlog")
    if (status !== "backlog" && status !== "todo") return usage(`--status is backlog or todo, not ${o.opts.status}`)
    if (o.opts.team && !c.config.teams.some((t) => t.key === o.opts.team!.toUpperCase())) return no(`no team ${o.opts.team}: the config has ${andList(c.config.teams.map((t) => t.key))}`)
    const project = o.opts.project ? knownProject(c.store, o.opts.project) : null
    if (typeof project === "object" && project) return no(project.unknown)
    let parent: Issue | undefined
    if (o.opts.parent) {
      const p = find(o.opts.parent)
      if (typeof p === "string") return no(p)
      parent = p
    }
    const r = await c.actions.importLinear(o.words[0]!, {
      linear: c.linear!(),
      config: c.config,
      status,
      ...(o.opts.team ? { team: o.opts.team } : {}),
      ...(project ? { project } : {}),
      ...(parent ? { parent } : {}),
      withSubs: o.on.has("with-subs"),
      yes: o.on.has("yes"),
    })
    if ("refused" in r) return no(r.refused)
    if ("question" in r) return no(`${r.question} (--yes makes it)`, { question: r.question })
    return done(r.text, { issue: issueJson(c.store, r.issue), made: r.made })
  }

  if (cmd === "keeper") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    if (o.words.length !== 1) return usage(`keeper takes a project: ${andList(c.store.projects().map((p) => p.slug)) || "the board has none"}`)
    const r = c.actions.keeper(o.words[0]!)
    return "refused" in r ? no(r.refused) : done(r.text)
  }
  if (cmd === "focus") return focus(args, c, done, no)
  if (cmd === "lead") {
    const o = leadOptions(args)
    if (typeof o === "string") return usage(o)
    if (o.words.length && (o.on.has("brief") || o.opts.focus !== undefined)) return usage("a message to the lead goes alone: --brief and --focus print what it would be told, and post nothing")
    if (o.words.length) {
      const agent = agentPane(c, "writing to the lead is Jacob's: no agent does", "He writes from a shell of his own")
      if (agent) return no(agent)
      const r = await c.actions.writeLead(o.words.length === 1 && o.words[0] === "-" ? await c.stdin() : o.words.join(" "))
      return "refused" in r ? no(r.refused) : done(r.text)
    }
    if (o.on.has("brief")) {
      if (!c.brief) return no("the lead's brief can't be read from here")
      const bad = o.opts.focus !== undefined ? badFocus(o.opts.focus) : null
      return bad ? no(bad) : done(await c.brief(o.opts.focus?.trim()))
    }
    if (o.opts.focus !== undefined) return usage("--focus goes with --brief (issue focus \"…\" sets your note)")
    const r = c.actions.lead()
    return "refused" in r ? no(r.refused) : done(r.text)
  }
  if (cmd === "milestone") return milestone(args, c, done, no)
  if (cmd === "suggestions" || cmd === "accept" || cmd === "drop") return suggestions(cmd, args, c, done, no)
  if (cmd === "cost") {
    const r = costCommand(args, c.store, c.config, c.json)
    return r.usage ? usage(r.out) : { out: r.out, code: r.code }
  }

  // resurrect
  const o = parseOptions(args, [])
  if (typeof o === "string") return usage(o)
  const got = one(o)
  if (!Array.isArray(got)) return got
  const [i] = got
  const b = blind(i, "nothing was resurrected")
  if (b) return b
  // The screen brings a running one into view; from a shell that would move Jacob's screen.
  if (c.eyes.running(i)) return done(`${i.key}'s ${i.agent ?? "agent"} is running already`)
  return c.actions.resurrect(i, folder(i)) === "queued" ? done(`resurrecting ${i.key}'s ${i.agent ?? "agent"}`) : no(said(`${i.key}'s agent can't be resurrected`))
}

/** `issue milestone new|list|edit|set|linear` (DEV-13974): Jacob's milestones, goals inside a project;
 *  `linear` brings its Linear project's (DEV-16779). */
async function milestone(args: string[], c: Ctx, done: (text: string, data?: Record<string, unknown>) => Result, no: (why: string, data?: Record<string, unknown>) => Result): Promise<Result> {
  const [sub, ...rest] = args.filter((a) => a !== "--json")
  const after = (v: string | undefined) => (v === undefined ? undefined : /^(first|none|-)$/i.test(v.trim()) ? null : v.trim())

  if (sub === "new") {
    const o = parseOptions(rest, ["done-when", "target", "after"])
    if (typeof o === "string") return usage(o)
    const [project, ...words] = o.words
    const name = words.join(" ").trim()
    if (!project || !name) return usage('milestone new needs a project and a name: issue milestone new board-screen "Work laptop"')
    const r = await c.actions.newMilestone(project, name, { doneWhen: o.opts["done-when"], target: o.opts.target ?? null, after: after(o.opts.after) })
    return "refused" in r ? no(r.refused) : done(r.text, r.milestone ? { milestone: milestoneJson(r.milestone) } : {})
  }

  if (sub === "list") {
    const o = parseOptions(rest, ["project"])
    if (typeof o === "string") return usage(o)
    if (o.words.length) return usage(`milestone list takes --project only, not ${o.words[0]}`)
    const slugs = o.opts.project ? [o.opts.project] : [...new Set([...c.store.projects().map((p) => p.slug), ...c.store.milestones().map((m) => m.project)])].sort()
    if (o.opts.project && !c.store.projectRoot(o.opts.project)) return no(`no project ${o.opts.project} on the board`)
    const lists = slugs.map((p) => ({ project: p, rows: c.actions.milestoneRows(p) })).filter((l) => l.rows.length || o.opts.project)
    if (c.json) return done(`${lists.reduce((n, l) => n + l.rows.length, 0)} milestones`, { projects: lists.map((l) => ({ project: l.project, milestones: l.rows.map(rowJson) })) })
    if (!lists.length) return done("no milestones yet: issue milestone new <project> \"name\"")
    return done(lists.map((l) => [l.project, ...(l.rows.length ? l.rows.map(rowLine) : ["  no milestones yet"])].join("\n")).join("\n\n"))
  }

  if (sub === "edit") {
    const o = parseOptions(rest, ["project", "name", "done-when", "target", "after"])
    if (typeof o === "string") return usage(o)
    if (o.words.length !== 1) return usage("milestone edit takes one milestone, by its slug (issue milestone list shows them)")
    const m = findMilestone(c.store, o.words[0]!, o.opts.project ?? null)
    if (typeof m === "string") return no(m)
    const target = o.opts.target === undefined ? undefined : /^(none|-)$/i.test(o.opts.target.trim()) ? null : o.opts.target
    const r = await c.actions.editMilestone(m, { ...(o.opts.name !== undefined ? { name: o.opts.name } : {}), ...(o.opts["done-when"] !== undefined ? { doneWhen: o.opts["done-when"] } : {}), ...(target !== undefined ? { target } : {}), ...(o.opts.after !== undefined ? { after: after(o.opts.after)! } : {}) })
    return "refused" in r ? no(r.refused) : done(r.text)
  }

  if (sub === "linear") {
    const o = parseOptions(rest, [])
    if (typeof o === "string") return usage(o)
    if (o.words.length !== 1) return usage("milestone linear takes a project, whose Linear project's milestones it brings: issue milestone linear checkout")
    const unset = linearUnset(c)
    if (unset) return no(unset)
    const r = await c.actions.linearMilestones(o.words[0]!, { config: c.config, linear: c.linear!() })
    return "refused" in r ? no(r.refused) : done(r.text)
  }

  if (sub === "set") {
    const o = parseOptions(rest, [])
    if (typeof o === "string") return usage(o)
    const [k, slug, ...more] = o.words
    if (!k || !slug || more.length) return usage("milestone set takes an issue and a milestone's slug, or none: issue milestone set DEV-12 work-laptop")
    const id = asKey(k)
    const item = c.store.find(id) ?? c.store.todos().find((t) => t.key === id || t.id === id) ?? null
    if (!item) return no(`no issue ${k} on the board`)
    const r = await c.actions.setMilestone(item, /^(none|-)$/i.test(slug) ? null : slug)
    return "refused" in r ? no(r.refused) : done(r.text)
  }

  return usage(sub ? `milestone takes new, list, edit, set or linear, not ${sub}` : "milestone takes new, list, edit, set or linear")
}

/** `issue suggestions`, `accept` and `drop` (DEV-147): the suggestions put to Jacob, and his answer to one. */
async function suggestions(cmd: "suggestions" | "accept" | "drop", args: string[], c: Ctx, done: (text: string, data?: Record<string, unknown>) => Result, no: (why: string, data?: Record<string, unknown>) => Result): Promise<Result> {
  const profiles = Object.keys(c.config.profiles)
  if (cmd === "suggestions") {
    const o = parseOptions(args, ["project"], ["ended"])
    if (typeof o === "string") return usage(o)
    if (o.words.length) return usage(`suggestions takes options only, not ${o.words[0]}`)
    const w = worldOf(c.store, profiles)
    const shown = inShowOrder(c.store.suggestions().filter((s) => !!s.ended === o.on.has("ended") && (!o.opts.project || s.project === o.opts.project)))
    const plan = (s: Suggestion) => (s.ended ? null : judge(s, w))
    const note = (s: Suggestion) => {
      if (s.ended) return `${s.ended}${s.endedAt ? ` ${dayText(s.endedAt)}` : ""}`
      const p = plan(s)!
      return p.may === "none" ? `can't be done: ${p.why}` : p.may === "rest" ? `would leave out: ${p.why!.replace(/^left out: /, "")}` : p.may === "done" ? "made already" : ""
    }
    if (c.json) return done(`${shown.length} suggestions`, { suggestions: shown.map((s) => ({ key: s.key, id: s.id, by: s.by, project: s.project, line: s.line, why: s.why, parts: s.parts, together: s.together, ended: s.ended, endedAt: s.endedAt, may: plan(s)?.may ?? null, note: note(s) || null, createdAt: s.createdAt })) })
    if (!shown.length) return done(o.on.has("ended") ? "no suggestion has ended" : "no suggestions are open")
    return done(shown.map((s) => [`${s.key}  ${s.by ?? "?"}  ${s.project ?? "-"}  ${s.line}${note(s) ? `  (${note(s)})` : ""}`, ...(s.why ? [`    ${s.why.split("\n")[0]}`] : [])].join("\n")).join("\n"))
  }
  const o = parseOptions(args, [], cmd === "accept" ? ["yes"] : [])
  if (typeof o === "string") return usage(o)
  if (o.words.length !== 1) return usage(`${cmd} takes one suggestion, like DEV-12 (issue suggestions lists them)`)
  const s = c.store.suggestion(asKey(o.words[0]!))
  if (!s) return no(`no suggestion ${o.words[0]} on the board`)
  if (cmd === "drop") {
    const r = await c.actions.dropSuggestion(s)
    return "refused" in r ? no(r.refused) : done(r.text)
  }
  if (c.noPanes) return no(`${s.key} isn't accepted: couldn't tell whether agents run (${c.noPanes})`)
  const byId = new Map(c.store.issues().map((i) => [i.id, i]))
  const noRepo = (i: Issue) => repoProblem(c.config, c.store.labelOf(i.id, REPO) ?? repoOf(i, byId))
  const r = await c.actions.acceptSuggestion(s, { profiles, noRepo, yes: o.on.has("yes") })
  if ("question" in r) return no(`${r.question} (--yes accepts it all the same, dropping what it waits on)`, { question: r.question })
  if ("refused" in r) return no(r.refused)
  return r.ended ? done(r.text, { ended: true }) : no(r.text, { ended: false })
}

/** `focus`: prints Jacob's focus note, or sets it (DEV-135). Only he writes it: refused in a pane that is
 *  an agent's, by Rex's list of them or by an issue's labels, and when neither can tell. */
async function focus(args: string[], c: Ctx, done: (text: string, data?: Record<string, unknown>) => Result, no: (why: string, data?: Record<string, unknown>) => Result): Promise<Result> {
  const o = focusOptions(args)
  if (typeof o === "string") return usage(o)
  if (!o.words.length) {
    const l = c.store.lead()
    if (!l?.focus) return done('no focus note yet: issue focus "…" sets one', { focus: null, at: null })
    const age = focusAge(l)
    return done(`${l.focus}${age ? `\n(set ${age} ago)` : ""}`, { focus: l.focus, at: l.focusAt })
  }
  const agent = agentPane(c, "the focus note is Jacob's: no agent writes it", "He sets it from a shell of his own")
  if (agent) return no(agent)
  const r = await c.actions.setFocus(o.words.length === 1 && o.words[0] === "-" ? await c.stdin() : o.words.join(" "))
  return "refused" in r ? no(r.refused) : done(r.text)
}

/** Why what only Jacob does (`only`, then where he does it: `his`) is refused here: this is an agent's
 *  pane (one Rex lists as an agent, or an issue's agent's or reviewer's), or whether it is one couldn't be
 *  told; null in a shell of his. */
function agentPane(c: Ctx, only: string, his: string): string | null {
  const { pane } = c
  if (!pane) return null
  if (c.eyes.listed(pane) || c.store.issues().some((i) => [REX_BLOCK, REVIEW_BLOCK].some((l) => c.store.labelOf(i.id, l) === pane))) return `${only}, and this is an agent's pane. ${his}`
  return c.noPanes ? `${only}, and whether this is an agent's pane couldn't be told (${c.noPanes})` : null
}

/** The milestone a slug names: in `project` when given, else the one project that has it. */
function findMilestone(store: Store, slug: string, project: string | null): Milestone | string {
  const all = store.milestones().filter((m) => m.slug === slug && (!project || m.project === project))
  const projects = [...new Set(all.map((m) => m.project))]
  if (!all.length) return `no milestone ${slug}${project ? ` in ${project}` : ""} (issue milestone list shows them)`
  if (projects.length > 1) return `${andList(projects)} each have a milestone ${slug}: say which with --project`
  return inOrder(store.milestones(), projects[0]!).find((m) => m.slug === slug)!
}

/** `list --milestone`: the filter's value for a slug (in --project when given, else the one project
 *  whose milestones or issues have it), or none. */
function milestoneFilter(store: Store, slug: string, project: string | null): string | { unknown: string } {
  if (/^none$/i.test(slug)) return NO_MILESTONE
  const byId = new Map(store.issues().map((i) => [i.id, i]))
  const named = [...store.milestones().filter((m) => m.slug === slug).map((m) => m.project), ...store.issues().filter((i) => i.milestone === slug).map((i) => projectOf(i, byId))]
  const projects = [...new Set(named.filter((p): p is string => !!p && (!project || p === project)))]
  if (!projects.length) return { unknown: `no milestone ${slug}${project ? ` in ${project}` : ""} (issue milestone list shows them)` }
  if (projects.length > 1) return { unknown: `${andList(projects)} each have a milestone ${slug}: say which with --project` }
  return milestoneKey(projects[0]!, slug)
}

/** A milestone as `milestone list` gives it: its sign, name and progress (milestoneText), its slug,
 *  and its target, then what makes it finished. */
function rowLine(r: MilestoneRow): string {
  const tail = [r.milestone.slug, ...(r.current ? ["current"] : []), ...(r.milestone.target ? [`target ${r.milestone.target}`] : [])].join(", ")
  const head = `  ${milestoneText(r)}  (${tail})`
  return r.milestone.doneWhen ? `${head}\n      done when: ${r.milestone.doneWhen}` : head
}

const milestoneJson = (m: Milestone) => ({ slug: m.slug, project: m.project, name: m.name, doneWhen: m.doneWhen, order: m.order === Number.MAX_SAFE_INTEGER ? null : m.order, target: m.target })
const rowJson = (r: MilestoneRow) => ({ ...milestoneJson(r.milestone), done: r.done, total: r.total, finished: r.finished, current: r.current, ...(r.unknown ? { unknown: true } : {}) })

/** Why Linear can't be read from here: the config has no `linear`, or nothing reads it. */
function linearUnset(c: Ctx): string | null {
  return linearNotSetUp(c.config) ?? (c.linear ? null : "Linear can't be read from here")
}

/** What a Needs-you row waits for, as `list --waiting` says it. */
const WAITING: Record<NeedsYou["kind"], string> = {
  answer: "its answer, unread",
  leftover: "not cleared up",
  linear: "a question about Linear",
  merged: "whether a merged PR finishes it",
  pr: "its pull request",
  question: "a question in its tab",
  reply: "your reply",
  review: "your review",
  start: "its agent didn't start",
  stuck: "stuck",
}

const STATUS_NAME: Record<Status, string> = { backlog: "Backlog", todo: "Todo", progress: "In Progress", review: "In Review", done: "Done", canceled: "Canceled" }

/** A project's slug as given, when the board has that project or an issue names it; else why not,
 *  with the ones it has, since a typo would file an issue nobody's project view shows. */
function knownProject(store: Store, slug: string): string | { unknown: string } {
  const known = new Set([...store.projects().map((p) => p.slug), ...store.issues().map((i) => i.project).filter((p): p is string => !!p)])
  return known.has(slug) ? slug : { unknown: `no project ${slug} on the board: it has ${andList([...known].sort()) || "none"}` }
}

/** An issue as --json gives it: keys, not the board's IDs, for what it waits on and its parent. */
function issueJson(store: Store, i: Issue) {
  return {
    key: i.key,
    id: i.id,
    title: i.title,
    status: i.status,
    team: i.team.key,
    project: i.project,
    milestone: i.milestone,
    agent: i.agent,
    repo: i.repo,
    parent: i.parent ? store.keyOf(i.parent) : null,
    needs: i.needs.map((n) => store.keyOf(n)),
    waitsOn: i.blockedBy.map((n) => store.keyOf(n)),
    waitingYou: i.waitingYou,
    review: i.review,
    createdAt: i.createdAt,
  }
}

/** What `issue show` says of an issue above its description: where it is, who has it, what it waits
 *  on and blocks, its sub-issues, and its labels. */
function facts(store: Store, i: Issue): string[] {
  const state = (id: string) => store.find(id)?.status ?? store.taskState(id) ?? "not on the board"
  const keys = (ids: string[]) => ids.map((n) => `${store.keyOf(n)} (${state(n)})`).join(", ")
  const kids = subIssues(store.issues()).get(i.id) ?? []
  const where = [`Status: ${i.status}`, ...(i.project ? [`project ${i.project}`] : []), ...(i.milestone ? [`milestone ${i.milestone}`] : []), ...(i.agent ? [`agent ${i.agent}`] : []), ...(i.repo ? [`repo ${i.repo}`] : []), ...(i.parent ? [`sub-issue of ${store.keyOf(i.parent)}`] : [])]
  const blocks = store.dependents(i.id)
  const labels = Object.entries(store.labelsOf(i.id))
    .map(([k, v]) => `${k}=${v}`)
    .join(" ")
  return [
    where.join(" · "),
    ...(i.needs.length ? [`Waits on: ${keys(i.needs)}`] : []),
    ...(blocks.length ? [`Blocks: ${keys(blocks)}`] : []),
    ...(kids.length ? [`Sub-issues: ${keys(kids.map((k) => k.id))}`] : []),
    ...(labels ? [`Labels: ${labels}`] : []),
  ]
}

/** Issues one a line: key, status, agent, project, then the title, and `notes` (one each) after it. */
function table(store: Store, issues: Issue[], notes: string[] = []): string {
  const rows = issues.map((i, n) => {
    const waits = i.blockedBy.length && i.status !== "done" && i.status !== "canceled" ? `⊘ ${andList(i.blockedBy.map((b) => store.keyOf(b)))}` : ""
    return [i.key, i.status, i.agent ?? "-", i.project ?? "-", [i.title, waits, notes[n] ?? ""].filter(Boolean).join("  ")]
  })
  const widths = [0, 1, 2, 3].map((c) => Math.max(...rows.map((r) => r[c]!.length)))
  return rows.map((r) => r.map((cell, c) => (c < 4 ? cell.padEnd(widths[c]!) : cell)).join("  ")).join("\n")
}
