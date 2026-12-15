// What `issue thread`, `issue new` and `issue log` are given (src/issue-main.ts), read into a request's fields.
// A string is the usage error to print.

import { AGENT_ENTRIES, type AgentEntry } from "./log"

export type NewArgs = { title: string; body?: string; status: "backlog" | "todo"; needs: string[] }

/** `issue new "title" [--body <text>|-] [--status backlog|todo] [--needs DEV-a[,DEV-b]]...`: the
 *  title may be several words unquoted; `--body -` reads the body from `stdin()`. */
export async function parseNew(args: string[], stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<NewArgs | string> {
  const words: string[] = []
  let body: string | undefined
  let status: string = "backlog"
  const needs: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const flag = a.match(/^--(body|status|needs)(?:=(.*))?$/)
    if (!flag) {
      if (a.startsWith("--")) return `no option ${a}`
      words.push(a)
      continue
    }
    const v = flag[2] ?? args[++i]
    if (v === undefined) return `--${flag[1]} needs a value`
    if (flag[1] === "body") body = v === "-" ? await stdin() : v
    else if (flag[1] === "status") status = v.toLowerCase()
    else needs.push(...v.split(/[,\s]+/).filter(Boolean))
  }
  const title = words.join(" ").trim()
  if (!title) return "new needs a title"
  if (status !== "backlog" && status !== "todo") return `--status is backlog or todo, not ${status}`
  for (const n of needs) if (!/^(#?\d+|[A-Za-z]+-\d+)$/.test(n)) return `--needs takes issue keys like DEV-12, not ${n}`
  return { title, ...(body?.trim() ? { body: body.trim() } : {}), status, needs }
}

/** `issue log "what happened" [--decision|--note]` (DEV-12640): a note unless it says; the text may
 *  be several words unquoted, or `-` reads it from `stdin()`. */
export async function parseLog(args: string[], stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<{ entry: AgentEntry; text: string } | string> {
  let entry: AgentEntry | null = null
  const words: string[] = []
  for (const a of args) {
    if (!a.startsWith("--")) {
      words.push(a)
      continue
    }
    const kind = a.slice(2)
    if (!(AGENT_ENTRIES as readonly string[]).includes(kind)) return `no option ${a} (an agent logs a note, or a decision with --decision)`
    if (entry && entry !== kind) return "an entry has one kind"
    entry = kind as AgentEntry
  }
  const text = (words.length === 1 && words[0] === "-" ? await stdin() : words.join(" ")).trim()
  if (!text) return "log needs what to log"
  return { entry: entry ?? "note", text }
}

/** `issue thread [--since <id>]`: the message ID (`#123` or `123`) to show what came after. */
export function parseThread(args: string[]): { since?: string } | string {
  if (!args.length) return {}
  const m = args.join(" ").match(/^--since(?:=|\s+)#?(\d+)$/)
  return m ? { since: m[1]! } : `thread takes only --since <message id>`
}

/** A command's words and options (`issue list --status todo`, `issue move DEV-3 done --yes`):
 *  `valued` take a value (`--x v` or `--x=v`; given twice, the values join with a comma), `flags`
 *  none. A string is the usage error to print. */
export function parseOptions(args: string[], valued: readonly string[], flags: readonly string[] = []): { words: string[]; opts: Record<string, string>; on: Set<string> } | string {
  const words: string[] = []
  const opts: Record<string, string> = {}
  const on = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const m = a.match(/^--([a-z-]+)(?:=([\s\S]*))?$/)
    if (!m) {
      words.push(a)
      continue
    }
    const name = m[1]!
    if (flags.includes(name)) {
      if (m[2] !== undefined) return `--${name} takes no value`
      on.add(name)
      continue
    }
    if (!valued.includes(name)) return `no option --${name}`
    const v = m[2] ?? args[++i]
    if (v === undefined) return `--${name} needs a value`
    opts[name] = opts[name] === undefined ? v : `${opts[name]},${v}`
  }
  return { words, opts, on }
}

/** What `issue linear` passes Linear for what Jacob typed: a key, link or UUID as it is; a branch
 *  name (Linear's `jacob/eng-482-fix-it`) as the key in it, ENG-482. src/linear.ts says when it's none. */
export function linearKeyOf(ref: string): string {
  const s = ref.trim()
  if (/^https?:\/\//.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(s)) return s
  const key = s.split("/").at(-1)!.match(/^([A-Za-z][A-Za-z0-9]*)-(\d+)(?:-|$)/)
  return key ? `${key[1]!.toUpperCase()}-${key[2]}` : s
}

/** An issue key as typed (`DEV-12`, `dev-12`, `#12`, `12`), as the store finds it: `DEV-12` or `12`. */
export const asKey = (k: string) => k.trim().replace(/^#/, "").toUpperCase()

/** `issue needs DEV-n +DEV-a -DEV-b DEV-c`: what to add (a bare key adds) and take off. */
export function parseNeeds(words: string[]): { add: string[]; remove: string[] } | string {
  const add: string[] = []
  const remove: string[] = []
  for (const w of words.flatMap((w) => w.split(/[,\s]+/)).filter(Boolean)) {
    const m = w.match(/^([+-]?)(#?\d+|[A-Za-z]+-\d+)$/)
    if (!m) return `needs takes +DEV-a to add and -DEV-b to take off, not ${w}`
    ;(m[1] === "-" ? remove : add).push(asKey(m[2]!))
  }
  if (!add.length && !remove.length) return "needs takes what to add (+DEV-a) or take off (-DEV-b)"
  return { add, remove }
}

/** The statuses `issue move` and `issue list --status` take, by the names Jacob might type. */
const STATUS_NAMES: Record<string, "backlog" | "todo" | "progress" | "review" | "done" | "canceled"> = {
  backlog: "backlog",
  todo: "todo",
  progress: "progress",
  "in-progress": "progress",
  doing: "progress",
  review: "review",
  "in-review": "review",
  done: "done",
  canceled: "canceled",
  cancelled: "canceled",
}
export const asStatus = (s: string) => STATUS_NAMES[s.trim().toLowerCase().replace(/\s+/g, "-")] ?? null
