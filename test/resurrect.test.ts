// Bringing a stopped agent back in the same conversation (src/resurrect.ts, pure, tested directly): its
// resume command and label, what Jacob wrote that it hasn't had, and what it's told, a Done issue's
// included. The runner's side is in test/runner.test.ts and test/done.test.ts.

import {
  expect,
  test,
} from "bun:test"
import type { Reply } from "../src/model"
import {
  catchUp,
  choiceFor,
  doneBrief,
  doneHint,
  doneLine,
  doneWhere,
  followUpText,
  onWrite,
  parseResume,
  resumeCommand,
  resumeLabel,
  resumeShell,
  stoppedLine,
  stoppedQuestion,
  unsent,
} from "../src/resurrect"
import { reply } from "./fakes"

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

test("a resume command too long for a label keeps only its conversation, and one too long even so is none (DEV-11367)", () => {
  const c = ["claude", "--resume", "id1", "--model", "m".repeat(300)]
  expect(resumeLabel(c.slice(0, 3))).toBe(JSON.stringify(["claude", "--resume", "id1"]))
  expect(resumeLabel(["claude", "--resume", "id1", "--model", "opus"])).toBe(JSON.stringify(["claude", "--resume", "id1", "--model", "opus"]))
  expect(resumeLabel(c)).toBe(JSON.stringify(["claude", "--resume", "id1"]))
  expect(resumeLabel(["claude", "--resume", "i".repeat(300)])).toBeNull()
  // JSON escapes a line break, but not every control character
  expect(resumeLabel(["claude", "--resume", "a\nb"])).toBe(JSON.stringify(["claude", "--resume", "a\nb"]))
  expect(resumeLabel(["claude", "--resume", "a\x85b"])).toBeNull()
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

const r = (id: string, text: string, agent = false): Reply => reply(id, text, agent ? { author: "claude" } : {}, { at: `2026-12-14T10:00:${id.padStart(2, "0")}Z` })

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

// ---- DEV-828: writing in a Done issue's thread brings its agent back

test("writing sends to a running agent, whatever the issue's status", () => {
  for (const status of ["progress", "review", "done"]) expect(onWrite({ status, block: "block:a", running: true, resume: true })).toBe("send")
})

test("writing to a Done issue brings its agent back when there's a conversation, else only posts", () => {
  // Done's clear-up dropped rex.block: no block, and no question asked
  expect(onWrite({ status: "done", block: null, running: false, resume: true })).toBe("resurrect")
  expect(onWrite({ status: "done", block: "block:gone", running: false, resume: true })).toBe("resurrect")
  expect(onWrite({ status: "done", block: null, running: false, resume: false })).toBe("post")
})

test("writing to an open issue whose tab closed still asks; one with no agent only posts", () => {
  expect(onWrite({ status: "progress", block: "block:gone", running: false, resume: true })).toBe("ask")
  expect(onWrite({ status: "review", block: "block:gone", running: false, resume: false })).toBe("ask")
  expect(onWrite({ status: "progress", block: null, running: false, resume: true })).toBe("post")
})

test("a Done issue's thread says what writing will do before Jacob sends", () => {
  expect(doneLine("claude", true)).toBe("✓ done · writing brings claude back (it stays Done)")
  expect(doneLine("pi", false)).toBe("✓ done · writing only posts: pi has no conversation to resume")
  expect(doneLine("claude", true, "DEV-900")).toBe("✓ done · claude carries on in DEV-900: write there")
  expect(doneHint("claude", true)).toStartWith("enter sends it and brings claude back (the issue stays Done)")
  expect(doneHint("claude", false)).toStartWith("enter posts it (no agent comes back")
})

test("a Done issue's agent comes back on its branch while it's there, else in the main checkout", () => {
  expect(doneWhere(true)).toBe("worktree")
  expect(doneWhere(false)).toBe("main")
})


test("the resurrected agent's first message: Done and merged, where it is, Jacob's message, and the follow-up rule", () => {
  const text = doneBrief({ key: "DEV-620", branch: "issue-620", where: "worktree", dir: "/w/issue-620", unmerged: 0, messages: [reply("9", "merged now do the follow up dotfiles steps")], cli: "/b/bin/issue" })
  expect(text).toBe(
    [
      "DEV-620 is Done and merged. Its worktree was cleared up at Done; you're back in one on issue-620, at /w/issue-620.",
      "Jacob wrote this in its thread after that:",
      "merged now do the follow up dotfiles steps",
      'If it needs no change that lands, just answer: the issue stays Done. If your work needs another landing, first run `/b/bin/issue follow-up "what\'s left"`: it opens a follow-up issue linked to DEV-620 (a Done issue can\'t reopen), moves you onto it and says where to work. Commit there and hand off with `/b/bin/issue ready "what changed"` as usual: it goes through review.',
    ].join("\n\n"),
  )
})

test("in the main checkout it's told not to commit there; unmerged work is said", () => {
  const main = doneBrief({ key: "DEV-620", branch: "issue-620", where: "main", dir: "/repo", unmerged: 0, messages: [reply("9", "a"), reply("10", "b")], cli: "issue" })
  expect(main).toStartWith("DEV-620 is Done and merged. Its branch issue-620 is gone, so you're in the repo's main checkout, /repo: don't commit there.\n\nJacob wrote these")
  expect(main).toContain("\n\na\n\nb\n\n")
  const moved = doneBrief({ key: "DEV-7", branch: "issue-7", where: "worktree", dir: "/w", unmerged: 2, messages: [reply("9", "a")], cli: "issue" })
  expect(moved).toStartWith("DEV-7 is Done, but issue-7 has 2 commits that never reached main.")
})

test("with pull requests on, a resurrected agent that may commit is told the rule again (DEV-12676)", () => {
  const f = { key: "DEV-7", branch: "issue-7", where: "worktree" as const, dir: "/w", unmerged: 0, messages: [reply("9", "a")], cli: "issue" }
  expect(doneBrief({ ...f, private: { keys: ["DEV"], linear: null } })).toEndWith("Whatever goes to the team is checked first, and work that names the board is refused.")
  expect(doneBrief(f)).not.toContain("Never write the board")
})

test("a follow-up's text says which issue it follows", () => {
  expect(followUpText("Dotfiles steps", "", "DEV-620")).toBe("Dotfiles steps\n\nFollows DEV-620, which is Done.")
  expect(followUpText("Dotfiles steps", "Run install.", "DEV-620")).toBe("Dotfiles steps\n\nFollows DEV-620, which is Done.\n\nRun install.")
})
