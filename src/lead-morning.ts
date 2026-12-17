// The lead's morning brief (DEV-145, step 9 of docs/proposals/lead.md, "The morning"), pure: once a day
// the lead speaks without being asked. It is the same run as `u` (src/lead.ts, DEV-135), told it is the
// morning's, and its first line is on Home until Jacob opens the lead's view or the day ends. The runner
// acts on it (src/runner/lead.ts); Home draws the line (src/ui/home.tsx).
//
// - **When:** in the morning the keepers' runs have (src/morning.ts, the same `morning` setting), after
//   them, so it reads fresh updates: once every project has today's keeper.day (its run started or was
//   skipped, src/keeper-morning.ts) and no keeper is writing there, or LEAD_WAIT after this morning's run
//   began, whichever is first. "No keeper is writing" isn't enough by itself: at the first look of the
//   morning none has started yet, which is what keeper.day tells apart.
// - **Began** is the first look at or after the time, not the time: a machine that wakes at 09:30 for
//   08:00 waits until 09:50 at most. It is a label on the lead's root (morning.at), written at that look,
//   so a restart during the wait doesn't start it again. One of an earlier day doesn't count.
// - **Once a day:** lead.day, written before the run starts (or with the skip). Missed, it runs at the
//   next look the same day; a day that passed is skipped (morningDue).
// - **Not when nothing changed** since the lead's last answer, whoever asked for it: every run's start
//   writes a hash of what its brief was counted from (lead.facts, leadKey), and a morning whose hash is
//   the same, after a run that posted its answer, with no log entry and no accept or drop since that
//   run started, writes only lead.day. The log and what was ended are asked "anything newer than the
//   last run?" rather than hashed, since their windows lose entries as the days pass (review 1).
// - **On Home:** the newest morning answer's first line (morningLine), unless it is "Nothing to add.",
//   it is of another day, or Jacob opened the lead's view since it came (seen.at on the lead's root).

import { createHash } from "node:crypto"
import {
  type LeadFacts,
  NOTHING,
} from "./lead"
import {
  localClock,
  morningDue,
} from "./morning"
import {
  firstLine,
  type Reply,
} from "./model"
import { KINDS } from "./labels"

/** The longest the lead waits for the keepers, from this morning's first look: one that never ends
 *  doesn't hold the brief all day. */
export const LEAD_WAIT = 20 * 60_000

/** A project's keeper as the morning reads it: the last day its morning run started or was skipped
 *  (keeper.day), and whether one is writing or being started. */
export type KeeperDay = { day: string | null; writing: boolean }

/** What the lead's morning is now: nothing (off, not due, or done today); begin, which writes morning.at
 *  with this look's time; wait (for the keepers, or for the lead's own run that was asked for); or ready,
 *  after which the runner counts the facts and asks briefOrSkip(). */
export type LeadMorning = null | { act: "begin" } | { act: "wait" } | { act: "ready"; day: string }

/** What leadMorning() is told: a field a line, in name order. */
type LeadMorningOptions = {
  /** morning.at: when this morning's run began; one of an earlier day counts as none. */
  began: string | null
  /** lead.day: the last day its morning brief ran or was skipped. */
  day: string | null
  /** Every project's keeper. */
  keepers: KeeperDay[]
  /** The config's `morning`: a time, or none when it's off. */
  morning: string | undefined
  now: number
  /** For tests: the machine's own when none. */
  timeZone?: string
  /** The lead is at it already (asked with `u`), or being started. */
  writing: boolean
}

/** The lead's morning now (LeadMorning). */
export function leadMorning(o: LeadMorningOptions): LeadMorning {
  if (!o.morning) return null
  const day = morningDue({ lastDay: o.day, morning: o.morning, now: o.now, timeZone: o.timeZone })
  if (!day) return null
  const began = o.began !== null && !Number.isNaN(Date.parse(o.began)) && localClock(Date.parse(o.began), o.timeZone).day === day ? Date.parse(o.began) : null
  if (began === null) return { act: "begin" }
  if (o.writing) return { act: "wait" }
  const kept = o.keepers.every((k) => k.day !== null && k.day >= day && !k.writing)
  return kept || o.now - began >= LEAD_WAIT ? { act: "ready", day } : { act: "wait" }
}

/** Once it's ready: skipped when nothing changed since the lead's last answer, else run. Nothing changed:
 *  the key is the one its last run started with (lastAt), that run posted its answer, and nothing in the
 *  log or among what Jacob accepted and dropped is newer than that start (`newest`: the newest of either
 *  that the brief reads, none when there is none). A last run that posted nothing, or none at all, runs. */
export function briefOrSkip(o: { key: string; lastKey: string | null; lastPosted: boolean; lastAt: string | null; newest: string | null }): "run" | "skip" {
  const quiet = o.newest === null || (o.lastAt !== null && o.newest <= o.lastAt)
  return o.key === o.lastKey && o.lastPosted && quiet ? "skip" : "run"
}

/** The hash of what the lead's brief is counted from (lead.facts), with what moves by itself left out:
 *  the time, ages, its thread with Jacob (DEV-149: a morning brief isn't given it), and its own answers
 *  and open suggestions, which it makes in the run the hash was
 *  written for, so each would make the next morning look new (review 1): one it files is in neither its
 *  count nor Next here, and Next's order of the rest isn't, since its own can push one off the three
 *  shown. Jacob accepting or dropping one is a change, told by briefOrSkip's `newest`, as is the log:
 *  both are left out here, since their windows lose entries as the days pass. */
export function leadKey(f: LeadFacts): string {
  const { answers: _answers, ended: _ended, focusAge: _age, log, mine: _mine, next, now: _now, projects, talk: _talk, ...rest } = f
  const kept = {
    ...rest,
    log: "unread" in log ? "unread" : "read",
    next: [...next.shown, ...next.hidden].filter((s) => s.by !== "lead").map((s) => `${s.key} ${s.by} ${s.line}`).sort(),
    projects: projects.map(({ update, ...p }) => ({ ...p, update: update?.text ?? null })),
  }
  return createHash("sha256").update(JSON.stringify(kept)).digest("hex").slice(0, 16)
}

/** The newest entry of the log and of what Jacob accepted and dropped that the brief reads: what
 *  briefOrSkip compares with the last run's start. `logNewest`: the log's, read whole for its two days. */
export function newestOf(f: LeadFacts, logNewest: string | null): string | null {
  const all = [logNewest, ...f.ended.lines.map((s) => s.at)].filter((x): x is string => x !== null)
  return all.length ? all.reduce((a, b) => (b > a ? b : a)) : null
}

/** The morning brief's line on Home: the newest morning answer's first line, its reply and when it
 *  came. None when it said "Nothing to add.", when it came on another day than today, or when Jacob has
 *  opened the lead's view since (`seen`: seen.at on the lead's root). `replies`: the lead's thread's,
 *  oldest first. */
export function morningLine(o: { replies: Reply[]; seen: string | null; now: number; timeZone?: string }): { id: string; text: string; at: string } | null {
  const r = o.replies.findLast((x) => x.kind === KINDS.morning)
  if (!r || r.text.trim() === NOTHING) return null
  if (localClock(Date.parse(r.at), o.timeZone).day !== localClock(o.now, o.timeZone).day) return null
  if (o.seen !== null && o.seen >= r.at) return null
  const text = firstLine(r.text)
  return text ? { id: r.id, text, at: r.at } : null
}
