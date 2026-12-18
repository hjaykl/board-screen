// An agent is told when what its issue waits on lands (DEV-18133): by the issue's needs (label
// needs.owed, kept by each look while they're open), however its last turn ended, once, and never over a draft in its input box. How a turn's end says whose move it
// is: test/needs-you.test.ts.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import { Undelivered } from "../src/deliver"
import { needsYou } from "../src/model"
import { Runner } from "../src/runner"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

const MIN = 60_000
const CONFIG = { profiles: { claude: { agent: "claude" } }, reviewer: "reviewer", repos: {}, cwd: tmpdir() }
const start = Date.now()
const iso = (ms: number) => new Date(start + ms).toISOString()
const REST = " If you're waiting for Jacob's answer or go on something, that still stands: leave it, and end by asking him again."
const TOLD = `DEV-8 landed: rebase onto your base branch if you need it, then carry on.${REST}`
const draft = () => new Undelivered("something stayed typed in the agent's prompt for 10 minutes, so it was never pasted")
const settle = () => Bun.sleep(5)

/** DEV-7, In Progress and needing DEV-8 (and `more`), its agent idle for a minute in block:a. */
function waiting(labels: Labels, o: { deliver?: (n: number) => Promise<void>; more?: string[]; reply?: string } = {}) {
  const store = new FakeStore([
    task("7", { status: "progress", agent: "claude", "rex.block": "block:a", ...labels }, { task: { needs: ["8", ...(o.more ?? [])] } }),
    task("8", { status: "progress" }),
    ...(o.more ?? []).map((id) => task(id, { status: "progress" })),
  ])
  const sent: string[] = []
  let tries = 0
  const row: AgentRow = { block_id: "block:a", session_id: "s", state: "done", since: iso(-MIN), agent: "claude" }
  const runner = () =>
    new Runner(store, CONFIG, mkdtempSync(join(tmpdir(), "need-landed-")), undefined, {
      answer: async () => o.reply ?? "",
      prompts: () => null,
      deliver: async (_row, text) => {
        await o.deliver?.(++tries)
        sent.push(text)
      },
      waits: [],
    })
  let r = runner()
  const look = async (now = start) => (await r.look([row], now), await settle())
  const land = async (id: string, at = 0) => {
    store.relabel(id, { status: "done", "done.at": iso(at) })
    await store.completeTask(id)
  }
  return { store, sent, row, look, land, restart: () => (r = runner()), idle: () => r.idle(), tries: () => tries }
}

// DEV-18001: its agent said "Waiting on DEV-17906" in answer to a message of Jacob's, so the turn was
// his to read, and when DEV-17906 landed nothing told it.
test("an agent whose answer to Jacob said it waits is told when that lands, and its answer stays his until then", async () => {
  const c = waiting({ "turn.at": iso(-2 * MIN), "turn.jacob": iso(-2 * MIN) }, { reply: "Committed.\n\nWaiting on DEV-8." })
  await c.look()
  expect(c.store.labels("7")).toMatchObject({ waiting: "you", "needs.owed": "8" })
  expect(needsYou(c.store.issues()).map((n) => n.kind)).toEqual(["reply"])
  expect(c.sent).toEqual([])
  await c.land("8", MIN)
  await c.look()
  expect(c.sent).toEqual([TOLD])
  expect(c.store.labels("7")["turn.at"]).toBeString()
  expect(c.store.labels("7").waiting).toBeUndefined()
  expect(c.store.labels("7")["needs.owed"]).toBeUndefined()
  expect(c.store.posted.at(-1)!.text).toBe("DEV-8 landed: claude was told to carry on.")
})

// Review 1: the reply needn't name it, and one that waits for Jacob's go stays his.
test("a need that lands while a turn runs is told once that ends, whatever its reply says and whoever opened it", async () => {
  for (const reply of ["Prep is done. I'll hand off once the parking work is on main.", "Yes: rebased now that DEV-8 is in. Plan below; I'll wait for your go before the schema change."])
    for (const jacob of [{}, { "turn.jacob": iso(-2 * MIN) }] as Labels[]) {
      const c = waiting({ "turn.at": iso(-2 * MIN), ...jacob }, { reply })
      c.row.state = "working"
      await c.look()
      await c.land("8")
      await c.look()
      expect(c.sent).toEqual([])
      c.row.state = "done"
      await c.look() // the turn ends
      await c.look()
      if (jacob["turn.jacob"]) expect(c.store.labelled.some((w) => w.id === "7" && w.set.waiting === "you")).toBe(true)
      expect(c.sent).toEqual([TOLD])
      // The turn the message opened ends: Jacob's again, and not told twice.
      c.row.since = new Date(Date.now() + MIN).toISOString()
      await c.look()
      await c.look()
      expect(needsYou(c.store.issues()).map((n) => n.kind)).toEqual(["reply"])
      expect(c.sent).toHaveLength(1)
    }
})

test("an agent whose last turn answered the lead, with no word of waiting, is told", async () => {
  const c = waiting({})
  await c.look()
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([TOLD])
})

