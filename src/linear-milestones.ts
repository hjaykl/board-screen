// Linear's project milestones as the board's (DEV-16779). At work a board project is one Linear
// project, whose milestones are the team's, so a board milestone is made from Linear's rather than by
// hand: an import (Actions.importIssue), `issue milestone linear <project>` and the look
// (src/runner/linear.ts) all come here. Nothing is written to Linear.
//
// What it keeps to:
// - A board milestone made from Linear's carries its UUID, `linear.milestone=<UUID>` on its reply, and
//   is found by it, so a rename in Linear doesn't make a second. A hand-made one of the same name, with
//   no Linear milestone yet, is taken as Linear's (labelled, nothing else changed) rather than doubled.
// - Made from Linear's: its name, its description on one line as the "done when" line (none: none),
//   its target date, and a place that keeps Linear's order among the project's milestones from Linear
//   (placeOf); hand-made ones stay where they are.
// - An issue's move between Linear milestones is followed by the look (milestoneMove) unless its
//   milestone here was changed here: an issue's `linear.milestone` is the one Linear had when last
//   read, so a board milestone that is still that one's is Linear's to move, and any other is Jacob's.

import type { LinearMilestone } from "./linear"
import {
  inOrder,
  type Milestone,
  milestoneSlug,
  reorder,
} from "./model"
import type { Store } from "./store"
import { whyOf } from "./writes"
import {
  milestoneReply,
  renumber,
} from "./milestone-writes"
import {
  KIND,
  KINDS,
  type Label,
  LINEAR_MILESTONE,
  LINEAR_MILESTONE_AWAY,
  MILESTONE,
  ORDER,
  TARGET,
} from "./labels"

/** The most characters a milestone's name and "done when" line take from Linear: well inside the
 *  board's 10,000 a message, which would refuse the milestone otherwise (DEV-16779 review 1). */
const NAME_MAX = 200
const DONE_WHEN_MAX = 2_000
/** `text` on one line, cut with `…` to `n` characters, never through a surrogate pair. */
function oneLine(text: string, n: number): string {
  const s = text.replace(/\s+/g, " ").trim()
  return s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`
}
/** A Linear milestone's name as a board milestone takes it: on one line, cut to fit. */
const nameOf = (m: LinearMilestone) => oneLine(m.name, NAME_MAX) || "Milestone"
/** Its "done when" line: Linear's description, on one line, cut to fit; empty when it has none. */
export const doneWhenOf = (m: LinearMilestone) => oneLine(m.description, DONE_WHEN_MAX)

/** Whether Linear's milestone `id`, in the Linear project named `linearProject`, is one board project
 *  `project`'s to make or take: the config's map sends that Linear project there, or a board milestone
 *  made from it is there already. Not: an issue moved to another Linear project, or a Linear project
 *  imported into the team's strays project, would put its milestones in the wrong one (DEV-16779
 *  review 1), and nothing here deletes a milestone. */
export function belongs(projects: Record<string, string> | undefined, project: string, linearProject: string, board: Milestone[], id: string): boolean {
  return projects?.[linearProject] === project || fromLinear(board, id) !== null
}

/** The board milestone made from Linear's `id` among `board` (a project's, in order), or null. */
export const fromLinear = (board: Milestone[], id: string): Milestone | null => board.find((m) => m.linear === id) ?? null

/** Where Linear's milestone `id` goes among a project's board milestones (`board`, in order) so that
 *  Linear's order holds (`list`, the Linear project's, in its order): after the nearest before it in
 *  Linear that is on the board; else before the nearest after it that is (after what is before that
 *  one here; null, first); else last (undefined). */
export function placeOf(list: LinearMilestone[], board: Milestone[], id: string): string | null | undefined {
  const at = list.findIndex((m) => m.id === id)
  if (at < 0) return undefined
  for (let n = at - 1; n >= 0; n--) {
    const b = fromLinear(board, list[n]!.id)
    if (b) return b.slug
  }
  for (let n = at + 1; n < list.length; n++) {
    const b = fromLinear(board, list[n]!.id)
    if (b) {
      const i = board.indexOf(b)
      return i > 0 ? board[i - 1]!.slug : null
    }
  }
  return undefined
}

/** The board milestone in `project` for Linear's `lm`: the one made from it; else a hand-made one of
 *  the same name with no Linear milestone, labelled as Linear's; else a new one made from it, placed by
 *  `list()` (the Linear project's milestones, read only then). The reply is keyed
 *  `milestone-<project>-linear-<UUID>`, so a retry after a crash makes one. */
export async function boardMilestone(store: Store, project: string, lm: LinearMilestone, list: () => Promise<LinearMilestone[]>): Promise<{ milestone: Milestone; made: "made" | "taken" | null } | { refused: string }> {
  const root = store.projectRoot(project)
  if (!root) return { refused: `no project ${project} on the board` }
  const all = inOrder(store.milestones(), project)
  const had = fromLinear(all, lm.id)
  if (had) return { milestone: had, made: null }
  const name = nameOf(lm)
  const same = all.find((m) => !m.linear && m.name.toLowerCase() === name.toLowerCase())
  if (same) {
    try {
      await store.changeMilestone(same, null, { [LINEAR_MILESTONE]: lm.id })
    } catch (err) {
      return { refused: `couldn't take ${same.name} as Linear's: ${whyOf(err)}` }
    }
    return { milestone: fromLinear(inOrder(store.milestones(), project), lm.id) ?? { ...same, linear: lm.id }, made: "taken" }
  }
  const slug = milestoneSlug(name, new Set(all.map((m) => m.slug)))
  const last = all.reduce((n, m) => Math.max(n, m.order === Number.MAX_SAFE_INTEGER ? n : m.order), 0)
  const draft: Milestone = { id: "", project, slug, name, doneWhen: doneWhenOf(lm), order: last + 1, target: lm.targetDate, createdAt: "", linear: lm.id }
  const after = placeOf(await list(), all, lm.id)
  const orders = after === undefined ? new Map([[slug, last + 1]]) : reorder([...all, draft], slug, after)
  const moved = await renumber(store, all, orders)
  if ("refused" in moved) return moved
  const labels = {
    [KIND]: KINDS.milestone,
    [MILESTONE]: slug,
    [ORDER]: String(orders.get(slug)),
    [LINEAR_MILESTONE]: lm.id,
    ...(lm.targetDate ? { [TARGET]: lm.targetDate } : {}),
  }
  try {
    await store.postMilestone(root, milestoneReply(name, draft.doneWhen), labels, `milestone-${project}-linear-${lm.id}`)
  } catch (err) {
    return { refused: `the milestone ${name} wasn't made: ${whyOf(err)}` }
  }
  const made = fromLinear(inOrder(store.milestones(), project), lm.id)
  return made ? { milestone: made, made: "made" } : { refused: `the milestone ${name} wasn't made: the board took the reply, but it isn't one of ${project}'s milestones` }
}

