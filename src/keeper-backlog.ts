// The keeper's morning look at the backlog (DEV-14020, step 6 of docs/proposals/lead.md). Counting found
// no hygiene problem on 16 Dec that Home didn't already show; reading the backlog did: at least 4 of its
// 60 issues were already built or filed twice (DEV-137, DEV-170, DEV-16771, DEV-16762). Only reading
// finds those, so once a day the keeper's morning run (DEV-14017) is also given the project's backlog and
// may put what it finds to Jacob as suggestions (DEV-147, `issue suggest`). The runs after landings and
// on `u` aren't: no backlog, no suggestions.
//
// What it is given: each backlog issue's key, title, age, the issue it came from, the parent it is under
// and the start of its text (TEXT_MAX), about 4,000 tokens for 60 issues; with more than BACKLOG_MAX, the
// oldest and the newest, and how many in between are left out. Beside it, what landed lately (in flight
// is in the update's facts already), its project's open suggestions, and what Jacob dropped lately, so a
// `new` reworded can't come back (the board keys a drop by its parts, and a reworded title is new parts).
// Every list cut to a cap says how many it left out and how to list them (review 1).
//
// What it looks for: already built, the same as another issue, overtaken by something decided or built
// since. Not style, size, priority or what to do next: that is the lead's (DEV-135).
//
// Pure: the look counted from the board, and its part of the brief. The runner (src/runner/keeper.ts)
// gathers it for the morning's brief only; the brief itself is src/keeper.ts's.

import type { Suggestion } from "./suggestions"
import {
  dayText,
  OPEN_MAX,
} from "./suggestions"
import {
  type Issue,
  projectOf,
} from "./model"

/** The most backlog issues the brief holds: half the oldest, half the newest. About 65 tokens each, so
 *  80 is about 5,300, beside the update's own 2,000 and Claude Code's 43,000 (docs/proposals/lead.md). */
export const BACKLOG_MAX = 80
/** How much of an issue's text the brief holds: enough to tell what it asks for. */
export const TEXT_MAX = 200
/** What counts as landed lately: what an issue in the backlog may have been built by. */
export const LANDED_DAYS = 14
/** The most landed lately the brief holds, newest first: a title is about 20 tokens, so 150 is about
 *  3,000. board-screen landed about 190 issues in the 14 days to 17 Dec, and 40 covered less than a day
 *  (review 1); past it, the brief says how many are left out and how to list them. */
export const LANDED_MAX = 150
/** What counts as dropped lately: what the brief asks not to be suggested again in other words. */
export const DROPPED_DAYS = 30
/** The most dropped lately the brief holds, newest first; past it, the brief says how many are left out. */
export const DROPPED_MAX = 20
/** How much of a dropped suggestion's reason the brief holds. */
const WHY_MAX = 160

const DAY = 86400e3

/** A backlog issue as the brief holds it. `age`: whole days since it was filed. */
export type BacklogLine = { key: string; title: string; age: number; from: string | null; parent: string | null; text: string }

/** What the morning run is given beside the update's facts. `left`: backlog issues left out, in the
 *  middle by age; `landedLeft`, `droppedLeft`: the oldest of each left out past their caps. */
export type BacklogLook = {
  backlog: BacklogLine[]
  left: number
  landed: { key: string; title: string; at: string }[]
  landedLeft: number
  open: { key: string; line: string }[]
  dropped: { key: string; line: string; why: string; at: string }[]
  droppedLeft: number
}

