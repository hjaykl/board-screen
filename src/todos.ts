// To-dos for Jacob (DEV-160, the board-design brief's "To-dos for Jacob"): things only he can do ("ask
// Sam for the API key", "set this up by hand"), which aren't issues and have no agent. A to-do is a
// task in a team's channel labelled kind=todo and assignee=jacob, with project= when it belongs to
// one and due= when it has a date. Open or done, no columns. An issue whose task needs it waits on
// him, so that to-do is in Needs you; the rest are Home's short "Your to-dos" list.
//
// Pure: the model of a to-do, the order Home shows them in, and what `t` typed means.

import type { MessageView } from "@vercel/board"
import {
  type Issue,
  splitText,
  type Team,
  teamOf,
} from "./model"
import type { Store } from "./store"
import {
  ASSIGNEE,
  DUE,
  FROM,
  KIND,
  KINDS,
  MILESTONE,
  PROJECT,
} from "./labels"

/** Who a to-do is for: only Jacob has them. */
export const JACOB = "jacob"

export type Todo = {
  id: string // the board's ID of its task's root
  key: string // TEAM-<id>, as an issue's
  team: Team
  title: string
  why: string // the rest of its text
  project: string | null
  due: string | null // a date, 2026-12-20 (label due); null when it has none or the label isn't one
  from: string | null // the issue it came from (label from), a key or an ID
  milestone: string | null // the milestone of its project it is part of (label milestone, DEV-13974): finished only once this is done
  done: boolean // its task completed (or was canceled)
  canceled: boolean // its task was canceled: a milestone leaves it out
  createdAt: string
}

/** Whether a root is a to-do's, whoever it is for: never an issue, whatever else it says. */
export const isTodo = (m: MessageView) => m.labels?.[KIND] === KINDS.todo

/** The to-do a task's root is, or null: not a to-do, someone else's, deleted, or outside the teams. */
export function toTodo(m: MessageView, teams: Team[]): Todo | null {
  if (m.re !== null || !m.task || m.deleted || !isTodo(m) || m.labels[ASSIGNEE] !== JACOB) return null
  const team = teamOf(m.channel, teams)
  if (!team) return null
  const { title, body } = splitText(m.text)
  const l = m.labels
  return {
    id: m.id,
    key: `${team.key}-${m.id}`,
    team,
    title,
    why: body,
    project: l[PROJECT] ?? null,
    due: asDate(l[DUE]),
    from: l[FROM] ?? null,
    milestone: l[MILESTONE]?.trim() || null,
    done: m.task.state === "completed" || m.task.state === "canceled",
    canceled: m.task.state === "canceled",
    createdAt: m.createdAt,
  }
}

const asDate = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && !Number.isNaN(Date.parse(s.trim())) ? s.trim() : null)

/** The issues a to-do's finishing tells: those held here whose tasks wait on it, but not a Done or
 *  canceled one (by its label too: a Done issue's task may not have completed yet). */
export function todoWaiters(store: Pick<Store, "dependents" | "find">, id: string): Issue[] {
  return store.dependents(id).flatMap((d) => store.find(d) ?? []).filter((i) => i.status !== "done" && i.status !== "canceled")
}

/** Whether a waiting issue puts its to-do in Needs you: one in Todo, In Progress or In Review, which an
 *  agent has or is about to. Backlog is for refining, and waits on nobody yet (as needsYou has it). */
export const waitsOnYou = (i: Issue) => i.status === "todo" || i.status === "progress" || i.status === "review"

/** An open to-do and the open issues that wait on it (their tasks need it), oldest first. */
export type Waited = { todo: Todo; issues: Issue[] }

/** Open to-dos split as Home shows them: those an issue waits on (Needs you, oldest first), and the
 *  rest (Your to-dos: those with a date first, soonest first, then the oldest). `waiting(id)`: the
 *  open issues whose tasks wait on that to-do. */
export function sortTodos(todos: Todo[], waiting: (id: string) => Issue[]): { waited: Waited[]; yours: Todo[] } {
  const waited: Waited[] = []
  const yours: Todo[] = []
  for (const t of todos) {
    if (t.done) continue
    const issues = waiting(t.id)
    if (issues.length) waited.push({ todo: t, issues })
    else yours.push(t)
  }
  waited.sort((a, b) => a.todo.createdAt.localeCompare(b.todo.createdAt) || Number(a.todo.id) - Number(b.todo.id))
  yours.sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : 0) || a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id))
  return { waited, yours }
}

/** How many of Your to-dos Home shows until Jacob asks for all (T). */
export const TODOS_SHOWN = 5

/** What `t` typed: the to-do's title, and its date when the text ends in `due <date>` (2026-12-20,
 *  `today`, `tomorrow`). A date that isn't one is a question back, not part of the title. */
export function parseTodo(text: string, now = new Date()): { title: string; due: string | null } | { bad: string } {
  const m = text.trim().match(/^(.*?)\s+due\s+(\S+)$/i)
  if (!m) return { title: text.trim(), due: null }
  const word = m[2]!.toLowerCase()
  const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const due = word === "today" ? day(now) : word === "tomorrow" ? day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)) : asDate(m[2])
  if (!due) return { bad: `due ${m[2]}: a date is 2026-12-20, today or tomorrow` }
  return { title: m[1]!.trim(), due }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** A to-do's date as its row says it: `due 20 Dec`, `due today`, `overdue 2d`; `late` when it is
 *  today or past, which the row shows in Jacob's colour. Days are counted in local time. */
export function dueText(due: string, now = new Date()): { text: string; late: boolean } {
  const [y, mo, d] = due.split("-").map(Number) as [number, number, number]
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const days = Math.round((new Date(y, mo - 1, d).getTime() - today) / 86400e3)
  if (days < 0) return { text: `overdue ${-days}d`, late: true }
  if (days === 0) return { text: "due today", late: true }
  if (days === 1) return { text: "due tomorrow", late: false }
  return { text: `due ${d} ${MONTHS[mo - 1]}`, late: false }
}

/** What the issues waiting on a finished to-do are told (and their agents, through the thread): what
 *  was done, then Jacob's note. */
export const todoDoneText = (t: Pick<Todo, "title">, note: string) => `Done: ${t.title}${note.trim() ? `\n\n${note.trim()}` : ""}`