/** Brings a Linear project's milestones (`list`, in Linear's order) into a board project (`issue
 *  milestone linear`): each made, or taken, as boardMilestone does; one made before takes Linear's
 *  name, "done when" line and target as they are now; then any out of Linear's order moves after the
 *  one before it in Linear. Hand-made ones aren't touched. What it did, a line each, or why it
 *  stopped (what it did up to then is kept: each step is harmless again). */
export async function bringMilestones(store: Store, project: string, list: LinearMilestone[]): Promise<{ lines: string[] } | { refused: string }> {
  const lines: string[] = []
  for (const lm of list) {
    const r = await boardMilestone(store, project, lm, async () => list)
    if ("refused" in r) return { refused: [...lines, r.refused].join("\n") }
    const m = r.milestone
    if (r.made === "made") lines.push(`made ${m.name} (${m.slug})${m.target ? `, aiming for ${m.target}` : ""}`)
    if (r.made === "taken") lines.push(`${m.name} (${m.slug}) is Linear's ${nameOf(lm)} now`)
    if (r.made !== null) continue
    const text = m.name !== nameOf(lm) || m.doneWhen !== doneWhenOf(lm) ? milestoneReply(nameOf(lm), doneWhenOf(lm)) : null
    const target = m.target === lm.targetDate ? undefined : lm.targetDate
    if (text === null && target === undefined) continue
    const unset: Label[] = target === null ? [TARGET] : []
    try {
      await store.changeMilestone(m, text, target ? { [TARGET]: target } : {}, unset)
    } catch (err) {
      return { refused: [...lines, `${m.name} didn't change: ${whyOf(err)}`].join("\n") }
    }
    const said = [...(m.name !== nameOf(lm) ? [`named ${nameOf(lm)}`] : []), ...(m.doneWhen !== doneWhenOf(lm) ? ["its done-when line is Linear's"] : []), ...(target !== undefined ? [target ? `aiming for ${target}` : "no target"] : [])]
    lines.push(`${m.name} (${m.slug}): ${said.join(", ")}`)
  }
  let before: Milestone | null = null
  for (const lm of list) {
    const all = inOrder(store.milestones(), project)
    const m = fromLinear(all, lm.id)
    if (!m) continue
    if (before && all.indexOf(m) < all.findIndex((x) => x.slug === before!.slug)) {
      const moved = await renumber(store, all, reorder(all, m.slug, before.slug))
      if ("refused" in moved) return { refused: [...lines, moved.refused].join("\n") }
      lines.push(`${m.name} moved after ${before.name}, as in Linear`)
    }
    before = fromLinear(inOrder(store.milestones(), project), lm.id)
  }
  return { lines }
}

