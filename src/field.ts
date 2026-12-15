// The message field's brains, without a terminal: what Jacob wrote before (up/down), what an `@` or
// a `/` under the cursor could become, and what a sent `/command` means. The UI (ui/field.tsx) asks
// these; the web app later can too.
//
//   history    every message sent from the screen, newest last, shared by all threads like a shell's,
//              kept in the state folder's history.json (or $BOARD_SCREEN_HISTORY)
//   @          an issue (by key or title) or an agent profile
//   /          the screen's own commands (/agent, /move, /edit, /review, /changes), then the issue's agent's own
//              (/model, /compact…), which go to the agent's pane and never onto the board. A known
//              /word followed by words it doesn't take ("/review the README too") is a message; an
//              unlisted one ("/review-pr 123", "/tmp is full") is asked about (DEV-10740)

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import {
  dirname,
  join,
} from "node:path"
import { stateDir } from "./requests"
import type {
  Issue,
  Status,
} from "./model"

// ---- history

const MAX = 200

/** In the state folder, so a second screen with its own ($BOARD_SCREEN_STATE) has its own history
 *  rather than rewriting the first one's (DEV-1258). */
export function historyPath(): string {
  return process.env.BOARD_SCREEN_HISTORY || join(stateDir(), "history.json")
}

/** Up/down through what was sent. While browsing, the text being written is kept as the draft and
 *  comes back past the newest entry. Editing a recalled entry starts browsing again from there. */
export class History {
  private items: string[]
  private at: number | null = null // the entry shown, or null while not browsing
  private draft = ""
  private shown = "" // what the field was set to, to tell an edit

  constructor(private path: string | null = historyPath()) {
    this.items = path ? load(path) : []
  }

  get entries(): readonly string[] {
    return this.items
  }

  /** The entry before the one shown, or null when there is none (the field stays as it is). */
  older(current: string): string | null {
    if (this.at !== null && current !== this.shown) this.at = null // edited: browse from the newest again
    if (this.at === null) {
      if (!this.items.length) return null
      this.draft = current
      this.at = this.items.length
    }
    if (this.at === 0) return null
    this.at--
    return (this.shown = this.items[this.at]!)
  }

  /** The entry after the one shown, the draft past the newest, or null when not browsing. */
  newer(current: string): string | null {
    if (this.at === null || current !== this.shown) return (this.at = null), null
    this.at++
    if (this.at >= this.items.length) {
      this.at = null
      return this.draft
    }
    return (this.shown = this.items[this.at]!)
  }

  get browsing(): boolean {
    return this.at !== null
  }

  add(text: string) {
    this.at = null
    this.draft = ""
    const t = text.trim()
    if (!t) return
    this.items = [...this.items.filter((x) => x !== t), t].slice(-MAX)
    if (!this.path) return
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, JSON.stringify(this.items, null, 1))
    } catch {
      // history is a convenience: a read-only disk mustn't stop a message
    }
  }
}

function load(path: string): string[] {
  try {
    if (!existsSync(path)) return []
    const v = JSON.parse(readFileSync(path, "utf8"))
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-MAX) : []
  } catch {
    return []
  }
}

// ---- @ and / under the cursor

export type Token = { kind: "@" | "/"; query: string; start: number; end: number }

/** The `@word` or leading `/word` that ends at the cursor, if any. `/` counts only at the very start
 *  of the message (a path like a/b is not a command); `@` after a space or at a line's start. */
export function tokenAt(text: string, cursor: number): Token | null {
  const before = text.slice(0, cursor)
  const cmd = /^\/([\w-]*)$/.exec(before)
  if (cmd) return { kind: "/", query: cmd[1]!, start: 0, end: cursor }
  const at = /(^|\s)@([\w.-]*)$/.exec(before)
  if (at) return { kind: "@", query: at[2]!, start: cursor - at[2]!.length - 1, end: cursor }
  return null
}

export type Suggestion = { label: string; about: string; insert: string }

