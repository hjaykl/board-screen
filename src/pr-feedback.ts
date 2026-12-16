// Teammates' feedback on a pull request (DEV-12718; DEV-12564's proposal, section 2's table: "a
// teammate's review … or comments on the PR"). Jacob, 2026-12-15: teammates' comments and reviews stay
// on GitHub; the agent reads them but never answers there, and nothing acts on them without his go.
// So the runner asks the worker only for its view (what it would change, what it would push back on,
// and why), posts that as an event with the feedback folded under it, and the issue is his until he
// says: `x` sends the work, `a` keeps the PR as it is.
//
// Pure: what's new since pr.seen.*, when it's due (a review at once, loose comments once they have been
// quiet for QUIET), what the event and the Needs-you row say, the message that asks for the view, and
// how many changes and push-backs the answer names.

import type {
  Author,
  Feedback,
  FeedbackReview,
  Newest,
  PrComment,
  Submitted,
} from "./github"

/** The newest review submission and PR comment the worker has given its view on (pr.seen.*), or a
 *  view covers (pr.view.upto). A review is new by when it was submitted, never by its number: GitHub
 *  numbers a review, and its line comments, when its author starts it (review 1). Its line comments
 *  come with it: a reply to one is a review of its own. */
export type Seen = Newest

/** How long loose comments wait for another before the worker is asked, so a burst is one view. */
export const QUIET = 5 * 60_000

/** pr.seen.review's value: `<when>/<id>,<id>`, the newest submission and the reviews submitted then. */
export const submittedText = (r: Submitted) => `${r.at}/${r.ids.join(",")}`

/** pr.seen.review read back: null when it isn't one. */
export function parseSubmitted(text: string | null): Submitted | null {
  const m = text?.match(/^([^/]+)\/([\d,]*)$/)
  if (!m) return null
  return { at: m[1]!, ids: m[2]!.split(",").filter(Boolean).map(Number) }
}

/** pr.view.upto's value: `<comment>;<review>`, each as its pr.seen label has it, or empty. */
export const seenText = (s: Seen) => `${s.comment ?? ""};${s.review ? submittedText(s.review) : ""}`

/** pr.view.upto read back: null when it isn't one. */
export function parseSeen(text: string | null): Seen | null {
  const m = text?.match(/^(\d*);(.*)$/)
  if (!m) return null
  return { comment: m[1] ? Number(m[1]) : null, review: m[2] ? parseSubmitted(m[2]) : null }
}

/** Whether a review submitted at `at` as `id` is newer than `seen`: submitted later, or at the same
 *  moment and not among those seen then. */
const after = (at: string, id: number, seen: Submitted | null) => !seen || at > seen.at || (at === seen.at && !seen.ids.includes(id))

/** Whether `newest` (what the PR poll's tracked read says) holds anything newer than `seen`. */
export function anyNewer(newest: Newest | undefined, seen: Seen): boolean {
  if (!newest) return false
  if (newest.comment !== null && newest.comment > (seen.comment ?? 0)) return true
  return !!newest.review && newest.review.ids.some((id) => after(newest.review!.at, id, seen.review))
}

/** What's new: the reviews (with their line comments) submitted since `seen`, and the comments newer
 *  than it (and none past `upto`, for the view of a set already asked about), by people; and the
 *  newest of each among them, bots' and those with nothing to say included, so the next look passes
 *  over those. */
export type New = { reviews: FeedbackReview[]; comments: PrComment[]; upto: Seen }

/** `had` with a review submitted at `at` as `id` taken in. */
function taken(had: Submitted | null, at: string, id: number): Submitted {
  if (!had || at > had.at) return { at, ids: [id] }
  if (at < had.at || had.ids.includes(id)) return had
  return { at, ids: [...had.ids, id].sort((a, b) => a - b) }
}

export function newFeedback(fb: Feedback, seen: Seen, upto: Seen | null = null): New {
  const out: New = { reviews: [], comments: [], upto: { ...seen } }
  for (const r of fb.reviews) {
    if (!r.at || !after(r.at, r.id, seen.review)) continue
    if (upto && (!upto.review || after(r.at, r.id, upto.review))) continue
    out.upto.review = taken(out.upto.review, r.at, r.id)
    // A review dismissed since, or a bot's, isn't a teammate's say; an approval with nothing written
    // says nothing to act on (the proposal: "approved, nothing to say", shown, nothing to do).
    const lines = r.lines.filter((l) => !l.by.bot && l.body)
    if (r.by.bot || r.state === "dismissed" || (!r.body && !lines.length)) continue
    out.reviews.push({ ...r, lines })
  }
  for (const c of fb.comments) {
    if (c.id <= (seen.comment ?? 0) || (upto && c.id > (upto.comment ?? 0))) continue
    out.upto.comment = Math.max(out.upto.comment ?? 0, c.id)
    if (!c.by.bot && c.body) out.comments.push(c)
  }
  return out
}

