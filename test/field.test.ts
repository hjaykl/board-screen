// The message field's logic (src/field.ts, tested directly): history, what @ and / suggest, and what a
// sent /command means.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  readFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  accept,
  command,
  type FieldContext,
  forAgent,
  History,
  lengthNote,
  suggest,
  tokenAt,
  tooLong,
} from "../src/field"
import type { Issue } from "../src/model"
import { issue as make } from "./fakes"

const issue = (id: string, title: string, o: Partial<Issue> = {}) => make(id, { title, ...o })
const issues = [issue("3", "Message field keeps history", { agent: "claude" }), issue("12", "Backlog view"), issue("14", "Board loads", { status: "done" })]
const ctx: FieldContext = { issues, profiles: ["claude", "opus", "pi"], issue: issues[0]!, harness: "claude" }

test("up walks back through history, down returns to the draft", () => {
  const h = new History(null)
  h.add("first")
  h.add("second")
  expect(h.older("half-typed")).toBe("second")
  expect(h.older("second")).toBe("first")
  expect(h.older("first")).toBeNull() // the oldest: stays
  expect(h.newer("first")).toBe("second")
  expect(h.newer("second")).toBe("half-typed")
  expect(h.newer("half-typed")).toBeNull()
})

test("editing a recalled message, then up, browses from the newest again with the edit as draft", () => {
  const h = new History(null)
  h.add("a")
  h.add("b")
  expect(h.older("")).toBe("b")
  expect(h.older("b edited")).toBe("b")
  expect(h.newer("b")).toBe("b edited")
})

test("history keeps one copy of each message, newest last, on disk", () => {
  const path = join(mkdtempSync(join(tmpdir(), "field-")), "deep/history.json")
  const h = new History(path)
  h.add("one")
  h.add("two")
  h.add("one")
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(["two", "one"])
  expect(new History(path).entries).toEqual(["two", "one"])
})

test("the token under the cursor: @ after a space, / only at the start", () => {
  expect(tokenAt("ask @DE", 7)).toEqual({ kind: "@", query: "DE", start: 4, end: 7 })
  expect(tokenAt("@", 1)).toEqual({ kind: "@", query: "", start: 0, end: 1 })
  expect(tokenAt("mail@x", 6)).toBeNull()
  expect(tokenAt("/mo", 3)).toEqual({ kind: "/", query: "mo", start: 0, end: 3 })
  expect(tokenAt("see a/b", 7)).toBeNull()
  expect(tokenAt("/model opus", 11)).toBeNull()
})

test("@ suggests profiles and other issues, by key or a word of the title", () => {
  expect(suggest(tokenAt("@b", 2)!, ctx).map((s) => s.label)).toEqual(["@DEV-12", "@DEV-14"]) // the open issue first
  expect(suggest(tokenAt("@12", 3)!, ctx).map((s) => s.label)).toEqual(["@DEV-12"])
  expect(suggest(tokenAt("@op", 3)!, ctx).map((s) => s.label)).toEqual(["@opus"])
  expect(suggest(tokenAt("@", 1)!, ctx).map((s) => s.label)).not.toContain("@DEV-3") // not the thread's own
})

test("/ suggests the screen's commands, then the agent's own", () => {
  expect(suggest(tokenAt("/", 1)!, ctx).map((s) => s.label)).toEqual(["/agent [profile]", "/move <status>", "/edit", "/review", "/changes <what>", "/model <model>"])
  expect(suggest(tokenAt("/m", 2)!, { ...ctx, harness: null }).map((s) => s.label)).toEqual(["/move <status>"])
})

test("taking a suggestion replaces the token and leaves the cursor after it", () => {
  const text = "ask @ba about it"
  const r = accept(text, tokenAt(text, 7)!, { label: "@DEV-12", about: "", insert: "@DEV-12 " })
  expect(r.text).toBe("ask @DEV-12 about it")
  expect(r.cursor).toBe(12)
})

