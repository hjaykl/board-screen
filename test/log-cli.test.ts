// `log` (DEV-133, src/log-main.ts) over the fake board, and the export it and the runner write
// (src/log-export.ts), with real git in a temporary folder. The day is fixed: nothing here depends on
// the time of day.

import {
  beforeAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LogConfig } from "../src/config"
import {
  exportDay,
  writeDay,
} from "../src/log-export"
import {
  type LogWorld,
  runLog,
} from "../src/log-main"
import { FakeStore } from "./fakes"

beforeAll(() => {
  for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" })) process.env[k] = v
})

const NOW = new Date(2026, 11, 15, 9, 30)
const LOG: LogConfig = { channel: "log", export: null }

/** `log` with `argv`: its exit code, what it said, and the board after. */
async function log(argv: string[], o: { store?: FakeStore; stdin?: string; editor?: string; config?: LogConfig } = {}) {
  const store = o.store ?? new FakeStore()
  let out = ""
  let err = ""
  const w: LogWorld = { now: NOW, stdin: async () => o.stdin ?? "", editor: () => o.editor ?? "", out: (s) => (out += s), err: (s) => (err += s) }
  const code = await runLog(argv, store, o.config ?? LOG, w)
  return { code, out, err, store, entries: async (day = "2026-12-15") => ((await store.logEntries("log", day)) ?? []).map((m) => [m.text, m.labels]) }
}

const gitIn = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim()

test("log posts a note to today's thread, starting it; a kind and a project go on its labels", async () => {
  const a = await log(["shipped", "the", "log"])
  expect(a).toMatchObject({ code: 0, out: "log: noted in Tuesday 15 December 2026's log\n", err: "" })
  const b = await log(["--decision", "-p", "board-screen", "drop the peek line"], { store: a.store })
  expect(b.out).toBe("log: decision logged in Tuesday 15 December 2026's log · board-screen\n")
  await log(["/meeting with Sam: he needs it Friday"], { store: a.store }) // the first word says it, as in the screen
  expect(await a.entries()).toEqual([
    ["shipped the log", { entry: "note" }],
    ["drop the peek line", { entry: "decision", project: "board-screen" }],
    ["with Sam: he needs it Friday", { entry: "meeting" }],
  ])
  expect(a.store.board.wrote("post")).toEqual([{ id: expect.any(String), channel: "log", text: "Log · Tuesday 15 December 2026", labels: { kind: "log", day: "2026-12-15" }, key: "log-2026-12-15" }]) // one thread
})

test("log takes the entry from stdin with -, or from $EDITOR with nothing; an empty editor logs nothing", async () => {
  const a = await log(["--done", "-"], { stdin: "  DEV-133 landed\n" })
  expect(await a.entries()).toEqual([["DEV-133 landed", { entry: "done" }]])
  const b = await log([], { editor: "/meeting\nstand-up: nothing blocked\n" })
  expect(await b.entries()).toEqual([["stand-up: nothing blocked", { entry: "meeting" }]])
  const c = await log([], { editor: "" })
  expect(c).toMatchObject({ code: 0, err: "log: nothing to log\n" })
  expect(c.store.board.writes).toEqual([])
  expect((await log(["-"], { stdin: "\n" })).code).toBe(2)
})

test("log says what's wrong with its arguments, and what the board refused", async () => {
  const bad = await log(["--loud", "x"])
  expect(bad.code).toBe(2)
  expect(bad.err).toStartWith("log: no option --loud\nusage: log")
  expect(bad.store.board.writes).toEqual([])
  const store = new FakeStore()
  store.board.refuse("post", "no access to log")
  const no = await log(["a note"], { store })
  expect(no).toMatchObject({ code: 1, err: expect.stringContaining("no access to log") })
  expect((await log(["x".repeat(10001)])).err).toStartWith("log: an entry is at most")
})

