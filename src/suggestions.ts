// Suggestions (DEV-147, step 1 of docs/proposals/lead.md): a change, or a few that belong together, that
// the runner, a project's keeper or the lead puts to Jacob, who accepts it (`y`, `issue accept`) or drops
// it (`x`, `issue drop`). A suggestion is a task in a team's channel labelled kind=suggestion, as a to-do
// is one labelled kind=todo; its parts (part.1, part.2…) are the changes, one a label. Its first line is
// written here, from the parts, never by the agent, so what Jacob says yes to can't say one thing while
// accepting does another; the rest is why, the agent's words.
//
// Pure: what a suggestion is, its first line, whether each part still stands, what may be done of one
// with several parts (judge: used when it is filed, on each look, when it is drawn and on `y`), whether
// one may be filed and its idempotency key, how long a drop holds and what it counts for, and the order
// accepting goes in. The writes are Actions' (src/actions.ts), the runner's (src/runner/suggestions.ts)
// and the store's.

import { createHash } from "node:crypto"
import type { MessageView } from "@vercel/board"
import { heldNoLonger } from "./counted"
import {
  andList,
  cantMove,
  type Issue,
  parentCantMove,
  projectOf,
  splitText,
  type Status,
  subIssues,
  type TaskState,
  type Team,
  teamOf,
} from "./model"
import type { Store } from "./store"
import {
  BY,
  ENDED,
  ENDED_AT,
  ENDEDS,
  FROM,
  KEEPER_BLOCK,
  KIND,
  KINDS,
  labelFits,
  LEAD_BLOCK,
  PART,
  PROJECT,
  STATUSES,
  SUGGESTERS,
  TOGETHER,
} from "./labels"

/** The changes a suggestion may make, a closed list: each is what one of Jacob's keys does, through the
 *  same method of Actions. One a line, in name order. */
export const ACTS = [
  "assign",
  "cancel",
  "milestone",
  "move",
  "needs",
  "new",
  "todo",
] as const
export type Act = (typeof ACTS)[number]

/** The acts that name no issue and stand alone in a suggestion: a new issue, and a to-do for Jacob. */
const ALONE: readonly string[] = ["new", "todo"]

/** The most parts one suggestion holds (Jacob, 2026-12-16: "one row, one `y` for all of it"). */
export const PARTS_MAX = 8

/** The most open suggestions one keeper (or the lead) may have at once; with several parts, one counts once. */
export const OPEN_MAX = 3

/** How long a drop of starting an issue holds (`assign`, a `move` to Todo): "not this one now" isn't
 *  "never". Any other drop holds for good. */
export const START_DROP_DAYS = 7

const DAY = 86400e3

/** One change: the act, the issue's board ID (none for `new` and `todo`), and the value: a profile, a
 *  reason, a milestone's slug or `none`, a column with a profile after it for Todo, `+<id>` or `-<id>`
 *  for what it waits on, a title. `act` is a string, not an Act: a part read from the board may name one
 *  this version doesn't know, and is refused, not misread. */
export type Part = { act: string; issue: string | null; value: string }

export type Suggester = (typeof SUGGESTERS)[number]
export type Ended = (typeof ENDEDS)[number]

export type Suggestion = {
  id: string // its task's root
  key: string // TEAM-<id>, as an issue's
  team: Team
  line: string // its first line, written from its parts
  why: string // the rest: the agent's words
  by: string | null // who made it (SUGGESTERS), as its label says
  parts: Part[]
  project: string | null // none when its parts are in several projects
  together: boolean // all of it or none (`issue suggest --together`)
  ended: Ended | null // none while open
  endedAt: string | null
  finished: boolean // its task completed or was canceled: once ended, the task follows
  createdAt: string
}

/** Who files a suggestion: the runner, a project's keeper, or the lead. */
export type Who = { by: "keeper"; project: string } | { by: "lead" } | { by: "runner" }

// ---- a part and its label

/** A part as its label holds it: `move 14490 todo opus`, `new Retry the push`. */
export const partLabel = (p: Part) => [p.act, ...(ALONE.includes(p.act) ? [] : [p.issue ?? ""]), p.value].filter((w, n) => n < 2 || w).join(" ").trim()

