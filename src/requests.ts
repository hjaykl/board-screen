// How the screen and the runner talk, through files in the state folder
// ($XDG_STATE_HOME/board-screen, or $BOARD_SCREEN_STATE):
//   queue/<time>-<n>-<id>.json  what the screen asks of agents (start, resurrect or message one, review,
//                           approve, clear up), and agents of the board (`issue ready|thread|new|follow-up|log|suggest`);
//                           the runner does each in order and deletes it, so nothing is lost while the
//                           runner is busy or restarting
//   answers/<id>.json       the runner's answer to an agent's `issue ready|thread|new|follow-up|log|suggest`, which
//                           its `issue` prints and deletes
//   runner.lock             the running runner's process id: one runner at a time; it counts only while
//                           that process is Bun and started before the file was written (a pid is reused)
//   runner.lock.break       held for a moment by a starter taking over a stale lock
//   runner.json             the runner's heartbeat and its latest error, which the screen shows
//   runner.starting         when a starter last started one (a short claim, so two don't race)
//   runner.supervisor       the live supervisor's process id and tab: one per state folder (src/supervise.ts)
//   runner.killed           the process id about to be sent SIGKILL on purpose (a stop that TERM didn't
//                           end), so its supervisor doesn't take it for a crash (DEV-10160)
//   runner.down.json        the runner crashed too often and its supervisor gave up (src/supervise.ts),
//                           or its tab's command failed before that (src/start.ts: runnerCommand)
//   runner.update.json      the runner's move to a new version: trying, passed or failed (src/update.ts)
//   runner.trial-error.json why a new version on trial crashed, for the old runner to report
// Others keep their own files there: the runner's checkouts (src/checkout.ts: runner/a, runner/b,
// runner-checkout), a resurrected agent's first message (prompts/), a worktree's setup log
// (worktrees/<repo>/<branch>.log), start.log, the message field's history.json (src/field.ts), the
// machine's test slots (test-slots/, src/slots.ts), and the board views shown flat
// and the view the screen was last on (views.json, src/ui/view-prefs.ts).
// docs/architecture.md has the whole folder.
//
// Starting, stopping and restarting the runner is src/start.ts.

import {
  execFile,
  spawnSync,
} from "node:child_process"
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import {
  basename,
  join,
} from "node:path"
import { notUnderTest } from "./guard"
import type { AgentEntry } from "./log"

const defaultStateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "board-screen")

/** The state folder; a test that reaches the default throws (src/guard.ts). */
export const stateDir = () => process.env.BOARD_SCREEN_STATE || notUnderTest(defaultStateDir(), "BOARD_SCREEN_STATE")

/** Whether `dir` is this process's own state folder, without reaching it (so never throwing under
 *  test): a starter passes a folder on by name only when it isn't (DEV-1258). */
export const ownStateDir = (dir: string) => dir === (process.env.BOARD_SCREEN_STATE || defaultStateDir())

