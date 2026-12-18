// An agent's turn, kept on the board so it survives the runner stopping: label `turn.at` on the
// issue is when the current turn started (Jacob's message or a start, or, for an agent working on its
// own, when Rex saw it start). It goes when the turn's reply is posted. Pure, so it can be tested.

import { asks } from "./stuck"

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

/** Whether a turn's prompt (the person's message that started it) came from the lead, the Claude
 *  Code session in Jacob's tab that types into workers' tabs (`rex send`): it starts its messages
 *  `[lead]`, or ends them naming itself as the lead (the dotfiles' lead and teammate skills). */
export function fromLead(prompt: string | null): boolean {
  if (!prompt) return false
  return /^\s*\[lead\]/i.test(prompt) || /\(from [^()]*,? the lead\b/i.test(prompt)
}

/** Whether a reply says it's for Jacob: its last paragraph starts with his name ("Jacob: …", "For
 *  Jacob: …", in bold or not). How a worker answering the lead, or waiting on another issue, still
 *  asks him something only he can answer (DEV-14988). */
export function forJacob(text: string): boolean {
  const last = text.trim().split(/\n\s*\n/).at(-1) ?? ""
  return /^[\s*_>#-]*(for\s+|@)?jacob\b/i.test(last)
}

/** What one of an issue's open needs is: an unfinished issue on the board (its landing will tell the
 *  agent), or anything else (Jacob's to-do, a canceled issue, a task the board here doesn't hold),
 *  which is his to sort out. `key` its key, DEV-14824; `landed` when it landed during the turn. */
export type Need = { kind: "issue" | "other"; key: string; landed?: boolean }

/** Whether a reply names one of these needs, by key (DEV-14824) or by number alone (14824). */
const names = (text: string, needs: Need[]) =>
  needs.some((n) => {
    const num = /(\d+)$/.exec(n.key)?.[1]
    return text.toUpperCase().includes(n.key.toUpperCase()) || (!!num && new RegExp(`(^|\\D)${num}(\\D|$)`).test(text))
  })

/** Whose move it is when a worker's turn ends (DEV-14988), given its reply, whether the lead opened
 *  the turn (fromLead of its prompt when it opened), whether Jacob's message from the board did (`jacob`), and the issue's open needs:
 *   you    Jacob's: waiting=you, Needs you. A reply that says it's for him (forJacob) always is.
 *   needs  it waits on an unfinished issue it names, and doesn't ask him anything (a question in its
 *          last paragraph): the card says what it waits on, and its agent is told when that lands. An
 *          answer to the lead that says it waits is this too, so the landing still tells it. Not the
 *          answer to Jacob's own message: he asked, so he reads it (and its agent is told all the same,
 *          DEV-18133), unless all it names waiting on landed meanwhile: then it carries on at once.
 *   lead   an answer to the lead: the lead reads it in the tab, so it changes nothing of Jacob's.
 *  `lead` is whether the lead opened the turn, not whether it wrote during it. Waiting only on
 *  Jacob's to-dos or a canceled issue is his. */
export function turnEnd(o: { text: string; lead: boolean; jacob?: boolean; needs: Need[] }): "you" | "needs" | "lead" {
  if (forJacob(o.text)) return "you"
  const waits = o.needs.filter((n) => n.kind === "issue")
  const waiting = waits.length > 0 && names(o.text, waits)
  if (o.jacob) return waiting && waits.length === o.needs.length && waits.every((n) => n.landed) && !asks(o.text) ? "needs" : "you"
  if (waiting && (o.lead || !asks(o.text))) return "needs"
  return o.lead ? "lead" : "you"
}

/** A person's message in an agent's transcript, and when it was written there (null when the
 *  transcript doesn't say): src/deliver.ts reads them. `kind` marks one Claude Code wrote itself
 *  rather than a person typed: a background task done (`task`), or another notice. */
export type Prompt = { text: string; at: string | null; kind?: "task" | "notice" }

/** How far before a turn's start (Rex's `since` for it working) the message that opened it may be
 *  stamped: it's submitted just before the agent works. An earlier one is a turn before's. */
export const OPENED_BY_SLACK = 5000
/** How long a turn's opening waits for its message to reach the transcript: Rex says working
 *  115–290 ms before Claude Code writes it (DEV-14988, review 3). Past this it opens as no one's. */
export const OPENING_WAIT = 3000

/** The message that opened a turn starting at `since`: the first one stamped from OPENED_BY_SLACK
 *  before it on. `wait` while none is written yet (within OPENING_WAIT of `since`); null when there is
 *  none (a turn the agent began on its own), or the transcript can't be read. A transcript with no
 *  times (pi) gives its latest typed message. Judged by this, not by the latest message: a [lead]
 *  note arriving mid-turn doesn't make the turn the lead's, and an old [lead] line doesn't claim a
 *  turn Jacob's typing opened. A background task's notice that opened it gives the turn to whoever
 *  started the task: the last message typed before it (review 4: a [lead] turn that ends "I'll report
 *  when the tests finish" is reported in the notice's turn). Another notice opens it as no one's. */
export function openedBy(ps: Prompt[] | null, since: string, now: number): Prompt | null | "wait" {
  if (ps === null) return null
  if (ps.length && ps.every((p) => p.at === null)) return ps.filter((p) => !p.kind).at(-1) ?? null
  const from = Date.parse(since)
  if (Number.isNaN(from)) return null
  const k = ps.findIndex((x) => x.at !== null && Date.parse(x.at) >= from - OPENED_BY_SLACK)
  if (k < 0) return now - from < OPENING_WAIT ? "wait" : null
  const p = ps[k]!
  if (!p.kind) return p
  return p.kind === "task" ? (ps.slice(0, k).filter((x) => !x.kind).at(-1) ?? null) : null
}
