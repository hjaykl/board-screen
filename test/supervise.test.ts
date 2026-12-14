// The runner's supervisor (DEV-1071): it starts the runner again after a crash, 2 s, then 10 s, then
// 60 s, and gives up after three crashes within 5 minutes, saying why (runner.down.json).
import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureRunner, readDown, writeUpdate } from "../src/requests"
import { afterCrash, BACKOFF, crashLine, supervise, WINDOW } from "../src/supervise"
import { runnerAlerts } from "../src/watch"

const fresh = () => mkdtempSync(join(tmpdir(), "board-supervise-"))
const crasher = join(import.meta.dir, "fixtures/crasher.ts")
const runs = (dir: string) => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").length : 0)

test("the backoff: 2 s after the first crash, 10 s after the second, gives up at the third within 5 minutes", () => {
  const t = 1_000_000
  expect(BACKOFF).toEqual([2000, 10000, 60000])
  expect(afterCrash([t], t)).toBe(2000)
  expect(afterCrash([t, t + 1000], t + 1000)).toBe(10000)
  expect(afterCrash([t, t + 1000, t + 2000], t + 2000)).toBeNull()
})

test("crashes older than 5 minutes don't count: a runner that crashes now and then keeps being restarted", () => {
  const t = 1_000_000
  expect(afterCrash([t, t + WINDOW, t + 2 * WINDOW], t + 2 * WINDOW)).toBe(2000)
  expect(afterCrash([t, t + 60000, t + WINDOW + 1], t + WINDOW + 1)).toBe(10000) // the first has aged out
  // With a longer backoff list than the limit, the third wait is 60 s.
  expect(afterCrash([t, t + 1, t + 2], t + 2, BACKOFF, WINDOW, 4)).toBe(60000)
})

test("the error it shows is the line that names it", () => {
  expect(crashLine("src/runner.ts:12\n  at foo\nTypeError: x is not a function\n  at bar (src/runner.ts:12)\n")).toBe("TypeError: x is not a function")
  expect(crashLine("board-runner: couldn't read the board at http://x: timeout\n")).toBe("couldn't read the board at http://x: timeout")
  expect(crashLine("something odd\n\n")).toBe("something odd")
})

test("three crashes in a row: it stops trying and says why, and nothing starts it again but a restart", async () => {
  const dir = fresh()
  const logs: string[] = []
  const code = await supervise({ argv: [process.execPath, crasher, dir, "0"], dir, backoff: [10, 10, 10], log: (l) => logs.push(l), tee: () => {} })
  expect(code).toBe(1)
  expect(runs(dir)).toBe(3)
  const down = readDown(dir)!
  expect(down.error).toBe("couldn't read the board at http://x: run 3 failed")
  expect(down.crashes).toBe(3)
  expect(logs.at(-1)).toContain("stays down")
  // The screen, Rex's config, a runner whose pane is gone: none of them starts it.
  let started = 0
  expect(await ensureRunner(dir, async () => void started++)).toBe("down")
  expect(started).toBe(0)
  // Needs you says so.
  expect(runnerAlerts(down, null)[0]!.text).toBe("runner failing: couldn't read the board at http://x: run 3 failed · gr restarts")
})

test("a crash then a clean run: restarted once, and a clean exit ends the supervisor", async () => {
  const dir = fresh()
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe(0)
  expect(runs(dir)).toBe(2)
  expect(readDown(dir)).toBeNull()
})

test("a clean exit (stopped, or another runner holds the lock) isn't restarted", async () => {
  const dir = fresh()
  expect(await supervise({ argv: [process.execPath, crasher, dir, "1"], dir, backoff: [10], log: () => {}, tee: () => {} })).toBe(0)
  expect(runs(dir)).toBe(1)
})

test("a new version on trial isn't restarted: its crash is left for the old runner to report", async () => {
  const dir = fresh()
  expect(await supervise({ argv: [process.execPath, crasher, dir, "0"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe(1)
  expect(runs(dir)).toBe(1)
  expect(JSON.parse(readFileSync(join(dir, "runner.trial-error.json"), "utf8")).error).toContain("run 1 failed")
  expect(readDown(dir)).toBeNull()
})

test("once its trial has passed it's the runner, and is restarted like any other", async () => {
  const dir = fresh()
  writeUpdate({ to: "abc123", from: "000", phase: "passed", at: Date.now(), old: 1, oldBlock: null }, dir)
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe(0)
  expect(runs(dir)).toBe(2)
})
