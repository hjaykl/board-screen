// The daily log's `done` entries, made from the day's board events (DEV-12637), so an agent never
// reports in the log what the board already knows: an issue done (landed or moved to Done) and a
// hand-off (`issue ready`). Each is posted in today's thread of the log channel (src/log.ts) labelled
// `entry=done`, `author=runner` and the issue's project, with an idempotency key of its event, so a
// restarted runner that does the step again posts nothing twice.
//
// An entry only tells: one the board doesn't take is the runner's error, and the step it came from
// (completing the task, handing off) goes on. A runner whose config has no `log` (tests that don't
// ask for one) logs nothing.
//
// An agent's own entries (`issue log`, DEV-12640) are posted here too (logEntryFor), but asked for:
// one the board doesn't take is the agent's answer as well.

import { BoardError } from "@vercel/board"
import { dayOf, doneEntry, entryLabels, handOffEntry, type EntryKind, type Landing } from "../log"
import type { Issue } from "../model"
import { persist, whyOf, WriteError } from "../writes"
import type { Ctx } from "./context"
import { ALREADY, COMMITS, INTO, KINDS } from "../labels"

/** Logs an issue done, as the runner completes its task (src/runner/done.ts): once an issue, whoever
 *  moved it to Done. When it landed, its entry says where, from its thread's last landing note. */
export async function logDone(c: Ctx, issue: Issue) {
  if (!c.config.log) return
  let landed: Landing | null
  try {
    landed = landingOf(await c.store.thread(issue.id))
  } catch (err) {
    return c.fail(`couldn't log ${issue.key} as done in today's log: ${whyOf(err)}`)
  }
  await post(c, issue, doneEntry(issue.key, issue.title, landed), `log-done:${issue.id}`)
}

/** Logs a hand-off (src/runner/agent-requests.ts). `event` names it (the turn it ended, else the
 *  request), so the same hand-off tried again is logged once. */
export async function logHandOff(c: Ctx, issue: Issue, summary: string, event: string) {
  if (!c.config.log) return
  await post(c, issue, handOffEntry(issue.key, issue.title, summary), `log-ready:${issue.id}:${event}`.slice(0, 200))
}

/** The last landing an issue's thread notes, or null when it has none (or one from before its labels
 *  said where it went). */
function landingOf(replies: { kind: string | null; labels?: Record<string, string> }[]): Landing | null {
  const l = replies.findLast((r) => r.kind === KINDS.merged || r.kind === KINDS.mergedOld)?.labels
  if (!l?.[INTO]) return null
  return { into: l[INTO], commits: Number(l[COMMITS]) || 0, already: l[ALREADY] === "yes" }
}

async function post(c: Ctx, issue: Issue, text: string, key: string) {
  try {
    await logEntryFor(c, issue, "done", text, "runner", key)
  } catch (err) {
    c.fail(`couldn't log ${issue.key} in today's log: ${whyOf(err)}`)
  }
}

/** Posts an entry about `issue` in today's log, labelled `entry`, its project and `author`, once by
 *  `key`. Throws the WriteError of a post the board didn't take. Needs the config's `log`. */
export async function logEntryFor(c: Ctx, issue: Issue, entry: EntryKind, text: string, author: string, key: string) {
  const log = c.config.log!
  try {
    await persist(() => c.store.logEntry(log.channel, dayOf(new Date()), text, entryLabels(entry, c.projectOf(issue), author), key), c.deps.waits)
    c.log(`logged ${issue.key} in today's log`)
  } catch (err) {
    // Its key was used: it was logged already, in words since changed (a title edited, a day turned).
    if (!usedKey(err)) throw err
  }
}

const usedKey = (err: unknown) => {
  const e = err instanceof WriteError ? err.cause : err
  return e instanceof BoardError && e.code === "duplicate_id"
}
