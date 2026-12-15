// DEV-13936: a delivery called failed that arrived after all is taken back, while the failure stands.
import { expect, test } from "bun:test"
import { LATE, markText, onStart, parseMark, takeBack, withBack, type Mark } from "../src/undelivered"

const at = "2026-12-15T16:27:30.000Z"
const of = (labels: Record<string, string>) => (k: string) => labels[k] ?? null
const findings: Mark = { what: "findings", at }
const there = { "rex.block": "block:w" }

test("a mark says what, the turn its delivery opened and Jacob's reply, and reads back", () => {
  expect(markText({ what: "message", at, upto: "42" })).toBe(`message@${at}@42`)
  expect(parseMark(`message@${at}@42`)).toEqual({ what: "message", at, upto: "42" })
  expect(parseMark(markText(findings))).toEqual(findings)
  expect(parseMark("unpasted")).toEqual({ what: "unpasted" })
  expect(parseMark("findings")).toEqual({ what: "unpasted" }) // unreadable: at least never both
  expect(parseMark(null)).toBeNull()
})

test("findings that came to Jacob go back to the worker's round, as the success path writes it", () => {
  const l = { undelivered: "x", status: "review", review: "you", waiting: "you", "waiting.at": "x" }
  expect(takeBack(findings, of(l), at)).toEqual({ set: { status: "progress", "review.fix": "1", "turn.at": at }, unset: ["review", "waiting", "waiting.at", "undelivered"] })
  // Jacob moved it on meanwhile (approved: no longer waiting): only the mark goes
  expect(takeBack(findings, of({ ...l, waiting: "" }), at)).toEqual({ set: {}, unset: ["undelivered"] })
  expect(takeBack(findings, of({ ...l, status: "done" }), at)).toEqual({ set: {}, unset: ["undelivered"] })
})

test("a message, a merge error and a note get their turn back, while the failure stands", () => {
  const msg: Mark = { what: "message", at, upto: "42" }
  expect(takeBack(msg, of({ ...there, status: "progress", waiting: "you" }), at)).toEqual({ set: { "turn.at": at, "sent.upto": "42" }, unset: ["waiting", "waiting.at", "undelivered"] })
  expect(takeBack(msg, of({ ...there, "turn.at": "before" }), at)!.set).toEqual({ "sent.upto": "42" }) // a turn open before it stays
  expect(takeBack(msg, of({ status: "done" }), at)).toEqual({ set: {}, unset: ["undelivered"] }) // cleared up: no agent
  expect(takeBack(msg, of({ ...there, status: "done" }), at)!.set).toEqual({})
  expect(takeBack(msg, of({ ...there, status: "done", back: "yes" }), at)!.set).toEqual({ "turn.at": at, "sent.upto": "42" }) // he wrote to it Done
  expect(takeBack({ what: "merge-error", at }, of({ status: "progress", waiting: "you" }), at)!.set).toEqual({ "turn.at": at })
  const note: Mark = { what: "note", at }
  expect(takeBack(note, of({ ...there, status: "review" }), at)!.set).toEqual({ "turn.at": at, "turn.note": at })
  expect(takeBack(note, of({ ...there, status: "review", "turn.at": "other" }), at)!.set).toEqual({})
  expect(takeBack(note, of({ status: "done" }), at)!.set).toEqual({})
  expect(takeBack(null, of({ waiting: "you" }), at)).toBeNull()
})

test("one never pasted only takes waiting away", () => {
  expect(takeBack({ what: "unpasted" }, of({ waiting: "you", status: "progress" }), at)).toEqual({ set: {}, unset: ["waiting", "waiting.at", "undelivered"] })
})

test("taken back over a turn's start: what it sets isn't unset", () => {
  const back = takeBack(findings, of({ status: "review", review: "you", waiting: "you" }), at)
  expect(withBack({ "turn.at": at, status: "progress" }, ["review", "review.fix", "waiting", "waiting.at"], back)).toEqual({
    set: { "turn.at": at, status: "progress", "review.fix": "1" },
    unset: ["review", "waiting", "waiting.at", "undelivered"],
  })
  expect(withBack({ "turn.at": at }, [], null)).toEqual({ set: { "turn.at": at }, unset: [] })
})

test("sent.upto never goes back: a mark from before a resurrect told the agent more (review 2)", () => {
  const msg: Mark = { what: "message", at, upto: "2" }
  expect(takeBack(msg, of({ ...there, "sent.upto": "3" }), at)!.set).toEqual({ "turn.at": at })
  expect(takeBack(msg, of({ ...there, "sent.upto": "1" }), at)!.set).toEqual({ "turn.at": at, "sent.upto": "2" })
})

test("an agent starting work takes a fresh mark back; a stale one only takes waiting away (review 2)", () => {
  const note: Mark = { what: "note", at }
  const review = { ...there, status: "review", review: "you", waiting: "you" }
  const soon = new Date(Date.parse(at) + 60_000).toISOString()
  expect(onStart(note, of(review), soon)).toEqual({ back: { set: { "turn.at": soon, "turn.note": soon }, unset: ["undelivered"] }, delivered: true })
  // Jacob's Hunk notes an hour later aren't the note's answer
  const hour = new Date(Date.parse(at) + LATE + 60_000).toISOString()
  expect(onStart(note, of(review), hour)).toEqual({ back: { set: {}, unset: ["waiting", "waiting.at", "undelivered"] }, delivered: false })
  // findings are a request for changes either way: not "delivered" in that sense
  expect(onStart({ what: "findings", at }, of(review), soon).delivered).toBe(false)
  expect(onStart(null, of(review), soon)).toEqual({ back: null, delivered: false })
})
