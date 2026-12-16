// The look in Linear (DEV-13125, src/runner/linear.ts) end to end, over the fake board and a fake Linear,
// driven by runner.look(rows, now): a look in Linear starts when one is due, and runner.linearLooked()
// waits for it. A restart between an event and `linear.at`, a no not asked again, a withdrawn question, a
// grouped entry that grows, more than 50 imports, a missing one, a follow-up's own keys, Linear
// unreachable.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Actions,
  type Eyes,
} from "../src/actions"
import { readStatus } from "../src/requests"
import { Runner } from "../src/runner"
import { LINEAR_EVERY } from "../src/runner/linear"
import { Watcher } from "../src/watch"
import {
  at,
  CANCELED,
  DONE,
  type FakeHistory,
  fakeIssue,
  FakeLinearApi,
  JACOB,
  SAM,
  STARTED,
  uuid,
} from "./fake-linear"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

// The clock when the file loads: only times from it matter, and tick() (the heartbeat) reads the clock.
const T = Date.now()

/** A board issue imported from Linear issue `n`, read up to `linearAt`. */
const imported = (id: string, n: number, more: Labels = {}, o: Parameters<typeof task>[2] = {}) => task(id, { status: "backlog", linear: `ENG-${n}`, "linear.id": uuid(n), "linear.at": at(0), ...more }, o)

function world(views: ReturnType<typeof task>[], o: { linearOn?: boolean } = {}) {
  process.env.BOARD_SCREEN_STATE = mkdtempSync(join(tmpdir(), "linear-runner-"))
  const store = new FakeStore(views, { nextId: 1000 })
  const api = new FakeLinearApi()
  const linear = api.linear()
  const config = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), ...(o.linearOn === false ? {} : { linear: { teams: {}, projects: {} } }) }
  const r = new Runner(store, config, process.env.BOARD_SCREEN_STATE, join(process.env.BOARD_SCREEN_STATE, "wt"), { listAgents: async () => [], waits: [], dotfiles: async () => [], linear })
  let now = T
  /** One look of the runner, then the look in Linear it started; the next is due 5 minutes on. */
  const look = async () => {
    await r.look([], now)
    await r.linearLooked()
    now += LINEAR_EVERY
  }
  /** The events in the issue's thread, by key. */
  const events = (id: string) => store.posted.filter((p) => p.id === id && p.labels?.kind === "linear")
  const watcher = new Watcher(store)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const actions = new Actions(store, eyes)
  return { store, api, r, look, events, actions, said, later: (ms: number) => (now += ms) }
}

const entry = (id: string, n: number, more: Partial<FakeHistory> = {}): FakeHistory => ({ id, createdAt: at(n), updatedAt: at(n), actor: SAM, ...more })

test("a comment and a cancellation come in as events; the cancellation asks, once a 5 minutes look", async () => {
  const w = world([imported("31", 1)])
  w.api.issues.push(fakeIssue(1, { state: CANCELED, assignee: JACOB, history: [entry("e1", 5, { fromState: STARTED, toState: CANCELED })] }))
  w.api.comments.push({ id: "c1", issueId: uuid(1), body: "Not needed", createdAt: at(6), user: SAM }, { id: "c2", issueId: uuid(1), body: "Agreed", createdAt: at(7), user: JACOB })
  await w.look()
  expect(w.events("31").map((e) => [e.key, e.text.split("\n")[0]])).toEqual([
    ["linear:31:history:e1:state:st-canceled", "ENG-1 was canceled in Linear (by sam): cancel DEV-31?"],
    ["linear:31:comment:c1", "sam commented in Linear"],
  ])
  expect(w.store.labels("31")).toMatchObject({ "linear.ask": "canceled", "linear.ask.at": at(5), "linear.at": at(7) })
  expect(w.store.issue("31").linearAsk).toEqual({ kind: "canceled", at: at(5) })
  // Not for 5 minutes: a look a minute later doesn't ask Linear.
  const calls = w.api.calls.length
  await w.r.look([], T + 60_000)
  await w.r.linearLooked()
  expect(w.api.calls.length).toBe(calls)
})

