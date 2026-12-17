// The lead's run (DEV-135; src/lead.ts has the rule, the facts and the brief): when Jacob asks
// (`issue lead`), one short turn of the config's `lead` profile in a tab `lead` in the runner's Rex
// session, in the config's cwd with no worktree: it reads the board through `issue` and changes nothing
// but by `issue suggest`. Its answer is posted in its thread as author=lead, keyed by the run. One at a
// time, and counted in no project's `agents`: it is no issue's agent.
//
// Starting, following, posting and counting are a short run's (src/runner/short-run.ts), as the keeper's
// are: this gives it the lead's root and lead.* labels, its brief, folder and session, and its words.
//
// Each morning it also runs unasked, after the keepers (DEV-145, src/lead-morning.ts has the rule): the
// look that finds the morning due writes when it began (morning.at); once the keepers are done, or
// LEAD_WAIT after that, the brief's facts are counted, and it runs, told it is the morning's, unless
// nothing changed since its last answer. Either way lead.day is written first. Every run's start writes
// lead.facts, asked or not, since "nothing changed" is since its last answer, whoever asked for it.
//
// Jacob writing in its thread (DEV-149, src/lead-asked.ts has the rule) starts a run too, from the look
// rather than a request, so a runner that restarts between his message and the run still starts it: a
// message of his newer than the last asked run's lead.asked, with no run at it, is due. An asked run's
// pane, once its tab opened, comes with lead.asked, the id of his newest message its brief has, and its answer carries it
// (`answers`), so what he wrote while it ran gets one more run after it. A morning run answers none of it.

import {
  LEAD_LIMIT,
  LEAD_TRIES,
} from "../lead"
import { answerDue } from "../lead-asked"
import {
  readAsked,
  readBrief,
  readKey,
} from "../lead-read"
import {
  briefOrSkip,
  leadMorning,
} from "../lead-morning"
import {
  ANSWERS,
  AUTHOR,
  KEEPER_BLOCK,
  KEEPER_DAY,
  KIND,
  KINDS,
  LEAD_ASKED,
  LEAD_AT,
  LEAD_BLOCK,
  LEAD_DAY,
  LEAD_FACTS,
  LEAD_FAILED,
  LEAD_MORNING,
  LEAD_OPENED,
  LEAD_POSTED,
  MORNING_AT,
} from "../labels"
import { runWrites } from "../short-run"
import { RUNNER_SESSION } from "../start"
import { persist } from "../writes"
import {
  type Ctx,
  ISSUE_CLI,
} from "./context"
import { blockedNow } from "./keeper"
import {
  askedRun,
  followRun,
  type Run,
  startRun,
  type Tab,
} from "./short-run"
import { startFacts } from "./starts"

/** A look's step: follow the lead while it runs, and post its answer once its turn has ended. */
export function followLead(c: Ctx, now = Date.now()) {
  const lead = c.store.lead()
  if (lead) followRun(c, runOf(c, lead.id), now)
}

/** How long a morning that couldn't be begun, marked or started waits before the next try: never once a
 *  second, which held the runner's top line and opened tab after tab (as the keeper's RETRY_AFTER). */
const RETRY_AFTER = 5 * 60_000
/** The key in c.leadStarts its morning holds while it is begun or counted, so the next look doesn't too. */
const MORNING = "morning"
/** The key in c.leadStarts a run for what Jacob wrote holds while it is started (DEV-149). */
const ANSWER = "answer"

