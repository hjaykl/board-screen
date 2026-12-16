// The /commands written in a thread's message field: where each goes, and why one isn't done. The list
// the field suggests as you type is in ../field-frames.test.tsx.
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
  typed,
} from "./screen"

// DEV-10740: an unlisted /command with words after it ("/review-pr 123"), sent from DEV-3's thread.
// `running`: its agent's pane is open. What the screen shows after `then`, what reached the board,
// what was queued for the runner, and what the field still holds.
async function slashed(then: string[], running = true) {
  const { mkdtempSync, readdirSync, readFileSync, existsSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const made = filled()
  if (running) made.watcher.see([{ block_id: "block:a", session_id: "s", agent: "claude", state: "idle" }])
  made.store.relabel("3", { "rex.block": "block:a", waiting: undefined })
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 140, height: 18 })
  const press = async (k: string | { type: string }) => {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
  }
  try {
    for (const k of ["b", "l", "return", "i", { type: "/review-pr 123" }, "return"]) await press(k)
    const asked = s.captureCharFrame()
    for (const k of then) await press(k)
    const queue = join(dir, "queue")
    const queued = existsSync(queue) ? readdirSync(queue).map((f) => JSON.parse(readFileSync(join(queue, f), "utf8"))) : []
    return { asked, after: s.captureCharFrame(), posted: made.store.posted.map((p) => p.text), queued }
  } finally {
    s.renderer.destroy()
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
}

test("an unlisted /command with words asks whether it goes to the running agent or the board (DEV-10740)", async () => {
  const c = await slashed(["c"])
  console.log(c.asked)
  expect(c.asked).toMatch(/\? Send \/review-pr … to claude as a command, or post it\?\s+c command · p post · any other key keeps it/)
  expect(c.posted).toEqual([])
  expect(c.queued).toEqual([{ kind: "command", issue: "3", text: "/review-pr 123" }])
  expect(c.after).toContain("sent /review-pr to claude")
  expect(c.after).not.toContain("/review-pr 123")

  const p = await slashed(["p"])
  expect(p.posted).toEqual(["/review-pr 123"])
  expect(p.queued.map((q) => [q.kind, q.text])).toEqual([["send", "Jacob writes:\n\n/review-pr 123"]])
})

test("any other key leaves the /command in the field, sent nowhere; with no running agent it is posted (DEV-10740)", async () => {
  const kept = await slashed(["x"])
  console.log(kept.after)
  expect(kept.posted).toEqual([])
  expect(kept.queued).toEqual([])
  expect(kept.after).toContain("/review-pr 123")
  expect(kept.after).not.toContain("? Send")
  expect(kept.after).toContain("enter send") // back to writing

  const none = await slashed([], false)
  expect(none.asked).not.toContain("? Send")
  expect(none.posted).toEqual(["/review-pr 123"])
})

test("/move todo on a Done issue says why it stays; /changes outside his review isn't posted, and isn't offered", async () => {
  const done = await typed(100, 20, ["b", "l", "l", "l", "return", "i", { type: "/move todo" }, "return", "settle"])
  console.log(done)
  expect(done).toContain("✕ DEV-5 is done, and a done issue can't reopen: make a follow-up issue")
  expect(done).not.toContain("→ Todo")
  const made = filled()
  const changes = await typed(100, 20, ["return", "i", { type: "/changes do it again" }, "return", "settle"], made)
  console.log(changes)
  expect(changes).toContain("✕ /changes: DEV-3 isn't in your review, so there are no changes to ask for")
  expect(made.store.posted).toEqual([])
  const menu = await typed(100, 20, ["return", "i", { type: "/" }])
  expect(menu).toContain("/move <status>")
  expect(menu).not.toContain("/changes")
})
