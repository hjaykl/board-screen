// A card's mark and a parent's, by what they mean, not their colour: these pass with NO_COLOR too.
import {
  expect,
  test,
} from "bun:test"
import {
  familyMark,
  mark,
} from "../src/ui/board"
import type { Live } from "../src/watch"
import { issue } from "./fakes"

const live = (state: string): Live => ({ row: null, state, msg: null, since: 0, steps: [] })
const family = { done: 1, total: 3, you: false }
const shown = (m: ReturnType<typeof mark>) => familyMark(m, family).s

test("a parent with nothing live on it shows its sub-issues done of all (DEV-10545)", () => {
  expect(shown(mark(issue("10", { status: "progress" }), null, 0))).toBe("1/3")
  expect(shown(mark(issue("10", { status: "progress", agent: "claude" }), null, 0))).toBe("1/3") // ◇ claude is quiet
  expect(shown(mark(issue("10", { status: "review", review: "agent" }), null, 0))).toBe("1/3")
  expect(shown(mark(issue("10", { status: "todo", needs: ["9"], blockedBy: ["9"] }), null, 0))).toBe("1/3")
  expect(familyMark(mark(issue("10"), null, 0), { done: 3, total: 3, you: false }).s).toBe("3/3")
})

test("something live on the parent itself outranks the count", () => {
  expect(shown(mark(issue("10", { status: "progress", agent: "claude" }), live("working"), 0))).toMatch(/claude$/)
  expect(shown(mark(issue("10", { status: "progress" }), live("gone"), 0))).toBe("✕ stopped")
  expect(shown(mark(issue("10", { status: "progress", waitingYou: true }), null, 0))).toBe("● you")
  expect(shown(mark(issue("10", { status: "review", review: "you" }), null, 0))).toBe("● you")
  expect(shown(mark(issue("10", { status: "review", merging: true }), null, 0))).toMatch(/merging$/)
  expect(shown(mark(issue("10", { status: "review" }), null, 0, live("working")))).toMatch(/reviewing$/)
})

test("a card whose review waits for room says so; its reviewer running says more (DEV-13287)", () => {
  const due = issue("10", { status: "review", review: "agent", reviewDue: "2026-12-15T10:00:00.000Z" })
  expect(mark(due, null, 0)).toMatchObject({ s: "◌ reviewer waits", short: "◌ waits" })
  expect(mark(due, null, 0, live("working")).s).toMatch(/reviewing$/)
})

test("a sub-issue waiting for Jacob makes the parent say ● you; a question on the parent still wins", () => {
  expect(familyMark(mark(issue("10", { status: "progress" }), null, 0), { ...family, you: true }).s).toBe("● you")
  const asks = { ...live("blocked"), msg: "which repo?" }
  expect(familyMark(mark(issue("10", { status: "progress" }), asks, 0), { ...family, you: true }).s).toBe("⚠ which repo?")
})

test("an agent at work under a parent puts a spinner before its count; ● you and the parent's own live mark still win (DEV-10063)", () => {
  const working = { ...family, working: true }
  expect(familyMark(mark(issue("10"), null, 0), working, 0).s).toBe("⠋ 1/3")
  expect(familyMark(mark(issue("10"), null, 0), { ...working, you: true }, 0).s).toBe("● you")
  expect(familyMark(mark(issue("10", { status: "review", merging: true }), null, 0), working, 0).s).toMatch(/merging$/)
})
