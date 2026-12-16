// Approving merges (DEV-184): landing a branch on main in throwaway repos, and the runner's side of
// an approval with the board faked (no network, no panes).
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  lstatSync,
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
import {
  commands,
  land,
  LandError,
  leakCheck,
  queuesItself,
  tail,
  testCommand,
} from "../src/land"
import { leakRules } from "../src/leak"
import {
  isOn,
  needsYou,
  reviewFacts,
} from "../src/model"
import {
  enter,
  release,
  tryTake,
} from "../src/slots"
import {
  landedText,
  notLandedForWorker,
} from "../src/notes"
import { Runner } from "../src/runner"
import { notesWarning } from "../src/actions"
import {
  diffStat,
  diffText,
  ensure,
  parseShortstat,
} from "../src/worktrees"
import {
  FakeStore,
  issue,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
process.env.GIT_CONFIG_GLOBAL = "/dev/null"
for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim()
const commit = (cwd: string, file: string, text: string, msg = file) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", msg)
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-land-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string

// A repo with main checked out, and a worktree on issue-1 with one commit of work.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  commit(repo, "a", "1\n", "first")
  wt = (await ensure(repo, "issue-1", null, root))!.path
  commit(wt, "b", "work\n", "the work")
})

test("an approved branch is rebased onto main, tested and fast-forwarded", async () => {
  commit(repo, "c", "meanwhile\n", "main moved on")
  const was = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-1", push: false, test: "test -f b && test -f c" })
  expect(r).toMatchObject({ base: "main", was, commits: 1, test: "test -f b && test -f c", pushed: false })
  expect(git(repo, "rev-parse", "main")).toBe(r.to)
  expect(git(repo, "rev-parse", "issue-1")).toBe(r.to)
  expect(git(repo, "rev-parse", "main~1")).toBe(was) // rebased: a line, no merge commit
  expect(existsSync(join(repo, "b"))).toBe(true) // the main checkout follows
  expect(landedText("issue-1", r)).toContain("issue-1 rebased onto main, the tests passed (`test -f b && test -f c`)")
})

test("git's hooks never see the runner's board secret while landing, even from a committed core.hooksPath (DEV-11013)", async () => {
  const leak = join(tmp, `leaked-by-post-rewrite-${n}`)
  mkdirSync(join(wt, ".githooks"))
  writeFileSync(join(wt, ".githooks", "post-rewrite"), `#!/bin/sh\nprintf '%s' "$BOARD_TOKEN$BOARD_URL" >> '${leak}'\n`, { mode: 0o755 })
  git(wt, "add", ".githooks")
  git(wt, "commit", "-qm", "hooks on the branch")
  git(repo, "config", "core.hooksPath", ".githooks")
  commit(repo, "c", "meanwhile\n", "main moved on") // so the rebase rewrites the branch's commits
  expect(process.env.BOARD_TOKEN).toBeTruthy()
  await land({ root, repo, branch: "issue-1", push: false, test: "none" })
  expect(existsSync(leak)).toBe(true) // the hook ran
  expect(readFileSync(leak, "utf8")).toBe("")
})

test("a rebase that conflicts lands nothing and leaves the branch as it was", async () => {
  commit(wt, "a", "theirs\n", "edit a on the branch")
  commit(repo, "a", "ours\n", "edit a on main")
  const main = git(repo, "rev-parse", "main")
  const branch = git(repo, "rev-parse", "issue-1")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e).toBeInstanceOf(LandError)
  expect(e.step).toBe("rebase")
  expect(e.message).toContain("conflicts in a")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(git(repo, "rev-parse", "issue-1")).toBe(branch)
  expect(git(wt, "status", "--porcelain")).toBe("") // the rebase was undone
})

test("tests that fail land nothing", async () => {
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "echo 'FAIL: one' && exit 1" }).catch((e) => e)
  expect(e.step).toBe("tests")
  expect(e.output).toContain("FAIL: one")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(notLandedForWorker({ key: "DEV-1", branch: "issue-1", onto: "main", error: e, cli: "issue" })).toContain("FAIL: one")
})

// turbo exited 0 when stopped (DEV-14204): a landing then merged tests it had cut short.
test("tests stopped at their timeout land nothing, even when they exit 0 on the signal", async () => {
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "trap 'exit 0' TERM; echo started; while :; do sleep 0.05; done", testTimeout: 500 }).catch((e) => e)
  expect(e.step).toBe("tests")
  expect(e.output).toContain("started")
  expect(e.output).toContain("stopped after")
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

/** Whether a process is still running, waiting (up to 10 s) for one that is stopping. */
async function stillRuns(pid: number): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return false
    }
    await Bun.sleep(50)
  }
  return true
}

