// The runner rides out a board it can't reach (DEV-18137, the rule and the words: src/outage.ts).
//
// Down when it starts: it keeps its lock, its tab and its heartbeat and tries to read the board again,
// 2 s later, then up to a minute apart, for ever, and does nothing else until it has read it
// (awaitBoard). Down while it runs: the board's live feed says so (Store.feed) and reconnects by
// itself, unless the board refuses it (as a lab coming back up may), which stops it for good: then the
// board is read again as at the start, and that begins a new feed. The requests in the queue wait for
// the board, since one tried now would fail and be gone.
//
// An outage of more than SAID_AFTER is said: on the screen while it lasts (the heartbeat's error), and
// once the board is back there too and in the day's log, when the config has one. When it began is
// kept in the heartbeat (`boardDown`) until that's done, so a runner restarted meanwhile still knows.
// A machine asleep knows nothing of the board, so an outage not said yet counts from no earlier than its
// waking. One said already keeps its start, and its end is always told, however soon after a waking.

import {
  dayOf,
  entryLabels,
} from "../log"
import {
  backText,
  downText,
  retryIn,
  SAID_AFTER,
} from "../outage"
import { readStatus } from "../requests"
import {
  forGood,
  persist,
  usedKey,
  whyOf,
} from "../writes"
import type { Ctx } from "./context"

/** The board not read yet: how to read it, when to try next, and the last reason it couldn't be. */
export type Awaiting = { load: () => Promise<void>; next: number; trying: boolean; why: string }

/** A heartbeat older than this says nothing of the board since. */
const KEPT_FOR = 10 * 60_000

/** Takes up the outage that the runner before this one was in, or had yet to tell of: when it began,
 *  and that it was said, when it had lasted long enough for that. */
export function keepDown(c: Ctx, now: number) {
  const s = readStatus(c.stateDir)
  if (typeof s?.boardDown !== "number" || now - s.beat >= KEPT_FOR) return
  c.boardDown = s.boardDown
  c.boardSaid = s.beat - s.boardDown >= SAID_AFTER
}

/** Whether the board is there, as far as the runner knows. */
export const boardAnswers = (c: Ctx) => !c.awaiting && c.store.feed !== "retrying" && c.store.feed !== "stopped"

/** The board couldn't be read at the start, or refused its feed since (`err`): the looks read it, with `load`, before anything else. */
export function awaitBoard(c: Ctx, err: unknown, load: () => Promise<void>, now: number) {
  c.boardDown ??= now
  c.awaiting = { load, next: now + retryIn(c.boardTries++, c.deps.boardWaits), trying: false, why: whyOf(err) }
  const text = downText(c.boardDown, c.awaiting.why)
  if (c.boardSaid) c.fail(text)
  else c.warn(text)
}

/** The heartbeat's error while it waits to read the board: why every look fails, for the screen's top
 *  line. With no time of its own until it's a long outage, so a short one leaves no error behind on
 *  the screen's bottom line. Null when it isn't waiting. */
export const awaitingError = (c: Ctx) => (c.awaiting && c.boardDown !== null ? { error: downText(c.boardDown, c.awaiting.why), errorAt: c.boardSaid ? c.errorAt : null } : null)

/** Tries the board again when it's time, without holding up the look: an address that swallows the
 *  call takes over a minute to fail, and the heartbeat, the lock and the pane go on meanwhile. Any
 *  failure is waited out here, a refusal too: a lab coming back up may refuse at first. */
function tryBoard(c: Ctx, a: Awaiting, now: number) {
  if (a.trying || now < a.next) return
  a.trying = true
  void a.load().then(
    () => {
      c.awaiting = null
      c.log("the board answered: carrying on")
    },
    (err) => {
      a.trying = false
      a.next = Date.now() + retryIn(c.boardTries++, c.deps.boardWaits)
      const why = whyOf(err)
      if (why !== a.why) c.warn(downText(c.boardDown ?? now, why))
      a.why = why
    },
  )
}

/** One look at whether the board is there, at `now`: tries it again, and says a long outage and its end. */
export async function followBoard(c: Ctx, now: number) {
  // Not said yet: what was seen before a waking may only have been the lid shutting.
  if (c.boardDown !== null && !c.boardSaid && c.woke !== null && c.woke > c.boardDown) c.boardDown = c.woke
  if (c.store.feed === "stopped" && !c.awaiting) {
    const why = c.store.readError ?? "the board's feed stopped"
    c.store.clearReadError() // said as the outage, not as an error that would outlast it
    awaitBoard(c, new Error(why), () => c.store.load(), now)
  }
  if (c.awaiting) tryBoard(c, c.awaiting, now)
  if (!boardAnswers(c)) {
    c.boardBack = null // down again before its end was told: one outage
    c.boardDown ??= now
    if (!c.boardSaid && now - c.boardDown >= SAID_AFTER) {
      c.boardSaid = true
      c.fail(downText(c.boardDown, c.awaiting?.why))
    }
    return
  }
  if (c.boardDown === null) return
  if (c.store.feed === "connecting") return // read, but its feed may yet be refused: over once that's live
  const since = c.boardDown
  const first = c.boardBack === null
  const until = (c.boardBack ??= now)
  if (c.boardSaid || until - since >= SAID_AFTER) {
    c.boardSaid = true
    const text = backText(since, until)
    if (first) c.fail(text)
    if (!(await logged(c, text, `outage:${since}`, first))) return // the next look tries again
  }
  c.boardDown = c.boardBack = null
  c.boardSaid = false
  c.boardTries = 0
}

/** Posts `text` in today's log, once by `key`. False when the board couldn't take it just now. */
async function logged(c: Ctx, text: string, key: string, first: boolean): Promise<boolean> {
  const log = c.config.log
  if (!log) return true
  try {
    await persist(() => c.store.logEntry(log.channel, dayOf(new Date()), text, entryLabels("note", null, "runner"), key), c.deps.waits)
    return true
  } catch (err) {
    if (usedKey(err)) return true // told already
    if (first || forGood(err)) c.fail(`couldn't log the board's outage: ${whyOf(err)}`)
    return forGood(err)
  }
}