test("log --show prints a day's log as Markdown", async () => {
  const a = await log(["first"])
  await log(["--decision", "second"], { store: a.store })
  const shown = await log(["--show"], { store: a.store })
  expect(shown.out).toMatch(/^# Tuesday 15 December 2026\n\n- \d\d:\d\d note: first\n- \d\d:\d\d decision: second\n$/)
  expect((await log(["--show", "2026-12-14"], { store: a.store })).out).toBe("# Monday 14 December 2026\n\nNothing logged.\n")
})

test("log --export writes the day's file and commits it in a repo of its own; without a folder it says how", async () => {
  expect((await log(["--export"])).err).toStartWith("log: the config names no folder to export to")
  const folder = join(mkdtempSync(join(tmpdir(), "board-log-")), "Notes/log")
  const config = { ...LOG, export: folder }
  const a = await log(["first"], { config })
  expect((await log(["--export"], { store: a.store, config })).out).toBe(`log: wrote ${folder}/2026-12-15.md\n`)
  expect(readFileSync(join(folder, "2026-12-15.md"), "utf8")).toMatch(/^# Tuesday 15 December 2026\n\n- \d\d:\d\d note: first\n$/)
  expect(gitIn(folder, "log", "--format=%s")).toBe("log: 2026-12-15")
  expect((await log(["--export"], { store: a.store, config })).out).toBe(`log: already had ${folder}/2026-12-15.md\n`)
  expect((await log(["--export", "2026-12-14"], { store: a.store, config })).out).toBe("log: nothing was logged on 2026-12-14\n")
  expect(existsSync(join(folder, "2026-12-14.md"))).toBe(false)
})

test("the export writes a changed day again and commits only its own file; one written but never committed is committed", async () => {
  const repo = mkdtempSync(join(tmpdir(), "board-notes-"))
  gitIn(repo, "init", "--quiet")
  writeFileSync(join(repo, "todo.md"), "mine")
  gitIn(repo, "add", "todo.md") // staged by Jacob: not the export's to commit
  const folder = join(repo, "log")
  expect(await writeDay(folder, "2026-12-15", "# one\n")).toBe(true)
  expect(await writeDay(folder, "2026-12-15", "# one\n")).toBe(false)
  expect(await writeDay(folder, "2026-12-15", "# two\n")).toBe(true)
  expect(gitIn(repo, "log", "--format=%s")).toBe("log: 2026-12-15\nlog: 2026-12-15")
  expect(gitIn(repo, "status", "--porcelain")).toBe("A  todo.md")
  writeFileSync(join(folder, "2026-12-16.md"), "# three\n") // as if its commit had failed
  expect(await writeDay(folder, "2026-12-16", "# three\n")).toBe(true)
  expect(gitIn(repo, "log", "-1", "--format=%s")).toBe("log: 2026-12-16")
})

test("the export skips deleted and empty replies, and a day with only those is nothing", async () => {
  const store = new FakeStore()
  await store.logEntry("log", "2026-12-15", "kept", { entry: "note" })
  const gone = await store.logEntry("log", "2026-12-15", "gone", { entry: "note" })
  store.put({ ...gone, deleted: true, version: gone.version + 1000 })
  const folder = mkdtempSync(join(tmpdir(), "board-log-"))
  expect(await exportDay(store, LOG, folder, "2026-12-15")).toBe("wrote")
  expect(readFileSync(join(folder, "2026-12-15.md"), "utf8")).not.toContain("gone")
})

test("a day whose entries were all deleted loses its file, and the removal is committed (DEV-12668)", async () => {
  const repo = mkdtempSync(join(tmpdir(), "board-notes-"))
  gitIn(repo, "init", "--quiet")
  writeFileSync(join(repo, "todo.md"), "mine")
  gitIn(repo, "add", "todo.md") // staged by Jacob: not the export's to commit
  const folder = join(repo, "log")
  const config = { ...LOG, export: folder }
  const store = new FakeStore()
  const a = await store.logEntry("log", "2026-12-15", "first", { entry: "note" })
  const b = await store.logEntry("log", "2026-12-15", "second", { entry: "note" })
  expect(await exportDay(store, LOG, folder, "2026-12-15")).toBe("wrote")
  store.put({ ...a, deleted: true, version: a.version + 1000 }, { ...b, deleted: true, version: b.version + 1000 })
  expect((await log(["--export"], { store, config })).out).toBe(`log: nothing is logged on 2026-12-15 any more: removed ${folder}/2026-12-15.md\n`)
  expect(existsSync(join(folder, "2026-12-15.md"))).toBe(false)
  expect(gitIn(repo, "log", "--format=%s")).toBe("log: 2026-12-15\nlog: 2026-12-15")
  expect(gitIn(repo, "status", "--porcelain")).toBe("A  todo.md")
  expect(await exportDay(store, LOG, folder, "2026-12-15")).toBe("nothing") // once
  expect(await exportDay(store, LOG, join(repo, "never"), "2026-12-15")).toBe("nothing") // no folder: none made
  expect(existsSync(join(repo, "never"))).toBe(false)
})

test("a removal whose commit failed is committed by the next export; a file never committed is just removed (DEV-12668)", async () => {
  const repo = mkdtempSync(join(tmpdir(), "board-notes-"))
  gitIn(repo, "init", "--quiet")
  const folder = join(repo, "log")
  const store = new FakeStore()
  const gone = async (day: string) => {
    const m = await store.logEntry("log", day, "soon gone", { entry: "note" })
    return () => store.put({ ...m, deleted: true, version: m.version + 1000 })
  }
  const a = await gone("2026-12-14")
  expect(await exportDay(store, LOG, folder, "2026-12-14")).toBe("wrote")
  a()
  const hook = join(repo, ".git", "hooks", "pre-commit")
  writeFileSync(hook, "#!/bin/sh\nexit 1\n")
  chmodSync(hook, 0o755)
  await expect(exportDay(store, LOG, folder, "2026-12-14")).rejects.toThrow() // the removal is staged, not committed
  // and a day whose file was staged but whose commit failed, then all deleted
  const b = await gone("2026-12-13")
  await expect(exportDay(store, LOG, folder, "2026-12-13")).rejects.toThrow()
  b()
  rmSync(hook)
  expect(await exportDay(store, LOG, folder, "2026-12-14")).toBe("removed")
  expect(await exportDay(store, LOG, folder, "2026-12-13")).toBe("removed")
  expect(gitIn(repo, "log", "--format=%s")).toBe("log: 2026-12-14\nlog: 2026-12-14")
  expect(gitIn(repo, "status", "--porcelain")).toBe("")
  expect(await exportDay(store, LOG, folder, "2026-12-14")).toBe("nothing")
})