// The timeout stopped only the shell, and the tests under it ran on after the slot was given back
// (DEV-13679): it stops the command's whole process group.
test("tests stopped at their timeout are stopped with every process under them", async () => {
  const main = git(repo, "rev-parse", "main")
  const pid = join(tmp, `sleep-${n}.pid`)
  const e = await land({ root, repo, branch: "issue-1", push: false, test: `sleep 20 & echo $! > ${pid}; wait`, testTimeout: 500 }).catch((e) => e)
  const sleeper = Number(readFileSync(pid, "utf8"))
  const runs = await stillRuns(sleeper)
  if (runs) process.kill(sleeper, "SIGKILL")
  expect(e.step).toBe("tests")
  expect(e.output).toContain("stopped after")
  expect(runs).toBe(false)
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

// A test process that ignores the stop keeps the output pipes open: the landing must not wait for it
// (review 4 of DEV-14204, when the timeout stopped closing them).
test("tests stopped at their timeout land nothing while a process under them ignores the stop", async () => {
  const main = git(repo, "rev-parse", "main")
  const pid = join(tmp, `sleep-${n}.pid`)
  const e = await land({ root, repo, branch: "issue-1", push: false, test: `(trap '' TERM; exec sleep 20) & echo $! > ${pid}; wait`, testTimeout: 500 }).catch((e) => e)
  const sleeper = Number(readFileSync(pid, "utf8"))
  let alive = true
  try {
    process.kill(sleeper, 0)
  } catch {
    alive = false
  }
  try {
    process.kill(sleeper, "SIGKILL")
  } catch {}
  expect(e.step).toBe("tests")
  expect(e.output).toContain("stopped after")
  expect(alive).toBe(true) // it refused while the tests still ran, not once they had ended
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

// A runner that exits mid-landing (`issue runner restart` sends it TERM, and it exits): land() in a
// process of its own that exits on TERM, as the runner does (DEV-13679 review 1).
const lander = join(tmp, "lander.ts")
writeFileSync(lander, `import { land } from ${JSON.stringify(join(import.meta.dir, "../src/land"))}\nprocess.on("SIGTERM", () => process.exit(0))\nawait land(JSON.parse(process.argv[2]!))\n`)
const landElsewhere = (o: object) => Bun.spawn([process.execPath, lander, JSON.stringify(o)], { env: process.env, stdout: "ignore", stderr: "ignore" })
async function until(file: string) {
  for (let i = 0; i < 300 && !(existsSync(file) && readFileSync(file, "utf8").trim()); i++) await Bun.sleep(50)
  return readFileSync(file, "utf8").trim()
}

test("a runner that exits while the tests run stops them", async () => {
  const pid = join(tmp, `sleep-${n}.pid`)
  const p = landElsewhere({ root, repo, branch: "issue-1", push: false, test: `sleep 30 & echo $! > ${pid}; wait` })
  const sleeper = Number(await until(pid))
  p.kill("SIGTERM")
  await p.exited
  const runs = await stillRuns(sleeper)
  if (runs) process.kill(sleeper, "SIGKILL")
  expect(runs).toBe(false)
})

test("a runner that exits while git rebases leaves it to finish, and the next landing goes ahead", async () => {
  const started = join(tmp, `rewrite-started-${n}`)
  const done = join(tmp, `rewrite-done-${n}`)
  writeFileSync(join(repo, ".git", "hooks", "post-rewrite"), `#!/bin/sh\necho 1 > '${started}'\nsleep 1\necho 1 > '${done}'\n`, { mode: 0o755 })
  commit(repo, "c", "meanwhile\n", "main moved on") // so the rebase rewrites the branch's commits
  const p = landElsewhere({ root, repo, branch: "issue-1", push: false, test: "none" })
  await until(started)
  p.kill("SIGTERM")
  await p.exited
  expect(await until(done)).toBe("1") // the rebase's hook ran to its end
  for (let i = 0; i < 200 && existsSync(join(repo, ".git", "worktrees", "issue-1", "rebase-merge")); i++) await Bun.sleep(50)
  const r = await land({ root, repo, branch: "issue-1", push: false, test: "none" })
  expect(git(repo, "rev-parse", "main")).toBe(r.to)
  expect(existsSync(join(repo, "b"))).toBe(true)
})

test("uncommitted work in the issue's worktree stops it", async () => {
  writeFileSync(join(wt, "loose"), "x")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e.step).toBe("dirty")
})

test("main's checkout with changes to the files that land stops it before anything moves", async () => {
  writeFileSync(join(repo, "b"), "mine\n") // untracked there, and the branch adds b
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e.step).toBe("main")
  expect(e.message).toContain("b")
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("with push it goes to origin first; a refused push lands nothing", async () => {
  const bare = join(tmp, `origin-${n}.git`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare)
  git(repo, "push", "-q", "origin", "main")
  const r = await land({ root, repo, branch: "issue-1", push: true, test: "none" })
  expect(r.pushed).toBe(true)
  expect(git(bare, "rev-parse", "main")).toBe(r.to)

  // Someone else pushed meanwhile: the push is refused, and main here stays.
  const other = join(tmp, `other-${n}`)
  git(tmp, "clone", "-q", bare, other)
  commit(other, "z", "theirs\n")
  git(other, "push", "-q", "origin", "main")
  const w2 = (await ensure(repo, "issue-2", null, root))!.path
  commit(w2, "d", "more\n")
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-2", push: true, test: "none" }).catch((e) => e)
  expect(e.step).toBe("push")
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("a sub-issue lands on its parent's branch, never on main with the parent's work", async () => {
  // issue-1 (the parent) has unreviewed work; issue-2 was cut from it and adds its own.
  const sub = (await ensure(repo, "issue-2", "issue-1", root))!.path
  commit(sub, "s", "sub\n", "the sub-issue's work")
  commit(wt, "p", "more\n", "the parent's later work") // so this is a rebase, not a plain fast-forward
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-2", parent: "issue-1", push: true, test: "none" })
  expect(r).toMatchObject({ base: "issue-1", commits: 1, pushed: false }) // only its own commit; a parent's branch isn't pushed
  expect(git(repo, "rev-parse", "issue-1")).toBe(r.to)
  expect(existsSync(join(wt, "s"))).toBe(true) // the parent's worktree follows
  expect(git(repo, "rev-parse", "main")).toBe(main)
  // A parent with no branch of its own: main, as its branch was cut from there.
  const lone = (await ensure(repo, "issue-4", null, root))!.path
  commit(lone, "l", "x\n")
  expect((await land({ root, repo, branch: "issue-4", parent: "issue-99", push: false, test: "none" })).base).toBe("main")
})

test("approving a sub-issue lands it on its parent's branch", async () => {
  const sub = (await ensure(repo, "issue-2", "issue-1", root))!.path
  commit(sub, "s", "sub\n")
  // The parent, DEV-5, is on issue-1 by its branch label (DEV-12673: the label, not its number, names it).
  const b = board({ branch: "issue-2", parent: "5" }, { test: "none" })
  b.put(task("5", { status: "progress", branch: "issue-1", project: "p" }))
  const r = new Runner(b, CONFIG(repo))
  const main = git(repo, "rev-parse", "main")
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(b.posted.at(-1)?.text).toContain("issue-2 rebased onto issue-1")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(git(repo, "rev-parse", "issue-1")).toBe(git(repo, "rev-parse", "issue-2"))
})

test("two issues whose parent labels name each other both land on main, as the screen shows them cards of their own (DEV-12532)", async () => {
  // 1 says its parent is 5 and 5 says its parent is 1, a slip when labelling by hand; both have work.
  const other = (await ensure(repo, "issue-5", null, root))!.path
  commit(other, "o", "other\n", "5's work")
  const b = board({ parent: "5" }, { test: "none" })
  b.put(task("5", { status: "review", review: "you", branch: "issue-5", project: "p", agent: "claude", parent: "DEV-1" }))
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(b.posted.at(-1)?.text).toContain("issue-1 rebased onto main")
  expect(git(repo, "rev-parse", "issue-5")).not.toBe(git(repo, "rev-parse", "issue-1")) // not landed on 5's branch
  await r.approve(b.issue("5"), repo)
  await r.landed()
  expect(b.labels("5").status).toBe("done")
  expect(b.posted.at(-1)?.text).toContain("issue-5 rebased onto main")
  expect(git(repo, "ls-tree", "--name-only", "main").split("\n")).toEqual(["a", "b", "o"]) // main has both
})

test("its tests take a test slot ahead of the agents' runs waiting, and give it back (DEV-13285)", async () => {
  const dir = join(tmp, `slots-${n}`)
  const agent = enter(dir, "issue-12333", false) // a run that holds the one slot (this process: it runs)
  expect(tryTake(dir, agent, 1).taken).toBe(true)
  const waiter = enter(dir, "issue-12676", false) // and one that came before the landing
  // The tests run in the slot, held by the landing, and a test script's own bin/test-slot runs in it.
  const p = land({ root, repo, branch: "issue-1", push: false, slots: { dir, n: 1 }, test: `grep -q '"landing"' ${dir}/held-0-*.json && test "$TEST_SLOT_HELD" = 1` })
  while (!readdirSync(dir).some((f) => f.startsWith("wait-0-"))) await Bun.sleep(10) // the landing waits
  release(dir, agent)
  expect(tryTake(dir, waiter, 1).taken).toBe(false) // the landing goes first
  expect(await p).toMatchObject({ commits: 1 })
  expect(tryTake(dir, waiter, 1).taken).toBe(true) // and gave it back
})

test("a test command queues itself when the script it runs starts with bin/test-slot, or names only scripts that do (DEV-14324)", () => {
  const d = join(tmp, `queues-${n}`)
  mkdirSync(d)
  const scripts = (s: Record<string, string>) => writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: s }))
  expect(queuesItself(d, "npm test")).toBe(false) // no package.json
  // board-screen's own: test is the cache, whose task goes through bin/test-slot
  scripts({ test: "bin/cached test:run", "test:run": "bin/test-slot --evidence sh -c 'bun test && bun test test/frames'", check: "bin/cached check:run", "check:run": "bin/test-slot tsc --noEmit" })
  for (const c of ["npm test", "npm t", "npm run test", "bun run test", "[ -d node_modules ] || npm ci --no-audit --no-fund; npm test", "npm run check"]) expect(queuesItself(d, c)).toBe(true)
  for (const c of ["bun test", "npm test && npm run check", "make test", "npm run lint"]) expect(queuesItself(d, c)).toBe(false)
  scripts({ test: "/abs/bin/test-slot bun test" })
  expect(queuesItself(d, "npm test")).toBe(true)
  scripts({ test: "bun test" }) // another repo's tests
  expect(queuesItself(d, "npm test")).toBe(false)
  scripts({ test: "bin/test-slot bun test; bun run e2e" }) // the shell runs e2e after bin/test-slot, outside its slot
  expect(queuesItself(d, "npm test")).toBe(false)
  scripts({ test: "bin/test-slot bun test && bun run e2e" })
  expect(queuesItself(d, "npm test")).toBe(false)
  scripts({ test: "bin/test-slot sh -c \"bun test && bun run e2e\"" }) // all of it inside
  expect(queuesItself(d, "npm test")).toBe(true)
  scripts({ test: "npm run unit && bun run e2e", unit: "bin/test-slot bun test" }) // e2e runs outside a slot
  expect(queuesItself(d, "npm test")).toBe(false)
  scripts({ test: "npm run unit && npm run e2e", unit: "bin/test-slot bun test", e2e: "test-slot bun e2e" })
  expect(queuesItself(d, "npm test")).toBe(true)
  scripts({ test: "npm run test", loop: "npm run loop" }) // a script that names itself
  expect(queuesItself(d, "npm test")).toBe(false)
  expect(queuesItself(d, "npm run loop")).toBe(false)
  scripts({ test: "echo toString constructor" })
  expect(queuesItself(d, "npm test")).toBe(false)
})

test("a script's commands end at an unquoted ;, &, | or line break (DEV-14324)", () => {
  expect(commands("bin/test-slot --evidence sh -c 'bun test && bun test test/frames'")).toEqual(["bin/test-slot --evidence sh -c 'bun test && bun test test/frames'"])
  expect(commands("a; b && c || d | e & f\ng")).toEqual(["a", "b", "c", "d", "e", "f", "g"])
  expect(commands('t "x; \\" y" z\\; w; v')).toEqual(['t "x; \\" y" z\\; w', "v"])
  expect(commands("t 'a\\'; b")).toEqual(["t 'a\\'", "b"])
})

const testSlot = join(import.meta.dir, "..", "bin", "test-slot")
/** issue-1 with a package.json of these scripts, committed, so the landing's tests are `npm test`. */
function scriptsOnBranch(scripts: Record<string, string>) {
  writeFileSync(join(wt, "package.json"), JSON.stringify({ scripts }))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "scripts")
}

test("tests that queue themselves and replay from the cache wait for no test slot, even with every slot busy (DEV-14324)", async () => {
  const dir = join(tmp, `slots-${n}`)
  const agent = enter(dir, "issue-12333", false) // holds the one slot
  expect(tryTake(dir, agent, 1).taken).toBe(true)
  // A stand-in for bin/cached replaying a pass: test:run, through bin/test-slot, never runs.
  writeFileSync(join(wt, "replay"), "#!/bin/sh\necho 'cache hit, replaying logs'\n", { mode: 0o755 })
  scriptsOnBranch({ test: "./replay test:run", "test:run": `${testSlot} sh -c 'exit 1'` })
  const r = await land({ root, repo, branch: "issue-1", push: false, slots: { dir, n: 1 }, test: "npm test", testTimeout: 20000 })
  expect(r).toMatchObject({ commits: 2, test: "npm test" })
  expect(readdirSync(dir).filter((f) => f.startsWith("wait-") || f.startsWith("held-0-"))).toEqual([]) // never queued
  release(dir, agent)
})

test("tests that queue themselves and really run wait in bin/test-slot as the landing, ahead of the agents' runs waiting (DEV-14324)", async () => {
  const dir = join(tmp, `slots-${n}`)
  const agent = enter(dir, "issue-12333", false)
  expect(tryTake(dir, agent, 1).taken).toBe(true)
  const waiter = enter(dir, "issue-12676", false) // came before the landing
  // In the slot: held as the landing's, and a bin/test-slot inside runs in it, not in the landing's queue.
  scriptsOnBranch({ test: `${testSlot} sh -c 'grep -q "\"landing\"" ${dir}/held-0-*.json && test "$TEST_SLOT_HELD" = 1 && test -z "$TEST_SLOT_LANDING$TEST_SLOTS"'` })
  const p = land({ root, repo, branch: "issue-1", push: false, slots: { dir, n: 1 }, test: "npm test", testTimeout: 20000 })
  let first: string | undefined
  while (!(first = readdirSync(dir).find((f) => f.startsWith("wait-0-")))) await Bun.sleep(10) // first in line
  expect(JSON.parse(readFileSync(join(dir, first), "utf8"))).not.toMatchObject({ pid: process.pid }) // bin/test-slot's, not the landing's
  release(dir, agent)
  expect(await p).toMatchObject({ commits: 2 })
  expect(tryTake(dir, waiter, 1).taken).toBe(true) // and gave it back
})

test("the wait of tests that queue themselves doesn't count against their timeout (DEV-14324 review 1)", async () => {
  const dir = join(tmp, `slots-${n}`)
  const agent = enter(dir, "issue-12333", false)
  expect(tryTake(dir, agent, 1).taken).toBe(true)
  scriptsOnBranch({ test: `${testSlot} sh -c 'sleep 1'` })
  const p = land({ root, repo, branch: "issue-1", push: false, slots: { dir, n: 1 }, test: "npm test", testTimeout: 2000 })
  while (!readdirSync(dir).some((f) => f.startsWith("wait-0-"))) await Bun.sleep(10)
  await Bun.sleep(3000) // waits past the timeout
  release(dir, agent)
  expect(await p).toMatchObject({ commits: 2 })
  expect(readdirSync(dir).filter((f) => f.startsWith("landing-"))).toEqual([]) // its mark is cleared up
})

test("once tests that queue themselves hold their slot, their timeout counts: tests that run past it fail (DEV-14324 review 1)", async () => {
  const dir = join(tmp, `slots-${n}`)
  scriptsOnBranch({ test: `${testSlot} sh -c 'sleep 20'` })
  const err = await land({ root, repo, branch: "issue-1", push: false, slots: { dir, n: 1 }, test: "npm test", testTimeout: 1500 }).catch((e) => e)
  expect(err).toMatchObject({ step: "tests" })
  expect(err.output).toContain("stopped after 2s")
})

test("a missing branch is refused; one with nothing new is already landed, untouched", async () => {
  expect((await land({ root, repo, branch: "issue-9", push: false }).catch((e) => e)).message).toContain("no branch issue-9")
  git(repo, "branch", "issue-3")
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-3", push: false, test: "exit 1" })
  expect(r).toMatchObject({ base: "main", to: main, was: main, commits: 0, test: null, pushed: false, already: true })
  expect(landedText("issue-3", r)).toContain("already on main")
  expect(existsSync(join(root, "proj", "issue-3"))).toBe(false) // no worktree made for it
})

test("a branch merged into main but not pushed: main is pushed when the project pushes", async () => {
  const bare = join(tmp, `bare-already-${n}`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare)
  git(repo, "push", "-q", "origin", "main")
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it, and didn't push
  const r = await land({ root, repo, branch: "issue-1", push: true, test: "none" })
  expect(r).toMatchObject({ already: true, pushed: true })
  expect(git(bare, "rev-parse", "main")).toBe(git(repo, "rev-parse", "issue-1"))
  expect(landedText("issue-1", r)).toContain("pushed to origin")
})

test("commits already on main under other hashes land as already there", async () => {
  git(repo, "cherry-pick", "issue-1")
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-1", push: false, test: "exit 1" })
  expect(r).toMatchObject({ commits: 0, already: true, to: main })
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("the project's tests: its test script (installing first), else make test, else none", () => {
  const d = join(tmp, "pkg")
  mkdirSync(d)
  expect(testCommand(d)).toBeNull()
  writeFileSync(join(d, "Makefile"), "build:\n\ttrue\ntest:\n\ttrue\n")
  expect(testCommand(d)).toBe("make test")
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }))
  writeFileSync(join(d, "package-lock.json"), "{}")
  expect(testCommand(d)).toBe("[ -d node_modules ] || npm ci --no-audit --no-fund; npm test")
  writeFileSync(join(d, "bun.lock"), "")
  expect(testCommand(d)).toBe("[ -d node_modules ] || bun install --frozen-lockfile; bun run test")
})

test("the diff's size", async () => {
  expect(parseShortstat(" 4 files changed, 120 insertions(+), 3 deletions(-)")).toEqual({ files: 4, added: 120, removed: 3 })
  expect(parseShortstat(" 1 file changed, 1 insertion(+)")).toEqual({ files: 1, added: 1, removed: 0 })
  expect(diffText({ files: 1, added: 1, removed: 0 })).toBe("+1 −0 · 1 file")
  expect(await diffStat(repo, "issue-1", "main")).toEqual({ files: 1, added: 1, removed: 0 })
  expect(await diffStat(repo, "issue-9", "main")).toBeNull()
  expect(tail("a\n".repeat(100), 3)).toBe("a\na\na")
})

// ---- the runner's side

// DEV-1 in Jacob's review, in project p (its root's labels: `settings`).
const board = (labels: Labels = {}, settings: Labels = {}) => new FakeStore([project("90", "p", settings), task("1", { status: "review", review: "you", branch: "issue-1", project: "p", agent: "claude", ...labels })])
const CONFIG = (cwd: string) => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd })

test("approving lands it and moves it to Done, which clears up its worktree", async () => {
  const b = board({}, { test: "test -f b" })
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  expect(b.labels("1").merge).toBe("running")
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(b.labels("1").merge).toBeUndefined()
  expect(b.labels("1").review).toBeUndefined()
  expect(b.posted.at(-1)?.text).toContain("**Approved and merged**")
  expect(git(repo, "rev-parse", "main")).toBe(git(repo, "rev-parse", "issue-1"))
  expect(existsSync(wt)).toBe(false) // cleared up; the branch stays
})

test("a landing goes in today's log as the issue done, when its task completes (DEV-12637)", async () => {
  const b = board({}, { test: "test -f b" })
  const r = new Runner(b, { ...CONFIG(repo), log: { channel: "log", export: null } })
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.posted.filter((p) => p.labels?.entry)).toEqual([])
  await r.complete(b.issue("1")) // as the next look does, for an issue in Done
  expect(b.posted.filter((p) => p.labels?.entry).map((p) => [p.text, p.labels])).toEqual([[`DEV-1 ${b.issue("1").title}: merged into main (1 commit)`, { entry: "done", project: "p", author: "runner" }]])
})

// The repo's landed hook (DEV-14321): a landing moves the main checkout's files, not what they drive
// (its node_modules), so the repo gets to set that right there.
test("after a landing the repo's landed hook runs in main's checkout, told what moved; one that fails is said, and it has landed", async () => {
  mkdirSync(join(repo, ".board"))
  // the hook installs main's packages again, as board-screen's does when the lockfile changed
  writeFileSync(join(repo, ".board/landed"), '#!/bin/sh\necho "$(pwd) $BOARD_REPO $BOARD_EVENT $BOARD_BRANCH $BOARD_FROM $BOARD_TO" >>../landed.txt\nrm -rf node_modules && mkdir node_modules && echo new >node_modules/v\n')
  writeFileSync(join(repo, ".gitignore"), "node_modules\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "the hook")
  mkdirSync(join(repo, "node_modules"))
  writeFileSync(join(repo, "node_modules/v"), "old\n")
  // the runner's checkout, set up before DEV-14321, links main's node_modules
  const slot = join(process.env.BOARD_SCREEN_STATE!, "runner", "a")
  mkdirSync(slot, { recursive: true })
  symlinkSync(join(repo, "node_modules"), join(slot, "node_modules"))
  try {
    const was = git(repo, "rev-parse", "main")
    const b = board({}, { test: "none" })
    const r = new Runner(b, CONFIG(repo))
    await r.approve(b.issue("1"), repo)
    await r.landed()
    expect(b.labels("1").status).toBe("done")
    const to = git(repo, "rev-parse", "main")
    expect(readFileSync(join(repo, "../landed.txt"), "utf8")).toBe(`${repo} ${repo} landed main ${was} ${to}\n`)
    expect(r.lastError).toBeNull()
    expect(readFileSync(join(repo, "node_modules/v"), "utf8")).toBe("new\n")
    expect(lstatSync(join(slot, "node_modules")).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(slot, "node_modules/v"), "utf8")).toBe("old\n") // the known-good runner's packages stay
  } finally {
    rmSync(join(process.env.BOARD_SCREEN_STATE!, "runner"), { recursive: true, force: true })
  }

  // a failing one: the heartbeat says so, with its log; the issue landed all the same
  writeFileSync(join(repo, ".board/landed"), "#!/bin/sh\necho broken; exit 4\n")
  git(repo, "commit", "-qam", "a broken hook")
  const wt2 = (await ensure(repo, "issue-2", null, root))!.path
  commit(wt2, "d", "more\n", "more work")
  const b2 = new FakeStore([project("90", "p", { test: "none" }), task("2", { status: "review", review: "you", branch: "issue-2", project: "p", agent: "claude" })])
  const r2 = new Runner(b2, CONFIG(repo))
  await r2.approve(b2.issue("2"), repo)
  await r2.landed()
  expect(b2.labels("2").status).toBe("done")
  expect(r2.lastError).toContain("proj's landed hook (.board/landed) failed in")
  expect(r2.lastError).toContain("with exit 4; see ")
})

