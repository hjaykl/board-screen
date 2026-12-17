// The keeper's morning look at the backlog (DEV-14020): the facts it is given (the project's backlog,
// cut to its oldest and newest, what landed lately, its open suggestions and what Jacob dropped), and the
// brief's words: the look and its limits only in the morning's brief, never in the others'.

import {
  expect,
  test,
} from "bun:test"
import {
  BACKLOG_MAX,
  backlogBrief,
  backlogLook,
  DROPPED_DAYS,
  DROPPED_MAX,
  LANDED_DAYS,
  LANDED_MAX,
  TEXT_MAX,
  textStart,
} from "../src/keeper-backlog"
import {
  keeperBrief,
  keeperFacts,
} from "../src/keeper"
import type { Suggestion } from "../src/suggestions"
import { issue } from "./fakes"

const NOW = Date.parse("2026-12-17T08:00:00.000Z")
const DAY = 86400e3
const iso = (ms: number) => new Date(ms).toISOString()
const P = { slug: "p", id: "100", name: "Board screen", about: "", branch: null, update: null, updateAt: null }

/** A suggestion as the store reads it: `ended` and how many days ago, if it has. */
function suggestion(id: string, line: string, o: Partial<Suggestion> & { daysAgo?: number } = {}): Suggestion {
  const { daysAgo, ...rest } = o
  return {
    id,
    key: `DEV-${id}`,
    team: issue("1").team,
    line,
    why: "Why.",
    by: "keeper",
    parts: [],
    project: "p",
    together: false,
    ended: null,
    endedAt: daysAgo === undefined ? null : iso(NOW - daysAgo * DAY),
    finished: false,
    createdAt: iso(NOW - 40 * DAY),
    ...rest,
  }
}

const look = (o: Partial<Parameters<typeof backlogLook>[0]> = {}) => backlogLook({ fromOf: () => null, issues: [], now: NOW, slug: "p", suggestions: [], ...o })

test("the backlog is the project's, oldest first, each with its age, where it came from, its parent and the start of its text", () => {
  const long = "word ".repeat(100)
  const issues = [
    issue("10", { project: "p", status: "backlog", title: "Newer", body: "Line one\n\nline   two", createdAt: iso(NOW - 2 * DAY) }),
    issue("11", { project: "p", status: "backlog", title: "Older", body: long, createdAt: iso(NOW - 30 * DAY) }),
    issue("12", { project: "p", status: "backlog", title: "Filed today", parent: "13", createdAt: iso(NOW - 3600e3) }),
    issue("13", { project: "p", status: "todo", title: "A parent" }),
    issue("14", { project: "q", status: "backlog", title: "Another project's" }),
    issue("15", { project: "p", status: "canceled", title: "Canceled" }),
  ]
  const l = look({ issues, fromOf: (i) => (i.id === "10" ? "DEV-9" : null) })
  expect(l.backlog.map((b) => b.title)).toEqual(["Older", "Newer", "Filed today"])
  expect(l.left).toBe(0)
  expect(l.backlog[1]).toEqual({ key: "DEV-10", title: "Newer", age: 2, from: "DEV-9", parent: null, text: "Line one line two" })
  expect(l.backlog[2]).toMatchObject({ age: 0, parent: "DEV-13" })
  expect(l.backlog[0]!.text.length).toBeLessThanOrEqual(TEXT_MAX + 1)
  expect(l.backlog[0]!.text).toEndWith("word…")

  const b = backlogBrief({ look: l, slug: "p", cli: "issue" })
  expect(b).toContain("The backlog, oldest first (3 issues)")
  expect(b).toContain("  - DEV-10 Newer · 2d · from DEV-9\n    Line one line two")
  expect(b).toContain("  - DEV-12 Filed today · today · under DEV-13")
})