/** An issue as a move between Linear milestones takes it (milestoneMove). */
export type Moving = {
  id: string
  key: string
  /** Its Linear key, for the words. */
  linear: string | null
  /** Its `linear.at` before this look, which keys the event: a move back later is a new one. */
  linearAt: string
  /** Its `linear.milestone`: the Linear milestone its milestone here last followed (or agreed with, or
   *  was kept against as set here), null for none or before the board read them. */
  had: string | null
  /** Its `linear.milestone.away`: a Linear milestone it is in that its project here doesn't take,
   *  said once already. */
  away: string | null
  /** Its own milestone label, and its parent's milestone (milestoneOf), here. */
  own: string | null
  inherited: string | null
  /** Its project here (its own or its parent's), and that project's milestones in order; the one
   *  Linear's new milestone is is among them already (boardMilestone) when it is `ours` (belongs). */
  project: string | null
  board: Milestone[]
  ours: boolean
}

/** What Linear's milestone for an issue now (`now`) means here, when it isn't the one it had: an event
 *  in its thread (kind=linear, keyed `linear:<ID>:milestone:<UUID or none>:<linear.at>`), and its
 *  milestone here following, unless it was set here.
 *  - Set here is the issue's own label not being the milestone Linear last gave (`had`'s), whatever
 *    its parent is in now (review 3); with no label, only an issue that takes none from a parent
 *    either, whose milestone Linear gave was taken off here. A sub-issue with no label of its own,
 *    taking its parent's, set nothing (review 2). A label from before a project change (naming no
 *    milestone here, or with `had`'s milestone not here at all) is a stray, not a choice.
 *  - Followed, kept as set here, or agreed with: `linear.milestone` moves to Linear's, and
 *    `linear.milestone.away` goes. A sub-issue whose parent is in the same milestone takes it from its
 *    parent rather than a label of its own, so progress counts it once.
 *  - A milestone the board can't take (no project here, or another board project's: `ours`) is said
 *    once, in `linear.milestone.away`, and `linear.milestone` stays the one its milestone here came
 *    from, so a project given later, or a move back, is followed as from there (review 2). Silent, and
 *    nothing recorded, when the board never had a Linear milestone for it.
 *  Null when there's nothing to do. */
export function milestoneMove(w: Moving, now: LinearMilestone | null): { events: { key: string; text: string }[]; set: Record<string, string>; unset: Label[] } | null {
  if ((now?.id ?? null) === w.had) return w.away ? { events: [], set: {}, unset: [LINEAR_MILESTONE_AWAY] } : null
  const k = w.linear ?? "Its Linear issue"
  const name = (slug: string | null) => (slug ? (w.board.find((m) => m.slug === slug)?.name ?? slug) : "no milestone")
  const here = w.own ?? w.inherited
  const head = now ? `${k} ${w.had ? "moved to" : "is in"} the milestone ${nameOf(now)} in Linear` : `${k} is in no milestone in Linear any more`
  const event = (body: string) => [{ key: `linear:${w.id}:milestone:${now?.id ?? "none"}:${w.linearAt}`, text: `${head}\n\n${body}` }]
  if (now && (!w.project || !w.ours)) {
    if (!w.had || w.away === now.id) return null
    return { events: event(!w.project ? `${w.key} has no project here, so it stays in ${name(here)}.` : `That milestone isn't ${w.project}'s here (its Linear project goes elsewhere, or nowhere), so ${w.key} stays in ${name(here)}.`), set: { [LINEAR_MILESTONE_AWAY]: now.id }, unset: [] }
  }
  const set: Record<string, string> = {}
  const unset: Label[] = []
  if (now) set[LINEAR_MILESTONE] = now.id
  else unset.push(LINEAR_MILESTONE)
  if (w.away) unset.push(LINEAR_MILESTONE_AWAY)
  const ownOf = (slug: string | null) => (slug === w.inherited ? null : slug)
  const was = w.had ? (fromLinear(w.board, w.had)?.slug ?? null) : null
  const to = now ? (fromLinear(w.board, now.id)?.slug ?? null) : null
  // A label from before a project change: it names no milestone here, or the milestone Linear last
  // gave isn't here at all, so the label can't be that one (a slug like beta repeats, review 3).
  const stray = w.own !== null && (!w.board.some((m) => m.slug === w.own) || (!!w.had && was === null))
  // Set here: its own label isn't the one Linear last gave (whatever its parent is in now, review 3);
  // with none, only when it takes no milestone from a parent either and Linear gave one (taken off
  // here). A sub-issue with none, taking its parent's, chose nothing.
  const setHere = !stray && (w.own !== null ? w.own !== was : w.inherited === null && was !== null)
  let body: string
  if (!w.project) body = `${w.key} has no project here, so no milestone.`
  else if (here === to && !stray) body = to ? `${w.key} is in ${name(to)} here too.` : `${w.key} is in no milestone here either.`
  else if (setHere) body = `${w.key} stays in ${name(here)} here, as it was set here.`
  else {
    const own = ownOf(to)
    if (own !== w.own) {
      if (own) set[MILESTONE] = own
      else unset.push(MILESTONE)
    }
    const after = own ?? w.inherited
    body = after === to ? (to ? `${w.key} is in ${name(to)} here too.` : `${w.key} leaves ${name(here)} here too.`) : `${w.key} stays in ${name(after)} here, through its parent.`
  }
  return { events: event(body), set, unset }
}
