// Counted suggestions, the runner's side (DEV-14023; the rules are src/counted.ts): on each look, file
// as by=runner what the three rules find and no open suggestion has yet: the issues ready but for an
// assignee as one suggestion, each canceled need's issue as one, each done parent as one. A part Jacob
// dropped, while the drop holds, isn't filed again; withdrawing one whose rule stops holding is the
// suggestions' look (keepSuggestions, through judge).
//
// Cheap, since the look runs every second: one pass over the issues, the board asked only to file or
// withdraw, and git asked only about a done parent, again only when it or its sub-issues change or
// every few minutes.

import {
  assignPart,
  canceledNeeds,
  canceledWhy,
  type CountedFacts,
  doneParents,
  donePart,
  parentWhy,
  readyUnassigned,
  readyWhy,
  unneedPart,
} from "../counted"
import {
  type Issue,
  subIssues,
} from "../model"
import {
  dropOf,
  droppedAt,
  lineOf,
  mayFile,
  type Part,
  PARTS_MAX,
  suggestionLabels,
  worldOf,
} from "../suggestions"
import {
  forGood,
  persist,
  whyOf,
} from "../writes"
import * as worktrees from "../worktrees"
import type { Ctx } from "./context"
import { startFacts } from "./starts"
import { withdraw } from "./suggestions"

/** How long git's answer about a done parent's branch holds while nothing about it changes: a commit
 *  on it changes neither, so an open suggestion to move it to Done is withdrawn within this. */
export const BRANCH_RECHECK = 5 * 60e3

const profiles = (c: Ctx) => Object.keys(c.config.profiles)
const defaultProfile = (c: Ctx) => c.config.defaultProfile ?? profiles(c)[0] ?? ""

/** Files what the counted rules find that isn't open or dropped already, and withdraws the runner's
 *  move of a parent to Done once its branch has commits not on main. */
export async function countSuggestions(c: Ctx, now = Date.now()) {
  const issues = c.store.issues()
  if (!issues.length) return
  const kids = subIssues(issues)
  const all = c.store.suggestions()
  const ended = all.filter((s) => s.ended)
  const opened = all.filter((s) => !s.ended)
  // What an open suggestion makes already, of anyone's: the same change isn't filed twice.
  const open = new Set(opened.flatMap((s) => s.parts.map((p) => dropOf(p).what)))
  const fresh = (p: Part) => !open.has(dropOf(p).what) && !droppedAt(p, ended, now)
  const profile = defaultProfile(c)
  const f: CountedFacts = { ...startFacts(c), taskState: (id) => c.store.taskState(id), dropped: (i) => !!droppedAt(assignPart(i, profile), ended, now) }

  // 3, first: the parents it suggests moving to Done (open already, or to file), which rule 1 leaves
  // out; one whose branch has gained commits is withdrawn, and one Jacob dropped is rule 1's again.
  const toDone: Issue[] = []
  const suggestedDone = new Set<string>()
  for (const parent of doneParents(issues, kids, f)) {
    const part = donePart(parent)
    const mine = opened.find((s) => s.by === "runner" && s.parts.some((p) => dropOf(p).what === dropOf(part).what))
    if (!mine && !fresh(part)) {
      if (open.has(dropOf(part).what)) suggestedDone.add(parent.id) // someone else's
      continue
    }
    if (await branchAhead(c, parent, kids.get(parent.id)!, now)) {
      if (mine) await withdraw(c, mine, `${parent.key}'s branch ${c.store.branchOf(parent.id)} has commits not on main, so it still has to land`, now).catch((err) => c.fail(`couldn't withdraw ${mine.key}: ${whyOf(err)}`))
      continue
    }
    suggestedDone.add(parent.id)
    if (!mine) toDone.push(parent)
  }

  // 1. Ready, with nobody on it: those new at this look, PARTS_MAX to a suggestion; those suggested
  // already hold their room first.
  const suggested = new Set(opened.flatMap((s) => s.parts.filter((p) => p.issue && (p.act === "assign" || (p.act === "move" && p.value.startsWith("todo")))).map((p) => p.issue!)))
  const ready = profile ? readyUnassigned(issues, kids, f, { suggested, leaveOut: suggestedDone }).filter((i) => fresh(assignPart(i, profile))) : []
  for (let at = 0; at < ready.length; at += PARTS_MAX) {
    const some = ready.slice(at, at + PARTS_MAX)
    await file(c, some.map((i) => assignPart(i, profile)), readyWhy(some), now)
  }

  // 2. Waits on a canceled issue: one an issue.
  for (const { issue, needs } of canceledNeeds(issues, f)) {
    const left = needs.filter((n) => fresh(unneedPart(issue, n)))
    if (left.length) await file(c, left.map((n) => unneedPart(issue, n)), canceledWhy(issue, left, (id) => c.store.keyOf(id)), now)
  }

  // 3. One a parent.
  for (const parent of toDone) await file(c, [donePart(parent)], parentWhy(parent, kids.get(parent.id)!), now)
}