/** When the worker is asked for its view of what's new: at once for a review (one submission, its say
 *  complete), once the newest loose comment has had QUIET with no other (`until`), or never (nothing a
 *  person said: pr.seen moves on quietly). */
export function due(n: New, now: number): { at: "now" } | { at: "wait"; until: number } | { at: "none" } {
  if (n.reviews.length) return { at: "now" }
  if (!n.comments.length) return { at: "none" }
  const newest = Math.max(...n.comments.map((c) => (c.at ? Date.parse(c.at) : 0)))
  return newest + QUIET > now ? { at: "wait", until: newest + QUIET } : { at: "now" }
}

/** What each review's state is called: the strongest of a person's says who they are in the headline. */
const SAYS: Record<FeedbackReview["state"] | "comment", { rank: number; words: string }> = {
  approved: { rank: 1, words: "approved with comments" },
  changes: { rank: 2, words: "asked for changes" },
  comment: { rank: 0, words: "commented" },
  commented: { rank: 0, words: "commented" },
  dismissed: { rank: 0, words: "commented" },
}

const and = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`)

/** What the feedback was, in a line: `sam asked for changes on PR #14`, `sam asked for changes and lee
 *  commented on PR #14`. The event's line and the Needs-you row. */
export function feedbackWhat(n: New, pr: number): string {
  const by = new Map<string, keyof typeof SAYS>()
  const say = (who: Author, what: keyof typeof SAYS) => {
    const had = by.get(who.login)
    if (!had || SAYS[what].rank > SAYS[had].rank) by.set(who.login, what)
  }
  for (const r of n.reviews) {
    if (r.body || r.state === "changes" || r.state === "approved") say(r.by, r.state)
    for (const l of r.lines) say(l.by, l.by.login === r.by.login ? r.state : "comment")
  }
  for (const c of n.comments) say(c.by, "comment")
  const groups = new Map<string, string[]>()
  for (const [who, what] of by) groups.set(SAYS[what].words, [...(groups.get(SAYS[what].words) ?? []), who])
  const parts = [...groups].map(([words, who]) => `${and(who)} ${words}`)
  return parts.length ? `${and(parts)} on PR #${pr}` : `feedback on PR #${pr}`
}

const quote = (text: string) =>
  text
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n")

/** The feedback as Markdown, oldest first: each review (who, what they said, each line comment by
 *  file and line), then the PR's comments. What the worker is shown, and what's folded under the event. */
export function feedbackText(n: New): string {
  const out: string[] = []
  for (const r of n.reviews) {
    const did = r.state === "changes" ? "asked for changes" : r.state === "approved" ? "approved" : "reviewed"
    out.push(`**${r.by.login}** ${did}${r.body ? ":" : ", on lines:"}`)
    if (r.body) out.push(quote(r.body))
    for (const l of r.lines) out.push(`- \`${l.path}${l.line === null ? "" : `:${l.line}`}\`${l.by.login === r.by.login ? "" : ` (${l.by.login})`}:\n${quote(l.body).replace(/^/gm, "  ")}`)
  }
  for (const c of n.comments) out.push(`**${c.by.login}** commented:`, quote(c.body))
  return out.join("\n\n")
}

/** What the worker is asked: its view, and nothing else. Its answer is the view's event, never a
 *  hand-off, and nothing it does here may reach GitHub (Jacob: the agent never responds there). */
export function viewForWorker(o: { what: string; url: string; feedback: string }): string {
  return [
    `${VIEW_ASK}${o.url}): ${o.what}. It's below.`,
    "Jacob decides what happens next, and wants your view first: what you would change, what you would push back on, and why. Only answer here: don't edit, commit or push anything, don't hand off, and don't reply, resolve or react on GitHub.",
    "Answer in two parts, headed **Would change** and **Would push back on**, with a bullet for each point (what, and why), and `nothing` under a heading with none.",
    o.feedback,
  ].join("\n\n")
}

/** How the message asking for a view starts. */
const VIEW_ASK = "Feedback came on your pull request ("

