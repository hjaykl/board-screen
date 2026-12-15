// The runner's nightly export of the daily log (DEV-133, src/runner/log-export.ts): a look on a new
// day writes the last week's days, once that day, but not in a runner's first minutes; a failure is
// its error and is tried again an hour later. Over the fake board, with real git in a temporary folder; the days are fixed.

import {
  beforeAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Runner } from "../src/runner"
import {
  EXPORT_AFTER_START,
  EXPORT_AGAIN,
} from "../src/runner/log-export"
import { FakeStore } from "./fakes"

beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" })) process.env[k] = v
})

const on = (d: number, h = 9) => new Date(2026, 11, d, h, 0).getTime()

function runner(store: FakeStore, folder: string | null) {
  const config = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), log: { channel: "log", export: folder } }
  return new Runner(store, config, mkdtempSync(join(tmpdir(), "runner-state-")), mkdtempSync(join(tmpdir(), "runner-wt-")), { listAgents: async () => [], dotfiles: async () => [] })
}
const look = async (r: Runner, now: number) => (await r.look([], now), await r.exported())
/** A runner that has looked once already, a while ago: past its first minutes, when it doesn't export. */
async function started(store: FakeStore, folder: string | null, first: number) {
  const r = runner(store, folder)
  await look(r, first - EXPORT_AFTER_START)
  return r
}
const commits = (folder: string) => execFileSync("git", ["log", "--format=%s"], { cwd: folder, encoding: "utf8" }).trim().split("\n")

test("the first look of a day exports the week before it, once; the next day's takes what changed since", async () => {
  const store = new FakeStore()
  await store.logEntry("log", "2026-12-14", "yesterday's", { entry: "note" })
  await store.logEntry("log", "2026-12-08", "a week ago", { entry: "note" })
  await store.logEntry("log", "2026-12-07", "too old", { entry: "note" })
  await store.logEntry("log", "2026-12-15", "today's: not yet", { entry: "note" })
  const folder = join(mkdtempSync(join(tmpdir(), "board-notes-")), "log")
  const r = await started(store, folder, on(15))
  expect(existsSync(folder)).toBe(false) // its first look: not yet
  await look(r, on(15))
  expect(readFileSync(join(folder, "2026-12-14.md"), "utf8")).toContain("yesterday's")
  expect(existsSync(join(folder, "2026-12-08.md"))).toBe(true)
  expect(existsSync(join(folder, "2026-12-07.md"))).toBe(false)
  expect(existsSync(join(folder, "2026-12-15.md"))).toBe(false)
  expect(commits(folder)).toEqual(["log: 2026-12-08", "log: 2026-12-14"])

  await store.logEntry("log", "2026-12-14", "added late", { entry: "decision" })
  await look(r, on(15, 23)) // the same day: not again
  expect(readFileSync(join(folder, "2026-12-14.md"), "utf8")).not.toContain("added late")
  await look(r, on(16, 0)) // past midnight: the new day's export has it, and today's of yesterday
  expect(readFileSync(join(folder, "2026-12-14.md"), "utf8")).toContain("added late")
  expect(readFileSync(join(folder, "2026-12-15.md"), "utf8")).toContain("today's: not yet")
  expect(commits(folder).slice(0, 2).sort()).toEqual(["log: 2026-12-14", "log: 2026-12-15"])
  expect(r.lastError).toBeNull()
})

test("with no export folder in the config, nothing is exported", async () => {
  const store = new FakeStore()
  await store.logEntry("log", "2026-12-14", "kept on the board only", { entry: "note" })
  const r = await started(store, null, on(15))
  await look(r, on(15))
  expect(r.lastError).toBeNull()
})

test("an export that fails is the runner's error, and is tried again an hour later, not at every look", async () => {
  const store = new FakeStore()
  await store.logEntry("log", "2026-12-14", "yesterday's", { entry: "note" })
  const dir = mkdtempSync(join(tmpdir(), "board-notes-"))
  const folder = join(dir, "log")
  writeFileSync(folder, "a file where the folder should be")
  const r = await started(store, folder, on(15))
  expect(r.lastError).toBeNull() // a new version's trial sees no error of the export's
  await look(r, on(15))
  expect(r.lastError).toStartWith(`couldn't export the log to ${folder}: `)
  execFileSync("rm", [folder])
  await look(r, on(15) + 60e3)
  expect(existsSync(folder)).toBe(false) // not yet
  await look(r, on(15) + EXPORT_AGAIN)
  expect(readFileSync(join(folder, "2026-12-14.md"), "utf8")).toContain("yesterday's")
})

test("the board refusing to be read is an error too, not a crash of the look", async () => {
  const store = new FakeStore()
  await store.logEntry("log", "2026-12-14", "yesterday's", { entry: "note" })
  store.board.refuse("thread", "no access")
  const r = await started(store, mkdtempSync(join(tmpdir(), "board-notes-")), on(15))
  await look(r, on(15))
  expect(r.lastError).toContain("couldn't export the log")
  expect(r.lastError).toContain("no access")
})