test("a branch already on main, or one landing on its parent's branch, doesn't run the landed hook", async () => {
  mkdirSync(join(repo, ".board"))
  writeFileSync(join(repo, ".board/landed"), "#!/bin/sh\ntouch ../ran\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "the hook")
  git(wt, "rebase", "-q", "main")
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it
  const b = board({}, { test: "none" })
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(existsSync(join(repo, "../ran"))).toBe(false)

  // land() names main's checkout only when it fast-forwarded main
  git(repo, "branch", "parent")
  const sub = (await ensure(repo, "issue-3", "parent", root))!.path
  commit(sub, "e", "sub\n", "sub work")
  expect((await land({ root, repo, branch: "issue-3", parent: "parent", push: false, test: "none" })).checkout).toBeNull()
  const top = (await ensure(repo, "issue-4", null, root))!.path
  commit(top, "f", "top\n", "top work")
  expect((await land({ root, repo, branch: "issue-4", push: false, test: "none" })).checkout).toBe(repo)
})

test("approving a branch already on main ends in Done, as a merge would", async () => {
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it
  const main = git(repo, "rev-parse", "main")
  const b = board({}, { test: "exit 1" }) // never run
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(b.labels("1").merge).toBeUndefined()
  expect(b.labels("1").waiting).toBeUndefined()
  expect(b.posted.some((p) => p.text.includes("didn't merge"))).toBe(false)
  expect(b.posted.find((p) => p.labels?.kind === "merged")?.text).toContain("issue-1 is already on main")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(existsSync(wt)).toBe(false) // cleared up
})

test("tests that fail send it back to In Progress with the error in the thread", async () => {
  const b = board({}, { test: "echo broken; exit 1" })
  const r = new Runner(b, CONFIG(repo))
  const main = git(repo, "rev-parse", "main")
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("progress")
  expect(b.labels("1").review).toBeUndefined()
  expect(b.labels("1").waiting).toBe("you") // its agent isn't running here
  expect(b.posted.at(-1)?.text).toContain("**Approved, but it didn't merge**")
  expect(b.posted.at(-1)?.text).toContain("broken")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(existsSync(wt)).toBe(true)
})

test("main's checkout in the way is Jacob's to sort out: it stays in his review", async () => {
  writeFileSync(join(repo, "b"), "in the way\n")
  const b = board({}, { test: "none" })
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("review")
  expect(b.labels("1").waiting).toBe("you")
  expect(b.labels("1").merge).toBeUndefined()
})

test("with pull requests on, approving never lands on main: its agent writes the PR's description, and without one it's Jacob's", async () => {
  // review.team is prs's name before DEV-12608, read as prs for one release. The opening itself is
  // test/pr.test.ts's.
  for (const settings of [{ prs: "on" }, { "review.team": "pr" }]) {
    const b = board({}, settings)
    const r = new Runner(b, CONFIG(repo))
    const main = git(repo, "rev-parse", "main")
    await r.approve(b.issue("1"), repo)
    await r.landed()
    expect(b.labels("1")).toMatchObject({ status: "review", review: "you", waiting: "you" })
    expect(b.posted.at(-1)!.text).toContain("its agent isn't running")
    expect(git(repo, "rev-parse", "main")).toBe(main)
  }
})

// ---- DEV-12676: the leak check, before what would be pushed is

const RULES = leakRules(["DEV", "OPS"], "https://board.example.dev/api")
const leakOf = (o: { repo: string; branch: string }) => leakCheck({ ...o, rules: RULES }).then(() => null, (e: LandError) => e)

test("the leak check reads each commit's message and the lines it adds, not what it removes", async () => {
  expect(await leakOf({ repo, branch: "issue-1" })).toBeNull()
  commit(repo, "old", "// DEV-3 from before\n", "DEV-3: on main already") // main's own history isn't the branch's
  git(wt, "rebase", "-q", "main")
  commit(wt, "c", "x\n", "ENG-482 Retry the fetch")
  expect(await leakOf({ repo, branch: "issue-1" })).toBeNull()
  git(wt, "rm", "-q", "old")
  git(wt, "commit", "-qm", "drop old") // a removed line that named the board isn't a leak
  expect(await leakOf({ repo, branch: "issue-1" })).toBeNull()
  commit(wt, "d", "one\n// see DEV-31\n", "Retry, as OPS-7 asked")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e).toBeInstanceOf(LandError)
  expect(e.step).toBe("leak")
  expect(e.base).toBe("main")
  expect(e.message).toMatch(/^it names the board: OPS-7 in the message of commit [0-9a-f]{7}, and 1 more$/)
  expect(e.output).toMatch(/^d:2 in commit [0-9a-f]{7}: DEV-31 \(\/\/ see DEV-31\)$/m)
})

