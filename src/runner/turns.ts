// The agents' turns (DEV-176; DEV-10480, out of src/runner.ts). For each issue with an agent (label
// rex.block) the runner keeps its turn (label turn.at, src/turns.ts has the rule): when a turn ends,
// the agent's final reply is posted to the issue's thread (labelled author=<profile>, keyed by the
// turn, so a restarted runner posts it once) and the issue is marked waiting=you, unless the turn was
// the lead's or ended waiting on another issue (DEV-14988, src/turns.ts turnEnd). A turn opening takes
// waiting=you away, unless the lead started it: that turn changes nothing of Jacob's. It also keeps each
// running agent's resume record on its issue (DEV-96), since Rex forgets it with the pane.

import {
  hisReview,
  type Issue,
} from "../model"
import {
  resumeCommand,
  resumeLabel,
} from "../resurrect"
import { isViewAsk } from "../pr-feedback"
import { asks } from "../stuck"
import {
  forJacob,
  fromLead,
  judge,
  type Need,
  openedAt,
  openedBy,
  replyKey,
  turnEnd,
} from "../turns"
import {
  onStart,
  parseMark,
  withBack,
} from "../undelivered"
import {
  forGood,
  whyOf,
} from "../writes"
import {
  type Ctx,
  refusal,
  waitsForYou,
  waitsOnNeeds,
} from "./context"
import {
  landAgain,
  landWaiting,
} from "./landing"
import { mergeErrorStart } from "../notes"
import { typed } from "../deliver"
import { tookBack } from "./late"
import {
  giveBack,
  opening,
} from "./pr"
import {
  dropView,
  viewed,
} from "./pr-feedback"
import {
  ASKED,
  AUTHOR,
  type Label,
  MERGE_RETRY_LABELS,
  MERGE_TURN,
  PR_FEEDBACK_LABELS,
  PR_OPENING,
  PR_TEXT,
  PR_VIEW,
  RESUME,
  REVIEW,
  REVIEW_BY,
  REVIEW_DUE,
  REVIEW_FIX,
  STATUS,
  TURN,
  TURN_JACOB,
  TURN_LEAD,
  TURN_NOTE,
  UNDELIVERED,
  WAITING,
  WAITING_LABELS,
  WAITINGS,
} from "../labels"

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
    // A turn the lead started (its prompt, from the transcript, starts [lead]) changes nothing of
    // Jacob's (DEV-14988): an issue in his review stays there, and a question of the worker's he hasn't
    // answered (waiting=you), or what it waits on (waiting=needs), stays as it was.
    // Judged by the message that opened this turn, which Claude Code writes a little after Rex says
    // working (review 3): until it's there (OPENING_WAIT at most), the turn opens at a later look.
    const by = what === "start" && row ? openedBy(c.deps.prompts(row), c.turnSeen.get(seen) || row.since || new Date(now).toISOString(), now) : null
    if (by === "wait") continue
    const lead = fromLead(by?.text ?? null)
    // The runner's request for a view of teammates' feedback, called undelivered and arriving late
    // (review 1): the worker answering it isn't Jacob's go, so the feedback stays his.
    const view = isViewAsk(by?.text ?? null)
    if (what === "start" && his && !delivered && !lead && !view) {
      const w = withBack(
        { [TURN]: openedAt(row?.since, now), [STATUS]: "progress" },
        [
          REVIEW,
          REVIEW_DUE,
          REVIEW_FIX,
          ...(issue.pr?.feedback ? PR_FEEDBACK_LABELS : []), // working on it is his go (DEV-12718)
          ...WAITING_LABELS,
        ],
        back,
      )
      c.mark(issue, opens, opening, w.set, w.unset, told)
    } else if (what === "start") {
      // Otherwise a turn opening is never Jacob's move (DEV-14988): his typing in its tab answered
      // him, or a message called undelivered arrived after the turn before it had ended. The turn's
      // end says whose move it is next. In his review (answering his message or a reviewer's note
      // there) the review is still his, so its waiting=you stays.
      const opened = openedAt(row?.since, now)
      // A merge error that arrived late (taken back here): its chance to land again moves to the turn
      // it opens (review 3), as when the transcript watch saw it first.
      const late: Record<string, string> = taken?.what === "merge-error" && c.store.labelOf(issue.id, MERGE_TURN) === taken.at ? { [MERGE_TURN]: back?.set[TURN] ?? opened } : {}
      const w = withBack({ [TURN]: opened, ...(lead ? { [TURN_LEAD]: opened } : {}), ...late }, his || lead || view ? [] : [...WAITING_LABELS], back)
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
  // The turn it gave its view of teammates' feedback in (DEV-12718): its answer is the view's event,
  // never a reply waiting for Jacob, a hand-off or more work.
  const view = c.store.labelOf(issue.id, PR_VIEW)
  if (view === turnAt) return viewed(c, issue, text, moved())
  // A view whose turn another replaced before it ended (Jacob wrote meanwhile, a re-assign, a
  // resurrect: review 1): this turn's answer is a reply as any other, and the view is dropped, so the
  // feedback, still unseen (pr.seen never moved), is asked about again once the worker is free.
  if (view !== null && view < turnAt) await dropView(c, issue.id)
  // The turn it wrote its pull request's description in (DEV-12682): its end opens the PR.
  const writing = c.store.labelOf(issue.id, PR_TEXT)
  if (state === "gone" && !text) {
    if (moved()) return
    if (writing === turnAt) return opening(c, issue) // its tab closed: what it wrote, if anything, is read
    if (c.store.labelOf(issue.id, REVIEW) === "handoff") return landWaiting(c, issue) // its tab closed mid-turn: what was handed off still lands
    // Jacob wrote while it wrote the description, and its tab has gone: the PR isn't opened, and
    // the issue is his, waiting for him, so it isn't left at review=pr with nothing pending.
    if (writing !== null) return notOpening(c, issue, [TURN])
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
  const has = (k: Label) => c.store.labelOf(issue.id, k) !== null
  const off: Label[] = [
    TURN,
    ...([TURN_JACOB, TURN_LEAD, TURN_NOTE] as const).filter(has),
  ]
  const row = c.rows.get(block)
  // Who opened the turn decides, not what arrived during it (review 2): a [lead] message in a turn
  // the runner or Jacob opened doesn't make its end the lead's.
  const lead = c.store.labelOf(issue.id, TURN_LEAD) === turnAt
  const jacob = c.store.labelOf(issue.id, TURN_JACOB) === turnAt
  // What it waits on: its open needs, and those that landed during this turn (review 3: the turn that
  // says "once DEV-8 lands" may end just after it has), which the next look tells it of.
  // Strictly after the turn began: one landed by then (in the same millisecond, as when the nudge
  // itself opened this turn) was told already.
  const during = (n: string) => c.store.taskState(n) === "completed" && (c.store.find(n)?.doneAt ?? "") > turnAt
  const needs = c.store.labelOf(issue.id, STATUS) === "progress" ? [...c.store.openNeeds(issue.id), ...c.store.needsOf(issue.id).filter(during)].map((n) => ({ ...needOf(c, n), landed: during(n) })) : []
  const end = turnEnd({ text: text ?? "", lead, jacob, needs })
  // A landing whose tests failed, its branch left as it was and nothing asked of Jacob: landed again,
  // but only at the end of the turn its merge error opened. Any other turn ends that chance: what
  // came after (Jacob typing in its tab, the lead, a re-assign) may have said not to land it.
  // And only while the merge error is still the turn's latest message: words typed in its tab during
  // the turn ("don't land this yet"), or the lead's, may have said not to (review 2). With no
  // transcript to read (pi), it isn't landed again.
  const asked = forJacob(text ?? "") || (!lead && asks(text ?? ""))
  const still = () => !!row && !!typed(c.deps.prompts(row) ?? []).at(-1)?.text.trimStart().startsWith(mergeErrorStart(issue.key))
  if (c.store.labelOf(issue.id, MERGE_TURN) === turnAt && !asked && still() && (await landAgain(c, issue, off))) return
  if (MERGE_RETRY_LABELS.some(has)) off.push(...MERGE_RETRY_LABELS.filter(has))
  // An answer to the lead changes nothing of Jacob's: what waited for him before it still does. Waiting
  // on another issue: told when it lands, unless he still owes the worker an answer.
  const was = c.store.labelOf(issue.id, WAITING)
  if (end === "lead" || (lead && end === "needs" && was === WAITINGS.you)) return c.store.label(issue.id, {}, off)
  if (end === "needs") return c.store.label(issue.id, { ...waitsOnNeeds(turnAt), [ASKED]: "no" }, off) // since the turn began, so a need landed during it counts (needsLanded)
  // Whether it asked him anything: a turn that ended In Progress with neither that nor a hand-off
  // is stuck after a while (src/stuck.ts), and one that did isn't told of a landing over his question
  // (src/runner/needs.ts), a last paragraph to him without a question mark too.
  await c.store.label(issue.id, { ...waitsForYou(), [ASKED]: asks(text ?? "") || forJacob(text ?? "") ? "yes" : "no" }, off)
}

/** One of an issue's open needs (src/turns.ts, Need): an unfinished issue the board here holds, or
 *  something else (Jacob's to-do, a canceled issue, a task not held here), and its key. */
function needOf(c: Ctx, id: string): Need {
  const key = c.store.keyOf(id)
  if (c.store.todo(id)) return { kind: "other", key }
  const state = c.store.taskState(id)
  return { kind: state === null || state === "canceled" || !c.store.find(id) ? "other" : "issue", key }
}

/** A pull request's opening that won't happen (DEV-12682): a turn of another kind came between the
 *  description's turn and its end (Jacob wrote meanwhile). Its labels go, and so does its review=pr
 *  (giveBack): his review again while it's in review, the status he gave it otherwise. `off` goes
 *  in the same write. */
function notOpening(c: Ctx, issue: Issue, off: readonly Label[] = []) {
  const back = giveBack(c, issue.id)
  return c.store.label(issue.id, back.set, [
    REVIEW_BY,
    ...back.unset,
    ...off,
    ...PR_OPENING,
  ])
}