test("a restart between the event and linear.at asks again, and posts nothing twice", async () => {
  const w = world([imported("31", 1)])
  w.api.issues.push(fakeIssue(1, { state: CANCELED, assignee: JACOB, history: [entry("e1", 5, { toState: CANCELED })] }))
  w.store.board.refuse("label", "no answer", 502)
  await w.look()
  expect(w.events("31").length).toBe(1)
  expect(w.store.labels("31")["linear.at"]).toBe(at(0)) // nothing moved
  expect(w.r.lastError).toMatch(/couldn't bring DEV-31's changes from Linear/)
  w.store.board.refuse("label", null)
  await w.look()
  expect(w.events("31").length).toBe(1)
  expect(w.store.labels("31")).toMatchObject({ "linear.ask": "canceled", "linear.at": at(5) })
})

test("an entry made between the look's two reads isn't passed over by a later comment (DEV-14179)", async () => {
  const w = world([imported("31", 1)])
  w.api.issues.push(fakeIssue(1))
  w.api.clock = () => at(10) // Linear's clock as the histories are read
  // Between the histories and the comments: a rename at at(11), then a comment at at(12).
  w.api.fail = (c) => {
    if (c.name === "LinearComments" && !w.api.comments.length) {
      w.api.issues[0]!.history = [entry("e1", 11, { toTitle: "Renamed" })]
      w.api.comments.push({ id: "c1", issueId: uuid(1), body: "After", createdAt: at(12), user: SAM })
    }
    return undefined
  }
  await w.look()
  expect(w.events("31").map((e) => e.key)).toEqual(["linear:31:comment:c1"])
  expect(w.store.labels("31")["linear.at"]).toBe(new Date(Date.parse(at(10)) - 60_000).toISOString())
  w.api.clock = () => at(20)
  await w.look()
  expect(w.events("31").map((e) => e.key)).toEqual(["linear:31:comment:c1", expect.stringMatching(/^linear:31:history:e1:title:/)])
  expect(w.store.labels("31")["linear.at"]).toBe(at(12))
})

test("a no isn't asked again, even when its history entry grows; a yes cancels with the reason", async () => {
  const w = world([imported("31", 1), imported("32", 2)])
  const e1: FakeHistory = entry("e1", 5, { fromState: STARTED, toState: CANCELED })
  const e2: FakeHistory = entry("e2", 5, { fromState: STARTED, toState: CANCELED })
  w.api.issues.push(fakeIssue(1, { state: CANCELED, assignee: JACOB, history: [e1] }), fakeIssue(2, { state: CANCELED, assignee: JACOB, history: [e2] }))
  await w.look()
  expect(await w.actions.answerLinear(w.store.issue("31"), false, "/nowhere")).toEqual({ text: "DEV-31 stays as it is" })
  expect(w.store.issue("31").linearAsk).toBeNull()
  expect(await w.actions.answerLinear(w.store.issue("32"), true, "/nowhere")).toEqual({ text: "canceled DEV-32" })
  expect(w.store.board.wrote("cancel")).toEqual([{ id: "32", reason: "canceled in Linear (ENG-2)" }])

  // The answered entry grows: a title change in it gives it a newer updatedAt.
  Object.assign(e1, { updatedAt: at(9), fromTitle: "Issue 1", toTitle: "Issue one" })
  await w.look()
  expect(w.events("31").map((e) => e.text.split("\n")[0])).toEqual(["ENG-1 was canceled in Linear (by sam): cancel DEV-31?", "ENG-1 was renamed in Linear (by sam)"])
  expect(w.store.issue("31").linearAsk).toBeNull()
  expect(w.store.labels("31")["linear.at"]).toBe(at(9))
  expect(w.api.calls.filter((c) => c.name === "LinearLook").at(-1)!.variables.ids).toEqual([uuid(1)]) // DEV-32 is canceled: not followed
})

