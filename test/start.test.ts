// Starting the runner (DEV-620): every starter (Rex's config, the screen, a runner whose pane is gone)
// goes through ensureRunner, and only one of them starts a tab at a time. Then stopping and restarting the
// runner and its tab, with real processes from test/fixtures/ and a fake `rex` that keeps what it was asked.
import {
  afterEach,
  describe,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  checkoutAt,
  pin,
  pinned,
  slots,
} from "../src/checkout"
import {
  alive,
  claimStart,
  claimSupervisor,
  lock,
  processInfo,
  processInfoAsync,
  readDown,
  readSupervisor,
  readUpdate,
  runnerPid,
  runnerPidAsync,
  START_GRACE,
  unlock,
  writeDown,
  writeStatus,
  writeUpdate,
} from "../src/requests"
import {
  ensureRunner,
  handOver,
  openRunnerTab,
  passedEnv,
  restartRunner,
  runnerCommand,
  runnerSession,
  stopRunner,
  waitForRex,
} from "../src/start"
import { issueCommand } from "../src/starting"
import { runnerMark } from "../src/ui/home"

const fresh = () => mkdtempSync(join(tmpdir(), "board-start-"))
/** A rex call with the shell that keeps a failing runner's tab open (runnerCommand) shortened. */
const shown = (call: string) => call.replace(/ sh -c .*?; exec sleep 2147483647 sh \S+ /, " <kept open> ")

test("a running runner is left alone: nothing is started", async () => {
  const dir = fresh()
  expect(lock(dir)).toBe(true)
  let started = 0
  expect(await ensureRunner(dir, async () => void started++)).toBe("running")
  expect(started).toBe(0)
  unlock(dir)
})

test("with none running, the first starter starts one and a second straight after doesn't", async () => {
  const dir = fresh()
  let started = 0
  const start = async () => void started++
  expect(await ensureRunner(dir, start)).toBe("started")
  expect(await ensureRunner(dir, start)).toBe("starting") // Rex's config and the screen at once
  expect(started).toBe(1)
})

test("a start claim older than the grace is taken over, so a start that never took the lock is retried", () => {
  const dir = fresh()
  const now = Date.now()
  expect(claimStart(dir, now)).toBe(true)
  expect(claimStart(dir, now + START_GRACE - 1)).toBe(false)
  expect(claimStart(dir, now + START_GRACE)).toBe(true)
  writeFileSync(join(dir, "runner.starting"), "junk") // unreadable: as old as can be
  expect(claimStart(dir, now)).toBe(true)
})

test("a start that fails says why, and the next starter waits out the grace", async () => {
  const dir = fresh()
  await expect(ensureRunner(dir, async () => { throw new Error("Rex has no server") })).rejects.toThrow("Rex has no server")
  expect(await ensureRunner(dir, async () => {})).toBe("starting")
})

test("the runner's tab goes in the session labelled board, else a new one", () => {
  const sessions = [{ session_id: "s:1", label: "board-screen" }, { session_id: "s:2", label: "board" }]
  const moved = process.env.BOARD_RUNNER_SESSION // test/preload.ts moves it away from Jacob's
  delete process.env.BOARD_RUNNER_SESSION
  try {
    expect(runnerSession(sessions)).toBe("s:2")
    expect(runnerSession([{ session_id: "s:1", label: "board-screen" }])).toBeNull()
  } finally {
    process.env.BOARD_RUNNER_SESSION = moved
  }
  expect(runnerSession(sessions, "board-screen")).toBe("s:1")
  expect(runnerSession([{ session_id: "s:3", label: "board-screen-tests" }])).toBe("s:3") // the tests' own
})