test("a sub-issue with no project label of its own is in its parent's project", () => {
  const issues = [issue("13", { project: "p", status: "todo" }), issue("12", { project: null, status: "backlog", parent: "13" })]
  expect(look({ issues }).backlog.map((b) => b.key)).toEqual(["DEV-12"])
})

test("with more than it can hold, the brief has the oldest and the newest, and says how many in between are left out", () => {
  const n = BACKLOG_MAX + 25
  const issues = Array.from({ length: n }, (_, k) => issue(String(1000 + k), { project: "p", status: "backlog", title: `Issue ${k}`, createdAt: iso(NOW - (n - k) * DAY) }))
  const l = look({ issues })
  expect(l.backlog).toHaveLength(BACKLOG_MAX)
  expect(l.left).toBe(25)
  expect(l.backlog[0]!.title).toBe("Issue 0")
  expect(l.backlog.at(-1)!.title).toBe(`Issue ${n - 1}`)
  expect(l.backlog.map((b) => b.title)).not.toContain(`Issue ${BACKLOG_MAX / 2}`)

  const b = backlogBrief({ look: l, slug: "p", cli: "issue" })
  expect(b).toContain(`(${n} issues, ${BACKLOG_MAX} of them here)`)
  expect(b).toContain("(25 more in between, left out: `issue list --project p --all` lists them)")
  const lines = b.split("\n")
  const gap = lines.findIndex((x) => x.includes("more in between"))
  expect(lines[gap - 1]).toContain(`Issue ${BACKLOG_MAX / 2 - 1} `)
  expect(lines[gap + 1]).toContain(`Issue ${n - BACKLOG_MAX / 2} `)
})

test("landed lately is the project's done issues of the last two weeks, newest first", () => {
  const issues = [
    issue("20", { project: "p", status: "done", title: "Old landing", doneAt: iso(NOW - (LANDED_DAYS + 1) * DAY) }),
    issue("21", { project: "p", status: "done", title: "Yesterday", doneAt: iso(NOW - DAY) }),
    issue("22", { project: "p", status: "done", title: "Last week", doneAt: iso(NOW - 7 * DAY) }),
    issue("23", { project: "q", status: "done", title: "Elsewhere", doneAt: iso(NOW - DAY) }),
  ]
  expect(look({ issues }).landed.map((l) => l.title)).toEqual(["Yesterday", "Last week"])
  expect(backlogBrief({ look: look({ issues }), slug: "p", cli: "issue" })).toContain("  - DEV-21 Yesterday (2026-12-16)")
})

test("what Jacob dropped lately in the project is listed, not to be asked again in other words; older drops and other projects' aren't", () => {
  const issues = [issue("30", { project: "p", status: "backlog" }), issue("31", { project: "q", status: "backlog" })]
  const suggestions = [
    suggestion("50", "File \"Retry the push\" in Backlog", { ended: "dropped", daysAgo: 2, why: "The push fails\nsometimes." }),
    suggestion("51", "Cancel DEV-30", { ended: "dropped", daysAgo: 1, project: null, parts: [{ act: "cancel", issue: "30", value: "" }] }),
    suggestion("52", "Cancel DEV-99", { ended: "dropped", daysAgo: DROPPED_DAYS + 1 }),
    suggestion("53", "Cancel DEV-31", { ended: "dropped", daysAgo: 1, project: "q" }),
    suggestion("54", "Cancel DEV-98", { ended: "accepted", daysAgo: 1 }),
    suggestion("55", "Cancel DEV-97"),
    suggestion("56", "Cancel DEV-96", { project: "q" }),
  ]
  const l = look({ issues, suggestions })
  expect(l.dropped.map((d) => d.key)).toEqual(["DEV-51", "DEV-50"])
  expect(l.open.map((o) => o.key)).toEqual(["DEV-55"])
  const b = backlogBrief({ look: l, slug: "p", cli: "issue" })
  expect(b).toContain("Don't suggest any of it again, in these words or in others")
  expect(b).toContain("  - File \"Retry the push\" in Backlog (dropped 15 Dec): The push fails sometimes.")
  expect(b).toContain("Your project's open suggestions:\n  - DEV-55 Cancel DEV-97")
})

