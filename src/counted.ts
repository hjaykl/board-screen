// Counted suggestions (DEV-14023, step 3 of docs/proposals/lead.md): what the runner suggests by itself,
// with no model, as suggestions labelled by=runner (src/suggestions.ts). Three rules:
//
// 1. Ready, with nobody on it: in Todo, nothing open in its way, no assignee, no agent, and not a parent
//    with open sub-issues (DEV-16591, such a parent, was the only hit on 16 Dec, and wrong), nor one
//    rule 3 suggests moving to Done. In the runner's start order, and only as many as its project (and
//    repo) has room for, those already suggested holding theirs first. Act: assign the default profile.
//    All that are new at one look are one suggestion (PARTS_MAX at most each), so they don't fill Next.
// 2. Waits on a canceled issue, in Todo or later (in Backlog it can wait): it would wait for good. Act:
//    stop waiting on it. One suggestion an issue, as it is a Needs-you row (DEV-1095).
// 3. A parent whose sub-issues are all done but is open itself: what waits on it waits for its own task.
//    Act: move it to Done. Not while its own work is in flight (In Progress, In Review, an agent or a
//    reviewer on it), and not when its own branch has commits not on main: that is the runner's to ask
//    git (src/runner/counted.ts), for the parents found here and those suggested only, and it withdraws
//    a suggestion whose parent's branch gains commits. Until Jacob answers DEV-12184.
//
// Pure: who each rule finds, the parts it suggests and why, and whether a part a rule filed still holds
// (heldNoLonger, which judge applies to every by=runner suggestion: a rule that stops holding takes its
// suggestion away on the next look, and accepting refuses it). The runner's step files what is missing.

import {
  andList,
  type Issue,
  type TaskState,
} from "./model"
import {
  capsOf,
  fullCap,
  type StartFacts,
  startOrder,
  taken,
  toStart,
} from "./starting"
import type { Part } from "./suggestions"

/** Whether an issue has sub-issues (canceled ones aside, as subIssues leaves them out). */
const isParent = (i: Issue, kids: Map<string, Issue[]>) => (kids.get(i.id)?.length ?? 0) > 0

/** Whether an issue is a parent with a sub-issue not yet done: its work is theirs for now, so nobody is
 *  suggested to start it, and `issue next` doesn't list one nobody is on (DEV-14023, DEV-16591). One
 *  whose sub-issues are all done may have work of its own left (its branch not landed). */
export const hasOpenSubs = (i: Issue, kids: Map<string, Issue[]>) => (kids.get(i.id) ?? []).some((k) => k.status !== "done")

/** What the rules read beyond the start facts: what a task's state is (a need's), and whether starting
 *  an issue was dropped and the drop still holds (it holds no room then: else one dropped issue would
 *  keep the next from being suggested for a week). */
export type CountedFacts = StartFacts & {
  taskState: (id: string) => TaskState | null
  dropped?: (i: Issue) => boolean
}

/** Rule 1: the issues ready but for an assignee and not suggested yet, in start order (the current
 *  milestone's first, then oldest first), while their caps have room once the agents at work, the
 *  reviews waiting for room, the assigned issues about to start and the ready ones already suggested
 *  (`suggested`, by ID) have theirs: else each reorder, a milestone changed, would suggest more than
 *  the room. `leaveOut`: parents rule 3 suggests moving to Done. */
export function readyUnassigned(issues: Issue[], kids: Map<string, Issue[]>, f: CountedFacts, o: { suggested?: Set<string>; leaveOut?: Set<string> } = {}): Issue[] {
  // The room as the start rule leaves it this look: taken, then what toStart starts.
  const busy = taken(issues, f)
  const add = (i: Issue) => {
    for (const c of capsOf(i, f)) busy.set(c.key, (busy.get(c.key) ?? 0) + 1)
  }
  for (const i of toStart(issues, f)) add(i)
  const ordered = issues.filter((i) => i.status === "todo" && !i.agent && !f.hasAgent(i) && !f.started(i) && !f.openNeeds(i).length && !hasOpenSubs(i, kids) && !o.leaveOut?.has(i.id) && !f.dropped?.(i)).sort(startOrder(f.rank))
  for (const i of ordered) if (o.suggested?.has(i.id)) add(i)
  const out: Issue[] = []
  for (const i of ordered) {
    if (o.suggested?.has(i.id) || fullCap(busy, i, f)) continue
    add(i)
    out.push(i)
  }
  return out
}

