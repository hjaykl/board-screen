// An agent's turn, kept on the board so it survives the runner stopping: label `turn.at` on the
// issue is when the current turn started (Jacob's message or a start, or, for an agent working on its
// own, when Rex saw it start). It goes when the turn's reply is posted. Pure, so it can be tested.

/** A turn whose agent's pane has been gone this long has ended. (Not src/stuck.ts's GONE_AFTER:
 *  how long a missing pane takes to count as stuck.) */
export const TURN_ENDS_AFTER_GONE = 15000

/** How long an agent's error must last to end its turn (DEV-11777). pi says error at a provider's
 *  overloaded or rate-limit reply even when it will retry: it waits (2, 4, then 8 s by default) and
 *  says working again for the retry. Ended at once, the turn posted that error as its reply, the
 *  retry's real reply opened a second turn, and a reviewer's tab was closed under its retry. */
export const ERROR_SETTLES = 30_000

/** What to do about one agent at a look. `state` is its Rex state (or "gone": no pane), `since`
 *  when Rex last heard from it (set when its state changes, and moved again while it works).
 *   start  it works and no turn is open: open one now
 *   end    the open turn is over: post its reply, then close it
 *   null   nothing */
export function judge(o: { turnAt: string | null; state: string; since?: string; now: number }): "start" | "end" | null {
  if (o.turnAt === null) return o.state === "working" ? "start" : null
  const at = Date.parse(o.turnAt)
  if (Number.isNaN(at)) return "end" // a broken label: close it rather than hold the issue working forever
  if (o.state === "gone") return o.now - at > TURN_ENDS_AFTER_GONE ? "end" : null
  // Done or error set after the turn started; an error once it has lasted ERROR_SETTLES, since a
  // retry may follow. Blocked is a question in the agent's tab (trust, a permission): the turn goes
  // on once Jacob answers it there.
  if (o.state !== "done" && o.state !== "error") return null
  const since = o.since !== undefined ? Date.parse(o.since) : NaN
  if (!(since > at)) return null
  return o.state === "done" || o.now - since >= ERROR_SETTLES ? "end" : null
}

/** When a turn the runner opens on seeing the agent work (judge's "start") began: Rex's `since`
 *  for it working (when Rex last heard from it, at or after its start), not when the runner looked. A turn ends at a done set after it began, and
 *  listing the agents takes a while, so an agent that finished during the look that saw it working
 *  used to get a turn dated after that done, one that never ended: no reply, the issue working until
 *  the agent next changed state. Now, when Rex gives no time (or one ahead of this clock). */
export function openedAt(since: string | undefined, now: number): string {
  const t = since ? Date.parse(since) : NaN
  return new Date(Number.isNaN(t) ? now : Math.min(t, now)).toISOString()
}

/** The idempotency key of a turn's reply: the same turn never posts twice, even across restarts. */
export const replyKey = (block: string, turnAt: string) => `turn:${block}:${turnAt}`.slice(0, 200)
