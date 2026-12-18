// A board that can't be reached (DEV-18137): what counts as one and what is said (src/outage.ts), how
// the runner's looks wait for it (src/runner/outage.ts), and the runner's own process against a board
// that isn't there yet (src/runner-main.ts).

import {
  afterAll,
  describe,
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  board,
  BoardError,
} from "@vercel/board"
import {
  backText,
  downText,
  retryIn,
  SAID_AFTER,
  unreachable,
} from "../src/outage"
import {
  enqueue,
  pending,
  readStatus,
  runnerPid,
  writeStatus,
} from "../src/requests"
import { Runner } from "../src/runner"
import { followBoard } from "../src/runner/outage"
import { serveBoard } from "../src/server/board"
import { Store } from "../src/store"
import {
  DEV,
  FakeStore,
  task,
} from "./fakes"
import { freePort } from "./ports"

const dirs: string[] = []
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "board-outage-"))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

describe("what counts as unreachable", () => {
  test("nobody listening, no such host, no answer in time, a proxy's error or its page", async () => {
    const refused = await fetch("http://127.0.0.1:9/").catch((e) => e)
    expect(unreachable(refused)).toBe(true)
    expect(unreachable(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }))).toBe(true)
    expect(unreachable(new DOMException("timed out", "TimeoutError"))).toBe(true)
    const page = await new Response("<html>").json().catch((e) => e)
    expect(unreachable(page)).toBe(true)
    for (const s of [500, 502, 503, 504, 429]) expect(unreachable(new BoardError("http_error", "no", s))).toBe(true)
  })
  test("a proxy's own 404 or 403 is the board away, not refusing", () => {
    for (const s of [403, 404]) expect(unreachable(new BoardError("http_error", "no", s))).toBe(true)
  })
  test("a refusal and a bug aren't", () => {
    for (const s of [0, 400, 401, 403, 404]) expect(unreachable(new BoardError("no", "no", s))).toBe(false)
    expect(unreachable(new TypeError("undefined is not a function"))).toBe(false)
    expect(unreachable("no")).toBe(false)
  })
})

test("the tries grow to one a minute and stay there", () => {
  expect([0, 1, 2, 3, 4, 5, 5000].map((n) => retryIn(n))).toEqual([2000, 5000, 10_000, 30_000, 60_000, 60_000, 60_000])
})

test("the words name the day, and how long it was", () => {
  const at = new Date(2026, 11, 17, 14, 2).getTime() // a Thursday, local time
  expect(downText(at, "no route")).toBe("board unreachable since Thu 14:02, still trying: no route")
  expect(backText(at, at + 29 * 3_600_000)).toBe("The runner couldn't reach the board from Thu 14:02 to Fri 19:02 (29 h). It carried on when the board answered.")
  expect(backText(at, at + 5 * 60_000)).toContain("(5 min)")
  expect(backText(at, at + 95 * 60_000)).toContain("(1 h 35 min)")
})

const LOG = { channel: "log" }
function runner(store = new FakeStore([task("1")]), { dir = fresh(), log = true } = {}) {
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir, ...(log ? { log: LOG as never } : {}) }, dir, join(dir, "wt"), { boardWaits: [0], listAgents: async () => [], waits: [] })
  const entries: string[] = []
  store.logEntry = async (channel, _day, text, labels, key) => {
    entries.push([channel, labels.entry, labels.author, key, text].join("|"))
    return task("99")
  }
  return { c: r["c"], dir, entries, r, store }
}
const MIN = 60_000
const T = new Date(2026, 11, 17, 14, 2).getTime()

