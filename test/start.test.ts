// Starting the runner (DEV-620): every starter (Rex's config, the screen, a runner whose pane is gone)
// goes through ensureRunner, and only one of them starts a tab at a time.
import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { claimStart, lock, runnerPid, START_GRACE, unlock } from "../src/requests"
import { ensureRunner, runnerSession } from "../src/start"
import { runnerMark } from "../src/ui/home"

const fresh = () => mkdtempSync(join(tmpdir(), "board-start-"))

test("a running runner is left alone: nothing is started", async () => {
  const dir = fresh()
  expect(lock(dir)).toBe(true)
  let started = 0
  expect(await ensureRunner(dir, async () => void started++)).toBe("running")
  expect(started).toBe(0)
  unlock(dir)
})

test("with none running, the first starter starts one and a second straight after doesn't", async () => {
  const dir = fresh()
  let started = 0
  const start = async () => void started++
  expect(await ensureRunner(dir, start)).toBe("started")
  expect(await ensureRunner(dir, start)).toBe("starting") // Rex's config and the screen at once
  expect(started).toBe(1)
})

test("a start claim older than the grace is taken over, so a start that never took the lock is retried", () => {
  const dir = fresh()
  const now = Date.now()
  expect(claimStart(dir, now)).toBe(true)
  expect(claimStart(dir, now + START_GRACE - 1)).toBe(false)
  expect(claimStart(dir, now + START_GRACE)).toBe(true)
  writeFileSync(join(dir, "runner.starting"), "junk") // unreadable: as old as can be
  expect(claimStart(dir, now)).toBe(true)
})

test("a start that fails says why, and the next starter waits out the grace", async () => {
  const dir = fresh()
  await expect(ensureRunner(dir, async () => { throw new Error("Rex has no server") })).rejects.toThrow("Rex has no server")
  expect(await ensureRunner(dir, async () => {})).toBe("starting")
})

test("the runner's tab goes in the session labelled board, else a new one", () => {
  const sessions = [{ session_id: "s:1", label: "board-screen" }, { session_id: "s:2", label: "board" }]
  const moved = process.env.BOARD_RUNNER_SESSION // test/preload.ts moves it away from Jacob's
  delete process.env.BOARD_RUNNER_SESSION
  try {
    expect(runnerSession(sessions)).toBe("s:2")
    expect(runnerSession([{ session_id: "s:1", label: "board-screen" }])).toBeNull()
  } finally {
    process.env.BOARD_RUNNER_SESSION = moved
  }
  expect(runnerSession(sessions, "board-screen")).toBe("s:1")
  expect(runnerSession([{ session_id: "s:3", label: "board-screen-tests" }])).toBe("s:3") // the tests' own
})

test("the top line: down, starting and failing everywhere; up only on Home", () => {
  const now = Date.now()
  const up = { runner: "running", runnerFailing: null, runnerSince: now - 2 * 3600e3 }
  expect(runnerMark(up, true, now)).toEqual({ text: "runner up 2h" })
  expect(runnerMark(up, false, now)).toBeNull()
  expect(runnerMark({ ...up, runnerSince: null }, true, now)).toEqual({ text: "runner up" })
  expect(runnerMark({ runner: "down", runnerFailing: null, runnerSince: null }, false)).toEqual({ text: "◌ runner down", bad: true })
  expect(runnerMark({ runner: "starting", runnerFailing: null, runnerSince: null }, true)).toEqual({ text: "◌ runner starting", bad: true })
  expect(runnerMark({ runner: "failing", runnerFailing: "rex: timeout", runnerSince: now }, true)?.text).toBe("◌ runner failing: rex: timeout · gr restarts")
})

// A closed tab sends the runner SIGHUP and Rex kills it within seconds, so it can't wait to notice
// its pane is gone: it releases the lock and leaves a detached starter behind (DEV-620 review 1).
test("a runner whose tab closes (SIGHUP) releases the lock and leaves a starter that outlives it", async () => {
  const dir = fresh()
  const mark = join(dir, "starter-ran")
  claimStart(dir) // the claim its own start left: it must not hold the replacement back
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/hold.ts"), dir, mark], { stdout: "pipe" })
  const reader = child.stdout.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("holding")
  expect(runnerPid(dir)).toBe(child.pid)
  expect(existsSync(join(dir, "runner.starting"))).toBe(false)
  child.kill("SIGHUP")
  expect(await child.exited).toBe(0)
  for (let i = 0; i < 50 && !existsSync(mark); i++) await Bun.sleep(100)
  expect(readFileSync(mark, "utf8").trim()).toBe("free")
  expect(runnerPid(dir)).toBeNull()
})

test("TERM and INT stop a runner without a starter: restart starts the next one itself", async () => {
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    const dir = fresh()
    const mark = join(dir, "starter-ran")
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/hold.ts"), dir, mark], { stdout: "pipe" })
    await child.stdout.getReader().read()
    child.kill(sig)
    await child.exited
    await Bun.sleep(600)
    expect(existsSync(mark)).toBe(false)
    expect(runnerPid(dir)).toBeNull()
  }
})
