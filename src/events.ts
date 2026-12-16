// A thread's events (DEV-608): Jacob's approval, a reviewer's verdict, a landing (or a failed one) and
// an agent's hand-off are one line each, in their own colour, not message bubbles. What a line says
// comes from the reply's labels (kind, and the facts the runner adds), so who posted it doesn't
// matter. Their longer text (findings, the summary, a landing's details) is folded under the line.
// Pure, so it can be tested without a terminal.
//
// Each kind's line is an entry of LINES, which says the labels it reads.
// Replies from before these labels: an unlabelled "Approved." stays a message; a landing without
// `into` shows its first line; a failed one without `why` takes it from its text.

import {
  firstLine,
  type Reply,
} from "./model"
import { rebasedTail } from "./handoff"
import {
  ALREADY,
  BY,
  COMMITS,
  INTO,
  KINDS,
  LINK,
  NUMBER,
  PR,
  PR_EVENT,
  PR_URL,
  PUSHED,
  REBASED,
  REBASED_ONTO,
  ROUND,
  SCOPE,
  STANDS,
  TESTS_AT,
  TO,
  VIA,
  VIEW_WHAT,
  WHY,
} from "./labels"

export type Tone = "good" | "bad" | "warn" | "handOff" | "info"

export type ThreadItem =
  | { type: "message"; reply: Reply }
  | {
      type: "event"
      fold: { label: string; text: string } | null
      icon: string
      line: string
      reply: Reply
      tone: Tone
    }

/** Who approved, as a line says it: Jacob is "you". */
const approver = (by: string | undefined) => (by === undefined || by === "jacob" || by === "you" ? "you" : by)

/** The text under a line once its first line (the head the line replaces) is taken off. */
function rest(text: string): string {
  const lines = text.trim().split("\n")
  return lines.slice(1).join("\n").trim()
}

/** What a reply's line says: its icon, its words, its colour, and the text folded under it. */
type Line = Pick<Extract<ThreadItem, { type: "event" }>, "icon" | "line" | "tone" | "fold">
/** A line; its fold is left out when there's no text for it. */
const ev = (icon: string, line: string, tone: Tone, fold: Line["fold"] = null): Line => ({ icon, line, tone, fold: fold?.text ? fold : null })

/** A landing's line. The labels it reads: by=jacob|<reviewer>|none, into, commits, already, pushed;
 *  stands=<when> when Jacob's approval was from before a fix (src/approval.ts); tests.at=<when> when its
 *  tests weren't run again, having passed on exactly this code then (DEV-14206); scope=identical when it
 *  had no review, only rebased (DEV-14231). With pr (and url), its pull request merged on GitHub, by=who
 *  merged it (DEV-12691). */
function landed(r: Reply, l: Record<string, string>): Line {
  if (!l[INTO]) return ev("✓", firstLine(r.text), "good", { label: "details", text: rest(r.text) })
  if (l[PR]) {
    const n = Number(l[COMMITS]) || 0
    return ev("✓", `PR #${l[PR]} merged by ${l[BY] ?? "someone"} into ${l[INTO]}${l[COMMITS] ? ` · ${n} commit${n === 1 ? "" : "s"}` : ""}`, "good", { label: "pull request", text: r.text.trim() })
  }
  const who = l[SCOPE] === "identical" ? "rebase only, identical patches: landed without review" : l[STANDS] ? `your approval (${clock(l[STANDS])}) stands` : l[BY] === "none" ? "not reviewed" : `${approver(l[BY])} approved`
  const n = Number(l[COMMITS]) || 0
  const what = l[ALREADY] === "yes" ? `already on ${l[INTO]}` : `merged into ${l[INTO]} (${n} commit${n === 1 ? "" : "s"})`
  // Its tests had passed on exactly this code, so they weren't run again (DEV-14206).
  const tests = l[TESTS_AT] ? ` · tests: passed on this code at ${clock(l[TESTS_AT])}` : ""
  return ev("✓", `${who} · ${what}${l[PUSHED] === "yes" ? " · pushed" : ""}${tests}`, "good", { label: "details", text: r.text.trim() })
}

