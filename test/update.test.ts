// The runner moves itself to new code after a merge (DEV-1071): only for a change to what it loads,
// and only once the new version has taken the lock and run cleanly beside the old one, which stays
// when it doesn't. The new versions are real processes from test/fixtures/.
import {
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import {
  dirname,
  join,
  relative,
  resolve,
} from "node:path"
import {
  backToMain,
  checkoutAt,
  pin,
  pinned,
  prepareNext,
  slots,
} from "../src/checkout"
import {
  lock,
  readStatus,
  readUpdate,
  runnerPid,
  unlock,
  writeUpdate,
} from "../src/requests"
import {
  closeOldTab,
  ownCheckout,
  SCREEN_ONLY,
  SelfUpdate,
  touchesRunner,
  touchesScreen,
  tryHandover,
  type Updatable,
} from "../src/update"
import { runnerAlerts } from "../src/watch"

const fresh = () => realpathSync(mkdtempSync(join(tmpdir(), "board-update-")))

test("what touches the runner: its code, scripts and packages; not the screen alone, tests or docs", () => {
  expect(touchesRunner(["src/runner.ts"])).toBe(true)
  expect(touchesRunner(["src/model.ts"])).toBe(true) // the screen loads it too, but so does the runner
  expect(touchesRunner(["bin/issue"])).toBe(true)
  expect(touchesRunner(["rex/agents.lua"])).toBe(true)
  expect(touchesRunner(["package.json"])).toBe(true)
  expect(touchesRunner(["package-lock.json"])).toBe(true)
  expect(touchesRunner(["src/ui/app.tsx", "src/main.tsx"])).toBe(false)
  expect(touchesRunner(["src/actions.ts"])).toBe(true) // `issue` loads it, from the runner's checkout (DEV-334)
  expect(touchesRunner(["src/watch.ts"])).toBe(true)
  expect(touchesRunner(["README.md", "test/runner.test.ts", ".board/worktree-setup"])).toBe(false)
  expect(touchesRunner(["src/ui/app.tsx", "src/land.ts"])).toBe(true)
  expect(touchesRunner([])).toBe(false)
  // The screen's own check (its top line): its code, not the runner's scripts or tests.
  expect(touchesScreen(["src/ui/app.tsx"])).toBe(true)
  expect(touchesScreen(["bin/issue", "README.md", "test/x.test.ts"])).toBe(false)
})

// The screen-only list must be true: nothing the runner (or its supervisor, or `issue`, which agents
// run from the runner's checkout) imports is in it, or a change to it would never reach the runner.
test("nothing the runner loads is in the screen-only list", () => {
  const root = resolve(import.meta.dir, "..")
  const seen = new Set<string>()
  const ts = new Bun.Transpiler({ loader: "ts" })
  const tsx = new Bun.Transpiler({ loader: "tsx" })
  const walk = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const imp of (file.endsWith(".tsx") ? tsx : ts).scanImports(readFileSync(file, "utf8"))) {
      if (!imp.path.startsWith(".")) continue
      const base = resolve(dirname(file), imp.path)
      const found = [base, `${base}.ts`, `${base}.tsx`].find((p) => statSync(p, { throwIfNoEntry: false })?.isFile()) // src/runner.ts, not the folder src/runner/
      if (found) walk(found)
    }
  }
  walk(join(root, "src/runner-main.ts"))
  walk(join(root, "src/supervise.ts"))
  walk(join(root, "src/issue-main.ts"))
  const loaded = [...seen].map((f) => relative(root, f))
  expect(loaded).toContain("src/runner.ts")
  expect(loaded).toContain("src/runner/context.ts")
  expect(loaded).toContain("src/runner/landing.ts")
  expect(loaded.filter((f) => SCREEN_ONLY.some((r) => r.test(f)))).toEqual([])
})

// ---- the hand-over, with a fake new version (test/fixtures/candidate.ts) under the real supervisor

