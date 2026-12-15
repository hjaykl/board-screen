// `npm test` and `npm run check` are replayed from Turborepo's cache when what they depend on hasn't
// changed (DEV-14204, turbo.json, bin/cached). A stale hit is the fault to fear: tests that "pass"
// on code they never ran. So these ask turbo itself (`--dry=json`, which runs nothing and writes no
// cache) for each task's key on a copy of the repo, change one thing, and ask again.

import { expect, test } from "bun:test"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const turbo = join(root, "node_modules/.bin/turbo")
const COPIED = ["src", "test", "bin", "rex", ".board", "docs", "package.json", "package-lock.json", "tsconfig.json", "bunfig.toml", "turbo.json", "README.md", "AGENTS.md"]

/** The repo's files in a new temporary folder (no git: the tests' git shim keeps git off the real repo). */
function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-turbo-"))
  for (const f of COPIED) cpSync(join(root, f), join(dir, f), { recursive: true })
  return dir
}

type Keys = { test: string; check: string }

/** Each task's cache key in `dir`, as turbo works it out, under `env` on top of a plain one. */
function keys(dir: string, env: Record<string, string> = {}): Keys {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NO_COLOR|FORCE_COLOR|TURBO_)/.test(k)))
  const r = Bun.spawnSync([turbo, "run", "test:run", "check:run", "--dry=json"], {
    cwd: dir,
    env: { ...base, TURBO_TELEMETRY_DISABLED: "1", TURBO_NO_UPDATE_NOTIFIER: "1", TURBO_CACHE_DIR: join(dir, ".cache"), ...env },
  })
  if (r.exitCode !== 0) throw new Error(`turbo --dry failed: ${r.stderr.toString()}`)
  const tasks: { taskId: string; hash: string }[] = JSON.parse(r.stdout.toString()).tasks
  const of = (id: string) => tasks.find((t) => t.taskId === id)!.hash
  return { test: of("test:run"), check: of("check:run") }
}

const edit = (dir: string, file: string) => writeFileSync(join(dir, file), readFileSync(join(dir, file), "utf8") + "\n// changed\n")

test("the key doesn't depend on the folder, so every worktree shares the cache", () => {
  expect(keys(copy())).toEqual(keys(copy()))
})

test("a change in src/, test/, bin/ or the packages is a miss for both", () => {
  const dir = copy()
  let was = keys(dir)
  for (const f of ["src/labels.ts", "test/labels.test.ts", "bin/test-slot", "package-lock.json"]) {
    edit(dir, f)
    const now = keys(dir)
    expect({ f, test: now.test === was.test, check: now.check === was.check }).toEqual({ f, test: false, check: false })
    was = now
  }
})

test("a change only in a doc the tests don't read is a hit for both", () => {
  const dir = copy()
  const was = keys(dir)
  edit(dir, "docs/agents.md")
  edit(dir, "AGENTS.md")
  expect(keys(dir)).toEqual(was)
})

test("the README, the docs and the hook the tests read are a miss for test, a hit for check", () => {
  const dir = copy()
  let was = keys(dir)
  for (const f of ["README.md", "docs/board.md", "docs/architecture.md", ".board/worktree-setup"]) {
    edit(dir, f)
    const now = keys(dir)
    expect({ f, test: now.test === was.test, check: now.check === was.check }).toEqual({ f, test: false, check: true })
    was = now
  }
})

test("NO_COLOR is part of test's key", () => {
  const dir = copy()
  const plain = keys(dir)
  const bare = keys(dir, { NO_COLOR: "1" })
  expect(bare.test).not.toBe(plain.test)
  expect(bare.check).toBe(plain.check)
})

// A test that reads a repo file by name (keys.test.ts the README, labels.test.ts docs/board.md,
// hooks.test.ts .board/worktree-setup) makes that file an input of `test:run`: without it there,
// editing it would replay a pass.
test("every repo file a test reads by name is one of test's inputs", () => {
  const inputs: string[] = JSON.parse(readFileSync(join(root, "turbo.json"), "utf8")).tasks["test:run"].inputs
  const covered = (f: string) => inputs.some((i) => i === f || i === `${f}/**` || (i.endsWith("/**") && f.startsWith(i.slice(0, -2))))
  const read = new Set<string>()
  for (const file of readdirSync(join(root, "test")).filter((f) => /\.tsx?$/.test(f))) {
    for (const line of readFileSync(join(root, "test", file), "utf8").split("\n")) {
      if (!line.includes("import.meta")) continue
      for (const m of line.matchAll(/"(?:\.\.\/)?([\w./-]+)"/g)) {
        const f = m[1]!.replace(/^\.\.\//, "")
        if (/^[\w.]/.test(f) && f !== ".." && f !== "turbo.json" && existsSync(join(root, f))) read.add(f)
      }
    }
  }
  expect(read).toContain("README.md")
  expect([...read].filter((f) => !covered(f))).toEqual([])
})
