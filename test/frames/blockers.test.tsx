// What an issue waits on: its card and thread saying so, the relation lines, and the blocker picker (B).
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import {
  config,
  filled,
  frame,
} from "./screen"

// DEV-2 waits on DEV-3 (in progress).
function blocked() {
  const made = filled()
  made.store.retask("2", { state: "waiting", needs: ["3"] })
  return made
}

test("a blocked card says what it waits on: ⊘ DEV-3", async () => {
  const f = await frame(120, 16, ["b"], blocked())
  console.log(f)
  expect(f).toMatch(/DEV-2\s+⊘ DEV-3/)
})

test("a thread says what blocks it and what it blocks; r and enter open one", async () => {
  const two = await frame(100, 18, ["b", "return"], blocked())
  console.log(two)
  expect(two).toMatch(/⊘ Blocked by\s+DEV-3\s+Message field keeps history · In Progress/)
  const three = await frame(100, 18, ["b", "l", "return"], blocked())
  expect(three).toMatch(/Blocks\s+DEV-2\s+Write the README · Todo/)
  const jumped = await frame(100, 18, ["b", "return", "r", "return"], blocked())
  expect(jumped).toContain("DEV-3  Message field keeps history")
  const back = await frame(100, 18, ["b", "return", "r", "return", "escape"], blocked())
  expect(back).toContain("DEV-2  Write the README")
})

test("B opens the blocker picker: its blockers first, then the rest; enter removes or adds one", async () => {
  const made = blocked()
  const set = () => made.store.board.wrote("needs")
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 24 })
  const press = async (k: string) => {
    await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  for (const k of ["b", "return", "B"]) await press(k)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  await s.renderOnce()
  let f = s.captureCharFrame()
  console.log(f)
  expect(f).toContain("What DEV-2 waits on")
  expect(f).toMatch(/⊘ DEV-3\s+Message field keeps history/)
  await press("return") // removes DEV-3
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(set()).toEqual([{ id: "2", needs: [] }])
  for (const k of "empty") await press(k)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  await s.renderOnce()
  f = s.captureCharFrame()
  console.log(f)
  expect(f).toMatch(/▌\s+DEV-4\s+Empty states/)
  expect(f).not.toMatch(/⊘ DEV-3/)
  await press("return") // adds DEV-4
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(set()).toEqual([{ id: "2", needs: [] }, { id: "2", needs: ["4"] }])
  s.renderer.destroy()
})

test("an issue whose agent waits on another issue is out of Needs you, its card and thread saying what it waits on (DEV-14988)", async () => {
  const made = filled()
  made.store.relabel("3", { waiting: "needs" })
  made.store.retask("3", { needs: ["2"], state: "waiting" })
  const home = await frame(120, 20, [], made)
  expect(home).not.toMatch(/DEV-3 Message field.*your turn/)
  expect(await frame(120, 16, ["b"], made)).toMatch(/DEV-3\s+⊘ DEV-2/)
  for (const width of [80, 120]) {
    const thread = await frame(width, 30, ["b", "l", "return"], made)
    console.log(thread)
    expect(thread).toContain("⊘ waits on DEV-2 · claude is told when it lands")
  }
})