export type FieldContext = {
  issues: Issue[]
  profiles: string[]
  issue: Issue | null // the thread's issue
  harness: string | null // its agent's harness (claude, pi), when it has one
  hide?: string[] // the screen's commands that don't apply to the issue, left out of the menu (DEV-10160)
}

const STATUS_WORDS: Status[] = ["backlog", "todo", "progress", "review", "done"]

// The screen's own commands: handled here, never sent to an agent or posted.
export const SCREEN_COMMANDS: { name: string; args?: string; about: string }[] = [
  { name: "agent", args: "[profile]", about: "assign an agent (it starts in Todo, once nothing blocks it)" },
  { name: "move", args: "<status>", about: `move the issue: ${STATUS_WORDS.join(", ")}` },
  { name: "edit", about: "write the message in $EDITOR" },
  { name: "review", about: "ask the reviewer agent to review this issue now" },
  { name: "changes", args: "<what>", about: "request changes: back to In Progress, to the same agent" },
]

// The agents' own commands worth offering, with `args` when they take words after them. Any other
// /word on its own also goes to the agent as typed; with words after it, the screen asks (command()).
export const AGENT_COMMANDS: Record<string, { name: string; args?: string; about: string }[]> = {
  claude: [
    { name: "model", args: "<model>", about: "change the agent's model" },
    { name: "effort", args: "<level>", about: "change how hard the agent thinks" },
    { name: "compact", args: "[focus]", about: "compact the agent's context" },
    { name: "clear", about: "start the agent's conversation afresh" },
    { name: "context", about: "show the agent's context use (in its tab)" },
  ],
  pi: [
    { name: "model", args: "<model>", about: "change the agent's model" },
    { name: "compact", args: "[focus]", about: "compact the agent's context" },
  ],
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** What the token could become, best first, at most `max`. */
export function suggest(tok: Token, ctx: FieldContext, max = 6): Suggestion[] {
  const q = tok.query.toLowerCase()
  if (tok.kind === "/") {
    const own = SCREEN_COMMANDS.filter((c) => !ctx.hide?.includes(c.name))
    const agent = (ctx.harness && AGENT_COMMANDS[ctx.harness]) || []
    const all = [...own, ...agent.map((c) => ({ ...c, about: `${c.about} · to ${ctx.issue?.agent ?? "the agent"}` }))]
    return all
      .filter((c) => c.name.startsWith(q))
      .slice(0, max)
      .map((c) => ({ label: `/${c.name}${c.args ? " " + c.args : ""}`, about: c.about, insert: `/${c.name} ` }))
  }
  const out: { s: Suggestion; rank: number }[] = []
  for (const p of ctx.profiles) {
    if (p.startsWith(q)) out.push({ s: { label: `@${p}`, about: "agent", insert: `@${p} ` }, rank: p === q ? 0 : 1 })
  }
  for (const i of ctx.issues) {
    if (i.id === ctx.issue?.id || i.status === "canceled") continue
    const key = i.key.toLowerCase()
    const rank = !q ? 3 : key === q ? 0 : key.startsWith(q) || i.id.startsWith(q) ? 1 : words(i.title).some((w) => w.startsWith(q)) ? 2 : -1
    if (rank >= 0) out.push({ s: { label: `@${i.key}`, about: i.title, insert: `@${i.key} ` }, rank: rank + (i.status === "done" ? 0.5 : 0) })
  }
  return out
    .sort((a, b) => a.rank - b.rank)
    .slice(0, max)
    .map((x) => x.s)
}

/** The text with the token replaced by the suggestion, and where the cursor goes. */
export function accept(text: string, tok: Token, s: Suggestion): { text: string; cursor: number } {
  const rest = text.slice(tok.end).replace(/^\S*/, "") // the rest of a word being completed in the middle
  const head = text.slice(0, tok.start) + s.insert
  return { text: head + rest.replace(/^ /, ""), cursor: head.length }
}

// ---- sending

/** The most characters the board takes in one message, an issue's title and description included. */
const MAX_TEXT = 10000
const NEAR = 9000 // from here on the field says how long the message is
const count = (n: number) => n.toLocaleString("en-US")

/** Why the board would refuse `text` for its length, or null when it fits. */
export function tooLong(text: string, what = "a message"): string | null {
  return text.length > MAX_TEXT ? `${what} is at most ${count(MAX_TEXT)} characters; this one is ${count(text.length)}` : null
}

/** What the field says of a message's length once it's near the limit, else null. */
export function lengthNote(length: number): { text: string; over: boolean } | null {
  if (length < NEAR) return null
  const over = length - MAX_TEXT
  const of = `${count(length)} of ${count(MAX_TEXT)} characters`
  return over > 0 ? { text: `✕ ${of}: ${count(over)} too many to send`, over: true } : { text: of, over: false }
}

export type Command =
  | { kind: "screen"; name: "agent"; profile: string | null }
  | { kind: "screen"; name: "move"; status: Status }
  | { kind: "screen"; name: "edit" }
  | { kind: "screen"; name: "review" }
  | { kind: "screen"; name: "changes"; text: string }
  | { kind: "agent"; text: string }
  | { kind: "unlisted"; name: string; text: string }
  | { kind: "bad"; why: string }

/** A message that is a /command, or null for an ordinary message. With words after it, a known /word
 *  is a command only when it takes them: "/review the README too" is a message (DEV-10164). An
 *  unlisted /word with words after it may be either, a skill with arguments ("/review-pr 123") or a
 *  sentence ("/tmp is full, please clean it"), so it is `unlisted` and the screen asks, or posts it
 *  when no agent runs to take it (DEV-10740). With no agent to ask, every agent's commands count, so
 *  "/model opus" isn't posted. */
export function command(text: string, ctx: Pick<FieldContext, "profiles" | "harness">): Command | null {
  const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return null
  const name = m[1]!.toLowerCase()
  const a = (m[2] ?? "").trim()
  const agents = AGENT_COMMANDS[ctx.harness ?? ""] ?? Object.values(AGENT_COMMANDS).flat()
  const known = [...SCREEN_COMMANDS, ...agents].find((c) => c.name === name)
  if (a && !known) return { kind: "unlisted", name: `/${m[1]}`, text: text.trim() }
  if (a && !known?.args) return null
  if (name === "agent") {
    if (a && !ctx.profiles.includes(a)) return { kind: "bad", why: `no agent profile named ${a} (${ctx.profiles.join(", ")})` }
    return { kind: "screen", name: "agent", profile: a || null }
  }
  if (name === "move") {
    const s = a ? STATUS_WORDS.find((w) => w.startsWith(a.toLowerCase())) : null // each starts with its own letter
    return s ? { kind: "screen", name: "move", status: s } : { kind: "bad", why: `move to what? ${STATUS_WORDS.join(", ")}` }
  }
  if (name === "edit") return { kind: "screen", name: "edit" }
  if (name === "review") return { kind: "screen", name: "review" }
  if (name === "changes") return a ? { kind: "screen", name: "changes", text: a } : { kind: "bad", why: "/changes needs what to change" }
  return { kind: "agent", text: known ? `/${name}${a && ` ${a}`}` : text.trim() }
}

/** The issues a message mentions (@DEV-12), so the agent's copy can say what they are. */
export function mentioned(text: string, issues: Issue[]): Issue[] {
  const keys = new Set([...text.matchAll(/(?:^|\s)@([A-Za-z]+-\d+)\b/g)].map((m) => m[1]!.toUpperCase()))
  return issues.filter((i) => keys.has(i.key.toUpperCase()))
}

/** What the agent gets for a message: Jacob's words, then one line per issue mentioned. The board
 *  keeps only his words. One that starts with a / gets a line before it, since an agent reads a
 *  prompt that starts with one as a command. */
export function forAgent(text: string, issues: Issue[]): string {
  const refs = mentioned(text, issues)
  const said = text.startsWith("/") ? `Jacob writes:\n\n${text}` : text
  if (!refs.length) return said
  return said + "\n\n" + refs.map((i) => `(@${i.key} is the issue "${i.title}", ${i.status}${i.agent ? `, with ${i.agent}` : ""})`).join("\n")
}
