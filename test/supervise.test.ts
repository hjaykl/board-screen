// The runner's supervisor (DEV-1071): it starts the runner again after a crash, 2 s, then 10 s, then
// 60 s, and gives up after three crashes within 5 minutes, saying why (runner.down.json). The runners are
// real processes from test/fixtures/.
import {
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  readDown,
  readSupervisor,
  writeUpdate,
} from "../src/requests"
import { ensureRunner } from "../src/start"
import {
  afterCrash,
  BACKOFF,
  crashLine,
  onTrial,
  supervise,
  WINDOW,
} from "../src/supervise"
import { runnerAlerts } from "../src/watch"

const fresh = () => mkdtempSync(join(tmpdir(), "board-supervise-"))
const crasher = join(import.meta.dir, "fixtures/crasher.ts")
/** A process id that has exited. */
const deadPid = () => {
  const p = Bun.spawnSync([process.execPath, "-e", ""])
  return p.pid
}
const runs = (dir: string) => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").length : 0)

test("the backoff: 2 s after the first crash, 10 s after the second, gives up at the third within 5 minutes", () => {
  const t = 1_000_000
  expect(BACKOFF).toEqual([2000, 10000, 60000])
  expect(afterCrash([t], t)).toBe(2000)
  expect(afterCrash([t, t + 1000], t + 1000)).toBe(10000)
  expect(afterCrash([t, t + 1000, t + 2000], t + 2000)).toBeNull()
})

test("crashes older than 5 minutes don't count to giving up: a runner that crashes now and then keeps being restarted", () => {
  const t = 1_000_000
  expect(afterCrash([t, t + WINDOW, t + 2 * WINDOW], t + 2 * WINDOW)).toBe(2000) // each a window apart: a new run each time
  expect(afterCrash([t, t + 60000, t + WINDOW + 1], t + WINDOW + 1)).toBe(60000) // the first aged out of the window, not out of the run
})

test("the 60 s step: a third crash in a run that never has three within one window", () => {
  const m = 60000
  const t = 1_000_000
  expect(afterCrash([t], t)).toBe(2000)
  expect(afterCrash([t, t + 4 * m], t + 4 * m)).toBe(10000)
  expect(afterCrash([t, t + 4 * m, t + 8 * m], t + 8 * m)).toBe(60000)
  expect(afterCrash([t, t + 4 * m, t + 8 * m, t + 12 * m], t + 12 * m)).toBe(60000)
  // A quiet 5 minutes starts the run again.
  expect(afterCrash([t, t + 4 * m, t + 8 * m, t + 14 * m], t + 14 * m)).toBe(2000)
})

test("the error it shows is the line that names it", () => {
  expect(crashLine("src/runner.ts:12\n  at foo\nTypeError: x is not a function\n  at bar (src/runner.ts:12)\n")).toBe("TypeError: x is not a function")
  expect(crashLine("board-runner: couldn't read the board at http://x: timeout\n")).toBe("couldn't read the board at http://x: timeout")
  expect(crashLine("something odd\n\n")).toBe("something odd")
})

test("three crashes in a row: it stops trying and says why, and nothing starts it again but a restart", async () => {
  const dir = fresh()
  const logs: string[] = []
  const outcome = await supervise({ argv: [process.execPath, crasher, dir, "0"], dir, backoff: [10, 10, 10], log: (l) => logs.push(l), tee: () => {} })
  expect(outcome).toBe("down")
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
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(dir)).toBe(2)
  expect(readDown(dir)).toBeNull()
})

