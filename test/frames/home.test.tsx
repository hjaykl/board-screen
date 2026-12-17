// Home: its rows, what they say, the keys that act on the selected one, and a Home longer or narrower
// than the screen. What a feature adds to Home (to-dos, milestones, the keeper's update) is in that
// feature's file.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import {
  FakeStore,
  project,
  task,
} from "../fakes"
import {
  acting,
  ago,
  config,
  filled,
  frame,
  HOUR,
  stuck,
} from "./screen"

test("home at 60 columns: needs you, then projects", async () => {
  const f = await frame(60, 16)
  console.log(f)
  expect(f).toContain("Needs you")
  expect(f).toContain("DEV-3")
  expect(f).toContain("Board screen")
})

test("a review on home shows the reviewer's verdict and the worker's summary", async () => {
  const f = await frame(100, 16)
  console.log(f)
  expect(f).toMatch(/DEV-4\s+Empty states\s+review · ✓ pi approved/)
  expect(f).toContain("Empty states for every view")
})

test("the runner's own trouble heads Needs you, and main ahead of the screen says reopen (DEV-1071)", async () => {
  const made = filled()
  made.watcher.alerts = [
    { text: "runner failing: TypeError: x is not a function · gr restarts", since: new Date(Date.now() - 5 * 60e3).toISOString() },
    { text: "the runner didn't move to 3d0a45f: it didn't take over within 60 s", since: new Date(Date.now() - 60e3).toISOString() },
  ]
  made.watcher.newVersion = true
  const f = await frame(140, 20, [], made)
  console.log(f)
  expect(f).toContain("new version: reopen to update")
  expect(f).toContain("● 4 need you") // the two issues and the two alerts
  expect(f).toMatch(/✕ runner failing: TypeError: x is not a function · gr restarts\s+5m/)
  expect(f).toContain("✕ the runner didn't move to 3d0a45f: it didn't take over within 60 s")
  const lines = f.split("\n")
  expect(lines.findIndex((l) => l.includes("runner failing"))).toBeLessThan(lines.findIndex((l) => l.includes("DEV-")))
  // They're not rows: enter still opens the first issue.
  expect(await frame(140, 20, ["return"], made)).toContain("DEV-")
})

// The issue keys on a Needs-you row (DEV-1249). Home's rows: DEV-3, DEV-4 (in review), then
// the project.

test("a on a Home review row approves it; on one not in review it says so", async () => {
  const s = await acting()
  expect(await s.press("a")).toContain("› DEV-3 isn't in review")
  expect(s.did).toEqual([])
  expect(await s.press("j", "a")).toContain("› approved DEV-4: merging")
  expect(s.did).toEqual(["approve DEV-4"])
  await s.press("j", "a") // the project's row has no issue
  expect(s.did).toEqual(["approve DEV-4"])
  s.end()
})

test("a on a Home review row that still waits on others asks first", async () => {
  const made = filled()
  made.store.retask("4", { state: "waiting", needs: ["3"] })
  const s = await acting(made)
  expect(await s.press("j", "a")).toContain("? DEV-4 still waits on DEV-3")
  expect(s.did).toEqual([])
  expect(await s.press("y")).toContain("› approved DEV-4: merging")
  s.end()
})

test("A on a Home row picks an agent for that row's issue, not the board's selection", async () => {
  const s = await acting(stuck({ stuck: "gone" }, null))
  const picker = await s.press("j", "A") // under DEV-4, the older row; the board's selection is DEV-2
  console.log(picker)
  expect(picker).toContain("Assign to which agent?")
  expect(await s.press("return")).toContain("› starting claude on DEV-3")
  expect(s.did).toEqual(["assign claude DEV-3"])
  s.end()
})

test("A on an issue naming a repo the config hasn't says it won't start, and why (DEV-9967)", async () => {
  const s = await acting(stuck({ stuck: "gone", repo: "nope" }, null), 120)
  await s.press("j", "A")
  expect(await s.press("return")).toContain(" ✕ DEV-3 won't start: the config has no repo `nope`: it names none")
  expect(s.did).toEqual(["assign claude DEV-3"])
  s.end()
})

