// Suggestions, the runner's side (DEV-147; the rules are src/suggestions.ts): filing one when a project's
// keeper, or the lead, asks (`issue suggest`), and on each look ending those whose every part is made
// (accepted: Jacob made the change with his own key, or accepting stopped between the change and the
// ending) and withdrawing those that no longer stand (a part refused, and nothing left that may be done).

import { asKey } from "../issue-args"
import { needsYou } from "../model"
import type { Request } from "../requests"
import {
  dayText,
  judge,
  lineOf,
  mayFile,
  type Part,
  partText,
  refusedText,
  suggesterOf,
  type Suggestion,
  suggestionLabels,
  worldOf,
} from "../suggestions"
import {
  sortTodos,
  todoWaiters,
  waitsOnYou,
} from "../todos"
import {
  forGood,
  persist,
  whyOf,
} from "../writes"
import type { Ctx } from "./context"
import { blockedNow } from "./keeper"
import { AUTHOR } from "../labels"

/** The config's profiles, and the one a move to Todo or an assign with none named gets. */
const profiles = (c: Ctx) => Object.keys(c.config.profiles)
const defaultProfile = (c: Ctx) => c.config.defaultProfile ?? profiles(c)[0] ?? ""

/** Files a suggestion for the keeper or the lead in `req.block` (`issue suggest`): its issues read by
 *  key, a move to Todo of an issue nobody is on and an assign with no profile given the default
 *  profile, then checked (mayFile) and filed once by its key. What it answers says what was left out
 *  and why, or why nothing was filed; throws a refusal for the agent to act on. */
export async function suggest(c: Ctx, req: Extract<Request, { kind: "suggest" }>): Promise<string> {
  const who = suggesterOf(c.store, req.block)
  if (!who) throw new Error("only a project's keeper, or the lead, files a suggestion, from its own pane, and this pane is neither")
  const parts: Part[] = []
  for (const p of req.parts) {
    if (p.issue === null) {
      parts.push({ act: p.act, issue: null, value: p.value })
      continue
    }
    const i = c.store.find(asKey(p.issue))
    if (!i) throw new Error(`there's no issue ${p.issue} on the board`)
    let value = p.value
    if (p.act === "needs") {
      const other = c.store.find(asKey(value.slice(1)))
      if (!other) throw new Error(`there's no issue ${value.slice(1)} on the board`)
      value = `${value[0]}${other.id}`
    }
    if (p.act === "assign" && !value) value = defaultProfile(c)
    parts.push({ act: p.act, issue: i.id, value })
  }
  // A move to Todo with no profile named: its own assign's of that issue, else the default when nobody
  // is on it, so the line names who starts it.
  for (const q of parts) {
    if (q.act !== "move" || q.value !== "todo") continue
    const assigned = parts.find((a) => a.act === "assign" && a.issue === q.issue)?.value
    if (assigned) q.value = `todo ${assigned}`
    else if (!c.store.find(q.issue!)?.agent) q.value = `todo ${defaultProfile(c)}`
  }
  const now = Date.now()
  const w = worldOf(c.store, profiles(c), now)
  const all = c.store.suggestions()
  const f = mayFile({ parts, together: !!req.together, who, w, all, needsYou: needsYouIds(c), project: req.project ?? null })
  if ("refused" in f) throw new Error(f.refused)
  if ("open" in f) return `it's open already, as ${f.open.key}: ${f.open.line}`
  const line = lineOf(f.parts, w.keyOf)
  const first = f.parts[0]!.issue ? c.store.find(f.parts[0]!.issue) : null
  const project = req.project ?? (who.by === "keeper" ? who.project : null)
  const team = first?.team ?? (project ? c.store.projectTeam(project) : null) ?? c.store.teams[0]!
  const s = await persist(() => c.store.createSuggestion(team, `${line}\n\n${req.why.trim()}`, suggestionLabels(f.parts, { by: who.by, project: f.project, together: !!req.together }), f.key), c.deps.waits)
  if (s.ended) throw new Error(s.ended === "dropped" && s.endedAt ? `Jacob dropped this on ${dayText(s.endedAt)}` : `the same suggestion was ${s.ended} already, as ${s.key}`)
  c.log(`the ${who.by}${who.by === "keeper" ? ` of ${who.project}` : ""} suggested ${s.key}: ${line}`)
  const done = f.leftOut.filter((v) => v.is === "done").map((v) => partText(v.part, w.keyOf))
  const refused = f.leftOut.filter((v) => v.is === "refused")
  const left = [...(done.length ? [`left out as made already: ${done.join("; ")}`] : []), ...(refused.length ? [`left out: ${refusedText(refused, w.keyOf)}`] : [])]
  return `filed ${s.key}: ${line}${left.length ? `. ${left.join(". ")}` : ""}`
}

/** The issues in Needs you, by ID, as Home counts them (an agent at a question in its tab from the
 *  panes this look listed, as the keeper's facts read them): a suggestion about one is refused, since
 *  Jacob sees it there. */
function needsYouIds(c: Ctx): Set<string> {
  const issues = c.store.issues()
  const waited = sortTodos(c.store.todos(), (id) => todoWaiters(c.store, id).filter(waitsOnYou)).waited.flatMap((t) => t.issues)
  return new Set([...needsYou(issues, blockedNow(c)).map((r) => r.issue.id), ...waited.map((i) => i.id)])
}

/** On each look: an open suggestion whose every part is made is ended as accepted; one with a part
 *  refused and nothing left that may be done is withdrawn, with why on it (it may come back, unlike a
 *  drop); one ended whose task is still open (stopped in between) has its task finished. */
export async function keepSuggestions(c: Ctx, now = Date.now()) {
  const all = c.store.suggestions().filter((s) => !s.finished)
  if (!all.length) return
  const w = worldOf(c.store, profiles(c), now)
  for (const s of all) {
    const key = `suggestion:${s.id}`
    if (c.refused.has(key)) continue
    try {
      if (s.ended) await c.store.endSuggestion(s.id, s.ended, s.endedAt ?? new Date(now).toISOString())
      else await settle(c, s, judge(s, w), now)
    } catch (err) {
      if (forGood(err)) c.refused.add(key)
      c.fail(`couldn't end ${s.key}: ${whyOf(err)}`)
    }
  }
}

async function settle(c: Ctx, s: Suggestion, plan: ReturnType<typeof judge>, now: number) {
  const at = new Date(now).toISOString()
  if (plan.may === "done") {
    await c.store.endSuggestion(s.id, "accepted", at)
    c.log(`${s.key} is made, so it's accepted: ${s.line}`)
  } else if (plan.may === "none") await withdraw(c, s, plan.why ?? "", now)
}

/** Withdraws an open suggestion that no longer stands, saying why on it: not a drop, so it may be filed
 *  again once it stands. */
export async function withdraw(c: Ctx, s: Suggestion, why: string, now = Date.now()) {
  await c.reply(s.id, `Withdrawn: it no longer stands. ${why}`, { [AUTHOR]: "runner" }, `withdrawn:${s.id}`)
  await c.store.endSuggestion(s.id, "withdrawn", new Date(now).toISOString())
  c.log(`withdrew ${s.key}: ${why}`)
}
