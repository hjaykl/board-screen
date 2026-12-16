// What an agent's transcript says it used (DEV-16807): its tokens by day and by model, from the
// `usage` its harness writes on every reply. Claude Code's (~/.claude/projects/<folder>/<id>.jsonl):
// input, output, cache reads and writes (5-minute and hour), on each assistant message, written once
// per content block, so a message's ID counts once. pi's (~/.pi/agent/sessions/<folder>/<time>_<id>.jsonl):
// input, output, cacheRead, cacheWrite and pi's own `cost`, with the `provider` and model on each
// assistant message. A reply with no usage is counted as such, by day (`bare`): what it cost is unknown,
// never guessed.
//
// A transcript only grows, so what was read is kept, by file, with how far it was read, and only what
// was added since is read again: in memory, and in the state folder's usage.json, so `issue cost` doesn't
// read every transcript there is each time. It is a cache: deleted, it is read again from the files.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import {
  dirname,
  join,
} from "node:path"
import { TIERS } from "./prices"
import { stateDir } from "./requests"

/** Tokens of one kind of request (one model, provider and tier) on one day. `requests`: replies;
 *  `prompts`: those a person's message started (not a tool's result), which is what a Copilot premium
 *  request was; `searches`: web searches; `cost`: what pi said they cost (dollars), over `costed` of
 *  them. `cacheWrite1h`: the part of `cacheWrite` written for an hour (Claude). */
export type Tokens = {
  cacheRead: number
  cacheWrite: number
  cacheWrite1h: number
  cost: number
  costed: number
  input: number
  output: number
  prompts: number
  requests: number
  searches: number
}

export const noTokens = (): Tokens => ({ cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, cost: 0, costed: 0, input: 0, output: 0, prompts: 0, requests: 0, searches: 0 })

/** Adds b into a. */
export function addTokens(a: Tokens, b: Tokens): Tokens {
  for (const k of Object.keys(a) as (keyof Tokens)[]) a[k] += b[k]
  return a
}

/** What a bucket is: provider (`anthropic` for Claude Code), model, the long-context tier its prompts
 *  passed (prices.ts TIERS, 0 for none), and fast mode or US-only inference. */
export type Bucket = { provider: string; model: string; tier: number; fast: boolean; us: boolean }
export const bucketKey = (b: Bucket) => [b.provider, b.model, b.tier, b.fast ? "fast" : "", b.us ? "us" : ""].join("|")
export function parseBucket(key: string): Bucket {
  const [provider = "", model = "", tier = "0", fast, us] = key.split("|")
  return { provider, model, tier: Number(tier) || 0, fast: fast === "fast", us: us === "us" }
}

/** A transcript as read so far: its first message from a person (a brief says whose it is, cut to 300
 *  characters), its tokens by day (`YYYY-MM-DD`, local) and bucket, how many replies had no usage by day
 *  ("" for one with no time), and
 *  where reading got to, with what it needs to carry on (the last message ID, the last role). */
export type FileUsage = {
  bare: Record<string, number>
  days: Record<string, Record<string, Tokens>>
  first: string
  lastId: string
  lastRole: string
  mtimeMs: number
  offset: number
  size: number
}

const empty = (): FileUsage => ({ bare: {}, days: {}, first: "", lastId: "", lastRole: "", mtimeMs: 0, offset: 0, size: 0 })

/** The local day of an ISO time, `YYYY-MM-DD`; "" when there's none. */
export function dayOf(iso: unknown): string {
  if (typeof iso !== "string" && typeof iso !== "number") return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0)
const tierOf = (prompt: number) => [...TIERS].reverse().find((t) => prompt > t) ?? 0

/** A message's text, from a string or a list of blocks. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("")
}

function add(u: FileUsage, day: string, b: Bucket, t: Partial<Tokens>) {
  const byKey = (u.days[day] ??= {})
  const into = (byKey[bucketKey(b)] ??= noTokens())
  for (const [k, v] of Object.entries(t)) into[k as keyof Tokens] += v as number
}

/** Reads transcript lines into `u` (pure but for `u`): Claude Code's or pi's, told apart by their
 *  lines. */
export function readLines(u: FileUsage, lines: string[]): FileUsage {
  for (const line of lines) {
    if (!line.trim()) continue
    // A reply's lines are parsed; the rest (mostly tool results, often long) only say whose turn it
    // was, which their head says, unless it's the first message from a person (the brief).
    if (!line.includes('"assistant"')) {
      const role = roleOf(line)
      if (role) u.lastRole = role
      if (role !== "user" || u.first) continue
    }
    let o: any
    try {
      o = JSON.parse(line)
    } catch {
      continue // a line being written as it was read: the rest of it comes next time
    }
    if (o.type === "message" && o.message) readPi(u, o)
    else if (o.type === "assistant" || o.type === "user") readClaude(u, o)
  }
  return u
}

/** Whose a line is that isn't a reply, without parsing it: pi's says its role near its start; Claude
 *  Code's person's message is `type: user` without a tool's result in it. Null for any other line. */
