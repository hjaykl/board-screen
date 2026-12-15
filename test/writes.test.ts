// What a failed write means (src/writes.ts, DEV-10484): which are for good, trying again, taking a label
// back, and what the runner does when one of its own fails.
import {
  expect,
  test,
} from "bun:test"
import { BoardError } from "@vercel/board"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import {
  enqueue,
  readStatus,
} from "../src/requests"
import {
  Runner,
  type RunnerDeps,
} from "../src/runner"
import {
  forGood,
  persist,
  whyOf,
  WriteError,
} from "../src/writes"
import {
  FakeStore,
  message,
  project,
  task,
} from "./fakes"

const CONFIG = { profiles: { claude: { agent: "claude" } }, reviewer: "reviewer", repos: {}, cwd: tmpdir() }
const temp = () => mkdtempSync(join(tmpdir(), "writes-"))
const refused = (status: number, code = "x", origin: "board" | "handle" = "board") => new WriteError("couldn't label #1", new BoardError(code, "no", status, { origin }))

test("only the board refusing the write itself is for good", () => {
  for (const s of [400, 403, 404, 413]) expect([s, forGood(refused(s))]).toEqual([s, true])
  for (const s of [0, 401, 408, 409, 429, 500, 502, 503]) expect([s, forGood(refused(s))]).toEqual([s, false])
  expect(forGood(refused(409, "duplicate_id"))).toBe(true)
  expect(forGood(refused(403, "no_access", "handle"))).toBe(false) // it never got to the board
  expect(forGood(new Error("rex: timeout"))).toBe(false)
  expect([refused(400).message, whyOf(refused(400)), whyOf(new Error("plain"))]).toEqual(["couldn't label #1: no", "no", "plain"])
})

test("persist tries again what could work later, and stops at once at what can't", async () => {
  const tries = async (errors: Error[], waits = [0, 0]) => {
    let n = 0
    const r = await persist(async () => {
      const err = errors[n++]
      if (err) throw err
      return "took it"
    }, waits).catch((e) => e.message)
    return [r, n]
  }
  expect(await tries([refused(502), refused(502)])).toEqual(["took it", 3])
  expect(await tries([refused(502), refused(502), refused(502)])).toEqual(["couldn't label #1: no", 3])
  expect(await tries([refused(400)])).toEqual(["couldn't label #1: no", 1])
})

// ---- a label that's refused, with others to the same issue under way

/** DEV-1 In Progress, on a board that answers label writes only when told: `answer[n]` settles the nth. */
function slow() {
  const store = new FakeStore([task("1", { status: "progress" })])
  const answer: { take(): void; refuse(): void }[] = []
  store.board.label = () => {
    const p = Promise.withResolvers<{ ok: true }>()
    answer.push({ take: () => p.resolve({ ok: true }), refuse: () => p.reject(new BoardError("forbidden", "no", 403, { origin: "board" })) })
    return p.promise
  }
  const label = (status: string) => store.label("1", { status }).catch(() => {})
  return { store, answer, label, status: () => store.labelOf("1", "status") } // as the store shows it: this board never changes
}

test("two writes of one label: each refusal takes back only its own", async () => {
  for (const [first, second, left] of [
    ["take", "refuse", "review"],
    ["refuse", "take", "done"],
    ["refuse", "refuse", "progress"],
  ] as const)
    for (const order of [[0, 1], [1, 0]]) {
      const w = slow()
      const jobs = [w.label("review"), w.label("done")]
      expect(w.status()).toBe("done")
      for (const n of order) {
        w.answer[n]![n === 0 ? first : second]()
        await jobs[n]
      }
      expect([first, second, order, w.status()]).toEqual([first, second, order, left])
    }
})

test("a refused write leaves alone what a later write of the same value put on the board", async () => {
  const w = slow()
  const jobs = [w.label("done"), w.label("done")]
  w.answer[1]!.take()
  await jobs[1]
  w.answer[0]!.refuse()
  await jobs[0]
  expect(w.status()).toBe("done")
})

test("a refusal after the board's own newer view arrived takes nothing back", async () => {
  const w = slow()
  const job = w.label("review")
  w.store.relabel("1", { status: "done" }) // the feed's, meanwhile
  w.answer[0]!.refuse()
  await job
  expect(w.status()).toBe("done")
})

// ---- the runner

function runner(store: FakeStore, deps: Partial<RunnerDeps> = {}) {
  const dir = temp()
  const closed: string[] = []
  const spawned: string[] = []
  const r = new Runner(store, CONFIG, dir, join(dir, "wt"), {
    listAgents: async () => [],
    spawn: async (o) => (spawned.push(o.label), { block_id: "block:new", session_id: "s" }),
    closeTab: async (b) => (closed.push(b), true),
    waits: [],
    ...deps,
  })
  return { r, dir, closed, spawned, error: () => readStatus(dir)?.error }
}
const TODO = { status: "todo", agent: "claude" }