export type Request =
  // Jacob approved (a): with pull requests off, land the branch on main (rebase, tests, fast-forward,
  // push if the project says so), then Done; with them on, it waits for its pull request. `drop`: needs he said
  // to drop, once it lands.
  | { kind: "approve"; issue: string; repo: string; drop?: string[] }
  | { kind: "assign"; issue: string; profile: string; repo: string }
  | { kind: "clearUp"; issue: string; repo: string } // the issue is done
  | { kind: "command"; issue: string; text: string } // one of the agent's own commands: no turn
  // An agent files an issue (`issue new`): in its issue's team and project, labelled from=<its key>,
  // noted in its thread. `needs`: keys (DEV-12) of what the new one waits for. Answered as `thread`.
  | {
      kind: "file"
      block?: string
      body?: string
      branch?: string
      id: string
      issue: string
      needs?: string[]
      status: "backlog" | "todo"
      title: string
    }
  // A Done issue's resurrected agent's work needs another landing (`issue follow-up`, DEV-828): a
  // follow-up issue linked to it, which the agent moves onto. Found as `ready` finds its issue;
  // answered as `thread` (where the agent works now).
  | { kind: "followUp"; issue: string; block?: string; branch?: string; text: string; id: string }
  // Jacob asked for a project's update now (`u`, `issue keeper`, DEV-100): the keeper writes it,
  // unless one is writing already. `issue` is the project's root, `project` its slug.
  | { kind: "keeper"; issue: string; project: string }
  // Jacob asked the lead what's next (`issue lead`, DEV-135): one run, unless one is at it already.
  | { kind: "lead" }
  // An agent adds an entry to today's daily log (`issue log`, DEV-12640): a note or a decision, under
  // its issue, as its author (author=<profile>, project= its issue's), posted once by its id.
  // Answered as `thread`.
  | {
      kind: "log"
      block?: string
      branch?: string
      entry: AgentEntry
      id: string
      issue: string
      text: string
    }
  // Jacob opens a parked issue's pull request (`O`, `issue pr`, DEV-17906): labelled parked.open, its
  // agent brought back to write the description, then the opening goes on as an approval's does.
  | { kind: "openPr"; issue: string; repo: string }
  // Jacob marks a draft pull request ready for review (`a` on one, DEV-12700): the runner runs
  // `gh pr ready` in the background (label pr.ready=<id> meanwhile), and its poll sees the move and
  // says it. `id` keys what it says if that fails.
  | { kind: "prReady"; issue: string; id: string }
  // The agent says its work is finished (`issue ready`): its summary is posted and the issue moves
  // to In Review. Its issue is the one whose agent runs in `block`, else `issue` (from its branch
  // issue-<n>), else the one whose `branch` label is `branch` (a branch with another name, DEV-13335).
  // Answered as `thread`: handed off, or why not.
  | { kind: "ready"; issue: string; block?: string; branch?: string; text: string; id: string }
  // Resurrect the issue's agent whose tab closed, in the same conversation (its `resume` label),
  // told what Jacob wrote meanwhile (DEV-96). A pane that's still open is only brought into view.
  | { kind: "resurrect"; issue: string; repo: string }
  | { kind: "review"; issue: string; repo: string } // ask the reviewer now (R): a first review
  | { kind: "send"; issue: string; text: string; upto?: string } // a message (upto: its reply's board ID): opens a turn
  // A project's keeper, or the lead, files a suggestion (`issue suggest`, DEV-147): who it is comes
  // from its pane (`block`). Its changes, issues by key; `project`, where a new issue or to-do goes.
  // Answered as `thread`: what was filed and what left out, or why nothing was.
  | {
      kind: "suggest"
      block: string
      id: string
      parts: { act: string; issue: string | null; value: string }[]
      project?: string
      together?: boolean
      why: string
    }
  // An agent reads its issue's thread (`issue thread`, DEV-1280): the runner answers in
  // answers/<id>.json (writeAnswer), as Markdown, only the messages after `since` when given.
  | { kind: "thread"; issue: string; block?: string; branch?: string; id: string; since?: string }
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
      out.push({ file, req: JSON.parse(readFileSync(file, "utf8")) })
    } catch {
      rmSync(file, { force: true })
    }
  }
  return out
}

export const done = (q: Queued) => rmSync(q.file, { force: true })

// ---- answers to an agent's request (`issue ready`, `issue thread`, `issue new`, `issue follow-up`, `issue log`, `issue suggest`):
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

/** Process `pid` as `ps` sees it: when it started (ms since the epoch, to within a second) and its
 *  program's name. Null when there's no such process, undefined when it can't be told (no `ps`, or
 *  one that answers otherwise). This process knows itself. */
export function processInfo(pid: number, now = Date.now()): ProcessInfo | null | undefined {
  if (pid === process.pid) return selfInfo()
  const ps = spawnSync("ps", psArgs(pid), { encoding: "utf8", timeout: PS_TIMEOUT })
  return ps.error ? undefined : fromPs(ps.status === 0, ps.stdout ?? "", now)
}

/** processInfo without blocking: the screen asks every second on its UI thread, where a `ps` that
 *  hangs would freeze it for up to PS_TIMEOUT (DEV-11109). */
