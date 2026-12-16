// Test slots (DEV-13285): one queue for heavy test runs on this machine, so at most N run at once.
// With 10 workers and 8 reviewers on the mini, about 10 `npm test` suites and 2 `tsc` ran together,
// at a load average of 32–36 on 10 cores, and tests failed on bun's timeout only because of it.
//
// The slots are files in <state>/test-slots/, shared by every checkout and worktree:
//   held-<id>.json   a run that holds a slot: { pid, label, since }
//   wait-<id>.json   a run waiting for one: { pid, label }; its name sorts landings first, then by
//                    when it started waiting, so the runner's landing goes ahead of agents' runs
//   .lock            held for a moment by whoever reads or changes the others (its pid)
//   landing-<id>.json a landing's tests that queue themselves (src/land.ts, DEV-14324): their
//                    bin/test-slot's { pid, held }, held null while it waits, then when it took the
//                    slot, so the landing's timeout doesn't count the wait. The landing removes it.
// A holder or waiter whose process is gone is dropped by the next one to look, so a run killed
// with its slot never holds it for ever. bin/test-slot (src/test-slot-main.ts) is the command; the
// runner's landing takes a slot in-process (src/land.ts), or, when its tests queue themselves, has
// their bin/test-slot take it as the landing's (DEV-14324).

import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { availableParallelism } from "node:os"
import {
  dirname,
  join,
} from "node:path"

export type Holder = { pid: number; label: string; since: number }

/** About a third of the cores, at least 1: 3 on the mini's 10. The tests are the load; the agents
 *  themselves cost little. */
export const defaultSlots = (cores = availableParallelism()) => Math.max(1, Math.round(cores / 3))

/** The folder of slots in a state folder. */
export const slotsDir = (state: string) => join(state, "test-slots")

/** Whether a process runs: a signal 0 that isn't refused for want of it (EPERM is someone else's). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Runs `f` holding the folder's lock. It is held for a few file operations, so one older than 10 s,
 *  or whose process is gone, was left by a run killed inside it. */
function locked<T>(dir: string, f: () => T, isAlive: (pid: number) => boolean): T {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, ".lock")
  for (let i = 0; ; i++) {
    let fd: number
    try {
      fd = openSync(path, "wx")
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      try {
        const pid = Number(readFileSync(path, "utf8"))
        if ((pid && !isAlive(pid)) || Date.now() - statSync(path).mtimeMs > 10000) rmSync(path, { force: true })
      } catch {} // gone already, or not yet written: try again
      if (i > 2000) throw new Error(`${path} is held and doesn't come free`)
      pause(5)
      continue
    }
    try {
      writeSync(fd, String(process.pid))
      closeSync(fd)
      return f()
    } finally {
      rmSync(path, { force: true })
    }
  }
}

const read = <T>(path: string): T | null => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T
  } catch {
    return null
  }
}

/** The live entries of one kind, sorted by name; a dead process's are removed. */
function live<T extends { pid: number }>(dir: string, kind: "held" | "wait", isAlive: (pid: number) => boolean): { name: string; v: T }[] {
  const out: { name: string; v: T }[] = []
  for (const name of readdirSync(dir).filter((n) => n.startsWith(`${kind}-`)).sort()) {
    const v = read<T>(join(dir, name))
    if (v && isAlive(v.pid)) out.push({ name, v })
    else if (v) rmSync(join(dir, name), { force: true }) // its process is gone
  }
  return out
}

/** Who holds a slot or waits for one (their labels: a branch, or `landing`), read without the lock
 *  and without removing anything: the runner asks on every look whether an agent's tests are running
 *  (DEV-15691), and a run that has died doesn't count. */
export function inUse(dir: string, isAlive: (pid: number) => boolean = alive): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return [] // no run has queued yet
  }
  return names
    .filter((n) => n.startsWith("held-") || n.startsWith("wait-"))
    .map((n) => read<Holder>(join(dir, n)))
    .filter((v): v is Holder => !!v && isAlive(v.pid))
    .map((v) => v.label)
}