/** Whether a done parent's own branch (branchOf: its `branch` label, else issue-<n>) may have commits
 *  not on main: sub-issues land on a parent's branch when it has one, so that parent still has to land
 *  (DEV-12184 is Jacob's to settle). One git can't answer counts as ahead, so nothing is suggested. The
 *  answer is kept while the parent and its sub-issues don't change, BRANCH_RECHECK at most. */
async function branchAhead(c: Ctx, parent: Issue, kids: Issue[], now: number): Promise<boolean> {
  const sig = [parent.version, ...kids.map((k) => k.version)].join(",")
  const kept = c.parentBranches.get(parent.id)
  if (kept && kept.sig === sig && now - kept.at < BRANCH_RECHECK) return kept.ahead
  const branch = c.store.branchOf(parent.id)
  let ahead: boolean
  try {
    c.mustHaveRepo(parent) // a repo the config hasn't, or whose folder is gone, can't say
    const u = await worktrees.unmerged(c.repoOf(parent), branch, null, c.stagesFor(parent).prs)
    ahead = !!u?.commits
  } catch (err) {
    c.warn(`couldn't tell whether ${parent.key}'s branch ${branch} is on main, so its Done isn't suggested: ${whyOf(err)}`)
    ahead = true
  }
  c.parentBranches.set(parent.id, { sig, at: now, ahead })
  return ahead
}

/** Files one suggestion of the runner's, once by its key (mayFile, as `issue suggest` does). What it
 *  leaves out is what the rules already left out; one refused whole is logged once. */
async function file(c: Ctx, parts: Part[], why: string, now: number) {
  const w = worldOf(c.store, profiles(c), now)
  const f = mayFile({ parts, together: false, who: { by: "runner" }, w, all: c.store.suggestions(), needsYou: new Set(), project: null })
  if ("open" in f) return
  if ("refused" in f) {
    const key = `counted:${f.refused}`
    if (!c.refused.has(key)) c.warn(`didn't suggest it: ${f.refused}`), c.refused.add(key)
    return
  }
  const key = `suggestion:${f.key}`
  if (c.refused.has(key)) return
  const line = lineOf(f.parts, w.keyOf)
  const team = c.store.find(f.parts[0]!.issue!)?.team ?? c.store.teams[0]!
  try {
    const s = await persist(() => c.store.createSuggestion(team, `${line}\n\n${why}`, suggestionLabels(f.parts, { by: "runner", project: f.project, together: false }), f.key), c.deps.waits)
    if (!s.ended) c.log(`suggested ${s.key}: ${line}`)
  } catch (err) {
    if (forGood(err)) c.refused.add(key)
    c.fail(`couldn't file the suggestion "${line}": ${whyOf(err)}`)
  }
}
