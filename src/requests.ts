// How the screen and the runner talk, through files in the state folder
// ($XDG_STATE_HOME/board-screen, or $BOARD_SCREEN_STATE):
//   queue/<time>-<n>-<id>.json  what the screen asks of agents (start, resurrect or message one, review,
//                           approve, clear up), and agents of the board (`issue ready|thread|new|follow-up`);
//                           the runner does each in order and deletes it, so nothing is lost while the
//                           runner is busy or restarting
//   answers/<id>.json       the runner's answer to an agent's `issue thread`, `issue new` or
//                           `issue follow-up`, which its `issue` prints and deletes
//   runner.lock             the running runner's process id: one runner at a time
//   runner.json             the runner's heartbeat and its latest error, which the screen shows
//   runner.starting         when a starter last started one (a short claim, so two don't race)
//   runner.down.json        the runner crashed too often and its supervisor gave up (src/supervise.ts)
//   runner.update.json      the runner's move to a new version: trying, passed or failed (src/update.ts)
//   runner.trial-error.json why a new version on trial crashed, for the old runner to report
// Others keep their own files there: the runner's checkouts (src/checkout.ts: runner/a, runner/b,
// runner-checkout), a resurrected agent's first message (prompts/), a worktree's setup log
// (worktrees/<repo>/<branch>.log), start.log, and the message field's history.json (src/field.ts).
// docs/architecture.md has the whole folder.
//
// The runner is a background tab labelled `runner` in the Rex session `board`. Rex's config starts it
// when the Rex server starts, the screen when it finds none, and a runner whose pane is gone starts
// its replacement (ensureRunner); gr, or `issue runner restart`, restarts one that's failing. Its tab
// runs it under a supervisor (src/supervise.ts) from its own pinned checkout (src/checkout.ts), and it
// moves itself to new code after a merge (src/update.ts).

import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { closeTab } from "./agents"
import { ensurePinned } from "./checkout"
import { notUnderTest } from "./guard"

/** The state folder; a test that reaches the default throws (src/guard.ts). */
export const stateDir = () => process.env.BOARD_SCREEN_STATE || notUnderTest(join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "board-screen"), "BOARD_SCREEN_STATE")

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
  // An agent reads its issue's thread (`issue thread`, DEV-1280): the runner answers in
  // answers/<id>.json (writeAnswer), as Markdown, only the messages after `since` when given.
  | { kind: "thread"; issue: string; block?: string; id: string; since?: string }
  // An agent files an issue (`issue new`): in its issue's team and project, labelled from=<its key>,
  // noted in its thread. `needs`: keys (DEV-12) of what the new one waits for. Answered as `thread`.
  | { kind: "file"; issue: string; block?: string; id: string; title: string; body?: string; status: "backlog" | "todo"; needs?: string[] }
  // A Done issue's resurrected agent's work needs another landing (`issue follow-up`, DEV-828): a
  // follow-up issue linked to it, which the agent moves onto. Found as `ready` finds its issue;
  // answered as `thread` (where the agent works now).
  | { kind: "followUp"; issue: string; block?: string; text: string; id: string }
  | { kind: "review"; issue: string; cwd: string } // ask the reviewer now (R): a first review
  // Jacob approved (a): with no team stage, land the branch on main (rebase, tests, fast-forward,
  // push if the project says so), then Done; with one, hand it to the team. `drop`: needs he said
  // to drop, once it lands.
  | { kind: "approve"; issue: string; cwd: string; drop?: string[] }
export type Queued = { file: string; req: Request }