/** A look's step: the lead's morning brief (DEV-145, src/lead-morning.ts), after the keepers'. */
export function leadsMorning(c: Ctx, now = Date.now()) {
  if (!c.config.morning || c.leadStarts.has(MORNING) || c.leadMorningAt > now) return
  const lead = c.store.lead()
  const label = (k: Parameters<Ctx["store"]["labelOf"]>[1]) => (lead ? c.store.labelOf(lead.id, k) : null)
  const due = leadMorning({
    began: label(MORNING_AT),
    day: label(LEAD_DAY),
    keepers: c.store.projects().map((p) => ({ day: c.store.labelOf(p.id, KEEPER_DAY), writing: !!c.store.labelOf(p.id, KEEPER_BLOCK) || c.keeperStarts.has(p.slug) })),
    morning: c.config.morning,
    now,
    writing: !!label(LEAD_BLOCK) || c.leadStarts.has("lead") || c.leadStarts.has(ANSWER),
  })
  if (!due || due.act === "wait") return
  const work = due.act === "begin" ? begin(c, now) : brief(c, due.day, now)
  const held = work.catch((err) => {
    c.leadMorningAt = now + RETRY_AFTER
    c.fail(`couldn't ${due.act === "begin" ? "begin" : "start"} the lead's morning brief: ${(err as Error).message}`)
  })
  c.leadStarts.set(MORNING, held)
  void held.finally(() => c.leadStarts.delete(MORNING))
}

/** The morning's first look: when it began is on the lead's root (its thread made if it's the first
 *  time), the look's own time, which the wait for the keepers counts from. */
async function begin(c: Ctx, now: number) {
  const lead = await persist(() => c.store.leadThread(), c.deps.waits)
  await c.label(lead.id, { [MORNING_AT]: new Date(now).toISOString() })
}

/** The keepers are done, or it waited long enough: the brief runs, unless nothing changed since the
 *  lead's last answer, when only the day is written. */
async function brief(c: Ctx, day: string, now: number) {
  const lead = await persist(() => c.store.leadThread(), c.deps.waits)
  const { key, newest } = await readKey(c.store, { ...briefOptions(c), now })
  const lastAt = c.store.labelOf(lead.id, LEAD_AT)
  const posted = c.store.labelOf(lead.id, LEAD_POSTED)
  const lastPosted = posted !== null && posted === lastAt
  if (briefOrSkip({ key, lastKey: c.store.labelOf(lead.id, LEAD_FACTS), lastPosted, lastAt, newest }) === "skip") {
    await c.label(lead.id, { [LEAD_DAY]: day })
    return c.log("skipped the lead's morning brief: nothing changed since its last answer")
  }
  await startRun(c, runOf(c, lead.id, { marks: (at) => ({ [LEAD_DAY]: day, [LEAD_FACTS]: key, [LEAD_MORNING]: at }), morning: true }), tabOf(c, { morning: true }))
}

/** Jacob asked what's next (`u`, `issue lead`): it runs unless it is at it already, which it throws. A
 *  run for what he wrote that the look was starting as he asked is the same run, so it is his answer. */
export async function askedLead(c: Ctx) {
  await c.leadStarts.get(MORNING) // a morning brief being counted, which then says it is at it
  const answering = c.leadStarts.get(ANSWER)
  if (answering) {
    await answering
    const lead = c.store.lead()
    if (lead && c.store.labelOf(lead.id, LEAD_BLOCK)) return
  }
  return startAsked(c)
}

/** How long a run for what Jacob wrote that couldn't be started waits before the next try. */
const ANSWER_RETRY = RETRY_AFTER

/** A look's step: what Jacob wrote in the lead's thread with no answer gets a run (DEV-149,
 *  src/lead-asked.ts), when none is at it or being started. His messages are read from the thread the
 *  store holds, which the feed keeps; the first look only asks for it to be read. */
export function answerLead(c: Ctx, now = Date.now()) {
  if (c.leadStarts.size || c.leadAnswerAt > now) return
  const lead = c.store.lead()
  const replies = lead ? c.store.replies(lead.id) : null
  if (!lead || !replies) return
  const label = (k: Parameters<Ctx["store"]["labelOf"]>[1]) => c.store.labelOf(lead.id, k)
  const writing = runWrites(label(LEAD_BLOCK), label(LEAD_OPENED) ?? label(LEAD_AT), (b) => c.rows.has(b), now)
  if (!answerDue({ replies, asked: label(LEAD_ASKED), writing })) return
  const held = startAsked(c).catch((err) => {
    c.leadAnswerAt = now + ANSWER_RETRY
    c.fail(`couldn't start the lead on what you wrote to it: ${(err as Error).message}`)
  })
  c.leadStarts.set(ANSWER, held)
  void held.finally(() => c.leadStarts.delete(ANSWER))
}

