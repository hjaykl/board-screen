// The look in Linear (DEV-13125, from DEV-12679's proposal, docs/proposals/linear.md sections 4 and
// 5): every 5 minutes, for each open board issue imported from Linear (`linear.id`, no `linear.gone`),
// what changed there comes into its thread as events, and what may change the work (canceled, done,
// reassigned from Jacob) becomes a question in Needs you (`linear.ask`). The rule is src/linear-look.ts;
// this reads Linear and writes the board. Nothing moves by itself and nothing is written to Linear.
//
// A look, in order:
// 1. An issue with no `linear.at` is an import that stopped before its comments: it is finished as an
//    import finishes one (src/linear-finish.ts: the keyed event, then `linear.at`).
// 2. One look (Linear.look: every page read, or it throws and nothing moves) from the oldest
//    `linear.at`, then for each issue its events, each keyed, and then one label write that moves its
//    `linear.at`, never past the look's `asOf` (with any question, written before `linear.at` passes
//    its entry). A runner stopped in between reads the same again and the keys stop a second post. An
//    issue missing from the complete answer gets one event and `linear.gone`. A move between Linear
//    milestones (DEV-16779) goes in the same write: the board milestone made from the new one first,
//    then the issue's milestone here follows, unless it was changed here (src/linear-milestones.ts).
// It runs beside the look (as the log's export does), so a slow Linear doesn't hold the runner up.
// A Linear it can't read is said once, in its tab and the heartbeat's `linear` (never as the runner's
// error, which would fail a new version's trial), and tried again at the next look in 5 minutes, never
// in a loop; a key missing or refused, or the rate limit, `linear` already says (Linear.problems).

import {
  LinearError,
  type LinearLooked,
} from "../linear"
import {
  belongs,
  boardMilestone,
  milestoneMove,
} from "../linear-milestones"
import { finishImport } from "../linear-finish"
import {
  askedList,
  lookAt,
  type Looked,
  missing,
  nextList,
  type Watched,
} from "../linear-look"
import {
  inOrder,
  type Issue,
  type Milestone,
  milestoneOf,
  projectOf,
} from "../model"
import { whyOf } from "../writes"
import {
  type Ctx,
  linearOn,
} from "./context"
import {
  KIND,
  KINDS,
  LINEAR,
  LINEAR_ASK_KEY,
  LINEAR_ASK_NEXT,
  LINEAR_ASKED,
  LINEAR_AT,
  LINEAR_GONE,
  LINEAR_ID,
  LINEAR_MILESTONE,
  LINEAR_MILESTONE_AWAY,
  MILESTONE,
} from "../labels"

/** How often it looks (the proposal: about 12 requests an hour, well inside Linear's limits). */
export const LINEAR_EVERY = 5 * 60_000

/** Starts a look in Linear when one is due and none is under way: at the runner's first look, then
 *  every LINEAR_EVERY. Without the config's `linear` entry, never. */
export function lookInLinear(c: Ctx, now = Date.now()) {
  if (!linearOn(c.config) || c.linearLook || (c.linearNext ?? 0) > now) return
  c.linearNext = now + LINEAR_EVERY
  c.linearLook = look(c)
    .then(() => {
      if (c.linearDown) c.log("Linear answers again")
      c.linearDown = null
    })
    .catch((err) => unreachable(c, err))
    .finally(() => (c.linearLook = null))
}

/** Says once why Linear couldn't be read, in its tab and in the heartbeat's `linear` (linearProblems),
 *  never as the runner's error: a trial fails a new version on any error (src/update.ts), and Linear
 *  offline, or a query it refuses, isn't the new version's fault (as GitHub's start check has it). A
 *  key or a rate limit is already there (Linear.problems). */