const trial = join(import.meta.dir, "fixtures/trial.ts")
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Starts a fake new version in `mode`, as the old runner opens its tab. */
function starter(dir: string, mode: string, sha: string, procs: { pid: number }[]) {
  return async () => {
    const p = Bun.spawn([process.execPath, trial, dir, mode, sha], { env: { ...process.env, BOARD_RUNNER_TAKEOVER: String(process.pid) }, stdout: "ignore", stderr: "ignore" })
    procs.push(p)
    return null
  }
}
const fast = { settle: 800, startWithin: 3000, poll: 50 }

test("a new version that takes the lock and runs cleanly takes over: the lock is its, the trial passed", async () => {
  const dir = fresh()
  expect(lock(dir)).toBe(true) // this test is the old runner
  const procs: { pid: number }[] = []
  const r = await tryHandover({ dir, to: "new1", from: "old1", start: starter(dir, "clean", "new1", procs), ...fast })
  expect(r.ok).toBe(true)
  const pid = runnerPid(dir)!
  expect(pid).not.toBe(process.pid)
  expect(alive(pid)).toBe(true)
  expect(readUpdate(dir)).toMatchObject({ to: "new1", from: "old1", phase: "passed", old: process.pid })
  process.kill(pid, "SIGTERM")
  for (const p of procs) await (p as unknown as { exited: Promise<number> }).exited
})

for (const [mode, why] of [
  ["error", "couldn't list agents: boom"],
  ["crash", "TypeError: undefined is not a function"],
  ["never", "it didn't take over within 3 s"],
] as const) {
  test(`a new version that ${mode === "never" ? "never takes the lock" : mode === "error" ? "reports errors" : "crashes"}: the old one keeps the lock and says why`, async () => {
    const dir = fresh()
    expect(lock(dir)).toBe(true)
    const procs: { pid: number; kill?: () => void }[] = []
    const r = await tryHandover({ dir, to: "bad1", from: "old1", start: starter(dir, mode, "bad1", procs), ...fast })
    expect(r).toEqual({ ok: false, why })
    expect(runnerPid(dir)).toBe(process.pid)
    expect(readUpdate(dir)).toMatchObject({ to: "bad1", phase: "failed", error: why })
    for (const p of procs) {
      if (mode === "never") (p as unknown as { kill: () => void }).kill()
      await (p as unknown as { exited: Promise<number> }).exited
    }
    // Stopped, not restarted by its supervisor.
    await Bun.sleep(150)
    expect(runnerPid(dir)).toBe(process.pid)
    unlock(dir)
  })
}

test("a new version whose dotfiles check finds something missing still passes its trial: that fault isn't its own", async () => {
  const dir = fresh()
  expect(lock(dir)).toBe(true)
  const procs: { pid: number }[] = []
  // The trial must outlast a heartbeat that carries the check's result, or it would pass before the
  // fault could be judged (review 1 of the rebase): the check answers 300 ms in, and the real Runner
  // writes a heartbeat once a second, so a 3 s trial sees two or more of them.
  const r = await tryHandover({ dir, to: "new2", from: "old2", start: starter(dir, "lacking", "new2", procs), ...fast, settle: 3000 })
  expect(r.ok).toBe(true)
  expect(readStatus(dir)).toMatchObject({ error: null, missing: ["hunk-open on the PATH"] })
  expect(readUpdate(dir)).toMatchObject({ to: "new2", phase: "passed" })
  process.kill(runnerPid(dir)!, "SIGTERM")
  for (const p of procs) await (p as unknown as { exited: Promise<number> }).exited
}, 20000)

test("a tab that won't open: it fails at once, and the lock never left", async () => {
  const dir = fresh()
  expect(lock(dir)).toBe(true)
  const r = await tryHandover({ dir, to: "x", from: "y", start: async () => { throw new Error("Rex has no server") }, ...fast })
  expect(r).toEqual({ ok: false, why: "its tab didn't open: Rex has no server" })
  expect(runnerPid(dir)).toBe(process.pid)
  expect(runnerAlerts(null, readUpdate(dir))[0]!.text).toBe("the runner didn't move to x: its tab didn't open: Rex has no server")
  unlock(dir)
})