/** The line of each kind of reply that is an event, from the reply and its labels: one entry a kind, in
 *  name order, saying the labels it reads. A kind that isn't here stays a message. */
const LINES: Record<string, (r: Reply, l: Record<string, string>) => Line> = {
  /** by=jacob: Jacob's `a` (src/actions.ts). */
  [KINDS.approval]: (_r, l) => ev("✓", `${approver(l[BY])} approved`, "good"),

  /** author=<worker>: `issue ready`. Its rebase onto its base before review, or why not (DEV-15260):
   *  rebased=<sha>|no, rebased.onto and (when not) why. */
  [KINDS.handOff]: (r, l) => ev("◑", `${r.who}: ready for review${rebasedTail(l[REBASED], l[REBASED_ONTO], l[WHY])}`, "handOff", { label: "summary", text: r.text.trim() }),

  /** No labels: what happened in Linear (DEV-13111: the comments before import), its first line the
   *  line, the rest folded. */
  [KINDS.linear]: (r) => ev("◇", firstLine(r.text), "info", { label: "in Linear", text: rest(r.text) }),

  [KINDS.merged]: landed,

  /** A landing from before it was called merged. */
  [KINDS.mergedOld]: landed,

  /** why: what stopped the landing. */
  [KINDS.mergeFailed]: (r, l) => {
    const why = l[WHY] ?? r.text.match(/didn't merge\**:\s*(.*?)\. Nothing landed/s)?.[1] ?? firstLine(r.text)
    return ev("✕", `didn't merge: ${why}`, "bad", { label: "details", text: r.text.trim() })
  },

  /** event=opened, pr, url, commits: a pull request opened (DEV-12682).
   *  event=ready|draft|closed|reopened, pr, url, by: one the poll saw move (DEV-12691).
   *  event=linked|unlinked|merged, pr, url, by, link, via: one linked by its Linear key or branch, and
   *  what became of it (DEV-12726).
   *  DEV-12697: event=checks|failed, pr, url, why: its checks failed (sent to its agent), or it couldn't
   *  be updated or a fix pushed; event=updated, pr, url, into, scope=rebase|merge: its branch brought up
   *  to date with its base and pushed; event=pushed, pr, url, commits: a fix pushed to it; event=back, pr,
   *  url: a fix or Jacob's `a` with nothing new to push, back with its PR (review 1); event=theirs,
   *  pr, url, by: someone else pushed to its branch;
   *  event=feedback, pr, url, what (its line), change, push.back: teammates' feedback with its worker's view,
   *  his to decide (DEV-12718); event=kept, pr: his `a` on it, no changes. */
  [KINDS.pr]: (r, l) => {
    const pr = `PR #${l[PR] ?? "?"}`
    const by = l[BY] ? ` by ${l[BY]}` : ""
    const fold = { label: "pull request", text: r.text.trim() }
    if (l[PR_EVENT] === "checks") return ev("✕", `${pr}: ${l[WHY]?.replace(/^its /, "") ?? "checks failed"}: to its agent`, "bad", fold)
    if (l[PR_EVENT] === "failed") return ev("✕", `${pr}: ${l[WHY] ?? firstLine(r.text)}`, "bad", fold)
    if (l[PR_EVENT] === "updated") return ev("◇", `${pr} ${l[SCOPE] === "merge" ? `${l[INTO] ?? "main"} merged in` : `rebased onto ${l[INTO] ?? "main"}`} and pushed`, "info", fold)
    if (l[PR_EVENT] === "pushed") {
      const n = Number(l[COMMITS]) || 0
      return ev("◇", `fix pushed to ${pr} · ${n} commit${n === 1 ? "" : "s"}`, "handOff", fold)
    }
    if (l[PR_EVENT] === "back") return ev("◇", `back with ${pr}: nothing new to push`, "info", fold)
    if (l[PR_EVENT] === "theirs") return ev("●", `${l[BY] ?? "someone"} pushed to ${pr}: its agent has it`, "warn", fold)
    if (l[PR_EVENT] === "ready") return ev("◇", `${pr} marked ready for review${by}: the team's`, "info", fold)
    if (l[PR_EVENT] === "draft") return ev("●", `${pr} is a draft again${l[BY] ? ` (${l[BY]})` : ""}: yours`, "warn", fold)
    if (l[PR_EVENT] === "closed") return ev("✕", `${pr} closed without merging${by}`, "bad", fold)
    if (l[PR_EVENT] === "reopened") return ev("◇", `${pr} reopened${by}`, "info", fold)
    // A PR linked by its Linear key or branch (DEV-12726).
    if (l[PR_EVENT] === "linked") return ev("◇", `${pr}${by} is linked (${l[VIA] ?? "?"}${l[LINK] === "ref" ? ", without closing it" : ""})`, "info", fold)
    if (l[PR_EVENT] === "unlinked") return ev("✕", `${pr} closed without merging: no longer linked`, "bad", fold)
    if (l[PR_EVENT] === "merged") return ev("◇", `${pr} merged${by}: it only referred to this`, "info", fold)
    if (l[PR_EVENT] === "feedback") return ev("◇", l[VIEW_WHAT] ?? `feedback on ${pr}`, "warn", { label: "feedback and view", text: rest(r.text) })
    if (l[PR_EVENT] === "kept") return ev("◇", `no changes: ${pr} is the team's again`, "info")
    const n = Number(l[COMMITS]) || 0
    return ev("◇", `draft PR #${l[PR] ?? "?"} opened · ${n} commit${n === 1 ? "" : "s"}`, "handOff", fold)
  },

  /** scope=identical|rebase|full, why: which review a hand-off after a failed rebase gets (DEV-14231). */
  [KINDS.rebaseCheck]: (r, l) => {
    const why = l[WHY] ?? firstLine(r.text)
    if (l[SCOPE] === "identical") return ev("↻", "rebase only, identical patches: no review", "handOff")
    // With edits beyond the conflicts (DEV-15075), the note lists them by file, folded under it.
    if (l[SCOPE] === "rebase") return ev("↻", `a rebase review: ${why.replace(/^rebase only: /, "")}`, "handOff", /\n- `/.test(r.text) ? { label: "edits", text: r.text.trim() } : null)
    return ev("↻", `a full review: ${why}`, "handOff")
  },

  /** author=<reviewer>, verdict, round, number, to=worker|you; scope=rebase on a rebase review's
   *  (DEV-14231). */
  [KINDS.review]: (r, l) => {
    const n = r.round ?? (Number(l[ROUND]) || null)
    const number = Number(l[NUMBER]) || n // through the issue's life (DEV-10160); older verdicts have only round
    const round = number ? ` (review ${number})` : ""
    const findings = rest(r.text)
    const rebase = l[SCOPE] === "rebase" // a rebase review (DEV-14231), told apart from a full one
    if (r.verdict === "approve") return ev("✓", rebase ? `${r.who}: the rebase keeps both sides (rebase review${number ? ` ${number}` : ""})` : `${r.who} approved${round}`, "good", { label: "findings", text: findings })
    if (r.verdict === "changes") {
      const to = l[TO] ?? (/sent to the worker/.test(firstLine(r.text)) ? "worker" : "you")
      // Its rounds were the project's then (DEV-15154), so its own text says whether it was the last.
      const after = firstLine(r.text).match(/no agreement after (\d+) reviews/)?.[1]
      const where = to === "worker" ? " · sent to the worker" : after ? ` · no agreement after ${after} reviews: yours` : " · yours"
      const what = rebase ? ` to the rebase (rebase review${number ? ` ${number}` : ""})` : round
      return ev("✕", `${r.who} asked for changes${what}${where}`, "warn", { label: "findings", text: findings })
    }
    return ev("?", `${r.who} gave no clear verdict${rebase ? " on the rebase" : ""}${round}`, "warn", { label: "its reply", text: findings })
  },
}
/** Pull request `number`'s address, from the newest of its events in `replies` (kind=pr, its url):
 *  what gx opens in its issue's thread with no message focused (DEV-12700), whatever came after it. */
export function prUrl(replies: readonly Reply[], number: number): string | null {
  return replies.findLast((r) => r.kind === KINDS.pr && r.labels?.[PR] === String(number) && r.labels?.[PR_URL])?.labels?.[PR_URL] ?? null
}

/** The kinds that are events. */
const EVENTS = new Set(Object.keys(LINES))

/** Whether a reply shows as an event line. An approval needs its label: old "Approved." messages
 *  have none and stay messages. */
export const isEvent = (r: Reply) => r.kind !== null && EVENTS.has(r.kind)

/** One reply as the thread shows it. */
export function toItem(r: Reply): ThreadItem {
  if (!isEvent(r)) return { type: "message", reply: r }
  return { type: "event", reply: r, ...LINES[r.kind!]!(r, r.labels ?? {}) }
}

/** A thread's replies as it shows them, oldest first. Jacob's approval and the landing it led to
 *  are one line (`✓ you approved · merged into main (3 commits)`): an approval directly followed by
 *  its landing is left out, the landing saying who approved. `cost`: what its agents spent
 *  (src/cost.ts, DEV-16807), which ends its last landing's line (`merged into main (3 commits) · ~$1.80`). */
export function threadItems(replies: Reply[], cost?: string | null): ThreadItem[] {
  const out: ThreadItem[] = []
  for (const r of replies) {
    const item = toItem(r)
    const prev = out.at(-1)
    // A PR merged on GitHub isn't the approval's landing: GitHub merged it, later (DEV-12691).
    const landing = (r.kind === KINDS.merged || r.kind === KINDS.mergedOld) && r.labels?.[INTO] && !r.labels?.[PR]
    if (landing && !r.labels?.[STANDS] && prev?.type === "event" && prev.reply.kind === KINDS.approval && approver(prev.reply.labels?.[BY]) === approver(r.labels?.[BY])) out.pop()
    out.push(item)
  }
  const last = cost ? out.findLast((x) => x.type === "event" && (x.reply.kind === KINDS.merged || x.reply.kind === KINDS.mergedOld)) : undefined
  if (last?.type === "event") last.line += ` · ${cost}`
  return out
}

/** The card's verdict mark (In Review): the latest agent verdict and who gave it, `✓ claude`,
 *  `✕ claude`, on a later round `✕ claude 2/4`, of the project's `rounds` (DEV-15154). None when
 *  there is no verdict, or the worker handed off again since (a new review is due, so the old verdict
 *  says nothing). */
export function verdictMark(replies: Reply[], rounds: number): { s: string; verdict: string } | null {
  const at = replies.findLastIndex((r) => r.kind === KINDS.review)
  if (at < 0 || replies.slice(at + 1).some((r) => r.kind === KINDS.handOff)) return null
  const v = replies[at]!
  const verdict = v.verdict ?? "unclear"
  const icon = verdict === "approve" ? "✓" : verdict === "changes" ? "✕" : "?"
  const n = v.round ?? (Number(v.labels?.[ROUND]) || 1)
  return { s: `${icon} ${v.who}${n > 1 ? ` ${n}/${rounds}` : ""}`, verdict }
}

/** An event's time: the clock today, else the day and month. */
export function clock(iso: string, now = new Date()): string {
  return new Date(iso).toDateString() === now.toDateString() ? dated(iso).split(" ").at(-1)! : dated(iso)
}

/** A time with its day (`14 Dec 20:05`), for text that stays in a thread and is read later. */
export function dated(iso: string): string {
  const d = new Date(iso)
  return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}