export function writeAtomic(path: string, data: string) {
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

// ---- answers to an agent's request (`issue thread`, `issue new`, `issue follow-up`):
// answers/<id>.json, which the agent's `issue` prints and deletes

export type Answer = { ok: true; text: string } | { ok: false; error: string }
const answerFile = (id: string, dir: string) => join(dir, "answers", `${id.replace(/[^\w-]/g, "")}.json`)

/** How long an answer nobody read is kept: the asker gave up waiting long before. */
const ANSWER_KEPT = 10 * 60_000

export function writeAnswer(id: string, a: Answer, dir = stateDir(), now = Date.now()) {
  const d = join(dir, "answers")
  mkdirSync(d, { recursive: true })
  for (const name of readdirSync(d)) {
    try {
      if (now - statSync(join(d, name)).mtimeMs > ANSWER_KEPT) rmSync(join(d, name), { force: true })
    } catch {}
  }
  writeAtomic(answerFile(id, dir), JSON.stringify(a))
}

/** The runner's answer to request `id`, taken (its file deleted); null while there's none. */
export function takeAnswer(id: string, dir = stateDir()): Answer | null {
  const f = answerFile(id, dir)
  try {
    const a = JSON.parse(readFileSync(f, "utf8")) as Answer
    rmSync(f, { force: true })
    return a
  } catch {
    return null
  }
}

// ---- one runner at a time

/** Whether process `pid` is still running. */
export const alive = (pid: number) => {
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

/** A new version's runner takes the lock over from the old one that started it (`from`, which waits
 *  to see it run: src/update.ts), in one step, so there's never a moment with no runner for a starter
 *  to fill. False when a runner other than `from` holds it. */
export function takeLock(from: number, dir = stateDir(), pid = process.pid): boolean {
  mkdirSync(dir, { recursive: true })
  const other = runnerPid(dir)
  if (other !== null && other !== from && other !== pid) return false
  writeAtomic(join(dir, "runner.lock"), String(pid))
  return true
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
export function holdLock(dir = stateDir(), starter?: string[], from?: number): boolean {
  if (!(from ? takeLock(from, dir) : lock(dir))) return false
  clearStart(dir)
  rmSync(join(dir, "runner.down.json"), { force: true }) // a runner runs: whatever gave up before is over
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

// ---- a runner that gave up, and moving to a new version

/** Its supervisor gave up after crashing too often (src/supervise.ts): the last error, and its tab. */
export type Down = { error: string; at: number; crashes: number; block: string | null }

export function readDown(dir = stateDir()): Down | null {
  try {
    return JSON.parse(readFileSync(join(dir, "runner.down.json"), "utf8")) as Down
  } catch {
    return null
  }
}

/** The runner's move to a new version (src/update.ts): `to` the commit, `from` what it ran; `old` the
 *  old runner's process and pane. Failed: `error` says why, `issue` the merged issue told. */
export type Update = { to: string; from: string; phase: "trying" | "passed" | "failed"; at: number; old: number; oldBlock: string | null; error?: string; issue?: string | null }

export function readUpdate(dir = stateDir()): Update | null {
  try {
    return JSON.parse(readFileSync(join(dir, "runner.update.json"), "utf8")) as Update
  } catch {
    return null
  }
}
export const writeUpdate = (u: Update, dir = stateDir()) => writeAtomic(join(dir, "runner.update.json"), JSON.stringify(u))

/** Starts a runner when none runs: "running" when one already does, "starting" when another starter
 *  has just started one, "started" when this call did, "down" when the last one crashed too often and
 *  its supervisor gave up (only a restart starts it again). Every starter goes through here: Rex's
 *  config when its server starts (`issue runner start --wait`), the screen, and a runner whose pane is
 *  gone. */
export async function ensureRunner(dir = stateDir(), start: () => Promise<void> = () => startRunner(dir)): Promise<"running" | "starting" | "started" | "down"> {
  if (runnerPid(dir) !== null) return "running"
  if (readDown(dir)) return "down"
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

/** The command a runner's tab runs: its supervisor (src/supervise.ts), from the checkout `code`, with
 *  `env` set (a new version on trial). */
export const runnerCommand = (code: string, env: Record<string, string> = {}) => [
  ...(Object.keys(env).length ? ["env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`)] : []),
  join(code, "bin/board-screen"),
  join(code, "src/supervise.ts"),
]

/** Opens a runner's tab, labelled `runner`, in the Rex session `board` (made with this tab as its first
 *  when there is none), without moving Jacob's view. Its block, when Rex says. */
export async function openRunnerTab(code: string, env: Record<string, string> = {}): Promise<string | null> {
  const cmd = runnerCommand(code, env)
  const { sessions } = JSON.parse(await rexRun(["ls", "--json"])) as { sessions: { session_id: string; label?: string }[] }
  const id = runnerSession(sessions)
  const out = id
    ? await rexRun(["run", "--json", "-s", id, "--focus=false", "--keep-open", "--cwd", code, "--label", "runner", "--", ...cmd])
    : await rexRun(["session", "new", RUNNER_SESSION(), "--window", "runner", "--keep-open", "--cwd", code, "--", ...cmd])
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
  await openRunnerTab(code)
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
  // A new version on trial: the old runner waits, paused, behind it. It goes too.
  const u = readUpdate(dir)
  if (u?.phase === "trying" && u.old !== pid && alive(u.old)) {
    writeUpdate({ ...u, phase: "failed", error: "stopped by `issue runner restart`" }, dir)
    process.kill(u.old, "SIGTERM")
    if (u.oldBlock) await closeTab(u.oldBlock).catch(() => false)
  }
  return pid
}

/** Stops the runner, if one runs, and starts a new one: `issue runner restart`, gr on the screen. */
export async function restartRunner(dir = stateDir()): Promise<number | null> {
  const pid = await stopRunner(dir)
  // One that gave up: its tab (kept open to show why) goes, and it's tried again.
  const down = readDown(dir)
  if (down?.block) await closeTab(down.block).catch(() => false)
  rmSync(join(dir, "runner.down.json"), { force: true })
  // A move to a new version that failed is tried again by the new runner.
  if (readUpdate(dir)?.phase === "failed") rmSync(join(dir, "runner.update.json"), { force: true })
  clearStart(dir) // a restart starts one whatever the claim
  claimStart(dir)
  await startRunner(dir)
  return pid
}
