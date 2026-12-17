// Next on Home (DEV-1095): the suggestions Jacob could act on, at most three, between Needs you and
// Your to-dos; y does one, x drops it, enter opens it; a canceled need's is a Needs-you row; and where
// things stand when there is room, so the block never goes blank. The rule for that line is
// test/stand.test.ts's, what Next picks test/next.test.ts's.
import {
  expect,
  test,
} from "bun:test"
import {
  type Labels,
  task,
} from "../fakes"
import {
  lineOf,
  parsePart,
  suggestionLabels,
} from "../../src/suggestions"
import {
  acting,
  ago,
  filled,
  frame,
  HOUR,
  old,
  typed,
} from "./screen"

/** A suggestion on the board, the keeper's unless `by` says (one of the runner's own must be one its
 *  counted rules would file, DEV-14023, or it is withdrawn): its parts as their labels hold them (`move 2 todo claude`),
 *  its first line written from them. */
function sug(id: string, parts: string[], o: { by?: "runner" | "keeper" | "lead"; why?: string; age?: number } = {}) {
  const ps = parts.map(parsePart)
  const labels = suggestionLabels(ps, { by: o.by ?? "keeper", project: "screen", together: false }) as Labels
  return task(id, labels, { text: `${lineOf(ps, (x) => `DEV-${x}`)}\n\n${o.why ?? "Because it's next."}`, createdAt: ago(o.age ?? HOUR) })
}

/** filled() (DEV-3 and DEV-4 in Needs you, DEV-2 in Todo with nobody on it, DEV-6 in Backlog), with more on the board. */
function made(...more: ReturnType<typeof task>[]) {
  const m = filled()
  m.store.put(...more)
  return m
}

/** Lines of a frame from the one that has `from` on, `n` of them. */
const linesFrom = (f: string, from: string, n: number) => {
  const all = f.split("\n")
  const at = all.findIndex((l) => l.includes(from))
  return all.slice(at, at + n).map((l) => l.trimEnd())
}

const ASSIGN = () => sug("50", ["assign 2 claude"], { by: "runner", why: "It's in Todo and nobody is on it." })
const CANCEL = () => sug("51", ["cancel 6 DEV-2 covers it"], { age: 9 * HOUR })

// ---- where things stand, with no suggestions