// ---- watching main, end to end with a real repo, the runner's two checkouts and a fake new version

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

function repo() {
  const r = fresh()
  git(r, "init", "-q", "-b", "main")
  git(r, "config", "user.email", "t@t")
  git(r, "config", "user.name", "t")
  mkdirSync(join(r, "src/ui"), { recursive: true })
  writeFileSync(join(r, "src/runner-main.ts"), "// v1\n")
  git(r, "add", ".")
  git(r, "commit", "-qm", "DEV-1: first")
  return r
}
function commit(r: string, file: string, msg: string) {
  mkdirSync(dirname(join(r, file)), { recursive: true })
  writeFileSync(join(r, file), `${msg}\n`)
  git(r, "add", ".")
  git(r, "commit", "-qm", msg)
  return git(r, "rev-parse", "HEAD")
}

function fakeRunner(idle = true) {
  const calls: string[] = []
  const failed: { to: string; why: string; keys: string[] }[] = []
  const r: Updatable = {
    idle: () => idle,
    pause: async () => void calls.push("pause"),
    resume: () => void calls.push("resume"),
    stop: () => void calls.push("stop"),
    updateFailed: async (to, why, keys) => (failed.push({ to, why, keys }), keys[0] ?? null),
  }
  return { r, calls, failed }
}

test("the runner's checkouts: the first at main, a new version in the other, the link moved only by pin", async () => {
  const r = repo()
  const dir = fresh()
  const [a, b] = slots(dir)
  await checkoutAt(r, a, git(r, "rev-parse", "HEAD"), dir, false)
  pin(dir, a)
  expect(pinned(dir)).toBe(a)
  expect(ownCheckout(dir, a)).toBe(true)
  expect(ownCheckout(dir, r)).toBe(false) // one started by hand from the main checkout doesn't move itself
  const sha = commit(r, "src/runner.ts", "DEV-2: runner change")
  expect(await prepareNext(r, dir, sha, false)).toBe(b)
  expect(git(b, "rev-parse", "HEAD")).toBe(sha)
  expect(pinned(dir)).toBe(a) // still the known-good one
  pin(dir, b)
  expect(await prepareNext(r, dir, commit(r, "src/x.ts", "DEV-3"), false)).toBe(a) // and back again
})

async function setUp() {
  const r = repo()
  const dir = fresh()
  const [a, b] = slots(dir)
  await checkoutAt(r, a, git(r, "rev-parse", "HEAD"), dir, false)
  pin(dir, a)
  return { r, dir, a, b }
}

test("main moving with only the screen changed: the runner stays where it is", async () => {
  const { r, dir, a } = await setUp()
  commit(r, "src/ui/app.tsx", "DEV-5: screen only")
  const { r: runner, calls } = fakeRunner()
  let started = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: (c, d, s) => prepareNext(c, d, s, false), start: async () => (started++, null) })
  await u.check()
  expect(started).toBe(0)
  expect(calls).toEqual([])
  expect(pinned(dir)).toBe(a)
})

test("not while it's busy: a merge, review or start in flight waits for an idle moment", async () => {
  const { r, dir, a } = await setUp()
  commit(r, "src/runner.ts", "DEV-6: runner change")
  const { r: runner, calls } = fakeRunner(false)
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: (c, d, s) => prepareNext(c, d, s, false), start: async () => null })
  await u.check()
  expect(calls).toEqual([])
})