test("the top line: down, starting and failing everywhere; up only on Home", () => {
  const now = Date.now()
  const up = { runner: "running", runnerFailing: null, runnerSince: now - 2 * 3600e3 }
  expect(runnerMark(up, true, now)).toEqual({ text: "runner up 2h" })
  expect(runnerMark(up, false, now)).toBeNull()
  expect(runnerMark({ ...up, runnerSince: null }, true, now)).toEqual({ text: "runner up" })
  expect(runnerMark({ runner: "down", runnerFailing: null, runnerSince: null }, false)).toEqual({ text: "◌ runner down", bad: true })
  expect(runnerMark({ runner: "starting", runnerFailing: null, runnerSince: null }, true)).toEqual({ text: "◌ runner starting", bad: true })
  expect(runnerMark({ runner: "failing", runnerFailing: "rex: timeout", runnerSince: now }, true)?.text).toBe("◌ runner failing: rex: timeout · gr restarts")

  // The dotfiles lack what it calls (DEV-10490): said on every view while that runner runs.
  const lacking = { ...up, runnerMissing: ["lib.spawn", "Rex's agent_spawn action"] }
  for (const home of [true, false]) expect(runnerMark(lacking, home, now)).toEqual({ text: "◌ dotfiles lack lib.spawn, Rex's agent_spawn action · gr checks again", bad: true })
  // Failing because of it (a lib.lua without `agents` fails every look): the name stays (review 1).
  expect(runnerMark({ ...lacking, runner: "failing", runnerFailing: "couldn't list agents: …" }, false)?.text).toBe("◌ runner failing: dotfiles lack lib.spawn, Rex's agent_spawn action · gr checks again")
  expect(runnerMark({ ...up, runnerMissing: [] }, false, now)).toBeNull()
  // Cut to the room the line leaves it, as a failing runner's error is (DEV-10160).
  expect(runnerMark(lacking, false, now, 40)).toEqual({ text: "◌ dotfiles lack something", bad: true })
  expect(runnerMark(lacking, false, now, 50)?.text).toMatch(/^◌ dotfiles lack lib\.spawn, .*… · gr checks again$/)
  expect(Bun.stringWidth(runnerMark(lacking, false, now, 50)!.text)).toBeLessThanOrEqual(50)
  expect(runnerMark(lacking, false, now, 30)).toEqual({ text: "◌ dotfiles lack something", bad: true })
  expect(runnerMark(lacking, false, now, 12)).toEqual({ text: "◌ dotfiles", bad: true })
  expect(runnerMark({ ...lacking, runner: "failing", runnerFailing: "x" }, false, now, 20)).toEqual({ text: "◌ runner failing", bad: true })

  // What stops gh for the repos with pull requests on (DEV-12611): on every view, each with its fix,
  // after what the dotfiles lack and a failing runner's error.
  const gh = { ...up, runnerGitHub: ["gh isn't logged in to github.com · gh auth login"] }
  for (const home of [true, false]) expect(runnerMark(gh, home, now)).toEqual({ text: "◌ gh isn't logged in to github.com · gh auth login", bad: true })
  expect(runnerMark({ ...gh, runnerMissing: ["lib.spawn"] }, false, now)?.text).toBe("◌ dotfiles lack lib.spawn · gr checks again")
  expect(runnerMark({ ...gh, runner: "failing", runnerFailing: "x" }, false, now)?.text).toBe("◌ runner failing: x · gr restarts")
  expect(runnerMark({ ...gh, runnerGitHub: [] }, false, now)).toBeNull()
  expect(runnerMark(gh, false, now, 9)).toEqual({ text: "◌ gh", bad: true })

  // What stops Linear (DEV-13108), the same way, after gh's.
  const linear = { ...up, runnerLinear: ["no Linear key in the keychain · docs/setup.md"] }
  for (const home of [true, false]) expect(runnerMark(linear, home, now)).toEqual({ text: "◌ no Linear key in the keychain · docs/setup.md", bad: true })
  expect(runnerMark({ ...linear, runnerGitHub: gh.runnerGitHub }, false, now)?.text).toBe("◌ gh isn't logged in to github.com · gh auth login;…") // gh's first, cut to 50
  expect(runnerMark(linear, false, now, 9)).toEqual({ text: "◌ Linear", bad: true })
  expect(runnerMark({ ...linear, runnerLinear: [] }, false, now)).toBeNull()
})

// A closed tab sends the runner SIGHUP and Rex kills it within seconds, so it can't wait to notice
// its pane is gone: it releases the lock and leaves a detached starter behind (DEV-620 review 1).
describe("a runner's tab whose command fails (DEV-11354)", () => {
  const kids: { kill: (sig?: NodeJS.Signals) => void }[] = []
  afterEach(() => {
    for (const p of kids.splice(0)) p.kill("SIGKILL")
  })

  /** Runs what a runner's tab runs, on the state folder `dir`, from a checkout whose bin/board-screen
   *  runs `body` (sh), as the pane block:t. */
  function tab(body: string, env: Record<string, string> = {}, dir = fresh()) {
    const code = fresh()
    mkdirSync(join(code, "bin"))
    writeFileSync(join(code, "bin/board-screen"), `#!/bin/sh\n${body}\n`)
    chmodSync(join(code, "bin/board-screen"), 0o755)
    const p = Bun.spawn(runnerCommand(code, env, dir), { env: { PATH: process.env.PATH, REX_BLOCK: "block:t" }, stdout: "ignore", stderr: "pipe" })
    kids.push(p)
    return { dir, p }
  }
  /** Its error output, up to the line that says it stays open (or its end). */
  async function said(p: ReturnType<typeof tab>["p"]) {
    const reader = p.stderr.getReader()
    const dec = new TextDecoder()
    let out = ""
    while (!out.includes("stays open")) {
      const { done, value } = await reader.read()
      if (done) break
      out += dec.decode(value)
    }
    return out
  }

  test("one that fails before its supervisor runs stays open, and the screen is told why instead of retrying", async () => {
    const { dir, p } = tab(`echo "board-screen: no board_url" >&2; exit 2`)
    const out = await said(p)
    expect(out).toContain("board-screen: no board_url") // the error, still on screen
    expect(out).toContain("the runner's tab exited with 2, so it stays open to show why; gr closes it")
    expect(p.exitCode).toBeNull() // still open
    expect(readDown(dir)).toMatchObject({ error: "bin/board-screen found no board_url or no caller secret (exit 2)", crashes: 0, block: "block:t" })
    expect(await ensureRunner(dir, async () => {})).toBe("down") // no new tab every 20 s
  })

  test("a local board server that doesn't start says so (DEV-12709)", async () => {
    const { dir, p } = tab(`echo "board-screen: this machine's board server didn't start" >&2; exit 3`)
    await said(p)
    expect(p.exitCode).toBeNull()
    expect(readDown(dir)?.error).toBe("this machine's board server didn't start: bin/board-server status (exit 3)")
  })

  test("any other failure too, and a supervisor that gave up keeps its own reason", async () => {
    const other = tab(`echo "SyntaxError: Unexpected token" >&2; exit 1`)
    await said(other.p)
    expect(other.p.exitCode).toBeNull()
    expect(readDown(other.dir)?.error).toBe("the runner's tab exited with 1 before its supervisor could say why: its tab shows the error")
    const dir = fresh()
    writeDown({ error: "TypeError", at: 1, crashes: 3, block: "block:t" }, dir)
    const gaveUp = tab("exit 1", {}, dir)
    await said(gaveUp.p)
    expect(gaveUp.p.exitCode).toBeNull()
    expect(readDown(dir)).toEqual({ error: "TypeError", at: 1, crashes: 3, block: "block:t" })
  })

  test("a clean exit, or one stopped by a signal, closes it as before, and says nothing", async () => {
    const clean = tab("exit 0")
    expect(await clean.p.exited).toBe(0)
    expect(readDown(clean.dir)).toBeNull()
    const stopped = tab("kill -TERM $$")
    expect(await stopped.p.exited).toBe(143)
    expect(await said(stopped.p)).not.toContain("stays open")
    expect(readDown(stopped.dir)).toBeNull()
  })

  test("a runner on trial stays open but writes nothing: the old runner reports it and closes its tab", async () => {
    const { dir, p } = tab("exit 1", { BOARD_RUNNER_TRIAL: "abc" })
    await said(p)
    expect(p.exitCode).toBeNull()
    expect(readDown(dir)).toBeNull()
  })
})

