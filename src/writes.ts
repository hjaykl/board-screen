// A write to the board that failed, and what to do about it (DEV-10484). Every write of the store's
// throws its own WriteError, so whoever asked for it learns why, and nobody else's reason. Some will
// never work however often they're tried (a reply over the board's limit, a label it won't take): those
// are said once and left (forGood). The rest (no answer, the board down) are worth another try, which
// `persist` gives a write that nothing else would try again.

import { BoardError } from "@vercel/board"

/** A write the board didn't take. `why` is its reason alone, for a caller that says what it was; the
 *  message says both ("couldn't label #12: …"). */
export class WriteError extends Error {
  readonly why: string
  constructor(what: string, err: unknown) {
    const why = (err as Error).message
    super(`${what}: ${why}`, { cause: err })
    this.why = why
  }
}

/** Why a write failed, without what it was when the error says both. */
export const whyOf = (err: unknown) => (err instanceof WriteError ? err.why : (err as Error).message)

const LATER = [401, 408, 425, 429] // a token run out, too slow, too many at once: not about the write

/** Whether the board will never take what `err` is about: it answered, and refused the write itself
 *  (a 4xx). Not so when the client never got that far (no login, no board there), nor for a conflict
 *  with how things are right now (409: a task someone holds), except an ID that's already used. */
export function forGood(err: unknown): boolean {
  const e = err instanceof WriteError ? err.cause : err
  if (!(e instanceof BoardError) || e.origin !== "board") return false
  if (e.status === 409) return e.code === "duplicate_id"
  return e.status >= 400 && e.status < 500 && !LATER.includes(e.status)
}

/** Whether the board refused a write because its idempotency key was used already by another write
 *  (`duplicate_id`): a log entry in words since changed, or an import's key first used in another
 *  team's channel (DEV-13111). */
export const usedKey = (err: unknown) => {
  const e = err instanceof WriteError ? err.cause : err
  return e instanceof BoardError && e.code === "duplicate_id"
}

/** How long to wait before each further try. Short: a look of the runner's may be waiting on it. */
export const WAITS = [500, 2000]

/** Does `write`, and again when the board couldn't take it just then; throws the last reason, at once
 *  when it's for good. The write must be safe to do twice (a label, a reply with its own key): one
 *  whose answer was lost may have landed. */
export async function persist<T>(write: () => Promise<T>, waits: readonly number[] = WAITS): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await write()
    } catch (err) {
      if (forGood(err) || n >= waits.length) throw err
      await Bun.sleep(waits[n]!)
    }
  }
}