/** The start of a text on one line: at most `max` characters, cut at a word with "…" when longer. */
export function textStart(text: string, max = TEXT_MAX): string {
  const one = text.replace(/\s+/g, " ").trim()
  if (one.length <= max) return one
  const cut = one.slice(0, max)
  const at = cut.lastIndexOf(" ")
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`
}

/** What backlogLook() is told: a field a line, in name order. */
type BacklogLookOptions = {
  /** The issue an issue came from, by key: its `from` (filed by an agent) or the Done issue it follows. */
  fromOf: (i: Issue) => string | null
  /** Every issue on the board. */
  issues: Issue[]
  now: number
  /** The project's slug. */
  slug: string
  /** Every suggestion on the board, open or ended. */
  suggestions: Suggestion[]
}

/** The project's backlog as the morning run is briefed with it, oldest first, cut to BACKLOG_MAX by
 *  leaving out the middle: the oldest are the likeliest built or overtaken, the newest the likeliest
 *  filed twice. A suggestion is the project's when it says so, or any part names one of its issues. */
export function backlogLook({ fromOf, issues, now, slug, suggestions }: BacklogLookOptions): BacklogLook {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const ours = (i: Issue) => projectOf(i, byId) === slug
  const all = issues
    .filter((i) => i.status === "backlog" && ours(i))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || Number(a.id) - Number(b.id))
  const half = Math.ceil(BACKLOG_MAX / 2)
  const shown = all.length > BACKLOG_MAX ? [...all.slice(0, half), ...all.slice(all.length - (BACKLOG_MAX - half))] : all
  const theirs = (s: Suggestion) => s.project === slug || s.parts.some((p) => {
    const i = p.issue ? byId.get(p.issue) : undefined
    return !!i && ours(i)
  })
  const landed = issues
    .filter((i) => i.status === "done" && i.doneAt && now - Date.parse(i.doneAt) < LANDED_DAYS * DAY && ours(i))
    .sort((a, b) => b.doneAt!.localeCompare(a.doneAt!))
  const dropped = suggestions
    .filter((s) => s.ended === "dropped" && s.endedAt && now - Date.parse(s.endedAt) < DROPPED_DAYS * DAY && theirs(s))
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))
  return {
    backlog: shown.map((i) => ({
      key: i.key,
      title: i.title,
      age: Math.max(0, Math.floor((now - Date.parse(i.createdAt)) / DAY)),
      from: fromOf(i),
      parent: i.parent ? (byId.get(i.parent)?.key ?? null) : null,
      text: textStart(i.body),
    })),
    left: all.length - shown.length,
    landed: landed.slice(0, LANDED_MAX).map((i) => ({ key: i.key, title: i.title, at: i.doneAt! })),
    landedLeft: Math.max(0, landed.length - LANDED_MAX),
    open: suggestions.filter((s) => !s.ended && theirs(s)).map((s) => ({ key: s.key, line: s.line })),
    dropped: dropped.slice(0, DROPPED_MAX).map((s) => ({ key: s.key, line: s.line, why: textStart(s.why, WHY_MAX), at: s.endedAt! })),
    droppedLeft: Math.max(0, dropped.length - DROPPED_MAX),
  }
}

const age = (days: number) => (days === 0 ? "today" : `${days}d`)

/** A backlog issue on one line, then its text: `DEV-170 Finishing a to-do tells the agent · 9d · from DEV-160`, then its text. */
const backlogLine = (b: BacklogLine) =>
  [`  - ${b.key} ${b.title} · ${age(b.age)}${b.from ? ` · from ${b.from}` : ""}${b.parent ? ` · under ${b.parent}` : ""}`, ...(b.text ? [`    ${b.text}`] : [])].join("\n")

/** The morning's part of the keeper's brief: the backlog and what landed lately, what to look for, how
 *  to check it, how to say so, and what not to ask again. `cli`: the `issue` command. */
export function backlogBrief(o: { look: BacklogLook; slug: string; cli: string }): string {
  const { look, cli, slug } = o
  const shown = look.backlog.length
  const half = Math.ceil(BACKLOG_MAX / 2)
  const backlog = !shown
    ? "  - none"
    : look.left
      ? [...look.backlog.slice(0, half).map(backlogLine), `  - (${look.left} more in between, left out: \`${cli} list --project ${slug} --all\` lists them)`, ...look.backlog.slice(half).map(backlogLine)].join("\n")
      : look.backlog.map(backlogLine).join("\n")
  const lines = <T>(xs: T[], say: (x: T) => string) => (xs.length ? xs.map((x) => `  - ${say(x)}`).join("\n") : "  - none")
  return [
    [
      "This morning you also read the project's backlog. Look for three things only:",
      "- already built: what it asks for is in the code or landed under another issue;",
      "- the same as another issue, open or done;",
      "- overtaken: something decided or built since makes it wrong or not needed.",
      "Not style, size, priority or what to do next: that is the lead's. Nothing found is a fine answer, and the usual one.",
    ].join("\n"),
    [
      "Check before you suggest anything. A wrong \"already built\" costs Jacob more than a missed one.",
      `- Read both issues with \`${cli} show DEV-n\`: the one you would cancel and the one you name as the reason.`,
      "- When you say something is built, find it: in the code here, or in `git log` (search it for the key or the words). Not found, not suggested.",
      "- Only what you have checked. If you aren't sure, leave it.",
    ].join("\n"),
    [
      `Say what you found with \`${cli} suggest\`, before you write the update. Jacob accepts or drops each one with one key.`,
      `- Mostly a cancel, whose reason names the other issue: \`${cli} suggest cancel DEV-a built by DEV-b --why "DEV-b built what DEV-a asks for: <where, in the code or git log>"\`.`,
      `- Where it is plainly what's wrong, \`needs DEV-n +DEV-a\` (it waits on another) or \`milestone DEV-n <slug>\`.`,
      `- Several changes in one suggestion (\`--and cancel DEV-b …\`) only when they have one reason, such as three issues that one landing overtook: Jacob says yes or no to all of them at once. Otherwise one suggestion each.`,
      `- At most ${OPEN_MAX} open at a time, yours included from earlier mornings. --why says what you checked, naming the other issue.`,
      "- If it refuses one, read why: correct it, or leave it.",
      "- The update stays the update: don't list your suggestions in it. Home shows them.",
    ].join("\n"),
    `The backlog, oldest first (${shown + look.left} issues${look.left ? `, ${shown} of them here` : ""}): key, title, age, the issue it came from or is under, and the start of its text:\n${backlog}`,
    `Landed in the last ${LANDED_DAYS} days, newest first${look.landedLeft ? ` (the newest ${look.landed.length}; ${look.landedLeft} older ones are left out: \`${cli} list --project ${slug} --status done\` lists every done issue)` : ""}:\n${lines(look.landed, (l) => `${l.key} ${l.title} (${l.at.slice(0, 10)})`)}`,
    `Your project's open suggestions:\n${lines(look.open, (s) => `${s.key} ${s.line}`)}`,
    `What Jacob dropped in the last ${DROPPED_DAYS} days${look.droppedLeft ? ` (the newest ${look.dropped.length}; ${look.droppedLeft} older ones are left out: \`${cli} suggestions --project ${slug} --ended\` lists them)` : ""}. Don't suggest any of it again, in these words or in others:\n${lines(look.dropped, (s) => `${s.line} (dropped ${dayText(s.at)})${s.why ? `: ${s.why}` : ""}`)}`,
  ].join("\n\n")
}
