// A repo's hooks (src/hooks.ts): the "worktree created" setup found and run in the right folder with
// the right variables, the config's command when the repo has no script, and a failing setup
// stopping the agent's start (Rex and the board faked; git real).
import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readRepos } from "../src/config"
import { findHook, runHook } from "../src/hooks"
import { FakeStore, message, task } from "./fakes"

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)))

// What the hook saw: its folder and variables, one per line.
const REPORT = `#!/bin/sh\necho "cwd=$(pwd)"\necho "repo=$BOARD_REPO"\necho "branch=$BOARD_BRANCH"\necho "event=$BOARD_EVENT"\necho oops >&2\n`

test("the repo's .board/worktree-setup runs in the worktree, with BOARD_REPO and BOARD_BRANCH, its output logged", async () => {
  const dir = temp("hook")
  mkdirSync(join(dir, ".board"))
  writeFileSync(join(dir, ".board/worktree-setup"), REPORT)
  chmodSync(join(dir, ".board/worktree-setup"), 0o755)
  const log = join(dir, "state/x.log")
  const r = await runHook("worktree created", { cwd: dir, repo: "/main", env: { BOARD_BRANCH: "issue-3" }, configured: { worktreeSetup: "exit 9" }, log })
  expect(r).toMatchObject({ source: ".board/worktree-setup", code: 0, log })
  expect(r!.output).toContain(`cwd=${dir}\nrepo=/main\nbranch=issue-3\nevent=worktree created\noops`)
  expect(readFileSync(log, "utf8")).toBe(r!.output)
})

test("a hook never sees the runner's board secret, address or state folder, only its own BOARD_*", async () => {
  const dir = temp("hook")
  const set = { BOARD_TOKEN: "secret", BOARD_URL: "https://board", BOARD_CALLER: "jacob", BOARD_SCREEN_STATE: "/state", BOARD_RUNNER_SESSION: "s" }
  const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]))
  Object.assign(process.env, set)
  try {
    const r = await runHook("worktree created", { cwd: dir, repo: "/main", env: { BOARD_BRANCH: "b" }, configured: { worktreeSetup: "env | grep '^BOARD_' | sort" }, log: join(dir, "l.log") })
    expect(r!.code).toBe(0)
    expect(r!.output.split("\n").slice(1).filter(Boolean)).toEqual(["BOARD_BRANCH=b", "BOARD_EVENT=worktree created", "BOARD_REPO=/main"])
  } finally {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

test("a script that isn't executable still runs, with sh", async () => {
  const dir = temp("hook")
  mkdirSync(join(dir, ".board"))
  writeFileSync(join(dir, ".board/worktree-setup"), "echo plain; exit 4\n")
  expect(findHook("worktree created", dir)!.cmd).toEqual(["sh", join(dir, ".board/worktree-setup")])
  const r = await runHook("worktree created", { cwd: dir, repo: dir, log: join(dir, "l.log") })
  expect(r).toMatchObject({ code: 4 })
  expect(r!.output).toContain("plain")
})

test("with no script, the config's worktreeSetup runs; with neither, nothing does", async () => {
  const dir = temp("hook")
  const r = await runHook("worktree created", { cwd: dir, repo: "/main", env: { BOARD_BRANCH: "b" }, configured: { worktreeSetup: 'echo "$BOARD_REPO $BOARD_BRANCH"; pwd' }, log: join(dir, "l.log") })
  expect(r).toMatchObject({ source: "worktreeSetup in the config", code: 0 })
  expect(r!.output).toContain(`/main b\n${dir}`)
  expect(await runHook("worktree created", { cwd: dir, repo: dir, log: join(dir, "n.log") })).toBeNull()
  expect(existsSync(join(dir, "n.log"))).toBe(false)
})

test("a setup that runs too long is stopped and fails", async () => {
  const dir = temp("hook")
  const r = await runHook("worktree created", { cwd: dir, repo: dir, configured: { worktreeSetup: "sleep 5" }, log: join(dir, "l.log"), timeout: 100 })
  expect(r!.code).not.toBe(0)
  expect(r!.output).toContain("stopped after")
})

test("a repo's config entry is its folder, or { path, worktreeSetup, private }", () => {
  expect(readRepos({ a: "/x/a", b: { path: "/x/b", worktreeSetup: "uv sync" }, c: { path: "/x/c" }, w: { path: "/x/w", private: true }, o: { path: "/x/o", private: false } })).toEqual({
    repos: { a: "/x/a", b: "/x/b", c: "/x/c", w: "/x/w", o: "/x/o" },
    hooks: { "/x/b": { worktreeSetup: "uv sync" } },
    privateRepos: ["/x/w"],
  })
  expect(() => readRepos({ d: {} as any })).toThrow("repos.d names no path")
  // a typo mustn't leave a team's repo unchecked
  expect(() => readRepos({ e: { path: "/x/e", private: "yes" } as any })).toThrow("repos.e.private is neither true nor false")
})

// ---- the runner: the setup runs before the agent starts, and a failing one stops it

const spawned: any[] = []
// What the runner asks Rex, faked (its RunnerDeps): passed to each Runner below.
const rex = {
  listAgents: async () => [],
  answer: async () => "",
  spawn: async (o: any) => (spawned.push({ ...o, node_modules: existsSync(join(o.cwd, "node_modules")) }), { block_id: `block:${spawned.length}`, session_id: "s" }),
  closeTab: async () => true,
  paneExists: async () => true,
}

// A repo whose committed setup makes node_modules, once $BOARD_REPO/../ok exists.
function world(script = '#!/bin/sh\n[ -e "$BOARD_REPO/../ok" ] || { echo "no packages for $BOARD_BRANCH"; exit 3; }\nmkdir node_modules\n') {
  const tmp = temp("hook-run")
  const repo = join(tmp, "proj")
  mkdirSync(join(repo, ".board"), { recursive: true })
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "main")
  if (script) {
    writeFileSync(join(repo, ".board/worktree-setup"), script)
    chmodSync(join(repo, ".board/worktree-setup"), 0o755)
    git("add", ".")
  }
  git("commit", "-q", "--allow-empty", "-m", "first")
  spawned.length = 0
  return { tmp, repo, state: join(tmp, "state"), root: join(tmp, "worktrees"), store: new FakeStore([task("7", {}, { text: "Do it" })]) }
}

