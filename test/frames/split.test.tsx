// The split (s): the board and a thread sharing the screen, and what each keeps when the terminal is
// small or the thread has much to show.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { message } from "../fakes"
import {
  ago,
  config,
  filled,
  frame,
  HOUR,
  old,
} from "./screen"

test("the split needs 12 rows of body: below, s says so and the board stays whole; the thread's rule names its issue", async () => {
  const small = await frame(80, 12, ["b", "l", "s"])
  console.log(small)
  expect(small).toContain("✕ the split needs 12 rows for the board and the thread; this view has 9")
  expect(small).toContain("◐ In Progress")
  expect(small).not.toContain("Message claude…")
  const split = await frame(80, 16, ["b", "l", "s"])
  console.log(split)
  expect(split).toMatch(/─ DEV-3 {2}Message field keeps history ─+/)
  expect(split).toContain("◐ In Progress")
  expect(split).toMatch(/\n h\/j\/k\/l move · enter open/) // the hint line is its own
})

test("a draft in the split's thread survives the terminal getting too short for both panes, and back", async () => {
  const { store, watcher, actions } = filled()
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} />, { width: 80, height: 20 })
  const step = async (f: () => unknown) => {
    await act(async () => void (await f()))
    await s.renderOnce()
  }
  for (const k of ["b", "l", "s", "tab", "i"]) await step(() => (k === "tab" ? s.mockInput.pressTab() : s.mockInput.pressKey(k)))
  await step(() => s.mockInput.typeText("my long draft"))
  await step(() => s.resize(80, 14))
  const small = s.captureCharFrame()
  console.log(small)
  expect(small).toContain("my long draft") // the thread has the keys, so it has the body
  await step(() => s.resize(80, 20))
  const back = s.captureCharFrame()
  s.renderer.destroy()
  expect(back).toContain("my long draft")
  expect(back).toContain("◐ In Progress")
})

test("the split counts the rows its body has: in a project, with search or the filter picker open, the board keeps its heads", async () => {
  // At 80×16 a project's head leaves 10 rows: too few, so s says so.
  expect(await frame(80, 16, ["j", "j", "return", "l", "s"])).toContain("✕ the split needs 12 rows for the board and the thread; this view has 10")
  for (const keys of [["/"], ["f"], []]) {
    const f = await frame(80, 20, ["j", "j", "return", "l", "s", ...keys])
    console.log(f)
    // Either both panes whole, or the board alone with the rule saying where the thread is.
    expect(f).toMatch(/○ Todo.*◐ In Progress.*◑ In Review.*✓ Done/)
    expect(f).toContain("─ DEV-3  Message field keeps history")
    if (!f.includes("tab shows its thread")) expect(f).toMatch(/In Progress · screen[\s\S]*Message claude…  \(i\)\s*\n ▌\s*\n ▌/)
  }
})

test("the split's thread keeps a message and its field whatever its relation lines: a window around r's, then +N more (DEV-12262)", async () => {
  const subs = (n: number) => {
    const made = filled()
    for (let k = 0; k < n; k++) made.store.put(old(String(60 + k), `Step ${k + 1}`, { parent: "3", status: "todo" }))
    made.store.put(message("70", "3", "a reply from the agent", { author: "claude" }, { createdAt: ago(HOUR) }))
    return made
  }
  // Folded, a long group takes three lines however long it is (DEV-15345).
  for (const n of [4, 7, 10]) {
    const f = await frame(80, 24, ["b", "l", "s"], subs(n))
    console.log(f)
    expect(f).toContain("─ DEV-3  Message field keeps history")
    expect(f).toContain("a reply from the agent")
    expect(f).toMatch(/Message claude…  \(i\)\s*\n ▌\s*\n ▌\s*\n ▌/) // the field's 4 lines
    expect(f).toMatch(new RegExp(`Sub-issues ${n}\\s+DEV-60 Step 1 · Todo\\s*\\n\\s+DEV-61 Step 2 · Todo\\s*\\n\\s+\\+${n - 2} more · all Todo`))
  }
  // Opened (za), 10 lines don't fit 80×20's thread, whose board is one line: 7 do, and r walks past
  // the window, the highlighted line always shown.
  const opened = ["b", "l", "s", "tab", "z", "a"]
  const window = await frame(80, 20, opened, subs(10))
  console.log(window)
  expect(window).toMatch(/DEV-65 Step 6 · Todo\s*\n {18}\+4 more · r goes through them/)
  expect(window).toContain("a reply from the agent")
  const far = await frame(80, 20, [...opened, ...Array(10).fill("r")], subs(10))
  console.log(far)
  expect(far).toMatch(/▌\s+DEV-69\s+Step 10/)
  expect(far).not.toMatch(/DEV-60/)
  expect(far).toMatch(/● your turn\s*\n\s+Sub-issues 10\s+DEV-64 Step 5/) // the window's top line says its group (review 2)
  expect(far).toContain("a reply from the agent")
})

test("at the split's fewest rows the board keeps its column heads and a card (DEV-12262)", async () => {
  const f = await frame(80, 15, ["b", "l", "s"]) // 12 rows of body: the board has 3
  console.log(f)
  expect(f).toMatch(/○ Todo.*◐ In Progress.*◑ In Review.*✓ Done[^\n]*\n\s+Write the README/)
  expect(f).toContain("Message claude…  (i)")
})

test("the split's board keeps a long column's head, its ↑ and ↓ and its cards in line, however many rows the thread's relations take (DEV-12262 review 1)", async () => {
  const long = (n: number) => {
    const made = filled()
    for (let k = 0; k < 4; k++) made.store.put(old(String(80 + k), `Todo ${k + 1}`, { project: "screen", status: "todo" }))
    // What it waits on: Blocked by never folds, so its lines grow with it (DEV-15345). In Backlog, off the board.
    for (let k = 0; k < n; k++) made.store.put(old(String(60 + k), `Step ${k + 1}`, { status: "backlog" }))
    made.store.retask("81", { state: "waiting", needs: Array.from({ length: n }, (_, k) => String(60 + k)) })
    return made
  }
  // The selection is Todo 2, the second of 5: 1 above it, 2 or 3 below.
  for (const [n, up, cards, down] of [[4, "↑ 1 more", "Todo 1", "↓ 2 more"], [7, "↑ 2 more", "Todo 2", "↓ 2 more"], [8, "↑ 2 ↓ 2 more", "Todo 2", null]] as const) {
    const f = await frame(80, 24, ["b", "j", "j", "s"], long(n))
    console.log(n, f)
    const lines = f.split("\n")
    expect(lines[2]).toMatch(/○ Todo {2}5 +◐ In Progress {2}1 +◑ In Review {2}1 +✓ Done {2}1/)
    expect(lines[3]!.trim()).toBe(up)
    expect(lines[4]).toMatch(new RegExp(`${cards} +Message field k… +Empty states +Board loads`)) // the cards in line
    if (down) expect(f).toMatch(new RegExp(`DEV-81 ⊘ \\d+[^\\n]*\\n {3}${down}`))
    expect(f).toContain("─ DEV-81  Todo 2")
    expect(f).toMatch(/Message claude…  \(i\)|Write in the thread…  \(i\)/)
  }
})
