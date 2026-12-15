// DEV-13936: a delivery called failed that arrived after all is taken back, while the failure stands.
import { expect, test } from "bun:test"
import { takeBack, withBack } from "../src/undelivered"

const at = "2026-12-15T16:27:30Z"
const of = (labels: Record<string, string>) => (k: string) => labels[k] ?? null

test("findings that came to Jacob go back to the worker's round, as the success path writes it", () => {
  const l = { undelivered: "findings", status: "review", review: "you", waiting: "you", "waiting.at": "x" }
  expect(takeBack("findings", of(l), at)).toEqual({ set: { status: "progress", "review.fix": "1", "turn.at": at }, unset: ["review", "waiting", "waiting.at", "undelivered"] })
  // Jacob moved it on meanwhile (approved: no longer waiting): only the mark goes
  expect(takeBack("findings", of({ ...l, waiting: "" }), at)).toEqual({ set: {}, unset: ["undelivered"] })
  expect(takeBack("findings", of({ ...l, status: "done" }), at)).toEqual({ set: {}, unset: ["undelivered"] })
})

test("a message, a merge error and a note get their turn back; none marked, nothing", () => {
  expect(takeBack("message", of({ waiting: "you" }), at)).toEqual({ set: { "turn.at": at }, unset: ["waiting", "waiting.at", "undelivered"] })
  expect(takeBack("message", of({ "turn.at": "before" }), at)!.set).toEqual({}) // a turn open before it stays
  expect(takeBack("merge-error", of({ status: "progress", waiting: "you" }), at)!.set).toEqual({ "turn.at": at })
  expect(takeBack("note", of({}), at)!.set).toEqual({ "turn.at": at, "turn.note": at })
  expect(takeBack("note", of({ "turn.at": "other" }), at)!.set).toEqual({})
  expect(takeBack(null, of({ waiting: "you" }), at)).toBeNull()
})

test("taken back over a turn's start: what it sets isn't unset", () => {
  const back = takeBack("findings", of({ status: "review", review: "you", waiting: "you" }), at)
  expect(withBack({ "turn.at": at, status: "progress" }, ["review", "review.fix", "waiting", "waiting.at"], back)).toEqual({
    set: { "turn.at": at, status: "progress", "review.fix": "1" },
    unset: ["review", "waiting", "waiting.at", "undelivered"],
  })
  expect(withBack({ "turn.at": at }, [], null)).toEqual({ set: { "turn.at": at }, unset: [] })
})
