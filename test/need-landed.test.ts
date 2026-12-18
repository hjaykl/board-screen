// An agent is told when what its issue waits on lands (DEV-18133): by the issue's needs, however its
// last turn ended, once, and never over a draft in its input box. How a turn's end says whose move it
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
const TOLD = "DEV-8 landed: rebase onto your base branch if you need it, then carry on."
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
  expect(c.store.labels("7")).toMatchObject({ waiting: "you", asked: "no" })
  expect(needsYou(c.store.issues()).map((n) => n.kind)).toEqual(["reply"])
  expect(c.sent).toEqual([])
  await c.land("8", MIN)
  await c.look()
  expect(c.sent).toEqual([TOLD])
  expect(c.store.labels("7")["turn.at"]).toBeString()
  expect(c.store.labels("7").waiting).toBeUndefined()
  expect(c.store.posted.at(-1)!.text).toBe("DEV-8 landed: claude was told to carry on.")
})

test("a need that lands during the turn that answers Jacob, waiting on it, is told too", async () => {
  const c = waiting({ "turn.at": iso(-2 * MIN), "turn.jacob": iso(-2 * MIN) }, { reply: "Waiting on DEV-8." })
  await c.land("8", -1.5 * MIN)
  await c.look()
  await c.look()
  expect(c.sent).toEqual([TOLD])
})

test("an agent whose last turn answered the lead, with no word of waiting, is told", async () => {
  const c = waiting({})
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([TOLD])
})

test("it's told once every need has landed, of all that landed, and only once, a restart included", async () => {
  const c = waiting({ waiting: "you", "waiting.at": iso(-MIN), asked: "no" }, { more: ["9"], reply: "Rebased." })
  await c.land("8")
  await c.look()
  expect(c.sent).toEqual([])
  await c.land("9")
  await c.look()
  expect(c.sent).toEqual(["DEV-8 and DEV-9 landed: rebase onto your base branch if you need them, then carry on."])
  // Its turn ends, without a hand-off: that's not news again, for this runner or the next.
  c.row.since = new Date(Date.now() + MIN).toISOString()
  await c.look(start + 2 * MIN)
  expect(c.store.labels("7")).toMatchObject({ waiting: "you" })
  await c.look(start + 2 * MIN)
  c.restart()
  await c.look(start + 2 * MIN)
  expect(c.sent).toHaveLength(1)
})

test("what landed before its agent last stopped isn't news", async () => {
  const c = waiting({})
  await c.land("8", -2 * MIN)
  await c.look()
  expect(c.sent).toEqual([])
})

test("a question Jacob hasn't answered, or a message of his that didn't arrive, stays in Needs you", async () => {
  for (const labels of [{ asked: "yes" }, { asked: "no", undelivered: "unpasted" }] as Labels[]) {
    const c = waiting({ waiting: "you", "waiting.at": iso(-MIN), ...labels })
    await c.land("8")
    await c.look()
    expect(c.sent).toEqual([])
    expect(c.store.labels("7").waiting).toBe("you")
  }
})

test("a last paragraph to Jacob with no question mark counts as asking him", async () => {
  const c = waiting({ "turn.at": iso(-2 * MIN) }, { reply: "Waiting on DEV-8.\n\nJacob: the remote needs your token." })
  await c.look()
  expect(c.store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
  await c.land("8", MIN)
  await c.look()
  expect(c.sent).toEqual([])
})

test("a permission prompt in its tab is never pasted into", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN) })
  c.row.state = "blocked"
  await c.land("8")
  await c.look()
  expect(c.tries()).toBe(0)
})

test("a draft in its input box: the message waits, the row says so after 5 minutes, and it goes once the draft clears", async () => {
  const gate = Promise.withResolvers<void>()
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN) }, { deliver: () => gate.promise })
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
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN) }, { deliver: async (n) => { if (n === 1) throw draft() } })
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
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN) }, { deliver: async (n) => { if (n === 1) throw draft() } })
  await c.land("8")
  await c.look()
  const at = new Date().toISOString()
  c.store.relabel("7", { "turn.at": at, "turn.jacob": at, waiting: undefined, "waiting.at": undefined })
  c.row.state = "working"
  await c.look(Date.now() + 11_000)
  expect(c.sent).toEqual([TOLD])
  expect(c.store.labels("7")["turn.at"]).toBe(at) // still Jacob's
})

test("moved out of In Progress while a draft held it back, it's told nothing", async () => {
  const c = waiting({ waiting: "needs", "waiting.at": iso(-MIN) }, { deliver: async () => { throw draft() } })
  await c.land("8")
  await c.look()
  c.store.relabel("7", { status: "backlog" })
  await c.look(Date.now() + 11_000)
  expect(c.tries()).toBe(1)
})