test("R, a and gd on an issue naming a repo the config hasn't say why, and nothing is asked of the runner (DEV-9967)", async () => {
  const made = filled()
  made.store.relabel("4", { repo: "nope" })
  const s = await acting(made, 120)
  const why = "the config has no repo `nope`: it names none"
  expect(await s.press("j", "R")).toContain(`✕ DEV-4 can't be reviewed: ${why}`)
  expect(await s.press("a")).toContain(`✕ DEV-4 can't merge: ${why}`)
  expect(await s.press("g", "d")).toContain(`✕ DEV-4 can't show a diff: ${why}`)
  expect(s.did).toEqual([])
  s.end()
})

test("B and R on a Home row: its blockers, its review", async () => {
  const s = await acting()
  await s.press("j", "R")
  expect(s.did).toEqual(["review DEV-4"])
  const picker = await s.press("B")
  console.log(picker)
  expect(picker).toContain("What DEV-4 waits on")
  await s.press("3", "return")
  expect(s.did).toEqual(["review DEV-4", "needs 4: 3"])
  s.end()
})

test("the Home keys work after gh from a split's thread pane", async () => {
  const s = await acting()
  const home = await s.press("b", "s", "tab", "g", "h", "j", "a")
  expect(home).toContain("Needs you")
  expect(s.did).toEqual(["approve DEV-4"])
  s.end()
})

test("Home's selection stays on its issue when a row above it goes; an approved row's place goes to the next", async () => {
  const s = await acting()
  await s.press("j") // DEV-4
  expect(await s.relabel("3", { waiting: "" })).toMatch(/▌● DEV-4/)
  await s.press("a")
  expect(s.did).toEqual(["approve DEV-4"])
  expect(await s.relabel("4", { merge: "true" })).toMatch(/▌Board screen/)
  s.end()
})

// ---- DEV-2384: Home longer than the screen

/** A board with `reviews` issues in Jacob's review, then `turns` waiting on him, then projects of one
 *  open issue each. Oldest first, so Home lists them R0, R1, … T0, T1, … */
