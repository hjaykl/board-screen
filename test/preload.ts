// Loaded before every test file (bunfig.toml): nothing a test does reaches Jacob's own state, config,
// history, worktrees, runner session, board or Rex (DEV-1328). A test enqueued an `approve` into the
// real queue once and the live runner acted on it. Everything points into one temporary folder,
// removed when the tests end; a test that needs its own folder still sets its own. src/guard.ts makes
// a default path throw under test, in case a test unsets one of these.

import { afterAll } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "board-screen-tests-"))
afterAll(() => rmSync(root, { recursive: true, force: true })) // in a preload: once, after every file

Object.assign(process.env, {
  BOARD_SCREEN_STATE: join(root, "state"),
  BOARD_SCREEN_CONFIG: join(root, "config.json"), // none: a test that needs one writes its own
  BOARD_SCREEN_HISTORY: join(root, "history.json"),
  XDG_STATE_HOME: join(root, "xdg-state"),
  WT_ROOT: join(root, "worktrees"),
  BOARD_RUNNER_SESSION: "board-screen-tests", // no such Rex session
  BOARD_URL: "http://127.0.0.1:9/api/board", // nothing listens: a test's store never reaches the board
  BOARD_TOKEN: "test",
})

// Rex and Hunk are faked by the tests that use them; a call that slips through fails, loudly.
const bin = join(root, "bin")
mkdirSync(bin)
for (const cmd of ["rex", "hunk-open"]) {
  writeFileSync(join(bin, cmd), `#!/bin/sh\necho "${cmd} isn't reachable from tests (test/preload.ts)" >&2\nexit 1\n`)
  chmodSync(join(bin, cmd), 0o755)
}
process.env.PATH = `${bin}:${process.env.PATH}`
process.env.REX_BIN = join(bin, "rex")
