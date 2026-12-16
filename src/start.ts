// Starting, stopping and restarting the runner (DEV-620, DEV-1071). The runner is a background tab
// labelled `runner` in the Rex session `board`. Rex's config starts it when the Rex server starts,
// the screen when it finds none, and a runner whose pane is gone starts its replacement
// (ensureRunner); gr, or `issue runner restart`, restarts one that's failing. Its tab runs it under a
// supervisor (src/supervise.ts) from its own pinned checkout (src/checkout.ts), and it moves itself
// to new code after a merge (src/update.ts). The lock and the other state files are src/requests.ts.

import {
  execFile,
  spawn,
} from "node:child_process"
import {
  mkdirSync,
  openSync,
} from "node:fs"
import { join } from "node:path"
import {
  closeTab,
  sessionLabelled,
} from "./agents"
import {
  backToMain,
  ensurePinned,
  pin,
} from "./checkout"
import {
  alive,
  claimStart,
  clearDown,
  clearStart,
  clearUpdate,
  dropSupervisor,
  holds,
  lock,
  markKilled,
  ownStateDir,
  readDown,
  readStatus,
  readSupervisor,
  readUpdate,
  runnerPid,
  stateDir,
  takeLock,
  unlock,
  writeDownSh,
  writeUpdate,
} from "./requests"

/** The Rex session the runner's tab goes in, made when there is none ($BOARD_RUNNER_SESSION moves it). */
export const RUNNER_SESSION = () => process.env.BOARD_RUNNER_SESSION || "board"

/** The runner's tab was closed (SIGHUP): Rex kills it within seconds, too soon to notice its pane is
 *  gone on a tick. So it releases the lock and starts `issue runner start --wait` detached (its own
 *  session, so the hangup doesn't reach it), which starts the replacement in a new tab of `board`,
 *  with this runner's overrides (runnerCommand: Rex's tab wouldn't have them otherwise). It inherits
 *  them; `dir` is added only when it isn't this process's own (a test's), so a runner on the
 *  defaults stays on them and its replacement's briefs don't name the default folder.
 *  Its output goes to <state>/start.log. Its supervisor (the hangup reaches it too) ends with it, so it
 *  stops naming itself first, or the starter would wait on it. `argv` replaces the starter in tests.
 *  Returns its pid. */
export function handOver(dir = stateDir(), argv = [join(new URL("..", import.meta.url).pathname, "bin/issue"), "runner", "start", "--wait"]): number | undefined {
  unlock(dir)
  dropSupervisor(process.ppid, dir)
  mkdirSync(dir, { recursive: true })
  const log = openSync(join(dir, "start.log"), "a")
  const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: ["ignore", log, log], env: { ...process.env, ...(ownStateDir(dir) ? {} : { BOARD_SCREEN_STATE: dir }), REX_BLOCK: "", REX_SESSION: "" } })
  child.unref()
  return child.pid
}

/** What a runner does first: takes the lock (false when another runner has it), drops the start
 *  claim, releases the lock on exit, and stops on INT (by hand) and TERM (`issue runner restart`,
 *  which starts the next one itself). HUP is its tab closing: Rex kills it within seconds, so it hands
 *  over to a detached starter at once (handOver). `starter` replaces the starter in tests. */
export function holdLock(dir = stateDir(), starter?: string[], from?: number): boolean {
  if (!(from ? takeLock(from, dir) : lock(dir))) return false
  clearStart(dir)
  clearDown(dir)
  process.on("exit", () => unlock(dir))
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => process.exit(0))
  process.on("SIGHUP", () => {
    try {
      handOver(dir, starter)
    } catch {}
    process.exit(0)
  })
  return true
}

/** Starts a runner when none runs: "running" when one already does, "starting" when another starter
 *  has just started one or its supervisor is waiting to start it again after a crash (DEV-10109),
 *  "started" when this call did, "down" when the last one crashed too often and its supervisor gave
 *  up (only a restart starts it again). Every starter goes through here: Rex's
 *  config when its server starts (`issue runner start --wait`), the screen, and a runner whose pane is
 *  gone. */
