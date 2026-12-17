// The morning (DEV-14017): when the morning's run is due, by the time given, never the real clock, in a
// time zone given so it doesn't depend on where the test runs; and the config's `morning`.

import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  loadConfig,
  readMorning,
} from "../src/config"
import {
  isMorning,
  localClock,
  morningDue,
} from "../src/morning"

const LONDON = "Europe/London"
const due = (utc: string, lastDay: string | null = null, morning = "08:00", timeZone = LONDON) => morningDue({ lastDay, morning, now: Date.parse(utc), timeZone })

test("due at the first look at or after the time, not before, and never twice a day", () => {
  expect(due("2026-12-17T07:59:00Z")).toBeNull()
  expect(due("2026-12-17T08:00:00Z")).toBe("2026-12-17")
  expect(due("2026-12-17T08:30:00Z", "2026-12-16")).toBe("2026-12-17")
  expect(due("2026-12-17T08:30:00Z", "2026-12-17")).toBeNull() // ran today
  expect(due("2026-12-17T23:59:00Z", "2026-12-17")).toBeNull()
  // The next day, at its time.
  expect(due("2026-12-18T07:00:00Z", "2026-12-17")).toBeNull()
  expect(due("2026-12-18T08:00:00Z", "2026-12-17")).toBe("2026-12-18")
})

test("asleep over the time, or the runner down: it runs at the next look, the same day", () => {
  expect(due("2026-12-17T09:30:00Z", "2026-12-16")).toBe("2026-12-17")
  expect(due("2026-12-17T23:59:00Z", "2026-12-16")).toBe("2026-12-17")
})

test("a day that passed entirely is skipped, never made up", () => {
  // Down from the 14th to after midnight on the 17th: nothing until the 17th's own time, then once.
  expect(due("2026-12-17T00:10:00Z", "2026-12-14")).toBeNull()
  expect(due("2026-12-17T07:59:00Z", "2026-12-14")).toBeNull()
  expect(due("2026-12-17T08:00:00Z", "2026-12-14")).toBe("2026-12-17")
})

test("a last day after today (the clock put back) counts as today", () => {
  expect(due("2026-12-17T09:00:00Z", "2026-12-18")).toBeNull()
})

test("the time is local: it stays at 08:00 when the clocks go forward", () => {
  // The day before (GMT): 08:00 is 08:00 UTC.
  expect(due("2026-03-28T07:30:00Z")).toBeNull()
  expect(due("2026-03-28T08:00:00Z")).toBe("2026-03-28")
  // 29 March 2026, British Summer Time from 01:00 UTC: 08:00 is 07:00 UTC.
  expect(due("2026-03-29T06:59:00Z", "2026-03-28")).toBeNull()
  expect(due("2026-03-29T07:00:00Z", "2026-03-28")).toBe("2026-03-29")
  // A time the day doesn't have (01:00 to 02:00 is skipped): due at the first look after it.
  expect(due("2026-03-29T00:59:00Z", "2026-03-28", "01:30")).toBeNull()
  expect(due("2026-03-29T01:00:00Z", "2026-03-28", "01:30")).toBe("2026-03-29")
})

test("the time is local: it stays at 08:00 when the clocks go back, and a time that comes twice runs once", () => {
  // The day before (BST): 08:00 is 07:00 UTC.
  expect(due("2026-10-24T07:00:00Z")).toBe("2026-10-24")
  // 25 October 2026, GMT again from 01:00 UTC: 08:00 is 08:00 UTC.
  expect(due("2026-10-25T07:30:00Z", "2026-10-24")).toBeNull()
  expect(due("2026-10-25T08:00:00Z", "2026-10-24")).toBe("2026-10-25")
  // 01:30 comes twice: at 00:30 UTC (BST), then 01:30 UTC (GMT). It runs at the first only.
  expect(due("2026-10-25T00:30:00Z", "2026-10-24", "01:30")).toBe("2026-10-25")
  expect(due("2026-10-25T01:30:00Z", "2026-10-25", "01:30")).toBeNull()
})

test("another zone's 08:00 is its own", () => {
  expect(due("2026-12-17T12:59:00Z", null, "08:00", "America/New_York")).toBeNull()
  expect(due("2026-12-17T13:00:00Z", null, "08:00", "America/New_York")).toBe("2026-12-17")
  expect(localClock(Date.parse("2026-12-17T03:00:00Z"), "America/New_York")).toEqual({ day: "2026-12-16", minute: 22 * 60 })
})

test("the config's morning: 08:00 unless it says, false turns it off, anything else is refused", () => {
  expect(readMorning(undefined)).toBe("08:00")
  expect(readMorning("06:45")).toBe("06:45")
  expect(readMorning(false)).toBeNull()
  for (const bad of [true, "8:00", "24:00", "08:60", "eight", 8, ""]) expect(() => readMorning(bad, "c.json")).toThrow(`c.json: morning is a time of day ("08:00", from 00:00 to 23:59) or false, not ${JSON.stringify(bad)}`)
  expect([isMorning("00:00"), isMorning("23:59"), isMorning("7:00")]).toEqual([true, true, false])
})

test("loaded, morning is in the config as it says, and left out when false", () => {
  const load = (extra: Record<string, unknown>) => {
    const path = join(mkdtempSync(join(tmpdir(), "board-config-")), "config.json")
    writeFileSync(path, JSON.stringify({ teams: [{ channel: "dev", key: "DEV", name: "Dev" }], ...extra }))
    const was = process.env.BOARD_SCREEN_CONFIG
    process.env.BOARD_SCREEN_CONFIG = path
    try {
      return loadConfig()
    } finally {
      process.env.BOARD_SCREEN_CONFIG = was
    }
  }
  expect(load({}).morning).toBe("08:00")
  expect(load({ morning: "07:15" }).morning).toBe("07:15")
  expect(load({ morning: false })).not.toHaveProperty("morning")
  expect(() => load({ morning: "8am" })).toThrow('morning is a time of day ("08:00", from 00:00 to 23:59) or false, not "8am"')
})
