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

import {
  LEAD_LIMIT,
  LEAD_TRIES,
} from "../lead"
import {
  readBrief,
  readKey,
} from "../lead-read"
import {
  briefOrSkip,
  leadMorning,
} from "../lead-morning"
import {
  AUTHOR,
  KEEPER_BLOCK,
  KEEPER_DAY,
  KIND,
  KINDS,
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
    writing: !!label(LEAD_BLOCK) || c.leadStarts.has("lead"),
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
  await startRun(c, runOf(c, lead.id, { marks: (at) => ({ [LEAD_DAY]: day, [LEAD_FACTS]: key, [LEAD_MORNING]: at }), morning: true }), tabOf(c, true))
}

/** Jacob asked what's next: its thread is made when this is the first time, and it runs unless it is at
 *  it already, which it throws. Its start keeps what its brief is counted from (lead.facts), so the
 *  morning knows whether anything changed since; a board it can't count that from is no reason not to run. */
export async function askedLead(c: Ctx) {
  await c.leadStarts.get(MORNING) // a morning brief being counted, which then says it is at it
  const lead = await persist(() => c.store.leadThread(), c.deps.waits)
  const key = await readKey(c.store, briefOptions(c)).then((k) => k.key, () => null)
  return askedRun(c, runOf(c, lead.id, key ? { marks: { [LEAD_FACTS]: key } } : {}), tabOf(c))
}

/** The lead's run, as a short run: its thread's root and its lead.* labels, its answer posted there
 *  (author=lead, keyed by the run; kind=morning when the run is the morning brief's, lead.morning), and
 *  its words. `marks`: written with its start. */
const runOf = (c: Ctx, root: string, o: { marks?: Run["marks"]; morning?: boolean } = {}): Run => ({
  root,
  ...(o.marks ? { marks: o.marks } : {}),
  labels: { at: LEAD_AT, block: LEAD_BLOCK, failed: LEAD_FAILED, opened: LEAD_OPENED, posted: LEAD_POSTED },
  limit: LEAD_LIMIT,
  tries: LEAD_TRIES,
  starts: c.leadStarts,
  key: "lead",
  post: async (text, at) => {
    const morning = c.store.labelOf(root, LEAD_MORNING) === at
    await c.reply(root, text, { [AUTHOR]: "lead", ...(morning ? { [KIND]: KINDS.morning } : {}) }, `lead:${root}:${at}`)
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
 *  config's cwd, briefed with the board as it is once its run's start is on it; `morning`, as the
 *  morning brief. */
const tabOf = (c: Ctx, morning = false): Tab => ({
  profile: c.config.lead ?? c.config.defaultProfile ?? Object.keys(c.config.profiles)[0] ?? "",
  label: "lead",
  session: RUNNER_SESSION(),
  folder: () => c.config.cwd,
  brief: () => readBrief(c.store, { ...briefOptions(c), ...(morning ? { morning: true } : {}) }),
})