/** An asked run, whether Jacob pressed u or wrote in its thread: the thread is made when this is the
 *  first time. Its start keeps what its brief is counted from (lead.facts), so the morning knows whether
 *  anything changed since (a board it can't count that from is no reason not to run); its pane, once
 *  its tab opened, the id of his newest message with no answer (lead.asked), which its brief has and its
 *  answer carries (review 1: written with the start, a runner stopped or a spawn failing before the tab
 *  opened left his message taken for in hand, and never answered). */
async function startAsked(c: Ctx) {
  const lead = await persist(() => c.store.leadThread(), c.deps.waits)
  const asked = await readAsked(c.store)
  const key = await readKey(c.store, briefOptions(c)).then((k) => k.key, () => null)
  // lead.asked goes with the pane, not the start: until its tab has opened, what he wrote is still due.
  return askedRun(c, runOf(c, lead.id, { ...(key ? { marks: { [LEAD_FACTS]: key } } : {}), ...(asked ? { withPane: { [LEAD_ASKED]: asked } } : {}) }), tabOf(c, { asked }))
}

/** The lead's run, as a short run: its thread's root and its lead.* labels, its answer posted there
 *  (author=lead, keyed by the run; kind=morning when the run is the morning brief's, lead.morning; else
 *  `answers`, the lead.asked of what Jacob wrote that it answered, when there is one), and its words.
 *  `marks`: written with its start; `withPane`, with its pane. */
const runOf = (c: Ctx, root: string, o: { marks?: Run["marks"]; morning?: boolean; withPane?: Run["withPane"] } = {}): Run => ({
  root,
  ...(o.marks ? { marks: o.marks } : {}),
  ...(o.withPane ? { withPane: o.withPane } : {}),
  labels: { at: LEAD_AT, block: LEAD_BLOCK, failed: LEAD_FAILED, opened: LEAD_OPENED, posted: LEAD_POSTED },
  limit: LEAD_LIMIT,
  tries: LEAD_TRIES,
  starts: c.leadStarts,
  key: "lead",
  post: async (text, at) => {
    const morning = c.store.labelOf(root, LEAD_MORNING) === at
    // A u run with nothing of his to answer keeps the last lead.asked, which an answer had already.
    const asked = morning ? null : c.store.labelOf(root, LEAD_ASKED)
    await c.reply(root, text, { [AUTHOR]: "lead", ...(morning ? { [KIND]: KINDS.morning } : {}), ...(asked ? { [ANSWERS]: asked } : {}) }, `lead:${root}:${at}`)
  },
  words: {
    reply: "the lead's answer",
    one: "an answer",
    who: "the lead",
    tab: "the lead's tab",
    justOpened: "the lead's tab just opened",
    doing: o.morning ? "to write the morning brief" : "to say what's next",
    job: "lead",
    busy: "the lead is already at it",
    again: "when you ask",
  },
})

/** What its brief and its key are read with. */
const briefOptions = (c: Ctx) => ({
  blocked: blockedNow(c),
  cli: ISSUE_CLI,
  log: c.config.log?.channel ?? null,
  profiles: Object.keys(c.config.profiles),
  start: startFacts(c),
})

/** Its tab: the config's lead profile (else the default one), in the runner's own session and the
 *  config's cwd, briefed with the board as it is once its run's start is on it; as the morning brief, or
 *  asked, with what Jacob wrote up to `asked` to answer. */
const tabOf = (c: Ctx, o: { morning: true } | { asked: string | null }): Tab => ({
  profile: c.config.lead ?? c.config.defaultProfile ?? Object.keys(c.config.profiles)[0] ?? "",
  label: "lead",
  session: RUNNER_SESSION(),
  folder: () => c.config.cwd,
  brief: () => readBrief(c.store, { ...briefOptions(c), ...("morning" in o ? { morning: true } : { asked: o.asked }) }),
})