test("a question Linear no longer says is withdrawn with why; done asks; reassigned asks", async () => {
  const w = world([imported("31", 1), imported("32", 2, { status: "progress" }), imported("33", 3)])
  const one = fakeIssue(1, { state: CANCELED, assignee: JACOB, history: [entry("e1", 5, { toState: CANCELED })] })
  w.api.issues.push(one, fakeIssue(2, { state: DONE, assignee: JACOB, history: [entry("e2", 5, { toState: DONE })] }), fakeIssue(3, { assignee: SAM, history: [entry("e3", 5, { fromAssignee: JACOB, toAssignee: SAM })] }))
  await w.look()
  expect(["31", "32", "33"].map((id) => w.store.issue(id).linearAsk?.kind)).toEqual(["canceled", "done", "reassigned"])

  // Reopened before he answered.
  one.state = STARTED
  one.history!.push(entry("e4", 8, { fromState: CANCELED, toState: STARTED }))
  await w.look()
  expect(w.events("31").map((e) => e.text)).toContain("ENG-1 isn't canceled in Linear any more (In Progress): question withdrawn")
  expect(w.store.issue("31").linearAsk).toBeNull()
  // Withdrawn once: the next look says nothing more.
  const n = w.events("31").length
  await w.look()
  expect(w.events("31").length).toBe(n)

  // A yes to done moves it to Done; a yes to reassigned carries on.
  expect(await w.actions.answerLinear(w.store.issue("32"), true, "/nowhere")).toEqual({ text: "DEV-32 is Done" })
  expect(w.store.labels("32").status).toBe("done")
  expect(w.store.labels("32")["linear.ask"]).toBeUndefined()
  expect(await w.actions.answerLinear(w.store.issue("33"), true, "/nowhere")).toEqual({ text: "DEV-33 carries on" })
})

test("a grouped entry that grows posts each new change once", async () => {
  const w = world([imported("31", 1)])
  const e: FakeHistory = entry("e1", 5, { fromTitle: "Issue 1", toTitle: "First" })
  const one = fakeIssue(1, { assignee: JACOB, history: [e] })
  w.api.issues.push(one)
  await w.look()
  Object.assign(e, { updatedAt: at(6), toTitle: "Second", updatedDescription: true })
  one.description = "Now with detail"
  await w.look()
  Object.assign(e, { updatedAt: at(7), fromState: STARTED, toState: DONE })
  one.state = DONE
  await w.look()
  await w.look() // nothing new
  expect(w.events("31").map((x) => x.text.split("\n")[0])).toEqual(["ENG-1 was renamed in Linear (by sam)", "ENG-1 was renamed in Linear (by sam)", "ENG-1's description changed in Linear (by sam)", "ENG-1 is done in Linear (by sam): Done here?"])
  expect(w.store.labels("31")["linear.at"]).toBe(at(7))
})