test("main moving with a runner change: the new version is tried beside it, takes over, and the link moves", async () => {
  const { r, dir, a, b } = await setUp()
  const sha = commit(r, "src/runner.ts", "DEV-7: runner change")
  expect(lock(dir)).toBe(true)
  const { r: runner, calls } = fakeRunner()
  const procs: { pid: number }[] = []
  const envs: Record<string, string>[] = []
  const u = new SelfUpdate(runner, {
    code: a,
    dir,
    log: () => {},
    prepare: (c, d, s) => prepareNext(c, d, s, false),
    start: async (code, env) => (envs.push(env), expect(code).toBe(b), starter(dir, "clean", sha, procs)()),
    trial: fast,
  })
  await u.check()
  expect(envs).toEqual([{ BOARD_RUNNER_TAKEOVER: String(process.pid), BOARD_RUNNER_TRIAL: sha }])
  expect(calls).toEqual(["pause", "stop"])
  expect(u.handedOver).toBe(true)
  expect(pinned(dir)).toBe(b)
  process.kill(runnerPid(dir)!, "SIGTERM")
  for (const p of procs) await (p as unknown as { exited: Promise<number> }).exited
})

test("a new version that fails: the old one carries on, the merged issue is told, and that commit isn't tried again", async () => {
  const { r, dir, a } = await setUp()
  commit(r, "src/land.ts", "DEV-8: something else")
  const sha = commit(r, "src/runner.ts", "DEV-9: breaks the runner")
  expect(lock(dir)).toBe(true)
  const { r: runner, calls, failed } = fakeRunner()
  const procs: { pid: number }[] = []
  let starts = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: (c, d, s) => prepareNext(c, d, s, false), start: async () => (starts++, starter(dir, "crash", sha, procs)()), trial: fast })
  await u.check()
  expect(calls).toEqual(["pause", "resume"])
  expect(failed).toEqual([{ to: sha, why: "TypeError: undefined is not a function", keys: ["DEV-9", "DEV-8"] }])
  expect(readUpdate(dir)).toMatchObject({ to: sha, phase: "failed", issue: "DEV-9" })
  expect(pinned(dir)).toBe(a)
  expect(runnerPid(dir)).toBe(process.pid)
  await u.check() // the same commit: not again
  expect(starts).toBe(1)
  for (const p of procs) await (p as unknown as { exited: Promise<number> }).exited
  unlock(dir)
})

test("a commit tried and failed by an earlier runner isn't tried again; a later one is", async () => {
  const { r, dir, a } = await setUp()
  const bad = commit(r, "src/runner.ts", "DEV-10: bad")
  writeUpdate({ to: bad, from: "x", phase: "failed", at: Date.now(), old: 1, oldBlock: null, error: "boom" }, dir)
  const { r: runner, calls } = fakeRunner()
  let prepared = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: async () => (prepared++, a), start: async () => { throw new Error("no Rex") }, trial: fast })
  await u.check()
  expect(prepared).toBe(0)
  commit(r, "src/runner.ts", "DEV-11: fixed")
  expect(lock(dir)).toBe(true)
  await u.check()
  expect(prepared).toBe(1)
  expect(calls).toEqual(["pause", "resume"])
  unlock(dir)
})

test("the new runner writes passed for itself when the old one died mid-hand-over, and closes its tab (DEV-1278)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board-update-"))
  const dead = Bun.spawnSync([process.execPath, "-e", ""]).pid
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: dead, oldBlock: "block:old" }, dir)
  const closed: string[] = []
  await closeOldTab(dir, "abc123", dir, async (b) => void closed.push(b), Date.now() + 5000)
  expect(readUpdate(dir)?.phase).toBe("passed")
  expect(closed).toEqual(["block:old"])
  // While the old one is alive and waiting, it's left alone.
  writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: process.pid, oldBlock: "block:old" }, dir)
  await closeOldTab(dir, "abc123", dir, async (b) => void closed.push(b), Date.now() + 50)
  expect(readUpdate(dir)?.phase).toBe("trying")
  expect(closed).toEqual(["block:old"])
})