export async function ensureRunner(dir = stateDir(), start: () => Promise<void> = () => startRunner(dir)): Promise<"running" | "starting" | "started" | "down"> {
  if (runnerPid(dir) !== null) return "running"
  if (readDown(dir)) return "down"
  if (readSupervisor(dir) || !claimStart(dir)) return "starting"
  await start()
  return "started"
}

// Every rex call here says --autostart=false: starting the runner must never start a Rex server.
const REX = () => process.env.REX_BIN || "rex"
function rexRun(args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(REX(), ["--autostart=false", ...args], { timeout }, (err, out, stderr) => (err ? reject(new Error((stderr || err.message).trim().split("\n")[0])) : resolve(out))),
  )
}

/** Waits until Rex's server answers, for up to `ms`: Rex's config runs `issue runner start --wait`
 *  while the server is still loading it. False when it never did. */
export async function waitForRex(ms: number): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    try {
      await rexRun(["ls", "--json"], 5000)
      return true
    } catch {
      if (Date.now() >= until) return false
      await Bun.sleep(1000)
    }
  }
}

/** Where the runner's tab goes: the session labelled `label`, or null to make it. */
export const runnerSession = (sessions: { session_id: string; label?: string }[], label = RUNNER_SESSION()): string | null => sessionLabelled(sessions, label)

// What a runner's tab runs around its command (DEV-11354). A command that fails before its supervisor
// says why itself (bin/board-screen finds no board or no caller and exits 2, or this machine's own
// board server doesn't start and it exits 3, DEV-12709; src/supervise.ts doesn't load in a broken
// checkout, the supervisor throws) would otherwise close its tab, or leave the screen opening a new
// one every 20 s: so the tab stays open to show the error, and runner.down.json says it on the screen
// until gr. A clean exit, and one stopped by a signal (HUP, INT, KILL, TERM: its tab
// closed, ctrl+c, `issue runner restart`), end it as before. A runner on trial writes nothing: the old
// runner is still there, and reports and closes it (src/update.ts). `$1` is the state folder.
const KEEP_OPEN = [
  `d=$1; shift`,
  `"$@" && exit 0`,
  `c=$?`,
  `case $c in 129|130|137|143) exit $c ;; esac`,
  `if [ -z "$BOARD_RUNNER_TRIAL" ]; then case $c in 2) why="bin/board-screen found no board_url or no caller secret (exit 2)" ;; 3) why="this machine's board server didn't start: bin/board-server status (exit 3)" ;; *) why="the runner's tab exited with $c before its supervisor could say why: its tab shows the error" ;; esac; ${writeDownSh}; fi`,
  `echo >&2`,
  `echo "board-screen: the runner's tab exited with $c, so it stays open to show why; gr closes it" >&2`,
  `exec sleep 2147483647`,
].join("; ") // one line: it goes through rex's argv, and its log in the tests

/** The variables that move the runner off its defaults (its config, state folder, Rex session,
 *  worktrees, board), which its tab must be given by name: Rex starts a tab's command in a login
 *  shell of its server's, not with the caller's environment, so a second board's runner (a test
 *  board, the work laptop's) read the defaults and took the first one's lock, or its board (DEV-1258).
 *  The board is VB_SETTINGS (its address and callers file) and BOARD_CALLER, which bin/board-screen
 *  reads; BOARD_URL isn't one, since bin/board-screen sets it from the settings, with the secret that
 *  goes with it. BOARD_TOKEN isn't either: a secret doesn't go on a command line, where `ps` shows it.
 *  In the order the command line has them, not name order. */
const PASSED = [
  "BOARD_SCREEN_CONFIG",
  "BOARD_SCREEN_STATE",
  "BOARD_RUNNER_SESSION",
  "WT_ROOT",
  "VB_SETTINGS",
  "BOARD_CALLER",
] as const