function roleOf(line: string): string | null {
  const pi = /^\{"type":"message".{0,200}?"role":"([A-Za-z]+)"/.exec(line)
  if (pi) return pi[1]!
  if (line.includes('"type":"user"')) return line.includes('"tool_result"') ? "tool" : "user"
  return null
}

/** A line of pi's session:`{type: "message", message: {role, content, provider, model, usage}}`. */
function readPi(u: FileUsage, o: any) {
  const m = o.message
  const role = String(m.role ?? "")
  if (role === "user" && !u.first) u.first = textOf(m.content).slice(0, 300)
  if (role === "assistant") {
    const day = dayOf(o.timestamp ?? m.timestamp)
    const usage = m.usage
    const prompt = u.lastRole === "user" ? 1 : 0 // pi's X-Initiator: a request after a person's message is the user's
    if (!usage) u.bare[day] = (u.bare[day] ?? 0) + 1
    else {
      const input = num(usage.input)
      const cacheRead = num(usage.cacheRead)
      const cacheWrite = num(usage.cacheWrite)
      const cost = usage.cost && typeof usage.cost.total === "number" ? usage.cost.total : null
      add(u, day, { provider: String(m.provider ?? "unknown"), model: String(m.model ?? "unknown"), tier: tierOf(input + cacheRead + cacheWrite), fast: false, us: false }, {
        input,
        output: num(usage.output),
        cacheRead,
        cacheWrite,
        cacheWrite1h: num(usage.cacheWrite1h),
        requests: 1,
        prompts: prompt,
        cost: cost ?? 0,
        costed: cost === null ? 0 : 1,
      })
    }
  }
  if (role) u.lastRole = role
}

/** A line of Claude Code's transcript: a person's message, or a reply with `message.usage`. */
function readClaude(u: FileUsage, o: any) {
  const m = o.message ?? {}
  if (o.type === "user") {
    const text = textOf(m.content)
    // The brief, not a command's wrapper or a note Claude Code adds itself.
    if (!u.first && !o.isMeta && text && !text.startsWith("<")) u.first = text.slice(0, 300)
    const tool = Array.isArray(m.content) && m.content.some((b: any) => b?.type === "tool_result")
    if (tool) u.lastRole = "tool"
    else if (text) u.lastRole = "user"
    return
  }
  const id = String(m.id ?? o.requestId ?? o.uuid ?? "")
  if (id && id === u.lastId) return // the same reply, written once per content block
  if (id) u.lastId = id
  if (m.model === "<synthetic>") return // Claude Code's own note (an error, an interruption): no request
  const usage = m.usage
  const day = dayOf(o.timestamp)
  if (!usage) {
    u.bare[day] = (u.bare[day] ?? 0) + 1
    return
  }
  const input = num(usage.input_tokens)
  const cacheRead = num(usage.cache_read_input_tokens)
  const cacheWrite = num(usage.cache_creation_input_tokens)
  add(u, day, { provider: "anthropic", model: String(m.model ?? "unknown"), tier: tierOf(input + cacheRead + cacheWrite), fast: usage.speed === "fast", us: usage.inference_geo === "us" }, {
    input,
    output: num(usage.output_tokens),
    cacheRead,
    cacheWrite,
    cacheWrite1h: num(usage.cache_creation?.ephemeral_1h_input_tokens),
    requests: 1,
    prompts: u.lastRole === "user" ? 1 : 0,
    searches: num(usage.server_tool_use?.web_search_requests),
  })
  u.lastRole = "assistant"
}

// ---- the cache ------------------------------------------------------------------------------------

/** Bumped when what is kept changes, so an old cache is read again from the files. */
const VERSION = 2
const cacheFile = () => join(stateDir(), "usage.json")
let cache: Map<string, FileUsage> | null = null
let dirty = false

function loaded(): Map<string, FileUsage> {
  if (cache) return cache
  cache = new Map()
  try {
    const f = cacheFile()
    const j = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null
    if (j?.version === VERSION && j.files && typeof j.files === "object") for (const [p, u] of Object.entries(j.files)) cache.set(p, u as FileUsage)
  } catch {
    // a broken cache is only a slower read
  }
  return cache
}

/** Writes what was read since to usage.json (whole, then renamed into place, so a reader never sees half). */
export function saveUsage() {
  if (!dirty || !cache) return
  try {
    const f = cacheFile()
    mkdirSync(dirname(f), { recursive: true })
    const tmp = `${f}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: VERSION, files: Object.fromEntries(cache) }))
    renameSync(tmp, f)
    dirty = false
  } catch {
    // a cache that can't be written is only read again next time
  }
}

/** Forgets what was read, in memory (tests). */
export function forgetUsage() {
  cache = null
  dirty = false
}

/** A transcript's usage: from the cache while the file is as it was, else read on from where the
 *  cache got to (only up to the last whole line), or from the start when it shrank. Null when there's
 *  no file. */
export function fileUsage(path: string): FileUsage | null {
  let st
  try {
    st = statSync(path)
  } catch {
    return null
  }
  const c = loaded()
  const had = c.get(path)
  if (had && had.size === st.size && had.mtimeMs === st.mtimeMs) return had
  const u: FileUsage = had && st.size >= had.size ? structuredClone(had) : empty()
  const fd = openSync(path, "r")
  try {
    const n = st.size - u.offset
    const buf = Buffer.alloc(n)
    let got = 0
    while (got < n) {
      const r = readSync(fd, buf, got, n - got, u.offset + got)
      if (r <= 0) break
      got += r
    }
    const end = buf.lastIndexOf(10, got - 1) + 1 // a line not yet ended waits for the next read
    readLines(u, buf.subarray(0, end).toString("utf8").split("\n"))
    u.offset += end
  } finally {
    closeSync(fd)
  }
  u.size = st.size
  u.mtimeMs = st.mtimeMs
  c.set(path, u)
  dirty = true
  return u
}
