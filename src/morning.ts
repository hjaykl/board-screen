// The morning (DEV-14017, step 5 of docs/proposals/lead.md), pure: whether the morning's run is due,
// from the time now, the configured time and the last day it ran. The project keeper's morning run uses
// it (src/keeper-morning.ts), and so does the lead's morning brief (src/lead-morning.ts, DEV-145).
//
// On the runner's own clock, not `vb schedule`: tried on 2026-12-16, a send pending while a local board
// was down was never sent once it restarted, and the work laptop's board restarts with the laptop, so a
// morning on a schedule would stop for good and say nothing. The runner looks every few seconds anyway,
// as the log's export does its day at the first look (src/runner/log-export.ts).
//
// - Due at the first look at or after the time, that same local day. A machine that slept through it,
//   or a runner that was down, runs it when it next looks, the same day.
// - A day that passed entirely is skipped, never made up: only today is ever due.
// - Never twice in a day: the caller keeps the day it ran (a label, written before the run starts).
// - The time is local, so the run stays at 08:00 when the clocks change. On the day they go forward a
//   time that doesn't exist that day (01:30 in London) is due at the first look after it; on the day
//   they go back, a time that comes twice runs at the first, and the day kept stops the second.

/** The morning's time when the config doesn't say (`morning`). */
export const MORNING_DEFAULT = "08:00"

/** Whether `s` is a time of day as the config writes it: `HH:MM`, 00:00 to 23:59. */
export const isMorning = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** The local day (YYYY-MM-DD) and minute of the day at `now`, in `timeZone` (the machine's when
 *  none: tests give one, so they don't depend on where they run). */
export function localClock(now: number, timeZone?: string): { day: string; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(now))
      .map((p) => [p.type, p.value]),
  )
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) }
}

/** Today's day when the morning's run is due now, else null. `morning`: the config's time (`HH:MM`);
 *  `lastDay`: the day it last ran (YYYY-MM-DD), none when it never has. A last day after today (the
 *  clock was put back) counts as today. */
export function morningDue(o: { lastDay: string | null; morning: string; now: number; timeZone?: string }): string | null {
  const { day, minute } = localClock(o.now, o.timeZone)
  if (o.lastDay !== null && o.lastDay >= day) return null
  return minute >= minutesOf(o.morning) ? day : null
}
