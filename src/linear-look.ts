// The look's rule (DEV-13125, from DEV-12679's proposal, docs/proposals/linear.md sections 4 and 5):
// what one imported issue's look in Linear means for the board. Pure: src/runner/linear.ts reads
// Linear, posts the events and writes the labels this gives.
//
// What it keeps to:
// - What's newer than the issue's `linear.at` (a history entry's updatedAt, a comment's createdAt) is
//   new. Each change is an event (a reply labelled kind=linear) keyed under the board issue by Linear's
//   own ID and what it says: `linear:<issue>:comment:<id>`, `linear:<issue>:history:<entry
//   id>:<field>:<new value>`, the new value the `to` state's or assignee's ID, or a short hash of the
//   new title, the new team, or the current description (an entry only flags that the description
//   changed). History groups nearby changes into one entry that grows: a second change in it has a
//   key of its own and posts, one already posted keeps its key and doesn't. The description is keyed
//   by its text rather than the entry's updatedAt, which a title change in the same entry moves
//   (DEV-12679 review 4).
// - Canceled (or a duplicate), done, and reassigned from Jacob to someone else are questions for him
//   (`linear.ask`), asked once: the event key of each one asked is remembered (`linear.asked`, a short
//   hash each), since an answered entry that grows is read again (DEV-12679 review 4), and one Linear
//   no longer says (reopened, assigned back to him) isn't asked at all.
// - An open question Linear no longer says is withdrawn, with an event saying why.
// - Jacob's own comments aren't brought: he wrote them.
// - Nothing moves by itself: the board's title and column stay his. Only `linear=` follows a team move.

import { createHash } from "node:crypto"
import type { LinearComment, LinearHistory, LinearLooked, LinearState } from "./linear"
import type { LinearAsk } from "./model"
import { LINEAR, LINEAR_ASK, LINEAR_ASK_AT, LINEAR_ASKED, LINEAR_AT, LINEAR_GONE, labelFits, type Label } from "./labels"

/** An open board issue the look follows, as its labels have it. */
export type Watched = {
  id: string
  key: string
  /** Its `linear=` label (the identifier as last read), for the words when Linear's answer lacks it. */
  linear: string | null
  linearAt: string
  ask: { kind: LinearAsk; at: string } | null
  asked: string[]
}

/** An event to post in the issue's thread (kind=linear), by its idempotency key. */
export type LinearEvent = { key: string; text: string }

/** What one issue's look comes to: the events, in order, then one label write (`set`, `unset`), which
 *  moves `linear.at` last of all, after every event it covers is posted. */
export type Looked = { events: LinearEvent[]; set: Record<string, string>; unset: Label[] }

/** The most characters a board message holds (src/field.ts's limit). */
const MAX = 10_000
/** How many characters of the remembered questions' hashes the board takes in one label. */
const ASKED_MAX = 256

const ms = (t: string) => Date.parse(t) || 0
/** A short hash of `s`: what a key holds of a text, and what `linear.asked` holds of a key. */
export const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10)

/** Whether a state is canceled, Linear's duplicate among them. */
const canceled = (s: LinearState | null) => s?.type === "canceled" || s?.type === "duplicate"
const completed = (s: LinearState | null) => s?.type === "completed"

/** Whether a question is still what Linear says, by the issue's state and assignee now. */
function stillSo(kind: LinearAsk, now: LinearLooked, me: string): boolean {
  if (kind === "canceled") return canceled(now.state)
  if (kind === "done") return completed(now.state)
  return !!now.assignee && now.assignee.id !== me
}

/** The question Jacob is asked, as the screen's yes/no says it: `linear` the Linear key, `key` the
 *  board's. */
export function linearQuestion(kind: LinearAsk, linear: string, key: string): string {
  if (kind === "canceled") return `${linear} was canceled in Linear: cancel ${key}?`
  if (kind === "done") return `${linear} is done in Linear: Done here?`
  return `${linear} is someone else's in Linear now: carry on with ${key}?`
}

/** `text`'s first `n` characters, never through a surrogate pair. */
const cut = (text: string, n: number) => text.slice(0, Math.max(0, n)).replace(/[\uD800-\uDBFF]$/, "")
/** An event: its first line, then `body` folded under it, cut to fit the board. */
function event(head: string, body = ""): string {
  const b = body.trim()
  if (!b) return head
  const whole = `${head}\n\n${b}`
  return whole.length <= MAX ? whole : `${head}\n\n${cut(b, MAX - head.length - 3).trimEnd()}…`
}

const by = (h: LinearHistory) => (h.actor ? ` (by ${h.actor.name})` : "")

/** One issue's look: `looked` is the issue as Linear has it now with its history newer than the
 *  oldest `linear.at` asked for, `comments` the comments on it since then, `me` Jacob's Linear ID. */
