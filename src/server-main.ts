// bin/board-server: this machine's own board (DEV-12709), for a machine that can't reach the lab's (the
// work laptop). The vb settings say where it is: `board_url=http://127.0.0.1:<port>/api/board` and
// `board_server=<folder>`, the folder that keeps it (src/server/settings.ts).
//
//   board-server start        start it in the background unless it answers already; waits until it does
//                             (15 s, or $BOARD_SERVER_WAIT seconds)
//   board-server stop         stop it, and a server whose supervisor died without it
//   board-server restart      stop it and start it again (onto new code)
//   board-server status       whether it answers, and where it keeps the board
//   board-server backup <dir> a consistent copy of the board, while it runs, into <dir>
//   board-server run          the server itself, in the foreground (what `start` runs, under `supervise`)
//
// bin/board-screen runs `start` before the screen or the runner, so the board comes up when Rex loads
// (its config starts the runner) and whenever the screen opens. `start` runs the server under a
// supervisor, detached from any tab, which starts it again after a crash. The port is the lock: a
// second server can't listen on it, so two starts at once make one server.

import { spawn } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import {
  HEALTHY,
  serveBoard,
} from "./server/board"
import { readCallers } from "./server/callers"
import {
  localAddress,
  readSettings,
  settingsPath,
} from "./server/settings"

/** Exit code of `run` when the port is taken: the supervisor then stops rather than trying again. */
const PORT_TAKEN = 3

const die = (msg: string, code = 1): never => {
  console.error(`board-server: ${msg}`)
  process.exit(code)
}

/** The local board's settings, or why there is none. */
export function localBoard(path = settingsPath()) {
  const s = readSettings(path)
  if (!s) return die(`no settings at ${path}: bin/board-setup writes them`)
  if (!s.server) return die(`${path} has no board_server line, so the board isn't kept on this machine (its board is ${s.url ?? "not named"})`)
  if (!s.url) return die(`${path} has no board_url`)
  const at = localAddress(s.url)
  if (!at) return die(`${path}'s board_url (${s.url}) isn't http://127.0.0.1:<port>/…: a local board listens on this machine only`)
  if (!s.me) return die(`${path} names no \`me\`, the board's owner`)
  return { ...s, url: s.url, me: s.me, server: s.server, port: at.port }
}

/** Whether this board server answers at `url`'s /healthz within `ms` (not merely something on the port). */
export async function healthy(url: string, ms = 1000): Promise<boolean> {
  try {
    const r = await fetch(new URL("/healthz", url), { signal: AbortSignal.timeout(ms) })
    return r.ok && (await r.text()) === HEALTHY
  } catch {
    return false
  }
}

const pidFile = (dir: string) => join(dir, "server.pid")
const logFile = (dir: string) => join(dir, "server.log")

/** The pid the file names, whether or not that process still runs. */
function recordedPid(dir: string): number | null {
  if (!existsSync(pidFile(dir))) return null
  return Number(readFileSync(pidFile(dir), "utf8").trim()) || null
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The supervisor's pid from its file, when that process still runs and is one: a pid is reused. */
function supervisorPid(dir: string): number | null {
  const pid = recordedPid(dir)
  if (!pid || !alive(pid)) return null
  const cmd = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]).stdout.toString()
  return cmd.includes("server-main") && cmd.includes("supervise") ? pid : null
}

/** What listens on `port` on this machine, by lsof; none when there's no lsof. */
function listening(port: number): number[] {
  try {
    const out = Bun.spawnSync(["lsof", "-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]).stdout.toString()
    return out.split("\n").map(Number).filter(Boolean)
  } catch {
    return []
  }
}

/** Whether `pid` has `dir`'s local.db open, by lsof: whether it is a server of this board, not of
 *  another folder's that listens on the same port. False when there's no lsof. */
function keeps(pid: number, dir: string): boolean {
  if (!existsSync(dir)) return false
  const db = join(realpathSync(dir), "local.db")
  try {
    const out = Bun.spawnSync(["lsof", "-a", "-p", String(pid), "-Fn"]).stdout.toString()
    return out.split("\n").some((l) => l === `n${db}`)
  } catch {
    return false
  }
}

/** This board's servers (`server-main.ts run`) still running: those in the process group of the
 *  supervisor the pid file names (`start` makes it its group's leader), and the one on the port when
 *  it has this board's local.db open. A supervisor killed with KILL, by hand or by `stop` after 5 s,
 *  leaves its server running, and the pid file names only the supervisor: this is how `stop` still
 *  reaches it (DEV-12867). A server on the port that keeps another folder's board (a scratch board
 *  started without `--port`) is not this board's, and is left alone. */
function serverPids(group: number | null, port: number, dir: string): number[] {
  const on = new Set(listening(port))
  const ps = Bun.spawnSync(["ps", "-A", "-o", "pid=,pgid=,command="]).stdout.toString()
  return ps.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m || !/server-main\.ts run$/.test(m[3]!.trim())) return []
    const [pid, pgid] = [Number(m[1]), Number(m[2])]
    return pgid === group || (on.has(pid) && keeps(pid, dir)) ? [pid] : []
  })
}