/** The ones of PASSED that this process has, to hand on to a runner it starts. BOARD_CALLER only with
 *  VB_SETTINGS: bin/board-screen always sets it, and a screen opened as another caller on the default
 *  board shouldn't start the board's runner as that caller rather than the settings' `me`. */
export const passedEnv = (): Record<string, string> =>
  Object.fromEntries(PASSED.flatMap((k) => (process.env[k] && (k !== "BOARD_CALLER" || process.env.VB_SETTINGS) ? [[k, process.env[k]!]] : [])))

/** The command a runner's tab runs: its supervisor (src/supervise.ts), from the checkout `code`, with
 *  this process's overrides (passedEnv, and `dir` when it isn't this process's own) and `env` set (a
 *  new version on trial), kept open on a failure (KEEP_OPEN) that it writes to `dir`. */
export const runnerCommand = (code: string, extra: Record<string, string> = {}, dir = stateDir(), env = { ...passedEnv(), ...(ownStateDir(dir) ? {} : { BOARD_SCREEN_STATE: dir }), ...extra }) => [
  ...(Object.keys(env).length ? ["env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`)] : []),
  "sh",
  "-c",
  KEEP_OPEN,
  "sh",
  dir,
  join(code, "bin/board-screen"),
  join(code, "src/supervise.ts"),
]

/** Opens a runner's tab, labelled `runner`, in the Rex session `board` (made with this tab as its first
 *  when there is none), without moving Jacob's view, with this process's overrides passed on
 *  (runnerCommand). Its block, when Rex says. Not --keep-open: a tab whose supervisor ended cleanly
 *  closes; one that failed (it gave up, or never got going) is kept open by its command
 *  (runnerCommand). */
export async function openRunnerTab(code: string, env: Record<string, string> = {}, dir = stateDir()): Promise<string | null> {
  const cmd = runnerCommand(code, env, dir)
  const { sessions } = JSON.parse(await rexRun(["ls", "--json"])) as { sessions: { session_id: string; label?: string }[] }
  const id = runnerSession(sessions)
  const out = id
    ? await rexRun(["run", "--json", "-s", id, "--focus=false", "--cwd", code, "--label", "runner", "--", ...cmd])
    : await rexRun(["session", "new", RUNNER_SESSION(), "--window", "runner", "--cwd", code, "--", ...cmd])
  try {
    return (JSON.parse(out) as { block_ids?: string[] }).block_ids?.[0] ?? null
  } catch {
    return null
  }
}

/** Starts the runner, under its supervisor, from its own checkout (src/checkout.ts: made at `main` the
 *  first time), in a background tab. A checkout that can't be made leaves it running from this code,
 *  as before. The runner's lock makes a second start harmless. */
export async function startRunner(dir = stateDir()): Promise<void> {
  const here = new URL("..", import.meta.url).pathname
  let code = here
  try {
    code = await ensurePinned(here, dir)
  } catch (err) {
    console.error(`board: the runner's own checkout couldn't be made, so it runs from ${here}: ${(err as Error).message}`)
  }
  await openRunnerTab(code, {}, dir)
}

/** Stops the running runner (TERM, then KILL after 5 s), and its supervisor, waiting to restart it or
 *  not (DEV-10109), and closes their tab (one opened with --keep-open before DEV-10109 would stay).
 *  The runner's process id, or null when none ran. Only a process that holds the lock, or wrote
 *  runner.supervisor, is signalled: a leftover file whose pid now names another process isn't a
 *  runner or a supervisor (DEV-1359), and the next one takes it over. */
export async function stopRunner(dir = stateDir()): Promise<number | null> {
  const sup = readSupervisor(dir) // read first: it stops naming itself as it ends
  const pid = runnerPid(dir)
  const closed: string[] = []
  const close = async (block: string | null | undefined) => {
    if (!block || closed.includes(block)) return
    closed.push(block)
    await closeTab(block).catch(() => false)
  }
  if (pid !== null) {
    const block = readStatus(dir)?.pid === pid ? readStatus(dir)?.block : null
    await stopProcess(pid, dir)
    unlock(dir, pid) // a killed runner can't release its own lock
    await close(block)
  }
  if (sup && sup.pid !== process.pid) {
    await stopProcess(sup.pid, dir)
    dropSupervisor(sup.pid, dir) // a killed one can't
    await close(sup.block)
  }
  // A new version on trial: the old runner waits, paused, behind it. It goes too.
  const u = readUpdate(dir)
  if (pid !== null && u?.phase === "trying" && u.old !== pid && holds(u.old, u.at)) {
    writeUpdate({ ...u, phase: "failed", error: "stopped by `issue runner restart`" }, dir)
    process.kill(u.old, "SIGTERM")
    await close(u.oldBlock)
  }
  return pid
}

/** TERM, then KILL after 5 s; back once `pid` is gone (a supervisor whose runner just stopped may
 *  already have), or 2 s after the KILL. The one way to stop a process (DEV-10480): a runner and its
 *  supervisor here, and a new version that failed its trial (src/update.ts). */
export async function stopProcess(pid: number, dir = stateDir()) {
  const kill = (sig: NodeJS.Signals) => {
    try {
      process.kill(pid, sig)
    } catch {}
  }
  kill("SIGTERM")
  for (let i = 0; i < 50 && alive(pid); i++) await Bun.sleep(100)
  if (alive(pid)) {
    markKilled(pid, dir) // a stop, not a crash: its supervisor doesn't start it again (DEV-10160)
    kill("SIGKILL")
    for (let i = 0; i < 20 && alive(pid); i++) await Bun.sleep(100)
  }
}

/** How long a restart holds the start claim over stopping the old runner (and its supervisor, and an
 *  old one behind a trial, each TERM then KILL, and their tabs): past START_GRACE, so no starter fills
 *  the gap with the link's version. */
export const STOPPING = 60000

/** Stops the runner, if one runs, and starts a new one: `issue runner restart`, gr on the screen. When
 *  main was moved back past what it ran (a rollback, docs/work.md), the new one runs main (backToMain):
 *  checked out while the old one still runs (its packages can take minutes), and the link moved only
 *  once it has stopped, all under a start claim held from before the stop, so an open screen finding no
 *  runner meanwhile can't start the version being rolled back from (DEV-16822). With a new version on
 *  trial, the other checkout is that one's: main goes there after the stop. `say` hears of the move, or
 *  that it couldn't, and the old checkout is started then. */
export async function restartRunner(dir = stateDir(), say: (line: string) => void = () => {}): Promise<number | null> {
  const back = () => backToMain(dir).catch((err) => (say(`couldn't check main out for the runner, so it runs what it ran: ${(err as Error).message}`), null))
  const u = readUpdate(dir)
  const onTrial = u?.phase === "trying" && holds(u.old, u.at)
  let to = onTrial ? null : await back()
  clearStart(dir) // a restart starts one whatever the claim
  claimStart(dir, Date.now() + STOPPING)
  const pid = await stopRunner(dir)
  if (onTrial) to = await back()
  if (to) {
    pin(dir, to.slot)
    say(`main no longer has the commit the runner ran, so it runs main (${to.sha.slice(0, 7)}) now`)
  }
  // One that gave up: its tab (kept open to show why) goes, and it's tried again.
  const down = readDown(dir)
  if (down?.block) await closeTab(down.block).catch(() => false)
  clearDown(dir)
  // A move to a new version that failed is tried again by the new runner.
  if (readUpdate(dir)?.phase === "failed") clearUpdate(dir)
  clearStart(dir)
  claimStart(dir)
  await startRunner(dir)
  return pid
}
