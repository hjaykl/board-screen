// DEV-1328: no test reaches Jacob's state, config, history, runner session, board or Rex.
import {
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  homedir,
  tmpdir,
} from "node:os"
import { loadConfig } from "../src/config"
import { historyPath } from "../src/field"
import {
  enqueue,
  stateDir,
} from "../src/requests"
import { RUNNER_SESSION } from "../src/start"
import { withoutBoard } from "../src/hooks"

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
    expect(() => enqueue({ kind: "approve", issue: "4", repo: "/nowhere" })).toThrow("set $BOARD_SCREEN_STATE")
  })
  without(["BOARD_SCREEN_STATE", "XDG_STATE_HOME"], () => expect(() => stateDir()).toThrow(".local/state/board-screen"))
  without(["BOARD_SCREEN_HISTORY"], () => expect(historyPath()).toBe(`${stateDir()}/history.json`)) // DEV-1258: the state folder's
  without(["BOARD_SCREEN_HISTORY", "BOARD_SCREEN_STATE"], () => expect(() => historyPath()).toThrow("set $BOARD_SCREEN_STATE"))
  without(["BOARD_SCREEN_CONFIG"], () => expect(() => loadConfig()).toThrow("set $BOARD_SCREEN_CONFIG"))
})

test("rex and hunk-open fail when a test reaches them", () => {
  for (const cmd of ["rex", "hunk-open"]) expect(() => execFileSync(cmd, ["ls"], { stdio: "pipe" })).toThrow()
})

// DEV-10480: run under `git rebase -x` in a linked worktree, the tests inherited GIT_DIR and their
// git reached the real repo (it made it bare and moved main). Started with GIT_DIR, they don't run.
test("a test's git works only on repos under the temporary folder", () => {
  expect(process.env.GIT_DIR).toBeUndefined()
  const here = import.meta.dir + "/.."
  expect(() => execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, stdio: "pipe" })).toThrow(/outside .* \(test\/preload\.ts\)/)
  expect(() => execFileSync("git", ["-C", here, "status"], { cwd: tmpdir(), stdio: "pipe" })).toThrow(/outside/)
  expect(() => execFileSync("git", ["--git-dir", here + "/.git", "status"], { cwd: tmpdir(), stdio: "pipe" })).toThrow(/aren't allowed/)
  expect(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: here }).stderr.toString()).toContain("test/preload.ts") // Bun.spawn too
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs")
  const dir = mkdtempSync(tmpdir() + "/guard-git-")
  execFileSync("git", ["init", "-q", dir], { stdio: "pipe" })
  expect(execFileSync("git", ["-C", dir, "rev-parse", "--is-bare-repository"], { encoding: "utf8" }).trim()).toBe("false")
})

// DEV-14206: a test run inside a test run is how turbo.test.ts's copies became a fork bomb. The
// nested run inherits TESTS_RUNNING_BOARD_SCREEN from this one and stops in the preload, before any
// test, through withoutBoard's environment too (a landing's tests, git's hooks).
test("a test run started inside one refuses to start", () => {
  expect(withoutBoard(process.env).TESTS_RUNNING_BOARD_SCREEN).toBe("1")
  expect(process.env.TESTS_RUNNING_BOARD_SCREEN).toBe("1")
  const r = Bun.spawnSync([process.execPath, "test", "test/guard.test.ts", "-t", "rex and hunk-open"], { cwd: import.meta.dir + "/..", timeout: 20000 })
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr.toString()).toContain("a test run started inside another test run")
})

test("the tests refuse to start with GIT_DIR set", () => {
  const r = Bun.spawnSync([process.execPath, "test", "test/guard.test.ts", "-t", "rex and hunk-open"], { cwd: import.meta.dir + "/..", env: { ...process.env, GIT_DIR: tmpdir() + "/nowhere" } })
  expect(r.exitCode).not.toBe(0)
  expect(r.stderr.toString()).toContain("GIT_DIR would point the tests' git at a real repo")
})