test("a key one commit adds and a later one removes is still found: every commit is pushed", async () => {
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const added = git(wt, "rev-parse", "--short=7", "HEAD")
  commit(wt, "c", "\n", "Tidy")
  expect((await leakOf({ repo, branch: "issue-1" }))?.message).toBe(`it names the board: DEV-31 in c:1 in commit ${added}`)
})

test("a new file named with a key is found, empty or binary; an edit to one already there isn't", async () => {
  commit(repo, "DEV-2.md", "x\n", "on main")
  git(wt, "rebase", "-q", "main")
  commit(wt, "DEV-2.md", "y\n", "edit")
  expect(await leakOf({ repo, branch: "issue-1" })).toBeNull()
  commit(wt, "empty-DEV-6", "", "add")
  writeFileSync(join(wt, "OPS-1.bin"), Buffer.from([0, 1, 2, 0]))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "bin")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.output).toContain("the file name empty-DEV-6 in commit")
  expect(e.output).toContain("the file name OPS-1.bin in commit")
})

test("a binary file's bytes can't hide the rest of its commit, nor a text file's odd bytes", async () => {
  // sorted before the leaking file, and holding the bytes a log's separators were made of
  writeFileSync(join(wt, "a.png"), Buffer.from([0x89, 0x50, 0, 0x1e, 0x1d, 0x1f, 0x1e, 0x0a, 0x1d, 0x0a, 0xff]))
  writeFileSync(join(wt, "b.txt"), "one \x1e two \x1d three\n")
  writeFileSync(join(wt, "src.ts"), "// DEV-31\n")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "A feature and its icon")
  const sha = git(wt, "rev-parse", "--short=7", "HEAD")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.message).toBe(`it names the board: DEV-31 in src.ts:1 in commit ${sha}`)
  expect(e.output).not.toContain("\x00")
})

