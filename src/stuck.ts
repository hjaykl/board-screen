// Stuck agents come to Jacob (DEV-624): an agent that stops making progress reaches Needs you on its
// own, with the reason, instead of him noticing by looking. The runner decides it on every look, so
// it happens with the screen closed, and keeps it on the issue (labels stuck=<kind>, stuck.at, and
// stuck.msg for a question in its tab), so it survives restarts; it clears when the agent moves on,
// or, for a long turn gone quiet, when it shows progress again.
//
// What counts as stuck:
//   working  its turn has been open longer than the project's limit (its root's label
//            working.limit, in minutes; default 60), the agent still at it, and it has gone quiet:
//            no progress for QUIET_AFTER (DEV-15691). A long turn that is still getting somewhere
//            (a big refactor, the tests run twice a commit) isn't stuck, and a mark that cried wolf
//            taught Jacob to ignore it. Progress is its transcript being written, or a test run for
//            its branch queued or running (src/runner/stuck.ts gathers them)
//   blocked  it has waited at a prompt in its tab (Rex's blocked state) for over 5 minutes
//   stopped  In Progress, its turn ended over 30 minutes ago without `issue ready` and without asking
//            Jacob anything (label asked=no, written when the turn ended)
//   gone     In Progress and its tab is gone: resurrect it or re-assign it (DEV-96)
//
// After a sleep (DEV-16805) the clocks of working, blocked, stopped and the quiet window count from
// no earlier than the waking: a laptop shut overnight paused its agents with it, and on opening the
// lid every turn open at the time was hours long with no progress since, so Needs you filled with
// false alarms. The runner notices the waking (a gap between its looks longer than WAKE_GAP) and
// keeps it in its heartbeat (src/runner/waking.ts). The minutes a stuck row shows are still the turn's
// own: it has been open that long.
//
// Pure: test/stuck.test.ts.

import type { Status } from "./model"
import {
  type Label,
  labelText,
  STUCK,
  STUCK_AT,
  STUCK_KINDS,
  STUCK_LABELS,
  STUCK_MSG,
} from "./labels"

export type StuckKind = (typeof STUCK_KINDS)[number]
export type Stuck = { kind: StuckKind; at: string; msg: string | null }

const MIN = 60_000
export const WORKING_LIMIT = 60 // minutes
export const BLOCKED_AFTER = 5 * MIN
export const STOPPED_AFTER = 30 * MIN
/** A long turn with no progress this long has gone quiet (DEV-15691). */
export const QUIET_AFTER = 20 * MIN
/** A pane missing this long is gone: not a blip while Rex restarts or lists. */
export const GONE_AFTER = 2 * MIN
/** A gap between two of the runner's looks longer than this was a sleep (DEV-16805): it looks once a
 *  second, and a slow look takes seconds, not minutes. */
export const WAKE_GAP = 2 * MIN

/** Whether a look at `now`, after the last at `last` (null: none yet), comes after a sleep. */
export const slept = (last: number | null, now: number): boolean => last !== null && now - last > WAKE_GAP

/** When a clock that started at `iso` counts from: no earlier than the waking `woke` (DEV-16805). An
 *  `iso` that isn't a time stays as it is. */
export function countsFrom(iso: string | null | undefined, woke: number | null): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return woke !== null && !Number.isNaN(t) && t < woke ? new Date(woke).toISOString() : iso
}

/** A project's working.limit setting, in minutes. */
export function workingLimit(v: string | null): number {
  const n = Number(v?.trim())
  return Number.isFinite(n) && n > 0 ? n : WORKING_LIMIT
}

/** When the pane of an issue already marked gone went missing, for a runner that has only just
 *  started looking (it keeps that in memory): by stuck.at it had been gone GONE_AFTER already, so it
 *  stays gone, its stuck.at kept, rather than dropping out of Needs you until it's seen gone again. */
export function goneFrom(stuckAt: string | null, now: number): number {
  const t = stuckAt ? Date.parse(stuckAt) : NaN
  return (Number.isNaN(t) ? now : Math.min(t, now)) - GONE_AFTER - 1
}

export const asKind = (v: string | null): StuckKind | null => ((STUCK_KINDS as readonly string[]).includes(v ?? "") ? (v as StuckKind) : null)

export type StuckFacts = {
  status: Status
  /** Its agent's pane (label rex.block); null when it has none. */
  block: string | null
  /** Being started or resurrected now. */
  starting: boolean
  /** Its pane's Rex state, or "gone" when Rex doesn't list it; `since` when that state began, `msg` a question's words. */
  state: string
  since?: string
  msg?: string
  /** When the runner first saw its pane missing, this time round (ms); null while it's there. */
  goneSince: number | null
  turnAt: string | null
  waitingYou: boolean
  waitingAt: string | null
  asked: string | null
  /** The project's working limit, in minutes. */
  limit: number
  /** When its agent last showed progress (ms): its transcript last written, or now while a test run
   *  for its branch is queued or running; null when none shows (DEV-15691). */
  progressAt: number | null
  /** When the machine last woke from sleep (ms; null: not since the heartbeat began): the clocks count
   *  from no earlier than this (DEV-16805). */
  woke: number | null
  now: number
}