test("a clean exit (stopped, or another runner holds the lock) isn't restarted", async () => {
  const dir = fresh()
  expect(await supervise({ argv: [process.execPath, crasher, dir, "1"], dir, backoff: [10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(dir)).toBe(1)
})

test("a new version on trial isn't restarted: its crash is left for the old runner to report", async () => {
  const dir = fresh()
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: process.pid, oldBlock: null }, dir) // the old runner waits on it
  expect(await supervise({ argv: [process.execPath, crasher, dir, "0"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("trial")
  expect(runs(dir)).toBe(1)
  expect(JSON.parse(readFileSync(join(dir, "runner.trial-error.json"), "utf8")).error).toContain("run 1 failed")
  expect(readDown(dir)).toBeNull()
})

test("a runner whose trial passed is restarted after a crash even once a later move has failed (review 1)", async () => {
  const dir = fresh()
  // It moved to abc123; then its own try of def456 failed, and the file says so.
  writeUpdate({ to: "def456", from: "abc123", phase: "failed", at: Date.now(), old: process.pid, oldBlock: null, error: "boom" }, dir)
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(dir)).toBe(2)
  expect(existsSync(join(dir, "runner.trial-error.json"))).toBe(false)
  // And one that crashes on: it gives up and says so, as any runner does.
  const again = fresh()
  writeUpdate({ to: "def456", from: "abc123", phase: "trying", at: Date.now(), old: process.pid, oldBlock: null }, again)
  expect(await supervise({ argv: [process.execPath, crasher, again, "0"], dir: again, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("down")
  expect(readDown(again)?.crashes).toBe(3)
})

test("once its trial has passed it's the runner, and is restarted like any other", async () => {
  const dir = fresh()
  writeUpdate({ to: "abc123", from: "000", phase: "passed", at: Date.now(), old: 1, oldBlock: null }, dir)
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(dir)).toBe(2)
})

test("a new runner whose old runner died mid-hand-over is restarted after a crash, and gives up after three (DEV-1278)", async () => {
  const dir = fresh()
  // The old runner died after the new one took the lock: nothing moved the file on from trying.
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: deadPid(), oldBlock: null }, dir)
  expect(await supervise({ argv: [process.execPath, crasher, dir, "2"], dir, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(dir)).toBe(2)
  expect(existsSync(join(dir, "runner.trial-error.json"))).toBe(false)
  // One that crashes on gives up and says so, so Needs you shows it.
  const again = fresh()
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: deadPid(), oldBlock: null }, again)
  expect(await supervise({ argv: [process.execPath, crasher, again, "0"], dir: again, trial: "abc123", backoff: [10, 10, 10], log: () => {}, tee: () => {} })).toBe("down")
  expect(runs(again)).toBe(3)
  expect(readDown(again)?.crashes).toBe(3)
  expect(existsSync(join(again, "runner.trial-error.json"))).toBe(false)
})

test("a new runner is on trial only while its old runner is there: not once its pid names another process (DEV-11112)", () => {
  const dir = fresh()
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: process.pid, oldBlock: null }, dir)
  expect(onTrial(dir, "abc123")).toBe(true)
  const other = Bun.spawn(["sleep", "30"]) // alive, but not Bun: not the runner that wrote the file
  try {
    writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: other.pid, oldBlock: null }, dir)
    expect(onTrial(dir, "abc123")).toBe(false)
  } finally {
    other.kill("SIGKILL")
  }
})

test("while it waits to restart a crashed runner, no starter starts another, and it ends as the one in charge (DEV-10109)", async () => {
  const dir = fresh()
  const seen: string[] = []
  let started = 0
  const outcome = await supervise({
    argv: [process.execPath, crasher, dir, "2"], dir, backoff: [200], tee: () => {},
    log: (l) => void (l.includes("starting it again") && ensureRunner(dir, async () => void started++).then((how) => seen.push(how))),
  })
  expect(outcome).toBe("stopped")
  expect(seen).toEqual(["starting"])
  expect(started).toBe(0)
  expect(runs(dir)).toBe(2)
  expect(readSupervisor(dir)).toBeNull() // gone with it
})

test("a second supervisor beside a live one starts nothing (DEV-10109)", async () => {
  const dir = fresh()
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"]) // a supervisor is Bun
  try {
    const { claimSupervisor } = await import("../src/requests")
    expect(claimSupervisor({ pid: other.pid, block: "block:first" }, dir)).toBe(true)
    expect(await supervise({ argv: [process.execPath, crasher, dir, "0"], dir, backoff: [10], log: () => {}, tee: () => {} })).toBe("stopped")
    expect(runs(dir)).toBe(0)
    expect(readSupervisor(dir)?.pid).toBe(other.pid)
  } finally {
    other.kill("SIGKILL")
  }
})

// A runner that kills itself with SIGKILL on its first run (as macOS does when memory runs out), and
// exits cleanly on the next.
const killedOnce = (dir: string, mark: boolean) => [
  process.execPath,
  "-e",
  `const fs = require("fs"); const f = ${JSON.stringify(join(dir, "runs"))}; const n = fs.existsSync(f) ? fs.readFileSync(f, "utf8").length : 0; fs.appendFileSync(f, "x");
   if (n === 0) { ${mark ? `require(${JSON.stringify(join(import.meta.dir, "../src/requests"))}).markKilled(process.pid, ${JSON.stringify(dir)});` : ""} process.kill(process.pid, "SIGKILL") }`,
]

test("a runner killed with SIGKILL crashed and is started again; one killed so on purpose isn't (DEV-10160)", async () => {
  const crashed = fresh()
  const logs: string[] = []
  expect(await supervise({ argv: killedOnce(crashed, false), dir: crashed, backoff: [10], log: (l) => logs.push(l), tee: () => {} })).toBe("stopped")
  expect(runs(crashed)).toBe(2)
  expect(logs[0]).toContain("killed by SIGKILL")

  const stopped = fresh()
  expect(await supervise({ argv: killedOnce(stopped, true), dir: stopped, backoff: [10], log: () => {}, tee: () => {} })).toBe("stopped")
  expect(runs(stopped)).toBe(1)
  expect(existsSync(join(stopped, "runner.killed"))).toBe(false) // the mark counts once
})