test("a text file the repo marks -diff or binary is searched all the same; a file with NULs isn't printed", async () => {
  commit(repo, ".gitattributes", "*.lock -diff\n*.snap binary\n", "attributes")
  git(wt, "rebase", "-q", "main")
  writeFileSync(join(wt, "x.lock"), "// DEV-31\n")
  writeFileSync(join(wt, "y.snap"), "exports[`OPS-2`] = 1\n")
  writeFileSync(join(wt, "z.bin"), Buffer.from("DEV-4\0\x1e\x1d"))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "Lockfile and snapshot")
  const sha = git(wt, "rev-parse", "--short=7", "HEAD")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.output).toBe(`x.lock:1 in commit ${sha}: DEV-31 (// DEV-31)\ny.snap:1 in commit ${sha}: OPS-2 (exports[\`OPS-2\`] = 1)`)
})

test("a big binary file isn't read, and too much text is a plain sentence", async () => {
  writeFileSync(join(wt, "big.bin"), Buffer.alloc(40 << 20)) // all NULs: binary, and over what a command may print
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "A big asset")
  expect(await leakOf({ repo, branch: "issue-1" })).toBeNull()
  writeFileSync(join(wt, "big.txt"), ("x".repeat(999) + "\n").repeat(34 << 10))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "A big text file")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.step).toBe("repo")
  expect(e.message).toBe(`commit ${git(wt, "rev-parse", "--short=7", "HEAD")} changes more than 32 MB of text, too much to check for the board's keys: check it by hand, or split it`)
}, 60000)

test("what a merge's resolution adds is checked; what it merges in is main's", async () => {
  commit(repo, "m", "main's\n", "DEV-5: main's own")
  commit(wt, "m", "the branch's\n", "The branch's side")
  expect(() => git(wt, "merge", "-q", "main")).toThrow() // a conflict, left for the resolution
  writeFileSync(join(wt, "m"), "both // DEV-31\n")
  git(wt, "add", "m")
  git(wt, "-c", "core.editor=true", "merge", "--continue")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.message).toBe(`it names the board: DEV-31 in m:1 in commit ${git(wt, "rev-parse", "--short=7", "HEAD")}`)
})

test("a sub-issue is checked from its parent's branch: the parent's commits are its own to answer for", async () => {
  commit(wt, "p", "// DEV-1\n", "DEV-1: the parent's work")
  git(repo, "branch", "issue-2", "issue-1")
  const sub = (await ensure(repo, "issue-2", null, root))!.path
  commit(sub, "s", "clean\n", "The sub-issue's work")
  expect(await leakCheck({ repo, branch: "issue-2", parent: "issue-1", rules: RULES }).then(() => null)).toBeNull()
  commit(sub, "s", "// OPS-2\n", "more")
  const e = (await leakCheck({ repo, branch: "issue-2", parent: "issue-1", rules: RULES }).then(() => null, (x: LandError) => x))!
  expect(e.message).toBe("it names the board: OPS-2 in s:1 in commit " + git(sub, "rev-parse", "--short=7", "HEAD"))
  expect(e.base).toBe("issue-1")
})

