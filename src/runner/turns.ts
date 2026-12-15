// The agents' turns (DEV-176; DEV-10480, out of src/runner.ts). For each issue with an agent (label
// rex.block) the runner keeps its turn (label turn.at, src/turns.ts has the rule): when a turn ends,
// the agent's final reply is posted to the issue's thread (labelled author=<profile>, keyed by the
// turn, so a restarted runner posts it once) and the issue is marked waiting=you. It also keeps each
// running agent's resume record on its issue (DEV-96), since Rex forgets it with the pane.

import { hisReview, type Issue } from "../model"
import { resumeCommand, resumeLabel } from "../resurrect"
import { asks } from "../stuck"
import { judge, openedAt, replyKey } from "../turns"
import { onStart, parseMark, withBack } from "../undelivered"
import { forGood, whyOf } from "../writes"
import { refusal, waitsForYou, type Ctx } from "./context"
import { landWaiting } from "./landing"
import { tookBack } from "./late"
import { opening } from "./pr"
import { ASKED, AUTHOR, PR, PR_TEXT, PR_TRIES, RESUME, REVIEW, REVIEW_BY, REVIEW_DUE, REVIEW_FIX, STATUS, TURN, TURN_NOTE, UNDELIVERED, WAITING_LABELS, type Label } from "../labels"

/** Copies each running agent's resume record onto its issue (label resume), since Rex forgets it
 *  once the pane closes, and that's when it's needed (DEV-96). */
export function keepResume(c: Ctx) {
  for (const issue of c.store.issues()) {
    const block = c.blockOf(issue)
    const row = block ? c.rows.get(block) : undefined
    const command = row ? resumeCommand(row.resume) : null
    if (!command) continue
    const label = resumeLabel(command)
    const had = c.store.labelOf(issue.id, RESUME)
    if (label === null) tooLong(c, issue, had)
    else if (had !== label) c.mark(issue, `resume:${issue.id}:${label}`, `keep how ${issue.key}'s agent is resumed`, { [RESUME]: label })
  }
}

/** Its agent's resume command won't fit a label even without its flags (DEV-11367): said once in
 *  its thread, and a resume label left from an earlier conversation goes, since resurrecting would
 *  bring back that one. Re-assigning still works. */
function tooLong(c: Ctx, issue: Issue, had: string | null) {
  const key = `resume:${issue.id}:too-long`
  if (had !== null) c.mark(issue, `${key}:unset`, `drop ${issue.key}'s old resume command`, {}, [RESUME])
  if (c.refused.has(key)) return
  c.refused.add(key)
  const text = `Couldn't keep how ${issue.key}'s agent is resumed: its command is longer than a label holds. If its tab closes it can't be resurrected, only re-assigned.`
  void c.tellRefused(issue, key, text).catch((e) => c.fail(`couldn't note in ${issue.key}'s thread that its resume command is too long: ${whyOf(e)}`))
}

/** Starts and ends each worker's turn: one opens when Rex sees its agent working with none open, and
 *  one that's over posts its reply (finished). */
export function turns(c: Ctx, now = Date.now()) {
  for (const issue of c.store.issues()) {
    const block = c.blockOf(issue)
    if (!block || c.posting.has(block)) continue
    const row = c.rows.get(block)
    const turnAt = c.store.labelOf(issue.id, TURN)
    const state = row ? (row.state ?? "idle") : "gone"
    const what = judge({ turnAt, state, since: row?.since, now })
    // The worker started on its own while Jacob has its review: his notes from Hunk (gd), or words
    // typed in its tab. That asks for changes, so the issue goes back to In Progress.
    const his = hisReview(issue) && !c.merging.has(issue.id)
    // A refused start holds for that turn only (DEV-11393), so it's keyed by the turn: Rex's since when
    // this runner first saw it. Not the since now, which moves while the agent works (it's when Rex last
    // heard from it); a turn goes on while blocked, and is over at done, an error that lasts, or a pane gone.
    const seen = `${issue.id}:${block}`
    if (state !== "working" && state !== "blocked") c.turnSeen.delete(seen)
    else if (what === "start" && !c.turnSeen.has(seen)) c.turnSeen.set(seen, row?.since ?? "")
    const opens = `turn-start:${seen}:${c.turnSeen.get(seen) ?? ""}`
    const opening = `mark that ${issue.key}'s agent is working`
    const key = replyKey(block, turnAt ?? "")
    // A delivery called failed, which it's now working on (it arrived late, DEV-13936): the failure is
    // taken back, so the issue doesn't wait for Jacob with a turn open (src/undelivered.ts). Working on
    // his message or a reviewer's note in his review isn't him asking for changes: it stays his.
    const { back, delivered, taken } = what === "start" ? onStart(parseMark(c.store.labelOf(issue.id, UNDELIVERED)), (k) => c.store.labelOf(issue.id, k), openedAt(row?.since, now)) : { back: null, delivered: false, taken: null }
    const told = taken && taken.what !== "unpasted" ? () => tookBack(c, issue, taken, "its agent started work on it", false) : undefined
    if (what === "start" && his && !delivered) {
      const w = withBack({ [TURN]: openedAt(row?.since, now), [STATUS]: "progress" }, [REVIEW, REVIEW_FIX, REVIEW_DUE, ...WAITING_LABELS], back)
      c.mark(issue, opens, opening, w.set, w.unset, told)
    } else if (what === "start") {
      const w = withBack({ [TURN]: openedAt(row?.since, now) }, [], back)
      c.mark(issue, opens, opening, w.set, w.unset, told)
    }
    else if (what === "end" && !c.refused.has(key)) {
      c.posting.add(block)
      void finished(c, issue, block, row?.state ?? "gone", turnAt!)
        .catch((err) => c.notTaken(issue, key, `finish ${issue.key}'s turn`, err))
        .finally(() => c.posting.delete(block))
    }
  }
}

