// The board: its columns, the narrow list, the backlog's tab, and a project's own view, which is a board
// under a head. What a card's mark says is in marks.test.tsx; the filter and the search, search.test.tsx.
import {
  expect,
  test,
} from "bun:test"
import { message } from "../fakes"
import {
  ago,
  filled,
  frame,
  HOUR,
} from "./screen"

test("the board at 120 columns is four columns; at 60 it is one grouped list", async () => {
  const wide = await frame(120, 16, ["b"])
  console.log(wide)
  expect(wide).toMatch(/Todo.*In Progress.*In Review.*Done/)
  const narrow = await frame(60, 20, ["b"])
  console.log(narrow)
  expect(narrow).not.toMatch(/Todo.*In Progress/)
  expect(narrow).toContain("● you")
})

test("a project opens on its own view: description and branch, its latest update, then its board (DEV-88)", async () => {
  const made = filled()
  made.store.relabel("1", { branch: "proj-screen" })
  made.store.put(message("9", "1", "## Field done\nDetails follow", {}, { createdAt: ago(2 * HOUR) }))
  // Home lists the two that need Jacob first, then the project.
  const f = await frame(120, 20, ["j", "j", "return"], made)
  console.log(f)
  expect(f).toContain("Projects › Board screen")
  expect(f).toMatch(/The TUI\s+⎇ proj-screen/)
  expect(f).toMatch(/Field done\s+2h/)
  expect(f).not.toContain("Details follow")
  expect(f).toMatch(/Todo.*In Progress.*In Review.*Done/)
  // All issues has no project head; a project with no update or branch says so plainly.
  expect(await frame(120, 20, ["b"])).not.toContain("⎇")
  const bare = await frame(60, 20, ["j", "j", "return"])
  console.log(bare)
  expect(bare).toContain("Board screen") // narrow, the header gives the name, not Projects ›
  expect(bare).toMatch(/The TUI\s+⎇ main/)
  expect(bare).toContain("No update yet.")
  expect(bare).toContain("Write the README")
})

test("[ and ] switch the board's tabs: the backlog is a plain list of backlog issues", async () => {
  const board = await frame(120, 16, ["b"])
  expect(board).not.toContain("Backlog view")
  const backlog = await frame(120, 16, ["b", "]"])
  console.log(backlog)
  expect(backlog).toContain("▸ Backlog")
  expect(backlog).toContain("DEV-6")
  expect(backlog).toContain("Backlog view")
  expect(backlog).not.toContain("Write the README")
  const back = await frame(120, 16, ["b", "]", "["])
  expect(back).toContain("▸ Board")
  expect(back).not.toContain("Backlog view")
})

test("a thread opened from the backlog keeps the backlog under it", async () => {
  const f = await frame(80, 18, ["b", "]", "return", "escape"])
  expect(f).toContain("▸ Backlog")
  expect(f).toContain("Backlog view")
})
