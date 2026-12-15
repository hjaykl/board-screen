// The daily log's nightly export (DEV-133, src/log-export.ts): the first look of each day writes the
// last week's days of the log to the config's log.export folder, as Markdown committed in its git
// repo. A week, not only yesterday, so an entry added to a past day late (or a night the runner was
// down) still reaches the files. The runner does it because it is the one that is always up.
//
// What it remembers (the day it last exported) is only in memory: a restarted runner exports the week
// again, which changes nothing that hasn't changed on the board (src/log-export.ts writes and commits
// only a file that differs).
//
// A runner's first export waits EXPORT_AFTER_START from its first look: a new version on trial fails
// on any error in its first half minute (src/update.ts), and an export that fails for a reason of the
// machine's (no git identity, a folder it can't write) isn't the new version's fault. It would fail
// every trial, and the runner would never move onto new code.

import {
  dayOf,
  daysBefore,
} from "../log"
import { exportDay } from "../log-export"
import type { Ctx } from "./context"

/** How many days back each night's export goes, yesterday first. */
export const EXPORT_DAYS = 7
/** How long after a failed export the runner tries again. */
export const EXPORT_AGAIN = 3600e3
/** How long after its first look a runner first exports: past a new version's trial (SETTLE). */
export const EXPORT_AFTER_START = 3 * 60e3

/** Starts the export of the last week when today's hasn't run, in the background: a look never waits
 *  for it. A failure is the runner's error, tried again an hour later. `now`, for tests. */
export function exportLog(c: Ctx, now = Date.now()) {
  const folder = c.config.log?.export
  if (!folder || c.logExport) return
  c.logExportAt ??= now + EXPORT_AFTER_START
  const today = dayOf(new Date(now))
  if (c.logExported === today || now < c.logExportAt) return
  const log = c.config.log!
  c.logExport = (async () => {
    const wrote: string[] = []
    for (let k = 1; k <= EXPORT_DAYS; k++) {
      const day = daysBefore(today, k)
      const did = await exportDay(c.store, log, folder, day)
      if (did === "wrote" || did === "removed") wrote.push(day)
    }
    return wrote
  })()
    .then(
      (wrote) => {
        c.logExported = today
        if (wrote.length) c.log(`exported the log of ${wrote.join(", ")} to ${folder}`)
      },
      (err) => {
        c.logExportAt = now + EXPORT_AGAIN
        c.fail(`couldn't export the log to ${folder}: ${(err as Error).message}`)
      },
    )
    .finally(() => (c.logExport = null))
}
