// An agent's turn, kept on the board so it survives the runner stopping: label `turn.at` on the
// issue is when the current turn started (Jacob's message or a start, or the runner first seeing the
// agent work on its own). It goes when the turn's reply is posted. Pure, so it can be tested.

export const TURN = "turn.at"
/** A turn whose agent's pane has been gone this long has ended. (Not src/stuck.ts's GONE_AFTER:
 *  how long a missing pane takes to count as stuck.) */
export const TURN_ENDS_AFTER_GONE = 15000

/** What to do about one agent at a look. `state` is its Rex state (or "gone": no pane), `since`
 *  when Rex last saw that state change.
 *   start  it works and no turn is open: open one now
 *   end    the open turn is over: post its reply, then close it
 *   null   nothing */
export function judge(o: { turnAt: string | null; state: string; since?: string; now: number }): "start" | "end" | null {
  if (o.turnAt === null) return o.state === "working" ? "start" : null
  const at = Date.parse(o.turnAt)
  if (Number.isNaN(at)) return "end" // a broken label: close it rather than hold the issue working forever
  if (o.state === "gone") return o.now - at > TURN_ENDS_AFTER_GONE ? "end" : null
  // Done or error set after the turn started. Blocked is a question in the agent's tab (trust, a
  // permission): the turn goes on once Jacob answers it there.
  const over = o.state === "done" || o.state === "error"
  return over && o.since !== undefined && Date.parse(o.since) > at ? "end" : null
}

/** The idempotency key of a turn's reply: the same turn never posts twice, even across restarts. */
export const replyKey = (block: string, turnAt: string) => `turn:${block}:${turnAt}`.slice(0, 200)
