import { expect, test } from "bun:test"
import type { LinearComment, LinearHistory, LinearLooked, LinearState } from "../src/linear"
import { askedList, linearQuestion, lookAt, missing, shortHash, type Watched } from "../src/linear-look"
import { needsYou } from "../src/model"
import { issue } from "./fakes"

// The look's rule (DEV-13125) with plain values: src/runner/linear.ts posts what it gives.

const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + n * 60_000).toISOString()
const ME = "u-jacob"
const SAM = { id: "u-sam", name: "sam" }
const JACOB = { id: ME, name: "jacob" }
const STARTED: LinearState = { id: "st-started", name: "In Progress", type: "started" }
const CANCELED: LinearState = { id: "st-canceled", name: "Canceled", type: "canceled" }
const DUPLICATE: LinearState = { id: "st-dup", name: "Duplicate", type: "duplicate" }
const DONE: LinearState = { id: "st-done", name: "Done", type: "completed" }

const w = (o: Partial<Watched> = {}): Watched => ({ id: "31", key: "DEV-31", linear: "ENG-1", linearAt: at(0), ask: null, asked: [], ...o })
const h = (id: string, n: number, o: Partial<LinearHistory> = {}): LinearHistory => ({ id, createdAt: at(n), updatedAt: at(n), actor: SAM, fromState: null, toState: null, fromAssignee: null, toAssignee: null, fromTitle: null, toTitle: null, fromTeam: null, toTeam: null, updatedDescription: false, ...o })
const looked = (o: Partial<LinearLooked> = {}): LinearLooked => ({ id: "uuid-1", identifier: "ENG-1", title: "Issue 1", description: "About 1", state: STARTED, assignee: JACOB, history: [], ...o })
const c = (id: string, n: number, by = SAM): LinearComment => ({ id, issueId: "uuid-1", body: `comment ${id}`, createdAt: at(n), by })

test("a change to a canceled state is an event and a question, remembered so it's asked once", () => {
  const entry = h("e1", 5, { fromState: STARTED, toState: CANCELED })
  const r = lookAt(w(), looked({ state: CANCELED, history: [entry] }), [], ME)
  const key = "linear:31:history:e1:state:st-canceled"
  expect(r.events).toEqual([{ key, text: "ENG-1 was canceled in Linear (by sam): cancel DEV-31?\n\nAnswer from its row in Needs you: y does it, any other key leaves it." }])
  expect(r.set).toEqual({ "linear.ask": "canceled", "linear.ask.at": at(5), "linear.asked": shortHash(key), "linear.at": at(5) })

  // He answered no (the label went); the entry grows with a title change, so it's read again: the
  // title posts, the state's key is the same (no second post), and nothing is asked again.
  const grown = { ...entry, updatedAt: at(8), fromTitle: "Issue 1", toTitle: "Issue one" }
  const again = lookAt(w({ linearAt: at(5), asked: askedList(r.set["linear.asked"]!) }), looked({ state: CANCELED, history: [grown] }), [], ME)
  expect(again.events.map((e) => e.key)).toEqual([key, `linear:31:history:e1:title:${shortHash("Issue one")}`])
  expect(again.events[0]!.text).toBe("ENG-1 moved to Canceled in Linear (by sam)")
  expect(again.set).toEqual({ "linear.at": at(8) })
})

test("a duplicate is a cancellation; done is asked; a move elsewhere is only an event", () => {
  expect(lookAt(w(), looked({ state: DUPLICATE, history: [h("e1", 1, { toState: DUPLICATE })] }), [], ME).set["linear.ask"]).toBe("canceled")
  const done = lookAt(w(), looked({ state: DONE, history: [h("e1", 1, { fromState: STARTED, toState: DONE })] }), [], ME)
  expect(done.events[0]!.text.split("\n")[0]).toBe("ENG-1 is done in Linear (by sam): Done here?")
  expect(done.set["linear.ask"]).toBe("done")
  const moved = lookAt(w(), looked({ history: [h("e1", 1, { toState: STARTED })] }), [], ME)
  expect(moved.events).toEqual([{ key: "linear:31:history:e1:state:st-started", text: "ENG-1 moved to In Progress in Linear (by sam)" }])
  expect(moved.set).toEqual({ "linear.at": at(1) })
})