test("more than 50 imports and a missing one beside them: each read, the missing one gone", async () => {
  const views = Array.from({ length: 53 }, (_, k) => imported(String(100 + k), 100 + k))
  const w = world([...views, imported("31", 1)])
  for (let k = 0; k < 53; k++) w.api.issues.push(fakeIssue(100 + k, { assignee: JACOB }))
  w.api.comments.push({ id: "late", issueId: uuid(152), body: "hello", createdAt: at(3), user: SAM })
  await w.look()
  expect(w.events("152").map((e) => e.key)).toEqual(["linear:152:comment:late"])
  expect(w.events("31")).toEqual([{ id: "31", text: expect.stringMatching(/^ENG-1 can't be read in Linear any more/), labels: { kind: "linear" }, key: "linear:31:missing" }])
  expect(w.store.labels("31")["linear.gone"]).toBe("yes")
  expect(views.every((v) => w.store.labels(v.id)["linear.gone"] === undefined)).toBe(true)
  // The look skips it after.
  await w.look()
  expect(w.api.calls.filter((c) => c.name === "LinearLook").at(-1)!.variables.ids).not.toContain(uuid(1))
})

test("a follow-up whose closed issue used the same Linear keys gets its own events", async () => {
  const w = world([imported("31", 1, { status: "done" }, { task: { state: "completed" } }), imported("40", 1, { follows: "31" })])
  w.api.issues.push(fakeIssue(1, { assignee: JACOB, history: [entry("e1", 5, { fromTitle: "a", toTitle: "b" })] }))
  w.api.comments.push({ id: "c1", issueId: uuid(1), body: "again", createdAt: at(6), user: SAM })
  await w.look()
  expect(w.events("31")).toEqual([])
  expect(w.events("40").map((e) => e.key)).toEqual([expect.stringMatching(/^linear:40:history:e1:title:/), "linear:40:comment:c1"])
})

test("an import stopped before its comments is finished first, then looked at", async () => {
  const w = world([imported("31", 1, { "linear.at": undefined as unknown as string }, { createdAt: at(10) })])
  w.store.relabel("31", { "linear.at": undefined })
  w.api.issues.push(fakeIssue(1, { assignee: JACOB, updatedAt: at(2) }))
  w.api.comments.push({ id: "c1", issueId: uuid(1), body: "before", createdAt: at(1), user: SAM }, { id: "c2", issueId: uuid(1), body: "after", createdAt: at(20), user: SAM })
  await w.look()
  expect(w.events("31").map((e) => e.key)).toEqual([`linear:31:${uuid(1)}:before`, "linear:31:comment:c2"])
  expect(w.store.labels("31")["linear.at"]).toBe(at(20))
})

test("Linear unreachable is said once and moves nothing; no Linear in the config, no look", async () => {
  const w = world([imported("31", 1)])
  w.api.issues.push(fakeIssue(1, { assignee: JACOB }))
  w.api.fail = () => new Error("socket hang up")
  await w.look()
  // In the heartbeat's linear, never the runner's error: a trial fails a new version on any error.
  expect(w.r.lastError).toBeNull()
  await w.r.tick()
  expect(readStatus(process.env.BOARD_SCREEN_STATE)?.linear).toEqual(["Linear unreachable: socket hang up"])
  const calls = w.api.calls.length
  await w.r.look([], T + 1000) // no retry before the next look is due
  await w.r.linearLooked()
  expect(w.api.calls.length).toBe(calls)
  w.api.fail = () => undefined
  await w.look()
  expect(w.store.labels("31")["linear.at"]).toBe(at(0))
  await w.r.tick()
  expect(readStatus(process.env.BOARD_SCREEN_STATE)?.linear).toEqual([])

  const off = world([imported("31", 1)], { linearOn: false })
  await off.look()
  expect(off.api.calls).toEqual([])
})

test("a key Linear refuses isn't the runner's error: the heartbeat's linear says it", async () => {
  const w = world([imported("31", 1)])
  w.api.fail = () => new Response("no", { status: 401 })
  await w.look()
  expect(w.r.lastError).toBeNull()
})

test("a yes to Done asks first what a move to Done asks; refused, the question stays", async () => {
  const w = world([task("30", { status: "todo" }), imported("31", 1, { status: "progress", "linear.ask": "done", "linear.ask.at": at(5) }, { task: { state: "waiting", needs: ["30"] } })])
  const q = await w.actions.answerLinear(w.store.issue("31"), true, "/nowhere")
  expect(q).toEqual({ question: expect.stringMatching(/still waits on DEV-30.*Done anyway\?$/), drop: ["30"] })
  expect(w.store.issue("31").linearAsk).not.toBeNull()
  expect(await w.actions.answerLinear(w.store.issue("31"), true, "/nowhere", ["30"])).toEqual({ text: "DEV-31 is Done" })
  expect(w.store.issue("31").linearAsk).toBeNull()
  expect(await w.actions.answerLinear(w.store.issue("31"), false, "/nowhere")).toEqual({ refused: "DEV-31 has no question about Linear" })
})

// ---- DEV-14985

test("an answer to a question the look replaced or withdrew while it was asked is refused, and clears nothing", async () => {
  const w = world([imported("31", 1)])
  const one = fakeIssue(1, { assignee: SAM, history: [entry("e1", 5, { fromAssignee: JACOB, toAssignee: SAM })] })
  w.api.issues.push(one)
  await w.look()
  const asked = w.store.issue("31") // as the screen keeps it from enter
  expect(asked.linearAsk?.kind).toBe("reassigned")
  // Canceled while the yes/no is open: the cancellation outranks it and is asked instead.
  one.state = CANCELED
  one.history!.push(entry("e2", 8, { fromState: STARTED, toState: CANCELED }))
  await w.look()
  expect(w.store.issue("31").linearAsk?.kind).toBe("canceled")
  expect(await w.actions.answerLinear(asked, true, "/nowhere")).toEqual({ refused: "DEV-31's question about Linear changed while it was asked: answer the one there now" })
  expect(w.store.issue("31").linearAsk?.kind).toBe("canceled")
  expect(w.store.board.wrote("cancel")).toEqual([])

  // Reopened while it is asked: withdrawn, and the answer to it is refused too.
  const canceled = w.store.issue("31")
  one.state = STARTED
  one.assignee = JACOB
  one.history!.push(entry("e3", 11, { fromState: CANCELED, toState: STARTED, fromAssignee: SAM, toAssignee: JACOB }))
  await w.look()
  expect(w.store.issue("31").linearAsk).toBeNull()
  expect(await w.actions.answerLinear(canceled, true, "/nowhere")).toEqual({ refused: "DEV-31's question about Linear was withdrawn while it was asked" })
  expect(w.store.board.wrote("cancel")).toEqual([])
})
