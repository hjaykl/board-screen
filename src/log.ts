// The daily log (DEV-133): what Jacob is working on, what got done, what was decided, kept as one
// thread a day in the board's log channel (`kind=log`, `day=YYYY-MM-DD`), each entry a reply labelled
// `entry=note|meeting|decision|done|summary` and, when it belongs to one, `project=<slug>`. `n` in the
// screen and `log "…"` from any shell post to today's; the runner exports each day to Markdown in a
// git repo every night (src/log-export.ts), for grep and a copy off the board.
//
// Pure: days, entries, the Markdown of a day, and the `log` command's arguments. The board's side is
// Store's (logDay, logEntry, logEntries).

import type { MessageView } from "@vercel/board"
import {
  AUTHOR,
  DAY,
  ENTRIES,
  ENTRY,
  KIND,
  KINDS,
  PROJECT,
} from "./labels"

/** The channel a config that names none keeps its log in. */
export const LOG_CHANNEL = "log"

export type EntryKind = (typeof ENTRIES)[number]

/** An entry of a day's log, as the export and `log --show` write it. `author`: an agent's profile, or
 *  null for Jacob's own. */
export type LogEntry = {
  at: string
  author: string | null
  entry: EntryKind
  id: string
  project: string | null
  text: string
}

const two = (n: number) => String(n).padStart(2, "0")

/** The day `now` is in, here: YYYY-MM-DD. A day is Jacob's local one, not UTC's, so a note at 00:30
 *  goes in the new day's thread. */
export const dayOf = (now: Date): string => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`

/** Whether `s` is a real day, YYYY-MM-DD. */
export function isDay(s: string): boolean {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return false
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return dayOf(d) === s
}

/** The day `n` days before `day` (after it when n is negative). */
export function daysBefore(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number]
  return dayOf(new Date(y, m - 1, d - n))
}

/** A day as a person reads it: `Tuesday 15 December 2026`. */
export function dayTitle(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number]
  const at = new Date(y, m - 1, d)
  return `${at.toLocaleDateString("en-GB", { weekday: "long" })} ${d} ${at.toLocaleDateString("en-GB", { month: "long" })} ${y}`
}

/** A day's root: its text and labels, and the idempotency key it is posted with, so the screen and
 *  `log` posting the first entry of a day at once make one thread. */
export function dayRoot(day: string) {
  return { text: `Log · ${dayTitle(day)}`, labels: { [KIND]: KINDS.log, [DAY]: day }, key: `log-${day}` }
}

/** What Jacob typed for an entry: a first word `/meeting`, `/decision`, `/done`, `/summary` or
 *  `/note` says its kind (a note when there's none); the rest is its text. */
export function parseEntry(raw: string): { entry: EntryKind; text: string } {
  const m = raw.trim().match(/^\/(\w+)(?:\s+([\s\S]*))?$/)
  const kind = m && (ENTRIES as readonly string[]).includes(m[1]!.toLowerCase()) ? (m[1]!.toLowerCase() as EntryKind) : null
  return kind ? { entry: kind, text: (m![2] ?? "").trim() } : { entry: "note", text: raw.trim() }
}

/** An entry's labels on the board. */
export const entryLabels = (entry: EntryKind, project: string | null, author: string | null = null): Record<string, string> => ({
  [ENTRY]: entry,
  ...(project ? { [PROJECT]: project } : {}),
  ...(author ? { [AUTHOR]: author } : {}),
})

/** A reply of a day's thread as an entry; null when it's deleted or empty. One posted by hand with no
 *  `entry` label is a note. */
export function toEntry(m: MessageView): LogEntry | null {
  if (m.deleted || !m.text.trim()) return null
  const e = m.labels?.[ENTRY] ?? ""
  return {
    id: m.id,
    at: m.createdAt,
    entry: (ENTRIES as readonly string[]).includes(e) ? (e as EntryKind) : "note",
    project: m.labels?.[PROJECT] || null,
    author: m.labels?.[AUTHOR] || null,
    text: m.text.trim(),
  }
}

/** The time of day of an ISO time, here: `09:12`. */
const localTime = (iso: string) => {
  const d = new Date(iso)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A day's log as Markdown, oldest entry first: one list item each, `- 09:12 decision (board-screen):
 *  its text`, so `grep decision ~/Notes/log/*` finds a line with its day in the file's name. A long
 *  entry's further lines are indented under it. `time` turns an entry's time into its time of day. */
export function logMarkdown(day: string, entries: LogEntry[], time: (iso: string) => string = localTime): string {
  const items = [...entries]
    .sort((a, b) => a.at.localeCompare(b.at) || Number(a.id) - Number(b.id))
    .map((e) => {
      const tags = [e.project, e.author].filter(Boolean).join(", ")
      const [first, ...more] = e.text.split("\n")
      const rest = more.map((l) => (l.trim() ? `  ${l}` : "")).join("\n")
      return `- ${time(e.at)} ${e.entry}${tags ? ` (${tags})` : ""}: ${first}${rest ? `\n${rest}` : ""}`
    })
  return `# ${dayTitle(day)}\n\n${items.length ? items.join("\n") : "Nothing logged."}\n`
}

