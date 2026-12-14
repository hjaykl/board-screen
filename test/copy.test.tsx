// Copying by dragging over text, and y (DEV-337): what a selection gives as text.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import type { MessageView } from "@vercel/board"
import { App } from "../src/ui/app"
import { Store } from "../src/store"
import { Watcher } from "../src/watch"
import type { Config } from "../src/config"
import { copiedNote, tidy } from "../src/ui/copy"

process.env.BOARD_URL ??= "http://127.0.0.1:9/api/board"
process.env.BOARD_TOKEN ??= "test"
const config: Config = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: "/tmp" }

const LONG = "Empty states for every view, and this line is long enough that it has to wrap across the width of the pane at sixty."

function filled() {
  const store = new Store(config.teams)
  let v = 1
  const m = (id: string, text: string, labels: Record<string, string>, task = true) =>
    ({ id, channel: "dev", text, re: null, labels, deleted: false, createdAt: new Date(Date.now() - 3600e3).toISOString(), version: v++, author: null, by: { actor: "x" }, ...(task ? { task: { state: "ready" } } : {}) }) as unknown as MessageView
  const roots = (store as any).roots as Map<string, MessageView>
  for (const x of [
    m("1", "Board screen\nThe TUI", { kind: "project", project: "screen" }, false),
    m("2", "Write the README", { project: "screen", status: "todo" }),
    m("3", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
    m("4", "Empty states\nMake **every** view say something when empty.", { project: "screen", status: "review" }),
  ])
    roots.set(x.id, x)
  const reply = (id: string, text: string, labels: Record<string, string>) => ({ ...m(id, text, labels, false), re: "4" }) as MessageView
  ;(store as any).threads.set("3", new Map())
  ;(store as any).threads.set("4", new Map([["40", reply("40", `${LONG}\n\n- one \`code\`\n- two`, { author: "claude", kind: "summary" })]]))
  return { store, watcher: new Watcher(store) }
}

/** Renders the screen, presses keys, then drags (if given); returns what reached the clipboard,
 *  the frame, and whether a selection is still highlighted. */
async function run(width: number, height: number, keys: string[], drag?: [number, number, number, number]) {
  const { store, watcher } = filled()
  const copied: string[] = []
  const s = await testRender(<App store={store} watcher={watcher} config={config} clipboard={(t) => (copied.push(t), true)} />, { width, height })
  for (const k of keys) {
    await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  await s.renderOnce()
  const before = s.captureCharFrame()
  if (drag) {
    // As a terminal reports it: a drag event for every cell the pointer crosses.
    const [x0, y0, x1, y1] = drag
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
    await act(async () => {
      await s.mockMouse.pressDown(x0, y0)
      for (let k = 1; k <= n; k++) await s.mockMouse.emitMouseEvent("drag", Math.round(x0 + ((x1 - x0) * k) / n), Math.round(y0 + ((y1 - y0) * k) / n), 0, { delayMs: 0 })
      await s.mockMouse.release(x1, y1)
    })
  }
  await s.renderOnce()
  const after = s.captureCharFrame()
  const selected = s.renderer.hasSelection
  s.renderer.destroy()
  return { copied, before, after, selected }
}

const at = (frame: string, text: string) => {
  const lines = frame.split("\n")
  const y = lines.findIndex((l) => l.includes(text))
  if (y < 0) throw new Error(`"${text}" isn't on the screen:\n${frame}`)
  return { x: lines[y]!.indexOf(text), y }
}

test("a drag over a thread copies its header and its whole messages as their source", async () => {
  // The thread of DEV-4 (In Review), opened from the board.
  const keys = ["b", "j", "j", "return"] // the narrow list: j j to DEV-4
  const { before } = await run(60, 24, keys)
  const end = at(before, "- two")
  const { copied, after, selected } = await run(60, 24, keys, [1, 0, end.x + 6, end.y])
  expect(copied).toEqual([
    [
      "DEV-4  Empty states", // the header: the key and title, not the needs-you count or the runner
      "",
      "jacob", // who wrote it, not when
      "Make **every** view say something when empty.", // the source, not the rendered words
      "",
      "claude",
      LONG, // a wrapped line is one line
      "",
      "- one `code`",
      "- two",
    ].join("\n"),
  ])
  // Not the state line, the ◑ mark, the field's gutter, or the hints.
  expect(copied[0]).not.toContain("In Review")
  expect(copied[0]).not.toContain("◑")
  expect(copied[0]).not.toContain("▌")
  expect(after).toContain("› copied 10 lines")
  expect(selected).toBe(true) // it stays highlighted
})

test("part of a message copies the words on the screen, its wrapped lines joined back", async () => {
  const keys = ["b", "j", "j", "return"] // the narrow list: j j to DEV-4
  const { before } = await run(60, 24, keys)
  const from = at(before, "Empty states for every")
  const to = at(before, "sixty.")
  const { copied } = await run(60, 24, keys, [from.x, from.y, to.x + 5, to.y])
  expect(copied).toEqual([LONG])
})

test("a drag over a card copies its whole title and key: no gutter, mark or padding", async () => {
  const { before } = await run(120, 16, ["b"])
  const title = at(before, "Message field keeps")
  // A drag starts on text (the column's head and the gutter can't be selected), and may end anywhere.
  const { copied } = await run(120, 16, ["b"], [title.x, title.y, title.x - 1, title.y + 2])
  expect(copied).toEqual(["Message field keeps history\nDEV-3"])
})

test("a drag across the board's columns copies them one after another", async () => {
  const { before } = await run(120, 16, ["b"])
  const a = at(before, "Write the README")
  const b = at(before, "Message field keeps")
  // From the first card's title to the end of the second card's key: column by column, not row by
  // row across the screen.
  const { copied } = await run(120, 16, ["b"], [a.x, a.y, b.x + 4, b.y + 1])
  expect(copied).toEqual(["Write the README\nDEV-2\nMessage field keeps history\nDEV-3"])
})

test("the narrow list copies key and title, without the mark", async () => {
  const { before } = await run(60, 20, ["b"])
  const row = at(before, "DEV-3")
  const { copied } = await run(60, 20, ["b"], [row.x, row.y, 59, row.y])
  expect(copied).toEqual(["DEV-3 Message field keeps history"])
})

test("a plain click copies nothing and leaves nothing selected", async () => {
  const { before } = await run(120, 16, ["b"])
  const title = at(before, "Write the README")
  const { copied, selected } = await run(120, 16, ["b"], [title.x + 2, title.y, title.x + 2, title.y])
  expect(copied).toEqual([])
  expect(selected).toBe(false)
})

test("y copies the issue on the board or a Needs-you row, and in a thread the newest message, or the one { } focused", async () => {
  const board = await run(120, 16, ["b", "y"])
  expect(board.copied).toEqual(["DEV-2 Write the README"])
  expect(board.after).toContain("› copied 22 characters")

  const home = await run(120, 16, ["y"]) // Home: the first Needs-you row
  expect(home.copied).toEqual(["DEV-3 Message field keeps history"])

  const newest = await run(80, 24, ["b", "l", "l", "return", "y"])
  expect(newest.copied).toEqual([`${LONG}\n\n- one \`code\`\n- two`])

  const first = await run(80, 24, ["b", "l", "l", "return", "{", "{", "y"])
  expect(first.copied).toEqual(["Make **every** view say something when empty."])
  expect(first.after).toMatch(/▌jacob/) // the focused message is marked
})

test("the copied text has no trailing spaces or blank ends; the note counts lines", () => {
  expect(tidy("\n  a   \nb  \n\n\n\nc\n\n")).toBe("  a\nb\n\nc")
  expect(copiedNote("one\ntwo\nthree")).toBe("copied 3 lines")
  expect(copiedNote("DEV-2")).toBe("copied 5 characters")
})
