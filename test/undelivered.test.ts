// DEV-13936: a delivery called failed that arrived after all is taken back, while the failure stands.
import {
  expect,
  test,
} from "bun:test"
import {
  kept,
  LATE,
  type Mark,
  markText,
  onStart,
  parseMark,
  takeBack,
  withBack,
} from "../src/undelivered"

const at = "2026-12-15T16:27:30.000Z"
const failed = "2026-12-15T16:28:00.000Z"
const of = (labels: Record<string, string>) => (k: string) => labels[k] ?? null
const findings: Mark = { what: "findings", at, failed }
const there = { "rex.block": "block:w" }

test("a mark says what, the turn its delivery opened and Jacob's reply, and reads back", () => {
  expect(markText({ what: "message", at, failed, upto: "42" })).toBe(`message@${at}@${failed}@42`)
  expect(parseMark(`message@${at}@${failed}@42`)).toEqual({ what: "message", at, failed, upto: "42" })
  expect(parseMark(`message@${at}`)).toEqual({ what: "unpasted" })
  expect(parseMark(markText(findings))).toEqual(findings)
  expect(parseMark("unpasted")).toEqual({ what: "unpasted" })
  expect(parseMark("findings")).toEqual({ what: "unpasted" }) // unreadable: at least never both
  expect(parseMark(null)).toBeNull()
})

test("findings that came to Jacob go back to the worker's round, as the success path writes it", () => {
  const l = { undelivered: "x", status: "review", review: "you", waiting: "you", "waiting.at": "x" }
  expect(takeBack(findings, of(l), at)).toEqual({ set: { status: "progress", "review.fix": "1", "turn.at": at }, unset: ["review", "waiting", "waiting.at", "undelivered", "undelivered.kept"] })
  // Jacob moved it on meanwhile (approved: no longer waiting): only the mark goes
  expect(takeBack(findings, of({ ...l, waiting: "" }), at)).toEqual({ set: {}, unset: ["undelivered", "undelivered.kept"] })
  expect(takeBack(findings, of({ ...l, status: "done" }), at)).toEqual({ set: {}, unset: ["undelivered", "undelivered.kept"] })
})

test("a message, a merge error and a note get their turn back, while the failure stands", () => {
  const msg: Mark = { what: "message", at, failed, upto: "42" }
  expect(takeBack(msg, of({ ...there, status: "progress", waiting: "you" }), at)).toEqual({ set: { "turn.at": at, "sent.upto": "42" }, unset: ["waiting", "waiting.at", "undelivered", "undelivered.kept"] })
  // a turn open before it, which the failure put back: the message's own replaces it, as on success
  expect(takeBack(msg, of({ ...there, "turn.at": "before" }), "now")!.set).toEqual({ "turn.at": at, "sent.upto": "42" })
  expect(takeBack(msg, of({ status: "done" }), at)).toEqual({ set: {}, unset: ["undelivered", "undelivered.kept"] }) // cleared up: no agent
  expect(takeBack(msg, of({ ...there, status: "done" }), at)!.set).toEqual({})
  expect(takeBack(msg, of({ ...there, status: "done", back: "yes" }), at)!.set).toEqual({ "turn.at": at, "sent.upto": "42" }) // he wrote to it Done
  expect(takeBack({ what: "merge-error", at, failed }, of({ status: "progress", waiting: "you" }), at)!.set).toEqual({ "turn.at": at })
  const note: Mark = { what: "note", at, failed }
  expect(takeBack(note, of({ ...there, status: "review" }), at)!.set).toEqual({ "turn.at": at, "turn.note": at })
  expect(takeBack(note, of({ ...there, status: "review", "turn.at": "other" }), at)!.set).toEqual({})
  expect(takeBack(note, of({ status: "done" }), at)!.set).toEqual({})
  expect(takeBack(null, of({ waiting: "you" }), at)).toBeNull()
})

test("one never pasted only takes waiting away", () => {
  expect(takeBack({ what: "unpasted" }, of({ waiting: "you", status: "progress" }), at)).toEqual({ set: {}, unset: ["waiting", "waiting.at", "undelivered", "undelivered.kept"] })
})