test("the morning's brief has the backlog and may suggest; every other brief writes the update and nothing else", () => {
  const issues = [issue("10", { project: "p", status: "backlog", title: "Already built?" })]
  const facts = keeperFacts({ issues, since: null, slug: "p" })
  const hourly = keeperBrief({ project: P, facts, replies: [], cli: "/x/bin/issue" })
  expect(hourly).toContain("you write the update and nothing else")
  expect(hourly).toContain("`suggest`") // among what it may not do
  expect(hourly).not.toContain("Already built?")
  expect(hourly).not.toContain("backlog, oldest first")

  const morning = keeperBrief({ project: P, facts, replies: [], cli: "/x/bin/issue", look: look({ issues }) })
  expect(morning).toContain("on its morning run")
  expect(morning).toContain("Your limits: the update, and suggestions with `/x/bin/issue suggest`")
  expect(morning).not.toContain("you write the update and nothing else")
  expect(morning).toContain("DEV-10 Already built?")
  expect(morning).toContain("already built")
  expect(morning).toContain("Not style, size, priority or what to do next")
  expect(morning).toContain("A wrong \"already built\" costs Jacob more than a missed one")
  expect(morning).toContain("`/x/bin/issue show DEV-n`")
  expect(morning).toContain("Nothing found is a fine answer")
  expect(morning).toContain("At most 3 open at a time")
  // The update's shape is still last: its final message is the update.
  expect(morning.trimEnd()).toEndWith("Your final message is the update itself: nothing before or after it.")
})

test("the start of a text is on one line and cut at a word", () => {
  expect(textStart("a\n b\t c")).toBe("a b c")
  expect(textStart("one two three", 9)).toBe("one two…")
  expect(textStart("x".repeat(20), 10)).toBe(`${"x".repeat(10)}…`)
  expect(textStart("")).toBe("")
})

test("past their caps, landed lately and the drops keep the newest and say how many older are left out, and how to list them (review 1)", () => {
  const landed = Array.from({ length: LANDED_MAX + 7 }, (_, k) => issue(String(2000 + k), { project: "p", status: "done", title: `Landed ${k}`, doneAt: iso(NOW - DAY + k * 60e3) }))
  const drops = Array.from({ length: DROPPED_MAX + 3 }, (_, k) => suggestion(String(3000 + k), `Cancel DEV-${k}`, { ended: "dropped", daysAgo: 1 + k / 100 }))
  const l = look({ issues: landed, suggestions: drops })
  expect(l.landed).toHaveLength(LANDED_MAX)
  expect(l.landedLeft).toBe(7)
  expect(l.landed[0]!.title).toBe(`Landed ${LANDED_MAX + 6}`) // the newest first
  expect(l.landed.map((x) => x.title)).not.toContain("Landed 0")
  expect(l.dropped).toHaveLength(DROPPED_MAX)
  expect(l.droppedLeft).toBe(3)
  const b = backlogBrief({ look: l, slug: "p", cli: "issue" })
  expect(b).toContain(`Landed in the last ${LANDED_DAYS} days, newest first (the newest ${LANDED_MAX}; 7 older ones are left out: \`issue list --project p --status done\` lists every done issue):`)
  expect(b).toContain(`(the newest ${DROPPED_MAX}; 3 older ones are left out: \`issue suggestions --project p --ended\` lists them)`)

  // Under the caps, nothing is said to be left out.
  const few = backlogBrief({ look: look({ issues: landed.slice(0, 2) }), slug: "p", cli: "issue" })
  expect(few).toContain(`Landed in the last ${LANDED_DAYS} days, newest first:\n`)
  expect(few).not.toContain("left out")
})