test("reassigned from Jacob to someone else is asked; to him, or unassigned, isn't", () => {
  const away = lookAt(w(), looked({ assignee: SAM, history: [h("e1", 1, { fromAssignee: JACOB, toAssignee: SAM })] }), [], ME)
  expect(away.events[0]).toMatchObject({ key: "linear:31:history:e1:assignee:u-sam", text: expect.stringMatching(/^ENG-1 is now sam's in Linear \(by sam\): carry on\?/) })
  expect(away.set["linear.ask"]).toBe("reassigned")
  const mine = lookAt(w(), looked({ history: [h("e1", 1, { fromAssignee: SAM, toAssignee: JACOB })] }), [], ME)
  expect(mine.events[0]!.text).toBe("ENG-1 is yours in Linear (by sam)")
  expect(mine.set["linear.ask"]).toBeUndefined()
  const none = lookAt(w(), looked({ assignee: null, history: [h("e1", 1, { fromAssignee: JACOB })] }), [], ME)
  expect(none.events).toEqual([{ key: "linear:31:history:e1:assignee:none", text: "ENG-1 is unassigned in Linear (by sam)" }])
  expect(none.set["linear.ask"]).toBeUndefined()
})

test("a question Linear no longer says isn't asked, and an open one is withdrawn with why", () => {
  // Canceled, then reopened, both since the last look: two events, no question.
  const r = lookAt(w(), looked({ history: [h("e2", 2, { fromState: CANCELED, toState: STARTED }), h("e1", 1, { fromState: STARTED, toState: CANCELED })] }), [], ME)
  expect(r.events.map((e) => e.text)).toEqual(["ENG-1 moved to Canceled in Linear (by sam)", "ENG-1 moved to In Progress in Linear (by sam)"])
  expect(r.set).toEqual({ "linear.at": at(2) })

  const open = { kind: "canceled" as const, at: at(1) }
  const back = lookAt(w({ linearAt: at(1), ask: open }), looked({ history: [h("e2", 2, { fromState: CANCELED, toState: STARTED })] }), [], ME)
  expect(back.events.at(-1)).toEqual({ key: `linear:31:withdrawn:canceled:${at(1)}`, text: "ENG-1 isn't canceled in Linear any more (In Progress): question withdrawn" })
  expect(back.unset).toEqual(["linear.ask", "linear.ask.at"])
  // Still canceled: it stays.
  expect(lookAt(w({ ask: open }), looked({ state: CANCELED }), [], ME)).toEqual({ events: [], set: {}, unset: [] })
  // Reassigned, then back to him.
  const yours = lookAt(w({ ask: { kind: "reassigned", at: at(1) } }), looked({ assignee: JACOB }), [], ME)
  expect(yours.events).toEqual([{ key: `linear:31:withdrawn:reassigned:${at(1)}`, text: "ENG-1 is yours again in Linear: question withdrawn" }])
  // Done, then reopened.
  expect(lookAt(w({ ask: { kind: "done", at: at(1) } }), looked(), [], ME).unset).toEqual(["linear.ask", "linear.ask.at"])
})

test("the description is keyed by its text, so a title change in the same entry doesn't post it again", () => {
  const entry = h("e1", 1, { updatedDescription: true })
  const first = lookAt(w(), looked({ description: "New words", history: [entry] }), [], ME)
  expect(first.events).toEqual([{ key: `linear:31:history:e1:description:${shortHash("New words")}`, text: "ENG-1's description changed in Linear (by sam)\n\nNew words" }])
  const grown = lookAt(w({ linearAt: at(1) }), looked({ description: "New words", history: [{ ...entry, updatedAt: at(3), fromTitle: "Issue 1", toTitle: "Better" }] }), [], ME)
  expect(grown.events.map((e) => e.key)).toEqual([`linear:31:history:e1:title:${shortHash("Better")}`, first.events[0]!.key])
  // Changed again in the entry: a key of its own.
  const changed = lookAt(w({ linearAt: at(3) }), looked({ description: "Newer", history: [{ ...entry, updatedAt: at(4) }] }), [], ME)
  expect(changed.events[0]!.key).toBe(`linear:31:history:e1:description:${shortHash("Newer")}`)
})

test("a team move is an event and linear= follows; the title here isn't rewritten", () => {
  const web = { id: "team-web", key: "WEB", name: "Web" }
  const eng = { id: "team-eng", key: "ENG", name: "Engineering" }
  const r = lookAt(w(), looked({ identifier: "WEB-77", history: [h("e1", 1, { fromTeam: eng, toTeam: web })] }), [], ME)
  expect(r.events).toEqual([{ key: `linear:31:history:e1:team:${shortHash("team-web")}`, text: "WEB-77 moved to the team Web in Linear (by sam)\n\nIt is WEB-77 now, not ENG-1." }])
  expect(r.set).toEqual({ linear: "WEB-77", "linear.at": at(1) })
  const renamed = lookAt(w(), looked({ history: [h("e1", 1, { fromTitle: "Issue 1", toTitle: "Fix checkout" })] }), [], ME)
  expect(renamed.events[0]!.text).toBe("ENG-1 was renamed in Linear (by sam)\n\nFix checkout\n\nThe title here stays as it is.")
  expect(Object.keys(renamed.set)).toEqual(["linear.at"])
})

test("comments since linear.at are events, oldest first; Jacob's own aren't, but count as read", () => {
  const r = lookAt(w({ linearAt: at(2) }), looked(), [c("c3", 3), c("old", 1), c("mine", 5, JACOB), c("c4", 4), { ...c("other", 6), issueId: "uuid-2" }], ME)
  expect(r.events).toEqual([
    { key: "linear:31:comment:c3", text: "sam commented in Linear\n\ncomment c3" },
    { key: "linear:31:comment:c4", text: "sam commented in Linear\n\ncomment c4" },
  ])
  expect(r.set).toEqual({ "linear.at": at(5) })
  // A long comment is cut to fit the board.
  const long = lookAt(w(), looked(), [{ ...c("big", 1), body: "x".repeat(20_000) }], ME)
  expect(long.events[0]!.text.length).toBeLessThanOrEqual(10_000)
  expect(long.events[0]!.text.endsWith("…")).toBe(true)
})

test("the remembered questions fit one label, the oldest dropped", () => {
  let asked: string[] = []
  for (let n = 1; n <= 40; n++) {
    const r = lookAt(w({ asked, linearAt: at(n - 1) }), looked({ state: CANCELED, history: [h(`e${n}`, n, { toState: CANCELED })] }), [], ME)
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
