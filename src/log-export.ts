// The daily log's export (DEV-133): a day of the log as Markdown, one file a day in a git repo
// (the config's log.export, e.g. ~/Notes/log/2026-12-15.md), so it can be grepped and outlives the
// board. One way: the board is the truth, and the file is written again from it whenever its day
// changed, so an edit to the file is overwritten. The runner exports the last week every night
// (src/runner/log-export.ts); `log --export` does one day by hand.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { LogConfig } from "./config"
import { git } from "./git"
import { logMarkdown, toEntry, type LogEntry } from "./log"
import type { Store } from "./store"

/** What exporting a day did: wrote its file (and committed it), found it as it was, or found nothing
 *  logged that day (no file). */
export type Exported = "wrote" | "same" | "nothing"

/** Exports one day of the log to `folder`. Throws when the board can't be read or git fails. */
export async function exportDay(store: Store, log: Pick<LogConfig, "channel">, folder: string, day: string): Promise<Exported> {
  const replies = await store.logEntries(log.channel, day)
  const entries = (replies ?? []).map(toEntry).filter((e): e is LogEntry => e !== null)
  if (!entries.length) return "nothing"
  return (await writeDay(folder, day, logMarkdown(day, entries))) ? "wrote" : "same"
}

/** Writes a day's Markdown to `<folder>/<day>.md` and commits it, making the folder, and making it a
 *  git repo when it isn't in one. Only that file is committed, whatever else is staged there. True
 *  when it changed (or was written before and never committed: a commit that failed is made now). */
export async function writeDay(folder: string, day: string, markdown: string): Promise<boolean> {
  mkdirSync(folder, { recursive: true })
  const name = `${day}.md`
  const file = join(folder, name)
  const changed = !existsSync(file) || readFileSync(file, "utf8") !== markdown
  if (changed) writeFileSync(file, markdown)
  if (!(await git(folder, ["rev-parse", "--show-toplevel"]).catch(() => null))) await git(folder, ["init", "--quiet"])
  if (!(await git(folder, ["status", "--porcelain", "--", name]))) return changed
  await git(folder, ["add", "--", name])
  await git(folder, ["commit", "--quiet", "--message", `log: ${day}`, "--", name])
  return true
}
