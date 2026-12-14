import { expect, test } from "bun:test"
import type { Reply } from "../src/model"
import { catchUp, choiceFor, parseResume, resumeCommand, resumeShell, stoppedLine, stoppedQuestion, unsent } from "../src/resurrect"

test("a claude pane's resume record gives its command: the conversation, its model and effort", () => {
  expect(resumeCommand({ command: ["claude", "--resume", "56bb7a2c"] })).toEqual(["claude", "--resume", "56bb7a2c"])
  expect(resumeCommand({ command: ["/opt/bin/claude", "--resume", "id1", "--model", "opus", "--effort", "high"] })).toEqual(["claude", "--resume", "id1", "--model", "opus", "--effort", "high"])
})

test("a resume record's other flags are dropped: a prompt, permissions, a token", () => {
  const c = ["claude", "--model", "claude-fable-5-2", "--resume", "id2", "--permission-mode", "dontAsk", "--allowedTools", "Bash", "--api-key", "sk-secret"]
  expect(resumeCommand({ command: c })).toEqual(["claude", "--resume", "id2", "--model", "claude-fable-5-2"])
})

test("a pi pane's session resumes too", () => {
  expect(resumeCommand({ command: ["pi", "--session", "abc", "--thinking", "high"] })).toEqual(["pi", "--session", "abc", "--thinking", "high"])
})

test("no resume record, or one without a conversation ID, gives nothing to resume", () => {
  expect(resumeCommand(undefined)).toBeNull()
  expect(resumeCommand({})).toBeNull()
  expect(resumeCommand({ command: ["claude"] })).toBeNull()
  expect(resumeCommand({ command: ["claude", "--resume"] })).toBeNull()
  expect(resumeCommand({ command: ["claude", "--resume", "--model", "opus"] })).toBeNull()
  expect(resumeCommand({ command: ["pi", "--model", "x"] })).toBeNull()
})

test("the resume label round-trips, and a bad one is nothing", () => {
  const c = resumeCommand({ command: ["claude", "--resume", "id1", "--model", "opus"] })!
  expect(parseResume(JSON.stringify(c))).toEqual(c)
  expect(parseResume(null)).toBeNull()
  expect(parseResume("claude --resume x")).toBeNull()
  expect(parseResume('["claude"]')).toBeNull()
  expect(parseResume('{"a":1}')).toBeNull()
})

test("the shell line quotes what needs it and reads the first message from its file", () => {
  expect(resumeShell(["claude", "--resume", "id1"])).toBe("claude --resume id1")
  expect(resumeShell(["claude", "--resume", "id1", "--model", "it's odd"])).toBe(`claude --resume id1 --model 'it'\\''s odd'`)
  expect(resumeShell(["claude", "--resume", "id1"], "/state/prompts/96-1.md")).toBe(`claude --resume id1 "$(cat /state/prompts/96-1.md && rm -f /state/prompts/96-1.md)"`)
  expect(resumeShell(["claude", "--resume", "id1"], "/a b/p.md")).toBe(`claude --resume id1 "$(cat '/a b/p.md' && rm -f '/a b/p.md')"`)
})

const r = (id: string, text: string, agent = false): Reply => ({ id, who: agent ? "claude" : "jacob", agent, kind: null, text, at: `2026-12-14T10:00:${id.padStart(2, "0")}Z`, version: 1 })

test("what Jacob wrote after the last message the agent got is unsent", () => {
  const thread = [r("1", "first"), r("2", "done that", true), r("3", "and this?"), r("4", "also that")]
  expect(unsent(thread, "3").map((m) => m.id)).toEqual(["4"])
  expect(unsent(thread, "1").map((m) => m.id)).toEqual(["3", "4"])
  expect(unsent(thread, "4")).toEqual([])
})

test("without sent.upto, what Jacob wrote after the agent's last reply is unsent; never his approval", () => {
  const thread = [r("1", "first"), r("2", "done that", true), r("3", "and this?"), r("4", "Approved.")]
  expect(unsent(thread, null).map((m) => m.id)).toEqual(["3"])
  expect(unsent([r("1", "first")], null).map((m) => m.id)).toEqual(["1"])
})

test("the catch-up message says what was written while it was down", () => {
  expect(catchUp([])).toBeNull()
  expect(catchUp([r("3", "and this?")])).toBe("While your tab was closed Jacob wrote this in the issue's thread:\n\nand this?")
  expect(catchUp([r("3", "a"), r("4", "b")])).toBe("While your tab was closed Jacob wrote these in the issue's thread:\n\na\n\nb")
})

test("a stopped agent with a conversation offers resurrect and re-assign; without one, only re-assign", () => {
  const both = choiceFor(["claude", "--resume", "x"])
  const only = choiceFor(null)
  expect(both).toEqual({ resurrect: true, reassign: true })
  expect(only).toEqual({ resurrect: false, reassign: true })
  expect(stoppedLine("claude", both)).toBe("✕ claude stopped · write to bring it back · A re-assign")
  expect(stoppedLine("pi", only)).toBe("✕ pi stopped · A re-assign (no conversation to resume)")
  expect(stoppedQuestion("DEV-96", "claude", both)).toContain("r resurrect it · A re-assign")
  expect(stoppedQuestion("DEV-96", "pi", only)).not.toContain("resurrect")
})

test("a pane back at its shell gets its line cleared, then the folder and the resume line", async () => {
  const { inPane } = await import("../src/resurrect")
  expect(inPane("/w/issue-7", "claude --resume x")).toBe("\x15cd /w/issue-7 && claude --resume x\r")
})

test("only a shell in front counts as a shell: a resume line is never typed into anything else", async () => {
  const { isShell } = await import("../src/resurrect")
  expect(isShell({ name: "zsh", argv0: "-zsh" })).toBe(true)
  expect(isShell({ name: "bash", argv0: "/bin/bash" })).toBe(true)
  expect(isShell({ name: "fish" })).toBe(true)
  expect(isShell({ name: "2.1.347", argv0: "claude" })).toBe(false) // claude, though its process name is its version
  expect(isShell({ name: "zsh", argv0: "claude" })).toBe(false)
  expect(isShell({ name: "nvim", argv0: "nvim" })).toBe(false)
  expect(isShell({})).toBe(false)
  expect(isShell(null)).toBe(false)
})