test("a runner whose tab closes (SIGHUP) releases the lock and leaves a starter that outlives it", async () => {
  const dir = fresh()
  const mark = join(dir, "starter-ran")
  claimStart(dir) // the claim its own start left: it must not hold the replacement back
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/hold.ts"), dir, mark], { stdout: "pipe" })
  const reader = child.stdout.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("holding")
  expect(runnerPid(dir)).toBe(child.pid)
  expect(existsSync(join(dir, "runner.starting"))).toBe(false)
  child.kill("SIGHUP")
  expect(await child.exited).toBe(0)
  for (let i = 0; i < 50 && !existsSync(mark); i++) await Bun.sleep(100)
  expect(readFileSync(mark, "utf8").trim()).toBe("free")
  expect(runnerPid(dir)).toBeNull()
})

test("TERM and INT stop a runner without a starter: restart starts the next one itself", async () => {
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    const dir = fresh()
    const mark = join(dir, "starter-ran")
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/hold.ts"), dir, mark], { stdout: "pipe" })
    await child.stdout.getReader().read()
    child.kill(sig)
    await child.exited
    await Bun.sleep(600)
    expect(existsSync(mark)).toBe(false)
    expect(runnerPid(dir)).toBeNull()
  }
})

// ---- stopping, restarting and opening its tab, with a fake Rex (REX_BIN, and `rex` on the PATH) that
// keeps what it was asked. Nothing here starts a runner: the fake opens no tab.

const SESSION = "board-screen-tests" // test/preload.ts

/** What a runner's tab is given of this process's overrides (test/preload.ts sets them), by name,
 *  since Rex doesn't hand it the caller's environment (DEV-1258); `state` when a test's own folder. */
const passed = (state = process.env.BOARD_SCREEN_STATE) => {
  const e = process.env
  const board = e.VB_SETTINGS ? ` VB_SETTINGS=${e.VB_SETTINGS}${e.BOARD_CALLER ? ` BOARD_CALLER=${e.BOARD_CALLER}` : ""}` : ""
  return `env BOARD_SCREEN_CONFIG=${e.BOARD_SCREEN_CONFIG} BOARD_SCREEN_STATE=${state} BOARD_RUNNER_SESSION=${SESSION} WT_ROOT=${e.WT_ROOT}${board}`
}

/** A fake `rex`: `sessions` and, by its ID, the `panes` it has open (each its tab). `calls`: what it
 *  was asked, one line a call; while `down`, it fails as Rex does with no server. */
function fakeRex(o: { sessions?: { session_id: string; label?: string }[]; panes?: Record<string, { session: string; window?: string }>; opens?: string } = {}) {
  const dir = fresh()
  mkdirSync(join(dir, "panes"))
  writeFileSync(join(dir, "ls"), JSON.stringify({ sessions: o.sessions ?? [{ session_id: "s:1", label: "dev" }, { session_id: "s:2", label: SESSION }] }))
  writeFileSync(join(dir, "opened"), o.opens ?? '{"block_ids":["block:new"]}')
  for (const [id, p] of Object.entries(o.panes ?? {})) writeFileSync(join(dir, "panes", `${id}@${p.session}`), JSON.stringify({ session_id: p.session, block: { window_id: p.window } }))
  writeFileSync(
    join(dir, "rex"),
    `#!/bin/sh
d='${dir}'
echo "$*" >> "$d/calls"
[ -e "$d/down" ] && { echo "Error: no Rex server is running" >&2; exit 1; }
[ "$1" = --autostart=false ] && shift
case "$1 $2" in
  "ls "*) cat "$d/ls" ;;
  "run "*|"session new") cat "$d/opened" ;;
  "block inspect") cat "$d/panes/$3@$5" 2>/dev/null || { echo "Error: block not found" >&2; exit 1; } ;;
esac
`,
  )
  chmodSync(join(dir, "rex"), 0o755)
  process.env.REX_BIN = join(dir, "rex")
  process.env.PATH = `${dir}:${process.env.PATH}`
  return {
    calls: () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trimEnd().split("\n") : []),
    down: (yes: boolean) => (yes ? writeFileSync(join(dir, "down"), "") : rmSync(join(dir, "down"))),
  }
}

