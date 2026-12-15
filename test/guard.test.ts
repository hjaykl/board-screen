// DEV-1328: no test reaches Jacob's state, config, history, runner session, board or Rex.
import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { homedir, tmpdir } from "node:os"
import { loadConfig } from "../src/config"
import { historyPath } from "../src/field"
import { enqueue, stateDir } from "../src/requests"
import { RUNNER_SESSION } from "../src/start"

/** Runs `fn` with `vars` unset, as a test that forgot them (or cleared them) would. */
function without<T>(vars: string[], fn: () => T): T {
  const had = vars.map((v) => [v, process.env[v]] as const)
  for (const v of vars) delete process.env[v]
  try {
    return fn()
  } finally {
    for (const [v, x] of had) if (x !== undefined) process.env[v] = x
  }
}

test("every test runs with temporary folders, its own runner session and no board", () => {
  expect(stateDir().startsWith(tmpdir())).toBe(true)
  expect(historyPath().startsWith(tmpdir())).toBe(true)
  expect(process.env.BOARD_SCREEN_CONFIG!.startsWith(tmpdir())).toBe(true)
  expect(process.env.WT_ROOT!.startsWith(tmpdir())).toBe(true)
  expect(RUNNER_SESSION()).toBe("board-screen-tests")
  expect(process.env.BOARD_URL).toBe("http://127.0.0.1:9/api/board")
  expect(stateDir().startsWith(homedir())).toBe(false)
})

test("a test that loses its override throws instead of reaching the real folder", () => {
  without(["BOARD_SCREEN_STATE"], () => {
    expect(() => stateDir()).toThrow("set $BOARD_SCREEN_STATE")
    expect(() => enqueue({ kind: "approve", issue: "4", cwd: "/nowhere" })).toThrow("set $BOARD_SCREEN_STATE")
  })
  without(["BOARD_SCREEN_STATE", "XDG_STATE_HOME"], () => expect(() => stateDir()).toThrow(".local/state/board-screen"))
  without(["BOARD_SCREEN_HISTORY"], () => expect(historyPath()).toBe(`${stateDir()}/history.json`)) // DEV-1258: the state folder's
  without(["BOARD_SCREEN_HISTORY", "BOARD_SCREEN_STATE"], () => expect(() => historyPath()).toThrow("set $BOARD_SCREEN_STATE"))
  without(["BOARD_SCREEN_CONFIG"], () => expect(() => loadConfig()).toThrow("set $BOARD_SCREEN_CONFIG"))
})

test("rex and hunk-open fail when a test reaches them", () => {
  for (const cmd of ["rex", "hunk-open"]) expect(() => execFileSync(cmd, ["ls"], { stdio: "pipe" })).toThrow()
})
