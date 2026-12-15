// Jacob's side of `issue` (DEV-334): what he does on the board, from a shell, for the lead, a Claude
// Code session helping him, or an agent working an issue. Each change goes through the same Actions
// the screen's keys call (src/actions.ts), so `issue move DEV-3 done` is the screen's `>`: its task
// completes and the runner clears up after its agent, where a hand-written label left what waited on
// it blocked. Reading is the Store's and the model's, as the screen reads them.
//   list [--status s,…] [--project p] [--team T] [--waiting] [--all]
//   show DEV-n                 its labels, what it waits on and blocks, its sub-issues, the thread
//   next [--project p]         Todo with nothing open it waits on, in the order the runner starts them
//   new "title" [--body …|-] [--status backlog|todo] [--project p] [--team T] [--parent DEV-n]
//       [--repo r] [--needs DEV-a,DEV-b]
//   edit DEV-n [--title …] [--body …|-] [--project p|none] [--repo r|none] [--parent DEV-n|none]
//   move DEV-n <status> [--yes]   --yes answers the screen's question (into Done while it waits, or
//                                 with commits not on main): its needs are dropped
//   needs DEV-n +DEV-a -DEV-b
//   cancel DEV-n [--reason …]
//   reply DEV-n "text"|- [--changes]   as Jacob, as writing in its thread does: on to its agent
//   send DEV-n "/command"      one of its agent's own /commands, typed into its pane, never on the
//                              board; words go by reply, which posts them and checks they arrive
//   assign DEV-n [--profile p]
//   resurrect DEV-n
//   keeper <project>           the project's update, written now by the keeper (DEV-100), as `u` asks
// Every one takes --json. This module never exits or prints: src/issue-main.ts does, so tests run
// it over the fake board (test/issue-cmd.test.ts).

import type { Actions, Eyes } from "./actions"
import { cwdFor, repoProblem, type Config } from "./config"
import { tooLong } from "./field"
import { asKey, asStatus, parseNeeds, parseOptions } from "./issue-args"
import { andList, hisReview, needsYou, passes, repoOf, subIssues, type Issue, type NeedsYou, type Status } from "./model"
import type { Store } from "./store"
import { threadMarkdown } from "./thread"
import { sortTodos, todoWaiters, waitsOnYou } from "./todos"
import { REPO, REX_BLOCK, STATUS } from "./labels"

/** Jacob's commands, beside the agents' own (ready, thread, follow-up, runner) and `new`, which is the
 *  agent's when it's run in an agent's worktree or pane (src/issue-main.ts). */
export const JACOB_COMMANDS = ["list", "show", "next", "new", "edit", "move", "needs", "cancel", "reply", "send", "assign", "resurrect", "keeper"] as const
export type JacobCommand = (typeof JACOB_COMMANDS)[number]
export const isJacobCommand = (c: string | undefined): c is JacobCommand => (JACOB_COMMANDS as readonly string[]).includes(c ?? "")

/** Commands that ask Rex whether an issue's agent runs before they act (Eyes, src/actions.ts). */
export const NEEDS_PANES: readonly JacobCommand[] = ["move", "reply", "send", "assign", "resurrect"]

/** Whether this command lists the agents' panes first: NEEDS_PANES, and `list --waiting`, whose
 *  questions waiting in a tab only Rex knows. */
export const needsPanes = (cmd: JacobCommand, args: string[]) => NEEDS_PANES.includes(cmd) || (cmd === "list" && args.includes("--waiting"))

export type Ctx = {
  store: Store
  actions: Actions
  /** The Actions' Eyes: whether an agent runs, what starting it waits for. */
  eyes: Eyes
  config: Pick<Config, "teams" | "profiles" | "defaultProfile" | "repos" | "cwd">
  /** What Actions said went wrong (its Eyes' say), in order. */
  said: string[]
  /** Why the agents' panes couldn't be listed, when they couldn't: what depends on whether an agent
   *  runs isn't done blind. */
  noPanes: string | null
  json: boolean
  stdin: () => Promise<string>
}

/** What to print, on stdout when `code` is 0, else on stderr. */
export type Result = { out: string; code: number }