test("an old runner whose pid a process was given since has gone: its tab is closed at once, not after 5 minutes (DEV-11112)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board-update-"))
  const other = Bun.spawn(["sleep", "30"]) // alive, but not Bun: not the runner that wrote the file
  try {
    writeUpdate({ to: "abc123", from: "000", phase: "trying", at: Date.now(), old: other.pid, oldBlock: "block:old" }, dir)
    const closed: string[] = []
    await closeOldTab(dir, "abc123", dir, async (b) => void closed.push(b), Date.now() + 5000)
    expect(readUpdate(dir)?.phase).toBe("passed")
    expect(closed).toEqual(["block:old"])
  } finally {
    other.kill("SIGKILL")
  }
})

const deadPid = () => Bun.spawnSync([process.execPath, "-e", ""]).pid

test("the old one dying mid-hand-over: the new one moves the link to its own checkout, and the next version goes in the other (DEV-10114)", async () => {
  const { r, dir, a, b } = await setUp()
  const sha = commit(r, "src/runner.ts", "DEV-12: runner change")
  expect(await prepareNext(a, dir, sha, false)).toBe(b)
  writeUpdate({ to: sha, from: "000", phase: "trying", at: Date.now(), old: deadPid(), oldBlock: null }, dir)
  await closeOldTab(dir, sha, b, async () => {}, Date.now() + 5000)
  expect(pinned(dir)).toBe(b)
  expect(readUpdate(dir)?.phase).toBe("passed")
  expect(await prepareNext(b, dir, commit(r, "src/x.ts", "DEV-13"), false)).toBe(a)
  expect(git(b, "rev-parse", "HEAD")).toBe(sha) // the running one untouched
  // The old one died after writing passed but before moving the link: the same.
  pin(dir, b)
  const next = commit(r, "src/y.ts", "DEV-14")
  await checkoutAt(r, a, next, dir, false)
  writeUpdate({ to: next, from: sha, phase: "passed", at: Date.now(), old: deadPid(), oldBlock: null }, dir)
  await closeOldTab(dir, next, a, async () => {}, Date.now() + 5000)
  expect(pinned(dir)).toBe(a)
})

test("a new version never goes in the folder the runner runs from, whatever the link says (DEV-10114)", async () => {
  const { r, dir, a, b } = await setUp()
  const sha = commit(r, "src/runner.ts", "DEV-15")
  await checkoutAt(r, b, sha, dir, false) // it runs from b; the link was left on a
  expect(await prepareNext(b, dir, commit(r, "src/x.ts", "DEV-16"), false)).toBe(a)
  expect(git(b, "rev-parse", "HEAD")).toBe(sha)
})

// Rolling back on purpose (DEV-16822, docs/work.md): Jacob moves main back to the older tag and restarts
// the runner, which then runs main; ahead of the runner, main is the self-update's, with its trial.
test("a restart with main moved back past what the runner ran checks main out in the other slot, for it to run (DEV-16822)", async () => {
  const { r, dir, a, b } = await setUp()
  const v1 = git(r, "rev-parse", "HEAD")
  const ahead = commit(r, "src/runner.ts", "DEV-20: runner change")
  expect(await backToMain(dir, false)).toBeNull() // main ahead: the self-update moves it, not a restart
  expect(pinned(dir)).toBe(a)
  await checkoutAt(r, b, ahead, dir, false) // it updated to the newer version
  pin(dir, b)
  expect(await backToMain(dir, false)).toBeNull() // main at what it runs
  git(r, "reset", "-q", "--hard", v1) // the rollback
  expect(await backToMain(dir, false)).toEqual({ sha: v1, slot: a })
  expect(pinned(dir)).toBe(b) // the restart moves the link, once the runner has stopped
  expect(git(a, "rev-parse", "HEAD")).toBe(v1)
  expect(git(b, "rev-parse", "HEAD")).toBe(ahead) // the folder it runs from untouched
  pin(dir, a)
  expect(await backToMain(dir, false)).toBeNull() // and only once
  // The runner started from there doesn't move itself forward again.
  const { r: runner, calls } = fakeRunner()
  let started = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: (c, d, s) => prepareNext(c, d, s, false), start: async () => (started++, null) })
  await u.check()
  expect(started).toBe(0)
  expect(calls).toEqual([])
  expect(pinned(dir)).toBe(a)
})