const older = (iso: string | null | undefined, ms: number, now: number) => {
  const t = iso ? Date.parse(iso) : NaN
  return !Number.isNaN(t) && now - t > ms
}

/** Whether it has shown no progress for QUIET_AFTER, the waking counting as progress: what it did before
 *  the sleep is as long ago as the sleep, but it couldn't do anything while asleep. */
const quiet = (f: StuckFacts) => {
  const at = Math.max(f.progressAt ?? -Infinity, f.woke ?? -Infinity)
  return f.now - at > QUIET_AFTER
}

/** Whether, and why, an issue's agent is stuck now. The rules in order: a pane gone, a question
 *  waiting in its tab, a turn running too long and gone quiet, a turn that ended with nothing for
 *  Jacob. Each clock from no earlier than the waking. */
export function stuckNow(f: StuckFacts): { kind: StuckKind; msg?: string } | null {
  if (f.status === "done" || f.status === "canceled" || f.status === "backlog") return null
  if (!f.block || f.starting) return null
  if (f.state === "gone") return f.status === "progress" && f.goneSince !== null && f.now - f.goneSince > GONE_AFTER ? { kind: "gone" } : null
  if (f.state === "blocked" && older(countsFrom(f.since, f.woke), BLOCKED_AFTER, f.now)) return { kind: "blocked", ...(f.msg ? { msg: f.msg } : {}) }
  if (f.turnAt && (f.state === "working" || f.state === "blocked") && older(countsFrom(f.turnAt, f.woke), f.limit * MIN, f.now) && quiet(f)) return { kind: "working" }
  if (f.status === "progress" && !f.turnAt && f.state !== "working" && f.waitingYou && f.asked === "no" && older(countsFrom(f.waitingAt, f.woke), STOPPED_AFTER, f.now)) return { kind: "stopped" }
  return null
}

/** The labels to write so the issue says what `now` says, or null when it already does. stuck.at
 *  stays while the kind does (a question's words may change under it). The question is as Rex gives
 *  it, any length and lines, so it's made to fit a label (DEV-11367), before comparing with the one
 *  written. */
export function stuckLabels(had: { kind: string | null; msg: string | null }, now: { kind: StuckKind; msg?: string } | null, at: string): { set: Record<string, string>; unset: readonly Label[] } | null {
  if (!now) return had.kind !== null ? { set: {}, unset: STUCK_LABELS } : null
  const msg = labelText(now.msg ?? "") || null
  if (had.kind === now.kind && had.msg === msg) return null
  const set: Record<string, string> = { [STUCK]: now.kind, ...(msg ? { [STUCK_MSG]: msg } : {}) }
  if (had.kind !== now.kind) set[STUCK_AT] = at
  return { set, unset: msg ? [] : [STUCK_MSG] }
}

/** Whether an agent's reply asks Jacob something: its last paragraph has a question mark. */
export function asks(text: string): boolean {
  const paras = text.trim().split(/\n\s*\n/)
  return (paras.at(-1) ?? "").includes("?")
}

const minutes = (iso: string | null, now: number) => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? null : Math.max(0, Math.round((now - t) / MIN))
}

/** The Needs-you row's reason. `turnAt` for how long it has worked; `resurrect`: whether its
 *  conversation can be resumed (gone). */
export function stuckText(s: Pick<Stuck, "kind" | "msg">, o: { turnAt: string | null; resurrect?: boolean; now?: number }): string {
  const now = o.now ?? Date.now()
  if (s.kind === "working") {
    const m = minutes(o.turnAt, now)
    return m === null ? "working too long" : `working ${m} min`
  }
  if (s.kind === "blocked") return s.msg ? `waits in its tab: ${s.msg}` : "waits in its tab"
  if (s.kind === "stopped") return "stopped without handing off"
  return o.resurrect ? "tab gone · write to resurrect · A re-assign" : "tab gone · A re-assign"
}

/** The card's mark for it, and a shorter form for a narrow card that still says which kind of stuck
 *  it is (DEV-10158: at 80 columns `⚠ trust…` said nothing). The message itself is in the thread.
 *  Too long at work is short `⚠ working`, not `⚠ 75m`: a bare time didn't say what it counts, and
 *  the minutes are on the Needs-you row and the wider card (DEV-11345). */
export function stuckMark(s: Pick<Stuck, "kind" | "msg">, o: { turnAt: string | null; now?: number }): { s: string; short: string } {
  if (s.kind === "working") {
    const m = minutes(o.turnAt, o.now ?? Date.now())
    return { s: m === null ? "⚠ working long" : `⚠ working ${m}m`, short: "⚠ working" }
  }
  if (s.kind === "blocked") return { s: `⚠ ${s.msg ?? "waits in its tab"}`, short: "⚠ prompt" }
  if (s.kind === "stopped") return { s: "⚠ no hand-off", short: "⚠ idle" }
  return { s: "✕ tab gone", short: "✕ gone" }
}
