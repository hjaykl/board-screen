// Next on Home (DEV-1095, step 2 of docs/proposals/lead.md, "Where it shows: Next"): the open
// suggestions (DEV-147, src/suggestions.ts) Jacob could act on to keep things moving, at most three, in
// a block between Needs you and Your to-dos. `y` makes one, `x` drops it, `enter` opens it.
//
// Pure: which open suggestions are a Needs-you row (the one exception: dropping a canceled need of an
// issue in Todo or later, which is stuck until he acts) and which are Next's, the three shown, what a
// row names, a line a part when one is opened, and what the bottom line says after `y`. The screen
// draws them (src/ui/next.tsx) and `issue list --waiting` lists the Needs-you ones.

import {
  andList,
  type Issue,
  type Status,
} from "./model"
import {
  type Cap,
  capsOf,
  fullCap,
  ready,
  type StartFacts,
  startOrder,
  taken,
} from "./starting"
import {
  inShowOrder,
  type Part,
  partText,
  type Plan,
  type Refused,
  refusedText,
  type Suggestion,
  type World,
} from "./suggestions"

/** The most suggestions Next shows: more would push Your to-dos and the projects off the screen. */
export const NEXT_ROWS = 3

/** The statuses where waiting on a canceled issue is stuck: from Todo on. In Backlog it can wait. */
const STUCK: readonly Status[] = ["todo", "progress", "review"]

/** The issue a suggestion is a Needs-you row for, or null: every part drops what one issue in Todo or
 *  later waits on, and each of those is canceled, so it would wait for good (counted rule 2, DEV-14023). */
export function needsYouIssue(s: Suggestion, w: Pick<World, "issue" | "taskState">): Issue | null {
  const ids = new Set(s.parts.map((p) => p.issue))
  if (!s.parts.length || ids.size !== 1) return null
  const i = w.issue([...ids][0] ?? "")
  if (!i || !STUCK.includes(i.status)) return null
  return s.parts.every((p) => p.act === "needs" && p.value.startsWith("-") && w.taskState(p.value.slice(1)) === "canceled") ? i : null
}

/** What a Needs-you suggestion's issue waits on: `waits on canceled DEV-12` (the screen adds its key). */
export const needsYouWhat = (s: Suggestion, keyOf: (id: string) => string) => `waits on canceled ${andList(s.parts.map((p) => keyOf(p.value.slice(1))))}`

/** The open suggestions as Home shows them: the Needs-you ones, each with its issue; then Next's, in
 *  show order (the runner's, the lead's, the keeper's, oldest first in each), the first NEXT_ROWS of
 *  them, and how many there are. Accepting or dropping one brings up the next. */
export function nextRows(all: Suggestion[], w: Pick<World, "issue" | "taskState">): { needsYou: { s: Suggestion; issue: Issue }[]; shown: Suggestion[]; total: number } {
  const needsYou: { s: Suggestion; issue: Issue }[] = []
  const next: Suggestion[] = []
  for (const s of inShowOrder(all.filter((x) => !x.ended))) {
    const issue = needsYouIssue(s, w)
    if (issue) needsYou.push({ s, issue })
    else next.push(s)
  }
  return { needsYou, shown: next.slice(0, NEXT_ROWS), total: next.length }
}

/** The issues a suggestion changes, by ID, in the order its parts name them. */
export const namedIssues = (s: Suggestion) => [...new Set(s.parts.flatMap((p) => (p.issue ? [p.issue] : [])))]

/** One line of an opened suggestion: the issue (none for a new issue or a to-do, whose title it is),
 *  what happens to it, and why it would be left out or is made already. */
export type PartLine = { part: Part; issue: string | null; key: string; title: string; what: string; note: string | null }

/** An opened suggestion, a line a part, in the order they were filed; `nothing`: why none of it would be
 *  done, when that is so (a refused part takes a tied one with it). */