export const USAGE_JACOB = [
  "       issue list [--status todo,review] [--project p] [--team DEV] [--waiting] [--all]",
  "       issue show DEV-n",
  "       issue next [--project p]",
  '       issue new "title" [--body "text" | -] [--status backlog|todo] [--project p] [--team DEV] [--parent DEV-n] [--repo r] [--needs DEV-a,DEV-b]',
  '       issue edit DEV-n [--title "…"] [--body "…" | -] [--project p|none] [--repo r|none] [--parent DEV-n|none]',
  "       issue move DEV-n backlog|todo|progress|review|done [--yes]",
  "       issue needs DEV-n +DEV-a -DEV-b",
  '       issue cancel DEV-n [--reason "…"]',
  '       issue reply DEV-n "text" [--changes]   (as Jacob; `-` reads stdin)',
  '       issue send DEV-n "/model opus"       (typed into its agent\'s pane, not posted)',
  "       issue assign DEV-n [--profile p]",
  "       issue resurrect DEV-n",
  "       issue keeper <project>               (its update, written now by the keeper)",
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
    const o = parseOptions(args, ["status", "project", "team"], ["waiting", "all"])
    if (typeof o === "string") return usage(o)
    if (o.words.length) return usage(`list takes options only, not ${o.words[0]}`)
    const statuses = o.opts.status?.split(",").filter(Boolean).map((s) => [s, asStatus(s)] as const) ?? []
    const bad = statuses.find(([, s]) => !s)
    if (bad) return usage(`--status takes backlog, todo, progress, review, done or canceled, not ${bad[0]}`)
    const want = new Set(statuses.map(([, s]) => s!))
    const all = c.store.issues()
    const ids = byId()
    const shown0 = all.filter((i) => passes(i, { team: o.opts.team?.toUpperCase() ?? null, project: o.opts.project ?? null, repo: null, query: "" }, i.parent ? ids.get(i.parent) : null))
    if (o.on.has("waiting")) {
      // Needs you, as Home has it: a Done issue's unread answer and a refused clear-up count too, and
      // an agent stopped at a question in its tab, which only Rex knows (the panes, listed first);
      // then a to-do of Jacob's an issue here waits on (DEV-160), a row each, as its waiting issue.
      const pool = want.size ? shown0.filter((i) => want.has(i.status)) : shown0
      const rows = needsYou(pool, c.eyes.blocked())
      const inPool = new Set(pool.map((i) => i.id))
      const todos = sortTodos(c.store.todos(), (id) => todoWaiters(c.store, id).filter((i) => waitsOnYou(i) && inPool.has(i.id))).waited
      const unsure = c.noPanes ? `couldn't check for questions in agents' tabs (${c.noPanes})` : null
      const todoJson = todos.map((w) => ({ ...issueJson(c.store, w.issues[0]!), waiting: "todo", since: w.todo.createdAt, todo: { key: w.todo.key, title: w.todo.title, for: w.issues.map((i) => i.key) } }))
      if (c.json) return done(`${rows.length + todos.length} waiting`, { issues: [...rows.map((r) => ({ ...issueJson(c.store, r.issue), waiting: r.kind, since: r.since, ...(r.msg ? { question: r.msg } : {}) })), ...todoJson], ...(unsure ? { unsure } : {}) })
      const notes = [...rows.map((r) => `← ${WAITING[r.kind]}${r.msg ? `: ${r.msg}` : ""}`), ...todos.map((w) => `← your to-do ${w.todo.key}: ${w.todo.title}${w.issues.length > 1 ? ` (and ${andList(w.issues.slice(1).map((i) => i.key))})` : ""}`)]
      const list = rows.length + todos.length ? table(c.store, [...rows.map((r) => r.issue), ...todos.map((w) => w.issues[0]!)], notes) : "nothing waits for you"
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
    const next = c.store
      .issues()
      .filter((i) => i.status === "todo" && !c.store.labelOf(i.id, REX_BLOCK) && !c.store.openNeeds(i.id).length)
      .filter((i) => passes(i, { team: o.opts.team?.toUpperCase() ?? null, project: o.opts.project ?? null, repo: null, query: "" }, i.parent ? ids.get(i.parent) : null))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id)) // the runner's order (src/starting.ts)
    return c.json ? done(`${next.length} ready`, { issues: next.map((i) => issueJson(c.store, i)) }) : done(next.length ? table(c.store, next, next.map((i) => (i.agent ? "" : "unassigned"))) : "nothing in Todo is ready")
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
    const o = parseOptions(args, ["body", "status", "project", "team", "parent", "repo", "needs"])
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
    const labels: Record<string, string> = { [STATUS]: status, ...(project ? { project } : {}), ...(o.opts.repo ? { [REPO]: o.opts.repo } : {}) }
    let made: Issue
    try {
      made = await c.actions.create(whole, { team, labels, parent, needs })
    } catch (err) {
      return no(`not created: ${(err as Error).message}`)
    }
    const where = [made.status === "backlog" ? "Backlog" : "Todo", ...(made.project ? [`project ${made.project}`] : []), ...(parent ? [`a sub-issue of ${parent.key}`] : []), ...(needs.length ? [`waits on ${andList(needs.map((n) => c.store.keyOf(n)))}`] : [])]
    return done(`made ${made.key}: ${made.title} (${where.join(", ")})`, { issue: issueJson(c.store, made) })
  }

  if (cmd === "edit") {
    const o = parseOptions(args, ["title", "body", "project", "repo", "parent"])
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
    const body = o.opts.body === "-" ? await c.stdin() : o.opts.body
    if (o.opts.title !== undefined || body !== undefined) {
      const long = tooLong(`${o.opts.title ?? i.title}\n\n${body ?? i.body}`, "an issue's text")
      if (long) return no(`not changed: ${long}`)
    }
    const r = await c.actions.edit(i, { ...(o.opts.title !== undefined ? { title: o.opts.title } : {}), ...(body !== undefined ? { body } : {}), ...(project !== undefined ? { project } : {}), ...(repo !== undefined ? { repo } : {}), ...(parent !== undefined ? { parent } : {}) })
    return "refused" in r ? no(r.refused) : done(r.text)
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
      : r === "resurrected" ? `posted to ${i.key}'s thread; bringing back ${agent} with it (it stays Done)`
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

  if (cmd === "keeper") {
    const o = parseOptions(args, [])
    if (typeof o === "string") return usage(o)
    if (o.words.length !== 1) return usage(`keeper takes a project: ${andList(c.store.projects().map((p) => p.slug)) || "the board has none"}`)
    const r = c.actions.keeper(o.words[0]!)
    return "refused" in r ? no(r.refused) : done(r.text)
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

/** What a Needs-you row waits for, as `list --waiting` says it. */
const WAITING: Record<NeedsYou["kind"], string> = { reply: "your reply", review: "your review", question: "a question in its tab", stuck: "stuck", answer: "its answer, unread", leftover: "not cleared up" }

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
  const where = [`Status: ${i.status}`, ...(i.project ? [`project ${i.project}`] : []), ...(i.agent ? [`agent ${i.agent}`] : []), ...(i.repo ? [`repo ${i.repo}`] : []), ...(i.parent ? [`sub-issue of ${store.keyOf(i.parent)}`] : [])]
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
