// Making an issue (c): the team and repo it gets, and that it's in sight afterwards. A sub-issue (C) is in
// sub-issues.test.tsx.
import {
  expect,
  test,
} from "bun:test"
import {
  asked,
  filled,
  frame,
  LAB,
} from "./screen"

// The board with an issue in another repo, to make issues on (c).
function creating() {
  const made = filled()
  made.store.put(LAB())
  return made
}

test("c on Home ignores the board's team and repo filter, which Home doesn't show", async () => {
  const made = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "g", "h", "c", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo" } }])
})

test("c on a board filtered by repo makes the issue in that repo", async () => {
  const made = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "c", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", repo: "lab" } }])
})

test("a new issue the kept search doesn't match drops the search, so it stays in sight", async () => {
  const made = creating()
  const f = await frame(100, 18, ["b", "/", "h", "i", "s", "t", "return", "c", "N", "e", "w", "return"], made)
  console.log(f)
  expect(f).toContain("DEV-8")
  expect(f).not.toContain("/ hist")
})