export function lookAt(w: Watched, looked: LinearLooked, comments: LinearComment[], me: string): Looked {
  const since = ms(w.linearAt)
  const k = looked.identifier || w.linear || "it"
  const base = `linear:${w.id}`
  const events: LinearEvent[] = []
  let newest = w.linearAt
  const seen = (t: string) => void (ms(t) > ms(newest) && (newest = t))
  let question: { kind: LinearAsk; key: string; at: string } | null = null
  // A change that asks Jacob something: the newest wins, unless asked once already or no longer so.
  const asks = (kind: LinearAsk, key: string, at: string) => !w.asked.includes(shortHash(key)) && stillSo(kind, looked, me) && (question = { kind, key, at })

  const history = looked.history.filter((h) => ms(h.updatedAt) > since).sort((a, b) => ms(a.updatedAt) - ms(b.updatedAt))
  for (const h of history) {
    seen(h.updatedAt)
    const key = (field: string, value: string) => `${base}:history:${h.id}:${field}:${value}`
    if (h.toState && h.toState.id !== h.fromState?.id) {
      const kind: LinearAsk | null = canceled(h.toState) ? "canceled" : completed(h.toState) ? "done" : null
      const id = key("state", h.toState.id)
      const asked = kind ? asks(kind, id, h.updatedAt) : false
      const head = asked && kind === "canceled" ? `${k} was canceled in Linear${by(h)}: cancel ${w.key}?` : asked && kind === "done" ? `${k} is done in Linear${by(h)}: Done here?` : `${k} moved to ${h.toState.name || h.toState.type} in Linear${by(h)}`
      events.push({ key: id, text: event(head, asked ? "Answer from its row in Needs you: y does it, any other key leaves it." : "") })
    }
    if ((h.fromAssignee || h.toAssignee) && h.fromAssignee?.id !== h.toAssignee?.id) {
      const to = h.toAssignee
      const id = key("assignee", to?.id ?? "none")
      const asked = h.fromAssignee?.id === me && !!to && to.id !== me && asks("reassigned", id, h.updatedAt)
      const head = asked ? `${k} is now ${to!.name}'s in Linear${by(h)}: carry on?` : !to ? `${k} is unassigned in Linear${by(h)}` : to.id === me ? `${k} is yours in Linear${by(h)}` : `${k} is now ${to.name}'s in Linear${by(h)}`
      events.push({ key: id, text: event(head, asked ? "Answer from its row in Needs you: y carries on, any other key leaves it to you." : "") })
    }
    if (h.toTitle !== null && h.toTitle !== h.fromTitle) events.push({ key: key("title", shortHash(h.toTitle)), text: event(`${k} was renamed in Linear${by(h)}`, `${h.toTitle}\n\nThe title here stays as it is.`) })
    if (h.toTeam && h.toTeam.id !== h.fromTeam?.id) events.push({ key: key("team", shortHash(h.toTeam.id)), text: event(`${k} moved to the team ${h.toTeam.name || h.toTeam.key} in Linear${by(h)}`, looked.identifier && looked.identifier !== w.linear ? `It is ${looked.identifier} now${w.linear ? `, not ${w.linear}` : ""}.` : "") })
    if (h.updatedDescription) events.push({ key: key("description", shortHash(looked.description)), text: event(`${k}'s description changed in Linear${by(h)}`, looked.description || "(now empty)") })
  }

  for (const c of comments.filter((c) => c.issueId === looked.id && ms(c.createdAt) > since).sort((a, b) => ms(a.createdAt) - ms(b.createdAt))) {
    seen(c.createdAt)
    if (c.by?.id === me) continue // his own, written in Linear: nothing to tell him
    events.push({ key: `${base}:comment:${c.id}`, text: event(`${c.by?.name ?? "someone"} commented in Linear`, c.body) })
  }

  const set: Record<string, string> = {}
  const unset: Label[] = []
  // The question open now, withdrawn when Linear no longer says it.
  let open = w.ask
  if (open && !stillSo(open.kind, looked, me)) {
    const why = open.kind === "reassigned" ? `${k} is yours again in Linear` : `${k} isn't ${open.kind} in Linear any more (${looked.state.name || looked.state.type})`
    events.push({ key: `${base}:withdrawn:${open.kind}:${open.at}`, text: `${why}: question withdrawn` })
    unset.push(LINEAR_ASK, LINEAR_ASK_AT)
    open = null
  }
  const q = question as { kind: LinearAsk; key: string; at: string } | null
  if (q) {
    // Asked: the label and its key's hash in one write, with `linear.at` (after its event is posted).
    set[LINEAR_ASK] = q.kind
    set[LINEAR_ASK_AT] = q.at
    set[LINEAR_ASKED] = remember(w.asked, shortHash(q.key))
    unset.splice(0)
  }
  if (looked.identifier && looked.identifier !== w.linear && labelFits(looked.identifier)) set[LINEAR] = looked.identifier
  if (newest !== w.linearAt) set[LINEAR_AT] = newest
  return { events, set, unset }
}

/** The remembered questions with `hash` added last, the oldest dropped to fit one label. */
function remember(asked: string[], hash: string): string {
  const all = [...asked.filter((h) => h !== hash), hash]
  while (all.join(" ").length > ASKED_MAX) all.shift()
  return all.join(" ")
}

/** `linear.asked` as a list. */
export const askedList = (label: string | null) => (label ?? "").split(/\s+/).filter(Boolean)

/** An issue missing from a complete answer (deleted, archived, or out of the key's teams): one event,
 *  and `linear.gone`, so the look stops asking for it. */
export function missing(w: Pick<Watched, "id" | "key" | "linear">): Looked {
  const k = w.linear ?? "Its Linear issue"
  return {
    events: [{ key: `linear:${w.id}:missing`, text: event(`${k} can't be read in Linear any more`, `Deleted, archived, or its key can't see that team now, so nothing here follows it in Linear. \`issue edit ${w.key} --linear ${w.linear ?? "<key>"}\` follows it again.`) }],
    set: { [LINEAR_GONE]: "yes" },
    unset: [],
  }
}