test("the leak check compares with the remote's main; what local main hasn't pushed is Jacob's, not the worker's", async () => {
  const origin = join(tmp, `origin-${n}`)
  git(tmp, "init", "-q", "--bare", "-b", "main", origin)
  git(repo, "remote", "add", "origin", origin)
  git(repo, "push", "-q", "origin", "main")
  git(repo, "fetch", "-q", "origin")
  commit(wt, "w", "// OPS-4\n", "work")
  expect((await leakOf({ repo, branch: "issue-1" }))?.base).toBe("origin/main")
  git(wt, "reset", "-q", "--hard", "HEAD~1")
  commit(repo, "local", "x\n", "DEV-9: on local main, never pushed") // it would go with the branch
  git(wt, "rebase", "-q", "main")
  const e = (await leakOf({ repo, branch: "issue-1" }))!
  expect(e.step).toBe("inherited")
  expect(e.message).toMatch(/^main has commits that aren't on origin and would be pushed with it, and it names the board: DEV-9 in the message of commit/)
  expect((await leakOf({ repo, branch: "issue-9" }))?.step).toBe("repo")
})

test("with pull requests on, work that names the board goes back to its worker, nothing pushed, his approval standing", async () => {
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const b = board({}, { prs: "on" })
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  expect(b.labels("1")).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1", waiting: "you" }) // its agent isn't running here
  expect(b.labels("1").review).toBeUndefined()
  const note = b.posted.at(-1)!
  expect(note.text).toStartWith("**Approved, but it can't go to a pull request**: it names the board: DEV-31 in c:1 in commit ")
  expect(note.text).toContain(". Nothing was pushed.")
  expect(note.text).toContain("Your approval stands")
  expect(note.labels).toMatchObject({ kind: "merge-failed" })
})

test("with pull requests on, a repo that isn't there is refused, not checked in the config's cwd", async () => {
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const b = board({ repo: "gone" }, { prs: "on" })
  const r = new Runner(b, CONFIG(repo)) // a branch issue-1 is in cwd, but the issue's repo is gone
  await expect(r.approve(b.issue("1"), repo)).rejects.toThrow("the config has no repo `gone`")
  expect(b.labels("1")).toMatchObject({ status: "review", waiting: "you" })
  expect(b.labels("1").review).not.toBe("pr")
  expect(b.posted.at(-1)?.labels).toMatchObject({ kind: "repo-missing" })
})

test("with pull requests on, a repo that isn't there takes off a review.due it waited with (DEV-13870)", async () => {
  const b = board({ repo: "gone", review: "agent", "review.due": "2026-12-01T10:00:00.000Z" }, { prs: "on" })
  const r = new Runner(b, CONFIG(repo))
  await expect(r.approve(b.issue("1"), repo)).rejects.toThrow("the config has no repo `gone`")
  expect(b.labels("1")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels("1")["review.due"]).toBeUndefined()
})

test("a fresh approval of work that names the board starts its count again", async () => {
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const b = board({ approved: "jacob", "approved.at": "2026-12-15T09:00:00.000Z", "approved.fails": "3", "approved.drop": "[\"7\"]" }, { prs: "on" })
  const r = new Runner(b, CONFIG(repo))
  await r.approve(b.issue("1"), repo)
  expect(b.labels("1")).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1" })
  expect(b.labels("1")["approved.drop"]).toBeUndefined()
  expect(b.posted.at(-1)!.text).toContain("Your approval stands")
})

test("a worker told its work names the board is told what to change, and the rule again", () => {
  const e = new LandError("leak", "it names the board: DEV-31 in c:1", "c:1: DEV-31 (// DEV-31)")
  const text = notLandedForWorker({ key: "DEV-1", branch: "issue-1", onto: "main", error: e, cli: "/x/bin/issue", stands: true, priv: { keys: ["DEV"], linear: "ENG-482" } })
  expect(text).toStartWith("Jacob approved your work on DEV-1, but it can't go to a pull request: it names the board: DEV-31 in c:1. Nothing was pushed.")
  expect(text).toContain("What names it:\n\nc:1: DEV-31 (// DEV-31)")
  expect(text).toContain("in the commit that brought it")
  expect(text).toContain("git rebase -i --autosquash main")
  expect(text).toContain("use the Linear key, ENG-482, or nothing")
  expect(text).toContain("when it passes it goes on to its pull request")
  expect(notLandedForWorker({ key: "DEV-1", branch: "issue-1", onto: "main", error: new LandError("tests", "the tests failed"), cli: "/x/bin/issue" })).not.toContain("Linear")
})

// ---- DEV-12806: a team's repo before PRs: push=true's push is checked too

/** A bare origin for `repo`, with main pushed and fetched. */
const origin = () => {
  const bare = join(tmp, `team-${n}.git`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare)
  git(repo, "push", "-q", "origin", "main")
  git(repo, "fetch", "-q", "origin")
  return bare
}

test("in a team's repo, push=true pushes nothing that names the board: the worker's commits are its to fix, local main's Jacob's", async () => {
  const bare = origin()
  const pushed = git(bare, "rev-parse", "main")
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: true, leaks: RULES, test: "none" }).catch((e) => e)
  expect(e).toBeInstanceOf(LandError)
  expect(e.step).toBe("leak")
  expect(e.message).toMatch(/^it names the board: DEV-31 in c:1 in commit /)
  expect(e.base).toBe("main")
  expect(git(bare, "rev-parse", "main")).toBe(pushed) // nothing pushed
  expect(git(repo, "rev-parse", "main")).toBe(main) // nothing landed

  // Fixed, it lands and is pushed; a commit on local main that the remote hasn't is Jacob's.
  git(wt, "reset", "-q", "--hard", "HEAD~1")
  commit(repo, "local", "x\n", "OPS-4: on local main, never pushed")
  const e2 = await land({ root, repo, branch: "issue-1", push: true, leaks: RULES, test: "none" }).catch((e) => e)
  expect(e2.step).toBe("inherited")
  expect(e2.message).toMatch(/^main has commits that aren't on origin and would be pushed with it, and it names the board: OPS-4 in the message of commit/)
  expect(git(bare, "rev-parse", "main")).toBe(pushed)

  // Without the rules (not a team's repo) it is pushed as before.
  const r = await land({ root, repo, branch: "issue-1", push: true, test: "none" })
  expect(git(bare, "rev-parse", "main")).toBe(r.to)
})

