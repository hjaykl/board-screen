// src/usage.ts: a transcript's tokens by day and bucket, Claude Code's and pi's, read on from where it
// was read, and kept in the state folder (DEV-16807).
import {
  beforeEach,
  expect,
  test,
} from "bun:test"
import {
  appendFileSync,
  existsSync,
} from "node:fs"
import { join } from "node:path"
import {
  dayOf,
  fileUsage,
  forgetUsage,
  readLines,
  saveUsage,
} from "../src/usage"
import {
  claudeReply,
  claudeTool,
  claudeUser,
  piReply,
  piTool,
  piUser,
  T,
  temp,
  writeTranscript,
} from "./transcripts"

const fresh = () => ({ bare: {}, days: {}, first: "", lastId: "", lastRole: "", mtimeMs: 0, offset: 0, size: 0 })
const DAY = dayOf(T)

beforeEach(() => {
  process.env.BOARD_SCREEN_STATE = temp("usage")
  forgetUsage()
})

test("Claude Code: a reply written once per content block counts once; its 1-hour cache writes apart; a note of its own isn't a request", () => {
  const u = readLines(fresh(), [
    claudeUser("You're working on DEV-1: a thing"),
    claudeReply("m1", "claude-opus-5-5", { input: 10, output: 100, read: 1000, write: 50, write1h: 200 }),
    claudeReply("m1", "claude-opus-5-5", { input: 10, output: 100, read: 1000, write: 50, write1h: 200 }),
    claudeTool(),
    claudeReply("m2", "claude-opus-5-5", { input: 5, output: 20, read: 2000 }),
    JSON.stringify({ type: "assistant", timestamp: T, message: { id: "m3", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 } } }),
  ])
  expect(u.first).toBe("You're working on DEV-1: a thing")
  expect(u.days[DAY]).toEqual({
    "anthropic|claude-opus-5-5|0||": { input: 15, output: 120, cacheRead: 3000, cacheWrite: 250, cacheWrite1h: 200, requests: 2, prompts: 1, searches: 0, cost: 0, costed: 0 },
  })
})

test("Claude Code: a prompt over a long-context tier, fast mode and US-only inference are buckets of their own", () => {
  const u = readLines(fresh(), [claudeReply("a", "claude-haiku-5-5", { input: 50_000, read: 60_000 }), claudeReply("b", "claude-opus-5-5", { input: 1, speed: "fast", geo: "us" })])
  expect(Object.keys(u.days[DAY]!).sort()).toEqual(["anthropic|claude-haiku-5-5|100000||", "anthropic|claude-opus-5-5|0|fast|us"])
})

test("pi: its provider and model, pi's own cost, a request a person's message started (Copilot's premium request), and a reply with no usage", () => {
  const u = readLines(fresh(), [
    piUser("You're reviewing DEV-2: b"),
    piReply("github-copilot", "claude-opus-5.5", { input: 100, output: 10, cost: 0.5 }),
    piTool(),
    piReply("github-copilot", "claude-opus-5.5", { input: 200, output: 20, read: 300, cost: 0.25 }),
    piUser("and now?"),
    piReply("lmstudio", "qwen", null),
  ])
  expect(u.first).toBe("You're reviewing DEV-2: b")
  expect(u.days[DAY]!["github-copilot|claude-opus-5.5|0||"]).toEqual({ input: 300, output: 30, cacheRead: 300, cacheWrite: 0, cacheWrite1h: 0, requests: 2, prompts: 1, searches: 0, cost: 0.75, costed: 2 })
  expect(u.bare).toEqual({ [DAY]: 1 })
})

test("a line that only mentions a reply isn't read as one, and a line cut short is left for the next read", () => {
  const u = readLines(fresh(), [claudeUser('the transcript said "type":"assistant"'), '{"type":"assistant","message":{"id":"x"'])
  expect(u.days).toEqual({})
  expect(u.first).toBe('the transcript said "type":"assistant"')
})

test("a transcript is read on from where it was, a line not yet ended waits, and what was read is kept in the state folder", () => {
  const f = join(temp("transcripts"), "s.jsonl")
  writeTranscript(f, [claudeUser("brief"), claudeReply("m1", "claude-opus-5-5", { output: 1 })])
  expect(fileUsage(f)!.days[DAY]!["anthropic|claude-opus-5-5|0||"]!.requests).toBe(1)
  // The same reply again (another of its content blocks), a new one, and half a line.
  appendFileSync(f, `${claudeReply("m1", "claude-opus-5-5", { output: 1 })}\n${claudeReply("m2", "claude-opus-5-5", { output: 2 })}\n${claudeReply("m3", "claude-opus-5-5", { output: 4 }).slice(0, 30)}`)
  const u = fileUsage(f)!
  expect(u.days[DAY]!["anthropic|claude-opus-5-5|0||"]).toMatchObject({ requests: 2, output: 3 })
  saveUsage()
  expect(existsSync(join(process.env.BOARD_SCREEN_STATE!, "usage.json"))).toBe(true)
  forgetUsage() // a new process: from the cache, then on
  appendFileSync(f, `${claudeReply("m3", "claude-opus-5-5", { output: 4 }).slice(30)}\n`)
  expect(fileUsage(f)!.days[DAY]!["anthropic|claude-opus-5-5|0||"]).toMatchObject({ requests: 3, output: 7 })
  expect(fileUsage(join(temp("none"), "gone.jsonl"))).toBeNull()
})