export function processInfoAsync(pid: number): Promise<ProcessInfo | null | undefined> {
  if (pid === process.pid) return Promise.resolve(selfInfo())
  const now = Date.now() // before ps, as processInfo: a late answer mustn't make the process seem younger
  return new Promise((resolve) => {
    execFile("ps", psArgs(pid), { encoding: "utf8", timeout: PS_TIMEOUT }, (err, stdout) => {
      // A number is ps's exit status (no such process); anything else is ps not running or killed.
      if (err && typeof err.code !== "number") return resolve(undefined)
      resolve(fromPs(!err, stdout ?? "", now))
    })
  })
}

type ProcessInfo = { start: number; program: string }
const PS_TIMEOUT = 5000
const psArgs = (pid: number) => ["-o", "etime=,comm=", "-p", String(pid)]
const selfInfo = (): ProcessInfo => ({ start: performance.timeOrigin, program: basename(process.execPath) })

/** `ps -o etime=,comm=`'s answer, read at `now`. */
function fromPs(ok: boolean, stdout: string, now: number): ProcessInfo | null | undefined {
  if (!ok) return null
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.+?)\s*$/.exec(stdout)
  if (!m) return undefined
  const [d, h, min, sec] = m.slice(1, 5).map((x) => Number(x ?? 0)) as [number, number, number, number]
  return { start: now - (((d * 24 + h) * 60 + min) * 60 + sec) * 1000, program: basename(m[5]!) }
}

/** How much later than the lock's file a holder's start may seem: `ps` gives whole seconds. */
const START_SLACK = 2000

/** Whether `pid` is the live runner that wrote a lock (or another record of itself, such as
 *  runner.update.json) written at `writtenAt`. A runner that died without releasing its lock (KILL,
 *  a crash, a reboot) leaves its pid behind, and the system may give that pid to any process later
 *  (DEV-1359). That process isn't the runner: it started after the lock was written (every lock is
 *  written by the process it names, once it runs), or it isn't Bun, which the runner always is. */
export function holds(pid: number, writtenAt: number): boolean {
  return alive(pid) && wrote(processInfo(pid), writtenAt)
}

/** holds without blocking (processInfoAsync). */
async function holdsAsync(pid: number, writtenAt: number): Promise<boolean> {
  return alive(pid) && wrote(await processInfoAsync(pid), writtenAt)
}

/** Whether a live process seen as `p` is the one that wrote a record at `writtenAt`. */
function wrote(p: ProcessInfo | null | undefined, writtenAt: number): boolean {
  if (p === undefined) return true // can't tell: as before, a live pid holds it
  return p !== null && p.start <= writtenAt + START_SLACK && /^bun(\.exe)?$/.test(p.program)
}

/** The lock's process id and when its file was written, or null when there's none. */
function readLock(path: string): { pid: number; at: number } | null {
  try {
    const at = statSync(path).mtimeMs
    return { pid: Number(readFileSync(path, "utf8").trim()), at }
  } catch {
    return null
  }
}

/** The running runner's process id, or null: the lock's process, while it is the one that wrote it
 *  (a reused pid is not a runner: holds). */
export function runnerPid(dir = stateDir()): number | null {
  const l = readLock(join(dir, "runner.lock"))
  return l && l.pid > 0 && holds(l.pid, l.at) ? l.pid : null
}

/** runnerPid without blocking, for the screen, which asks every second (DEV-11109). */
export async function runnerPidAsync(dir = stateDir()): Promise<number | null> {
  const l = readLock(join(dir, "runner.lock"))
  return l && l.pid > 0 && (await holdsAsync(l.pid, l.at)) ? l.pid : null
}

/** A breaker that's been held this long belongs to a starter that died holding it. */
const BREAK_STALE = 10000

/** Takes the lock for this process: false when another live runner has it. The lock is written
 *  whole (a temp file linked into place), so nobody reads it half-written. A stale lock (its process
 *  gone, or its pid now another process's) is taken over under `runner.lock.break`, made atomically,
 *  so two starters that find it stale at once can't both remove it and both hold the lock (DEV-1359):
 *  one breaks it, the other gives way. */