test("taken back over a turn's start: what it sets isn't unset", () => {
  const back = takeBack(findings, of({ status: "review", review: "you", waiting: "you" }), at)
  expect(withBack({ "turn.at": at, status: "progress" }, ["review", "review.fix", "waiting", "waiting.at"], back)).toEqual({
    set: { "turn.at": at, status: "progress", "review.fix": "1" },
    unset: ["review", "waiting", "waiting.at", "undelivered", "undelivered.kept"],
  })
  expect(withBack({ "turn.at": at }, [], null)).toEqual({ set: { "turn.at": at }, unset: [] })
})

test("sent.upto never goes back: a mark from before a resurrect told the agent more (review 2)", () => {
  const msg: Mark = { what: "message", at, failed, upto: "2" }
  expect(takeBack(msg, of({ ...there, "sent.upto": "3" }), at)!.set).toEqual({ "turn.at": at })
  expect(takeBack(msg, of({ ...there, "sent.upto": "1" }), at)!.set).toEqual({ "turn.at": at, "sent.upto": "2" })
})

test("an agent starting work takes a fresh mark back; a stale one only takes waiting away (review 2)", () => {
  const note: Mark = { what: "note", at, failed }
  const review = { ...there, status: "review", review: "you", waiting: "you" }
  const soon = new Date(Date.parse(failed) + 60_000).toISOString()
  expect(onStart(note, of(review), soon)).toEqual({ back: { set: { "turn.at": soon, "turn.note": soon }, unset: ["undelivered", "undelivered.kept"] }, delivered: true, taken: note })
  // the window counts from the failure, not the turn: a send that waited behind a draft (review 3)
  const waited: Mark = { what: "note", at, failed: new Date(Date.parse(at) + LATE).toISOString() }
  expect(onStart(waited, of(review), new Date(Date.parse(at) + LATE + 20_000).toISOString()).delivered).toBe(true)
  // Jacob's Hunk notes long after aren't the note's answer
  const hour = new Date(Date.parse(failed) + LATE + 60_000).toISOString()
  expect(onStart(note, of(review), hour)).toEqual({ back: { set: {}, unset: ["waiting", "waiting.at", "undelivered", "undelivered.kept"] }, delivered: false, taken: null })
  // findings are a request for changes either way: not "delivered" in that sense, but taken back
  const f: Mark = { what: "findings", at, failed }
  expect(onStart(f, of(review), soon)).toMatchObject({ delivered: false, taken: f })
  expect(onStart(f, of({ ...review, waiting: "" }), soon).taken).toBeNull() // moved on: only the mark goes
  expect(onStart(null, of(review), soon)).toEqual({ back: null, delivered: false, taken: null })
})

test("findings taken back put back what success keeps: R's review.asked, his standing approval (review 5)", () => {
  const before = { "review.asked": "1", approved: "jacob", "approved.at": at, "approved.drop": '["12"]' }
  const keep = kept(of(before))
  expect(JSON.parse(keep["undelivered.kept"]!)).toEqual(before)
  const l = { ...keep, status: "review", review: "you", waiting: "you" }
  expect(takeBack({ what: "findings", at, failed }, of(l), at)!.set).toEqual({ ...before, status: "progress", "review.fix": "1", "turn.at": at })
  expect(kept(of({}))).toEqual({})
  // too long for a label: kept without the needs to drop (a landing then drops none)
  const long = kept(of({ ...before, "approved.drop": JSON.stringify(Array.from({ length: 60 }, (_, i) => `DEV-${1000 + i}`)) }))
  expect(JSON.parse(long["undelivered.kept"]!)).toEqual({ "review.asked": "1", approved: "jacob", "approved.at": at })
})

test("an agent starting work isn't proof Jacob's message arrived: the turn, waiting off, and the mark waits for its transcript (review 5)", () => {
  const msg: Mark = { what: "message", at, failed, upto: "42" }
  const l = { ...there, status: "progress", waiting: "you" }
  const soon = new Date(Date.parse(failed) + 60_000).toISOString()
  expect(takeBack(msg, of(l), soon, false)).toEqual({ set: { "turn.at": soon, undelivered: `message-started@${at}@${failed}@42` }, unset: ["waiting", "waiting.at"] })
  const started: Mark = { ...msg, what: "message-started" }
  expect(takeBack(started, of({ ...there }), at)).toEqual({ set: { "sent.upto": "42" }, unset: ["undelivered", "undelivered.kept"] }) // seen
  expect(takeBack(started, of({ ...there }), soon, false)).toEqual({ set: {}, unset: [] }) // a later start: still waiting to see it
  expect(onStart(started, of(l), soon)).toMatchObject({ delivered: false, taken: null })
})
