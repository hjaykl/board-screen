// The runner's check of what it needs from the dotfiles (DEV-10490): what is missing, by name; the
// runner's tab and heartbeat (not its error); and docs/architecture.md's table and rex/*.lua's calls
// matching what is checked.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CLI_COMMANDS,
  LIB_FUNCTIONS,
  missingFromDotfiles,
  missingText,
  type Probe,
  SPAWN_ACTION,
} from "../src/dotfiles"
import { readStatus } from "../src/requests"
import { Runner } from "../src/runner"
import { FakeStore } from "./fakes"

const CLI = `local cmd = args.cmd\nif cmd == "is-agent" then\nelseif cmd == "draft" then\nelseif cmd == "send" then\nend`
const all = (o: Partial<Probe> = {}): Probe => ({
  libLacks: async () => [],
  cli: () => CLI,
  actions: async () => ["pick_files", "agent_spawn"],
  hunkOpen: () => `#!/bin/sh\n# HUNK_AGENT: the agent notes go to\n`,
  ...o,
})

test("nothing is missing when the dotfiles have it all", async () => {
  expect(await missingFromDotfiles(all())).toEqual([])
})

test("what is missing is named as Jacob would look for it", async () => {
  expect(await missingFromDotfiles(all({ libLacks: async (names) => names.filter((n) => n === "spawn" || n === "find_session") }))).toEqual(["lib.spawn", "lib.find_session"])
  expect(await missingFromDotfiles(all({ libLacks: async () => null }))).toEqual(["~/.config/rex/agents/lib.lua"])
  expect(await missingFromDotfiles(all({ cli: () => CLI.replace('"draft"', '"peek"') }))).toEqual(["cli.lua's cmd=draft"])
  expect(await missingFromDotfiles(all({ cli: () => null }))).toEqual(["~/.config/rex/agents/cli.lua"])
  expect(await missingFromDotfiles(all({ actions: async () => ["agent_spawn_v2"] }))).toEqual(["Rex's agent_spawn action"])
  expect(await missingFromDotfiles(all({ hunkOpen: () => null }))).toEqual(["hunk-open on the PATH"])
  expect(await missingFromDotfiles(all({ hunkOpen: () => "#!/bin/sh\nhunk diff\n" }))).toEqual(["hunk-open's HUNK_AGENT"])
})

test("lib.lua is asked for every function rex/*.lua calls", async () => {
  let asked: readonly string[] = []
  await missingFromDotfiles(all({ libLacks: async (names) => ((asked = names), []) }))
  const called = new Set<string>()
  const scripts = readdirSync(join(import.meta.dir, "../rex")).filter((f) => f.endsWith(".lua"))
  expect(scripts).toContain("resume.lua")
  for (const f of scripts) {
    for (const m of readFileSync(join(import.meta.dir, "../rex", f), "utf8").matchAll(/\blib\.(\w+)\s*\(/g)) called.add(m[1]!)
  }
  expect(called.size).toBeGreaterThan(4)
  expect([...called].filter((n) => !asked.includes(n))).toEqual([])
})

test("when Rex can't answer, nothing is known: it throws rather than call things missing", async () => {
  await expect(missingFromDotfiles(all({ actions: async () => Promise.reject(new Error("rex: timeout")) }))).rejects.toThrow("rex: timeout")
})

test("docs/architecture.md's table and the check name the same things", () => {
  const doc = readFileSync(join(import.meta.dir, "../docs/architecture.md"), "utf8")
  const section = doc.slice(doc.indexOf("## What it needs from the dotfiles"), doc.indexOf("## What the runner loads"))
  const table = section.split("\n").filter((l) => l.startsWith("|")).join("\n")
  const names = (re: RegExp) => [...new Set([...table.matchAll(re)].map((m) => m[1]!))].sort()
  expect(names(/`lib\.(\w+)/g)).toEqual([...LIB_FUNCTIONS].sort())
  expect(names(/`cmd=(\w+)`/g)).toEqual([...CLI_COMMANDS].sort())
  expect(names(/the `(\w+)` action/g)).toEqual([SPAWN_ACTION])
  expect(table).toContain("HUNK_AGENT")
})

const runner = (dotfiles: () => Promise<string[]>) => {
  const dir = mkdtempSync(join(tmpdir(), "board-dotfiles-"))
  const r = new Runner(new FakeStore([]), { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir }, dir, join(dir, "wt"), { listAgents: async () => [], waits: [], dotfiles })
  return { r, dir }
}

test("the runner says what the dotfiles lack in its tab and its heartbeat, not as its error", async () => {
  const { r, dir } = runner(async () => ["lib.spawn", "hunk-open on the PATH"])
  const said: string[] = []
  const err = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await r.checkDotfiles()).toBe(true)
  } finally {
    console.error = err
  }
  expect(said.join("\n")).toContain(missingText(["lib.spawn", "hunk-open on the PATH"]))
  // A trial fails a new version on any error (src/update.ts): this fault isn't the new version's (review 1).
  expect(r.lastError).toBeNull()
  await r.tick()
  expect(readStatus(dir)).toMatchObject({ error: null, missing: ["lib.spawn", "hunk-open on the PATH"] })
})

test("with nothing missing it says nothing, and the heartbeat says none", async () => {
  const { r, dir } = runner(async () => [])
  expect(await r.checkDotfiles()).toBe(true)
  expect(r.lastError).toBeNull()
  await r.tick()
  expect(readStatus(dir)?.missing).toEqual([])
})

test("a check Rex couldn't answer isn't an error and calls nothing missing: it's asked again later", async () => {
  let calls = 0
  const { r, dir } = runner(async () => (++calls === 1 ? Promise.reject(new Error("Rex has no sessions open")) : ["lib.spawn"]))
  expect(await r.checkDotfiles()).toBe(false)
  expect(r.lastError).toBeNull()
  await r.tick()
  expect(readStatus(dir)?.missing).toEqual([])
  expect(await r.checkDotfiles()).toBe(true)
  await r.tick()
  expect(readStatus(dir)?.missing).toEqual(["lib.spawn"])
})