test("a runner holding the lock, outside a hand-over, moves a link left on the other checkout back to its own (DEV-10114)", async () => {
  const { r, dir, a, b } = await setUp()
  const sha = commit(r, "src/runner.ts", "DEV-17")
  await checkoutAt(r, b, sha, dir, false)
  const { r: runner } = fakeRunner()
  const u = new SelfUpdate(runner, { code: b, dir, log: () => {}, prepare: async () => { throw new Error("not expected") } })
  // On trial (the old one alive and waiting on it): the link stays on the known-good one.
  const old = Bun.spawn(["sleep", "30"])
  writeUpdate({ to: sha, from: "000", phase: "trying", at: Date.now(), old: old.pid, oldBlock: null }, dir)
  expect(lock(dir)).toBe(true)
  await u.check()
  expect(pinned(dir)).toBe(a)
  old.kill()
  await old.exited
  writeUpdate({ to: sha, from: "000", phase: "failed", at: Date.now(), old: 1, oldBlock: null, error: "boom" }, dir)
  await u.check() // the version a try failed on: neither
  expect(pinned(dir)).toBe(a)
  writeUpdate({ to: sha, from: "000", phase: "passed", at: Date.now(), old: 1, oldBlock: null }, dir)
  await u.check()
  expect(pinned(dir)).toBe(b)
  unlock(dir)
})

test("a failed try on a commit git doesn't know counts as a change: the runner change on main is tried (DEV-11079)", async () => {
  const { r, dir, a } = await setUp()
  commit(r, "src/runner.ts", "DEV-20: runner change")
  writeUpdate({ to: "0123456789abcdef0123456789abcdef01234567", from: "x", phase: "failed", at: Date.now(), old: 1, oldBlock: null, error: "boom" }, dir)
  const { r: runner } = fakeRunner()
  let prepared = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: async () => { prepared++; throw new Error("no slot") }, start: async () => null, trial: fast })
  await u.check()
  expect(prepared).toBe(1)
})

test("git failing to diff what the runner runs against main skips the look; it doesn't start a move (DEV-11079)", async () => {
  const { r, dir, a } = await setUp()
  const sha = commit(r, "src/runner.ts", "DEV-21: runner change")
  // The new commit's src tree goes missing: git still knows main is ahead, but can't diff it.
  const tree = git(r, "rev-parse", `${sha}:src`)
  rmSync(join(r, ".git/objects", tree.slice(0, 2), tree.slice(2)))
  const { r: runner, calls } = fakeRunner()
  const logs: string[] = []
  let prepared = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: (l) => logs.push(l), prepare: async () => (prepared++, a), start: async () => null, trial: fast })
  await u.check()
  expect(prepared).toBe(0)
  expect(calls).toEqual([])
  expect(logs.some((l) => l.startsWith("couldn't look for a new version"))).toBe(true)
})

test("a failed move leaves Needs you once main no longer changes the runner past what it runs; a docs-only merge on top doesn't retry it (DEV-10114)", async () => {
  const { r, dir, a } = await setUp()
  const bad = commit(r, "src/runner.ts", "DEV-18: bad")
  writeUpdate({ to: bad, from: "x", phase: "failed", at: Date.now(), old: 1, oldBlock: null, error: "boom" }, dir)
  const { r: runner } = fakeRunner()
  let prepared = 0
  const u = new SelfUpdate(runner, { code: a, dir, log: () => {}, prepare: async () => (prepared++, a), start: async () => { throw new Error("no Rex") }, trial: fast })
  commit(r, "README.md", "DEV-19: docs")
  await u.check()
  expect(prepared).toBe(0) // the same runner code as the failed try
  expect(runnerAlerts(null, readUpdate(dir))).toHaveLength(1)
  git(r, "revert", "--no-edit", bad)
  await u.check()
  expect(prepared).toBe(0)
  expect(readUpdate(dir)).toBeNull()
  expect(runnerAlerts(null, readUpdate(dir))).toEqual([])
})