describe("down while it runs", () => {
  test("a short blip says nothing; a long one is said once while it lasts, and once it's back, there and in the log", async () => {
    const w = runner()
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    w.store.feed = "live"
    await followBoard(w.c, T + MIN)
    expect([w.c.error, w.c.boardDown, w.entries]).toEqual([null, null, []])

    w.store.feed = "retrying"
    await followBoard(w.c, T)
    await followBoard(w.c, T + SAID_AFTER - 1)
    expect(w.c.error).toBeNull()
    await followBoard(w.c, T + SAID_AFTER)
    expect(w.c.error).toBe("board unreachable since Thu 14:02, still trying")
    const said = w.c.errorAt
    await followBoard(w.c, T + 60 * MIN)
    expect(w.c.errorAt).toBe(said)
    w.store.feed = "live"
    await followBoard(w.c, T + 120 * MIN)
    await followBoard(w.c, T + 121 * MIN)
    const text = "The runner couldn't reach the board from Thu 14:02 to Thu 16:02 (2 h). It carried on when the board answered."
    expect(w.c.error).toBe(text)
    expect(w.entries).toEqual([`log|note|runner|outage:${T}|${text}`])
    expect(w.c.boardDown).toBeNull()
  })

  test("an entry the log couldn't take is posted by a later look, with the same words", async () => {
    const w = runner()
    const post = w.store.logEntry
    w.store.logEntry = async () => {
      throw new BoardError("http_error", "not yet", 502)
    }
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    w.store.feed = "live"
    await followBoard(w.c, T + 10 * MIN)
    expect(w.c.boardDown).toBe(T)
    w.store.logEntry = post
    await followBoard(w.c, T + 20 * MIN)
    expect(w.entries).toHaveLength(1)
    expect(w.entries[0]).toContain("(10 min)")
    expect(w.c.boardDown).toBeNull()
  })

  test("with no log in the config the screen still says it", async () => {
    const w = runner(undefined, { log: false })
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    w.store.feed = "live"
    await followBoard(w.c, T + 10 * MIN)
    expect(w.c.error).toContain("couldn't reach the board")
    expect(w.entries).toEqual([])
  })

  test("a machine that slept through it counts from its waking", async () => {
    const w = runner()
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    w.c.woke = T + 480 * MIN
    await followBoard(w.c, T + 480 * MIN)
    w.store.feed = "live"
    await followBoard(w.c, T + 481 * MIN)
    expect([w.c.error, w.entries]).toEqual([null, []])
  })

  test("one said before a sleep keeps its start, and its end is told however soon after the waking (review 1)", async () => {
    const w = runner()
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    await followBoard(w.c, T + SAID_AFTER)
    w.c.woke = T + 600 * MIN
    await followBoard(w.c, T + 600 * MIN)
    w.store.feed = "live"
    await followBoard(w.c, T + 600 * MIN + 5000)
    expect(w.c.error).toContain("couldn't reach the board from Thu 14:02 to Fri 00:02 (10 h)")
    expect(w.entries).toHaveLength(1)
    expect(w.c.boardDown).toBeNull()
  })

  test("a feed back before the first look after a waking isn't an outage of the whole sleep", async () => {
    const w = runner()
    w.store.feed = "retrying"
    await followBoard(w.c, T)
    w.c.woke = T + 480 * MIN
    w.store.feed = "live"
    await followBoard(w.c, T + 480 * MIN)
    expect([w.c.error, w.entries, w.c.boardDown]).toEqual([null, [], null])
  })

  test("a feed the board refused is begun again by reading the board, with growing waits while it's refused (review 1)", async () => {
    const w = runner()
    let loads = 0
    w.store.load = async () => {
      await Bun.sleep(1) // as a real one: not within the look that asks for it
      w.store.feed = ++loads < 3 ? "stopped" : "live"
    }
    w.store.feed = "stopped"
    w.store.readError = "the board's feed stopped: not yet"
    enqueue({ kind: "review", issue: "404", repo: "/repo" }, w.dir)
    await w.r.tick()
    expect(readStatus(w.dir)!.error).toContain("feed stopped: not yet")
    expect(pending(w.dir)).toHaveLength(1)
    let most = 0
    for (let i = 0; i < 50 && w.c.boardDown !== null; i++) {
      await Bun.sleep(2)
      await w.r.tick()
      most = Math.max(most, w.c.boardTries)
    }
    expect([loads, most, w.c.boardDown, w.c.boardTries]).toEqual([3, 3, null, 0])
    expect(pending(w.dir)).toEqual([])
  })

  test("requests wait for the board instead of failing, and are done once it's back", async () => {
    const w = runner()
    enqueue({ kind: "review", issue: "404", repo: "/repo" }, w.dir)
    w.store.feed = "retrying"
    await w.r.tick()
    expect(pending(w.dir)).toHaveLength(1)
    expect(w.r.idle()).toBe(false) // nor does it move to a new version meanwhile
    w.store.feed = "live"
    await w.r.tick()
    expect(pending(w.dir)).toEqual([])
  })
})

