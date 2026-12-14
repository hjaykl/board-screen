// The runner moves itself to new code after a merge (DEV-1071). When main moves and the change touches
// what the runner loads (touchesRunner), it waits for an idle moment (no merge, review or start in
// flight, nothing queued), checks the new commit out in its other checkout (src/checkout.ts) and starts
// it beside itself, in a new tab, under its supervisor, on trial. Then:
//
//   1. the old one pauses (no looks, no heartbeat) and the new one takes the lock over from it in one
//      step (takeLock), so there's never a moment with no runner;
//   2. the old one watches the new one's heartbeat: once it has held the lock and looked cleanly (no
//      error, the agents listed) for SETTLE (~30 s), the trial passed: the link to the known-good
//      checkout moves to the new one, and the old one exits (the new one closes its tab);
//   3. if the new one doesn't take the lock within START_WITHIN, exits, reports an error, or its
//      heartbeat stops, the old one takes the lock back, stops it and closes its tab, and carries on.
//      The failure goes to the merged issue's thread and Needs you ("the runner didn't move to
//      3d0a45f: <why>"), and that commit isn't tried again (a later one is; `issue runner restart`
//      forgets it).
//
// So a bad merge can't take the runner down: until the new one has proved itself, the old one is still
// there, and it never runs code that's changing under it.

import { readFileSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { closeTab } from "./agents"
import { changedFiles, headOf, isAncestor, keysBetween, mainSha, pin, pinnedLink, prepareNext, slots } from "./checkout"
import { alive, openRunnerTab, readStatus, readUpdate, runnerPid, writeAtomic, writeUpdate, type Update } from "./requests"

/** What only the screen loads: a change to nothing else leaves the runner where it is. */
export const SCREEN_ONLY = [/^src\/ui\//, /^src\/main\.tsx$/, /^src\/watch\.ts$/]

/** Whether a change to these files (repo-relative) touches what the runner loads: its code (src/, but
 *  not the screen's alone), its scripts (bin/, rex/), its packages and settings. Tests, docs and the
 *  repo's hooks don't. */
export function touchesRunner(files: string[]): boolean {
  return files.some((f) => {
    if (SCREEN_ONLY.some((r) => r.test(f))) return false
    return /^(src|bin|rex)\//.test(f) || ["package.json", "package-lock.json", "tsconfig.json"].includes(f)
  })
}

/** Whether a change touches what the screen loads: its code and packages. */
export const touchesScreen = (files: string[]) => files.some((f) => /^(src|rex)\//.test(f) || ["package.json", "package-lock.json", "tsconfig.json"].includes(f))

/** How long the new one must run cleanly with the lock before it's trusted. */
export const SETTLE = 30000
/** How long the new one has to take the lock. */
export const START_WITHIN = 60000
/** A heartbeat older than this (the new one writes one a second) has stopped. */
export const STALE = 10000

export type TrialOpts = {
  dir: string
  to: string
  from: string
  /** Opens the new one's tab; its block when known. */
  start: () => Promise<string | null>
  /** This runner's own pane, which the new one closes once this one has gone. */
  block?: string | null
  close?: (block: string) => Promise<unknown>
  settle?: number
  startWithin?: number
  poll?: number
  log?: (line: string) => void
}

export type TrialResult = { ok: true; pid: number } | { ok: false; why: string }

/** Starts the new version beside this runner and watches it take over (the steps above). This runner
 *  must be paused already, and holds the lock. On failure the lock is this runner's again and the new
 *  one is stopped. Writes runner.update.json as it goes. */
export async function tryHandover(o: TrialOpts): Promise<TrialResult> {
  const settle = o.settle ?? SETTLE
  const startWithin = o.startWithin ?? START_WITHIN
  const poll = o.poll ?? 500
  const me = process.pid
  const base: Update = { to: o.to, from: o.from, phase: "trying", at: Date.now(), old: me, oldBlock: o.block ?? null }
  rmSync(join(o.dir, "runner.trial-error.json"), { force: true })
  writeUpdate(base, o.dir)
  let block: string | null = null
  let pid: number | null = null
  const trialError = () => {
    try {
      const e = JSON.parse(readFileSync(join(o.dir, "runner.trial-error.json"), "utf8")) as { sha: string; error: string }
      return e.sha === o.to ? e.error : null
    } catch {
      return null
    }
  }
  const failed = async (why: string): Promise<TrialResult> => {
    writeUpdate({ ...base, phase: "failed", error: why, at: Date.now() }, o.dir)
    // The lock back first, so nothing can start a runner in the gap, then the new one stopped.
    writeAtomic(join(o.dir, "runner.lock"), String(me))
    if (pid !== null && pid !== me && alive(pid)) {
      process.kill(pid, "SIGTERM")
      for (let i = 0; i < 50 && alive(pid); i++) await Bun.sleep(100)
      if (alive(pid)) process.kill(pid, "SIGKILL")
    }
    if (block) await (o.close ?? closeTab)(block).catch(() => false)
    return { ok: false, why }
  }

  try {
    block = await o.start()
  } catch (err) {
    return failed(`its tab didn't open: ${(err as Error).message}`)
  }
  const t0 = Date.now()
  let takenAt: number | null = null
  for (;;) {
    await Bun.sleep(poll)
    const now = Date.now()
    const holder = runnerPid(o.dir)
    if (takenAt === null) {
      if (holder !== null && holder !== me) {
        pid = holder
        takenAt = now
        o.log?.(`the new version (process ${pid}) took the lock`)
      } else if (trialError()) return failed(trialError()!)
      else if (now - t0 >= startWithin) return failed(`it didn't take over within ${Math.round(startWithin / 1000)} s`)
      continue
    }
    const s = readStatus(o.dir)
    if (s?.pid === pid && !block) block = s.block ?? null
    if (!alive(pid!) || (holder !== pid && holder !== null)) {
      for (let i = 0; i < 10 && !trialError(); i++) await Bun.sleep(100) // its supervisor writes why
      return failed(trialError() ?? "it exited")
    }
    if (s?.pid === pid && s.error && (s.errorAt ?? 0) >= takenAt) return failed(s.error)
    const beat = s?.pid === pid ? s.beat : takenAt
    if (now - beat > STALE) return failed("its heartbeat stopped")
    if (now - takenAt >= settle && s?.pid === pid && (s.okAt ?? 0) >= takenAt && now - s.beat < STALE) {
      writeUpdate({ ...base, phase: "passed", at: Date.now() }, o.dir)
      return { ok: true, pid: pid! }
    }
  }
}

/** What the update needs of the runner. */
export type Updatable = {
  idle(): boolean
  pause(): Promise<void>
  resume(): void
  stop(): void
  /** Tells the merged issue's thread (and so Needs you) that the move failed; the issue's key, if any. */
  updateFailed(to: string, why: string, keys: string[]): Promise<string | null>
}

/** Watches main, and moves the runner to new code that touches it (the steps above). `code`: the
 *  checkout this runner runs from. */
export class SelfUpdate {
  private checked = new Map<string, boolean>() // main's commits already looked at: does it touch the runner
  private busy = false
  /** It handed over to the new version: this runner is done. */
  handedOver = false

  constructor(
    private runner: Updatable,
    private o: { code: string; dir: string; block?: string | null; log: (l: string) => void; prepare?: typeof prepareNext; start?: (code: string, env: Record<string, string>) => Promise<string | null>; trial?: Partial<TrialOpts> },
  ) {}

  /** One look: moves to main when it's ahead, touches the runner, wasn't tried and failed, and the
   *  runner is idle. */
  async check(): Promise<void> {
    if (this.busy || this.handedOver || !this.runner.idle()) return
    this.busy = true
    try {
      await this.look()
    } catch (err) {
      this.o.log(`couldn't look for a new version: ${(err as Error).message}`)
    } finally {
      this.busy = false
    }
  }

  private async look() {
    const { code, dir } = this.o
    const [head, main] = await Promise.all([headOf(code), mainSha(code)])
    if (head === main || !(await isAncestor(code, head, main))) return // only ever forward
    const last = readUpdate(dir)
    if (last?.phase === "failed" && last.to === main) return // tried; a later commit is tried again
    let touches = this.checked.get(main)
    if (touches === undefined) {
      touches = touchesRunner(await changedFiles(code, head, main))
      this.checked.set(main, touches)
    }
    if (!touches) return
    const short = main.slice(0, 7)
    this.o.log(`main moved to ${short}, which changes the runner: moving to it`)
    let next: string
    try {
      next = await (this.o.prepare ?? prepareNext)(code, dir, main)
    } catch (err) {
      return this.failed(head, main, `its checkout couldn't be set up: ${(err as Error).message}`)
    }
    await this.runner.pause()
    if (!this.runner.idle()) {
      this.runner.resume() // something started meanwhile: next time
      return
    }
    const start = this.o.start ?? openRunnerTab
    const r = await tryHandover({
      dir,
      to: main,
      from: head,
      block: this.o.block,
      start: () => start(next, { BOARD_RUNNER_TAKEOVER: String(process.pid), BOARD_RUNNER_TRIAL: main }),
      log: this.o.log,
      ...this.o.trial,
    })
    if (r.ok) {
      pin(dir, next)
      this.handedOver = true
      this.o.log(`moved to ${short}: the new runner (process ${r.pid}, ${pinnedLink(dir)}) has taken over`)
      return this.runner.stop()
    }
    this.runner.resume()
    await this.failed(head, main, r.why)
  }

  private async failed(head: string, main: string, why: string) {
    const short = main.slice(0, 7)
    this.o.log(`the runner didn't move to ${short}: ${why}`)
    const keys = await keysBetween(this.o.code, head, main)
    const issue = await this.runner.updateFailed(main, why, keys).catch(() => null)
    const u = readUpdate(this.o.dir)
    const base: Update = u?.to === main ? u : { to: main, from: head, phase: "failed", at: Date.now(), old: process.pid, oldBlock: this.o.block ?? null }
    writeUpdate({ ...base, phase: "failed", error: why, issue, at: Date.now() }, this.o.dir)
  }
}

/** The new version, once its trial has passed: closes the old runner's tab when it has gone. If the old
 *  runner dies while still waiting on it (after it took the lock, so it carries on as the runner), it
 *  writes `passed` for itself (DEV-1278): nobody else will, and its supervisor would go on treating it
 *  as on trial. */
export async function closeOldTab(dir: string, sha: string, close: (block: string) => Promise<unknown> = closeTab, until = Date.now() + 5 * 60000) {
  while (Date.now() < until) {
    const u = readUpdate(dir)
    if (u?.to !== sha || u.phase === "failed") return
    if (!alive(u.old)) {
      if (u.phase === "trying") writeUpdate({ ...u, phase: "passed", at: Date.now() }, dir)
      if (u.oldBlock) await close(u.oldBlock).catch(() => false)
      return
    }
    await Bun.sleep(1000)
  }
}

/** Whether `code` is one of the runner's own checkouts (src/checkout.ts), so it moves itself. One
 *  started by hand elsewhere (the main checkout, a worktree) doesn't. */
export function ownCheckout(dir: string, code: string): boolean {
  try {
    const here = realpathSync(code)
    return slots(dir).some((s) => {
      try {
        return realpathSync(s) === here
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}