function busy(reviews: number, turns: number, projects: number) {
  let n = 0
  const o = (text: string) => ({ text, createdAt: ago(24 * HOUR - n++ * 60e3) })
  const each = (count: number) => Array.from({ length: count }, (_, k) => k)
  const store = new FakeStore([
    ...each(reviews).map((k) => task(`${100 + k}`, { status: "review", review: "you" }, o(`Review R${k}.`))),
    ...each(turns).map((k) => task(`${200 + k}`, { status: "progress", waiting: "you" }, o(`Turn T${k}.`))),
    ...each(projects).flatMap((k) => [project(`${300 + k}`, `p${k}`, {}, o(`Project P${k}.\nAbout A${k}.`)), task(`${400 + k}`, { status: "todo", project: `p${k}` }, o(`Work ${k}`))]),
  ])
  store.open(...each(reviews).map((k) => `${100 + k}`)) // read already, with no summary
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

/** What a Home frame shows: its rows by name, the selected one, and how many it says are hidden. */
function homeRows(f: string) {
  const lines = f.split("\n")
  const name = (l: string) => l.match(/\b([RTP]\d+)\./)?.[1]
  const more = (arrow: string) => Number(f.match(new RegExp(`${arrow} (\\d+) more`))?.[1] ?? 0)
  return { shown: lines.map(name).filter(Boolean) as string[], on: lines.filter((l) => l.includes("▌")).map(name).find(Boolean), up: more("↑"), down: more("↓"), lines }
}

test("Home longer than the screen scrolls with the selection and says how many rows are out of sight (DEV-2384)", async () => {
  const all = [...Array.from({ length: 8 }, (_, k) => `R${k}`), ...Array.from({ length: 12 }, (_, k) => `T${k}`), "P0", "P1", "P2"]
  for (const [w, h] of [[80, 24], [120, 30], [60, 13]] as const) {
    for (let k = 0; k < all.length; k++) {
      const f = await frame(w, h, Array(k).fill("j"), busy(8, 12, 3))
      if (w === 80 && [0, 12, all.length - 1].includes(k)) console.log(f)
      const r = homeRows(f)
      expect(r.on).toBe(all[k]!)
      // The rows shown are a run of the list with none missing, and the counts are the rest of it.
      expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
      // Each review has its summary line, each project its about line, and the last line is whole.
      expect(r.lines.filter((l) => l.includes("(no summary")).length).toBe(r.shown.filter((x) => x[0] === "R").length)
      expect(r.lines.filter((l) => /About A\d/.test(l)).length).toBe(r.shown.filter((x) => x[0] === "P").length)
      expect(f).toContain(" j/k move · enter open")
      // The heading over the first row is that row's, or Next's when its line about where things
      // stand (DEV-1095) is the first thing shown, over the projects.
      expect(r.lines[2]).toContain(r.shown[0]![0] !== "P" ? "Needs you" : r.lines[3]!.includes("No suggested actions") ? "Next" : "Projects")
    }
  }
}, 30000) // 69 renders: past bun's 5 s default on a loaded machine (DEV-10671)

test("a Home that fits has no more lines, down to the last line of the screen (DEV-2384)", async () => {
  // 2 reviews (4 lines), 3 turns, Next with where things stand (3, DEV-1095), the Projects heading (2)
  // and 2 projects (4) under 2 lines of heading.
  const r = homeRows(await frame(80, 20, [], busy(2, 3, 2)))
  expect(r.shown).toEqual(["R0", "R1", "T0", "T1", "T2", "P0", "P1"])
  expect([r.up, r.down]).toEqual([0, 0])
  expect(homeRows(await frame(80, 19, [], busy(2, 3, 2))).down).toBe(1)
})

test("what C, A and B open on a full Home leaves the selected row and the count in sight above it (DEV-2384)", async () => {
  for (const [key, opens] of [["C", "New sub-issue of DEV-207"], ["A", "Assign to which agent?"], ["B", "What DEV-207 waits on"]] as const) {
    const all = [...Array.from({ length: 8 }, (_, k) => `R${k}`), ...Array.from({ length: 12 }, (_, k) => `T${k}`), "P0", "P1", "P2"]
    const f = await frame(80, 24, [...Array(15).fill("j"), key], busy(8, 12, 3))
    console.log(f)
    const [home] = f.split(opens) as [string]
    expect(f).toContain(opens)
    const r = homeRows(home)
    expect(r.on).toBe("T7")
    expect(r.down).toBeGreaterThan(0)
    expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
  }
})

test("Home scrolled to start on the Projects heading fills the lines it frees before ↓ n more (DEV-10630)", async () => {
  // Two turns, then projects of two lines each: scrolled down to them, the window can start on the
  // heading, which the top line says already, and the two lines it took go to the next project.
  const all = ["T0", "T1", ...Array.from({ length: 8 }, (_, k) => `P${k}`)]
  let starts = 0
  for (const h of [12, 13, 14, 15, 16, 17]) {
    for (let k = 2; k < all.length; k++) {
      const f = await frame(80, h, Array(k).fill("j"), busy(0, 2, 8))
      const r = homeRows(f)
      expect(r.on).toBe(all[k]!)
      expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
      const down = r.lines.findIndex((l) => l.includes("↓"))
      if (r.up === 2 && r.down) {
        starts++
        if (starts === 1) console.log(f)
      }
      // Home ends on ↓, so what it leaves unused is blank under it, over the keys line. A project is
      // two lines: with one still out of sight, at most one line is left (and the gap over the keys).
      const keys = r.lines.findIndex((l) => l.includes("j/k move"))
      if (down >= 0) expect(keys - down - 1).toBeLessThanOrEqual(1)
    }
  }
  expect(starts).toBeGreaterThan(0) // the case this is about came up
}, 30000) // 48 renders, as above

test("Home's selection stays on a row when rows go away (DEV-2384)", async () => {
  const made = busy(0, 3, 1)
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 80, height: 14 })
  await act(async () => void s.mockInput.pressKey("G"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  // Two are answered elsewhere: the list is one row and the project.
  await act(async () => {
    for (const id of ["201", "202"]) made.store.relabel(id, { waiting: undefined })
  })
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  await act(async () => void s.mockInput.pressKey("k"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("T0")
  s.renderer.destroy()
})

test("Home at 40 columns keeps the titles and drops the state text", async () => {
  const f = await frame(40, 16)
  console.log(f)
  expect(f).toMatch(/DEV-3 Message field/)
  expect(f).toMatch(/DEV-4 Empty states/)
  expect(f).not.toContain("your turn")
})
