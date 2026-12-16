// `npm test` and `npm run check` are replayed from Turborepo's cache when what they depend on hasn't
// changed (DEV-14204, turbo.json, bin/cached). A stale hit is the fault to fear: tests that "pass"
// on code they never ran. So these ask turbo itself (`--dry=json`, which runs nothing and writes no
// cache) for each task's key on a copy of the repo, change one thing, and ask again.

import {
  expect,
  test,
} from "bun:test"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawn } from "node:child_process"

const root = join(import.meta.dir, "..")
const COPIED = [
  ".board",
  "bin",
  "bunfig.toml",
  "docs",
  "package-lock.json",
  "package.json",
  "rex",
  "src",
  "test",
  "tsconfig.json",
  "turbo.json",
]

/** The repo's files in a new temporary folder (no git: the tests' git shim keeps git off the real
 *  repo), its node_modules linked, and two notes that aren't inputs: made up here, so the test
 *  depends on no file it doesn't declare. */
function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-turbo-"))
  for (const f of COPIED) cpSync(join(root, f), join(dir, f), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"))
  writeFileSync(join(dir, "NOTES.md"), "# notes\n")
  writeFileSync(join(dir, "docs/notes.md"), "# notes\n")
  return dir
}

type Keys = { test: string; check: string }

/** Each task's cache key in `dir`, as `npm test` would have turbo work it out (through the copy's
 *  bin/cached), under `env` on top of a plain one. */
function keys(dir: string, env: Record<string, string> = {}): Keys {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NO_COLOR|FORCE_COLOR|CI|TURBO_)/.test(k)))
  // A timeout, so a run that should have been dry can never outlive this test (DEV-14206).
  const r = Bun.spawnSync(["sh", join(dir, "bin/cached"), "test:run", "check:run", "--dry=json"], {
    cwd: dir,
    env: { ...base, BOARD_TURBO_CACHE: join(dir, ".cache"), ...env },
    timeout: 25000,
  })
  if (r.exitCode !== 0) throw new Error(`turbo --dry failed: ${r.stderr.toString()}`)
  const tasks: { taskId: string; hash: string }[] = JSON.parse(r.stdout.toString()).tasks
  const of = (id: string) => tasks.find((t) => t.taskId === id)!.hash
  return { test: of("test:run"), check: of("check:run") }
}

// DEV-14206: in a checkout without turbo (its node_modules linked to a main checkout not installed
// since turbo came), bin/cached's fallback ran `npm run test:run` and dropped --dry=json, so each
// key above ran the whole suite in its copy, which did the same, until the machine had no processes
// left. Given turbo flags it refuses now; a plain `cached <task>` still runs the task.
test("without turbo, bin/cached refuses a run given turbo flags, and runs a plain one", () => {
  const dir = copy()
  rmSync(join(dir, "node_modules"))
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true }) // no turbo in it
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  pkg.scripts["test:run"] = "touch ran"
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg))
  const run = (...args: string[]) => Bun.spawnSync(["sh", join(dir, "bin/cached"), "test:run", ...args], { cwd: dir, timeout: 20000 })
  const dry = run("check:run", "--dry=json")
  expect(dry.exitCode).toBe(2)
  expect(dry.stderr.toString()).toContain("refused rather than run without the cache's flags")
  expect(existsSync(join(dir, "ran"))).toBe(false)
  expect(run().exitCode).toBe(0)
  expect(existsSync(join(dir, "ran"))).toBe(true)
})

// DEV-14824: bin/cached runs the checkout's .board/worktree-setup before every run, so a worktree still
// linked to a main checkout not installed since a landing changed the lockfile, or the landing's own
// rebased worktree, gets the new packages; a setup that fails stops the run. Not under the tests
// (their copies of the repo share the real node_modules), so this one process runs without the marker.
test("bin/cached sets up node_modules before it runs, and a failed setup stops it", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-cached-")))
  for (const d of ["bin", ".board", "node_modules/.bin"]) mkdirSync(join(dir, d), { recursive: true })
  cpSync(join(root, "bin/cached"), join(dir, "bin/cached"))
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { "test:run": "touch ran" } }))
  writeFileSync(join(dir, "package-lock.json"), "{}")
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "TESTS_RUNNING_BOARD_SCREEN")) as Record<string, string>
  const run = (setup: string) => {
    writeFileSync(join(dir, ".board/worktree-setup"), setup)
    return Bun.spawnSync(["sh", join(dir, "bin/cached"), "test:run"], { cwd: dir, env: { ...env, BOARD_REPO: "/the/main/checkout" }, timeout: 20000 })
  }
  const ok = run(`echo "setup in $PWD for $BOARD_REPO" >setup.log\n`)
  expect(ok.exitCode).toBe(0)
  expect(readFileSync(join(dir, "setup.log"), "utf8").trim()).toBe(`setup in ${dir} for /the/main/checkout`)
  expect(existsSync(join(dir, "ran"))).toBe(true)
  rmSync(join(dir, "ran"))
  const failed = run("exit 3\n")
  expect(failed.exitCode).toBe(1)
  expect(failed.stderr.toString()).toContain(".board/worktree-setup failed")
  expect(existsSync(join(dir, "ran"))).toBe(false)
})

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
  edit(dir, "docs/notes.md")
  edit(dir, "NOTES.md")
  expect(keys(dir)).toEqual(was)
})

