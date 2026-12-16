// The look's rule (DEV-13125, from DEV-12679's proposal, docs/proposals/linear.md sections 4 and 5):
// what one imported issue's look in Linear means for the board. Pure: src/runner/linear.ts reads
// Linear, posts the events and writes the labels this gives.
//
// What it keeps to:
// - What's newer than the issue's `linear.at` (a history entry's updatedAt, a comment's createdAt) is
//   new. Each change is an event (a reply labelled kind=linear) keyed under the board issue by Linear's
//   own ID and what it says: `linear:<issue>:comment:<id>`, `linear:<issue>:history:<entry
//   id>:<field>:<new value>`, the new value the `to` state's or assignee's ID, or a short hash of the
//   new title or the new team. History groups nearby changes into one entry that grows: a second
//   change in it has a key of its own and posts, one already posted keeps its key and doesn't. The
//   description (an entry only flags that it changed) is one event a look, keyed `linear:<issue>:
//   description:<a short hash of its text now>`: not by the entry's updatedAt, which a title change in
//   the same entry moves (DEV-12679 review 4), nor by the entry, since two entries, or an older one
//   that grows, would post the same text again (DEV-13125 review 1).
// - `linear.at` moves to the newest time read, but never past the look's `asOf` (DEV-14179): the
//   histories are read before the comments, so a later comment doesn't say that an entry made between
//   the two reads was read. What's read past `asOf` is read again next look, and its keys stop a
//   second post.
// - Canceled (or a duplicate), done, and reassigned from Jacob to someone else are questions for him
//   (`linear.ask`), one at a time, in that order: the one that loses waits (`linear.ask.next`) and is
//   asked once the open one is answered, if Linear still says it (DEV-13125 review 1). Each is asked
//   once: the event key of each one asked is remembered (`linear.asked`, a short hash each), since an
//   answered entry that grows is read again (DEV-12679 review 4), and one Linear no longer says
//   (reopened, assigned back to him) isn't asked at all.
// - An open question Linear no longer says is withdrawn, with an event saying why, and forgotten, so
//   the same change made again asks anew.
// - Jacob's own comments aren't brought: he wrote them.
// - Nothing moves by itself: the board's title and column stay his. Only `linear=` follows a team move.

import { createHash } from "node:crypto"
import type {
  LinearComment,
  LinearHistory,
  LinearLooked,
  LinearState,
} from "./linear"
import type { LinearAsk } from "./model"
import {
  type Label,
  labelFits,
  LINEAR,
  LINEAR_ASK,
  LINEAR_ASK_AT,
  LINEAR_ASK_KEY,
  LINEAR_ASK_LABELS,
  LINEAR_ASK_NEXT,
  LINEAR_ASKED,
  LINEAR_AT,
  LINEAR_GONE,
} from "./labels"

