// Parked work on the screen (DEV-17906): with pr.open=manual an approval parks the issue. Its card is
// at the top of Done (`⏸ parked · branch · 3d`), above a merged one (`◇ merged #14`) and one landed on
// main but not pushed (`● main (not pushed)`); it isn't a Needs-you row; the filter's state lists the
// parked ones across projects; its thread's line offers O, which opens its pull request.
import {
  expect,
  test,
} from "bun:test"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import {
  FakeStore,
  project,
} from "../fakes"
import {
  acting,
  ago,
  frame,
  HOUR,
  old,
} from "./screen"

const DAY = 24 * HOUR

// DEV-20 parked 3 days ago, DEV-21 parked an hour ago (in another project), DEV-22 whose PR #14 merged,
// DEV-23 landed on main and not pushed, DEV-24 landed and pushed, DEV-25 moved to Done by hand, DEV-26
// in Jacob's review (Needs you).
function parked() {
  const store = new FakeStore([
    project("1", "screen", { prs: "on", "pr.open": "manual" }, { text: "Board screen\nThe TUI" }),
    project("2", "lab", {}, { text: "Lab\nThe home lab" }),
    old("20", "Retry the fetch", { project: "screen", status: "review", parked: ago(3 * DAY), agent: "claude", branch: "issue-20" }),
    old("21", "Back up the mini", { project: "lab", status: "review", parked: ago(HOUR), agent: "claude", branch: "issue-21" }),
    old("22", "Board loads", { project: "screen", status: "done", pr: "14", "pr.state": "merged" }, { task: { state: "completed" } }),
    old("23", "Lab notes", { project: "lab", status: "done", landed: "main" }, { task: { state: "completed" } }),
    old("24", "Lab alerts", { project: "lab", status: "done", landed: "main", "landed.pushed": "yes" }, { task: { state: "completed" } }),
    old("25", "Old work", { project: "screen", status: "done" }, { task: { state: "completed" } }),
    old("26", "Empty states", { project: "screen", status: "review", review: "you", waiting: "you" }),
  ])
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

/** The Done column's cards, top to bottom, in the narrow grouped list. */
const doneCards = (f: string) => {
  const lines = f.split("\n")
  const at = lines.findIndex((l) => /✓ Done/.test(l))
  return lines.slice(at + 1).map((l) => /DEV-\d+/.exec(l)?.[0]).filter(Boolean)
}

test("a parked card says where its work is and for how long, at the top of Done, above merged ones", async () => {
  const wide = await frame(160, 30, ["b"], parked())
  console.log(wide)
  expect(wide).toMatch(/DEV-20 ⏸ parked · branch · 3d/)
  expect(wide).toMatch(/DEV-21 ⏸ parked · branch · 1h/)
  // A narrower card keeps the word and the age.
  const narrower = await frame(120, 30, ["b"], parked())
  expect(narrower).toMatch(/DEV-20 ⏸ parked 3d/)
  expect(wide).toMatch(/DEV-22 ◇ merged #14/)
  expect(wide).toMatch(/DEV-23 ● main \(not pushed\)/)
  // Pushed, or moved to Done by hand: nothing to say.
  expect(wide).toMatch(/DEV-24\s*$/m)
  expect(wide).toMatch(/DEV-25\s*$/m)
  // Not In Review, though its task is open.
  const list = await frame(60, 30, ["b"], parked())
  console.log(list)
  expect(doneCards(list)).toEqual(["DEV-21", "DEV-20", "DEV-25", "DEV-24", "DEV-23", "DEV-22"])
  expect(list).toMatch(/◑ In Review 1\s*\n.*DEV-26/)
  expect(list).toMatch(/DEV-23 Lab notes\s+● not pushed/)
})

test("a parked issue isn't a Needs-you row", async () => {
  const home = await frame(100, 24, [], parked())
  console.log(home)
  expect(home).toContain("DEV-26")
  expect(home).not.toContain("DEV-20")
  expect(home).not.toContain("DEV-21")
})

test("the filter's state lists every parked issue, across projects", async () => {
  // f, then h to the state (from team, left wraps round to the last field), j to parked.
  const f = await frame(120, 30, ["b", "f", "h", "j", "return"], parked())
  console.log(f)
  expect(f).toContain("state parked")
  expect(f).toContain("DEV-20")
  expect(f).toContain("DEV-21")
  for (const other of ["DEV-22", "DEV-23", "DEV-24", "DEV-25", "DEV-26"]) expect(f).not.toContain(other)
})

test("a parked issue's thread says so and offers O, which opens its pull request; a is refused", async () => {
  const thread = await frame(100, 24, ["b", "l", "l", "return"], parked())
  console.log(thread)
  expect(thread).toContain("In Review · lab · ⏸ parked 1h: approved, nothing pushed · O opens its pull request")
  expect(thread).toContain("O open PR · gd diff · i write · < > move · ? keys")
  const made = parked()
  const did: string[] = []
  made.actions.openPrs = (issues) => (did.push(...issues.map((i) => `openPr ${i.key}`)), issues.length)
  const s = await acting(made, 100, 24)
  const after = await s.press("b", "l", "l", "O")
  expect(did).toEqual(["openPr DEV-21"])
  expect(after).toContain("opening DEV-21's pull request")
  const refused = await s.press("a")
  expect(refused).toContain("DEV-21 is approved and parked: O opens its pull request")
})

// DEV-40 parked, the parent whose PR it is (its sub-issue DEV-41 done, landed on its branch); DEV-50 a
// parent with one sub-issue done and two parked.
function parents() {
  const store = new FakeStore([
    project("1", "screen", { prs: "on", "pr.open": "manual" }, { text: "Board screen\nThe TUI" }),
    old("40", "Parked parent", { project: "screen", status: "review", parked: ago(2 * DAY), agent: "claude", branch: "issue-40" }),
    old("41", "Its part", { project: "screen", parent: "40", status: "done" }, { task: { state: "completed" } }),
    old("50", "Half shipped", { project: "screen", status: "progress" }),
    old("51", "Done part", { project: "screen", parent: "50", status: "done" }, { task: { state: "completed" } }),
    old("52", "Parked part", { project: "screen", parent: "50", status: "review", parked: ago(HOUR), agent: "claude" }),
    old("53", "Parked too", { project: "screen", parent: "50", status: "review", parked: ago(HOUR), agent: "claude" }),
  ])
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("a parked parent says it's parked, nested and flat; a parent with parked sub-issues counts them apart and its thread lists them Parked; < moves a parked parent", async () => {
  const nested = await frame(160, 30, ["b"], parents())
  console.log(nested)
  expect(nested).toMatch(/DEV-40 ⏸ parked · branch · 2d/)
  expect(nested).not.toMatch(/DEV-40 1\/1/)
  expect(nested).toMatch(/DEV-50 1\/3 · 2 parked/)
  const flat = await frame(160, 30, ["b", "z", "i"], parents())
  console.log(flat)
  expect(flat).toMatch(/DEV-40 ⏸ parked · branch · 2d/)
  expect(flat).toMatch(/DEV-50 1\/3 · 2 parked/)
  // Its thread: what it is (In Progress, its work not all shipped), and its parked sub-issues as Parked.
  const thread = await frame(120, 30, ["b", "return"], parents())
  console.log(thread)
  expect(thread).toMatch(/^ In Progress · screen/m)
  expect(thread).toMatch(/DEV-51 Done part · Done/)
  expect(thread).toMatch(/DEV-52 Parked part · Parked/)
  expect(thread).toMatch(/DEV-53 Parked too · Parked/)
  // < on a parked parent: back to In Progress, as any parked issue (a move drops parked).
  const p = parents()
  const fifty = p.store.issue("50")
  expect(await p.actions.beforeMove(p.store.issue("40"), "progress", "/repo")).toBeNull()
  expect((await p.actions.beforeMove({ ...fifty, status: "todo" }, "done", "/repo") as { refused: string }).refused).toContain("has open sub-issues")
})
