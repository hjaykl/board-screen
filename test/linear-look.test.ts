// The look's rule (DEV-13125, src/linear-look.ts) with plain values: src/runner/linear.ts posts what it
// gives.

import {
  expect,
  test,
} from "bun:test"
import type {
  LinearComment,
  LinearHistory,
  LinearLooked,
  LinearState,
} from "../src/linear"
import {
  askedList,
  linearQuestion,
  lookAt,
  missing,
  shortHash,
  type Watched,
} from "../src/linear-look"
import { needsYou } from "../src/model"
import { issue } from "./fakes"

const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + n * 60_000).toISOString()
const ME = "u-jacob"
/** A look whole up to well after every time these tests use: `linear.at` isn't held back by it. */
const WHOLE = at(10_000)
const SAM = { id: "u-sam", name: "sam" }
const JACOB = { id: ME, name: "jacob" }
const STARTED: LinearState = { id: "st-started", name: "In Progress", type: "started" }
const CANCELED: LinearState = { id: "st-canceled", name: "Canceled", type: "canceled" }
const DUPLICATE: LinearState = { id: "st-dup", name: "Duplicate", type: "duplicate" }
const DONE: LinearState = { id: "st-done", name: "Done", type: "completed" }

const w = (o: Partial<Watched> = {}): Watched => ({ id: "31", key: "DEV-31", linear: "ENG-1", linearAt: at(0), ask: null, next: [], asked: [], ...o })
const h = (id: string, n: number, o: Partial<LinearHistory> = {}): LinearHistory => ({ id, createdAt: at(n), updatedAt: at(n), actor: SAM, fromState: null, toState: null, fromAssignee: null, toAssignee: null, fromTitle: null, toTitle: null, fromTeam: null, toTeam: null, updatedDescription: false, ...o })
const looked = (o: Partial<LinearLooked> = {}): LinearLooked => ({ id: "uuid-1", identifier: "ENG-1", title: "Issue 1", description: "About 1", state: STARTED, assignee: JACOB, history: [], project: null, milestone: null, ...o })
const c = (id: string, n: number, by = SAM): LinearComment => ({ id, issueId: "uuid-1", body: `comment ${id}`, createdAt: at(n), by })

test("a change to a canceled state is an event and a question, remembered so it's asked once", () => {
  const entry = h("e1", 5, { fromState: STARTED, toState: CANCELED })
  const r = lookAt(w(), looked({ state: CANCELED, history: [entry] }), [], ME, WHOLE)
  const key = "linear:31:history:e1:state:st-canceled"
  expect(r.events).toEqual([{ key, text: "ENG-1 was canceled in Linear (by sam): cancel DEV-31?\n\nAnswer from its row in Needs you: y does it, any other key leaves it." }])
  expect(r.set).toEqual({ "linear.ask": "canceled", "linear.ask.at": at(5), "linear.ask.key": shortHash(key), "linear.asked": shortHash(key), "linear.at": at(5) })

  // He answered no (the label went); the entry grows with a title change, so it's read again: the
  // title posts, the state's key is the same (no second post), and nothing is asked again.
  const grown = { ...entry, updatedAt: at(8), fromTitle: "Issue 1", toTitle: "Issue one" }
  const again = lookAt(w({ linearAt: at(5), asked: askedList(r.set["linear.asked"]!) }), looked({ state: CANCELED, history: [grown] }), [], ME, WHOLE)
  expect(again.events.map((e) => e.key)).toEqual([key, `linear:31:history:e1:title:${shortHash("Issue one")}`])
  expect(again.events[0]!.text).toBe("ENG-1 moved to Canceled in Linear (by sam)")
  expect(again.set).toEqual({ "linear.at": at(8) })
})

