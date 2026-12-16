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
//    issue missing from the complete answer gets one event and `linear.gone`.
// It runs beside the look (as the log's export does), so a slow Linear doesn't hold the runner up.
// A Linear it can't read is said once, in its tab and the heartbeat's `linear` (never as the runner's
// error, which would fail a new version's trial), and tried again at the next look in 5 minutes, never
// in a loop; a key missing or refused, or the rate limit, `linear` already says (Linear.problems).

import { LinearError } from "../linear"
import { finishImport } from "../linear-finish"
import {
  askedList,
  lookAt,
  type Looked,
  missing,
  nextList,
  type Watched,
} from "../linear-look"
import type { Issue } from "../model"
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
    await apply(c, issue, looked ? lookAt(w, looked, found.comments, me, found.asOf) : missing(w))
  }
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
