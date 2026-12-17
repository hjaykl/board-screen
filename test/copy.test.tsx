// Copying by dragging over text, and y (DEV-337): what a selection gives as text.
import {
  expect,
  test,
} from "bun:test"
import type { Selection } from "@opentui/core"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../src/ui/app"
import { Actions } from "../src/actions"
import { Watcher } from "../src/watch"
import type { Config } from "../src/config"
import {
  copiedNote,
  MSG,
  MSG_HEAD,
  selectionText,
  tidy,
  TITLE,
} from "../src/ui/copy"
import {
  FakeStore,
  message,
  project,
  task,
} from "./fakes"

const config: Config = {
  cwd: "/tmp",
  defaultProfile: "claude",
  keeper: "claude",
  lead: "claude",
  log: { channel: "log", export: null },
  profiles: { claude: { agent: "claude" } },
  repos: {},
  reviewer: "claude",
  teams: [{ channel: "dev", key: "DEV", name: "Dev" }],
  testSlots: 3,
}

const LONG = "Empty states for every view, and this line is long enough that it has to wrap across the width of the pane at sixty."

function filled() {
  const store = new FakeStore([
    project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
    task("2", { project: "screen", status: "todo" }, { text: "Write the README" }),
    task("3", { project: "screen", status: "progress", agent: "claude", waiting: "you" }, { text: "Message field keeps history" }),
    task("4", { project: "screen", status: "review" }, { text: "Empty states\nMake **every** view say something when empty." }),
    message("40", "4", `${LONG}\n\n- one \`code\`\n- two`, { author: "claude" }),
  ])
  store.open("3")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

/** Renders the screen, presses keys, then drags (if given); returns what reached the clipboard,
 *  the frame, and whether a selection is still highlighted. */
async function run(width: number, height: number, keys: string[], drag?: [number, number, number, number]) {
  const { store, watcher, actions } = filled()
  const copied: string[] = []
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} clipboard={(t) => (copied.push(t), true)} />, { width, height })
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
  // Not the state line, the field's gutter, or the hints.
  expect(copied[0]).not.toContain("In Review")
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

// ---- selectionText on its own: the walk over the tree, with no screen drawn

/** A piece of the screen: a text (`text`, of which `picked` is selected), or a box of others. */
type Piece = {
  gone?: boolean
  height?: number
  id?: string
  in?: Piece[]
  picked?: string
  selectable?: boolean
  text?: string
  x?: number
  y?: number
}
function selected(root: Piece, [x0, y0, x1, y1]: [number, number, number, number], source: Record<string, string> = {}) {
  const all: object[] = []
  const node = (p: Piece, parent: object | null): object => {
    const kids: object[] = []
    const n = { id: p.id, x: p.x ?? 0, y: p.y ?? 0, height: p.height ?? 1, parent, plainText: p.text, selectable: p.selectable ?? p.text !== undefined, isDestroyed: !!p.gone, getChildren: () => kids, getSelectedText: () => p.picked ?? "" }
    all.push(n)
    for (const k of p.in ?? []) kids.push(node(k, n))
    return n
  }
  node(root, null)
  // As OpenTUI lists them: in no useful order.
  const sel = { selectedRenderables: all.reverse(), anchor: { x: x0, y: y0 }, focus: { x: x1, y: y1 } } as unknown as Selection
  return selectionText(sel, (id) => source[id] ?? null)
}
const text = (t: string, y: number, o: Piece = {}): Piece => ({ text: t, picked: t, y, ...o })

test("the pieces come in the tree's order, fields on a row with one space, a gap as one blank line", () => {
  const board = { in: [{ in: [text("A1", 1), text("A2", 2)] }, { in: [text("B1", 1, { x: 40 }), text("B2", 5, { x: 40 })] }] }
  expect(selected(board, [0, 1, 60, 5])).toBe("A1\nA2\nB1\n\nB2") // a column, then the next
  expect(selected({ in: [text("DEV-3", 1), text("Its title      2h", 1, { x: 8 })] }, [0, 1, 60, 1])).toBe("DEV-3 Its title  2h")
  expect(selected(board, [60, 5, 0, 1])).toBe("A1\nA2\nB1\n\nB2") // dragged upwards: the same
})

test("nothing selected, or only pieces since gone from the screen, is no text", () => {
  expect(selected({ in: [text("A", 1, { picked: "" })] }, [0, 1, 0, 1])).toBe("")
  expect(selected({ in: [text("A", 1, { gone: true }), text("B", 2)] }, [0, 1, 9, 2])).toBe("B")
})

test("a message is its source only when all of its body is selected; its header never counts", () => {
  const msg = (second: string) => ({
    id: `${MSG}40`,
    in: [{ id: `${MSG_HEAD}40`, in: [text("claude", 1), text("2h ago", 1, { x: 9, picked: "" })] }, text("Bold words", 2), { in: [text("a second line", 3, { picked: second })] }, text("▌", 2, { selectable: false, picked: "" })],
  })
  const source = { [`${MSG}40`]: "**Bold** words\na `second` line" }
  expect(selected(msg("a second line"), [0, 1, 20, 3], source)).toBe("claude\n**Bold** words\na `second` line") // once, not per piece
  expect(selected(msg("a sec"), [0, 1, 5, 3], source)).toBe("claude\nBold words\na sec")
  expect(selected(msg("a second line"), [0, 1, 20, 3])).toBe("claude\nBold words\na second line") // no source known
})

test("a cut title is copied whole when all that shows of it is selected", () => {
  const title = (picked: string) => ({ in: [text("Message field ke…", 1, { id: `${TITLE}3`, picked })] })
  const source = { [`${TITLE}3`]: "Message field keeps history" }
  expect(selected(title("Message field ke…"), [0, 1, 20, 1], source)).toBe("Message field keeps history")
  expect(selected(title("field"), [8, 1, 12, 1], source)).toBe("field")
})