test("a new worktree is set up before its agent starts", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  const runner = new Runner(w.store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", repo: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0]).toMatchObject({ cwd: join(w.root, "proj", "issue-7"), node_modules: true })
  expect(readFileSync(join(w.state, "worktrees/proj/issue-7.log"), "utf8")).toContain(".board/worktree-setup")
  expect(existsSync(join(w.state, "worktrees/proj/issue-7.unfinished"))).toBe(false)
  expect(w.store.labels("7")).toMatchObject({ "rex.block": "block:1", branch: "issue-7" })
})

test("a sub-issue with no repo of its own starts in its parent's repo, from its parent's branch (DEV-90)", async () => {
  const { Runner } = await import("../src/runner")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  Bun.spawnSync(["git", "branch", "issue-6"], { cwd: w.repo })
  w.store.put(task("6", { status: "progress", repo: "proj" }), task("7", { agent: "claude", parent: "6" }))
  mkdirSync(w.state, { recursive: true })
  // cwd is elsewhere: a start there would be the wrong folder.
  const runner = new Runner(w.store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { proj: w.repo }, cwd: temp("elsewhere") }, w.state, w.root, rex)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0]).toMatchObject({ cwd: join(w.root, "proj", "issue-7") })
})

test("a failing setup stops the start and says why in the thread; started again, it runs again", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world()
  const runner = new Runner(w.store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", repo: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(0)
  expect(w.store.posted).toHaveLength(1)
  expect(w.store.posted[0]!.labels).toMatchObject({ author: "runner", kind: "setup-failed" })
  expect(w.store.posted[0]!.text).toContain("The agent didn't start")
  expect(w.store.posted[0]!.text).toContain("exit 3")
  expect(w.store.posted[0]!.text).toContain("no packages for issue-7")
  expect(w.store.labels("7").waiting).toBe("you")
  expect(w.store.labels("7")["rex.block"]).toBeUndefined()

  // Fixed, and started again: the worktree is there now, but its setup never finished, so it runs.
  writeFileSync(join(w.tmp, "ok"), "")
  enqueue({ kind: "assign", issue: "7", profile: "claude", repo: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0].node_modules).toBe(true)
  expect(w.store.labels("7").waiting).toBeUndefined()
})

test("a repo with no script uses its config entry's worktreeSetup", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world("")
  const hooks = { [w.repo]: { worktreeSetup: 'echo "$BOARD_BRANCH" > from-config' } }
  const runner = new Runner(w.store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { proj: w.repo }, hooks, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", repo: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(readFileSync(join(w.root, "proj/issue-7/from-config"), "utf8")).toBe("issue-7\n")
})

test("an assigned issue in Todo starts by itself, briefed with what its finished blocker did", async () => {
  const { Runner } = await import("../src/runner")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  w.store.put(
    task("6", { status: "done" }, { text: "The groundwork", task: { state: "completed" } }),
    message("60", "6", "Laid the groundwork.", { author: "pi", kind: "summary" }),
    task("7", { agent: "claude" }, { text: "Do it", task: { state: "ready", needs: ["6"] } }),
  )
  mkdirSync(w.state, { recursive: true })
  const runner = new Runner(w.store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  await runner.tick()
  await runner.tick() // already starting: not started twice
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0].brief).toContain("### DEV-6: The groundwork")
  expect(spawned[0].brief).toContain("Laid the groundwork.")
  expect(w.store.labels("7")).toMatchObject({ agent: "claude", status: "progress", "rex.block": "block:1" })
})