test("Next is never blank: 1, something in Todo waits on work in flight", async () => {
  const m = made(old("7", "Board loads faster", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:7" }))
  m.store.relabel("2", { agent: "claude" })
  m.store.put({ ...m.store.root("2"), task: { ...m.store.root("2").task!, needs: ["7"], state: "waiting" } })
  for (const [w, h] of [[80, 24], [120, 24]]) {
    const f = await frame(w, h, [], m)
    console.log(f)
    expect(linesFrom(f, "Next", 2)).toEqual([" Next", "   Wait for DEV-7 to land, then DEV-2 starts"])
  }
  // With nobody on DEV-2, he starts it.
  m.store.relabel("2", { agent: undefined })
  expect(await frame(80, 24, [], m)).toContain("Wait for DEV-7 to land, then start DEV-2")
})

test("Next is never blank: 2, what it waits on is in Needs you above", async () => {
  const m = made()
  m.store.relabel("2", { agent: "claude" })
  m.store.put({ ...m.store.root("2"), task: { ...m.store.root("2").task!, needs: ["4"], state: "waiting" } })
  const f = await frame(80, 24, [], m)
  console.log(f)
  expect(f).toContain("DEV-4 waits on you above; once it lands, DEV-2 starts")
})

test("Next is never blank: 3, ready but no room", async () => {
  const m = made(old("7", "Board loads faster", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:7" }))
  m.store.relabel("1", { agents: "1" })
  m.store.relabel("2", { agent: "claude" })
  const f = await frame(80, 24, [], m)
  console.log(f)
  expect(f).toContain("Wait for room (1 of 1 agents at work), then DEV-2 starts")
})

test("Next is never blank: 4, nothing running, nothing ready, a backlog", async () => {
  const m = made()
  m.store.relabel("2", { status: "backlog" })
  const f = await frame(80, 24, [], m)
  console.log(f)
  expect(linesFrom(f, "Next", 2)).toEqual([" Next", "   Nothing is running: room for 3, 2 in Backlog · L asks the lead"])
})

test("Next is never blank: 5, anything else, with the agents at work", async () => {
  expect(linesFrom(await frame(80, 24, [], made()), "Next", 2)).toEqual([" Next", "   No suggested actions right now"])
  const m = made()
  m.store.relabel("3", { "rex.block": "block:3" })
  expect(await frame(120, 24, [], m)).toContain("No suggested actions right now · 1 agent at work")
})

// ---- suggestions

test("a suggestion is two lines, as a review's row is: what it does, who and its age; then why, dim; a waiting line under it", async () => {
  const m = made(ASSIGN(), old("7", "Board loads faster", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:7" }), old("8", "Faster still", { project: "screen", status: "todo", agent: "claude" }))
  m.store.put({ ...m.store.root("8"), task: { ...m.store.root("8").task!, needs: ["7"], state: "waiting" } })
  const f = await frame(80, 24, [], m)
  console.log(f)
  expect(linesFrom(f, " Next", 4)).toEqual([
    " Next",
    "  ◇ Assign DEV-2 Write the README to claude                  runner  1h",
    "      It's in Todo and nobody is on it.",
    "   Wait for DEV-7 to land, then DEV-8 starts",
  ])
  // Its age lines up with Needs you's.
  const lines = f.split("\n")
  const col = (s: string) => lines.find((l) => l.includes(s))!.lastIndexOf("1h")
  expect(col("Assign DEV-2")).toBe(col("DEV-3"))
  const wide = await frame(120, 24, [], m)
  console.log(wide)
  expect(wide).toMatch(/◇ Assign DEV-2 Write the README to claude +runner {2}1h/)
  // On its row, its own bottom line.
  expect(await frame(80, 24, ["j", "j"], m)).toContain("j/k move · y do it · x drop · enter open · ? keys")
})

test("more than three: the runner's, the lead's, the keeper's, oldest first in each, and 3 of 4; no waiting line", async () => {
  const m = made(
    sug("53", ["milestone 2 none"], { by: "keeper", age: 2 * HOUR }),
    sug("51", ["cancel 6"], { by: "keeper", age: 5 * HOUR }),
    sug("52", ["assign 6 claude"], { by: "lead" }),
    ASSIGN(),
  )
  const f = await frame(80, 30, [], m)
  console.log(f)
  expect(f).toContain(" Next  3 of 4")
  const order = ["Assign DEV-2", "Assign DEV-6", "Cancel DEV-6"].map((x) => f.indexOf(x))
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(f).not.toContain("Take DEV-2 out of its milestone")
  expect(f).not.toContain("No suggested actions")
})

/** Eight issues in Backlog, DEV-20 to DEV-27, and a suggestion to assign each to claude. */
function eight() {
  const issues = Array.from({ length: 8 }, (_, k) => old(String(20 + k), `Part ${k + 1} of the plan`, { project: "screen", status: "backlog" }))
  return made(...issues, sug("50", issues.map((i) => `assign ${i.id} claude`), { by: "lead", why: "They touch different code, and there is room." }))
}

test("a row of several changes names every issue, on a second line when it must; enter opens a line a part", async () => {
  const closed = await frame(80, 24, [], eight())
  console.log(closed)
  expect(linesFrom(closed, "◇", 3)).toEqual([
    "  ◇ Assign DEV-20, DEV-21, DEV-22, DEV-23, DEV-24, DEV-25,     lead  1h",
    "    DEV-26 and DEV-27 to claude",
    "      They touch different code, and there is room.",
  ])
  expect(closed).not.toMatch(/and \d+ more/)
  const wide = await frame(120, 24, [], eight())
  expect(wide).toMatch(/◇ Assign DEV-20, DEV-21, DEV-22, DEV-23, DEV-24, DEV-25, DEV-26 and DEV-27 to claude +lead {2}1h/)
  const open = await frame(80, 30, ["j", "j", "return"], eight())
  console.log(open)
  const parts = linesFrom(open, "◇", 11).slice(3)
  expect(parts).toHaveLength(8)
  parts.forEach((l, k) => expect(l).toMatch(new RegExp(`^ {6}DEV-${20 + k} {2}Part ${k + 1} of the plan +assign it to claude$`)))
  // j onto a part, enter opens its issue; esc closes it again.
  expect(await frame(80, 30, ["j", "j", "return", "j", "j", "return"], eight())).toMatch(/^ DEV-21 {2}Part 2 of the plan/)
  expect(await frame(80, 30, ["j", "j", "return", "escape"], eight())).not.toContain("Part 1 of the plan")
  // y on a part still means all of it.
  const all = eight()
  await typed(80, 30, ["j", "j", "return", "j", "j", "y", "settle"], all)
  expect(all.store.issues().filter((i) => i.agent === "claude").map((i) => i.key)).toEqual(["DEV-3", "DEV-20", "DEV-21", "DEV-22", "DEV-23", "DEV-24", "DEV-25", "DEV-26", "DEV-27"])
})

test("a part that would be left out says why, opened; after y the bottom line names it", async () => {
  const m = made(old("7", "Two issues", { project: "screen", status: "backlog" }), sug("50", ["assign 7 claude", "cancel 5"]))
  const open = await frame(80, 24, ["j", "j", "return"], m)
  console.log(open)
  expect(open).toMatch(/DEV-5 {2}Board loads {2}cancel it · left out: DEV-5 is Done: there's nothi…/)
  const wide = await frame(120, 24, ["j", "j", "return"], m)
  expect(wide).toContain("cancel it · left out: DEV-5 is Done: there's nothing to cancel")
  const after = await typed(120, 24, ["j", "j", "y", "settle"], m)
  console.log(after)
  // On two lines rather than cut, so what was left out is said whole.
  const bottom = after.trimEnd().split("\n").slice(-2).map((l) => l.trim()).join(" ")
  expect(bottom).toBe("› DEV-50: DEV-7: claude is assigned; it starts once DEV-7 is in Todo · left out: cancel DEV-5 (DEV-5 is Done: there's nothing to cancel)")
  expect(m.store.suggestion("50")).toMatchObject({ ended: "accepted" })
})

test("a suggestion to drop a canceled need is a Needs-you row, counted in the header, with y and x", async () => {
  const m = made(old("9", "The old plan", { project: "screen", status: "canceled" }, { task: { state: "canceled" } }), sug("50", ["needs 2 -9"], { by: "runner" }))
  m.store.put({ ...m.store.root("2"), task: { ...m.store.root("2").task!, needs: ["9"], state: "waiting" } })
  const f = await frame(80, 24, [], m)
  console.log(f)
  expect(f).toContain("● 3 need you")
  expect(f).toMatch(/● DEV-2 Write the README +waits on canceled DEV-9 · y drop it +1h/)
  expect(await frame(120, 24, [], m)).toMatch(/● DEV-2 Write the README +waits on canceled DEV-9 · y drop it +1h/)
  expect(linesFrom(f, " Next", 2)[1]).toBe("   Nothing is running: room for 3, 1 in Backlog · L asks the lead") // it isn't in Next too
  expect(await frame(80, 24, ["j", "j"], m)).toContain("j/k move · y do it · x drop · enter open · ? keys")
  // enter opens the issue; y drops the need.
  expect(await frame(80, 24, ["j", "j", "return"], m)).toMatch(/^ DEV-2 {2}Write the README/)
  const after = await typed(120, 24, ["j", "j", "y", "settle"], m)
  console.log(after)
  expect(m.store.board.wrote("needs")).toEqual([{ id: "2", needs: [] }])
  expect(after).toContain("› DEV-50: stop DEV-2 waiting on DEV-9")
  expect(after).toContain("● 2 need you")
})

test("y does it at once, says it in A's words, and the next one comes up selected", async () => {
  const m = made(ASSIGN(), CANCEL())
  const f = await typed(80, 24, ["j", "j", "y", "settle"], m)
  console.log(f)
  expect(m.store.find("2")?.agent).toBe("claude")
  expect(f).toContain("› DEV-50: DEV-2: claude starts now")
  expect(f).not.toContain("Assign DEV-2")
  expect(f).toMatch(/▌◇ Cancel DEV-6/)
})

test("y asks first where its key asks: a move to Done of an issue that still waits on another", async () => {
  const m = made(old("7", "Reviewed", { project: "screen", status: "review", review: "agent" }), sug("50", ["move 7 done"], { why: "It's finished." }))
  m.store.put({ ...m.store.root("7"), task: { ...m.store.root("7").task!, needs: ["6"], state: "waiting" } })
  const asks = await typed(120, 24, ["j", "j", "y", "settle"], m)
  console.log(asks)
  expect(asks).toMatch(/\? DEV-7 still waits on DEV-6.*y yes · any other key no/)
  expect(m.store.find("7")?.status).toBe("review")
  const no = await typed(120, 24, ["j", "j", "y", "settle", "n", "settle"], m)
  expect(no).toContain("Move DEV-7")
  const yes = await typed(120, 24, ["j", "j", "y", "settle", "y", "settle"], m)
  console.log(yes)
  expect(m.store.find("7")?.status).toBe("done")
  expect(yes).toContain("› DEV-50: move DEV-7 to Done")
})

test("x drops it, and the next one comes up selected", async () => {
  const m = made(ASSIGN(), CANCEL())
  const f = await typed(120, 24, ["j", "j", "x", "settle"], m)
  console.log(f)
  expect(m.store.suggestion("50")).toMatchObject({ ended: "dropped" })
  expect(f).toContain("› dropped DEV-50: Assign DEV-2 to claude. It isn't suggested again for 7 days")
  expect(f).toMatch(/▌◇ Cancel DEV-6/)
  expect(m.store.find("2")?.agent).toBeNull()
})

test("a refusal from the board is said, and the suggestion stays", async () => {
  const m = made(ASSIGN())
  m.store.board.refuse("label", "the board is read-only")
  const f = await typed(120, 24, ["j", "j", "y", "settle"], m)
  console.log(f)
  expect(f).toMatch(/✕ DEV-50 not done: assign DEV-2 to claude \(.*the board is read-only.*\)/)
  expect(f).toContain("◇ Assign DEV-2")
  expect(m.store.suggestion("50")).toMatchObject({ ended: null })
})

test("enter on a new issue's suggestion says why, as there is no issue to open", async () => {
  const m = made(sug("50", ["new Retry the push"], { why: "Pushes failed twice this week." }))
  expect(await frame(80, 24, ["j", "j", "return"], m)).toContain("› Pushes failed twice this week.")
})

test("the selection stays on its suggestion when one above goes", async () => {
  const s = await acting(made(ASSIGN(), CANCEL()), 120)
  expect(await s.press("j", "j", "j")).toMatch(/▌◇ Cancel DEV-6/)
  // DEV-50 goes (accepted with issue accept): the selection is still on DEV-51.
  expect(await s.relabel("50", { ended: "accepted", "ended.at": ago(0) })).toMatch(/▌◇ Cancel DEV-6/)
  s.end()
})

test("Home with a full Needs you still scrolls to Next and past it", async () => {
  const many = Array.from({ length: 10 }, (_, k) => old(String(30 + k), `Waiting issue ${k + 1}`, { project: "screen", status: "review", review: "you", waiting: "you" }))
  const m = made(...many, ASSIGN(), CANCEL())
  const top = await frame(80, 24, [], m)
  console.log(top)
  expect(top).toContain("↓")
  const down = await frame(80, 24, Array(12).fill("j"), m)
  console.log(down)
  expect(down).toMatch(/^ Home/)
  expect(down.split("\n")[2]).toMatch(/^ Needs you {2}↑ \d+ more/)
  expect(down).toMatch(/▌◇ Assign DEV-2[^]*↓ 2 more/)
  const past = await frame(80, 24, Array(14).fill("j"), m)
  console.log(past)
  expect(past).toMatch(/▌Board screen/)
})

test("esc on a part's line closes it with the selection on its suggestion, so y does that one, not the next", async () => {
  const two = () => made(old("7", "Two issues", { project: "screen", status: "backlog" }), sug("50", ["assign 7 claude", "assign 6 claude"]), sug("51", ["cancel 6"], { age: HOUR / 2 }))
  for (const parts of [1, 2]) {
    const m = two()
    const f = await typed(120, 24, ["j", "j", "return", ...Array(parts).fill("j"), "escape", "y", "settle"], m)
    console.log(f)
    expect(m.store.find("7")?.agent).toBe("claude")
    expect(m.store.find("6")?.status).toBe("backlog") // DEV-51's cancel wasn't made
    expect(m.store.suggestion("51")).toMatchObject({ ended: null })
  }
})

test("where things stand counts an issue in Needs you for a canceled need as his move", async () => {
  const m = made(old("9", "The old plan", { project: "screen", status: "canceled" }, { task: { state: "canceled" } }), old("8", "After the README", { project: "screen", status: "todo", agent: "claude" }), sug("50", ["needs 2 -9"], { by: "runner" }))
  m.store.relabel("2", { agent: "claude" })
  m.store.put({ ...m.store.root("2"), task: { ...m.store.root("2").task!, needs: ["9"], state: "waiting" } }, { ...m.store.root("8"), task: { ...m.store.root("8").task!, needs: ["2"], state: "waiting" } })
  const f = await frame(120, 24, [], m)
  console.log(f)
  expect(f).toContain("DEV-2 waits on you above; once it lands, DEV-8 starts")
  expect(f).not.toContain("Wait for DEV-2 to land")
})

test("a row of eight cancels with five-digit keys names every issue at 80 columns, on as many lines as it takes", async () => {
  const ids = Array.from({ length: 8 }, (_, k) => String(16990 + k))
  const m = made(...ids.map((id) => old(id, `Old idea ${id}`, { project: "screen", status: "backlog" })), sug("60", ids.map((id) => `cancel ${id} overtaken by the plan`)))
  const f = await frame(80, 30, [], m)
  console.log(f)
  const row = linesFrom(f, "◇", 4).join(" ")
  for (const id of ids) expect(row).toContain(`DEV-${id}`)
  expect(row).not.toMatch(/DEV-1…|and \d+ more/)
})

test("after y starts several under a limit of one, the bottom line says only the first starts now", async () => {
  const m = made(...["20", "21", "22"].map((id, k) => old(id, `Part ${k + 1}`, { project: "screen", status: "todo" }, { createdAt: ago(3 * HOUR - k * 60e3) })), sug("50", ["assign 20 claude", "assign 21 claude", "assign 22 claude"], { by: "lead" }))
  m.store.relabel("1", { agents: "1" })
  const f = await typed(120, 24, ["j", "j", "y", "settle"], m)
  console.log(f)
  const bottom = f.trimEnd().split("\n").slice(-2).map((l) => l.trim()).join(" ")
  expect(bottom).toContain("DEV-20: claude starts now; DEV-21: claude starts when one of screen's 1 agents finishes; DEV-22: claude starts when one of screen's 1 agents finishes")
})

test("where things stand doesn't promise the place a waiting review will take", async () => {
  const m = made(
    old("7", "Being reviewed", { project: "screen", status: "review", review: "agent", "review.block": "block:r" }),
    old("8", "Waiting for its reviewer", { project: "screen", status: "review", review: "agent", "review.due": ago(HOUR) }),
  )
  m.store.relabel("1", { agents: "1" })
  m.store.relabel("2", { agent: "claude" })
  m.store.put({ ...m.store.root("2"), task: { ...m.store.root("2").task!, needs: ["7"], state: "waiting" } })
  const f = await frame(120, 24, [], m)
  console.log(f)
  expect(f).toContain("Wait for DEV-7 to land, then DEV-2 starts once there is room")
})

test("a new issue's title too long for two lines goes on, never cut, with no blank line", async () => {
  const title = "Retry the push when the remote refuses it for a reason that goes away, such as a lock held by another push or a hook that timed out"
  const m = made(sug("50", [`new ${title}`], { why: "Pushes failed twice this week." }))
  const f = await frame(80, 24, [], m)
  console.log(f)
  const row = linesFrom(f, "◇", 4)
  expect(row.join(" ").replace(/ +/g, " ")).toContain("timed out\" in Backlog")
  expect(row.slice(0, 3).every((l) => l.trim())).toBe(true)
  expect(row.join(" ")).not.toContain("…")
  expect(f).toContain("Pushes failed twice this week.")
})
