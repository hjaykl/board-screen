// How the screen and the runner talk, through files in the state folder
// ($XDG_STATE_HOME/board-screen, or $BOARD_SCREEN_STATE):
//   queue/<time>-<id>.json  what the screen asks of agents (start, resurrect or message one, review, clear up); the
//                           runner does each in order and deletes it, so nothing is lost while the
//                           runner is busy or restarting
//   runner.lock             the running runner's process id: one runner at a time
//   runner.json             the runner's heartbeat and its latest error, which the screen shows
//   runner.starting         when a starter last started one (a short claim, so two don't race)
// The runner is a background tab labelled `runner` in the Rex session `board`. Rex's config starts it
// when the Rex server starts, the screen when it finds none, and a runner whose pane is gone starts
// its replacement (ensureRunner); gr, or `issue runner restart`, restarts one that's failing.

import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { closeTab } from "./agents"

export const stateDir = () => process.env.BOARD_SCREEN_STATE || join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "board-screen")

export type Request =
  | { kind: "assign"; issue: string; profile: string; cwd: string }
  | { kind: "send"; issue: string; text: string; upto?: string } // a message (upto: its reply's board ID): opens a turn
  // Bring back the issue's agent whose tab closed, in the same conversation (its `resume` label),
  // told what Jacob wrote meanwhile (DEV-96). A pane that's still open is only brought into view.
  | { kind: "resurrect"; issue: string; cwd: string }
  | { kind: "command"; issue: string; text: string } // one of the agent's own commands: no turn
  | { kind: "clearUp"; issue: string; cwd: string } // the issue is done
  // The agent says its work is finished (`issue ready`): its summary is posted and the issue moves
  // to In Review. Its issue is the one whose agent runs in `block`, else `issue` (from its branch).
  | { kind: "ready"; issue: string; block?: string; text: string; id: string }
  | { kind: "review"; issue: string; cwd: string } // ask the reviewer now (R): a first review
  // Jacob approved (a): with no team stage, land the branch on main (rebase, tests, fast-forward,
  // push if the project says so), then Done; with one, hand it to the team. `drop`: needs he said
  // to drop, once it lands.
  | { kind: "approve"; issue: string; cwd: string; drop?: string[] }
export type Queued = { file: string; req: Request }

function writeAtomic(path: string, data: string) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

let asked = 0 // this process's requests so far: orders two asked in the same millisecond

/** Queues a request; returns its file, which is gone once the runner has done it. */
export function enqueue(req: Request, dir = stateDir()): string {
  const q = join(dir, "queue")
  mkdirSync(q, { recursive: true })
  // Time first and zero-padded, then this process's count, so a sorted listing is the order they
  // were asked in.
  const name = `${String(Date.now()).padStart(15, "0")}-${String(asked++).padStart(9, "0")}-${crypto.randomUUID().slice(0, 8)}.json`
  writeAtomic(join(q, name), JSON.stringify(req))
  return join(q, name)
}

/** The waiting requests, oldest first. A file that doesn't parse is dropped. */
export function pending(dir = stateDir()): Queued[] {
  const q = join(dir, "queue")
  if (!existsSync(q)) return []
  const out: Queued[] = []
  for (const name of readdirSync(q).filter((n) => n.endsWith(".json")).sort()) {
    const file = join(q, name)
    try {
      out.push({ file, req: JSON.parse(readFileSync(file, "utf8")) as Request })
    } catch {
      rmSync(file, { force: true })
    }
  }
  return out
}

export const done = (q: Queued) => rmSync(q.file, { force: true })

// ---- one runner at a time

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** The running runner's process id, or null. */
export function runnerPid(dir = stateDir()): number | null {
  try {
    const pid = Number(readFileSync(join(dir, "runner.lock"), "utf8").trim())
    return pid > 0 && alive(pid) ? pid : null
  } catch {
    return null
  }
}

/** Takes the lock for this process: false when another live runner has it. A stale lock (its
 *  process gone) is taken over. */
export function lock(dir = stateDir(), pid = process.pid): boolean {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "runner.lock")
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(path, String(pid), { flag: "wx" })
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      const other = runnerPid(dir)
      if (other !== null && other !== pid) return false
      rmSync(path, { force: true })
    }
  }
  return false
}

export function unlock(dir = stateDir(), pid = process.pid) {
  const path = join(dir, "runner.lock")
  try {
    if (Number(readFileSync(path, "utf8").trim()) === pid) rmSync(path)
  } catch {}
}

// ---- the runner's heartbeat

// `since`: when it started; `okAt`: its last look that could list the agents (null: none yet);
// `block`: its own pane, when it runs in one. A runner from before these were written has none.
export type Status = { pid: number; beat: number; error: string | null; errorAt: number | null; since?: number; okAt?: number | null; block?: string | null }

export const writeStatus = (s: Status, dir = stateDir()) => writeAtomic(join(dir, "runner.json"), JSON.stringify(s))

export function readStatus(dir = stateDir()): Status | null {
  try {
    return JSON.parse(readFileSync(join(dir, "runner.json"), "utf8")) as Status
  } catch {
    return null
  }
}

/** How long every look of a live runner has to fail before it counts as down (DEV-449). */
export const FAILING_AFTER = 30000

/** Why the runner counts as down though it's alive: every look has failed for FAILING_AFTER (its
 *  latest error). Null while it's fine, or when `pid` (the lock's live process) isn't the one that
 *  wrote the status. */