// ---- `done` entries the runner makes from the day's board events (DEV-12637, src/runner/log-entries.ts)

/** What an issue's landing said (its `merged` reply's labels): the branch it went into, how many
 *  commits, and whether it was there already. */
export type Landing = { into: string; commits: number; already: boolean }

/** The entry for an issue done: `DEV-12 Message field: merged into main (3 commits)` when it landed,
 *  else `DEV-12 Message field: done`. One entry for both, since a landing is what moves it to Done. */
export function doneEntry(key: string, title: string, landed: Landing | null): string {
  const what = !landed ? "done" : landed.already ? `done, already on ${landed.into}` : `merged into ${landed.into} (${landed.commits} commit${landed.commits === 1 ? "" : "s"})`
  return `${key} ${title}: ${what}`
}

/** How much of a hand-off's summary its entry keeps. */
const SUMMARY_LINE = 200

/** The entry for a hand-off (`issue ready`): `DEV-12 Message field: ready for review: <the summary's
 *  first line>`. Only its first line: the rest is in the issue's thread, and an entry is one line of
 *  the export. */
export function handOffEntry(key: string, title: string, summary: string): string {
  const first = summary.split("\n").map((l) => l.replace(/^#+\s*/, "").replaceAll("**", "").trim()).find(Boolean) ?? ""
  const line = first.length > SUMMARY_LINE ? `${first.slice(0, SUMMARY_LINE - 1).trimEnd()}…` : first
  return `${key} ${title}: ready for review${line ? `: ${line}` : ""}`
}

// ---- an agent's own entries (`issue log`, DEV-12640, src/runner/agent-requests.ts)

/** The kinds an agent may log. Its notes and decisions are its own; `done` is the runner's (from the
 *  board's events, so nothing is reported twice), `meeting` is Jacob's, and nothing writes a `summary` yet. */
export const AGENT_ENTRIES = ["note", "decision"] as const satisfies readonly EntryKind[]
export type AgentEntry = (typeof AGENT_ENTRIES)[number]

/** The longest entry an agent may log. An entry is a line of the day, not a report: the detail goes
 *  in its issue's thread, and the board would refuse past 10,000 characters as the runner's error. */
export const AGENT_ENTRY_MAX = 2000

/** An agent's entry, under its issue as the runner's are: `DEV-12 Message field: <its text>`, so the
 *  day reads without looking the issue up. */
export const agentEntry = (key: string, title: string, text: string) => `${key} ${title}: ${text.trim()}`

// ---- the `log` command (src/log-main.ts)

export const LOG_USAGE = [
  'usage: log "what happened"           a note in today\'s log',
  '       log --meeting|--decision|--done "…"   (or --kind <note|meeting|decision|done|summary>)',
  '       log --project <slug> "…"      the entry belongs to a project',
  "       log -                         the entry from stdin",
  "       log                           write it in $EDITOR",
  "       log --show [YYYY-MM-DD]       print a day's log (today's unless it says)",
  "       log --export [YYYY-MM-DD]     write a day's Markdown now (today's unless it says)",
].join("\n")

export type LogArgs =
  | { kind: "post"; entry: EntryKind | null; project: string | null; text: string | null; stdin: boolean }
  | { kind: "show"; day: string | null }
  | { kind: "export"; day: string | null }

/** `log`'s arguments, or why they're wrong. `text` null with `stdin` false: write it in $EDITOR.
 *  `entry` null: no option said its kind, so the text's first word may (parseEntry). */
export function parseLogArgs(argv: string[]): LogArgs | string {
  let entry: EntryKind | null = null
  let project: string | null = null
  const words: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === "--") {
      words.push(...argv.slice(i + 1))
      break
    }
    if (a === "--show" || a === "--export") {
      const day = argv[i + 1] ?? null
      if (argv.length > i + 2 || i > 0) return `${a} takes only a day`
      if (day !== null && !isDay(day)) return `${a}: ${day} isn't a day (YYYY-MM-DD)`
      return { kind: a === "--show" ? "show" : "export", day }
    }
    const kind = a === "--kind" ? argv[++i] : a.startsWith("--") ? a.slice(2) : null
    if (a === "--project" || a === "-p") {
      project = argv[++i] ?? null
      if (!project) return `${a} needs a project's slug`
      continue
    }
    if (kind !== null) {
      if (!kind || !(ENTRIES as readonly string[]).includes(kind)) return a === "--kind" ? `--kind takes ${ENTRIES.join(", ")}` : `no option ${a}`
      if (entry && entry !== kind) return "an entry has one kind"
      entry = kind as EntryKind
      continue
    }
    words.push(a)
  }
  if (words.length === 1 && words[0] === "-") return { kind: "post", entry, project, text: null, stdin: true }
  const text = words.join(" ").trim()
  if (words.length && !text) return "the entry is empty"
  return { kind: "post", entry, project, text: text || null, stdin: false }
}