function unreachable(c: Ctx, err: unknown) {
  if (err instanceof LinearError && (err.trouble === "key" || err.trouble === "rate")) return
  const said = err instanceof Error ? err.message : String(err)
  const why = /^couldn't reach Linear: /.test(said) ? `Linear unreachable: ${said.replace(/^couldn't reach Linear: /, "")}` : /^Linear /.test(said) ? said : `Linear: ${said}`
  if (c.linearDown === why) return
  c.linearDown = why
  c.warn(why)
}

/** What the heartbeat's `linear` says: what stops Linear's calls (a key, a rate limit), then why the
 *  last look couldn't read it, until one can. */
export const linearProblems = (c: Ctx): string[] => (linearOn(c.config) ? [...c.deps.linear.problems(), ...(c.linearDown ? [c.linearDown] : [])] : [])

/** The open issues the look follows: imported (`linear.id`), not gone, not Done or canceled. */
const followed = (c: Ctx): Issue[] => c.store.issues().filter((i) => i.status !== "done" && i.status !== "canceled" && c.store.labelOf(i.id, LINEAR_ID) && !c.store.labelOf(i.id, LINEAR_GONE))

async function look(c: Ctx) {
  const linear = c.deps.linear
  for (const issue of followed(c).filter((i) => !c.store.labelOf(i.id, LINEAR_AT))) {
    const uuid = c.store.labelOf(issue.id, LINEAR_ID)!
    let read
    try {
      read = await linear.issue(uuid)
    } catch (err) {
      if (err instanceof LinearError && err.trouble === "notFound") {
        await apply(c, issue, missing(watched(c, issue)))
        continue
      }
      throw err // Linear can't be read: nothing more this look
    }
    const done = await finishImport(c.store, issue, read, issue.createdAt)
    if (done && typeof done === "object") c.fail(`${issue.key}: ${done.refused}`)
    else if (done) c.log(`${issue.key}: finished its import: ${done}`)
  }
  const issues = followed(c).filter((i) => c.store.labelOf(i.id, LINEAR_AT))
  if (!issues.length) return
  const all = issues.map((i) => watched(c, i))
  const since = all.map((w) => w.linearAt).reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a))
  const me = (await linear.viewer()).id!
  const found = await linear.look([...new Set(issues.map((i) => c.store.labelOf(i.id, LINEAR_ID)!))], since)
  for (const [n, issue] of issues.entries()) {
    const w = all[n]!
    const uuid = c.store.labelOf(issue.id, LINEAR_ID)!
    const looked = found.issues.get(uuid)
    if (!looked) {
      await apply(c, issue, missing(w))
      continue
    }
    const r = lookAt(w, looked, found.comments, me, found.asOf)
    const moved = await milestoneMoved(c, issue, w, looked, found.issues)
    await apply(c, issue, moved ? { events: [...r.events, ...moved.events], set: { ...r.set, ...moved.set }, unset: [...r.unset, ...moved.unset] } : r)
  }
}

/** A move between Linear milestones (DEV-16779), when Linear's for the issue now isn't its
 *  `linear.milestone`: the board milestone made from the new one first when it is its project's
 *  (belongs; boardMilestone, placed by its Linear project's milestones), then what milestoneMove says,
 *  written in the issue's one label write with the rest of its look. The issue is read again just
 *  before, so a milestone Jacob set while Linear was read counts as set here (review 1). A parent whose
 *  milestone here moves first gives its sub-issues that took the old one from it, and that Linear still
 *  has there, a label of their own (keepSubs). A board milestone that can't be made is said, and the
 *  move waits for the next look (its `linear.milestone` unmoved); a Linear that can't be read throws,
 *  as the look's own reads do. */
async function milestoneMoved(c: Ctx, issue: Issue, w: Watched, looked: LinearLooked, read: Map<string, LinearLooked>) {
  const had = c.store.labelOf(issue.id, LINEAR_MILESTONE)
  const away = c.store.labelOf(issue.id, LINEAR_MILESTONE_AWAY)
  const now = looked.milestone
  if ((now?.id ?? null) === had && !away) return null
  const byId = { get: (id: string) => c.store.find(id) ?? undefined }
  const project = projectOf(issue, byId)
  const ours = !!now && !!project && !!looked.project && belongs(c.config.linear?.projects, project, looked.project.name, inOrder(c.store.milestones(), project), now.id)
  if (now && project && ours) {
    const made = await boardMilestone(c.store, project, now, () => c.deps.linear.milestones(looked.project!.id))
    if ("refused" in made) {
      c.fail(`${issue.key} moved to the milestone ${now.name} in Linear, but ${made.refused}`)
      return null
    }
    if (made.made === "made") c.log(`made the milestone ${made.milestone.name} in ${project} from Linear's, for ${issue.key}`)
    if (made.made === "taken") c.log(`${made.milestone.name} in ${project} is Linear's ${now.name} now, for ${issue.key}`)
  }
  const fresh = c.store.find(issue.id) ?? issue
  const parent = fresh.parent ? c.store.find(fresh.parent) : null
  const board = project ? inOrder(c.store.milestones(), project) : []
  const r = milestoneMove({ id: fresh.id, key: fresh.key, linear: w.linear, linearAt: w.linearAt, had, away, own: fresh.milestone, inherited: parent ? milestoneOf(parent, byId) : null, project, board, ours }, now)
  if (!r || !(MILESTONE in r.set || r.unset.includes(MILESTONE))) return r
  const kept = await keepSubs(c, fresh, milestoneOf(fresh, byId), board, read)
  if (!kept) return null // one couldn't be kept: the parent waits for the next look, or it would take it along
  if (kept.length) r.events[0]!.text += `\n\n${kept.join(", ")} ${kept.length === 1 ? "stays" : "stay"} there, as in Linear.`
  return r
}