export function failing(s: Status | null, pid: number | null, now = Date.now()): string | null {
  if (!s || pid === null || s.pid !== pid) return null
  const ok = s.okAt ?? s.since
  if (ok === undefined || now - ok < FAILING_AFTER) return null
  return s.error ?? "every look fails"
}

// ---- starting it

/** The Rex session the runner's tab goes in, made when there is none ($BOARD_RUNNER_SESSION moves it). */
export const RUNNER_SESSION = () => process.env.BOARD_RUNNER_SESSION || "board"

/** How long a start is given to take the lock before another starter may try (DEV-620). */
export const START_GRACE = 20000

/** Claims the right to start a runner, for START_GRACE: false when another starter (the screen, Rex's
 *  config, a runner whose pane is gone) claimed it more recently, so two never race to start two
 *  tabs. The lock still decides which runner runs; this only keeps the second tab from appearing. */
export function claimStart(dir = stateDir(), now = Date.now()): boolean {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "runner.starting")
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(path, String(now), { flag: "wx" })
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      let at = 0
      try {
        at = Number(readFileSync(path, "utf8").trim()) || 0
      } catch {}
      if (now - at < START_GRACE) return false
      rmSync(path, { force: true })
    }
  }
  return false
}

/** Drops the start claim: a runner calls it once it holds the lock, so a replacement it starts soon
 *  after (its tab closed within the grace) isn't held back by its own start's claim. */
export const clearStart = (dir = stateDir()) => rmSync(join(dir, "runner.starting"), { force: true })

/** The runner's tab was closed (SIGHUP): Rex kills it within seconds, too soon to notice its pane is
 *  gone on a tick. So it releases the lock and starts `issue runner start --wait` detached (its own
 *  session, so the hangup doesn't reach it), which starts the replacement in a new tab of `board`.
 *  Its output goes to <state>/start.log. `argv` replaces the starter in tests. Returns its pid. */
export function handOver(dir = stateDir(), argv = [join(new URL("..", import.meta.url).pathname, "bin/issue"), "runner", "start", "--wait"]): number | undefined {
  unlock(dir)
  mkdirSync(dir, { recursive: true })
  const log = openSync(join(dir, "start.log"), "a")
  const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: ["ignore", log, log], env: { ...process.env, BOARD_SCREEN_STATE: dir, REX_BLOCK: "", REX_SESSION: "" } })
  child.unref()
  return child.pid
}

/** What a runner does first: takes the lock (false when another runner has it), drops the start
 *  claim, releases the lock on exit, and stops on INT (by hand) and TERM (`issue runner restart`,
 *  which starts the next one itself). HUP is its tab closing: Rex kills it within seconds, so it hands
 *  over to a detached starter at once (handOver). `starter` replaces the starter in tests. */
export function holdLock(dir = stateDir(), starter?: string[]): boolean {
  if (!lock(dir)) return false
  clearStart(dir)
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
 *  has just started one, "started" when this call did. Every starter goes through here: Rex's config
 *  when its server starts (`issue runner start --wait`), the screen, and a runner whose pane is gone. */
export async function ensureRunner(dir = stateDir(), start: () => Promise<void> = startRunner): Promise<"running" | "starting" | "started"> {
  if (runnerPid(dir) !== null) return "running"
  if (!claimStart(dir)) return "starting"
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
export function runnerSession(sessions: { session_id: string; label?: string }[], label = RUNNER_SESSION()): string | null {
  return sessions.find((s) => s.label === label)?.session_id ?? null
}

/** Starts the runner in a background tab labelled `runner` of the Rex session `board` (made with this
 *  tab as its first when there is none), without moving Jacob's view. The runner's lock makes a
 *  second start harmless. */
export async function startRunner(): Promise<void> {
  const here = new URL("..", import.meta.url).pathname
  const cmd = [join(here, "bin/board-screen"), join(here, "src/runner-main.ts")]
  const { sessions } = JSON.parse(await rexRun(["ls", "--json"])) as { sessions: { session_id: string; label?: string }[] }
  const id = runnerSession(sessions)
  if (id) await rexRun(["run", "-s", id, "--focus=false", "--keep-open", "--cwd", here, "--label", "runner", "--", ...cmd])
  else await rexRun(["session", "new", RUNNER_SESSION(), "--window", "runner", "--keep-open", "--cwd", here, "--", ...cmd])
}

/** Stops the running runner (TERM, then KILL after 5 s) and closes its tab, which --keep-open
 *  would leave behind. Its process id, or null when none ran. */
export async function stopRunner(dir = stateDir()): Promise<number | null> {
  const pid = runnerPid(dir)
  if (pid === null) return null
  const block = readStatus(dir)?.pid === pid ? readStatus(dir)?.block : null
  process.kill(pid, "SIGTERM")
  for (let i = 0; i < 50 && alive(pid); i++) await Bun.sleep(100)
  if (alive(pid)) {
    process.kill(pid, "SIGKILL")
    for (let i = 0; i < 20 && alive(pid); i++) await Bun.sleep(100)
  }
  unlock(dir, pid) // a killed runner can't release its own lock
  if (block) await closeTab(block).catch(() => false)
  return pid
}

/** Stops the runner, if one runs, and starts a new one: `issue runner restart`, gr on the screen. */
export async function restartRunner(dir = stateDir()): Promise<number | null> {
  const pid = await stopRunner(dir)
  clearStart(dir) // a restart starts one whatever the claim
  claimStart(dir)
  await startRunner()
  return pid
}