/** Whether a turn's prompt is the runner's request for a view (review 1): one called undelivered that
 *  arrives late opens a turn that is the worker answering it, never Jacob's go for changes. */
export const isViewAsk = (prompt: string | null) => !!prompt?.trimStart().startsWith(VIEW_ASK)

/** How many points the answer lists under its Would change and Would push back on headings (a
 *  Markdown heading, a bold line, or a line ending in a colon), counting the bullets at its outer
 *  level. Null when it doesn't have both headings: then the event doesn't count. */
export function viewCounts(text: string): { change: number; push: number } | null {
  const lines = text.split("\n")
  // A heading is a line of its own that isn't a bullet: `## Would change`, `**Would change**`, `Would change:`.
  const heading = (l: string) => {
    const raw = l.trim()
    if (/^([-*+]\s|\d+[.)]\s)/.test(raw) || !(/^(#|\*\*|__)/.test(raw) || /:$/.test(raw))) return null
    const t = raw.replace(/^#+\s*/, "").replace(/[*_]/g, "").replace(/:$/, "").trim().toLowerCase()
    if (/^(i )?(would )?push back( on)?$/.test(t)) return "push"
    if (/^(i )?would change$/.test(t)) return "change"
    return "other"
  }
  const counts: Partial<Record<"change" | "push", number>> = {}
  let at: "change" | "push" | null = null
  let indent = Infinity
  for (const l of lines) {
    const h = heading(l)
    if (h) {
      at = h === "other" ? null : h
      if (at) counts[at] = 0
      indent = Infinity
      continue
    }
    const m = at && l.match(/^(\s*)(?:[-*+]|\d+[.)])\s+\S/)
    if (!at || !m) continue
    const depth = m[1]!.length
    if (depth < indent) {
      indent = depth
      counts[at] = 1
    } else if (depth === indent) counts[at]! += 1
  }
  return counts.change === undefined || counts.push === undefined ? null : { change: counts.change, push: counts.push }
}

/** What the event's line adds after the feedback: `claude would change 2, push back on 1`. */
export function viewTail(agent: string, counts: { change: number; push: number } | null): string {
  if (!counts) return `${agent} gave its view`
  if (!counts.change && !counts.push) return `${agent} would change nothing`
  return `${agent} would ${[counts.change ? `change ${counts.change}` : "", counts.push ? `push back on ${counts.push}` : ""].filter(Boolean).join(", ")}`
}

/** The view's event, the thread's record: the feedback's line, its address, the feedback and the view
 *  (or why there's none) folded under it. */
export function viewText(o: { what: string; url: string; feedback: string; agent: string; view: string | null; why?: string }): string {
  const head = o.view?.trim() ? `## ${o.agent}'s view` : "## No view"
  const parts = (feedback: string, view: string) =>
    `**${o.what}**: ${o.url}\n\n## The feedback\n\n${feedback}\n\n${head}\n\n${view}\n\nx sends ${o.agent} to make the changes (you can edit what it's told), a keeps the PR as it is, and writing asks more. Answering the team is yours, on GitHub.`
  const feedback = o.feedback || "(none to show)"
  const view = o.view?.trim() || o.why || "Its agent gave none."
  const whole = parts(feedback, view)
  if (whole.length <= MAX) return whole
  // Over what the board takes (review 1): each part keeps an even share of the room, a part shorter
  // than its share giving the rest to the other, and says where the rest is.
  const room = MAX - parts("", "").length
  const half = Math.floor(room / 2)
  const viewRoom = view.length <= half ? view.length : Math.max(half, room - feedback.length)
  return parts(cut(feedback, room - viewRoom, "the rest is on GitHub: gx opens the PR"), cut(view, viewRoom, `the rest is in ${o.agent}'s tab: gt`))
}

/** The most characters a board message holds (src/field.ts's limit): the event is cut to fit. */
const MAX = 10_000

/** `text` cut to `n` characters at most, saying where the rest is. */
function cut(text: string, n: number, rest: string): string {
  if (text.length <= n) return text
  const note = `\n\n(cut short: ${rest})`
  return `${text.slice(0, Math.max(0, n - note.length)).trimEnd()}${note}`
}

/** The view event's key: the issue, the PR, and the newest IDs it covers, so a restart posts it once
 *  and the next feedback is a new event. */
export const viewKey = (id: string, pr: number, upto: Seen) => `pr:${id}:${pr}:feedback:${seenText(upto)}`
