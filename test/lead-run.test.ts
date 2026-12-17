// What the lead's view says of its run and the focus note (DEV-16997, src/lead-run.ts).
import {
  expect,
  test,
} from "bun:test"
import {
  failedLine,
  FOCUS_OLD,
  focusOld,
  leadRun,
} from "../src/lead-run"
import { TURN_ENDS_AFTER_GONE } from "../src/turns"

const T = Date.parse("2026-12-17T10:00:00.000Z")
const iso = (ms: number) => new Date(ms).toISOString()
const none = { at: null, block: null, opened: null, failed: null }

test("a focus note is old once it is over a week old; none, or one the board doesn't date, never is", () => {
  expect(focusOld(iso(T - FOCUS_OLD - 1), T)).toBe(true)
  expect(focusOld(iso(T - FOCUS_OLD), T)).toBe(false)
  expect(focusOld(iso(T - 3 * 86_400_000), T)).toBe(false)
  expect(focusOld(null, T)).toBe(false)
})

test("the lead is at it while its pane is listed, or opened so lately Rex may not list it yet", () => {
  const at = iso(T - 120_000)
  const listed = (b: string) => b === "block:L"
  expect(leadRun({ ...none, at, block: "block:L", opened: iso(T - 110_000) }, listed, T)).toEqual({ state: "working", since: at })
  // Not listed, but its tab opened a moment ago: still at it, as `u` refuses a second run then.
  expect(leadRun({ ...none, at, block: "block:X", opened: iso(T - 1000) }, listed, T)).toEqual({ state: "working", since: at })
  // Not listed for longer than that: gone, and the runner will say how it ended.
  expect(leadRun({ ...none, at, block: "block:X", opened: iso(T - TURN_ENDS_AFTER_GONE - 1000) }, listed, T)).toEqual({ state: "idle" })
})

test("a run that posted nothing is failed until one posts; at it again, it is working", () => {
  const at = iso(T - 3_600_000)
  expect(leadRun({ ...none, at, failed: "2" }, () => false, T)).toEqual({ state: "failed", runs: 2, at })
  expect(leadRun({ ...none, at, failed: "0" }, () => false, T)).toEqual({ state: "idle" })
  expect(leadRun({ ...none, at, failed: "junk" }, () => false, T)).toEqual({ state: "idle" })
  expect(leadRun({ at, block: "block:L", opened: at, failed: "2" }, () => true, T).state).toBe("working")
  expect(leadRun(none, () => true, T)).toEqual({ state: "idle" })
})

test("the failed line says how many runs, and once they reach the tries, that it waits to be asked", () => {
  expect(failedLine(1, 3)).toBe("✕ its last run ended without an answer · u asks again")
  expect(failedLine(2, 3)).toBe("✕ its last 2 runs ended without an answer · u asks again")
  expect(failedLine(3, 3)).toBe("✕ its last 3 runs ended without an answer, so it runs again only when you ask · u asks again")
})
