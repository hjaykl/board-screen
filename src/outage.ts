// A board that can't be reached (DEV-18137): the lab was down for 29 hours, the runner exited because it
// couldn't read the board, three times, and its supervisor gave up, so it stayed dead once the lab was
// back. Now the runner waits for the board instead, for ever. What counts as unreachable, how long
// between tries, and the words for it; the waiting itself is src/runner/outage.ts.
//
// Pure: test/outage.test.ts.

import { BoardError } from "@vercel/board"

const MIN = 60_000

/** How long before each further try of a board that didn't answer: the last one for ever after. */
export const RETRY = [2000, 5000, 10_000, 30_000, MIN]
export const retryIn = (tries: number, waits: readonly number[] = RETRY): number => waits[Math.min(tries, waits.length - 1)]!

/** An outage shorter than this isn't worth telling Jacob about: a deploy, a server restarted. */
export const SAID_AFTER = 3 * MIN

const BUSY = [408, 425, 429] // it answered, but only to say not now

/** Whether reading the board failed because it's away, not because it refused: nobody listening, no
 *  route or name, no answer in time, or a proxy's error (or its page) in its place. The board's own
 *  refusal (a bad token) and a bug aren't: those end the runner, and its supervisor says why. */
export function unreachable(err: unknown): boolean {
  // http_error: an error page that isn't the board's own, such as a proxy's 404 while the lab comes up.
  if (err instanceof BoardError) return err.status >= 500 || BUSY.includes(err.status) || err.code === "http_error"
  if (!(err instanceof Error)) return false
  if (err.name === "TimeoutError" || err instanceof SyntaxError) return true // SyntaxError: the answer wasn't the board's JSON
  // What fetch throws names its fault in `code` (ConnectionRefused, ECONNRESET, ENOTFOUND…); a bug has none.
  return typeof (err as { code?: unknown }).code === "string"
}

const two = (n: number) => String(n).padStart(2, "0")
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
/** `Thu 14:02`, in local time: an outage can last past midnight. */
const when = (ms: number) => {
  const d = new Date(ms)
  return `${DAYS[d.getDay()]} ${two(d.getHours())}:${two(d.getMinutes())}`
}
const lasted = (ms: number) => {
  const min = Math.round(ms / MIN)
  if (min < 60) return `${min} min`
  return min % 60 && min < 600 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.round(min / 60)} h`
}

/** While it's down: the screen's top line has room for about 50 cells of it, so the reason goes last. */
export const downText = (since: number, why?: string) => `board unreachable since ${when(since)}, still trying${why ? `: ${why}` : ""}`
/** Once it's back: in the day's log, and on the screen's bottom line. */
export const backText = (since: number, until: number) => `The runner couldn't reach the board from ${when(since)} to ${when(until)} (${lasted(until - since)}). It carried on when the board answered.`
