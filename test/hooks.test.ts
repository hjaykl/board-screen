// A repo's hooks (src/hooks.ts): the "worktree created" setup found and run in the right folder with
// the right variables, the config's command when the repo has no script, and a failing setup
// stopping the agent's start (Rex and the board faked; git real).
import {
  expect,
  test,
} from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readRepos } from "../src/config"
import {
  findHook,
  runHook,
} from "../src/hooks"
import {
  FakeStore,
  message,
  task,
} from "./fakes"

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

test("a repo's config entry is its folder, or { path, landed, worktreeSetup, private }", () => {
  expect(readRepos({ a: "/x/a", b: { path: "/x/b", landed: "uv sync", worktreeSetup: "uv sync" }, c: { path: "/x/c" }, w: { path: "/x/w", private: true }, o: { path: "/x/o", private: false } })).toEqual({
    repos: { a: "/x/a", b: "/x/b", c: "/x/c", w: "/x/w", o: "/x/o" },
    hooks: { "/x/b": { landed: "uv sync", worktreeSetup: "uv sync" } },
    privateRepos: ["/x/w"],
    repoAgents: {},
    repoSettings: {},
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

// board-screen's own .board/worktree-setup, with npm faked: `npm ci` logs that it ran and, unless
// told not to, installs what the lockfile names (a folder with a package.json each, and their
// commands in .bin), as the real one would.
const SETUP = join(import.meta.dir, "../.board/worktree-setup")
const lock = (pkgs: Record<string, object>) => JSON.stringify({ packages: { "": {}, ...pkgs } })
const WANT = lock({ "node_modules/turbo": { version: "2.0.0", bin: { turbo: "bin/turbo" } }, "node_modules/@turbo/linux-64": { version: "2.0.0", optional: true } })
const FAKE_NPM = `#!/bin/sh
echo "npm $*"
echo "start $$" >>"\${NPM_LOG:-/dev/null}"
if [ -n "$NPM_SEEN" ]; then { basename "$(pwd)"; [ -f ../node_modules/.package-lock.json ] && echo "the old node_modules is still there"; } >"$NPM_SEEN"; fi
sleep "\${NPM_SLOW:-0}"
if [ -z "$NPM_BROKEN" ]; then
  rm -rf node_modules && mkdir -p node_modules/turbo node_modules/.bin
  echo '{}' >node_modules/turbo/package.json && touch node_modules/.bin/turbo && cp package-lock.json node_modules/.package-lock.json
fi
echo "end $$" >>"\${NPM_LOG:-/dev/null}"
`
const npmBin = () => {
  const bin = temp("npm-bin")
  writeFileSync(join(bin, "npm"), FAKE_NPM)
  chmodSync(join(bin, "npm"), 0o755)
  return bin
}
/** A checkout with WANT as its lockfile, and a node_modules installed to `record` (npm's
 *  .package-lock.json) with the packages it names on disk unless `onDisk` is false. */
const checkout = (record: string | null, onDisk = true) => {
  const dir = temp("co")
  writeFileSync(join(dir, "package.json"), "{}")
  writeFileSync(join(dir, "package-lock.json"), WANT)
  if (record !== null) {
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true })
    writeFileSync(join(dir, "node_modules/.package-lock.json"), record)
    if (onDisk) {
      for (const k of Object.keys(JSON.parse(record).packages)) if (k) mkdirSync(join(dir, k), { recursive: true }), writeFileSync(join(dir, k, "package.json"), "{}")
      writeFileSync(join(dir, "node_modules/.bin/turbo"), "")
    }
  }
  return dir
}
const OLD = lock({})
const CURRENT = lock({ "node_modules/turbo": { version: "2.0.0", bin: { turbo: "bin/turbo" } } }) // the optional one can be absent
const setupEnv = (bin: string, main: string, more: Record<string, string> = {}) => ({ ...process.env, BOARD_REPO: main, PATH: `${bin}:${process.env.PATH}`, ...more })

// board-screen's own hook links the main checkout's node_modules only when it has what this branch's
// lockfile asks for (DEV-14204): a landing that adds a package moves the main checkout's lockfile
// without installing it there.
test("board-screen's worktree-setup links main's node_modules only when it is installed to the lockfile", () => {
  const bin = npmBin()
  const run = (main: string) => {
    const r = Bun.spawnSync(["sh", SETUP], { cwd: checkout(null), env: setupEnv(bin, main) })
    return r.stdout.toString().trim().replace(main, "<main>")
  }
  expect(run(checkout(CURRENT))).toBe("linked <main>/node_modules")
  expect(run(checkout(OLD))).toBe("npm ci")
  expect(run(checkout(lock({ "node_modules/turbo": { version: "1.0.0" } })))).toBe("npm ci")
  // npm's record says it's all there, but an install that failed halfway left the packages out (DEV-14824)
  expect(run(checkout(CURRENT, false))).toBe("npm ci")
})

// A node_modules already in the worktree is kept only while it has what the lockfile asks for
// (DEV-14824, from DEV-14206): a worktree linked to main's before a landing added turbo, then rebased
// onto it, kept the stale link, and its tests ran without turbo. bin/cached runs this before every
// run, so the landing's tests and a rebased worktree's get the new packages.
test("board-screen's worktree-setup replaces a stale node_modules and keeps a current one", () => {
  const bin = npmBin()
  const setup = (wt: string, main: string, more: Record<string, string> = {}) => {
    const r = Bun.spawnSync(["sh", SETUP], { cwd: wt, env: setupEnv(bin, main, more) })
    expect(r.exitCode).toBe(0)
    return main ? r.stdout.toString().trim().replaceAll(main, "<main>") : r.stdout.toString().trim()
  }

  // linked to a main checkout installed before the lockfile changed: the link goes, never main's packages
  const stale = checkout(OLD)
  const wt = checkout(null)
  symlinkSync(join(stale, "node_modules"), join(wt, "node_modules"))
  expect(setup(wt, stale, { NPM_BROKEN: "1" })).toBe("node_modules links to <main>/node_modules, which doesn't have what package-lock.json asks for: replacing the link\nnpm ci")
  expect(existsSync(join(wt, "node_modules"))).toBe(false)
  expect(existsSync(join(stale, "node_modules/.package-lock.json"))).toBe(true)

  // ... and linked again to a main checkout that has them
  const good = checkout(CURRENT)
  symlinkSync(join(stale, "node_modules"), join(wt, "node_modules"))
  expect(setup(wt, good)).toBe(`node_modules links to ${stale}/node_modules, which doesn't have what package-lock.json asks for: replacing the link\nlinked <main>/node_modules`)

  // a current one, linked or its own, is left alone without a word
  expect(setup(wt, good)).toBe("")
  expect(setup(checkout(CURRENT), good)).toBe("")
  // its own, stale or damaged: installed again, and then it's current
  expect(setup(checkout(OLD), good)).toBe("node_modules doesn't have what package-lock.json asks for: installing again beside it\nnpm ci")
  const damaged = checkout(CURRENT, false)
  expect(setup(damaged, good)).toBe("node_modules doesn't have what package-lock.json asks for: installing again beside it\nnpm ci")
  expect(setup(damaged, good)).toBe("")
  // the main checkout itself never links to itself
  expect(setup(checkout(null), "")).toBe("npm ci")
})

// One setup at a time per checkout (DEV-14824): `npm test` and `npm run check`, started together on a
// stale node_modules, each ran `npm ci` in the same folder, and the two broke it. The second waits,
// looks again once it has the lock, and finds the first's install.
test("board-screen's worktree-setup runs one at a time in a checkout, and the second finds the first's install", async () => {
  const bin = npmBin()
  const wt = checkout(OLD)
  const log = join(temp("npm-log"), "log")
  const env = setupEnv(bin, "", { NPM_LOG: log, NPM_SLOW: "1" })
  const start = () => Bun.spawn(["sh", SETUP], { cwd: wt, env, stdout: "pipe" })
  const a = start()
  await Bun.sleep(200)
  const b = start()
  expect([await a.exited, await b.exited]).toEqual([0, 0])
  const out = [await new Response(a.stdout).text(), await new Response(b.stdout).text()].join("\n")
  expect(out.match(/npm ci/g)).toHaveLength(1)
  expect(out).toContain("waiting for another setup of this checkout's node_modules")
  expect(readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split(" ")[0])).toEqual(["start", "end"])
  expect(existsSync(join(wt, "node_modules/.bin/turbo"))).toBe(true)

  // a holder that died leaves its lock behind: the next run takes it over
  const lockDir = join(process.env.TMPDIR ?? "/tmp", `board-screen-setup-${Bun.spawnSync(["sh", "-c", "pwd -P | cksum | cut -d' ' -f1"], { cwd: wt }).stdout.toString().trim()}`)
  const dead = Bun.spawnSync(["sh", "-c", "echo $$"]).stdout.toString().trim()
  mkdirSync(lockDir)
  writeFileSync(join(lockDir, "pid"), dead)
  rmSync(join(wt, "node_modules/turbo"), { recursive: true })
  const r = Bun.spawnSync(["sh", SETUP], { cwd: wt, env, timeout: 20000 })
  expect(r.exitCode).toBe(0)
  expect(r.stdout.toString()).toContain("npm ci")
  expect(existsSync(lockDir)).toBe(false)
})

// board-screen's .board/landed (DEV-14321): a landing moved the main checkout's lockfile, not its
// node_modules, and every new worktree then ran `npm ci` rather than link one that lacked a package.
// Run in the main checkout, it installs there again when the lockfile asks for more, and else does
// nothing.
test("board-screen's landed hook installs the main checkout's node_modules again only when the lockfile asks for more", () => {
  const bin = npmBin()
  const landed = join(import.meta.dir, "../.board/landed")
  const run = (main: string) => {
    const r = Bun.spawnSync(["sh", landed], { cwd: main, env: setupEnv(bin, main) })
    expect(r.exitCode).toBe(0)
    return r.stdout.toString().trim()
  }
  const main = checkout(OLD)
  expect(run(main)).toBe("node_modules doesn't have what package-lock.json asks for: installing again beside it\nnpm ci")
  expect(existsSync(join(main, "node_modules/.bin/turbo"))).toBe(true)
  expect(run(main)).toBe("")
  expect(run(checkout(CURRENT))).toBe("")
})

// Beside the old one, then swapped in (DEV-14321): other worktrees link the main checkout's
// node_modules, and their runs mustn't find it emptied for the whole install. One that fails leaves
// the old one.
test("board-screen's worktree-setup installs a stale node_modules of its own beside it, and keeps it when that fails", () => {
  const bin = npmBin()
  const seen = join(temp("npm-seen"), "seen")
  const main = checkout(OLD)
  const setup = (more: Record<string, string>) => Bun.spawnSync(["sh", SETUP], { cwd: main, env: setupEnv(bin, main, more) })
  const broken = setup({ NPM_BROKEN: "1" })
  expect(broken.exitCode).toBe(1)
  expect(broken.stderr.toString()).toContain("npm ci left no node_modules: the old one stays")
  expect(readFileSync(join(main, "node_modules/.package-lock.json"), "utf8")).toBe(OLD)
  expect(setup({ NPM_SEEN: seen }).exitCode).toBe(0)
  expect(readFileSync(seen, "utf8")).toBe(".node_modules-next\nthe old node_modules is still there\n")
  expect(readFileSync(join(main, "node_modules/.package-lock.json"), "utf8")).toBe(WANT)
  expect(existsSync(join(main, ".node_modules-next"))).toBe(false)
  expect(existsSync(join(main, ".node_modules-old"))).toBe(false)
})

test("a repo with no landed script uses its config entry's landed command", async () => {
  const dir = temp("hook")
  expect(findHook("landed", dir)).toBeNull()
  expect(findHook("landed", dir, { landed: "make deps" })).toEqual({ cmd: ["sh", "-c", "make deps"], source: "landed in the config" })
  mkdirSync(join(dir, ".board"))
  writeFileSync(join(dir, ".board/landed"), "echo $BOARD_EVENT")
  const r = await runHook("landed", { cwd: dir, repo: dir, configured: { landed: "exit 3" }, log: join(dir, "l.log") })
  expect(r).toMatchObject({ source: ".board/landed", code: 0 })
  expect(r!.output).toContain("\nlanded\n")
})
