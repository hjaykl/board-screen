// The relation lines under a thread's header, in groups (DEV-15345): Blocked by, Sub-issues and Blocks
// each labelled with its count and kept apart, Blocks the dimmest, and a long group folded.
import {
  expect,
  test,
} from "bun:test"
import {
  filled,
  frame,
  old,
} from "./screen"

/** DEV-3 waits on DEV-2, has `subs` sub-issues (DEV-60…) and `blocks` issues waiting on it (DEV-70…). */
function related(blocks: number, subs = 1) {
  const made = filled()
  made.store.retask("3", { state: "waiting", needs: ["2"] })
  made.store.put(old("60", "Hotspots, step 1: investigate where conflicts come from", { parent: "3", status: "progress" }))
  for (let k = 1; k < subs; k++) made.store.put(old(String(60 + k), `Hotspots, step ${k + 1}`, { parent: "3", status: "todo" }))
  const titles = ["Merged means the PR merged, not git ancestry", "Failing checks and conflicts on a PR go to the worker", "PRs on the card and in the thread", "Teammates' PR feedback", "Link PRs to issues by Linear key or branch", "The PRs tab: open pull requests beside Board and Backlog"]
  for (let k = 0; k < blocks; k++) made.store.put(old(String(70 + k), titles[k % titles.length]!, { project: "screen", status: k === 5 ? "backlog" : "todo" }, { task: { needs: ["3"] } }))
  return made
}

const open = ["b", "l", "return"] // DEV-3's thread

test("a header with all three groups: Blocked by first, each labelled, a blank line between groups of more than one", async () => {
  const f = await frame(100, 30, open, related(3))
  console.log(f)
  const lines = f.split("\n")
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l))
  const by = at(/⊘ Blocked by\s+DEV-2\s+Write the README · Todo/)
  const sub = at(/ {2}Sub-issues\s+DEV-60\s+Hotspots, step 1/)
  const blocks = at(/ {2}Blocks 3\s+DEV-70\s+Merged means the PR merged/)
  expect(by).toBeGreaterThan(0)
  expect(sub).toBe(by + 1) // two one-line groups: their labels keep them apart
  expect(blocks).toBe(sub + 2) // a blank line before a group of three
  expect(lines[sub + 1]!.trim()).toBe("")
  expect(lines[blocks + 1]).toMatch(/^\s+DEV-71\s+Failing checks/)
  expect(lines[blocks + 2]).toMatch(/^\s+DEV-72\s+PRs on the card/)
  expect(f).not.toContain("more ·")
})

test("a long Blocks group folds to two lines and +N more with their statuses; za and enter show them, enter still opens a row's issue", async () => {
  const f = await frame(100, 30, open, related(6))
  console.log(f)
  expect(f).toMatch(/Blocks 6\s+DEV-70\s+Merged means/)
  expect(f).toMatch(/DEV-71\s+Failing checks[^\n]*\n\s+\+4 more · 3 Todo, 1 Backlog · za shows them/)
  expect(f).not.toContain("DEV-72")
  const shown = await frame(100, 30, [...open, "z", "a"], related(6))
  console.log(shown)
  for (const k of [72, 73, 74, 75]) expect(shown).toContain(`DEV-${k}`)
  expect(shown).not.toContain("more ·")
  expect(await frame(100, 30, [...open, "z", "a", "z", "a"], related(6))).toContain("+4 more")
  // r: DEV-2, DEV-60, DEV-70, DEV-71, then the +4 more line: enter shows them, the highlight on DEV-72.
  const more = await frame(100, 30, [...open, "r", "r", "r", "r", "r"], related(6))
  expect(more).toMatch(/▌\s+\+4 more · 3 Todo, 1 Backlog · enter shows them/)
  const unfolded = await frame(100, 30, [...open, "r", "r", "r", "r", "r", "return"], related(6))
  console.log(unfolded)
  expect(unfolded).toMatch(/▌\s+DEV-72\s+PRs on the card/)
  const jumped = await frame(100, 30, [...open, "r", "r", "r", "r", "r", "return", "return"], related(6))
  expect(jumped).toContain("DEV-72  PRs on the card and in the thread")
})

test("at 80 and 60 columns every line fits and keeps its status; a title gives way first", async () => {
  for (const width of [80, 60]) {
    const f = await frame(width, 30, ["return"], related(6)) // DEV-3 from Home: its Needs-you row
    console.log(f)
    for (const line of f.split("\n")) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width)
    expect(f).toMatch(/⊘ Blocked by\s+DEV-2\s+Write the README · Todo/)
    expect(f).toMatch(/Sub-issues\s+DEV-60\s+Hotspots[^\n]*… · In Progress/)
    expect(f).toMatch(/Blocks 6\s+DEV-70\s+[^\n]* · Todo/)
    expect(f).toMatch(/DEV-71\s+[^\n]* · Todo/)
    expect(f).toMatch(/\+4 more · 3 Todo, 1 Backlog/)
  }
})