test("it's told once every need has landed, of all that landed, and only once, a restart included", async () => {
  const c = waiting({}, { more: ["9"], reply: "Rebased." })
  await c.look()
  expect(c.store.labels("7")["needs.owed"]).toBe("8 9")
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([])
  c.restart()
  await c.land("9") // with no runner looking
  await c.look()
  expect(c.sent).toEqual([`DEV-8 and DEV-9 landed: rebase onto your base branch if you need them, then carry on.${REST}`])
  c.row.since = new Date(Date.now() + MIN).toISOString()
  await c.look()
  expect(c.store.labels("7")).toMatchObject({ waiting: "you" })
  c.restart()
  await c.look()
  expect(c.sent).toHaveLength(1)
})

test("a need that had landed before its agent had it isn't news", async () => {
  const c = waiting({})
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([])
})

// Review 1: DEV-18001's later reply asked Jacob to start the issue it waited on; he may just do that.
test("a question to Jacob doesn't keep a landing from its agent, which is told it's no answer of his", async () => {
  const c = waiting({ "turn.at": iso(-2 * MIN) }, { reply: "Waiting on DEV-8.\n\nJacob: which name do you want?" })
  await c.look()
  expect(c.store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([TOLD])
  c.row.since = new Date(Date.now() + MIN).toISOString()
  await c.look()
  expect(needsYou(c.store.issues()).map((n) => n.kind)).toEqual(["reply"]) // his again
})

test("a message of Jacob's that didn't arrive comes first, and the landing is told after it", async () => {
  const c = waiting({ waiting: "you", "waiting.at": iso(-MIN), undelivered: "unpasted" })
  await c.look()
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([])
  c.store.relabel("7", { undelivered: undefined })
  await c.look()
  expect(c.sent).toEqual([TOLD])
})

test("the board down as it's told: told once, and the label goes when the board is back", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" })
  await c.look()
  await c.land("8")
  const label = c.store.label.bind(c.store)
  c.store.label = async () => { throw new Error("fetch failed") }
  await c.look()
  expect(c.sent).toEqual([TOLD])
  expect(c.store.labels("7")["needs.owed"]).toBe("8")
  c.store.label = label
  await c.look()
  expect(c.sent).toHaveLength(1)
  await c.look(Date.now() + 11_000)
  expect(c.store.labels("7")["needs.owed"]).toBeUndefined()
  expect(c.sent).toHaveLength(1)
})

test("a permission prompt in its tab is never pasted into", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" })
  c.row.state = "blocked"
  await c.land("8")
  await c.look()
  expect(c.tries()).toBe(0)
})

test("a draft in its input box: the message waits, the row says so after 5 minutes, and it goes once the draft clears", async () => {
  const gate = Promise.withResolvers<void>()
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" }, { deliver: () => gate.promise })
  await c.land("8")
  for (let m = 0; m <= 5; m++) await c.look(start + m * MIN) // a minute at a time: a longer gap is a sleep
  expect(c.store.labels("7").stuck).toBeUndefined()
  await c.look(start + 5 * MIN + 1000)
  expect(c.store.labels("7")).toMatchObject({ stuck: "blocked", "stuck.msg": "a draft is in its input box (DEV-8 landed)", waiting: "needs" })
  expect(needsYou(c.store.issues()).map((n) => n.kind)).toEqual(["stuck"])
  expect(c.tries()).toBe(1)
  gate.resolve()
  await settle()
  await c.look(start + 5 * MIN + 2000)
  expect(c.sent).toEqual([TOLD])
  expect(c.store.labels("7").stuck).toBeUndefined()
})

test("a draft that outlasts a try isn't given up on: nothing in flight between tries, the row still says so", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" }, { deliver: async (n) => { if (n === 1) throw draft() } })
  await c.land("8")
  await c.look()
  expect(c.tries()).toBe(1)
  expect(c.idle()).toBe(true) // a new version can take over here: the labels say it's still owed
  expect(c.store.posted).toEqual([])
  expect(c.store.labels("7").waiting).toBe("needs")
  await c.look()
  expect(c.tries()).toBe(1) // not at once
  await c.look(Date.now() + 11_000)
  expect(c.sent).toEqual([TOLD])
})

test("a turn that opened while a draft held the message back doesn't lose it", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" }, { deliver: async (n) => { if (n === 1) throw draft() } })
  await c.land("8")
  await c.look()
  const at = new Date().toISOString()
  c.store.relabel("7", { "turn.at": at, "turn.jacob": at, waiting: undefined, "waiting.at": undefined })
  c.row.state = "working"
  await c.look(Date.now() + 11_000)
  expect(c.tries()).toBe(1) // told once the turn is over
  c.row.state = "done"
  c.row.since = new Date(Date.now() + MIN).toISOString()
  await c.look(Date.now() + 11_000)
  await c.look(Date.now() + 11_000)
  expect(c.sent).toEqual([TOLD])
})

test("moved out of In Progress while a draft held it back, it's told nothing", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN), "needs.owed": "8" }, { deliver: async () => { throw draft() } })
  await c.land("8")
  await c.look()
  c.store.relabel("7", { status: "backlog" })
  await c.look(Date.now() + 11_000)
  expect(c.tries()).toBe(1)
  expect(c.store.labels("7")["needs.owed"]).toBeUndefined()
})