/** Stops `pids`: TERM, then KILL after 5 s for any still running. */
async function ending(pids: number[]): Promise<void> {
  const send = (pid: number, sig: NodeJS.Signals) => {
    try {
      process.kill(pid, sig)
    } catch {}
  }
  for (const pid of pids) send(pid, "SIGTERM")
  for (let i = 0; i < 50 && pids.some(alive); i++) await Bun.sleep(100)
  for (const pid of pids.filter(alive)) send(pid, "SIGKILL")
}

/** Writes this supervisor's pid, made atomically so that of two started at once one wins; false when
 *  another live one has it. A file left by one that died is taken over. */
function claimPid(dir: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(pidFile(dir), `${process.pid}\n`, { flag: "wx" })
      return true
    } catch {
      if (supervisorPid(dir) !== null) return false
      const at = statSync(pidFile(dir), { throwIfNoEntry: false })?.mtimeMs
      if (at !== undefined && Date.now() - at < 2000) return false // another is writing its pid just now
      rmSync(pidFile(dir), { force: true })
    }
  }
  return false
}

const self = () => [process.execPath, new URL(import.meta.url).pathname]

async function run() {
  const b = localBoard()
  mkdirSync(b.server, { recursive: true, mode: 0o700 })
  const callers = readCallers(b.callers)
  let server
  try {
    server = await serveBoard({ dir: b.server, url: b.url, callers, owner: b.me, port: b.port })
  } catch (err) {
    const e = err as NodeJS.ErrnoException
    if (e.code === "EADDRINUSE" || /in use|EADDRINUSE/i.test(e.message)) die(`port ${b.port} is taken`, PORT_TAKEN)
    throw err
  }
  console.log(`${new Date().toISOString()} board at ${b.url}, kept in ${b.server}; callers: ${[...callers.keys()].join(", ")}`)
  const stop = async () => {
    await server.stop()
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}

/** Runs the server, and runs it again after a crash: at once, then waiting longer each time (up to a
 *  minute), and from scratch once it has stayed up a minute. TERM stops both. A port taken by
 *  another of this board's servers ends it quietly. */
async function supervise() {
  const b = localBoard()
  if (!claimPid(b.server)) return // another supervisor runs this board
  let child: ReturnType<typeof spawn> | null = null
  let stopping = false
  const leave = (code: number) => {
    if (supervisorPid(b.server) === process.pid) rmSync(pidFile(b.server), { force: true })
    process.exit(code)
  }
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(sig, () => {
      stopping = true
      if (child?.exitCode === null) child.kill("SIGTERM")
      else leave(0)
    })
  for (let wait = 0; ; ) {
    const began = Date.now()
    child = spawn(self()[0]!, [self()[1]!, "run"], { stdio: "inherit" })
    const code = await new Promise<number>((resolve) => child!.on("exit", (c, sig) => resolve(c ?? (sig ? 128 : 1))))
    if (stopping || code === 0) leave(0)
    if (code === PORT_TAKEN) leave((await healthy(b.url)) ? 0 : PORT_TAKEN)
    wait = Date.now() - began > 60_000 ? 1000 : Math.min(Math.max(wait * 2, 1000), 60_000)
    console.log(`${new Date().toISOString()} the board server exited with ${code}; starting it again in ${wait / 1000} s`)
    await Bun.sleep(wait)
    if (stopping) leave(0)
  }
}

/** How long `start` waits for the board to answer: 15 s, or `BOARD_SERVER_WAIT` seconds. The tests give
 *  it longer, since a server comes up slowly on a machine that other test runs load (DEV-15687). */
export function startWait(env = process.env): number {
  const s = Number(env.BOARD_SERVER_WAIT)
  return s > 0 ? s * 1000 : 15000
}

/** Starts the supervisor, detached (its own session, so a closing tab doesn't take it), logging to
 *  server.log, unless the board answers already; then waits up to `ms` for it to answer. */
async function start(quiet: boolean, ms = startWait()): Promise<void> {
  const b = localBoard()
  if (await healthy(b.url)) return void (quiet || console.log(`board-server: running at ${b.url}`))
  mkdirSync(b.server, { recursive: true, mode: 0o700 })
  if (supervisorPid(b.server) === null) {
    const log = openSync(logFile(b.server), "a")
    const env = { ...process.env }
    delete env.BOARD_TOKEN // the server checks secrets; it never sends one
    spawn(self()[0]!, [self()[1]!, "supervise"], { detached: true, stdio: ["ignore", log, log], cwd: b.server, env }).unref()
  }
  for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(200)) if (await healthy(b.url, 500)) return void (quiet || console.log(`board-server: started at ${b.url}, kept in ${b.server}`))
  const tail = existsSync(logFile(b.server)) ? readFileSync(logFile(b.server), "utf8").trim().split("\n").slice(-5).join("\n") : ""
  die(`the board didn't answer at ${b.url} within ${ms / 1000} s${tail ? `; ${logFile(b.server)} ends:\n${tail}` : ""}`)
}