test("with Sub-issues and Blocks both folded, opening them keeps the highlight on its issue (review 1)", async () => {
  const both = () => related(6, 6)
  // r: DEV-2, DEV-60, DEV-61, Sub-issues' +4 more, DEV-70, DEV-71, Blocks' +4 more.
  const more = await frame(100, 40, [...open, ...Array(7).fill("r")], both())
  console.log(more)
  expect(more).toMatch(/▌\s+\+4 more · 3 Todo, 1 Backlog · enter shows them/)
  expect(more).toMatch(/Hotspots, step 2[^\n]*\n\s+\+4 more · all Todo · za shows them/)
  const shown = await frame(100, 40, [...open, ...Array(7).fill("r"), "return"], both())
  console.log(shown)
  expect(shown).toMatch(/▌\s+DEV-72\s+PRs on the card/)
  expect(shown).toContain("DEV-65")
  expect(await frame(100, 40, [...open, ...Array(7).fill("r"), "return", "return"], both())).toContain("DEV-72  PRs on the card and in the thread")
  // zo on DEV-70 (r ×5): still DEV-70, with the six sub-issues above it.
  const zo = await frame(100, 40, [...open, ...Array(5).fill("r"), "z", "o"], both())
  console.log(zo)
  expect(zo).toMatch(/▌\s+Blocks 6\s+DEV-70\s+Merged means/)
  // Folding a hidden row's group puts the highlight on its +N more: DEV-73 (r ×11) after za, then zc.
  const opened = [...open, "z", "a"]
  expect(await frame(100, 40, [...opened, ...Array(11).fill("r")], both())).toMatch(/▌\s+DEV-73\s+Teammates/)
  expect(await frame(100, 40, [...opened, ...Array(11).fill("r"), "z", "c"], both())).toMatch(/▌\s+\+4 more · 3 Todo, 1 Backlog · enter shows them/)
})

test("in the split with the keys on the board, a folded group doesn't offer za, which folds the board there", async () => {
  const board = await frame(100, 40, ["b", "l", "s"], related(6))
  console.log(board)
  expect(board).toMatch(/\+4 more · 3 Todo, 1 Backlog\s*\n/)
  expect(board).not.toContain("za shows them")
  expect(await frame(100, 40, ["b", "l", "s", "tab"], related(6))).toContain("+4 more · 3 Todo, 1 Backlog · za shows them")
})

test("a window that starts inside a group labels its top line with the group and its count (review 2)", async () => {
  // Nine blockers (Blocked by never folds) in the split's thread at 80×20: r ×9 scrolls the first away.
  const blockers = filled()
  for (let k = 0; k < 9; k++) blockers.store.put(old(String(80 + k), `Blocker ${k + 1}`, { status: "backlog" }))
  blockers.store.retask("3", { state: "waiting", needs: Array.from({ length: 9 }, (_, k) => String(80 + k)) })
  const scrolled = await frame(80, 20, ["b", "l", "s", "tab", ...Array(9).fill("r")], blockers)
  console.log(scrolled)
  expect(scrolled).not.toContain("DEV-80 ")
  expect(scrolled).toMatch(/● your turn\s*\n\s+⊘ Blocked by 9\s+DEV-\d+ Blocker/)
  // Both groups folded at 80×24, enter on Blocks' +4 more: the sub-issues left at the top keep theirs.
  const opened = await frame(80, 24, ["b", "l", "s", "tab", ...Array(7).fill("r"), "return"], related(6, 6))
  console.log(opened)
  expect(opened).toMatch(/▌\s+DEV-72\s+PRs on the card/)
  expect(opened).toMatch(/● your turn\s*\n\s+Sub-issues 6\s+DEV-62 Hotspots, step 3/)
})

test("a highlighted +N more doesn't offer enter once tab gives the keys back to the board", async () => {
  // r: DEV-2, DEV-60, DEV-70, DEV-71, Blocks' +4 more.
  const keys = ["b", "l", "s", "tab", ...Array(5).fill("r")]
  expect(await frame(100, 40, keys, related(6))).toContain("+4 more · 3 Todo, 1 Backlog · enter shows them")
  const board = await frame(100, 40, [...keys, "tab"], related(6))
  console.log(board)
  expect(board).toMatch(/\+4 more · 3 Todo, 1 Backlog\s*\n/)
  expect(board).not.toContain("enter shows them")
})