/** A part's label read back. */
export function parsePart(label: string): Part {
  const [act = "", ...rest] = label.trim().split(" ")
  if (ALONE.includes(act)) return { act, issue: null, value: rest.join(" ").trim() }
  return { act, issue: rest[0] || null, value: rest.slice(1).join(" ").trim() }
}

/** A suggestion's labels, as it is filed: kind, who, its parts in order, its project when they're in one. */
export function suggestionLabels(parts: Part[], o: { by: Suggester; project: string | null; together: boolean }): Record<string, string> {
  return {
    [BY]: o.by,
    [KIND]: KINDS.suggestion,
    ...Object.fromEntries(parts.map((p, n) => [`${PART}.${n + 1}`, partLabel(p)])),
    ...(o.project ? { [PROJECT]: o.project } : {}),
    ...(o.together ? { [TOGETHER]: "yes" } : {}),
  }
}

/** Whether a root is a suggestion's: never an issue, whatever else it says. */
export const isSuggestion = (m: MessageView) => m.labels?.[KIND] === KINDS.suggestion

/** The suggestion a task's root is, or null: not one, deleted, or outside the teams. A task finished
 *  without its `ended` label (by hand) counts as accepted when it completed, else withdrawn. */
export function toSuggestion(m: MessageView, teams: Team[]): Suggestion | null {
  if (m.re !== null || !m.task || m.deleted || !isSuggestion(m)) return null
  const team = teamOf(m.channel, teams)
  if (!team) return null
  const l = m.labels
  const { title, body } = splitText(m.text)
  const finished = m.task.state === "completed" || m.task.state === "canceled"
  const said = (ENDEDS as readonly string[]).includes(l[ENDED] ?? "") ? (l[ENDED] as Ended) : null
  return {
    id: m.id,
    key: `${team.key}-${m.id}`,
    team,
    line: title,
    why: body,
    by: l[BY] ?? null,
    parts: Array.from({ length: PARTS_MAX }, (_, n) => l[`${PART}.${n + 1}`]).flatMap((v) => (v ? [parsePart(v)] : [])),
    project: l[PROJECT] ?? null,
    together: l[TOGETHER] === "yes",
    ended: said ?? (finished ? (m.task.state === "completed" ? "accepted" : "withdrawn") : null),
    endedAt: l[ENDED_AT] ?? null,
    finished,
    createdAt: m.createdAt,
  }
}

// ---- its first line

const STATUS_NAME: Record<Status, string> = { backlog: "Backlog", todo: "Todo", progress: "In Progress", review: "In Review", done: "Done", canceled: "Canceled" }

/** One part as words, lower case: `move DEV-14490 to Todo for opus`. `keyOf` names an issue by its ID. */
export function partText(p: Part, keyOf: (id: string) => string): string {
  return phrase(p.act, p.issue ? keyOf(p.issue) : "", p.value, keyOf)
}

function phrase(act: string, keys: string, value: string, keyOf: (id: string) => string): string {
  if (act === "assign") return `assign ${keys} to ${value}`
  if (act === "cancel") return `cancel ${keys}${value ? ` (${value})` : ""}`
  if (act === "milestone") return value === "none" ? `take ${keys} out of its milestone` : `put ${keys} in milestone ${value}`
  if (act === "move") {
    const [to = "", profile] = value.split(" ")
    return `move ${keys} to ${STATUS_NAME[to as Status] ?? to}${profile ? ` for ${profile}` : ""}`
  }
  if (act === "needs") {
    const other = value.slice(1)
    return value.startsWith("-") ? `stop ${keys} waiting on ${keyOf(other)}` : `make ${keys} wait on ${keyOf(other)}`
  }
  if (act === "new") return `file "${value}" in Backlog`
  if (act === "todo") return `add a to-do for you: "${value}"`
  return `${act} ${keys} ${value}`.trim()
}

/** A suggestion's first line, from its parts: what accepting does. Parts that make the same change to
 *  several issues are said once (`Assign DEV-1, DEV-2 and DEV-3 to opus`); the rest follow in order. */