test("a duplicate is a cancellation; done is asked; a move elsewhere is only an event", () => {
  expect(lookAt(w(), looked({ state: DUPLICATE, history: [h("e1", 1, { toState: DUPLICATE })] }), [], ME, WHOLE).set["linear.ask"]).toBe("canceled")
  const done = lookAt(w(), looked({ state: DONE, history: [h("e1", 1, { fromState: STARTED, toState: DONE })] }), [], ME, WHOLE)
  expect(done.events[0]!.text.split("\n")[0]).toBe("ENG-1 is done in Linear (by sam): Done here?")
  expect(done.set["linear.ask"]).toBe("done")
  const moved = lookAt(w(), looked({ history: [h("e1", 1, { toState: STARTED })] }), [], ME, WHOLE)
  expect(moved.events).toEqual([{ key: "linear:31:history:e1:state:st-started", text: "ENG-1 moved to In Progress in Linear (by sam)" }])
  expect(moved.set).toEqual({ "linear.at": at(1) })
})

test("reassigned from Jacob to someone else is asked; to him, or unassigned, isn't", () => {
  const away = lookAt(w(), looked({ assignee: SAM, history: [h("e1", 1, { fromAssignee: JACOB, toAssignee: SAM })] }), [], ME, WHOLE)
  expect(away.events[0]).toMatchObject({ key: "linear:31:history:e1:assignee:u-sam", text: expect.stringMatching(/^ENG-1 is now sam's in Linear \(by sam\): carry on\?/) })
  expect(away.set["linear.ask"]).toBe("reassigned")
  const mine = lookAt(w(), looked({ history: [h("e1", 1, { fromAssignee: SAM, toAssignee: JACOB })] }), [], ME, WHOLE)
  expect(mine.events[0]!.text).toBe("ENG-1 is yours in Linear (by sam)")
  expect(mine.set["linear.ask"]).toBeUndefined()
  const none = lookAt(w(), looked({ assignee: null, history: [h("e1", 1, { fromAssignee: JACOB })] }), [], ME, WHOLE)
  expect(none.events).toEqual([{ key: "linear:31:history:e1:assignee:none", text: "ENG-1 is unassigned in Linear (by sam)" }])
  expect(none.set["linear.ask"]).toBeUndefined()
})

test("a question Linear no longer says isn't asked, and an open one is withdrawn with why", () => {
  // Canceled, then reopened, both since the last look: two events, no question.
  const r = lookAt(w(), looked({ history: [h("e2", 2, { fromState: CANCELED, toState: STARTED }), h("e1", 1, { fromState: STARTED, toState: CANCELED })] }), [], ME, WHOLE)
  expect(r.events.map((e) => e.text)).toEqual(["ENG-1 moved to Canceled in Linear (by sam)", "ENG-1 moved to In Progress in Linear (by sam)"])
  expect(r.set).toEqual({ "linear.at": at(2) })

  const open = { kind: "canceled" as const, at: at(1), hash: "h-open" }
  const back = lookAt(w({ linearAt: at(1), ask: open }), looked({ history: [h("e2", 2, { fromState: CANCELED, toState: STARTED })] }), [], ME, WHOLE)
  expect(back.events.at(-1)).toEqual({ key: `linear:31:withdrawn:canceled:${at(1)}`, text: "ENG-1 isn't canceled in Linear any more (In Progress): question withdrawn" })
  expect(back.unset).toEqual(["linear.ask", "linear.ask.at", "linear.ask.key"])
  // Still canceled: it stays.
  expect(lookAt(w({ ask: open }), looked({ state: CANCELED }), [], ME, WHOLE)).toEqual({ events: [], set: {}, unset: [] })
  // Reassigned, then back to him.
  const yours = lookAt(w({ ask: { kind: "reassigned", at: at(1), hash: null } }), looked({ assignee: JACOB }), [], ME, WHOLE)
  expect(yours.events).toEqual([{ key: `linear:31:withdrawn:reassigned:${at(1)}`, text: "ENG-1 is yours again in Linear: question withdrawn" }])
  // Done, then reopened.
  expect(lookAt(w({ ask: { kind: "done", at: at(1), hash: null } }), looked(), [], ME, WHOLE).unset).toEqual(["linear.ask", "linear.ask.at", "linear.ask.key"])
})

test("the description is one event a look, keyed by the issue and its text: never the same text twice", () => {
  const entry = h("e1", 1, { updatedDescription: true })
  const first = lookAt(w(), looked({ description: "New words", history: [entry] }), [], ME, WHOLE)
  const key = `linear:31:description:${shortHash("New words")}`
  expect(first.events).toEqual([{ key, text: "ENG-1's description changed in Linear (by sam)\n\nNew words" }])
  // A title change in the same entry: the description's key is the same.
  const grown = lookAt(w({ linearAt: at(1) }), looked({ description: "New words", history: [{ ...entry, updatedAt: at(3), fromTitle: "Issue 1", toTitle: "Better" }] }), [], ME, WHOLE)
  expect(grown.events.map((e) => e.key)).toEqual([`linear:31:history:e1:title:${shortHash("Better")}`, key])
  // Two entries that changed it, read in one look: one event, the text as it is now.
  const two = lookAt(w(), looked({ description: "Newest", history: [h("e2", 2, { updatedDescription: true, actor: JACOB }), entry] }), [], ME, WHOLE)
  expect(two.events).toEqual([{ key: `linear:31:description:${shortHash("Newest")}`, text: "ENG-1's description changed in Linear (by jacob)\n\nNewest" }])
})

test("a team move is an event and linear= follows; the title here isn't rewritten", () => {
  const web = { id: "team-web", key: "WEB", name: "Web" }
  const eng = { id: "team-eng", key: "ENG", name: "Engineering" }
  const r = lookAt(w(), looked({ identifier: "WEB-77", history: [h("e1", 1, { fromTeam: eng, toTeam: web })] }), [], ME, WHOLE)
  expect(r.events).toEqual([{ key: `linear:31:history:e1:team:${shortHash("team-web")}`, text: "WEB-77 moved to the team Web in Linear (by sam)\n\nIt is WEB-77 now, not ENG-1." }])
  expect(r.set).toEqual({ linear: "WEB-77", "linear.at": at(1) })
  const renamed = lookAt(w(), looked({ history: [h("e1", 1, { fromTitle: "Issue 1", toTitle: "Fix checkout" })] }), [], ME, WHOLE)
  expect(renamed.events[0]!.text).toBe("ENG-1 was renamed in Linear (by sam)\n\nFix checkout\n\nThe title here stays as it is.")
  expect(Object.keys(renamed.set)).toEqual(["linear.at"])
})

test("linear.at goes no further than the look is whole: an entry made between its two reads is read next look (DEV-14179)", () => {
  // The histories were read when Linear's clock said at(4) (less the margin); an entry made at at(5)
  // wasn't in them, but a comment at at(6), read after, was.
  const r = lookAt(w(), looked({ history: [h("e1", 2, { toTitle: "Better" })] }), [c("c6", 6)], ME, at(4))
  expect(r.events.map((e) => e.key)).toEqual([`linear:31:history:e1:title:${shortHash("Better")}`, "linear:31:comment:c6"])
  expect(r.set["linear.at"]).toBe(at(4))
  // The next look reads from there: the entry is new, and the comment again under the key it posted with.
  const next = lookAt(w({ linearAt: at(4) }), looked({ history: [h("e2", 5, { toTitle: "Best" }), h("e1", 2, { toTitle: "Better" })] }), [c("c6", 6)], ME, at(20))
  expect(next.events.map((e) => e.key)).toEqual([`linear:31:history:e2:title:${shortHash("Best")}`, "linear:31:comment:c6"])
  expect(next.set["linear.at"]).toBe(at(6))
  // Never back: a look whole only to before linear.at leaves it where it is.
  expect(lookAt(w({ linearAt: at(4) }), looked(), [c("c6", 6)], ME, at(3)).set).toEqual({})
})

test("comments since linear.at are events, oldest first; Jacob's own aren't, but count as read", () => {
  const r = lookAt(w({ linearAt: at(2) }), looked(), [c("c3", 3), c("old", 1), c("mine", 5, JACOB), c("c4", 4), { ...c("other", 6), issueId: "uuid-2" }], ME, WHOLE)
  expect(r.events).toEqual([
    { key: "linear:31:comment:c3", text: "sam commented in Linear\n\ncomment c3" },
    { key: "linear:31:comment:c4", text: "sam commented in Linear\n\ncomment c4" },
  ])
  expect(r.set).toEqual({ "linear.at": at(5) })
  // A long comment is cut to fit the board.
  const long = lookAt(w(), looked(), [{ ...c("big", 1), body: "x".repeat(20_000) }], ME, WHOLE)
  expect(long.events[0]!.text.length).toBeLessThanOrEqual(10_000)
  expect(long.events[0]!.text.endsWith("…")).toBe(true)
})

test("the remembered questions fit one label, the oldest dropped", () => {
  let asked: string[] = []
  for (let n = 1; n <= 40; n++) {
    const r = lookAt(w({ asked, linearAt: at(n - 1) }), looked({ state: CANCELED, history: [h(`e${n}`, n, { toState: CANCELED })] }), [], ME, WHOLE)
    asked = askedList(r.set["linear.asked"]!)
    expect(r.set["linear.asked"]!.length).toBeLessThanOrEqual(256)
  }
  expect(asked.at(-1)).toBe(shortHash("linear:31:history:e40:state:st-canceled"))
  expect(asked).not.toContain(shortHash("linear:31:history:e1:state:st-canceled"))
})

test("a missing issue is one event and linear.gone", () => {
  expect(missing(w())).toEqual({ events: [{ key: "linear:31:missing", text: expect.stringMatching(/^ENG-1 can't be read in Linear any more\n\n/) }], set: { "linear.gone": "yes" }, unset: [] })
})

test("a Linear question is a Needs-you row in any open column, Backlog included, and asks in words", () => {
  const ask = { kind: "canceled" as const, at: "2026-12-14T10:00:00Z" }
  for (const status of ["backlog", "todo", "progress", "review"] as const) expect(needsYou([issue("1", { status, linearAsk: ask })]).map((n) => [n.kind, n.msg, n.since])).toEqual([["linear", "canceled in Linear", ask.at]])
  for (const status of ["done", "canceled"] as const) expect(needsYou([issue("1", { status, linearAsk: ask })])).toEqual([])
  expect(linearQuestion("canceled", "ENG-1", "DEV-31")).toBe("ENG-1 was canceled in Linear: cancel DEV-31?")
  expect(linearQuestion("done", "ENG-1", "DEV-31")).toBe("ENG-1 is done in Linear: Done here?")
  expect(linearQuestion("reassigned", "ENG-1", "DEV-31")).toBe("ENG-1 is someone else's in Linear now: carry on with DEV-31?")
})

test("a cancellation outranks reassigned in the same entry: the cancel is asked, reassigned waits behind it", () => {
  const e = h("e1", 5, { fromState: STARTED, toState: CANCELED, fromAssignee: JACOB, toAssignee: SAM })
  const r = lookAt(w(), looked({ state: CANCELED, assignee: SAM, history: [e] }), [], ME, WHOLE)
  const cancel = "linear:31:history:e1:state:st-canceled"
  const away = "linear:31:history:e1:assignee:u-sam"
  expect(r.events.map((x) => x.text)).toEqual([
    "ENG-1 was canceled in Linear (by sam): cancel DEV-31?\n\nAnswer from its row in Needs you: y does it, any other key leaves it.",
    "ENG-1 is now sam's in Linear (by sam)\n\nAsked in Needs you once the question there now is answered.",
  ])
  expect(r.set).toMatchObject({ "linear.ask": "canceled", "linear.ask.key": shortHash(cancel), "linear.ask.next": `reassigned@${shortHash(away)}@${at(5)}`, "linear.asked": shortHash(cancel) })

  // He answers no (the open labels go, the waiting one stays): the next look asks it, with an event.
  const after = lookAt(w({ linearAt: at(5), asked: [shortHash(cancel)], next: [{ kind: "reassigned", hash: shortHash(away), at: at(5) }] }), looked({ state: CANCELED, assignee: SAM }), [], ME, WHOLE)
  expect(after.events).toEqual([{ key: `linear:31:asked:${shortHash(away)}`, text: "ENG-1 is someone else's in Linear now: carry on with DEV-31?\n\nAnswer from its row in Needs you: y carries on, any other key leaves it to you." }])
  expect(after.set).toEqual({ "linear.ask": "reassigned", "linear.ask.at": at(5), "linear.ask.key": shortHash(away), "linear.asked": `${shortHash(cancel)} ${shortHash(away)}` })
  expect(after.unset).toEqual(["linear.ask.next"])
})

test("an open reassigned gives way to a later cancellation and waits behind it; an open cancel isn't replaced by reassigned", () => {
  const open = { kind: "reassigned" as const, at: at(1), hash: "h-away" }
  const r = lookAt(w({ linearAt: at(1), ask: open, asked: ["h-away"] }), looked({ state: CANCELED, assignee: SAM, history: [h("e2", 4, { toState: CANCELED })] }), [], ME, WHOLE)
  expect(r.set).toMatchObject({ "linear.ask": "canceled", "linear.ask.at": at(4), "linear.ask.next": `reassigned@h-away@${at(1)}` })
  expect(r.events[0]!.text.split("\n")[0]).toBe("ENG-1 was canceled in Linear (by sam): cancel DEV-31?")

  const cancel = { kind: "canceled" as const, at: at(1), hash: "h-cancel" }
  const later = lookAt(w({ linearAt: at(1), ask: cancel, asked: ["h-cancel"] }), looked({ state: CANCELED, assignee: SAM, history: [h("e2", 4, { fromAssignee: JACOB, toAssignee: SAM })] }), [], ME, WHOLE)
  expect(later.set["linear.ask"]).toBeUndefined()
  expect(later.set["linear.ask.next"]).toMatch(/^reassigned@/)
  expect(later.events[0]!.text).toBe("ENG-1 is now sam's in Linear (by sam)\n\nAsked in Needs you once the question there now is answered.")
  // Assigned back to him before it was asked: it goes, unasked.
  const back = lookAt(w({ linearAt: at(4), ask: cancel, asked: ["h-cancel"], next: [{ kind: "reassigned", hash: "h-away", at: at(4) }] }), looked({ state: CANCELED, assignee: JACOB }), [], ME, WHOLE)
  expect(back).toEqual({ events: [], set: {}, unset: ["linear.ask.next"] })
})

test("a withdrawn question is forgotten: the same entry canceled again asks anew", () => {
  const e = h("e1", 1, { fromState: STARTED, toState: CANCELED })
  const key = "linear:31:history:e1:state:st-canceled"
  const first = lookAt(w(), looked({ state: CANCELED, history: [e] }), [], ME, WHOLE)
  expect(first.set["linear.asked"]).toBe(shortHash(key))
  // Reopened: withdrawn, and its hash goes.
  const open = { kind: "canceled" as const, at: at(1), hash: shortHash(key) }
  const reopened = lookAt(w({ linearAt: at(1), ask: open, asked: [shortHash(key)] }), looked({ history: [{ ...e, updatedAt: at(2), toState: STARTED }] }), [], ME, WHOLE)
  expect(reopened.unset).toEqual(["linear.ask", "linear.ask.at", "linear.ask.key", "linear.asked"])
  // Canceled again in the same grouped entry: asked again.
  const again = lookAt(w({ linearAt: at(2) }), looked({ state: CANCELED, history: [{ ...e, updatedAt: at(3) }] }), [], ME, WHOLE)
  expect(again.set).toMatchObject({ "linear.ask": "canceled", "linear.asked": shortHash(key) })
})