export function partLines(s: Suggestion, plan: Plan, w: Pick<World, "issue" | "keyOf">): { lines: PartLine[]; nothing: string | null } {
  const lines = plan.verdicts.map((v): PartLine => {
    const p = v.part
    const i = p.issue ? w.issue(p.issue) : null
    const what = p.issue ? partText(p, (id) => (id === p.issue ? "it" : w.keyOf(id))) : p.act === "new" ? "file it in Backlog" : "a to-do for you"
    const note = v.is === "done" ? "made already" : v.is === "refused" ? `left out: ${v.why}` : null
    return { part: p, issue: p.issue, key: p.issue ? (i?.key ?? w.keyOf(p.issue)) : "", title: p.issue ? (i?.title ?? "") : p.value, what, note }
  })
  return { lines, nothing: plan.may === "none" ? plan.why : null }
}

/** What accepting did (Actions.acceptSuggestion): the parts made, those the board refused or that went
 *  with one, and those the rule left out. */
export type AcceptedParts = { did: Part[]; notDone: { part: Part; why: string }[]; leftOut: Refused[] }

/** An issue as the parts made of it leave it: where a move put it, who an assign or a move to Todo
 *  named. The store may not have caught up yet when the bottom line is written. */
export function afterParts(i: Issue, parts: Part[]): Issue {
  let out = i
  for (const p of parts) {
    if (p.issue !== i.id) continue
    if (p.act === "assign") out = { ...out, agent: p.value }
    if (p.act === "move") {
      const [to, profile] = p.value.split(" ") as [Status, string | undefined]
      out = { ...out, status: to, agent: profile && !out.agent ? profile : out.agent }
    }
  }
  return out
}

/** The cap each issue ready to start waits on, with the room counted as the runner counts it (toStart):
 *  the ready ones in start order, each taking a place while there is one, so of several started at once
 *  under a limit of one, only the first starts now. `issues`: the board, as the parts leave it. Null for
 *  one that has room. */
export function fullsInTurn(issues: Issue[], f: StartFacts): Map<string, Cap | null> {
  const busy = taken(issues, f)
  const out = new Map<string, Cap | null>()
  for (const i of issues.filter((x) => ready(x, f)).sort(startOrder(f.rank))) {
    const full = fullCap(busy, i, f)
    out.set(i.id, full)
    if (!full) for (const c of capsOf(i, f)) busy.set(c.key, (busy.get(c.key) ?? 0) + 1)
  }
  return out
}

/** Whether a part decides who starts an issue, or when: an assign, or a move to Todo or Backlog. Its
 *  issue's line then says it in the words A and `>` use (watcher's startNote: `claude starts now`). */
const startish = (p: Part) => p.act === "assign" || (p.act === "move" && ["todo", "backlog"].includes(p.value.split(" ")[0] ?? ""))

/** The bottom line after `y`: what was done, issue by issue (an issue started or put back says so as A
 *  and `>` say it, `startWords`), then what was left out and why; or, with nothing done, why not. */
export function acceptedNote(s: Suggestion, r: AcceptedParts, o: { keyOf: (id: string) => string; startWords: (id: string) => string | null }): { text: string; bad: boolean } {
  const said: string[] = []
  for (const id of [...new Set(r.did.map((p) => p.issue ?? ""))]) {
    const parts = r.did.filter((p) => (p.issue ?? "") === id)
    const words = id && parts.some(startish) ? o.startWords(id) : null
    const rest = words ? parts.filter((p) => !startish(p)) : parts
    if (words) said.push(`${o.keyOf(id)}: ${words}`)
    said.push(...rest.map((p) => partText(p, o.keyOf)))
  }
  const notDone = r.notDone.map((x) => `${partText(x.part, o.keyOf)} (${x.why})`).join("; ")
  const leftOut = r.leftOut.length ? [`left out: ${refusedText(r.leftOut, o.keyOf)}`] : []
  if (!said.length && !r.notDone.length) return { text: [`${s.key}: every change was made already`, ...leftOut].join(" · "), bad: false }
  if (!said.length) return { text: [`${s.key} not done: ${notDone}`, ...leftOut].join(" · "), bad: true }
  return { text: [`${s.key}: ${said.join("; ")}`, ...(notDone ? [`not done: ${notDone}`] : []), ...leftOut].join(" · "), bad: !!notDone }
}