/** A state folder whose runner's own checkout is already there, so starting one makes no worktree of
 *  this repo. */
function pinnedState() {
  const dir = fresh()
  const code = join(dir, "runner", "a")
  mkdirSync(join(code, "src"), { recursive: true })
  writeFileSync(join(code, "src", "runner-main.ts"), "")
  pin(dir, code)
  return { dir, code: realpathSync(code) }
}

describe("the runner's process and its tab", () => {
  const env = { PATH: process.env.PATH, REX_BIN: process.env.REX_BIN }
  const started: { kill: (sig?: NodeJS.Signals) => void }[] = []
  afterEach(() => {
    Object.assign(process.env, env)
    for (const p of started.splice(0)) p.kill("SIGKILL")
  })

  /** A process holding the runner's lock on `dir` (test/fixtures/hold.ts), its heartbeat naming `block`. */
  async function holding(dir: string, block: string | null) {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/hold.ts"), dir, join(dir, "starter-ran")], { stdout: "pipe" })
    started.push(p)
    await p.stdout.getReader().read()
    writeStatus({ pid: p.pid, beat: Date.now(), error: null, errorAt: null, block }, dir)
    return p
  }
  /** One that runs until it's killed; with `stubborn`, only KILL does it. Bun, as a runner is: a
   *  lock naming any other program isn't a runner's (DEV-1359). */
  async function running(stubborn = false) {
    const p = Bun.spawn([process.execPath, "-e", `${stubborn ? 'process.on("SIGTERM", () => {}); ' : ""}console.log("up"); setInterval(() => {}, 100)`], { stdout: "pipe" })
    started.push(p)
    await p.stdout.getReader().read()
    return p
  }

  test("stopping it ends its process, releases the lock and closes its tab, nothing else", async () => {
    const rex = fakeRex({ panes: { "block:runner": { session: "s:2", window: "w:9" } } })
    const dir = fresh()
    const p = await holding(dir, "block:runner")
    expect(await stopRunner(dir)).toBe(p.pid)
    expect(await p.exited).toBe(0) // TERM was enough
    expect(runnerPid(dir)).toBeNull()
    expect(existsSync(join(dir, "runner.lock"))).toBe(false)
    expect(rex.calls().filter((c) => c.includes("close"))).toEqual(["window close w:9 -s s:2"])
    expect(existsSync(join(dir, "starter-ran"))).toBe(false) // it wasn't its tab closing: no replacement
  })

  test("with none running there's nothing to stop, and Rex isn't asked", async () => {
    const rex = fakeRex()
    expect(await stopRunner(fresh())).toBeNull()
    expect(rex.calls()).toEqual([])
  })

  test("a runner whose tab is gone, or whose heartbeat is another's, is still stopped", async () => {
    const rex = fakeRex() // no pane block:runner
    const dir = fresh()
    const p = await holding(dir, "block:runner")
    expect(await stopRunner(dir)).toBe(p.pid)
    const q = await holding(dir, null)
    writeStatus({ pid: p.pid, beat: 0, error: null, errorAt: null, block: "block:old" }, dir) // the last one's
    const asked = rex.calls().length
    expect(await stopRunner(dir)).toBe(q.pid)
    expect(rex.calls()).toHaveLength(asked) // block:old isn't this runner's to close
    expect(rex.calls().some((c) => c.includes("close"))).toBe(false)
  })

  test("one that ignores TERM is killed, and its lock goes with it", async () => {
    fakeRex()
    const dir = fresh()
    const p = await running(true)
    lock(dir, p.pid)
    expect(await stopRunner(dir)).toBe(p.pid)
    await p.exited
    expect(p.signalCode).toBe("SIGKILL")
    expect(existsSync(join(dir, "runner.lock"))).toBe(false)
  }, 20000) // it's given 5 s to stop by itself

  test("stopping a new version on trial stops the old runner waiting behind it too", async () => {
    const rex = fakeRex({ panes: { "block:new": { session: "s:2", window: "w:2" }, "block:old": { session: "s:2", window: "w:1" } } })
    const dir = fresh()
    const old = await running()
    const p = await holding(dir, "block:new")
    writeUpdate({ to: "b", from: "a", phase: "trying", at: Date.now(), old: old.pid, oldBlock: "block:old" }, dir) // the old runner wrote it
    expect(await stopRunner(dir)).toBe(p.pid)
    await old.exited
    expect(alive(old.pid)).toBe(false)
    expect(readUpdate(dir)).toMatchObject({ phase: "failed", error: "stopped by `issue runner restart`" })
    expect(rex.calls().filter((c) => c.includes("close"))).toEqual(["window close w:2 -s s:2", "window close w:1 -s s:2"])
  })

  test("a restart stops the one running and opens the next one's tab, from its own checkout", async () => {
    const rex = fakeRex({ panes: { "block:runner": { session: "s:2", window: "w:9" } } })
    const { dir, code } = pinnedState()
    const p = await holding(dir, "block:runner")
    claimStart(dir) // even straight after another start
    const said: string[] = []
    expect(await restartRunner(dir, (l) => said.push(l))).toBe(p.pid)
    // Not a git checkout here, so main can't be read: said, and it starts what it ran (DEV-16822).
    expect(said).toHaveLength(1)
    expect(said[0]).toStartWith("couldn't check main out for the runner, so it runs what it ran: ")
    const calls = rex.calls()
    expect(shown(calls.at(-1)!)).toBe(`--autostart=false run --json -s s:2 --focus=false --cwd ${code} --label runner -- ${passed(dir)} <kept open> ${code}/bin/board-screen ${code}/src/supervise.ts`)
    expect(calls.indexOf("window close w:9 -s s:2")).toBeLessThan(calls.length - 1) // the old tab first
    expect(claimStart(dir)).toBe(false) // claimed, so no other starter opens a second
  })

  // A rollback (DEV-16822, docs/work.md): main moved back past what the runner ran. The screen, open
  // meanwhile, looks every second and starts a runner when it finds none: never the version being
  // rolled back from, which the link names until the old runner has stopped.
  test("a restart after main was moved back runs main, and a starter meanwhile starts nothing (DEV-16822)", async () => {
    const rex = fakeRex({ panes: { "block:runner": { session: "s:2", window: "w:9" } } })
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
    const repo = realpathSync(fresh())
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.email", "t@t")
    git(repo, "config", "user.name", "t")
    mkdirSync(join(repo, "src"), { recursive: true })
    writeFileSync(join(repo, "src", "runner-main.ts"), "// v1\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "v1")
    const v1 = git(repo, "rev-parse", "HEAD")
    writeFileSync(join(repo, "src", "runner-main.ts"), "// v2\n")
    git(repo, "commit", "-qam", "v2")
    const dir = realpathSync(fresh())
    const [a, b] = slots(dir)
    await checkoutAt(repo, b, git(repo, "rev-parse", "HEAD"), dir, false) // it runs v2
    pin(dir, b)
    git(repo, "reset", "-q", "--hard", v1) // the rollback
    const p = await holding(dir, "block:runner")
    let done = false
    let started = 0
    const restart = restartRunner(dir).finally(() => (done = true))
    while (!done) {
      await ensureRunner(dir, async () => void started++)
      await Bun.sleep(2)
    }
    expect(await restart).toBe(p.pid)
    expect(started).toBe(0)
    expect(pinned(dir)).toBe(a)
    expect(git(a, "rev-parse", "HEAD")).toBe(v1)
    expect(rex.calls().filter((c) => c.includes("run --json")).map((c) => c.split(" --label")[0]!.split("--cwd ")[1])).toEqual([a])
  })

  test("a restart after it gave up closes the tab that shows why, and forgets a failed move", async () => {
    const rex = fakeRex({ panes: { "block:down": { session: "s:2", window: "w:7" } } })
    const { dir } = pinnedState()
    writeDown({ error: "TypeError", at: 1, crashes: 5, block: "block:down" }, dir)
    writeUpdate({ to: "b", from: "a", phase: "failed", at: 1, old: 1, oldBlock: null, error: "x" }, dir)
    expect(await ensureRunner(dir)).toBe("down") // only a restart starts it again
    expect(await restartRunner(dir)).toBeNull()
    expect(readDown(dir)).toBeNull()
    expect(readUpdate(dir)).toBeNull()
    expect(rex.calls().filter((c) => /close|run --json/.test(c)).map((c) => c.split(" -- ")[0]!.split(" --cwd")[0])).toEqual(["window close w:7 -s s:2", "--autostart=false run --json -s s:2 --focus=false"])
  })

  test("a restart while the supervisor waits to restart a crashed runner stops it and closes its tab (DEV-10109)", async () => {
    const rex = fakeRex({ panes: { "block:sup": { session: "s:2", window: "w:5" } } })
    const dir = fresh()
    const sup = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/supervisor.ts"), dir, "0", "60000"], { stderr: "pipe", env: { ...process.env, REX_BLOCK: "block:sup" } })
    started.push(sup)
    const reader = sup.stderr.getReader()
    let said = ""
    while (!said.includes("starting it again")) said += new TextDecoder().decode((await reader.read()).value)
    expect(readSupervisor(dir)).toEqual({ pid: sup.pid, block: "block:sup" })
    expect(await ensureRunner(dir, async () => { throw new Error("started a second") })).toBe("starting")
    const t0 = Date.now()
    expect(await stopRunner(dir)).toBeNull() // no runner was running
    expect(await sup.exited).toBe(0)
    expect(Date.now() - t0).toBeLessThan(5000) // TERM ended its wait; it wasn't killed
    expect(readSupervisor(dir)).toBeNull()
    expect(rex.calls().filter((c) => c.includes("close"))).toEqual(["window close w:5 -s s:2"])
  })

  test("a leftover runner.supervisor whose pid now names another process holds nothing back and is never signalled (DEV-10109 review 1)", async () => {
    const rex = fakeRex()
    const dir = fresh()
    const file = join(dir, "runner.supervisor")
    // Not Bun: a supervisor never is anything else.
    const sleeper = Bun.spawn(["sleep", "30"])
    started.push(sleeper)
    writeFileSync(file, JSON.stringify({ pid: sleeper.pid, block: "block:gone" }))
    expect(readSupervisor(dir)).toBeNull()
    expect(await stopRunner(dir)).toBeNull()
    await Bun.sleep(200)
    expect(alive(sleeper.pid)).toBe(true) // not signalled
    expect(rex.calls().some((c) => c.includes("close"))).toBe(false)
    let starts = 0
    expect(await ensureRunner(dir, async () => void starts++)).toBe("started")
    expect(starts).toBe(1)
    // Bun, but started after the file was written: the pid was given to it later.
    const bun = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"])
    started.push(bun)
    writeFileSync(file, JSON.stringify({ pid: bun.pid, block: "block:gone" }))
    const hourAgo = (Date.now() - 3600e3) / 1000
    utimesSync(file, hourAgo, hourAgo)
    expect(readSupervisor(dir)).toBeNull()
    // Taken over by the next supervisor.
    expect(claimSupervisor({ pid: process.pid, block: "block:me" }, dir)).toBe(true)
    expect(readSupervisor(dir)).toEqual({ pid: process.pid, block: "block:me" })
    expect(alive(bun.pid)).toBe(true)
  })

  test("a restart that can't open a tab says Rex's reason", async () => {
    const rex = fakeRex()
    rex.down(true)
    await expect(restartRunner(pinnedState().dir)).rejects.toThrow("no Rex server is running")
  })

  test("its tab goes in the runner's session, else a new one named for it, and its pane is what Rex says", async () => {
    const rex = fakeRex()
    expect(await openRunnerTab("/code", { BOARD_RUNNER_TRIAL: "abc" })).toBe("block:new")
    expect(shown(rex.calls().at(-1)!)).toBe(`--autostart=false run --json -s s:2 --focus=false --cwd /code --label runner -- ${passed()} BOARD_RUNNER_TRIAL=abc <kept open> /code/bin/board-screen /code/src/supervise.ts`)
    const none = fakeRex({ sessions: [{ session_id: "s:1", label: "dev" }], opens: "opened a tab" })
    expect(await openRunnerTab("/code")).toBeNull() // it opened, but Rex didn't say where
    expect(shown(none.calls().at(-1)!)).toBe(`--autostart=false session new ${SESSION} --window runner --cwd /code -- ${passed()} <kept open> /code/bin/board-screen /code/src/supervise.ts`)
  })

  test("a second board's overrides reach its runner's tab by name, and only the ones set (DEV-1258)", async () => {
    const vars = ["BOARD_SCREEN_CONFIG", "BOARD_SCREEN_STATE", "BOARD_RUNNER_SESSION", "WT_ROOT", "VB_SETTINGS", "BOARD_URL", "BOARD_CALLER", "BOARD_TOKEN"]
    const had = Object.fromEntries(vars.map((v) => [v, process.env[v]]))
    try {
      Object.assign(process.env, { BOARD_SCREEN_CONFIG: "/qa/config.json", BOARD_SCREEN_STATE: "/qa/state", BOARD_RUNNER_SESSION: "qa", WT_ROOT: "/qa/wt", VB_SETTINGS: "/qa/settings", BOARD_URL: "http://qa/api/board", BOARD_CALLER: "qa", BOARD_TOKEN: "secret" })
      const rex = fakeRex({ sessions: [{ session_id: "s:5", label: "qa" }] })
      await openRunnerTab("/code")
      const line = shown(rex.calls().at(-1)!)
      expect(line).toBe("--autostart=false run --json -s s:5 --focus=false --cwd /code --label runner -- env BOARD_SCREEN_CONFIG=/qa/config.json BOARD_SCREEN_STATE=/qa/state BOARD_RUNNER_SESSION=qa WT_ROOT=/qa/wt VB_SETTINGS=/qa/settings BOARD_CALLER=qa <kept open> /code/bin/board-screen /code/src/supervise.ts")
      expect(line).not.toContain("secret") // a secret never goes on a command line
      expect(line).not.toContain("BOARD_URL") // bin/board-screen sets it from VB_SETTINGS
      // What its agents are told carries them all, so an `issue runner start` of theirs starts this board's runner.
      expect(issueCommand("/x/bin/issue", passedEnv())).toBe("BOARD_SCREEN_CONFIG=/qa/config.json BOARD_SCREEN_STATE=/qa/state BOARD_RUNNER_SESSION=qa WT_ROOT=/qa/wt VB_SETTINGS=/qa/settings BOARD_CALLER=qa /x/bin/issue")
      delete process.env.VB_SETTINGS // the default board: a screen opened as another caller doesn't start the runner as it
      expect(passedEnv().BOARD_CALLER).toBeUndefined()
      for (const v of ["BOARD_SCREEN_CONFIG", "WT_ROOT", "VB_SETTINGS", "BOARD_URL", "BOARD_CALLER"]) delete process.env[v]
      process.env.BOARD_RUNNER_SESSION = SESSION // the state folder stays: a test can't reach the default
      const plain = fakeRex()
      await openRunnerTab("/code")
      expect(shown(plain.calls().at(-1)!)).toEndWith(`-- env BOARD_SCREEN_STATE=/qa/state BOARD_RUNNER_SESSION=${SESSION} <kept open> /code/bin/board-screen /code/src/supervise.ts`) // only what is set
    } finally {
      for (const [v, x] of Object.entries(had)) x === undefined ? delete process.env[v] : (process.env[v] = x)
    }
  })

  test("the runner a second board's screen starts, run as Rex runs it (none of the caller's environment), is on that board, with its secret (DEV-1258)", () => {
    const home = fresh() // the default settings name another board, as Jacob's do
    mkdirSync(join(home, ".config/vb"), { recursive: true })
    writeFileSync(join(home, ".config/vb/settings"), "board_url=http://default.invalid/api\nme=jacob\n")
    writeFileSync(join(home, ".config/vb/callers.env"), "jacob=default-secret\nqa=wrong-board-secret\n")
    const qa = fresh()
    writeFileSync(join(qa, "settings"), `board_url=http://qa.invalid/api\nme=jacob\ncallers_file=${qa}/callers.env\n`)
    writeFileSync(join(qa, "callers.env"), "qa=qa-secret\n")
    const show = join(qa, "show.ts")
    writeFileSync(show, 'console.log([process.env.BOARD_URL, process.env.BOARD_TOKEN, process.env.BOARD_CALLER, process.env.BOARD_SCREEN_STATE].join(" "))')
    const had = { VB_SETTINGS: process.env.VB_SETTINGS, BOARD_CALLER: process.env.BOARD_CALLER }
    try {
      Object.assign(process.env, { VB_SETTINGS: join(qa, "settings"), BOARD_CALLER: "qa" })
      const code = join(import.meta.dir, "..")
      const cmd = runnerCommand(code).slice(0, -1).concat(show) // the tab's command, printing what the runner would get
      const out = execFileSync("env", ["-i", `HOME=${home}`, "PATH=/usr/bin:/bin", ...cmd], { encoding: "utf8" })
      expect(out.trim()).toBe(`http://qa.invalid/api qa-secret qa ${process.env.BOARD_SCREEN_STATE}`)
    } finally {
      for (const [v, x] of Object.entries(had)) x === undefined ? delete process.env[v] : (process.env[v] = x)
    }
  })

  test("waiting for Rex: at once when it answers, once it comes up, and not for ever; never starting it", async () => {
    const rex = fakeRex()
    expect(await waitForRex(0)).toBe(true)
    rex.down(true)
    expect(await waitForRex(0)).toBe(false)
    const waiting = waitForRex(30000)
    while (rex.calls().length < 3) await Bun.sleep(10) // it has been told no
    rex.down(false)
    expect(await waiting).toBe(true)
    expect(new Set(rex.calls())).toEqual(new Set(["--autostart=false ls --json"]))
  })

  test("handing over releases its own lock and leaves a starter, which sees the state folder and no pane", async () => {
    const dir = fresh()
    lock(dir)
    process.env.REX_BLOCK = "block:closing"
    try {
      expect(handOver(dir, ["/bin/sh", "-c", 'echo "state=$BOARD_SCREEN_STATE block=[$REX_BLOCK]"; echo "said on stderr" >&2'])).toBeNumber()
    } finally {
      delete process.env.REX_BLOCK
    }
    expect(runnerPid(dir)).toBeNull()
    const log = join(dir, "start.log")
    for (let i = 0; i < 100 && !readFileSync(log, "utf8").includes("stderr"); i++) await Bun.sleep(20)
    expect(readFileSync(log, "utf8")).toBe(`state=${dir} block=[]\nsaid on stderr\n`)
    // Another runner's lock stays.
    const other = await running()
    lock(dir, other.pid)
    handOver(dir, ["/usr/bin/true"])
    expect(runnerPid(dir)).toBe(other.pid)
  })
})

// A runner killed without releasing its lock (KILL, a crash, a reboot) leaves its pid behind, and the
// system may later give that pid to any process (DEV-1359). That process started after the lock was
// written, so it isn't the runner: not shown as up, not signalled by gr, and its lock is taken over.
const leftover = (dir: string, pid: number) => {
  const path = join(dir, "runner.lock")
  writeFileSync(path, String(pid))
  const past = new Date(Date.now() - 60_000)
  utimesSync(path, past, past) // written a minute ago, before the process now holding the pid
}

test("a lock whose pid now names another process isn't a runner's: never signalled, taken over", async () => {
  const dir = fresh()
  const other = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"]) // even another Bun process
  try {
    leftover(dir, other.pid)
    expect(runnerPid(dir)).toBeNull()
    let started = 0
    expect(await ensureRunner(dir, async () => void started++)).toBe("started") // not "running"
    expect(await stopRunner(dir)).toBeNull() // gr, `issue runner restart`
    await Bun.sleep(200)
    expect(alive(other.pid)).toBe(true)
    expect(lock(dir)).toBe(true)
    expect(runnerPid(dir)).toBe(process.pid)
    unlock(dir)
  } finally {
    other.kill("SIGKILL")
  }
})

test("a lock written by its live process holds, however old the file; one naming a process that isn't Bun doesn't", () => {
  const dir = fresh()
  const runner = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"]) // a runner is Bun
  const other = Bun.spawn(["sleep", "30"])
  try {
    writeFileSync(join(dir, "runner.lock"), String(runner.pid)) // as that runner wrote it
    expect(runnerPid(dir)).toBe(runner.pid)
    expect(lock(dir)).toBe(false)
    const info = processInfo(runner.pid)!
    expect(Math.abs(info.start - Date.now())).toBeLessThan(3000)
    expect(info.program).toMatch(/^bun/)
    expect(processInfo(process.pid)!.start).toBe(performance.timeOrigin)
    // The issue's reproduction: a `sleep` started, then its pid written as the lock.
    writeFileSync(join(dir, "runner.lock"), String(other.pid))
    expect(runnerPid(dir)).toBeNull()
  } finally {
    runner.kill("SIGKILL")
    other.kill("SIGKILL")
  }
})

// The screen asks every second, on its UI thread, so it asks without blocking; its answers are the
// runner's own (DEV-11109).
test("the screen's check of the lock, which doesn't block, answers as runnerPid does", async () => {
  const dir = fresh()
  const runner = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"])
  const other = Bun.spawn(["sleep", "30"])
  try {
    expect(await runnerPidAsync(dir)).toBeNull() // no lock
    writeFileSync(join(dir, "runner.lock"), String(runner.pid))
    expect(await runnerPidAsync(dir)).toBe(runner.pid)
    const info = (await processInfoAsync(runner.pid))!
    expect(Math.abs(info.start - processInfo(runner.pid)!.start)).toBeLessThan(2000)
    expect(info.program).toBe(processInfo(runner.pid)!.program)
    const past = new Date(Date.now() - 60_000)
    utimesSync(join(dir, "runner.lock"), past, past) // written before its process started: a reused pid
    expect(await runnerPidAsync(dir)).toBeNull()
    writeFileSync(join(dir, "runner.lock"), String(other.pid)) // not Bun
    expect(await runnerPidAsync(dir)).toBeNull()
    expect(await processInfoAsync(999999)).toBeNull() // no such process
    writeFileSync(join(dir, "runner.lock"), String(process.pid))
    expect(await runnerPidAsync(dir)).toBe(process.pid)
    const path = process.env.PATH
    process.env.PATH = dir // no ps: can't tell, so a live pid holds it, as before
    try {
      expect(await processInfoAsync(runner.pid)).toBeUndefined()
      writeFileSync(join(dir, "runner.lock"), String(other.pid))
      expect(await runnerPidAsync(dir)).toBe(other.pid)
    } finally {
      process.env.PATH = path
    }
  } finally {
    runner.kill("SIGKILL")
    other.kill("SIGKILL")
  }
})

// A `ps` that answers late (a loaded machine, a busy screen) still sees the runner's start as it was
// when it ran: the clock is read before asking it, as processInfo does (DEV-11109 review 1).
test("a late ps doesn't make the lock's runner seem younger than its lock", async () => {
  const dir = fresh()
  const bin = mkdtempSync(join(tmpdir(), "late-ps-"))
  const ps = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim()
  writeFileSync(join(bin, "ps"), `#!/bin/sh\nout=$(${ps} "$@")\ncode=$?\nsleep 3\nprintf '%s\\n' "$out"\nexit $code\n`)
  chmodSync(join(bin, "ps"), 0o755)
  const runner = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30000)"])
  const path = process.env.PATH
  try {
    writeFileSync(join(dir, "runner.lock"), String(runner.pid))
    process.env.PATH = `${bin}:${path}`
    expect(await runnerPidAsync(dir)).toBe(runner.pid)
  } finally {
    process.env.PATH = path
    runner.kill("SIGKILL")
  }
}, 10000)

// Two starters finding the same stale lock: only the one that makes runner.lock.break replaces it, so
// they can't both remove it and both believe they hold the lock (DEV-1359).
test("a stale lock is taken over only by the starter holding the breaker; a dead starter's breaker expires", () => {
  const dir = fresh()
  writeFileSync(join(dir, "runner.lock"), "999999") // no such process
  mkdirSync(join(dir, "runner.lock.break")) // another starter is taking it over
  expect(lock(dir)).toBe(false)
  expect(readFileSync(join(dir, "runner.lock"), "utf8")).toBe("999999")
  const past = new Date(Date.now() - 60_000)
  utimesSync(join(dir, "runner.lock.break"), past, past) // that starter died holding it
  expect(lock(dir)).toBe(true)
  expect(runnerPid(dir)).toBe(process.pid)
  expect(existsSync(join(dir, "runner.lock.break"))).toBe(false)
  unlock(dir)
})
