// Jacob's daily log from any shell (bin/log, DEV-133): `log "what happened"` posts an entry to today's
// thread in the log channel, as the screen's `n` does.
//   log "…"                       a note (a first word /meeting, /decision, /done… says another kind)
//   log --meeting|--decision|--done|--kind <k> "…"
//   log --project <slug> "…"      it belongs to a project (-p)
//   log -                         the entry from stdin;  log  alone: write it in $EDITOR
//   log --show [day]              print a day's log as Markdown (today's unless it says)
//   log --export [day]            write a day's Markdown to the config's log.export now
// Unlike `issue`, it talks to the board itself, as Jacob: bin/log runs it through bin/board-screen,
// which finds the board's address and his secret as vb-as does. So it needs no runner.
//
// What it does is runLog, over a Store and the world it reads (its tests pass a FakeStore); this
// file only gives it the real ones.

import { spawnSync } from "node:child_process"
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  loadConfig,
  type LogConfig,
} from "./config"
import { tooLong } from "./field"
import {
  dayOf,
  dayTitle,
  entryLabels,
  LOG_USAGE,
  type LogEntry,
  logMarkdown,
  parseEntry,
  parseLogArgs,
  toEntry,
} from "./log"
import { exportDay } from "./log-export"
import { Store } from "./store"
import { whyOf } from "./writes"

/** What `log` reads and writes besides the board: when it is, the entry from stdin or $EDITOR, and
 *  where it says what happened. */
export type LogWorld = { now: Date; stdin: () => Promise<string>; editor: () => string; out: (s: string) => void; err: (s: string) => void }

/** Runs `log` with `argv`; its exit code. */
export async function runLog(argv: string[], store: Store, log: LogConfig, w: LogWorld): Promise<number> {
  const die = (why: string, code = 1) => (w.err(`log: ${why}\n`), code)
  if (argv[0] === "-h" || argv[0] === "--help") return w.out(`${LOG_USAGE}\n`), 0
  const a = parseLogArgs(argv)
  if (typeof a === "string") return die(`${a}\n${LOG_USAGE}`, 2)
  const today = dayOf(w.now)
  try {
    if (a.kind === "show") {
      const day = a.day ?? today
      const entries = ((await store.logEntries(log.channel, day)) ?? []).map(toEntry).filter((e): e is LogEntry => e !== null)
      w.out(logMarkdown(day, entries))
      return 0
    }
    if (a.kind === "export") {
      if (!log.export) return die('the config names no folder to export to: add "log": { "export": "~/Notes/log" }')
      const day = a.day ?? today
      const did = await exportDay(store, log, log.export, day)
      const file = join(log.export, `${day}.md`)
      const said = { nothing: `nothing was logged on ${day}`, removed: `nothing is logged on ${day} any more: removed ${file}`, wrote: `wrote ${file}`, same: `already had ${file}` }
      w.out(`log: ${said[did]}\n`)
      return 0
    }
    const raw = a.stdin ? await w.stdin() : (a.text ?? w.editor())
    const { entry, text } = a.entry ? { entry: a.entry, text: raw.trim() } : parseEntry(raw)
    // Leaving $EDITOR empty is changing his mind, not a mistake.
    if (!text) return die("nothing to log", a.text === null && !a.stdin ? 0 : 2)
    const long = tooLong(text, "an entry")
    if (long) return die(long)
    await store.logEntry(log.channel, today, text, entryLabels(entry, a.project))
    w.out(`log: ${entry === "note" ? "noted" : `${entry} logged`} in ${dayTitle(today)}'s log${a.project ? ` · ${a.project}` : ""}\n`)
    return 0
  } catch (err) {
    return die(whyOf(err))
  }
}

/** What Jacob writes in $EDITOR; empty when he leaves it so, or the editor fails. */
function fromEditor(): string {
  const dir = mkdtempSync(join(tmpdir(), "board-log-"))
  const file = join(dir, "entry.md")
  writeFileSync(file, "")
  const r = spawnSync(process.env.VISUAL || process.env.EDITOR || "nvim", [file], { stdio: "inherit" })
  const text = r.status === 0 ? readFileSync(file, "utf8") : ""
  rmSync(dir, { recursive: true, force: true })
  return text
}

if (import.meta.main) {
  let config: ReturnType<typeof loadConfig>
  try {
    config = loadConfig()
  } catch (err) {
    console.error(`log: ${(err as Error).message}`)
    process.exit(1)
  }
  const world: LogWorld = { now: new Date(), stdin: () => Bun.stdin.text(), editor: fromEditor, out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }
  process.exit(await runLog(process.argv.slice(2), new Store(config.teams), config.log, world))
}
