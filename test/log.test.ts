// The daily log's pure parts (DEV-133, src/log.ts): days, entries, a day's Markdown, `log`'s arguments.
// Times are made from local dates, so nothing here depends on the time zone or the time of day.

import {
  expect,
  test,
} from "bun:test"
import {
  dayOf,
  dayRoot,
  daysBefore,
  isDay,
  type LogEntry,
  logMarkdown,
  parseEntry,
  parseLogArgs,
  toEntry,
} from "../src/log"
import { message } from "./fakes"

const at = (h: number, m: number, d = 15) => new Date(2026, 11, d, h, m).toISOString()

test("a day is the local one, and days count across months and years", () => {
  expect(dayOf(new Date(2026, 11, 15, 0, 30))).toBe("2026-12-15")
  expect(dayOf(new Date(2026, 11, 14, 23, 59))).toBe("2026-12-14")
  expect(daysBefore("2026-01-01", 1)).toBe("2025-12-31")
  expect(daysBefore("2026-02-28", -1)).toBe("2026-03-01")
  expect(isDay("2026-12-15")).toBe(true)
  for (const no of ["2026-02-30", "2026-1-5", "today", ""]) expect(isDay(no)).toBe(false)
})

test("a day's root says its day for people and for labels, and has one key", () => {
  expect(dayRoot("2026-12-15")).toEqual({ text: "Log · Tuesday 15 December 2026", labels: { kind: "log", day: "2026-12-15" }, key: "log-2026-12-15" })
})

test("an entry's first word can say its kind; otherwise it's a note", () => {
  expect(parseEntry("  shipped the log  ")).toEqual({ entry: "note", text: "shipped the log" })
  expect(parseEntry("/meeting with Sam\nhe needs it Friday")).toEqual({ entry: "meeting", text: "with Sam\nhe needs it Friday" })
  expect(parseEntry("/Decision drop X")).toEqual({ entry: "decision", text: "drop X" })
  expect(parseEntry("/done")).toEqual({ entry: "done", text: "" })
  expect(parseEntry("/tmp is full")).toEqual({ entry: "note", text: "/tmp is full" }) // not a kind: part of the note
})

test("a reply is an entry: unlabelled is a note, deleted or empty is none", () => {
  expect(toEntry(message("5", "1", " it ", { entry: "decision", project: "screen", author: "claude" }, { createdAt: at(9, 0) }))).toEqual({ id: "5", at: at(9, 0), entry: "decision", project: "screen", author: "claude", text: "it" })
  expect(toEntry(message("6", "1", "by hand"))).toMatchObject({ entry: "note", project: null, author: null })
  expect(toEntry(message("7", "1", "gone", {}, { deleted: true }))).toBeNull()
  expect(toEntry(message("8", "1", "  "))).toBeNull()
})

test("a day's Markdown: a line per entry, oldest first, grep-able; a long one's lines indented under it", () => {
  const e = (id: string, when: string, o: Partial<LogEntry>): LogEntry => ({ id, at: when, entry: "note", project: null, author: null, text: "", ...o })
  const md = logMarkdown("2026-12-15", [
    e("12", at(14, 5), { entry: "decision", project: "board-screen", text: "drop the peek line\n\nnobody used it" }),
    e("10", at(9, 12), { text: "started on the log" }),
    e("11", at(9, 12), { entry: "done", project: "board-screen", author: "claude", text: "DEV-133 landed" }),
  ])
  expect(md).toBe(
    [
      "# Tuesday 15 December 2026",
      "",
      "- 09:12 note: started on the log",
      "- 09:12 done (board-screen, claude): DEV-133 landed",
      "- 14:05 decision (board-screen): drop the peek line",
      "",
      "  nobody used it",
      "",
    ].join("\n"),
  )
  expect(logMarkdown("2026-12-15", [])).toBe("# Tuesday 15 December 2026\n\nNothing logged.\n")
})

test("log's arguments", () => {
  expect(parseLogArgs(["shipped", "it"])).toEqual({ kind: "post", entry: null, project: null, text: "shipped it", stdin: false })
  expect(parseLogArgs(["--meeting", "-p", "screen", "with Sam"])).toEqual({ kind: "post", entry: "meeting", project: "screen", text: "with Sam", stdin: false })
  expect(parseLogArgs(["--kind", "decision", "--project", "lab", "drop X"])).toMatchObject({ entry: "decision", project: "lab" })
  expect(parseLogArgs(["--done", "--", "--not-a-flag"])).toMatchObject({ entry: "done", text: "--not-a-flag" })
  expect(parseLogArgs(["--decision", "-"])).toEqual({ kind: "post", entry: "decision", project: null, text: null, stdin: true })
  expect(parseLogArgs([])).toEqual({ kind: "post", entry: null, project: null, text: null, stdin: false }) // $EDITOR
  expect(parseLogArgs(["--show"])).toEqual({ kind: "show", day: null })
  expect(parseLogArgs(["--export", "2026-12-14"])).toEqual({ kind: "export", day: "2026-12-14" })
  expect(parseLogArgs(["--show", "yesterday"])).toBe("--show: yesterday isn't a day (YYYY-MM-DD)")
  expect(parseLogArgs(["--kind", "rant", "x"])).toBe("--kind takes note, meeting, decision, done, summary")
  expect(parseLogArgs(["--meeting", "--done", "x"])).toBe("an entry has one kind")
  expect(parseLogArgs(["--loud", "x"])).toBe("no option --loud")
  expect(parseLogArgs(["-p"])).toBe("-p needs a project's slug")
  expect(parseLogArgs(["  "])).toBe("the entry is empty")
})
