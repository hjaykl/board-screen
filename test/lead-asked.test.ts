// Writing to the lead (DEV-149), the rule: which of Jacob's messages in its thread have no answer, when a
// run is due for them, what its brief reads of the thread, and what the view says under them. Plain
// values; the runner's side is test/lead-write.test.ts.

import {
  expect,
  test,
} from "bun:test"
import {
  answerDue,
  answeredUpTo,
  askedOf,
  thread,
  THREAD_MAX,
  unanswered,
} from "../src/lead-asked"
import { writtenLine } from "../src/lead-run"
import type { Reply } from "../src/model"

const at = (n: number) => new Date(Date.UTC(2026, 11, 17, 9, n)).toISOString()
/** His message #id. */
const his = (id: number, text = `msg ${id}`): Reply => ({ agent: false, at: at(id % 60), id: String(id), kind: null, labels: {}, text, version: 1, who: "jacob" })
/** The lead's answer #id, for his messages up to `answers` (none when null). */
const lead = (id: number, answers: number | null, text = `answer ${id}`): Reply => ({ agent: true, at: at(id % 60), id: String(id), kind: null, labels: { author: "lead", ...(answers ? { answers: String(answers) } : {}) }, text, version: 1, who: "lead" })

test("one message: unanswered, due, and what a run started now answers", () => {
  const replies = [his(10)]
  expect(answeredUpTo(replies)).toBe(0)
  expect(unanswered(replies).map((r) => r.id)).toEqual(["10"])
  expect(askedOf(replies)).toBe("10")
  expect(answerDue({ replies, asked: null, writing: false })).toBe(true)
  // Its run started (lead.asked = 10) and is at it: not again.
  expect(answerDue({ replies, asked: "10", writing: true })).toBe(false)
  // Answered: nothing left.
  const after = [...replies, lead(11, 10)]
  expect(unanswered(after)).toEqual([])
  expect(askedOf(after)).toBeNull()
  expect(answerDue({ replies: after, asked: "10", writing: false })).toBe(false)
})

test("two while it runs: none while it is at it, then one run for what he wrote since, by ids, not times", () => {
  // His second message came while the run for the first was at it; the run's answer came after it.
  const replies = [his(10), his(12), lead(13, 10)]
  expect(answerDue({ replies, asked: "10", writing: true })).toBe(false) // never two at once
  expect(unanswered(replies).map((r) => r.id)).toEqual(["12"])
  expect(answerDue({ replies, asked: "10", writing: false })).toBe(true)
  expect(askedOf(replies)).toBe("12")
  // Three while it ran: one run, for all of them, the newest its lead.asked.
  const three = [his(10), his(12), his(14), his(15), lead(16, 10)]
  expect(unanswered(three).map((r) => r.id)).toEqual(["12", "14", "15"])
  expect(askedOf(three)).toBe("15")
  // A clock that runs behind doesn't lose one: his message stamped before the answer is still after its run's ask.
  const skewed = [his(10), { ...his(12), at: at(1) }, lead(13, 10)]
  expect(unanswered(skewed).map((r) => r.id)).toEqual(["12"])
})

test("a run that ended without an answer isn't run again by itself; his next message, or u, brings it back with what he wrote", () => {
  const replies = [his(10)]
  expect(answerDue({ replies, asked: "10", writing: false })).toBe(false) // its run ended, nothing posted
  expect(unanswered(replies).map((r) => r.id)).toEqual(["10"]) // not lost
  const more = [...replies, his(11)]
  expect(answerDue({ replies: more, asked: "10", writing: false })).toBe(true)
  expect(unanswered(more).map((r) => r.id)).toEqual(["10", "11"])
  // u: an asked run answers it all.
  expect(askedOf(replies)).toBe("10")
})

test("answers of u runs and morning ones without the label don't answer him; the newest label counts", () => {
  expect(unanswered([his(10), lead(11, null)]).map((r) => r.id)).toEqual(["10"])
  expect(answeredUpTo([his(10), lead(11, 10), his(12), lead(13, 12), lead(14, 10)])).toBe(12)
  // Approvals and other kinds aren't his words.
  expect(unanswered([{ ...his(10), kind: "approval" }])).toEqual([])
})

test("the thread a run reads: the last messages, his marked when they have no answer, his newer than its ask left out", () => {
  const replies = [his(10, "why not the to-dos first?"), lead(11, 10), his(12, "and DEV-7?"), his(13, "start it")]
  expect(thread(replies, "12")).toEqual({
    lines: [
      { at: at(10), who: "jacob", text: "why not the to-dos first?", open: false },
      { at: at(11), who: "lead", text: "answer 11", open: false },
      { at: at(12), who: "jacob", text: "and DEV-7?", open: true },
    ],
    left: 0,
  })
  // A u run with nothing of his to answer reads what was said, his answered words too.
  expect(thread([his(10), lead(11, 10)], null).lines.map((l) => l.who)).toEqual(["jacob", "lead"])
  // A long thread: the last THREAD_MAX, unless more of his have no answer.
  const long = Array.from({ length: 30 }, (_, k) => (k % 2 ? lead(100 + k, 100 + k - 1) : his(100 + k)))
  expect(thread(long, null)).toMatchObject({ left: 30 - THREAD_MAX })
  expect(thread(long, null).lines).toHaveLength(THREAD_MAX)
  const many = [lead(99, null), ...Array.from({ length: 14 }, (_, k) => his(100 + k))]
  const t = thread(many, "113")
  expect(t.lines).toHaveLength(14)
  expect(t.lines.every((l) => l.open)).toBe(true)
  expect(t.left).toBe(1)
})

test("the view's line under what he wrote: coming, or the run for it ended without an answer; nothing while it works", () => {
  const replies = [his(10)]
  expect(writtenLine({ replies, asked: null, run: { state: "idle" } })).toEqual({ text: "◌ the lead answers once the runner starts it", bad: false })
  expect(writtenLine({ replies, asked: "10", run: { state: "working", since: at(1) } })).toBeNull()
  expect(writtenLine({ replies, asked: "10", run: { state: "failed", runs: 1, at: at(1) } })).toEqual({ text: "✕ the lead didn't answer you · u asks again, with what you wrote", bad: true })
  // A start that failed before any run counted (no profile): told the same.
  expect(writtenLine({ replies, asked: "10", run: { state: "idle" } })?.bad).toBe(true)
  expect(writtenLine({ replies: [his(10), lead(11, 10)], asked: "10", run: { state: "idle" } })).toBeNull()
})
