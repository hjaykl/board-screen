// The keeper's morning run (DEV-14017, step 5 of docs/proposals/lead.md), pure: on each project, once
// a day at the config's `morning` (src/morning.ts), the keeper writes a fresh update, so the day starts
// with one. The runner acts on it (src/runner/keeper.ts); the lead's morning brief (DEV-145) waits
// until every project has today's keeper.day.
//
// - Every project gets keeper.day each morning, written before the keeper's tab opens, whether it runs
//   or is skipped: so a restart never runs it twice, and the lead can tell "skipped" from "not yet".
// - Skipped: a project with no open issues; a keeper stopped after failing (DEV-14132: KEEPER_TRIES
//   runs in a row that posted nothing; a landing or `u` lifts that, as before); and a project where
//   nothing changed since its last morning run.
// - Nothing new is told by a hash of the facts the keeper would be briefed with (keeper.facts), kept
//   from the last morning run. The facts are what its update is written from, counted by the runner
//   with no model, so the same facts would make the same update; and a label holds a short hash where
//   it couldn't hold the facts. What landed since the last update (and when that was) is left out: the
//   morning run's own update moves it, so every day after a run would look new. In its place goes what
//   moves with every landing and not with an update: how many of the project's issues are done, at
//   every level, and the latest done.at, since progress counts only top-level issues and a sub-issue
//   filed and landed between two mornings changed nothing else (review 1). The thread is left out for
//   the same reason (the run's own update is its latest reply).
// - Skipped as nothing new only when the last run posted its update (keeper.posted is keeper.at): a
//   morning run whose start failed, or that a restart cut off before its tab opened, or that posted
//   nothing, wrote keeper.facts with its start but left no update, so the next morning runs again on
//   the same facts (review 1).
// - It goes beside the runs after landings, not through their hour: a landing at 07:50 doesn't cost
//   the morning run. But one keeper a project at a time: while one writes, it waits.

import { createHash } from "node:crypto"
import {
  KEEPER_TRIES,
  type KeeperFacts,
} from "./keeper"
import { morningDue } from "./morning"

/** The facts' hash as keeper.facts keeps it: of everything but what is counted from the last update
 *  (since, landed), and with what moves at every landing instead. `doneAts`: the done.at of each of the
 *  project's issues, sub-issues included (none for one done before there was that label). */
export function factsKey(f: KeeperFacts, doneAts: (string | null)[]): string {
  const { since: _since, landed: _landed, ...rest } = f
  const done = doneAts.filter((d): d is string => d !== null)
  const landings = { done: done.length, last: done.reduce((a, b) => (b > a ? b : a), "") }
  return createHash("sha256").update(JSON.stringify({ ...rest, landings })).digest("hex").slice(0, 16)
}

/** What a project's morning is now: nothing (not due, or done today); wait (a keeper is writing or
 *  starting, or a start failed a moment ago); skip, with why, which writes only keeper.day; or run,
 *  which writes keeper.day and keeper.facts with the run's start. */
export type KeeperMorning = null | { act: "wait" } | { act: "skip"; day: string; why: "no open issues" | "nothing new" | "stopped" } | { act: "run"; day: string; key: string }

/** What keeperMorning() is told: a field a line, in name order. */
type KeeperMorningOptions = {
  /** keeper.day: the last day it ran or was skipped. */
  day: string | null
  /** keeper.failed, as a count (runsFailed). */
  failed: number
  /** Whether the keeper's last run posted its update (keeper.posted is keeper.at). */
  lastPosted: boolean
  /** factsKey() of the facts it would be briefed with now: asked only once the morning is due. */
  key: () => string
  /** keeper.facts: the key of the last morning run. */
  lastKey: string | null
  /** The config's `morning`: a time, or none when it's off. */
  morning: string | undefined
  now: number
  /** Whether the project has an issue that isn't done or canceled. */
  open: boolean
  /** For tests: the machine's own when none. */
  timeZone?: string
  /** A keeper is writing (keeper.block), being started, or waiting to try a failed start again. */
  writing: boolean
}

/** The project's morning now (KeeperMorning). */
export function keeperMorning(o: KeeperMorningOptions): KeeperMorning {
  if (!o.morning) return null
  const day = morningDue({ lastDay: o.day, morning: o.morning, now: o.now, timeZone: o.timeZone })
  if (!day) return null
  if (o.writing) return { act: "wait" }
  if (!o.open) return { act: "skip", day, why: "no open issues" }
  if (o.failed >= KEEPER_TRIES) return { act: "skip", day, why: "stopped" }
  const key = o.key()
  if (key === o.lastKey && o.lastPosted) return { act: "skip", day, why: "nothing new" }
  return { act: "run", day, key }
}
