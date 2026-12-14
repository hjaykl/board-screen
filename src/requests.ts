// How the screen and the runner talk, through files in the state folder
// ($XDG_STATE_HOME/board-screen, or $BOARD_SCREEN_STATE):
//   queue/<time>-<id>.json  what the screen asks of agents (start, resurrect or message one, review, clear up); the
//                           runner does each in order and deletes it, so nothing is lost while the
//                           runner is busy or restarting
//   runner.lock             the running runner's process id: one runner at a time
//   runner.json             the runner's heartbeat and its latest error, which the screen shows
// The screen starts the runner (a background Rex tab labelled `runner`) when none is running, and
// offers to restart one that's alive but failing (gr, or `issue runner restart`).

import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { closeTab, homeSession } from "./agents"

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

/** Starts the runner in a background Rex tab (the session $REX_SESSION names, else this pane's, else
 *  any open one), without moving Jacob's view. The runner's lock makes a second start harmless. */
export async function startRunner(): Promise<void> {
  const here = new URL("..", import.meta.url).pathname
  const session = await homeSession()
  const args = ["run", "-s", session, "--focus=false", "--keep-open", "--cwd", here, "--label", "runner", "--", join(here, "bin/board-screen"), join(here, "src/runner-main.ts")]
  return new Promise((resolve, reject) => execFile("rex", args, { timeout: 15000 }, (err, _out, stderr) => (err ? reject(new Error((stderr || err.message).trim().split("\n")[0])) : resolve())))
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
  await startRunner()
  return pid
}