describe("down when it starts", () => {
  test("it keeps trying, whatever the reason, with its heartbeat saying so, then looks as ever", async () => {
    const w = runner()
    let tries = 0
    const errors = [new Error("connect"), new BoardError("http_error", "The board answered 502.", 502), new BoardError("unauthorized", "not yet", 401)]
    w.r.awaitBoard(new Error("connect"), async () => {
      const e = errors[tries++]
      if (e) throw e
      w.store.feed = "live"
    })
    await w.r.tick()
    let s = readStatus(w.dir)!
    expect(s.error).toMatch(/^board unreachable since .*, still trying: connect$/)
    expect([s.errorAt, s.okAt]).toEqual([null, null]) // the top line's alone until it's been long
    expect(typeof s.boardDown).toBe("number")
    for (let i = 0; i < 50 && w.c.awaiting; i++) {
      await Bun.sleep(2)
      await w.r.tick()
    }
    expect(tries).toBe(4)
    await w.r.tick()
    s = readStatus(w.dir)!
    expect([s.error, s.boardDown, typeof s.okAt]).toEqual([null, null, "number"]) // short: nothing left behind
  })

  test("a try that hangs isn't tried beside itself, and the heartbeat goes on", async () => {
    const w = runner()
    let tries = 0
    w.r.awaitBoard(new Error("connect"), () => (tries++, new Promise<void>(() => {})))
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(2)
      await w.r.tick()
    }
    expect(tries).toBe(1)
    expect(readStatus(w.dir)!.pid).toBe(process.pid)
  })

  test("a runner restarted in an outage still knows when it began; an old heartbeat says nothing", () => {
    const dir = fresh()
    const beat = { pid: 1, error: null, errorAt: null, boardDown: T }
    writeStatus({ ...beat, beat: Date.now() }, dir)
    const { c } = runner(undefined, { dir })
    expect([c.boardDown, c.boardSaid]).toEqual([T, true])
    writeStatus({ ...beat, beat: Date.now() - 60 * MIN }, dir)
    expect(runner(undefined, { dir }).c.boardDown).toBeNull()
  })
})

test("the runner's own process waits for a board that isn't there, and carries on when it is; a refusal ends it", async () => {
  const dir = fresh()
  const port = freePort()
  const url = `http://127.0.0.1:${port}/api/board`
  const secret = "j".repeat(43)
  mkdirSync(join(dir, "state"))
  writeFileSync(join(dir, "config.json"), JSON.stringify({ teams: [DEV] }))
  const run = (token: string) =>
    Bun.spawn([process.execPath, join(import.meta.dir, "../src/runner-main.ts")], {
      env: { ...process.env, BOARD_SCREEN_CONFIG: join(dir, "config.json"), BOARD_SCREEN_STATE: join(dir, "state"), BOARD_URL: url, BOARD_TOKEN: token, REX_BLOCK: "" },
      stdout: "ignore",
      stderr: "pipe",
    })
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(100)
    return ok()
  }
  const proc = run(secret)
  let server: Awaited<ReturnType<typeof serveBoard>> | null = null
  try {
    const state = join(dir, "state")
    expect(await until(() => /^board unreachable/.test(readStatus(state)?.error ?? ""))).toBe(true)
    expect(runnerPid(state)).toBe(proc.pid)
    server = await serveBoard({ dir: join(dir, "board"), url, callers: new Map([["jacob", secret]]), owner: "jacob", port })
    expect(await until(() => readStatus(state)?.boardDown === null)).toBe(true)
    expect([proc.exitCode, runnerPid(state)]).toEqual([null, proc.pid])
    proc.kill("SIGTERM")
    expect(await proc.exited).toBe(0)
    const refused = run("x".repeat(43))
    expect(await refused.exited).toBe(1)
    expect(await new Response(refused.stderr).text()).toContain("couldn't read the board")
  } finally {
    proc.kill("SIGKILL")
    await server?.stop()
  }
})

test("a real board that refuses the feed once as it comes back is followed again, with what was missed (review 1)", async () => {
  const dir = fresh()
  const port = freePort()
  const url = `http://127.0.0.1:${port}/api/board`
  const secret = "j".repeat(43)
  const was = { BOARD_URL: process.env.BOARD_URL!, BOARD_TOKEN: process.env.BOARD_TOKEN! }
  Object.assign(process.env, { BOARD_URL: url, BOARD_TOKEN: secret })
  const serve = () => serveBoard({ dir: join(dir, "board"), url, callers: new Map([["jacob", secret]]), owner: "jacob", port })
  const store = new Store([DEV])
  mkdirSync(join(dir, "state"))
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir }, join(dir, "state"), join(dir, "wt"), { boardWaits: [20], listAgents: async () => [], waits: [] })
  const until = async (ok: () => boolean, look = false) => {
    for (let i = 0; i < 400 && !ok(); i++) {
      if (look) await r.tick()
      await Bun.sleep(25)
    }
    expect(ok()).toBe(true)
  }
  let stop: () => unknown = () => {}
  try {
    const first = await serve()
    stop = () => first.stop()
    await store.load()
    await until(() => store.feed === "live")
    await first.stop()
    const refusing = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ error: { code: "unauthorized", message: "not yet" } }, { status: 401 }) })
    stop = () => refusing.stop(true)
    await until(() => store.feed === "stopped")
    await r.tick()
    expect(r.idle()).toBe(false)
    await refusing.stop(true)
    const back = await serve()
    stop = () => back.stop()
    await board().tasks.create("dev", { text: "made while the feed was stopped" })
    await until(() => store.feed === "live" && r["c"].boardDown === null, true)
    expect(store.issues().map((i) => i.title)).toContain("made while the feed was stopped")
  } finally {
    store.stop()
    Object.assign(process.env, was)
    await stop()
  }
})