test("a sent /command: the screen's, the agent's, or a mistake", () => {
  expect(command("hello", ctx)).toBeNull()
  expect(command("/move rev", ctx)).toEqual({ kind: "screen", name: "move", status: "review" })
  expect(command("/move", ctx)?.kind).toBe("bad")
  expect(command("/agent pi", ctx)).toEqual({ kind: "screen", name: "agent", profile: "pi" })
  expect(command("/agent gpt", ctx)?.kind).toBe("bad")
  expect(command("/model opus", ctx)).toEqual({ kind: "agent", text: "/model opus" })
  expect(command("/changes keep the old flag too", ctx)).toEqual({ kind: "screen", name: "changes", text: "keep the old flag too" })
  expect(command("/changes", ctx)?.kind).toBe("bad")
})

test("a known /word followed by words it doesn't take is a message, not a command (DEV-10164)", () => {
  expect(command("/etc/hosts looks wrong", ctx)).toBeNull() // a path, not a /word
  expect(command("/review the README too, please", ctx)).toBeNull() // /review takes no words
  expect(command("/clear the build folder first", ctx)).toBeNull() // nor does claude's /clear
  expect(command("/compact keep the test output", ctx)).toEqual({ kind: "agent", text: "/compact keep the test output" })
  expect(command("/effort high", ctx)).toEqual({ kind: "agent", text: "/effort high" })
  // On its own, any /word is the agent's, as typed: a skill, a command not listed.
  expect(command("/Hunk-listen", ctx)).toEqual({ kind: "agent", text: "/Hunk-listen" })
  // With no agent, a known command is still one (the screen says nothing runs to take it).
  expect(command("/model opus", { ...ctx, harness: null })).toEqual({ kind: "agent", text: "/model opus" })
})

test("an unlisted /word followed by words may be a skill or a sentence: the screen asks (DEV-10740)", () => {
  expect(command("/review-pr 123", ctx)).toEqual({ kind: "unlisted", name: "/review-pr", text: "/review-pr 123" })
  expect(command("/tmp is full, please clean it", ctx)).toEqual({ kind: "unlisted", name: "/tmp", text: "/tmp is full, please clean it" })
  expect(command("/effort high", { ...ctx, harness: "pi" })?.kind).toBe("unlisted") // not one of pi's
  expect(command("  /Review-PR 123\nand the tests  ", ctx)).toEqual({ kind: "unlisted", name: "/Review-PR", text: "/Review-PR 123\nand the tests" }) // as typed
})

test("a command's case doesn't matter, and /move takes a status's first letter", () => {
  expect(command("/MOVE done", ctx)).toEqual({ kind: "screen", name: "move", status: "done" })
  expect(command("/Model opus", ctx)).toEqual({ kind: "agent", text: "/model opus" })
  expect(["b", "t", "p", "r", "d"].map((a) => command(`/move ${a}`, ctx))).toEqual((["backlog", "todo", "progress", "review", "done"] as const).map((status) => ({ kind: "screen", name: "move", status })))
  expect(command("/move x", ctx)?.kind).toBe("bad")
})

test("a message over the board's 10,000 characters is told so, and the count shows near it", () => {
  expect(tooLong("x".repeat(10000))).toBeNull()
  expect(tooLong("x".repeat(12431))).toBe("a message is at most 10,000 characters; this one is 12,431")
  expect(lengthNote(8999)).toBeNull()
  expect(lengthNote(9612)).toEqual({ text: "9,612 of 10,000 characters", over: false })
  expect(lengthNote(10000)?.over).toBe(false)
  expect(lengthNote(12431)).toEqual({ text: "✕ 12,431 of 10,000 characters: 2,431 too many to send", over: true })
})

test("the agent's copy says what each @issue is; the board's keeps Jacob's words", () => {
  expect(forAgent("plain", issues)).toBe("plain")
  expect(forAgent("/tmp is full", issues)).toBe("Jacob writes:\n\n/tmp is full") // else the agent takes it for a command
  expect(forAgent("like @DEV-12 did", issues)).toBe('like @DEV-12 did\n\n(@DEV-12 is the issue "Backlog view", todo)')
})