test("in a team's repo, a branch already on main is checked before main is pushed", async () => {
  const bare = origin()
  const pushed = git(bare, "rev-parse", "main")
  commit(wt, "c", "see https://board.example.dev/issues/31\n", "the work")
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it, and didn't push
  const e = await land({ root, repo, branch: "issue-1", push: true, leaks: RULES, test: "none" }).catch((e) => e)
  expect(e.step).toBe("inherited")
  expect(git(bare, "rev-parse", "main")).toBe(pushed)
})

test("in a team's repo, work that names the board isn't pushed by push=true: back to its worker, his approval standing", async () => {
  origin()
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const main = git(repo, "rev-parse", "main")
  const b = board({ repo: "work" }, { push: "true" })
  const r = new Runner(b, { ...CONFIG(tmp), repos: { work: repo }, privateRepos: [repo] })
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1")).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1", waiting: "you" })
  const note = b.posted.at(-1)!
  expect(note.text).toStartWith("**Approved, but it can't be pushed to the team**: it names the board: DEV-31 in c:1 in commit ")
  expect(note.text).toContain(". Nothing was pushed.")
  expect(note.labels).toMatchObject({ kind: "merge-failed" })
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("an issue with no repo label, working in a private repo's folder (the config's cwd), is checked too", async () => {
  origin()
  commit(wt, "c", "// DEV-31\n", "Retry the fetch")
  const b = board({}, { push: "true" })
  const r = new Runner(b, { ...CONFIG(repo), repos: { work: repo }, privateRepos: [repo] })
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("progress")
  expect(b.posted.at(-1)!.text).toStartWith("**Approved, but it can't be pushed to the team**")
})

test("with no origin/main here, push=true checks all of main: the push may send it all", async () => {
  const bare = join(tmp, `unfetched-${n}.git`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare) // never pushed to nor fetched: no origin/main
  commit(repo, "local", "x\n", "DEV-9: on local main")
  const e = await land({ root, repo, branch: "issue-1", push: true, leaks: RULES, test: "none" }).catch((e) => e)
  expect(e.step).toBe("inherited")
  expect(e.message).toContain("there's no origin/main here, so all of main was checked")
  expect(git(bare, "branch", "--list")).toBe("") // nothing pushed

  // The branch already on main, merged by its agent: main is checked all the same.
  git(repo, "merge", "-q", "--ff-only", "issue-1")
  const e2 = await land({ root, repo, branch: "issue-1", push: true, leaks: RULES, test: "none" }).catch((e) => e)
  expect(e2.step).toBe("inherited")
  expect(git(bare, "branch", "--list")).toBe("")

  // A worker's own commit is still the worker's.
  const w2 = (await ensure(repo, "issue-2", null, root))!.path
  commit(w2, "d", "// OPS-4\n", "more")
  expect((await land({ root, repo, branch: "issue-2", push: true, leaks: RULES, test: "none" }).catch((e) => e)).step).toBe("leak")
})

test("a repo that isn't a team's lands with push=true as before, whatever its commits say", async () => {
  const bare = origin()
  commit(wt, "c", "// DEV-31\n", "DEV-31: retry the fetch")
  const b = board({ repo: "mine" }, { push: "true" })
  const r = new Runner(b, { ...CONFIG(tmp), repos: { mine: repo, work: tmp }, privateRepos: [tmp] })
  await r.approve(b.issue("1"), repo)
  await r.landed()
  expect(b.labels("1").status).toBe("done")
  expect(git(bare, "rev-parse", "main")).toBe(git(repo, "rev-parse", "issue-1"))
})

test("a worker whose push=true push named the board is told so, and that a passing fix merges", () => {
  const e = new LandError("leak", "it names the board: DEV-31 in c:1", "c:1: DEV-31 (// DEV-31)", "main")
  const text = notLandedForWorker({ key: "DEV-1", branch: "issue-1", onto: "main", error: e, cli: "/x/bin/issue", stands: true, priv: { keys: ["DEV"], linear: null }, pr: false })
  expect(text).toStartWith("Jacob approved your work on DEV-1, but it can't be pushed to the team's main: it names the board: DEV-31 in c:1. Nothing was pushed.")
  expect(text).toContain("This repo is shared with a team, and the board is private.")
  expect(text).toContain("when it passes it merges (Jacob's approval stands)")
})

test("an issue labelled review=team (before DEV-12608) reads as review=pr", () => {
  const b = board({ status: "review", review: "team" })
  expect(b.issue("1").review).toBe("pr")
  expect(needsYou([b.issue("1")])).toEqual([])
})

test("only an issue in review is approved, and not twice", async () => {
  const b = board({ status: "progress" })
  const r = new Runner(b, CONFIG(repo))
  await expect(r.approve(b.issue("1"), repo)).rejects.toThrow("isn't in review")
  // A second approval while it lands (two screens at once, DEV-10160) is the same one: nothing to report.
  const c = board({ merge: "running" })
  const before = c.labelled.length
  expect(await new Runner(c, CONFIG(repo)).approve(c.issue("1"), repo)).toBeUndefined()
  expect(c.labelled.length).toBe(before)
  expect(needsYou([c.issue("1")])).toEqual([]) // while it merges, it isn't waiting for Jacob
})

test("settings are on unless off", () => {
  expect([isOn(null), isOn("off"), isOn("false"), isOn("true"), isOn("pr"), isOn("on")]).toEqual([false, false, false, true, true, true])
})

test("a review row's facts: the summary's first line and the latest verdict", () => {
  const replies = [
    reply("1", "## Approve merges\n\nmore", { author: "claude", kind: "summary" }),
    reply("2", "**Changes requested**", { author: "pi", kind: "review", verdict: "changes" }),
    reply("3", "**Approved**", { author: "pi", kind: "review", verdict: "approve" }),
  ]
  expect(reviewFacts(replies)).toEqual({ handOff: "Approve merges", verdict: "approve", reviewer: "pi" })
  expect(reviewFacts([])).toEqual({ handOff: null, verdict: null, reviewer: null })
})

test("gd says when Hunk's notes won't reach the issue's agent", () => {
  const i = issue("1")
  expect(notesWarning(i, true, 'win=$(... env ${HUNK_AGENT:+HUNK_AGENT="$HUNK_AGENT"} ...)')).toBeNull()
  expect(notesWarning(i, true, "an older hunk-open")).toContain("needs the dotfiles' HUNK_AGENT change")
  expect(notesWarning(i, false, "HUNK_AGENT")).toContain("isn't running")
})