export function lock(dir = stateDir(), pid = process.pid): boolean {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "runner.lock")
  const create = () => {
    const tmp = `${path}.${pid}.${process.pid}.tmp`
    writeFileSync(tmp, String(pid))
    try {
      linkSync(tmp, path)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      return false
    } finally {
      rmSync(tmp, { force: true })
    }
  }
  for (let i = 0; i < 2; i++) {
    if (create()) return true
    const other = runnerPid(dir)
    if (other === pid) return true
    if (other !== null) return false
    const seen = readLock(path)
    if (!seen) continue // released meanwhile
    const breaker = `${path}.break`
    try {
      mkdirSync(breaker)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      try {
        if (Date.now() - statSync(breaker).mtimeMs > BREAK_STALE) rmSync(breaker, { recursive: true, force: true })
      } catch {}
      if (i === 0) continue
      return false // another starter is taking it over
    }
    try {
      // Only the stale lock we saw is removed: another starter may have taken it before the breaker.
      const cur = readLock(path)
      if (cur && (cur.pid !== seen.pid || cur.at !== seen.at)) return false
      rmSync(path, { force: true })
      return create()
    } finally {
      rmSync(breaker, { recursive: true, force: true })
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

/** Writes the lock for `pid` whoever holds it: an old runner takes it back from a new version that
 *  failed its trial (src/update.ts), before stopping that one, so there's no gap to fill. */
export const retakeLock = (dir = stateDir(), pid = process.pid) => writeAtomic(join(dir, "runner.lock"), String(pid))

export function unlock(dir = stateDir(), pid = process.pid) {
  const path = join(dir, "runner.lock")
  try {
    if (Number(readFileSync(path, "utf8").trim()) === pid) rmSync(path)
  } catch {}
}

// ---- the runner's heartbeat

// One a line, in name order. A runner from before an optional one was written has none.
export type Status = {
  beat: number
  block?: string | null // its own pane, when it runs in one
  boardDown?: number | null // since when the board can't be reached, until that outage is told of (src/runner/outage.ts, DEV-18137)
  error: string | null
  errorAt: number | null
  github?: string[] // what stops gh for the repos with pull requests on, each with its fix (src/runner/github.ts)
  linear?: string[] // what stops Linear: a key missing or refused, a rate limit (src/linear.ts)
  missing?: string[] // what it calls in the dotfiles and they lacked when it started (src/dotfiles.ts)
  okAt?: number | null // its last look that could list the agents (null: none yet)
  pid: number
  since?: number // when it started
  woke?: number | null // when the machine last woke from sleep (src/runner/waking.ts, DEV-16805; null: not since it was kept)
}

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

// ---- the claim to start one (src/start.ts starts it)

/** How long a start is given to take the lock before another starter may try (DEV-620). */
export const START_GRACE = 20000

/** Claims the right to start a runner, for START_GRACE: false when another starter (the screen, Rex's
 *  config, a runner whose pane is gone) claimed it more recently, so two never race to start two
 *  tabs. The lock still decides which runner runs; this only keeps the second tab from appearing. A
 *  restart claims with a `now` ahead, to hold it over the old runner's stop (STOPPING, src/start.ts). */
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

// ---- the runner's supervisor (src/supervise.ts)

/** The supervisor in charge of the runner: its process and its tab. While it lives (waiting to start
 *  the runner again after a crash, too), nothing else starts one (DEV-10109). */
export type Supervisor = { pid: number; block: string | null }

/** The live supervisor, or null when none is: its file gone or unreadable, or its process no longer
 *  the one that wrote it (dead, or its pid since given to another process: holds, as for the lock,
 *  DEV-1359). Every supervisor writes its own file. */
export function readSupervisor(dir = stateDir()): Supervisor | null {
  try {
    const path = join(dir, "runner.supervisor")
    const at = statSync(path).mtimeMs
    const s = JSON.parse(readFileSync(path, "utf8")) as Supervisor
    return s.pid > 0 && holds(s.pid, at) ? s : null
  } catch {
    return null
  }
}

/** Makes `me` the supervisor: false when another live one is (and `force` isn't given). One whose
 *  process is gone, or isn't it any more (readSupervisor), is taken over. `force`: a new version's
 *  supervisor, once its runner is the runner, takes over from the old one's, which then stands down. */
export function claimSupervisor(me: Supervisor, dir = stateDir(), force = false): boolean {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "runner.supervisor")
  const other = readSupervisor(dir)
  if (other?.pid === me.pid) return true
  if (force) return writeAtomic(path, JSON.stringify(me)), true
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(path, JSON.stringify(me), { flag: "wx" })
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      if (readSupervisor(dir)) return false
      rmSync(path, { force: true })
    }
  }
  return false
}

