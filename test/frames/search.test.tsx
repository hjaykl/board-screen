// Finding issues on the board: the search (/) and the filter row (f). The milestone filter is in
// milestones.test.tsx.
import {
  expect,
  test,
} from "bun:test"
import {
  filled,
  frame,
  LAB,
} from "./screen"

test("a board view has one filter row: team, project, repo", async () => {
  const f = await frame(100, 16, ["b"])
  console.log(f)
  expect(f).toMatch(/team all · project all · repo all/)
})

test("/ searches the board as it's typed; esc drops it", async () => {
  const f = await frame(100, 16, ["b", "/", "h", "i", "s", "t"])
  console.log(f)
  expect(f).toContain("DEV-3")
  expect(f).not.toContain("Write the README")
  expect(f).toMatch(/\/ hist\s+1 found/)
  const kept = await frame(100, 16, ["b", "/", "h", "i", "s", "t", "return"])
  expect(kept).toMatch(/\/ hist\s+1 found/)
  expect(kept).not.toContain("Write the README")
  const dropped = await frame(100, 16, ["b", "/", "h", "i", "s", "t", "return", "escape"])
  expect(dropped).toContain("Write the README")
  expect(dropped).toContain("All issues") // esc dropped the search, not the view
})

test("/ from Home searches the whole board, and a number finds by key", async () => {
  const f = await frame(100, 16, ["/", "5"])
  console.log(f)
  expect(f).toContain("Board loads")
  expect(f).not.toContain("Empty states")
})

test("the search says what it finds in the other tab", async () => {
  const f = await frame(100, 16, ["b", "/", "b", "a", "c", "k"])
  console.log(f)
  expect(f).toContain("Nothing here matches")
  expect(f).toMatch(/0 found · 1 in the backlog/)
})

test("f sets the project from the row's values, and j/k apply as they move", async () => {
  const made = filled()
  made.store.put(LAB())
  const f = await frame(100, 18, ["b", "f", "l", "j"], made)
  console.log(f)
  expect(f).toMatch(/project Board screen/)
  expect(f).toContain("Show which project?")
  expect(f).toContain("Write the README")
  expect(f).not.toContain("Lab backups")
  const repo = await frame(100, 18, ["b", "f", "l", "l", "j", "return"], made)
  console.log(repo)
  expect(repo).toMatch(/repo lab/)
  expect(repo).toContain("Lab backups")
  expect(repo).not.toContain("Write the README")
})

test("the repo values mark one the config doesn't have (DEV-11316)", async () => {
  const made = filled()
  made.store.put(LAB()) // repo=lab, and this config has no repos
  const f = await frame(100, 18, ["b", "f", "l", "l", "j"], made)
  console.log(f)
  expect(f).toContain("Show which repo?")
  expect(f).toContain("lab ✕ not in config")
  expect(f).toMatch(/repo lab ✕ not in config/)
})