test("an agent whose tab opened but whose issue can't be labelled is closed again, and not started every look", async () => {
  for (const status of [403, 502]) {
    const store = new FakeStore([task("1", TODO)])
    store.board.refuse("label", "no", status)
    const w = runner(store)
    for (let i = 0; i < 3; i++) {
      await w.r.tick()
      await w.r.started()
    }
    expect([w.spawned, w.closed]).toEqual([["DEV-1"], ["block:new"]])
    expect(store.labels("1")).toEqual(TODO)
    // Once anything about the issue changes (Jacob assigns it again), it starts.
    store.board.refuse("label", null)
    store.relabel("1", { agent: "claude" })
    await w.r.tick()
    await w.r.started()
    expect(store.labels("1")).toMatchObject({ status: "progress", "rex.block": "block:new" })
  }
})

test("a label could be taken a moment later: the step tries again and carries on", async () => {
  const store = new FakeStore([task("1", TODO)])
  const label = store.board.label.bind(store.board)
  let n = 0
  store.board.label = async (...a) => {
    if (n++ === 0) throw new BoardError("unreachable", "no answer", 502, { origin: "board" })
    return label(...a)
  }
  const w = runner(store, { waits: [0] })
  await w.r.tick()
  await w.r.started()
  expect(w.closed).toEqual([])
  expect(store.labels("1")["rex.block"]).toBe("block:new")
})

test("a request the board will never take is said in its issue's thread, and not kept", async () => {
  const store = new FakeStore([task("1", { status: "review", review: "you" })])
  store.board.refuse("label", "no such label")
  const w = runner(store)
  enqueue({ kind: "approve", issue: "1", repo: tmpdir() }, w.dir)
  await w.r.tick()
  await w.r.tick()
  expect(store.posted.map((p) => [p.text, p.labels?.kind])).toEqual([["Couldn't approve DEV-1: the board refused it (no such label). It isn't tried again.", "refused"]])
  expect(store.labels("1")).toEqual({ status: "review", review: "you" }) // not left as if it were landing
  expect(w.r.idle()).toBe(true)
})

test("what Jacob wrote while an agent came back waits for a look that can label it", async () => {
  // Its tab closed; resurrected, it comes back in block:a, and Jacob writes while it does.
  const store = new FakeStore([task("1", { status: "progress", agent: "claude", "rex.block": "block:old", resume: JSON.stringify(["claude", "--resume", "c1"]), "sent.upto": "2" })])
  const row: AgentRow = { block_id: "block:a", session_id: "s", state: "idle", agent: "claude" }
  const sent: string[] = []
  const w = runner(store, { listAgents: async () => [row], resume: async () => ({ block_id: "block:a", session_id: "s" }), foreground: async () => null, deliver: async (_r, text) => void sent.push(text) })
  await w.r.handle({ kind: "resurrect", issue: "1", repo: tmpdir() })
  await w.r.started()
  store.put(message("3", "1", "also this"))
  store.board.refuse("label", "no answer", 502)
  await w.r.tick()
  expect(w.error()).toBe("couldn't send DEV-1's agent what you wrote while it came back: no answer")
  expect(sent).toEqual([])
  store.board.refuse("label", null)
  await w.r.tick()
  await w.r.delivered()
  expect(sent).toEqual(["also this"])
})

test("a look passes over the board as often for many issues as for few (DEV-10154)", async () => {
  const passes = async (n: number) => {
    const store = new FakeStore([
      project("1", "screen"),
      ...Array.from({ length: n }, (_, k) => task(String(k + 2), { status: "progress", agent: "claude", "rex.block": `block:${k}`, "turn.at": new Date().toISOString(), ...(k ? { parent: "2" } : { project: "screen" }) })),
    ])
    const rows = Array.from({ length: n }, (_, k): AgentRow => ({ block_id: `block:${k}`, session_id: "s", state: "working", agent: "claude" }))
    const w = runner(store, { listAgents: async () => rows })
    const roots = store["roots"] // what a look walks: the store's own copy
    const values = roots.values.bind(roots)
    let walks = 0
    roots.values = () => (walks++, values())
    await w.r.tick()
    expect(w.error()).toBeNull()
    return walks
  }
  expect(await passes(200)).toBe(await passes(5))
})

test("a landing that waited for the worker's turn and is refused for its repo is said once, and the turn closes", async () => {
  const store = new FakeStore([task("1", { status: "review", review: "handoff", "review.by": "agent", agent: "claude", repo: "nope", branch: "issue-1", "rex.block": "block:a", "turn.at": "2026-12-01T10:00:00.000Z" })])
  const w = runner(store, { answer: async () => "done" })
  for (let i = 0; i < 3; i++) {
    await w.r.tick()
    await Bun.sleep(5)
  }
  expect(store.posted.filter((p) => p.labels?.kind === "repo-missing")).toHaveLength(1)
  expect(store.labels("1")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.labels("1")["turn.at"]).toBeUndefined()
  expect(store.labels("1")["review.by"]).toBeUndefined()
})