/** A turn ended: its reply goes on the thread, then the turn closes. Throws when the board doesn't
 *  take it: the turn stays open, so the next look does it again (its key posts it once). A reply the
 *  board will never take (over its limit, DEV-1247) is said in the thread instead.
 *  Reading and posting the reply take a while, and a new turn can open meanwhile: Jacob's message
 *  sent in the same look, a re-assign or resurrect into a new block, a reviewer's findings or
 *  approval note. That turn is the agent's now, so this one's reply is posted but closes nothing
 *  (DEV-11059): it closes only while turn.at is still the turn that ended, in the same block. */
async function finished(c: Ctx, issue: Issue, block: string, state: string, turnAt: string) {
  const moved = () => c.store.labelOf(issue.id, TURN) !== turnAt || c.blockOf(issue) !== block
  let text = await c.lastReply(issue, block, state, "reply")
  if (state === "error" && !text) text = "(the agent stopped with an error; its tab has the details)"
  // The turn it wrote its pull request's description in (DEV-12682): its end opens the PR.
  const writing = c.store.labelOf(issue.id, PR_TEXT)
  if (state === "gone" && !text) {
    if (moved()) return
    if (writing === turnAt) return opening(c, issue) // its tab closed: what it wrote, if anything, is read
    if (c.store.labelOf(issue.id, REVIEW) === "handoff") return landWaiting(c, issue) // its tab closed mid-turn: what was handed off still lands
    // Jacob wrote while it wrote the description, and its tab has gone: the PR isn't opened, and
    // the issue is his, waiting for him, so it isn't left at review=pr with nothing pending.
    if (writing !== null) return notOpening(c, issue, waitsForYou(), [TURN])
    return c.store.label(issue.id, {}, [TURN])
  }
  if (!text) c.fail(`couldn't read ${issue.key}'s reply from its transcript; gt shows its tab`)
  if (text) {
    const key = replyKey(block, turnAt)
    try {
      await c.store.reply(issue.id, text, { [AUTHOR]: issue.agent ?? "agent" }, key)
      c.log(`posted ${issue.key}'s reply`)
    } catch (err) {
      if (!forGood(err)) throw err
      await c.tellRefused(issue, key, `${issue.agent ?? "The agent"} replied, but not here: ${refusal(err)} The reply is only in its tab (\`gt\`).`)
    }
  }
  if (moved()) return
  if (writing === turnAt) return opening(c, issue)
  // A turn of another kind came between (Jacob wrote to it meanwhile): the PR isn't opened, and an
  // issue still waiting for that is his review again.
  if (writing !== null) await notOpening(c, issue)
  // Handed off during the turn, and a reviewer or its pull request has it now (review=pr, with
  // pull requests on and both review stages off: DEV-12775): not Jacob's move yet.
  const stage = c.store.labelOf(issue.id, REVIEW)
  if (stage === "agent" || stage === "pr") return c.store.label(issue.id, {}, [TURN])
  if (stage === "handoff") return landWaiting(c, issue)
  // The answer to a reviewer's approval note (DEV-10407): in the thread, but nothing new for
  // Jacob. The issue waits for him as it did (his review), not as for a reply.
  if (c.store.labelOf(issue.id, TURN_NOTE) === turnAt) return c.store.label(issue.id, {}, [TURN, TURN_NOTE])
  // Whether it asked him anything: a turn that ended In Progress with neither that nor a hand-off
  // is stuck after a while (src/stuck.ts).
  await c.store.label(issue.id, { ...waitsForYou(), [ASKED]: text && asks(text) ? "yes" : "no" }, [TURN, ...(c.store.labelOf(issue.id, TURN_NOTE) !== null ? [TURN_NOTE] : [])])
}

/** A pull request's opening that won't happen (DEV-12682): a turn of another kind came between the
 *  description's turn and its end (Jacob wrote meanwhile). Its labels go, and an issue still
 *  waiting for the PR is his review again; `his` and `off` go in the same write when it is. */
function notOpening(c: Ctx, issue: Issue, his: Record<string, string> = {}, off: readonly Label[] = []) {
  const waiting = c.store.labelOf(issue.id, REVIEW) === "pr" && c.store.labelOf(issue.id, PR) === null
  return c.store.label(issue.id, waiting ? { [REVIEW]: "you", [STATUS]: "review", ...his } : {}, [PR_TEXT, PR_TRIES, REVIEW_BY, ...off])
}
