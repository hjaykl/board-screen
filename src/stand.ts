// Where things stand (DEV-1095, docs/proposals/lead.md "Where things stand"): the one dim line Home's
// Next block shows when it has no suggestions, and under one or two, so Next never just goes blank
// (Jacob, 2026-12-16: "the block always says where things stand"). The lead's brief has the same line
// (DEV-135), so the runner imports this too: it is in src/, never src/ui/.
//
// Pure: over the issues, what waits on what and the start facts (src/starting.ts), with no agent's turn
// and nothing filed on the board. The first of five that is true:
//   1. something in Todo waits on work in flight: wait for it to land
//   2. what it waits on is Jacob's move, above in Needs you
//   3. something is ready, but there is no room
//   4. nothing is running and nothing is ready, with a backlog
//   5. anything else
// The line is never a promise the runner won't keep: an issue it says "starts" has an agent assigned,
// no failed start, nothing in its way but what the line names, and room once that lands (else it says
// "once there is room"). Work it waits on counts as in flight only when that work can finish by itself:
// an issue in Todo waiting on Backlog can't.

import { hasOpenSubs } from "./counted"
import {
  andList,
  type Issue,
  subIssues,
} from "./model"
import {
  atWork,
  type Cap,
  capsOf,
  ready,
  reviewerAtWork,
  type StartFacts,
  startOrder,
  taken,
} from "./starting"

/** What the rule reads: the start facts, and what a need is. */
export type StandFacts = StartFacts & {
  /** The issue with this ID, as held; null for anything else (a to-do, one not held here). */
  issue: (id: string) => Issue | null
  /** An issue's or a to-do's key, by ID. */
  keyOf: (id: string) => string
  /** Whether it is Jacob's move: an issue in Needs you (a suggestion's row there included), or a to-do of
   *  his an issue waits on. */
  yours: (id: string) => boolean
}

/** Which of the five rules gave the line, and the line. */
export type Stand = { rule: 1 | 2 | 3 | 4 | 5; text: string }

/** Where things stand: the first of the five that is true. */
export function whereThingsStand(issues: Issue[], f: StandFacts): Stand {
  const kids = subIssues(issues)
  // A parent with open sub-issues and nobody on it isn't work to start: its sub-issues are (DEV-16591,
  // as `issue next` and src/counted.ts leave it out). One with an agent the runner does start.
  const work = issues.filter((i) => !(!i.agent && hasOpenSubs(i, kids)))
  return waitFor(issues, work, f) ?? waitForRoom(issues, f) ?? idle(issues, work, f)
}

/** Whether an issue the line names would start once nothing it waits on is open: it has an agent
 *  assigned and its last start didn't fail (that one waits for A again). */
const starts = (i: Issue, f: StandFacts) => !!i.agent && !f.failed(i)

/** Work in flight: an issue being worked or reviewed, or in Todo with an agent that will start because
 *  what it waits on is in flight too. What is Jacob's move is never in flight: rule 2 says it. `seen`
 *  stops a loop of needs. */
function inFlight(id: string, f: StandFacts, seen = new Set<string>()): boolean {
  if (f.yours(id) || seen.has(id)) return false
  const i = f.issue(id)
  if (!i || i.parked) return false // parked (DEV-17906): it lands once Jacob opens its PR (O), his move
  if (i.status === "progress" || i.status === "review") return true
  seen.add(id)
  return i.status === "todo" && starts(i, f) && f.openNeeds(i).every((n) => inFlight(n, f, seen))
}

/** Rules 1 and 2: issues in Todo whose open needs are all in flight or Jacob's move, grouped by what
 *  they wait on, so an issue that waits on two names both. Rule 1 (only work in flight) comes before
 *  rule 2 (one of them his); within a rule, the group that lets the most start, then the runner's
 *  start order of its first issue. A need in Backlog, canceled or not held here isn't waited for:
 *  waiting doesn't help, so those issues are left out. */
function waitFor(issues: Issue[], work: Issue[], f: StandFacts): Stand | null {
  const order = startOrder(f.rank)
  const groups = new Map<string, { needs: string[]; issues: Issue[]; his: boolean }>()
  for (const i of work.filter((x) => x.status === "todo" && !f.hasAgent(x)).sort(order)) {
    const needs = [...f.openNeeds(i)].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
    const mine = (n: string) => f.yours(n) || parkedOne(n, f)
    if (!needs.length || !needs.every((n) => mine(n) || inFlight(n, f))) continue
    const key = needs.join(",")
    const g = groups.get(key) ?? groups.set(key, { needs, issues: [], his: needs.some(mine) }).get(key)!
    g.issues.push(i)
  }
  const best = [...groups.values()].sort((a, b) => Number(a.his) - Number(b.his) || b.issues.length - a.issues.length || order(a.issues[0]!, b.issues[0]!))[0]
  if (!best) return null
  const then = thenText(best.issues, roomAfter(issues, best.needs, f), f)
  const keys = best.needs.map(f.keyOf)
  if (!best.his) return { rule: 1, text: `Wait for ${andList(keys)} to land, then ${then}` }
  const his = best.needs.filter(f.yours)
  // Parked work (DEV-17906) is his move too, but has no Needs-you row to point at: it's said here.
  const parked = best.needs.filter((n) => !f.yours(n) && parkedOne(n, f))
  const issuesOnly = best.needs.every((n) => f.issue(n))
  const all = his.length + parked.length === best.needs.length
  const once = best.needs.length === 1 ? `it ${issuesOnly ? "lands" : "is done"}` : `${all ? "they" : andList(keys)} ${issuesOnly ? "land" : "are done"}`
  const says = [
    ...(his.length ? [`${andList(his.map(f.keyOf))} ${his.length === 1 ? "waits" : "wait"} on you above`] : []),
    ...(parked.length ? [`${andList(parked.map(f.keyOf))} ${parked.length === 1 ? "is" : "are"} parked: O opens ${parked.length === 1 ? "its pull request" : "their pull requests"}`] : []),
  ]
  return { rule: 2, text: `${says.join("; ")}; once ${once}, ${then}` }
}