/** The open sub-issues of `parent` that take their milestone from it (none of their own), whose
 *  milestone here is `was` and whose `linear.milestone` is the Linear milestone `was` came from: each
 *  gets `milestone=<was>` of its own, before the parent's moves, so it doesn't move with it (DEV-16779
 *  review 1). One Linear has moved too goes from there at its own turn: its label is Linear's, so
 *  it follows rather than counting as set here (review 3). Harmless again: one with a label is left.
 *  The keys of those this look still found there (`read`, by UUID; else their `linear.milestone`), for
 *  the parent's event (review 2); null when one couldn't be labelled (said). */
async function keepSubs(c: Ctx, parent: Issue, was: string | null, board: Milestone[], read: Map<string, LinearLooked>): Promise<string[] | null> {
  const from = was ? board.find((m) => m.slug === was)?.linear : null
  if (!was || !from) return []
  const out: string[] = []
  for (const k of c.store.issues().filter((i) => i.parent === parent.id && !i.milestone && i.status !== "done" && i.status !== "canceled" && c.store.labelOf(i.id, LINEAR_MILESTONE) === from)) {
    try {
      await c.label(k.id, { [MILESTONE]: was }, [])
      if (stillIn(c, k, read) === from) out.push(k.key)
    } catch (err) {
      c.fail(`couldn't keep ${k.key} in its milestone, so ${parent.key}'s milestone waits: ${whyOf(err)}`)
      return null
    }
  }
  return out
}

/** The Linear milestone a sub-issue is in now: this look's read of it when it read it (a sub-issue that
 *  moved with its parent says so here before its own turn, review 2), else its `linear.milestone`. */
function stillIn(c: Ctx, i: Issue, read: Map<string, LinearLooked>): string | null {
  const looked = read.get(c.store.labelOf(i.id, LINEAR_ID) ?? "")
  return looked ? (looked.milestone?.id ?? null) : c.store.labelOf(i.id, LINEAR_MILESTONE)
}

/** An issue as the look's rule takes it, from its labels. */
function watched(c: Ctx, issue: Issue): Watched {
  const l = (k: string) => c.store.labelOf(issue.id, k)
  return { id: issue.id, key: issue.key, linear: l(LINEAR), linearAt: l(LINEAR_AT) ?? issue.createdAt, ask: issue.linearAsk && { ...issue.linearAsk, hash: l(LINEAR_ASK_KEY) }, next: nextList(l(LINEAR_ASK_NEXT)), asked: askedList(l(LINEAR_ASKED)) }
}

/** Posts an issue's events, in order and keyed, then writes its labels: what moves `linear.at` comes
 *  only after every event it covers is on the board. One that fails is said, and leaves the issue as
 *  it was for the next look; the other issues carry on. */
async function apply(c: Ctx, issue: Issue, r: Looked) {
  try {
    for (const e of r.events) await c.reply(issue.id, e.text, { [KIND]: KINDS.linear }, e.key)
    if (Object.keys(r.set).length || r.unset.length) await c.label(issue.id, r.set, r.unset)
  } catch (err) {
    c.fail(`couldn't bring ${issue.key}'s changes from Linear: ${whyOf(err)}`)
  }
}