/** An open board issue the look follows, as its labels have it. */
export type Watched = {
  id: string
  key: string
  /** Its `linear=` label (the identifier as last read), for the words when Linear's answer lacks it. */
  linear: string | null
  linearAt: string
  /** The open question, with its key's hash (null on one asked before the label held it). */
  ask: { kind: LinearAsk; at: string; hash: string | null } | null
  /** The questions waiting behind it (LINEAR_ASK_NEXT). */
  next: Pending[]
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

/** A question, by its kind, its event key's hash (what LINEAR_ASKED holds), and the change's time. */
export type Pending = { kind: LinearAsk; hash: string; at: string }

/** Which question goes first: a cancellation, then done, then reassigned (a yes to "carry on?" on a
 *  canceled issue would keep its agent at work on it). */
const RANK: Record<LinearAsk, number> = { canceled: 0, done: 1, reassigned: 2 }

/** One issue's look: `looked` is the issue as Linear has it now with its history newer than the
 *  oldest `linear.at` asked for, `comments` the comments on it since then, `me` Jacob's Linear ID,
 *  `asOf` the time up to which the look is whole (LinearLook.asOf), past which `linear.at` doesn't go. */
export function lookAt(w: Watched, looked: LinearLooked, comments: LinearComment[], me: string, asOf: string): Looked {
  const since = ms(w.linearAt)
  const k = looked.identifier || w.linear || "it"
  const base = `linear:${w.id}`
  const events: LinearEvent[] = []
  let newest = w.linearAt
  const seen = (t: string) => {
    const upTo = ms(t) > ms(asOf) ? asOf : t
    if (ms(upTo) > ms(newest)) newest = upTo
  }
  // The changes this look that would ask Jacob something, with the event that says each; its words
  // wait until it is known which question is asked now.
  const asking: { q: Pending; event: number; head: (asked: boolean) => string }[] = []
  const change = (kind: LinearAsk | null, key: string, at: string, head: (asked: boolean) => string) => {
    if (kind && stillSo(kind, looked, me) && !w.asked.includes(shortHash(key))) asking.push({ q: { kind, hash: shortHash(key), at }, event: events.length, head })
    events.push({ key, text: head(false) })
  }
  let described: LinearHistory | null = null

  const history = looked.history.filter((h) => ms(h.updatedAt) > since).sort((a, b) => ms(a.updatedAt) - ms(b.updatedAt))
  for (const h of history) {
    seen(h.updatedAt)
    const key = (field: string, value: string) => `${base}:history:${h.id}:${field}:${value}`
    if (h.toState && h.toState.id !== h.fromState?.id) {
      const to = h.toState
      const kind: LinearAsk | null = canceled(to) ? "canceled" : completed(to) ? "done" : null
      change(kind, key("state", to.id), h.updatedAt, (asked) => (asked && kind === "canceled" ? `${k} was canceled in Linear${by(h)}: cancel ${w.key}?` : asked && kind === "done" ? `${k} is done in Linear${by(h)}: Done here?` : `${k} moved to ${to.name || to.type} in Linear${by(h)}`))
    }
    if ((h.fromAssignee || h.toAssignee) && h.fromAssignee?.id !== h.toAssignee?.id) {
      const to = h.toAssignee
      const kind: LinearAsk | null = h.fromAssignee?.id === me && !!to && to.id !== me ? "reassigned" : null
      change(kind, key("assignee", to?.id ?? "none"), h.updatedAt, (asked) => (asked ? `${k} is now ${to!.name}'s in Linear${by(h)}: carry on?` : !to ? `${k} is unassigned in Linear${by(h)}` : to.id === me ? `${k} is yours in Linear${by(h)}` : `${k} is now ${to.name}'s in Linear${by(h)}`))
    }
    if (h.toTitle !== null && h.toTitle !== h.fromTitle) events.push({ key: key("title", shortHash(h.toTitle)), text: event(`${k} was renamed in Linear${by(h)}`, `${h.toTitle}\n\nThe title here stays as it is.`) })
    if (h.toTeam && h.toTeam.id !== h.fromTeam?.id) events.push({ key: key("team", shortHash(h.toTeam.id)), text: event(`${k} moved to the team ${h.toTeam.name || h.toTeam.key} in Linear${by(h)}`, looked.identifier && looked.identifier !== w.linear ? `It is ${looked.identifier} now${w.linear ? `, not ${w.linear}` : ""}.` : "") })
    if (h.updatedDescription) described = h
  }
  // The description as it is now, once a look however many entries changed it, keyed by the issue and
  // its text: two edits read in one look, or an older entry that grows after a later edit, would
  // otherwise post the same text again.
  const d = described as LinearHistory | null
  if (d) events.push({ key: `${base}:description:${shortHash(looked.description)}`, text: event(`${k}'s description changed in Linear${by(d)}`, looked.description || "(now empty)") })

  for (const c of comments.filter((c) => c.issueId === looked.id && ms(c.createdAt) > since).sort((a, b) => ms(a.createdAt) - ms(b.createdAt))) {
    seen(c.createdAt)
    if (c.by?.id === me) continue // his own, written in Linear: nothing to tell him
    events.push({ key: `${base}:comment:${c.id}`, text: event(`${c.by?.name ?? "someone"} commented in Linear`, c.body) })
  }

  const set: Record<string, string> = {}
  const unset: Label[] = []
  let asked = [...w.asked]
  const forget = (hash: string | null) => void (asked = asked.filter((h) => h !== hash))
  // The question open now: withdrawn when Linear no longer says it, and forgotten, so the same change
  // made again (canceled, reopened, canceled in one grouped entry) asks anew.
  let open = w.ask
  if (open && !stillSo(open.kind, looked, me)) {
    const why = open.kind === "reassigned" ? `${k} is yours again in Linear` : `${k} isn't ${open.kind} in Linear any more (${looked.state.name || looked.state.type})`
    events.push({ key: `${base}:withdrawn:${open.kind}:${open.at}`, text: `${why}: question withdrawn` })
    forget(open.hash)
    unset.push(...LINEAR_ASK_LABELS)
    open = null
  }
  // Those waiting behind it that Linear no longer says go, unasked.
  const next = w.next.filter((q) => stillSo(q.kind, looked, me) || (forget(q.hash), false))
  // One question per kind: the open one, else the newest; then the highest kind is the one asked.
  const byKind = new Map<LinearAsk, Pending & { from: "open" | "next" | number }>()
  const offer = (q: Pending, from: "open" | "next" | number) => {
    const had = byKind.get(q.kind)
    if (had?.from === "open") return void (asked = remember(asked, q.hash)) // asked already, as the open one
    if (!had || ms(q.at) >= ms(had.at)) byKind.set(q.kind, { ...q, from })
  }
  if (open) offer({ kind: open.kind, hash: open.hash ?? "", at: open.at }, "open")
  for (const q of next) offer(q, "next")
  asking.forEach((a, n) => offer(a.q, n))
  const ranked = [...byKind.values()].sort((a, b) => RANK[a.kind] - RANK[b.kind])
  const top = ranked[0]
  const behind = ranked.slice(1)
  const answer = (kind: LinearAsk) => (kind === "reassigned" ? "Answer from its row in Needs you: y carries on, any other key leaves it to you." : "Answer from its row in Needs you: y does it, any other key leaves it.")
  for (const [n, a] of asking.entries()) {
    const e = events[a.event]!
    if (top?.from === n) e.text = event(a.head(true), answer(a.q.kind))
    else if (behind.some((b) => b.from === n)) e.text = event(a.head(false), "Asked in Needs you once the question there now is answered.")
  }
  if (top && top.from !== "open") {
    // Asked now: the label and its key's hash in one write, with `linear.at` (after its event is posted).
    if (top.from === "next") events.push({ key: `${base}:asked:${top.hash}`, text: event(linearQuestion(top.kind, k, w.key), answer(top.kind)) })
    set[LINEAR_ASK] = top.kind
    set[LINEAR_ASK_AT] = top.at
    set[LINEAR_ASK_KEY] = top.hash
    asked = remember(asked, top.hash)
    unset.splice(0)
  }
  const waiting = behind.map((q) => `${q.kind}@${q.hash}@${q.at}`).join(" ")
  if (waiting !== w.next.map((q) => `${q.kind}@${q.hash}@${q.at}`).join(" ")) {
    if (waiting) set[LINEAR_ASK_NEXT] = waiting
    else unset.push(LINEAR_ASK_NEXT)
  }
  if (asked.join(" ") !== w.asked.join(" ")) {
    if (asked.length) set[LINEAR_ASKED] = asked.join(" ")
    else unset.push(LINEAR_ASKED)
  }
  if (looked.identifier && looked.identifier !== w.linear && labelFits(looked.identifier)) set[LINEAR] = looked.identifier
  if (newest !== w.linearAt) set[LINEAR_AT] = newest
  return { events, set, unset }
}

/** The remembered questions with `hash` added last, the oldest dropped to fit one label. */
function remember(asked: string[], hash: string): string[] {
  const all = [...asked.filter((h) => h !== hash), hash]
  while (all.join(" ").length > ASKED_MAX) all.shift()
  return all
}

/** `linear.ask.next` as a list. */
export const nextList = (label: string | null): Pending[] =>
  (label ?? "")
    .split(/\s+/)
    .map((x) => x.split("@"))
    .filter((p): p is [LinearAsk, string, string] => p.length === 3 && p[0]! in RANK && !!p[1] && !!p[2])
    .map(([kind, hash, at]) => ({ kind, hash, at }))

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