export function lineOf(parts: Part[], keyOf: (id: string) => string): string {
  const groups: { act: string; value: string; keys: string[] }[] = []
  for (const p of parts) {
    const same = p.issue && p.act !== "cancel" ? groups.find((g) => g.act === p.act && g.value === p.value && g.keys.length) : undefined
    if (same) same.keys.push(keyOf(p.issue!))
    else groups.push({ act: p.act, value: p.value, keys: p.issue ? [keyOf(p.issue)] : [] })
  }
  const text = groups.map((g) => phrase(g.act, andList(g.keys), g.value, keyOf)).join("; ")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ---- what the rules read of the board

/** What judging a suggestion reads of the board: the issues, what each act needs to know, and the
 *  suggestions that ended (whose drops count). */
export type World = {
  issue(id: string): Issue | null
  keyOf(id: string): string
  taskState(id: string): TaskState | null
  projectOf(i: Issue): string | null
  /** A project's milestones, by slug. */
  milestones(project: string): string[]
  kids: Map<string, Issue[]>
  profiles: readonly string[]
  /** Whether the board has this project (a `new` or `todo` goes in one). */
  hasProject(slug: string): boolean
  /** Whether what a suggestion's `new` or `todo` makes is there already: an issue or to-do from it. */
  made(key: string): boolean
  ended: Suggestion[]
  now: number
}

/** The World as the store holds it now: `profiles`, the config's. */
export function worldOf(store: Store, profiles: readonly string[], now = Date.now()): World {
  const issues = store.issues()
  const byId = new Map(issues.map((i) => [i.id, i]))
  return {
    issue: (id) => byId.get(id) ?? null,
    keyOf: (id) => store.keyOf(id),
    taskState: (id) => store.taskState(id),
    projectOf: (i) => projectOf(i, byId),
    milestones: (p) => store.milestones().filter((m) => m.project === p).map((m) => m.slug),
    kids: subIssues(issues),
    hasProject: (slug) => store.projectRoot(slug) !== null,
    profiles,
    made: (key) => issues.some((i) => store.labelOf(i.id, FROM) === key) || store.todos().some((t) => t.from === key),
    ended: store.suggestions().filter((s) => s.ended),
    now,
  }
}

// ---- drops

/** What a drop of this part counts for, and for how many days (null: for good). Starting an issue is
 *  one thing whatever the profile, so `assign` and a `move` to Todo are the same drop; `cancel` is the
 *  issue whatever the reason; `milestone`, `needs` and any other `move` are the issue and the value;
 *  `new` and `todo` are the title as written (spaces and case aside). */
export function dropOf(p: Part): { what: string; days: number | null } {
  const to = p.value.split(" ")[0]
  if (p.act === "assign" || (p.act === "move" && to === "todo")) return { what: `start ${p.issue}`, days: START_DROP_DAYS }
  if (p.act === "cancel") return { what: `cancel ${p.issue}`, days: null }
  if (p.act === "move") return { what: `move ${p.issue} ${to}`, days: null }
  if (ALONE.includes(p.act)) return { what: `${p.act} ${p.value.replace(/\s+/g, " ").trim().toLowerCase()}`, days: null }
  return { what: `${p.act} ${p.issue} ${p.value}`, days: null }
}

/** When Jacob dropped this part, if a drop of it still holds: the latest. Dropping a suggestion drops
 *  each of its parts, so one turns up dropped alone or inside another bundle. A `new` or `todo` is its
 *  title in its project (`project`): the same title dropped in another project is another one. */
export function droppedAt(p: Part, ended: Suggestion[], now: number, project: string | null = null): string | null {
  const want = dropOf(p)
  let at: string | null = null
  for (const s of ended) {
    if (s.ended !== "dropped" || !s.endedAt) continue
    if (ALONE.includes(p.act) && s.project !== project) continue
    if (!s.parts.some((q) => dropOf(q).what === want.what)) continue
    if (want.days !== null && now - Date.parse(s.endedAt) >= want.days * DAY) continue
    if (!at || s.endedAt > at) at = s.endedAt
  }
  return at
}

/** Whether a dropped suggestion's drop has lapsed: every part's held only for days, and they are up. */
const lapsed = (s: Suggestion, now: number) => !!s.endedAt && s.parts.every((p) => {
  const d = dropOf(p).days
  return d !== null && now - Date.parse(s.endedAt!) >= d * DAY
})

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** A day as a refusal says it: `17 Dec`, in local time. */
export const dayText = (iso: string) => {
  const d = new Date(iso)
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

// ---- whether each part stands, and what may be done of the whole

export type Verdict = { part: Part; is: "do" } | { part: Part; is: "done" } | { part: Part; is: "refused"; why: string }
export type Refused = Extract<Verdict, { is: "refused" }>

/** Whether one part still stands: refused (and why) when its issue isn't where the act needs it, the
 *  change isn't one this board can make, or Jacob dropped it and the drop holds; done when the change
 *  is made already (that is never a refusal); else do. `key`: the suggestion's, once filed, which what
 *  its `new` or `todo` makes is labelled from; `project`, its project; `parts`, all of the suggestion's
 *  (a move to Todo goes by the profile its own `assign` of that issue gives). `extra`: a refusal of the
 *  caller's own (filing's). */
export function judgePart(p: Part, w: World, o: { key?: string | null; project?: string | null; parts?: Part[]; extra?: (p: Part, i: Issue | null) => string | null } = {}): Verdict {
  const { key = null, extra } = o
  const no = (why: string): Verdict => ({ part: p, is: "refused", why })
  const done: Verdict = { part: p, is: "done" }
  const standing = (): Verdict => {
    const own = extra?.(p, issue)
    if (own) return no(own)
    const at = droppedAt(p, w.ended, w.now, o.project ?? null)
    return at ? no(`Jacob dropped this on ${dayText(at)}`) : { part: p, is: "do" }
  }
  if (!(ACTS as readonly string[]).includes(p.act)) return no(`${p.act || "nothing"} isn't a change a suggestion makes: it makes ${andList([...ACTS])}`)
  const issue = p.issue ? w.issue(p.issue) : null
  if (ALONE.includes(p.act)) {
    if (!p.value.trim()) return no(`${p.act === "new" ? "a new issue" : "a to-do"} needs a title`)
    return key && w.made(key) ? done : standing()
  }
  if (!issue) return no(`there's no issue ${p.issue ? w.keyOf(p.issue) : ""} on the board`.replace("  ", " "))
  const k = issue.key
  const closed = issue.status === "done" || issue.status === "canceled"
  const where = `${k} is ${STATUS_NAME[issue.status]}`
  if (p.act === "assign") {
    if (!w.profiles.includes(p.value)) return no(`there's no profile ${p.value || "named"}: there are ${andList([...w.profiles])}`)
    if (issue.agent === p.value) return done
    if (closed) return no(`${where}: there's nothing to start`)
    if (issue.status !== "backlog" && issue.status !== "todo") return no(`${where}: assigning it now would start another agent on it`)
    return standing()
  }
  if (p.act === "cancel") {
    if (issue.status === "canceled") return done
    if (issue.status === "done") return no(`${where}: there's nothing to cancel`)
    const open = (w.kids.get(issue.id) ?? []).filter((c) => c.status !== "done" && c.status !== "canceled")
    if (open.length) return no(`${k} has open sub-issues (${andList(open.map((c) => c.key))})`)
    return standing()
  }
  if (p.act === "milestone") {
    // Made already is never refused, closed or not: a stop before the ending isn't withdrawn.
    if (p.value === "none" ? !issue.milestone : issue.milestone === p.value) return done
    if (closed) return no(`${where}: its milestone stays`)
    if (p.value === "none") return standing()
    const project = w.projectOf(issue)
    if (!project) return no(`${k} has no project, and a milestone is a project's`)
    if (!w.milestones(project).includes(p.value)) return no(`${project} has no milestone ${p.value}`)
    return standing()
  }
  if (p.act === "move") {
    const [to = "", profile] = p.value.split(" ") as [string, string | undefined]
    if (!(STATUSES as readonly string[]).includes(to) || to === "canceled") return no(`a move goes to backlog, todo, progress, review or done, not ${to || "nowhere"}`)
    // A move to Todo is starting it: made once it is in Todo with someone on it, or has gone on since
    // (the runner starts it the next look), so it never pulls a running issue back.
    const started = issue.status === "progress" || issue.status === "review" || issue.status === "done"
    if (to === "todo" ? started || (issue.status === "todo" && !!issue.agent) : to === issue.status) return done
    if (issue.status === "canceled") return no(`${where}: it moves no further`)
    const why = cantMove(issue.status, to as Status) ?? parentCantMove(issue, to as Status, w.kids)
    if (why) return no(`${k} ${why}`)
    if (profile && !w.profiles.includes(profile)) return no(`there's no profile ${profile}: there are ${andList([...w.profiles])}`)
    // The suggestion's own assign of the issue is who starts it: made first (acceptOrder), so the move
    // must name the same profile, and someone else on the issue now is no refusal.
    const assigned = to === "todo" ? (o.parts ?? []).find((q) => q.act === "assign" && q.issue === p.issue)?.value : undefined
    if (assigned && profile && assigned !== profile) return no(`it says ${profile}, but its assign of ${k} says ${assigned}`)
    if (to === "todo" && !issue.agent && !profile && !assigned) return no(`${k} has nobody on it, so a move to Todo needs a profile`)
    // The line says who starts it: one with someone else on it would start them instead.
    if (profile && issue.agent && issue.agent !== profile && assigned !== profile) return no(`${k} has ${issue.agent} on it, not ${profile}`)
    return standing()
  }
  // needs
  const m = p.value.match(/^([+-])(\d+)$/)
  if (!m) return no(`what ${k} waits on changes by +<issue> or -<issue>, not ${p.value || "nothing"}`)
  const other = m[2]!
  if (m[1] === "-" ? !issue.needs.includes(other) : issue.needs.includes(other)) return done
  if (closed) return no(`${where}: what it waits on can't change`)
  if (m[1] === "-") return standing()
  if (other === issue.id) return no(`${k} can't wait on itself`)
  const state = w.taskState(other)
  if (state === null) return no(`there's no issue ${w.keyOf(other)} on the board`)
  if (state === "canceled") return no(`${w.keyOf(other)} is canceled, so ${k} would wait on it for good`)
  return standing()
}

/** What may be done of a suggestion, by one rule wherever it is asked (filing, the look, drawing, `y`). */
export type Plan = {
  verdicts: Verdict[]
  /** all of it; the rest without the refused parts (safe: none still to do is tied to one); none
   *  (why says why); or done (every part is already). */
  may: "all" | "rest" | "none" | "done"
  why: string | null
  /** The parts to do, in the order they were filed. */
  todo: Part[]
  /** What "rest" leaves out. */
  leftOut: Refused[]
}

type Judged = Pick<Suggestion, "parts" | "together"> & { key?: string | null; project?: string | null; by?: string | null }

/** Whether two parts are tied, and how: a refusal of one then takes the other with it. Tied when they
 *  change the same issue; one's issue waits on the other's, or would by a `needs` part of the same
 *  suggestion; one names the other's issue as the reason it is canceled; or it was filed all or none. */
export function tied(a: Part, b: Part, s: Judged, w: World): string | null {
  if (s.together) return "it was filed as all or none"
  if (!a.issue || !b.issue) return null
  if (a.issue === b.issue) return "they change the same issue"
  const waits = (x: string, y: string) => !!w.issue(x)?.needs.includes(y) || s.parts.some((p) => p.act === "needs" && p.issue === x && p.value === `+${y}`)
  if (waits(a.issue, b.issue)) return `${w.keyOf(a.issue)} waits on ${w.keyOf(b.issue)}`
  if (waits(b.issue, a.issue)) return `${w.keyOf(b.issue)} waits on ${w.keyOf(a.issue)}`
  const names = (c: Part, x: string) => c.act === "cancel" && reasonNames(c.value, w).includes(x)
  if (names(a, b.issue)) return `${w.keyOf(a.issue)} is canceled for ${w.keyOf(b.issue)}`
  if (names(b, a.issue)) return `${w.keyOf(b.issue)} is canceled for ${w.keyOf(a.issue)}`
  return null
}

/** The issues a cancel's reason names, by ID: `DEV-16807`, as keys. */
function reasonNames(reason: string, w: World): string[] {
  return [...reason.matchAll(/\b[A-Za-z]+-(\d+)\b/g)].map((m) => m[1]!).filter((id) => w.issue(id) !== null)
}

/** What may be done of a suggestion: each part judged (judgePart), then all of it; or the rest without
 *  the refused parts, when no part still to do is tied to a refused one; or none, saying why. A part
 *  of the runner's (by=runner) is refused too once the counted rule that filed it no longer holds
 *  (heldNoLonger, src/counted.ts, DEV-14023), so the look withdraws it and `y` doesn't make it. */
export function judge(s: Judged, w: World, extra?: (p: Part, i: Issue | null) => string | null): Plan {
  const counted = s.by === "runner" ? (p: Part, i: Issue | null) => heldNoLonger(p, i, w) : null
  const all = counted ? (p: Part, i: Issue | null) => extra?.(p, i) ?? counted(p, i) : extra
  const verdicts = s.parts.map((p) => judgePart(p, w, { key: s.key ?? null, project: s.project ?? null, parts: s.parts, extra: all }))
  const refused = verdicts.filter((v): v is Refused => v.is === "refused")
  const todo = verdicts.filter((v) => v.is === "do").map((v) => v.part)
  const text = (p: Part) => partText(p, w.keyOf)
  if (!refused.length) return { verdicts, may: todo.length ? "all" : "done", why: null, todo, leftOut: [] }
  for (const r of refused)
    for (const a of todo) {
      const why = tied(a, r.part, s, w)
      if (why) return { verdicts, may: "none", why: `${text(r.part)} is refused (${r.why}), and ${text(a)} goes with it: ${why}`, todo: [], leftOut: [] }
    }
  if (!todo.length) return { verdicts, may: "none", why: refusedText(refused, w.keyOf), todo: [], leftOut: [] }
  return { verdicts, may: "rest", why: `left out: ${refusedText(refused, w.keyOf)}`, todo, leftOut: refused }
}

/** Refused parts as one line: `move DEV-2 to Todo (Jacob dropped this on 17 Dec)`, joined. */
export const refusedText = (refused: Refused[], keyOf: (id: string) => string) => refused.map((r) => `${partText(r.part, keyOf)} (${r.why})`).join("; ")

/** The order accepting makes the changes in: issue by issue, in the order they first appear, and within
 *  one: what it waits on, its milestone, who has it, where it goes, a cancel, and a move to Todo last,
 *  since the runner may start it the next second. */
export function acceptOrder(parts: Part[]): Part[] {
  const rank = (p: Part) => (p.act === "needs" ? 0 : p.act === "milestone" ? 1 : p.act === "assign" ? 2 : p.act === "move" && !p.value.startsWith("todo") ? 3 : p.act === "cancel" ? 4 : 5)
  const issues = [...new Set(parts.map((p) => p.issue ?? ""))]
  return [...parts].sort((a, b) => issues.indexOf(a.issue ?? "") - issues.indexOf(b.issue ?? "") || rank(a) - rank(b))
}

// ---- filing

/** Whose pane is whose: each project's keeper while it runs (its root's keeper.block), and the lead's
 *  (its thread's lead.block, DEV-135). */
export function suggesterPanes(store: Pick<Store, "projects" | "labelOf" | "lead">): { block: string; who: Who }[] {
  const lead = store.lead()
  const pane = lead && store.labelOf(lead.id, LEAD_BLOCK)
  return [
    ...store.projects().flatMap((p) => {
      const block = store.labelOf(p.id, KEEPER_BLOCK)
      return block ? [{ block, who: { by: "keeper" as const, project: p.slug } }] : []
    }),
    ...(pane ? [{ block: pane, who: { by: "lead" as const } }] : []),
  ]
}

/** Who runs in `block`, of those who may file a suggestion; null for anyone else. */
export const suggesterOf = (store: Pick<Store, "projects" | "labelOf" | "lead">, block: string | null | undefined): Who | null => (block ? (suggesterPanes(store).find((p) => p.block === block)?.who ?? null) : null)

/** Whether an open suggestion counts toward `who`'s OPEN_MAX: the same keeper (by its project), or the lead. */
const theirs = (s: Suggestion, who: Who) => !s.ended && s.by === who.by && (who.by !== "keeper" || s.project === who.project)

/** The idempotency key for a suggestion of these parts: a hash of them, sorted (the board takes a key of
 *  at most 200 characters, and eight parts can be longer), and how many earlier ones of the same parts
 *  no longer count: accepted, withdrawn, or dropped with the drop lapsed. The board hands back what a key
 *  first made, for good and even canceled, so a dropped one filed again is that one, still dropped. */
export function suggestionKey(parts: Part[], ended: Suggestion[], now: number, project: string | null = null): string {
  const hash = partsHash(parts, project)
  const gone = ended.filter((s) => s.ended && partsHash(s.parts, s.project) === hash && (s.ended !== "dropped" || lapsed(s, now))).length
  return `suggestion-${hash}-${gone}`
}

/** The parts' hash; a `new` or `todo` with its project, so the same title in two projects is two. */
const partsHash = (parts: Part[], project: string | null = null) => {
  const alone = parts.some((p) => ALONE.includes(p.act))
  return createHash("sha256").update([...new Set(parts.map(partLabel))].sort().join("\n") + (alone && project ? `\nin ${project}` : "")).digest("hex").slice(0, 40)
}

/** What filing a suggestion comes to: the parts to file (those to do), what was left out and why, and
 *  its key; or why nothing is filed, or the open one that is the same. */
export type Filing = { parts: Part[]; leftOut: Verdict[]; key: string; project: string | null } | { refused: string } | { open: Suggestion }

/** Whether `who` may file a suggestion of these parts, and which of them: each must stand (judge), and
 *  filing adds its own refusals: an issue in another keeper's project, or one that is a Needs-you row
 *  already (`needsYou`: their IDs). Parts already made are left out; so are refused ones when the rest
 *  is safe without them. A fourth open one from the same keeper, or the lead, is refused, but the same
 *  as one open is that one. `project`: where a `new` or `todo` goes, the keeper's own when it files. */
export function mayFile(o: { parts: Part[]; together: boolean; who: Who; w: World; all: Suggestion[]; needsYou: Set<string>; project?: string | null }): Filing {
  const { who, w } = o
  const parts = o.parts.filter((p, n) => o.parts.findIndex((q) => partLabel(q) === partLabel(p)) === n)
  if (!parts.length) return { refused: "a suggestion needs a change to make" }
  if (parts.length > PARTS_MAX) return { refused: `a suggestion holds at most ${PARTS_MAX} changes, and this has ${parts.length}` }
  if (parts.length > 1 && parts.some((p) => ALONE.includes(p.act))) return { refused: "a new issue or a to-do is a suggestion of its own, with no other change in it" }
  // Where a new issue or to-do goes: the keeper's own project, never another's (whose three it would use).
  if (o.project && who.by === "keeper" && o.project !== who.project) return { refused: `you keep ${who.project}: a new issue or to-do you suggest goes there, not in ${o.project}` }
  if (o.project && !w.hasProject(o.project)) return { refused: `there's no project ${o.project} on the board` }
  const long = parts.find((p) => !labelFits(partLabel(p)))
  if (long) return { refused: `${partText(long, w.keyOf)} is too long: a change is at most 256 characters as the board holds it, on one line` }
  const extra = (p: Part, i: Issue | null): string | null => {
    if (!i) return null
    const project = w.projectOf(i)
    if (who.by === "keeper" && project !== who.project) return `${i.key} is in ${project ? `project ${project}` : "no project"}, not yours (${who.project})`
    if (o.needsYou.has(i.id)) return `${i.key} is in Needs you already, so Jacob sees it there`
    return null
  }
  const into = o.project ?? (who.by === "keeper" ? who.project : null) // where a new or todo goes
  const plan = judge({ parts, together: o.together, project: into, by: who.by }, w, extra)
  if (plan.may === "done") return { refused: `nothing to suggest: ${parts.length === 1 ? "that change is" : "those changes are"} made already` }
  if (plan.may === "none") return { refused: `nothing was filed: ${plan.why}` }
  const filed = plan.todo
  const projects = [...new Set(filed.map((p) => (p.issue ? w.projectOf(w.issue(p.issue)!) : into)))]
  const project = projects.length === 1 ? (projects[0] ?? null) : null
  const key = suggestionKey(filed, w.ended, w.now, project)
  const same = o.all.find((s) => !s.ended && partsHash(s.parts, s.project) === partsHash(filed, project))
  if (same) return { open: same }
  // The runner's counted rules aren't held to three: a canceled need is one an issue (DEV-14023).
  const open = who.by === "runner" ? [] : o.all.filter((s) => theirs(s, who))
  if (open.length >= OPEN_MAX) return { refused: `you have ${open.length} open suggestions (${andList(open.map((s) => s.key))}): one more waits until Jacob accepts or drops one` }
  return { parts: filed, leftOut: plan.verdicts.filter((v) => v.is !== "do"), key, project }
}

// ---- what `issue suggest` typed

export type SuggestArgs = { parts: { act: string; issue: string | null; value: string }[]; why: string; together: boolean; project: string | null }

/** `issue suggest <act> [DEV-n] [value…] [--and <act> …]… --why "…" [--together] [--project p]`: the
 *  changes, one after another, each after `--and`; issues by key. `needs DEV-n +DEV-a -DEV-b` is one
 *  change for each key; a title (new, todo) and a reason (cancel) may be several words. */
export function parseSuggest(args: string[]): SuggestArgs | string {
  const changes: string[][] = [[]]
  let why: string | null = null
  let together = false
  let project: string | null = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const opt = a.match(/^--(why|project)(?:=(.*))?$/)
    if (opt) {
      const v = opt[2] ?? args[++i]
      if (v === undefined) return `--${opt[1]} needs a value`
      if (opt[1] === "why") why = v
      else project = v.trim()
    } else if (a === "--together") together = true
    else if (a === "--and") changes.push([])
    else if (a.startsWith("--")) return `no option ${a}`
    else changes.at(-1)!.push(a)
  }
  if (!why?.trim()) return 'a suggestion needs --why "…": why Jacob should say yes'
  const parts: SuggestArgs["parts"] = []
  for (const words of changes) {
    const [act, ...rest] = words
    if (!act) return "each change after --and needs an act"
    if (!(ACTS as readonly string[]).includes(act)) return `${act} isn't a change a suggestion makes: it makes ${andList([...ACTS])}`
    if (ALONE.includes(act)) {
      const title = rest.join(" ").replace(/\s+/g, " ").trim()
      if (!title) return `${act} needs a title`
      parts.push({ act, issue: null, value: title })
      continue
    }
    const [key, ...value] = rest
    if (!key || !/^(#?\d+|[A-Za-z]+-\d+)$/.test(key)) return `${act} needs an issue, like DEV-12${key ? `, not ${key}` : ""}`
    if (act === "needs") {
      if (!value.length) return "needs takes what to add or drop: +DEV-a or -DEV-b"
      for (const v of value) {
        const m = v.match(/^([+-])(#?\d+|[A-Za-z]+-\d+)$/)
        if (!m) return `needs takes +DEV-a or -DEV-b, not ${v}`
        parts.push({ act, issue: key, value: `${m[1]}${m[2]}` })
      }
      continue
    }
    const v = value.join(" ").replace(/\s+/g, " ").trim()
    if (act === "milestone" && !v) return "milestone needs a milestone's slug, or none"
    if (act === "move" && !v) return "move needs where to: backlog, todo, progress, review or done"
    parts.push({ act, issue: key, value: act === "move" ? v.toLowerCase() : v })
  }
  return { parts, why: why.trim(), together, project }
}

// ---- what Jacob is shown

/** Suggestions in the order Jacob sees them: the runner's, then the lead's, then the keepers', oldest first in each. */
export function inShowOrder(all: Suggestion[]): Suggestion[] {
  const rank = (s: Suggestion) => ["runner", "lead", "keeper"].indexOf(s.by ?? "") >>> 0
  return [...all].sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id))
}