/** TERM to the supervisor (which stops the server), then KILL to its whole process group after 5 s;
 *  then whatever server of this board still runs, as when a supervisor was killed with KILL and
 *  left its server behind (DEV-12867). */
async function stop(): Promise<boolean> {
  const b = localBoard()
  const group = recordedPid(b.server)
  const pid = supervisorPid(b.server)
  if (pid !== null) {
    process.kill(pid, "SIGTERM")
    for (let i = 0; i < 50 && supervisorPid(b.server) !== null; i++) await Bun.sleep(100)
    if (supervisorPid(b.server) !== null)
      try {
        process.kill(-pid, "SIGKILL") // the supervisor and its server: `start` makes it its group's leader
      } catch {
        process.kill(pid, "SIGKILL") // one started by hand, in a shell's group
      }
    for (let i = 0; i < 20 && serverPids(group, b.port, b.server).some(alive); i++) await Bun.sleep(50)
  }
  const left = serverPids(group, b.port, b.server)
  await ending(left)
  if (supervisorPid(b.server) === null && recordedPid(b.server) === group) rmSync(pidFile(b.server), { force: true })
  if (pid === null && !left.length) {
    if (await healthy(b.url)) {
      const on = listening(b.port)
      die(`a board answers at ${b.url}${on.length ? ` (process ${on.join(", ")})` : ""}, but it isn't a server of ${b.server}: stop it by hand`)
    }
    console.log("board-server: not running")
    return false
  }
  for (let i = 0; i < 50 && (await healthy(b.url, 200)); i++) await Bun.sleep(100)
  const what = [pid !== null ? `process ${pid}` : null, left.length ? `the server ${pid !== null ? "it" : "its supervisor"} left, process ${left.join(", ")}` : null]
  console.log(`board-server: stopped (${what.filter(Boolean).join("; ")})`)
  return true
}

async function status() {
  const b = localBoard()
  const db = join(b.server, "local.db")
  const up = await healthy(b.url)
  console.log(`${up ? "running" : "not running"} at ${b.url}`)
  console.log(`kept in ${b.server}${existsSync(db) ? ` (local.db, ${Math.round(statSync(db).size / 1024)} KB)` : ""}; log ${logFile(b.server)}`)
  if (!up) process.exit(1)
}

/** A consistent copy of the board while it runs: SQLite's VACUUM INTO, then the attachments. */
function backup(to: string | undefined) {
  if (!to) die("backup takes the folder to copy into")
  const b = localBoard()
  const db = join(b.server, "local.db")
  if (!existsSync(db)) die(`there's no board in ${b.server} yet`)
  mkdirSync(to!, { recursive: true })
  const out = join(to!, "local.db")
  if (existsSync(out)) die(`${out} exists: back up into an empty folder`)
  const d = new Database(db, { readonly: true })
  try {
    d.run("VACUUM INTO ?", [out])
  } finally {
    d.close()
  }
  if (existsSync(join(b.server, "local"))) cpSync(join(b.server, "local"), join(to!, "local"), { recursive: true })
  console.log(`board-server: copied the board to ${to}`)
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2)
  if (cmd === "run") await run()
  else if (cmd === "supervise") await supervise()
  else if (cmd === "start") await start(arg === "--quiet")
  else if (cmd === "stop") await stop()
  else if (cmd === "restart") (await stop(), await start(false))
  else if (cmd === "status") await status()
  else if (cmd === "backup") backup(arg)
  else die("usage: board-server start [--quiet] | stop | restart | status | backup <folder> | run", 2)
}
