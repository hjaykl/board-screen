// A card's key and mark at every width (DEV-10158): that both read whole, with a space between them and
// the title. A new kind of mark goes in everyMark.
import {
  expect,
  test,
} from "bun:test"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import type { Config } from "../../src/config"
import {
  FakeStore,
  message,
  project,
} from "../fakes"
import {
  ago,
  config,
  frame,
  HOUR,
  old,
} from "./screen"

// DEV-1253: the board's numbers passed 999, then 9999. DEV-10221 waits on DEV-1103; DEV-10219 is in
// Jacob's review, approved by claude.
function longKeys() {
  const store = new FakeStore([
    project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
    old("1103", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
    old("10219", "Add a sq function", { project: "screen", status: "review", review: "you" }),
    old("10221", "Document sq in the README", { project: "screen", status: "todo" }, { task: { needs: ["1103"] } }),
    message("40", "10219", "sq squares a number", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
    message("41", "10219", "**Approved** (review 1)", { author: "claude", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
  ])
  store.open("1103")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("home's keys keep a space before the title at four and five digits, and the titles line up (DEV-1253)", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 24, [], longKeys())
    console.log(f)
    expect(f).toMatch(/● DEV-1103  Message/)
    expect(f).toMatch(/● DEV-10219 Add a sq/)
    // A review's summary starts under its title.
    const lines = f.split("\n")
    expect(lines.find((l) => l.includes("sq squares"))!.indexOf("sq squares")).toBe(lines.find((l) => l.includes("DEV-10219"))!.indexOf("Add a sq"))
  }
})

test("a card's key keeps a space before its mark (DEV-1253)", async () => {
  const f = await frame(80, 24, ["b"], longKeys())
  console.log(f)
  expect(f).toMatch(/DEV-1103 ● you/)
  expect(f).toMatch(/DEV-10219 ● you\s*$/m)
  expect(f).toMatch(/DEV-10221 ⊘ 1103/)
})

test("the grouped list, the relation lines and the blocker picker keep a space after a long key (DEV-1253)", async () => {
  const list = await frame(60, 24, ["b"], longKeys())
  console.log(list)
  expect(list).toMatch(/DEV-1103  Message/)
  expect(list).toMatch(/DEV-10221 Document/)
  const thread = await frame(80, 24, ["b", "l", "return"], longKeys())
  console.log(thread)
  expect(thread).toMatch(/Blocks\s+DEV-10221 Document sq in the README · Todo/)
  const picker = await frame(80, 24, ["b", "return", "B"], longKeys())
  console.log(picker)
  expect(picker).toMatch(/⊘ DEV-1103  Message/)
  expect(picker).toMatch(/DEV-10219 Add a sq/)
})

// One issue per kind of mark, with four-digit keys, one issue of another team's (OPS-1201) that
// DEV-1101 waits on, and a parent (DEV-1117) whose sub-issues have the longest short forms: with
// four- and five-digit keys (most of the real board's), and one level deeper.
const OPS = { channel: "ops", key: "OPS", name: "Ops" }
const twoTeams: Config = { ...config, teams: [...config.teams, OPS] }
function everyMark(msg = "Do you want to allow this very long command to run in this folder?") {
  const at = ago(5 * 60e3)
  const ids = ["1099", "1100", "1101", "1103", "1107", "1109", "1115", "1116", "1105", "1111", "1112", "1113", "1114", "1404", "1201", "1117", "1118", "1119", "1120", "11180", "11200", "1123", "1121", "1122", "12011", "12172", "21122"]
  const store = new FakeStore(
    [
      project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
      old("1099", "Blocked by two", { project: "screen", status: "todo" }, { task: { needs: ["1100", "1103"] } }),
      old("1100", "Blocked by one", { project: "screen", status: "todo" }, { task: { needs: ["1103"] } }),
      old("1101", "Blocked by ops", { project: "screen", status: "todo" }, { task: { needs: ["1201"] } }),
      old("1201", "Open the port", { status: "todo" }, { channel: "ops" }),
      old("1103", "Stuck at a prompt", { project: "screen", status: "progress", agent: "claude", stuck: "blocked", "stuck.at": at, "stuck.msg": msg }),
      old("1107", "No hand-off yet", { project: "screen", status: "progress", agent: "claude", stuck: "stopped", "stuck.at": at }),
      old("1109", "Its tab closed", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:closed" }),
      old("1115", "Its tab is gone", { project: "screen", status: "progress", agent: "claude", stuck: "gone", "stuck.at": at }),
      old("1116", "Works too long", { project: "screen", status: "progress", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("1105", "Waits for your review", { project: "screen", status: "review", review: "you", waiting: "you" }),
      old("1111", "Merging now", { project: "screen", status: "review", review: "you", merge: "true" }),
      old("1112", "Reviewer has it", { project: "screen", status: "review", review: "agent" }),
      old("1113", "Waits to land", { project: "screen", status: "review", review: "handoff" }),
      old("1114", "Reviewer asks", { project: "screen", status: "review", review: "agent", "review.block": "block:rev", "review.at": at }),
      // A parent whose sub-issues carry the longest short forms: unfolded, each loses its indent and
      // status icon's cells (DEV-11729).
      old("1117", "Parent of three", { project: "screen", status: "progress" }),
      old("1118", "Sub blocked by ops", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["1201"] } }),
      old("1119", "Sub works long", { project: "screen", status: "progress", parent: "1117", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("1120", "Sub reviewer asks", { project: "screen", status: "review", parent: "1117", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("11180", "Five-digit blocked", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["1201"] } }),
      old("11200", "Five-digit reviewer", { project: "screen", status: "review", parent: "1117", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1123", "Middle step", { project: "screen", status: "progress", parent: "1117" }),
      old("1121", "Deeper works long", { project: "screen", status: "progress", parent: "1123", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("12011", "Open the other port", { status: "backlog" }, { channel: "ops" }), // off the Board tab: its key would widen a column
      old("12172", "Five-digit ops blocked", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["12011"] } }),
      old("21122", "Deeper five-digit", { project: "screen", status: "review", parent: "1123", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1122", "Deeper reviewer", { project: "screen", status: "review", parent: "1123", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1404", "Left something behind", { project: "screen", status: "done", agent: "claude", leftover: "its worktree has uncommitted changes", "leftover.at": at }, { task: { state: "completed" } }),
      message("40", "1105", "Done", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
      message("41", "1105", "**Approved** (review 1)", { author: "pi", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
    ],
    { teams: twoTeams.teams },
  )
  store.open(...ids)
  const watcher = new Watcher(store)
  watcher.see([{ block_id: "block:rev", session_id: "s", agent: "claude", state: "blocked", msg }]) // the reviewer's pane, at a prompt
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("at 80 columns every card's mark reads whole: its short form, one mark, the key's prefix cut before the mark (DEV-10158)", async () => {
  const f = await frame(80, 40, ["b"], everyMark(), twoTeams)
  console.log(f)
  expect(f).toMatch(/DEV-1099 ⊘ 2/)
  expect(f).toMatch(/DEV-1100 ⊘ 1103/)
  expect(f).toMatch(/ 1101 ⊘ OPS-1201/) // another team's key keeps its prefix, not ⊘ 1201 (DEV-11345)
  expect(f).toMatch(/ 1116 ⚠ working/) // the word, not a bare 75m (DEV-11345)
  expect(f).toMatch(/DEV-1115 ✕ gone/)
  expect(f).toMatch(/ 1114 ⚠ reviewer/)
  expect(f).toMatch(/DEV-1103 ⚠ prompt/)
  expect(f).toMatch(/DEV-1107 ⚠ idle/)
  expect(f).toMatch(/ 1109 ✕ stopped/) // no room for DEV-1109 and the mark: the prefix goes
  expect(f).toMatch(/DEV-1105 ● you\s/) // the reviewer's verdict is on Home and in the thread
  expect(f).toMatch(/DEV-1111 . merge\b/)
  expect(f).toMatch(/DEV-1112 ◇ review\b/)
  expect(f).toMatch(/DEV-1113 ◌ merge\b/)
  expect(f).toMatch(/ 1404 ⚠ cleanup/)
  // Titles may be cut, but no second line is.
  const lines = f.split("\n")
  for (const [k, l] of lines.entries()) if (/\d{4} /.test(l)) expect(l, lines[k - 1]).not.toContain("…")
  // An unfolded sub-issue's card is narrower by its indent and status icon: the icon goes before
  // its mark is cut, then the column hangs its sub-issues one cell a level, not two (DEV-11729).
  const subs = await frame(80, 60, ["b", "z", "R"], everyMark(), twoTeams)
  console.log(subs)
  expect(subs).toMatch(/ 1118 ⊘ OPS-1201/)
  expect(subs).toMatch(/ 1119 ⚠ working/)
  expect(subs).toMatch(/ 1120 ⚠ reviewer/)
  expect(subs).toMatch(/ 11180 ⊘ OPS-1201/)
  expect(subs).toMatch(/ 11200 ⚠ reviewer/)
  expect(subs).toMatch(/ 1121 ⚠ working/) // a sub-issue's sub-issue
  expect(subs).toMatch(/ 1122 ⚠ reviewer/)
  // Past that, the mark is its sign alone, whole: never ⊘ OPS-120… (DEV-11729 review).
  expect(subs).toMatch(/ 12172 ⊘ +\n/) // ⊘ OPS-12011 needs 17 cells: a sub-issue has 16
  expect(subs).toMatch(/ 21122 ⚠ +\n/)
  const at = (title: string) => subs.split("\n").find((l) => l.includes(title))!.search(/\S/)
  expect(at("Sub blocked")).toBe(at("Parent of") + 1) // one cell a level
  expect(at("Deeper works")).toBe(at("Parent of") + 2)
  // With room, two cells a level and the icons stay.
  const roomy = await frame(120, 60, ["b", "z", "R"], everyMark(), twoTeams)
  const atR = (title: string) => roomy.split("\n").find((l) => l.includes(title))!.search(/\S/)
  expect(atR("Sub blocked")).toBe(atR("Parent of") + 2)
  expect(atR("Deeper works")).toBe(atR("Parent of") + 4)
  expect(roomy).toMatch(/○ DEV-11180 ⊘ OPS-1201/)
  expect(roomy).toMatch(/○ DEV-12172 ⊘ OPS-12011/)
  expect(roomy).toMatch(/◑ DEV-21122 ⚠ reviewer/)
  expect(roomy).toMatch(/◑ DEV-1122 +⚠ reviewer/) // padded to the column's widest key
  const subLines = subs.split("\n")
  for (const [k, l] of subLines.entries()) if (/\d{4} /.test(l)) expect(l, subLines[k - 1]).not.toContain("…")
  // With room, a card says it all.
  const wide = await frame(200, 40, ["b"], everyMark("trust this folder"), twoTeams)
  console.log(wide)
  expect(wide).toMatch(/DEV-1100 ⊘ DEV-1103/)
  expect(wide).toMatch(/DEV-1101 ⊘ OPS-1201/)
  expect(wide).toMatch(/DEV-1116 ⚠ working 75m/)
  expect(wide).toMatch(/DEV-1115 ✕ tab gone/)
  expect(wide).toMatch(/DEV-1114 ⚠ reviewer: trust this folder/)
  expect(wide).toMatch(/DEV-1103 ⚠ trust this folder/)
  expect(wide).toMatch(/DEV-1105 ● you\s/)
  expect(wide).toMatch(/DEV-1113 ◌ to merge/)
  expect(wide).toMatch(/DEV-1404 ⚠ not cleared up/)
})

test("in the narrow list a long mark keeps to its share: the key and the title keep theirs (DEV-10158)", async () => {
  const f = await frame(60, 20, ["b"], everyMark(), twoTeams)
  console.log(f)
  const row = f.split("\n").find((l) => l.includes("Stuck at a prompt"))!
  expect(row).toMatch(/^\s+DEV-1103 Stuck at a prompt\s+⚠ prompt\s*$/)
  for (const l of f.split("\n")) expect(Bun.stringWidth(l.trimEnd())).toBeLessThanOrEqual(60)
})