/** Drops the supervisor's file if it names `pid`: the supervisor as it ends, or its runner handing
 *  over to a replacement (its supervisor ends with it), so the replacement isn't held back. */
export function dropSupervisor(pid: number, dir = stateDir()) {
  const path = join(dir, "runner.supervisor")
  try {
    if ((JSON.parse(readFileSync(path, "utf8")) as Supervisor).pid === pid) rmSync(path, { force: true })
  } catch {}
}

/** Says `pid` is about to be killed on purpose (SIGKILL after a TERM it didn't answer: a restart, a
 *  failed trial). A SIGKILL is otherwise a crash: macOS kills a process that way when memory runs
 *  out, and its supervisor took any SIGKILL for a stop and left the runner down (DEV-10160). */
export const markKilled = (pid: number, dir = stateDir()) => writeAtomic(join(dir, "runner.killed"), String(pid))

/** Whether `pid` was killed on purpose (markKilled), taking the mark so it counts once. */
export function killedOnPurpose(pid: number, dir = stateDir()): boolean {
  const path = join(dir, "runner.killed")
  try {
    if (Number(readFileSync(path, "utf8").trim()) !== pid) return false
    rmSync(path, { force: true })
    return true
  } catch {
    return false
  }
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

export const writeDown = (d: Down, dir = stateDir()) => writeAtomic(join(dir, "runner.down.json"), JSON.stringify(d))
/** Shell for a runner's tab whose command failed before its supervisor could say so (DEV-11354):
 *  writes runner.down.json, unless one is there already, in the state folder `$d`, with the error
 *  `$why` and the tab's own pane ($REX_BLOCK, which gr closes). The screen then says why instead of
 *  opening a new tab every 20 s. Here so this file stays the only writer of the runner's files. */
export const writeDownSh = `[ -e "$d/runner.down.json" ] || { b=null; [ -n "$REX_BLOCK" ] && b="\\"$REX_BLOCK\\""; printf '{"error":"%s","at":%s000,"crashes":0,"block":%s}' "$why" "$(date +%s)" "$b" >"$d/runner.down.json.$$.tmp" && mv "$d/runner.down.json.$$.tmp" "$d/runner.down.json"; }`
/** A runner runs, or is being started again: whatever gave up before is over. */
export const clearDown = (dir = stateDir()) => rmSync(join(dir, "runner.down.json"), { force: true })

/** The runner's move to a new version (src/update.ts): `to` the commit, `from` what it ran; `old` the
 *  old runner's process and pane. Failed: `error` says why, `issue` the merged issue told. */
export type Update = {
  at: number
  error?: string
  from: string
  issue?: string | null
  old: number
  oldBlock: string | null
  phase: "trying" | "passed" | "failed"
  to: string
}

export function readUpdate(dir = stateDir()): Update | null {
  try {
    return JSON.parse(readFileSync(join(dir, "runner.update.json"), "utf8")) as Update
  } catch {
    return null
  }
}
export const writeUpdate = (u: Update, dir = stateDir()) => writeAtomic(join(dir, "runner.update.json"), JSON.stringify(u))
/** Forgets the last move to a new version (a failed one is then tried again). */
export const clearUpdate = (dir = stateDir()) => rmSync(join(dir, "runner.update.json"), { force: true })

/** Why a new version crashed on trial (runner.trial-error.json): its supervisor writes it, since
 *  the old runner, still waiting on it, is the one that reports it (src/update.ts). */
export type TrialError = { sha: string; error: string; at: number }

export const writeTrialError = (e: TrialError, dir = stateDir()) => writeAtomic(join(dir, "runner.trial-error.json"), JSON.stringify(e))
export const clearTrialError = (dir = stateDir()) => rmSync(join(dir, "runner.trial-error.json"), { force: true })

export function readTrialError(dir = stateDir()): TrialError | null {
  try {
    return JSON.parse(readFileSync(join(dir, "runner.trial-error.json"), "utf8")) as TrialError
  } catch {
    return null
  }
}