let seq = 0
/** A waiter's id: landings (`first`) sort before everyone else, then by when they came. */
const ticket = (first: boolean, now: number, pid: number) => `${first ? 0 : 1}-${String(now).padStart(15, "0")}-${pid}-${seq++}`

type Opts = { alive?: (pid: number) => boolean; pid?: number; now?: number }

/** Joins the queue; returns the ticket that `tryTake` and `leave` name. */
export function enter(dir: string, label: string, first: boolean, o: Opts = {}): string {
  const pid = o.pid ?? process.pid
  const id = ticket(first, o.now ?? Date.now(), pid)
  locked(dir, () => writeFileSync(join(dir, `wait-${id}.json`), JSON.stringify({ pid, label })), o.alive ?? alive)
  return id
}

/** Takes a slot for `id` when one of `n` is free and no one ahead of it waits for it. `taken`
 *  is whether it did; `holders` are the runs that hold one (when it didn't), for the waiting line. */
export function tryTake(dir: string, id: string, n: number, o: Opts = {}): { taken: boolean; holders: Holder[] } {
  const isAlive = o.alive ?? alive
  return locked(
    dir,
    () => {
      const held = live<Holder>(dir, "held", isAlive)
      const waiting = live<Holder>(dir, "wait", isAlive)
      const mine = waiting.findIndex((w) => w.name === `wait-${id}.json`)
      if (mine < 0) throw new Error(`not waiting for a test slot (${id})`)
      if (mine >= n - held.length) return { taken: false, holders: held.map((h) => h.v) }
      const me = waiting[mine]!.v
      writeFileSync(join(dir, `held-${id}.json`), JSON.stringify({ pid: me.pid, label: me.label, since: o.now ?? Date.now() }))
      rmSync(join(dir, `wait-${id}.json`), { force: true })
      return { taken: true, holders: [] }
    },
    isAlive,
  )
}

/** Gives the slot back, or leaves the queue: whichever `id` has. */
export function release(dir: string, id: string) {
  rmSync(join(dir, `held-${id}.json`), { force: true })
  rmSync(join(dir, `wait-${id}.json`), { force: true })
}

/** The line a waiting run prints, once: who holds the slots, by branch or `landing`. */
export const waitingLine = (holders: Holder[]) =>
  `waiting for a test slot (${holders.length} in use${holders.length ? `: ${holders.map((h) => h.label).join(", ")}` : ""})`

/** Waits for a slot and returns what gives it back. `first`: the runner's landing, which goes
 *  ahead of everyone waiting. `onWait` is told the holders once, when it has to wait. */
export async function take(o: {
  alive?: (pid: number) => boolean
  dir: string
  first?: boolean
  label: string
  n: number
  onWait?: (holders: Holder[]) => void
  poll?: number
}): Promise<() => void> {
  const id = enter(o.dir, o.label, !!o.first, { alive: o.alive })
  let told = false
  try {
    for (;;) {
      const r = tryTake(o.dir, id, o.n, { alive: o.alive })
      if (r.taken) return () => release(o.dir, id)
      if (!told) o.onWait?.(r.holders)
      told = true
      await new Promise((r) => setTimeout(r, o.poll ?? 500))
    }
  } catch (err) {
    release(o.dir, id)
    throw err
  }
}

let marks = 0
/** Where a landing's tests that queue themselves say how their wait goes (landingSince). */
export const landingMark = (dir: string) => join(dir, `landing-${process.pid}-${Date.now()}-${marks++}.json`)

/** bin/test-slot's side of a landing's mark: waiting (`held` null), or holding since `held`. */
export function markLanding(path: string, held: number | null, pid = process.pid) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ pid, held }))
  renameSync(tmp, path)
}

/** When the landing's tests took their slot, "waiting" while their bin/test-slot still waits for
 *  one, null when nothing has said (no bin/test-slot ran: a replay from the cache) or the one that
 *  waited is gone. */
export function landingSince(path: string, isAlive: (pid: number) => boolean = alive): number | "waiting" | null {
  const m = read<{ pid: number; held: number | null }>(path)
  if (!m) return null
  if (typeof m.held === "number") return m.held
  return isAlive(m.pid) ? "waiting" : null
}
