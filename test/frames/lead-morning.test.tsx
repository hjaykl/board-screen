// The lead's morning brief on Home (DEV-145): its first line above Needs you, `Lead  <the line> · 2h · L`,
// cut to the width; gone once the lead's view has been open, or when it said "Nothing to add.". Its
// times are today's, whatever the hour the test runs at: an answer "2h ago" just after midnight would be
// yesterday's, which Home doesn't show (src/lead-morning.ts, tested with the time given).
import {
  expect,
  test,
} from "bun:test"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import {
  FakeStore,
  message,
  project,
  task,
} from "../fakes"
import {
  ago,
  filled,
  frame,
  HOUR,
} from "./screen"

/** `ms` ago, but never before today began: so the brief is always today's. */
const today = (ms: number) => {
  const start = new Date()
  start.setHours(0, 0, 1, 0)
  return new Date(Math.max(start.getTime(), Date.now() - ms)).toISOString()
}

const BRIEF = "Review DEV-4 Empty states first: the README and the history field both wait on what it settles, and nothing else is ready.\n\nMore on why."

/** The lead's thread (#20) on `made`'s board, with a morning brief `text` (posted 2h ago, today) and its root's labels. */
function withBrief(made: ReturnType<typeof filled>, o: { text?: string; labels?: Record<string, string> } = {}) {
  const at = today(2 * HOUR)
  made.store.put(
    { ...project("20", "x"), text: "board screen this week", labels: { kind: "lead", "lead.morning": at, "lead.day": at.slice(0, 10), ...o.labels } },
    message("21", "20", "An answer he asked for, yesterday.", { author: "lead" }, { createdAt: today(3 * HOUR) }),
    message("22", "20", o.text ?? BRIEF, { author: "lead", kind: "morning" }, { createdAt: at }),
  )
  return made
}

const leadLine = (f: string) => f.split("\n").find((l) => l.startsWith(" Lead  "))

test("the morning brief's first line is above Needs you, cut to the width, at 80×24 and 120", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 24, [], withBrief(filled()))
    console.log(f)
    const lines = f.split("\n")
    const at = lines.findIndex((l) => l.startsWith(" Lead  "))
    expect(at).toBe(2)
    expect(lines[at + 1]!.trim()).toBe("")
    expect(lines[at + 2]).toMatch(/^ Needs you/)
    // Cut to the width, with its age and L always there.
    expect(lines[at]).toMatch(/^ Lead {2}Review DEV-4 Empty states first: .*… · \d+[smh] · L +$/)
    expect(lines[at]!.length).toBe(width)
    expect(f).not.toContain("More on why")
    expect(f).toContain("DEV-3") // Needs you is still there under it
  }
  // Wide enough, the line is whole.
  const wide = await frame(200, 24, [], withBrief(filled()))
  expect(leadLine(wide)).toMatch(/nothing else is ready\. · \d+[smh] · L +$/)
})

test("with a full Needs you, the line stays at the top and the list scrolls under it", async () => {
  const store = new FakeStore([
    ...Array.from({ length: 20 }, (_, k) => task(`${100 + k}`, { status: "progress", waiting: "you" }, { text: `Turn T${k}.`, createdAt: today(HOUR - k * 60e3) })),
    project("300", "p", {}, { text: "Project P.\nAbout." }),
  ])
  const watcher = new Watcher(store)
  const made = withBrief({ store, watcher, actions: new Actions(store, watcher) } as unknown as ReturnType<typeof filled>)
  const f = await frame(80, 24, [], made)
  console.log(f)
  const lines = f.split("\n")
  expect(lines[2]).toMatch(/^ Lead {2}Review DEV-4/)
  expect(lines[4]).toMatch(/^ Needs you/)
  expect(f).toMatch(/↓ \d+ more/)
  expect(lines.filter((l) => l.includes("Turn T")).length).toBeGreaterThan(10)
  // Moving down keeps it.
  const down = await frame(80, 24, Array(19).fill("j"), made)
  expect(down.split("\n")[2]).toMatch(/^ Lead {2}Review DEV-4/)
  expect(down).toMatch(/▌● DEV-\d+ Turn T19\./)
  expect(down).toMatch(/↑ \d+ more/)
})

test("L opens the lead's view and marks it seen on the board; back on Home it's gone", async () => {
  const made = withBrief(filled())
  const f = await frame(80, 24, ["L", "escape"], made)
  console.log(f)
  expect(leadLine(f)).toBeUndefined()
  const seen = made.store.labels("20")["seen.at"]
  expect(seen).toBeDefined()
  expect(seen! > made.store.labels("20")["lead.morning"]!).toBe(true) // after the brief, which came with its run's start
  // In another screen too, since it is on the board.
  expect(leadLine(await frame(80, 24, [], made))).toBeUndefined()
})

test("seen before the brief came, it's still shown; Nothing to add. never is", async () => {
  expect(leadLine(await frame(80, 24, [], withBrief(filled(), { labels: { "seen.at": ago(5 * HOUR) } })))).toBeDefined()
  const nothing = withBrief(filled(), { text: "Nothing to add." })
  const f = await frame(80, 24, [], nothing)
  expect(leadLine(f)).toBeUndefined()
  expect(f.split("\n")[2]).toMatch(/^ Needs you/)
  // Opening the lead's view writes nothing then.
  await frame(80, 24, ["L"], nothing)
  expect(nothing.store.labels("20")["seen.at"]).toBeUndefined()
})

test("a morning brief of another day shows nothing", async () => {
  const made = withBrief(filled(), { labels: { "lead.morning": "2026-01-02T08:00:00.000Z" } })
  const f = await frame(80, 24, [], made)
  expect(leadLine(f)).toBeUndefined()
})
