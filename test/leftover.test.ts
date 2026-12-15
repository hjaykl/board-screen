// DEV-10120: when what a Done issue left behind (its agent's tab, its worktree) may go.
import { expect, test } from "bun:test"
import { leftoverText, mayClear, QUIET, type LeftoverFacts } from "../src/leftover"

const now = Date.parse("2026-12-15T12:00:00Z")
const ago = (ms: number) => new Date(now - ms).toISOString()
const facts = (o: Partial<LeftoverFacts> = {}): LeftoverFacts => ({ status: "done", block: "b1", leftover: false, back: false, waitingYou: false, seenAt: null, turnAt: null, state: "idle", busy: false, shared: false, now, ...o })

test("a Done issue that still holds a tab, or says something is left over, may be cleared up; no other", () => {
  expect(mayClear(facts())).toBe(true)
  expect(mayClear(facts({ state: null }))).toBe(true) // its tab closed by hand: the worktree still goes
  expect(mayClear(facts({ block: null, leftover: true }))).toBe(true)
  expect(mayClear(facts({ block: null }))).toBe(false) // cleared up already
  for (const status of ["progress", "review", "canceled"] as const) expect(mayClear(facts({ status, leftover: true }))).toBe(false)
})

test("a brought-back agent's goes only once its answer was seen and it's been quiet a while", () => {
  expect(mayClear(facts({ back: true, waitingYou: true, seenAt: ago(QUIET * 9) }))).toBe(false) // not read yet, however long
  expect(mayClear(facts({ back: true, seenAt: ago(QUIET - 1000) }))).toBe(false)
  expect(mayClear(facts({ back: true, seenAt: ago(QUIET + 1000) }))).toBe(true)
  expect(mayClear(facts({ back: true }))).toBe(true) // from before seen.at
})

test("never under an agent at work or at a prompt, while the runner is at it, or with an open issue in the same place", () => {
  for (const o of [{ turnAt: ago(1000) }, { state: "working" }, { state: "blocked" }, { busy: true }, { shared: true }]) expect(mayClear(facts({ leftover: true, ...o }))).toBe(false)
})

test("the thread's note says what keeps it and what to do", () => {
  expect(leftoverText("DEV-3", "claude", "/w/issue-3 has uncommitted changes", true)).toBe("**DEV-3 is Done, but not cleared up**: /w/issue-3 has uncommitted changes. Commit or discard them, or ask claude to here: the worktree and the tab go by themselves soon after.")
  expect(leftoverText("DEV-3", null, "its tab didn't close (rex: timeout)", false)).toBe("**DEV-3 is Done, but not cleared up**: its tab didn't close (rex: timeout). The runner keeps trying.")
})
