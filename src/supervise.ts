// The runner's tab runs this, not the runner itself (DEV-1071): it starts src/runner-main.ts and starts
// it again when it exits with an error, after 2 s, then 10 s, then 60 s. Three crashes within 5
// minutes and it stops trying: it writes <state>/runner.down.json (the error, which the screen shows
// in Needs you as "runner failing: <error>"), and its tab stays open to show why. Only
// `issue runner restart` (gr) starts one again after that: ensureRunner leaves a runner that gave up
// alone.
//
// One supervisor per state folder (DEV-10109): it names itself in <state>/runner.supervisor while it
// lives, waits included, and ensureRunner starts nothing while that one is alive, so a screen can't
// start a second supervisor while the first waits to restart its runner, and the crash count is this
// one's alone. A supervisor that finds another alive stops at once.
//
// The supervisor failing itself writes runner.down.json too, and the tab stays open on any failure,
// even one before this file loads (src/start.ts: runnerCommand, DEV-11354).
//
// A clean exit (0: stopped by hand, by `issue runner restart`, its tab closed, handed over to a new
// version, or another runner holds the lock), or TERM, INT, HUP or a SIGKILL sent on purpose
// (runner.killed), ends the supervisor too, and its tab closes with it
// (the tab isn't opened with --keep-open).
//
// A runner on trial (a new version starting beside the old one, src/update.ts) is started with
// BOARD_RUNNER_TRIAL=<sha>, its supervisor beside the old one's: while the old runner waits on it
// (runner.update.json: trying <sha>), a crash isn't restarted, since the old runner is still there to
// carry on. Once the old runner has gone (it died mid-hand-over, DEV-1278) it's the runner, and its
// crashes are restarted like any other, its supervisor taking over runner.supervisor. The crash's
// error goes to runner.trial-error.json for the old one to report.

import { join } from "node:path"
import {
  claimSupervisor,
  clearDown,
  type Down,
  dropSupervisor,
  holds,
  killedOnPurpose,
  readSupervisor,
  readUpdate,
  stateDir,
  type Supervisor,
  writeDown,
  writeTrialError,
} from "./requests"

/** How long to wait before each restart, by its place in the run of crashes (each within WINDOW of
 *  the one before): the first, the second, the third and after. */
export const BACKOFF = [2000, 10000, 60000]
/** This many crashes within WINDOW and it gives up. */
export const GIVE_UP_AFTER = 3
export const WINDOW = 5 * 60000

/** After a crash at `crashes`' last time: how long to wait before starting it again, or null to give
 *  up (GIVE_UP_AFTER crashes within WINDOW of the last). The wait grows along a run of crashes, each
 *  within WINDOW of the one before, so a runner that keeps crashing every few minutes (never three in
 *  one window) waits 60 s from its third crash on; a gap of WINDOW without one starts the run again. */
export function afterCrash(crashes: number[], now: number, backoff = BACKOFF, window = WINDOW, limit = GIVE_UP_AFTER): number | null {
  const recent = crashes.filter((t) => now - t < window).length
  if (recent >= limit) return null
  const sorted = [...crashes].sort((a, b) => a - b)
  let run = 1
  for (let i = sorted.length - 1; i > 0 && sorted[i]! - sorted[i - 1]! < window; i--) run++
  return backoff[Math.min(run, backoff.length) - 1]!
}

/** The line of a crash's output worth showing: the last that names an error, else the last line. */
export function crashLine(output: string): string {
  const lines = output.split("\n").map((l) => l.trim()).filter(Boolean)
  // The runner's own messages are `board-runner: …`, or an ISO time then what failed.
  const named = lines.filter((l) => /^(board-runner:|\w*Error\b|error:)/.test(l))
  const line = named.at(-1) ?? lines.at(-1) ?? ""
  return line.replace(/^board-runner:\s*/, "").slice(0, 300)
}

// Signals that mean someone stopped it, not that it crashed. Not SIGKILL: macOS sends it when memory
// runs out, which is a crash (DEV-10160); a SIGKILL sent on purpose is marked first (markKilled).
const STOPS = new Set(["SIGTERM", "SIGINT", "SIGHUP"])

export type SuperviseOpts = {
  argv: string[]
  dir?: string
  /** The sha a trial runner is on (BOARD_RUNNER_TRIAL), else none. */
  trial?: string | null
  env?: Record<string, string | undefined>
  backoff?: number[]
  window?: number
  log?: (line: string) => void
  /** Where the runner's error output goes besides the crash's tail: the tab (stderr). */
  tee?: (chunk: Uint8Array) => void
}

/** How a supervisor ended: its runner exited cleanly or was stopped (or another supervisor is in
 *  charge), it gave up after crashing too often (runner.down.json), or a runner on trial crashed. */
export type Outcome = "stopped" | "down" | "trial"

