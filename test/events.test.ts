// A thread's events and the card's verdict mark (DEV-608; src/events.ts, pure, tested directly).
import {
  expect,
  test,
} from "bun:test"
import {
  clock,
  isEvent,
  threadItems,
  verdictMark,
} from "../src/events"
import type { Reply } from "../src/model"
import { landedLabels } from "../src/notes"
import {
  type Labels,
  reply,
} from "./fakes"

let n = 0
const r = (text: string, labels: Labels = {}): Reply => reply(String(++n), text, labels, { at: new Date().toISOString() })
const lines = (rs: Reply[]) => threadItems(rs).map((it) => (it.type === "event" ? `${it.icon} ${it.line}` : `msg: ${it.reply.text}`))

test("an old unlabelled Approved. stays a message; a labelled one is an event", () => {
  expect(isEvent(r("Approved."))).toBe(false)
  expect(lines([r("Approved."), r("Approved.", { kind: "approval", by: "jacob" })])).toEqual(["msg: Approved.", "✓ you approved"])
})

test("an approval and its landing are one line; a failed landing leaves the approval its own", () => {
  const merged = r("**Approved and merged**: …", landedLabels({ base: "main", from: "a", to: "b", was: "c", commits: 3, test: null, pushed: true, already: false }, "jacob"))
  expect(lines([r("Approved.", { kind: "approval", by: "jacob" }), merged])).toEqual(["✓ you approved · merged into main (3 commits) · pushed"])
  const failed = r("**Approved, but it didn't merge**: the tests fail. Nothing landed.", { author: "runner", kind: "merge-failed", why: "the tests fail" })
  expect(lines([r("Approved.", { kind: "approval", by: "jacob" }), failed])).toEqual(["✓ you approved", "✕ didn't merge: the tests fail"])
})

test("a landing says who let it land: the reviewer, or nobody; already on main", () => {
  const base = { base: "main", from: "a", to: "b", was: "c", commits: 1, test: null, pushed: false, already: false }
  expect(lines([r("…", landedLabels(base, "pi"))])).toEqual(["✓ pi approved · merged into main (1 commit)"])
  expect(lines([r("…", landedLabels({ ...base, already: true }, "none"))])).toEqual(["✓ not reviewed · already on main"])
  // From before the labels: its first line.
  expect(lines([r("**Approved and merged**: issue-4 rebased onto main", { author: "runner", kind: "merged" })])).toEqual(["✓ Approved and merged: issue-4 rebased onto main"])
})

test("a landing on an approval from before a fix says it stood, on a line of its own (DEV-10841)", () => {
  const at = new Date().toISOString()
  const landed = r("…", landedLabels({ base: "main", from: "a", to: "b", was: "c", commits: 2, test: null, pushed: false, already: false }, "jacob", at))
  expect(lines([r("Approved.", { kind: "approval", by: "jacob" }), landed])).toEqual(["✓ you approved", `✓ your approval (${clock(at)}) stands · merged into main (2 commits)`])
})

test("verdicts: approved, changes sent to the worker or to Jacob, no clear verdict; findings folded", () => {
  const items = threadItems([
    r("**Approved** (review 2)\n\nLooks right.", { author: "claude", kind: "review", verdict: "approve", round: "2" }),
    r("**Changes requested** (review 1 of 2): sent to the worker\n\n- a bug", { author: "claude", kind: "review", verdict: "changes", round: "1" }),
    r("**Changes requested** (review 2): no agreement after 2 reviews, so it's yours\n\n- still", { author: "claude", kind: "review", verdict: "changes", round: "2", to: "you" }),
    r("**Changes requested** (review 2)\n\n- again", { author: "claude", kind: "review", verdict: "changes", round: "2", to: "you" }),
    r("**No clear verdict** (review 1)\n\nhm", { author: "claude", kind: "review", verdict: "unclear", round: "1" }),
  ])
  expect(items.map((it) => (it.type === "event" ? it.line : ""))).toEqual([
    "claude approved (review 2)",
    "claude asked for changes (review 1) · sent to the worker",
    "claude asked for changes (review 2) · no agreement after 2 reviews: yours",
    "claude asked for changes (review 2) · yours", // its project's rounds were more (DEV-15154): its own text says
    "claude gave no clear verdict (review 1)",
  ])
  expect(items.map((it) => (it.type === "event" ? it.fold?.text : ""))).toEqual(["Looks right.", "- a bug", "- still", "- again", "hm"])
})

test("the card's verdict: the latest, its round past the first, none once handed off again", () => {
  const sum = r("done", { author: "claude", kind: "summary" })
  const v1 = r("x", { author: "pi", kind: "review", verdict: "changes", round: "1" })
  const v2 = r("x", { author: "pi", kind: "review", verdict: "changes", round: "2" })
  const ok = r("x", { author: "pi", kind: "review", verdict: "approve", round: "1" })
  expect(verdictMark([sum, ok], 4)).toEqual({ s: "✓ pi", verdict: "approve" })
  expect(verdictMark([sum, v1], 4)).toEqual({ s: "✕ pi", verdict: "changes" })
  expect(verdictMark([sum, v1, sum, v2], 4)).toEqual({ s: "✕ pi 2/4", verdict: "changes" }) // of the project's review.rounds (DEV-15154)
  expect(verdictMark([sum, v1, sum, v2], 2)).toEqual({ s: "✕ pi 2/2", verdict: "changes" })
  expect(verdictMark([sum, v1, r("fixed", { author: "claude", kind: "summary" })], 4)).toBeNull()
  expect(verdictMark([sum], 4)).toBeNull()
})

test("an event's time: the clock today, the day before that", () => {
  const now = new Date(2026, 11, 14, 21, 0)
  expect(clock(new Date(2026, 11, 14, 20, 5).toISOString(), now)).toBe("20:05")
  expect(clock(new Date(2026, 11, 12, 9, 30).toISOString(), now)).toBe("12 Dec 09:30")
})

test("what its agents spent ends its last landing's line (DEV-16807), and nothing else's", () => {
  const merged = r("…", landedLabels({ base: "main", from: "a", to: "b", was: "c", commits: 3, test: null, pushed: false, already: false }, "pi"))
  const items = threadItems([r("Approved.", { kind: "approval", by: "jacob" }), r("done", { author: "claude" }), merged], "~$1.80")
  expect(items.map((it) => (it.type === "event" ? it.line : it.reply.text))).toEqual(["you approved", "done", "pi approved · merged into main (3 commits) · ~$1.80"])
  expect(lines([merged])).toEqual(["✓ pi approved · merged into main (3 commits)"])
})
