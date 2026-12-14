// The message field's logic: history, what @ and / suggest, and what a sent /command means.
import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { History, accept, command, forAgent, suggest, tokenAt, type FieldContext } from "../src/field"
import type { Issue } from "../src/model"

const issue = (id: string, title: string, extra: Partial<Issue> = {}): Issue =>
  ({ id, key: `DEV-${id}`, title, body: "", status: "todo", project: null, agent: null, parent: null, waitingYou: false, waitingSince: null, createdAt: "", version: 1, team: { channel: "dev", key: "DEV", name: "Dev" }, ...extra }) as Issue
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

test("the agent's copy says what each @issue is; the board's keeps Jacob's words", () => {
  expect(forAgent("plain", issues)).toBe("plain")
  expect(forAgent("like @DEV-12 did", issues)).toBe('like @DEV-12 did\n\n(@DEV-12 is the issue "Backlog view", todo)')
})