/** Runs the runner until it exits cleanly or crashes too often. */
export async function supervise(o: SuperviseOpts): Promise<Outcome> {
  const dir = o.dir ?? stateDir()
  const log = o.log ?? ((l: string) => console.error(`${new Date().toISOString()} supervisor: ${l}`))
  const tee = o.tee ?? ((c: Uint8Array) => void process.stderr.write(c))
  const me: Supervisor = { pid: process.pid, block: (o.env?.REX_BLOCK ?? process.env.REX_BLOCK) || null }
  // A new version's supervisor starts beside the old one's, and takes over only once its runner is
  // the runner (below). Any other leaves one that's already there in charge.
  if (claimSupervisor(me, dir)) clearDown(dir)
  else if (!o.trial) {
    log(`a supervisor is already running (process ${readSupervisor(dir)?.pid}); nothing to do`)
    return "stopped"
  }
  const crashes: number[] = []
  let env = { ...process.env, ...o.env }
  let stopping = false
  let child: { kill(sig?: NodeJS.Signals): void } | null = null
  let wake = () => {}
  const stopped = new Promise<void>((r) => (wake = r))
  // INT and HUP reach the runner too (its tab's process group); TERM sent to the supervisor alone is
  // passed on. Either way it waits for the runner to exit, then exits itself; one waiting to restart
  // it stops waiting (`issue runner restart` stops it so).
  const onStop = (sig: NodeJS.Signals) => {
    stopping = true
    if (sig === "SIGTERM") child?.kill("SIGTERM")
    wake()
  }
  const sigs = ["SIGINT", "SIGTERM", "SIGHUP"] as const
  for (const s of sigs) process.on(s, onStop)
  // Still the one in charge: a new version's supervisor took over (`force`) means this one stands down.
  const inCharge = (force: boolean) => {
    if (claimSupervisor(me, dir, force)) return true
    log(`another supervisor (process ${readSupervisor(dir)?.pid}) is in charge of the runner; this one stops`)
    return false
  }
  try {
    for (;;) {
      let tail = ""
      const proc = Bun.spawn(o.argv, { env, stdin: "inherit", stdout: "inherit", stderr: "pipe" })
      child = proc
      const errs = (async () => {
        const dec = new TextDecoder()
        const reader = proc.stderr.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          tee(value)
          tail = (tail + dec.decode(value, { stream: true })).slice(-4000)
        }
      })()
      const code = await proc.exited
      await errs.catch(() => {})
      const signal = proc.signalCode === null ? null : String(proc.signalCode)
      if (code === 0 || stopping || (signal && STOPS.has(signal)) || (signal === "SIGKILL" && killedOnPurpose(proc.pid, dir))) return "stopped"
      const why = crashLine(tail) || (signal ? `killed by ${signal}` : `exited with ${code}`)
      // A trial's crash: the old runner is still there, and reports it.
      if (o.trial && onTrial(dir, o.trial)) {
        writeTrialError({ sha: o.trial, error: why, at: Date.now() }, dir)
        log(`the new version crashed on trial (${why}); the old runner stays`)
        return "trial"
      }
      // From here until the restart, runner.supervisor is what keeps a starter from starting another.
      if (!inCharge(!!o.trial)) return "stopped"
      const now = Date.now()
      crashes.push(now)
      const wait = afterCrash(crashes, now, o.backoff, o.window)
      if (wait === null) {
        const down: Down = { error: why, at: now, crashes: crashes.filter((t) => now - t < (o.window ?? WINDOW)).length, block: me.block }
        writeDown(down, dir)
        log(`it crashed ${down.crashes} times within ${Math.round((o.window ?? WINDOW) / 60000)} minutes, so it stays down: ${why}. \`issue runner restart\` (gr) starts it again`)
        return "down"
      }
      log(`the runner crashed (${why}); starting it again in ${Math.round(wait / 1000)} s`)
      await Promise.race([Bun.sleep(wait), stopped])
      if (stopping || !inCharge(false)) return "stopped"
      // Only the first start takes over from an old runner; a restart is an ordinary start.
      env = { ...env, BOARD_RUNNER_TAKEOVER: "" }
    }
  } finally {
    for (const s of sigs) process.off(s, onStop)
    dropSupervisor(me.pid, dir)
  }
}

/** Whether `sha` is still on trial: the old runner is waiting on it (runner.update.json says trying,
 *  for this commit, and the old runner is still there, by holds: one that died mid-hand-over isn't there to report, and a process
 *  given its pid since isn't it). Once it passed it's the runner, for good: the file moves on to the next commit
 *  this runner tries, and a failed try of that one says nothing about this one. */
export const onTrial = (dir: string, sha: string) => {
  const u = readUpdate(dir)
  return u?.to === sha && u.phase === "trying" && holds(u.old, u.at)
}

if (import.meta.main) {
  const here = new URL("..", import.meta.url).pathname
  const dir = stateDir()
  const trial = process.env.BOARD_RUNNER_TRIAL || null
  try {
    // Exits 1 when it gave up or a trial crashed: its tab's command keeps the tab open to show why
    // (runnerCommand), until gr closes it (runner.down.json names it).
    const outcome = await supervise({ argv: [process.execPath, join(here, "src/runner-main.ts")], dir, trial })
    process.exit(outcome === "stopped" ? 0 : 1)
  } catch (err) {
    // The supervisor itself failed (DEV-11354): the screen says why, and its tab stays open to show
    // the rest (runnerCommand). A trial's old runner reports it instead.
    const why = `the runner's supervisor failed: ${(err as Error).message}`.slice(0, 300)
    if (!trial) writeDown({ error: why, at: Date.now(), crashes: 0, block: process.env.REX_BLOCK || null }, dir)
    console.error(err)
    process.exit(1)
  }
}
