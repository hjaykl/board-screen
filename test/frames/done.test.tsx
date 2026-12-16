// A Done issue: an answer from its agent, a clear-up that was refused, and why its card doesn't move.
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

// DEV-10120: a Done issue's resurrected agent answered; DEV-8's clear-up was refused.
const ANSWERED = { waiting: "you", "waiting.at": "2026-12-14T10:00:00Z" }
function answeredDone() {
  const made = filled()
  made.store.put(
    old("7", "Add a .gitignore", { project: "screen", status: "done", agent: "claude", back: "yes", ...ANSWERED }),
    old("8", "Combining marks", { project: "screen", status: "done", agent: "claude", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T11:00:00Z" }),
    message("70", "7", "One line in .gitignore.", { author: "claude" }, { createdAt: ago(HOUR) }),
  )
  made.store.open("8")
  return made
}

test("a Done issue's answer says answered, and one not cleared up says why; opening the answer takes its row away", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 18, [], answeredDone())
    console.log(f)
    expect(f).toMatch(/DEV-7\s+Add a .gitignore\s+answered/)
    expect(f).toMatch(/DEV-8\s+Combining marks\s+worktree has uncommitted/)
  }
  const made = answeredDone()
  const thread = await frame(100, 18, ["return"], made)
  expect(thread).toContain("One line in .gitignore.")
  expect(made.store.labelled).toEqual([{ id: "7", set: { "seen.at": expect.any(String) }, unset: ["waiting", "waiting.at"] }])
  const home = await frame(100, 18, ["return", "escape"], made)
  expect(home).not.toContain("DEV-7")
  expect(home).toContain("DEV-8")
})

test("an answer that comes while its thread is open is seen at the next key, not before", async () => {
  const made = answeredDone()
  made.store.relabel("7", { waiting: undefined, "waiting.at": undefined, "turn.at": new Date().toISOString() })
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 18 })
  const press = (k: string) => act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
  for (const k of ["b", "l", "l", "l", "j", "return"]) (await press(k), await s.renderOnce())
  expect(s.captureCharFrame()).toContain("One line in .gitignore.")
  await act(async () => made.store.relabel("7", { ...ANSWERED, "turn.at": undefined }))
  await s.renderOnce()
  expect(s.captureCharFrame()).toContain("claude answered")
  expect(made.store.labelled).toEqual([])
  await press("j")
  expect(made.store.labelled.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("an answer that comes while help covers its thread is seen once help closes, not at a key that scrolls it", async () => {
  const made = answeredDone()
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 18 })
  const press = async (k: string) => {
    await act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  await press("return") // the answer there now is read
  await press("?")
  made.store.board.writes.length = 0
  await act(async () => made.store.relabel("7", ANSWERED)) // it answered again
  await press("j")
  expect(made.store.labelled).toEqual([])
  await press("q")
  expect(made.store.labelled.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("the thread and the card of a Done issue that isn't cleared up say so", async () => {
  const f = await frame(80, 18, ["j", "return"], answeredDone())
  console.log(f)
  expect(f).toContain("not cleared up: its worktree has uncommitted changes")
  expect(await frame(120, 18, ["b"], answeredDone())).toContain("⚠ not cleared up")
})

test("a Done card has no agent mark, and < > on it say why it doesn't move, on two lines when long", async () => {
  const made = filled()
  made.store.relabel("5", { agent: "haiku" })
  const board = await frame(120, 16, ["b"], made)
  expect(board).toMatch(/DEV-5 +\n/)
  expect(board).not.toContain("◇ haiku")
  const f = await frame(60, 20, ["b", "j", "j", "j", ">"], made)
  console.log(f)
  const end = f.trimEnd().split("\n").slice(-2)
  expect(end[0]).toMatch(/^ ✕ DEV-5 is done and can't reopen: write in its thread, or/)
  expect(end[1]).toMatch(/^ make a follow-up issue/)
})