test("the docs and the hook the tests read are a miss for test, a hit for check", () => {
  const dir = copy()
  let was = keys(dir)
  for (const f of ["docs/architecture.md", "docs/board.md", "docs/keys.md", ".board/worktree-setup"]) {
    edit(dir, f)
    const now = keys(dir)
    expect({ f, test: now.test === was.test, check: now.check === was.check }).toEqual({ f, test: false, check: true })
    was = now
  }
})

// Turbo hashes contents, not modes; bin/cached puts the executable files in the key (BOARD_EXECUTABLES).
test("a script that loses its executable bit is a miss for both", () => {
  const dir = copy()
  const was = keys(dir)
  chmodSync(join(dir, "bin/issue"), 0o644)
  const now = keys(dir)
  expect(now.test).not.toBe(was.test)
  expect(now.check).not.toBe(was.check)
})

// The landing runs the tests with CI=1, workers and reviewers don't, and bun fails test.only and new
// snapshots under CI. CI isn't in the key (or the landing would never share the worker's pass): the
// tests set it themselves, for both runs, so every pass was made under it.
test("both of test's bun runs are under CI=1, and CI from outside doesn't change the key", () => {
  const script: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:run"]
  const runs = script.split("&&")
  expect(runs.length).toBe(2)
  for (const run of runs) expect(run).toMatch(/\bCI=1 (NO_COLOR=1 )?bun test\b/)
  const dir = copy()
  expect(keys(dir, { CI: "1" })).toEqual(keys(dir))
})

test("NO_COLOR is part of test's key", () => {
  const dir = copy()
  const plain = keys(dir)
  const bare = keys(dir, { NO_COLOR: "1" })
  expect(bare.test).not.toBe(plain.test)
  expect(bare.check).toBe(plain.check)
})

// A test that reads a repo file by name (keys.test.ts docs/keys.md, labels.test.ts docs/board.md,
// hooks.test.ts .board/worktree-setup) makes that file an input of `test:run`: without it there,
// editing it would replay a pass. The files in test's folders are looked at too (DEV-15405).
test("every repo file a test reads by name is one of test's inputs", () => {
  const inputs: string[] = JSON.parse(readFileSync(join(root, "turbo.json"), "utf8")).tasks["test:run"].inputs
  const covered = (f: string) => inputs.some((i) => i === f || i === `${f}/**` || (i.endsWith("/**") && f.startsWith(i.slice(0, -2))))
  const read = new Set<string>()
  for (const file of readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f))) {
    for (const line of readFileSync(join(root, "test", file), "utf8").split("\n")) {
      if (!line.includes("import.meta")) continue
      for (const m of line.matchAll(/"([\w./-]+)"/g)) {
        const f = m[1]!.replace(/^(\.\.\/)+/, "")
        if (/^[\w.]/.test(f) && f !== ".." && f !== "turbo.json" && existsSync(join(root, f))) read.add(f)
      }
    }
  }
  expect(read).toContain("docs/keys.md")
  expect([...read].filter((f) => !covered(f))).toEqual([])
})

// turbo exits 0 when it is stopped: `npm test && git commit` carried on after Ctrl-C, and a landing
// merged tests its timeout had cut short. bin/cached runs it through src/stopped-main.ts. SIGTERM
// goes to bin/cached alone, as a timeout's does; SIGINT to its whole process group, as Ctrl-C's does.
test("npm test stopped mid-run fails, with the signal's code", async () => {
  for (const [sig, code, group] of [["SIGTERM", 143, false], ["SIGINT", 130, true]] as const) {
    const dir = copy()
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
    pkg.scripts["test:run"] = "echo started && sleep 30"
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg))
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TURBO_")))
    const p = spawn("sh", [join(dir, "bin/cached"), "test:run"], { cwd: dir, env: { ...base, BOARD_TURBO_CACHE: join(dir, ".cache") }, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    const exited = new Promise<number | null>((resolve) => p.on("exit", (c) => resolve(c)))
    let out = ""
    await new Promise<void>((resolve, reject) => {
      p.stdout!.on("data", (d) => {
        out += d
        if (out.includes("started")) resolve()
      })
      p.on("exit", () => reject(new Error(`it ended before the task started: ${out}`)))
    })
    if (group) process.kill(-p.pid!, sig)
    else p.kill(sig)
    expect({ sig, code: await exited }).toEqual({ sig, code })
    try {
      process.kill(-p.pid!, "SIGKILL") // what's left of it: the sleep
    } catch {}
  }
}, 30000)