// board-screen's own hook links the main checkout's node_modules only when it has what this branch's
// lockfile asks for (DEV-14204): a landing that adds a package moves the main checkout's lockfile
// without installing it there. npm is faked: it says it ran.
test("board-screen's worktree-setup links main's node_modules only when it is installed to the lockfile", () => {
  const lock = (pkgs: Record<string, object>) => JSON.stringify({ packages: { "": {}, ...pkgs } })
  const want = lock({ "node_modules/turbo": { version: "2.0.0" }, "node_modules/@turbo/linux-64": { version: "2.0.0", optional: true } })
  const bin = temp("npm-bin")
  writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "npm $*"\n`)
  chmodSync(join(bin, "npm"), 0o755)
  const run = (installed: string) => {
    const main = temp("main")
    const wt = temp("wt")
    mkdirSync(join(main, "node_modules"))
    writeFileSync(join(main, "package-lock.json"), want)
    writeFileSync(join(main, "node_modules/.package-lock.json"), installed)
    writeFileSync(join(wt, "package-lock.json"), want)
    const r = Bun.spawnSync(["sh", join(import.meta.dir, "../.board/worktree-setup")], { cwd: wt, env: { ...process.env, BOARD_REPO: main, PATH: `${bin}:${process.env.PATH}` } })
    return r.stdout.toString().trim().replace(main, "<main>")
  }
  expect(run(lock({ "node_modules/turbo": { version: "2.0.0" } }))).toBe("linked <main>/node_modules") // the optional one can be absent
  expect(run(lock({}))).toBe("npm ci")
  expect(run(lock({ "node_modules/turbo": { version: "1.0.0" } }))).toBe("npm ci")
})

// A node_modules already in the worktree is kept only while it has what the lockfile asks for
// (DEV-14824, from DEV-14206): a worktree linked to main's before a landing added turbo, then rebased
// onto it, kept the stale link, and its tests ran without turbo. bin/cached runs this before every
// run, so the landing's tests and a rebased worktree's get the new packages. npm is faked.
test("board-screen's worktree-setup replaces a stale node_modules and keeps a current one", () => {
  const lock = (pkgs: Record<string, object>) => JSON.stringify({ packages: { "": {}, ...pkgs } })
  const want = lock({ "node_modules/turbo": { version: "2.0.0" } })
  const bin = temp("npm-bin")
  writeFileSync(join(bin, "npm"), `#!/bin/sh\necho "npm $*"\n`)
  chmodSync(join(bin, "npm"), 0o755)
  const setup = (wt: string, main: string) => {
    const r = Bun.spawnSync(["sh", join(import.meta.dir, "../.board/worktree-setup")], { cwd: wt, env: { ...process.env, BOARD_REPO: main, PATH: `${bin}:${process.env.PATH}` } })
    expect(r.exitCode).toBe(0)
    return main ? r.stdout.toString().trim().replaceAll(main, "<main>") : r.stdout.toString().trim()
  }
  const checkout = (installed: string | null) => {
    const dir = temp("co")
    writeFileSync(join(dir, "package-lock.json"), want)
    if (installed !== null) {
      mkdirSync(join(dir, "node_modules"))
      writeFileSync(join(dir, "node_modules/.package-lock.json"), installed)
    }
    return dir
  }
  const old = lock({}), current = want

  // linked to a main checkout installed before the lockfile changed: the link goes, never main's packages
  const stale = checkout(old)
  const wt = checkout(null)
  symlinkSync(join(stale, "node_modules"), join(wt, "node_modules"))
  expect(setup(wt, stale)).toBe("node_modules links to <main>/node_modules, which doesn't have what package-lock.json asks for: replacing the link\nnpm ci")
  expect(existsSync(join(wt, "node_modules"))).toBe(false) // the fake npm installed nothing
  expect(existsSync(join(stale, "node_modules/.package-lock.json"))).toBe(true)

  // ... and linked again to a main checkout that has them
  const good = checkout(current)
  symlinkSync(join(stale, "node_modules"), join(wt, "node_modules"))
  expect(setup(wt, good)).toBe(`node_modules links to ${stale}/node_modules, which doesn't have what package-lock.json asks for: replacing the link\nlinked <main>/node_modules`)

  // a current one, linked or its own, is left alone without a word
  expect(setup(wt, good)).toBe("")
  expect(setup(checkout(current), good)).toBe("")
  // its own, stale: installed again
  expect(setup(checkout(old), good)).toBe("node_modules doesn't have what package-lock.json asks for: installing again\nnpm ci")
  // the main checkout itself never links to itself
  expect(setup(checkout(null), "")).toBe("npm ci")
})