/** What happens once the wait is over: those with an agent start, as many as there is room for
 *  (`room` takes a place, or says there is none); the rest once there is room; those without an agent,
 *  he starts (A). */
function thenText(waiting: Issue[], room: (i: Issue) => boolean, f: StandFacts): string {
  const assigned = waiting.filter((i) => starts(i, f))
  const on = assigned.filter(room).map((i) => i.key)
  const later = assigned.map((i) => i.key).filter((k) => !on.includes(k))
  const off = waiting.filter((i) => !starts(i, f)).map((i) => i.key)
  const verb = (n: number) => (n === 1 ? "starts" : "start")
  const said = [
    ...(on.length ? [`${andList(on)} ${verb(on.length)}`] : []),
    ...(later.length ? [on.length ? `${andList(later)} once there is room` : `${andList(later)} ${verb(later.length)} once there is room`] : []),
    ...(off.length ? [`start ${andList(off)}`] : []),
  ]
  return said.join(", and ")
}

/** The room there will be once `landing` lands, counted as the runner counts it over the board as it
 *  will be then: the landing ones Done (holding no place, with no review waiting and nothing to start),
 *  then the agents at work and the reviews waiting for room, which go before any start (taken, as
 *  toReview, DEV-13287), then the issues ready now, in start order. Gives a function that takes a place
 *  for an issue, or says there is none. */
function roomAfter(issues: Issue[], landing: string[], f: StandFacts): (i: Issue) => boolean {
  const gone = new Set(landing)
  const after = issues.map((i) => (gone.has(i.id) ? { ...i, status: "done" as const, reviewDue: null } : i))
  const busy = taken(after, f)
  const add = (i: Issue) => capsOf(i, f).forEach((c) => busy.set(c.key, (busy.get(c.key) ?? 0) + 1))
  const fits = (i: Issue) => capsOf(i, f).every((c) => (busy.get(c.key) ?? 0) < c.max)
  for (const i of after.filter((x) => ready(x, f)).sort(startOrder(f.rank))) if (fits(i)) add(i)
  return (i) => (fits(i) ? (add(i), true) : false)
}

/** Rule 3: an issue ready to start that the runner doesn't start now, because a cap is full once the
 *  reviews waiting for room and the ready ones before it have theirs (as toStart counts): the next in
 *  line, and that cap. */
function waitForRoom(issues: Issue[], f: StandFacts): Stand | null {
  const busy = taken(issues, f)
  for (const i of issues.filter((x) => ready(x, f)).sort(startOrder(f.rank))) {
    const caps = capsOf(i, f)
    const full = caps.find((c) => (busy.get(c.key) ?? 0) >= c.max)
    if (full) return { rule: 3, text: `Wait for room (${roomText(full, busy.get(full.key) ?? 0)}), then ${i.key} starts` }
    for (const c of caps) busy.set(c.key, (busy.get(c.key) ?? 0) + 1)
  }
  return null
}

/** `3 of 3 agents at work`, and on a repo's cap, which repo's. */
const roomText = (cap: Cap, n: number) => `${n} of ${cap.max} agents at work${cap.kind === "repo" ? ` on the ${cap.name} repo` : ""}`

/** Rules 4 and 5: nothing running and nothing ready, with a backlog, says the room and the backlog;
 *  anything else, that there is nothing to suggest, with how many agents are at work. */
function idle(issues: Issue[], work: Issue[], f: StandFacts): Stand {
  const working = issues.filter((i) => atWork(i, f)).length + issues.filter((i) => reviewerAtWork(i, f)).length
  const readyAny = work.some((i) => i.status === "todo" && !f.hasAgent(i) && !f.openNeeds(i).length)
  const backlog = issues.filter((i) => i.status === "backlog")
  if (!working && !readyAny && backlog.length) {
    const room = [...new Set(backlog.map(f.group))].reduce((n, g) => n + f.max(g), 0)
    return { rule: 4, text: `Nothing is running: room for ${room}, ${backlog.length} in Backlog` }
  }
  return { rule: 5, text: `No suggested actions right now${working ? ` · ${working} ${working === 1 ? "agent" : "agents"} at work` : ""}` }
}

/** Whether a need is parked work (DEV-17906): approved, waiting for Jacob to open its PR (O). */
const parkedOne = (id: string, f: StandFacts) => !!f.issue(id)?.parked