/** Rule 2: in Todo or later (not Done or canceled), the needs of each issue that were canceled. */
export function canceledNeeds(issues: Issue[], f: Pick<CountedFacts, "taskState">): { issue: Issue; needs: string[] }[] {
  return issues.flatMap((i) => {
    if (i.status === "backlog" || i.status === "done" || i.status === "canceled") return []
    const needs = i.needs.filter((n) => f.taskState(n) === "canceled")
    return needs.length ? [{ issue: i, needs }] : []
  })
}

/** Rule 3, as far as the board tells it: parents open but not at work (Todo or Backlog, no agent or
 *  reviewer on them), each of whose sub-issues is done. Whether its branch has commits not on main is
 *  the runner's to ask git. */
export function doneParents(issues: Issue[], kids: Map<string, Issue[]>, f: Pick<StartFacts, "hasAgent" | "reviewing">): Issue[] {
  return issues.filter((i) => (i.status === "todo" || i.status === "backlog") && !i.merging && isParent(i, kids) && kids.get(i.id)!.every((k) => k.status === "done") && !f.hasAgent(i) && !f.reviewing(i))
}

// ---- the parts each rule suggests, and why

/** Rule 1's part for an issue: assign it the default profile. */
export const assignPart = (i: Issue, profile: string): Part => ({ act: "assign", issue: i.id, value: profile })
/** Rule 2's part for a canceled need: stop waiting on it. */
export const unneedPart = (i: Issue, need: string): Part => ({ act: "needs", issue: i.id, value: `-${need}` })
/** Rule 3's part: move the parent to Done. */
export const donePart = (i: Issue): Part => ({ act: "move", issue: i.id, value: "done" })

/** Why, for rule 1's suggestion of these issues. */
export const readyWhy = (issues: Issue[]) =>
  issues.length === 1
    ? `${issues[0]!.key} is in Todo with nothing open in its way and nobody on it, and its project has room for it to start now.`
    : `Each is in Todo with nothing open in its way and nobody on it, and their projects have room for them to start now, in the order the runner starts them.`

/** Why, for rule 2's suggestion: `keyOf` names a task by its ID. */
export const canceledWhy = (i: Issue, needs: string[], keyOf: (id: string) => string) =>
  `${andList(needs.map(keyOf))} ${needs.length === 1 ? "was" : "were"} canceled, so ${i.key} would wait on ${needs.length === 1 ? "it" : "them"} for good and never start.`

/** Why, for rule 3's suggestion. */
export const parentWhy = (i: Issue, kids: Issue[]) =>
  `Its sub-issues (${andList(kids.map((k) => k.key))}) are all done, and its own branch has nothing that isn't on main, so what waits on ${i.key} can go on once it is Done.`

// ---- whether a part a rule filed still holds

/** What a by=runner suggestion's part is refused for once its rule no longer holds, or null while it
 *  does (judge asks, after "made already", so a part made is never refused). Room isn't asked: it only
 *  limits how many are filed. Rule 3's git question is the runner's, which withdraws the suggestion
 *  when the parent's branch gains commits (src/runner/counted.ts), within BRANCH_RECHECK. */
export function heldNoLonger(p: Part, i: Issue | null, w: { taskState(id: string): TaskState | null; kids: Map<string, Issue[]>; keyOf(id: string): string }): string | null {
  if (!i) return null
  if (p.act === "assign") {
    if (i.status !== "todo") return `${i.key} is no longer in Todo`
    // Someone else assigned meanwhile (the same profile is made already): accepting would replace them.
    if (i.agent) return `${i.key} has ${i.agent} on it now`
    const open = i.needs.filter((n) => w.taskState(n) !== "completed")
    if (open.length) return `${i.key} waits on ${andList(open.map(w.keyOf))}`
    if (hasOpenSubs(i, w.kids)) return `${i.key} has open sub-issues now`
    return null
  }
  if (p.act === "needs" && p.value.startsWith("-")) return i.status === "backlog" ? `${i.key} is in Backlog, where it can wait` : null
  if (p.act === "move" && p.value === "done") return i.status === "progress" || i.status === "review" ? `${i.key}'s own work is in flight` : null
  return null
}
