// Sub-issues: a parent's card and its count, the column it's shown in, opening it in place (z keys), its
// thread's list, and making one (C).
import {
  expect,
  test,
} from "bun:test"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import type { TaskState } from "../../src/model"
import {
  FakeStore,
  type Labels,
  project,
} from "../fakes"
import {
  asked,
  filled,
  frame,
  old,
} from "./screen"

// DEV-10 has three sub-issues (one done) and a canceled one; DEV-30 is in the backlog with one in Todo.
function withSubs(extra: Record<string, Labels> = {}) {
  const made = filled()
  const add = (id: string, text: string, labels: Labels, state: TaskState = "ready") => made.store.put(old(id, text, { ...labels, ...extra[id] }, { task: { state } }))
  add("10", "Sub-issues and folds", { project: "screen", status: "progress" })
  add("11", "Parent label", { parent: "10", status: "done" }, "completed")
  add("12", "Fold keys", { parent: "DEV-10", status: "progress", agent: "claude" })
  add("13", "Count the children", { parent: "10", status: "todo" })
  add("14", "Dropped idea", { parent: "10", status: "todo" }, "canceled")
  add("30", "Later epic", { project: "screen", status: "backlog" })
  add("31", "Its first step", { parent: "30", status: "todo" })
  return made
}
// On the board: DEV-2 is selected first; l then j is DEV-10 (In Progress: DEV-3, DEV-10).
const ON_PARENT = ["b", "l", "j"]

test("a parent is one folded card whose mark counts its sub-issues (DEV-90)", async () => {
  const f = await frame(120, 20, ["b"], withSubs())
  console.log(f)
  expect(f).toMatch(/▸ Sub-issues and folds/)
  expect(f).toMatch(/DEV-10\s+1\/3/) // the canceled one doesn't count
  for (const k of ["DEV-11", "DEV-12", "DEV-13", "DEV-14"]) expect(f).not.toContain(k)
  expect(f).toMatch(/In Progress\s+2/)
  // Its parent is in the backlog, out of this tab: a sub-issue is then a card of its own.
  expect(f).toContain("DEV-31")
  expect(f).toMatch(/Todo\s+2/)
})

test("a parent whose sub-issue waits for Jacob says ● you", async () => {
  const f = await frame(120, 20, ["b"], withSubs({ "13": { waiting: "you" } }))
  expect(f).toMatch(/DEV-10\s+● you/)
})

// DEV-10063: DEV-50 sits in Todo; its sub-issue DEV-51's agent is mid-turn (its pane working).
function workingKid(kid: Labels = { status: "progress", agent: "claude" }, made = filled()) {
  made.store.put(old("50", "Parent in todo", { project: "screen", status: "todo" }))
  made.store.put(old("51", "Kid at work", { parent: "50", "rex.block": "block:k", ...kid }))
  made.watcher.see([{ block_id: "block:k", session_id: "s", agent: "claude", state: "working" }])
  return made
}

test("a parent follows its sub-issues: In Progress while one is, a spinner before its count (DEV-10063)", async () => {
  const f = await frame(120, 20, ["b"], workingKid())
  console.log(f)
  expect(f).toMatch(/In Progress\s+2/) // DEV-3 and the parent
  expect(f).toMatch(/Todo\s+1/) // DEV-2 only
  expect(f).toMatch(/DEV-50\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] 0\/1/) // whichever frame the spinner is on
  expect(f).not.toContain("DEV-51")
  // Its thread says the column it is in.
  const thread = await frame(120, 20, ["b", "l", "j", "return"], workingKid())
  expect(thread).toContain("In Progress · screen")
})

test("a parent whose sub-issues are all done is in Done; one with an open sub-issue isn't (DEV-10063)", async () => {
  const done = await frame(120, 20, ["b"], workingKid({ status: "done", "rex.block": "block:gone" }))
  expect(done).toMatch(/DEV-50\s+1\/1/)
  expect(done).toMatch(/Done\s+2/)
  const made = filled()
  made.store.put(old("60", "Done parent", { project: "screen", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("61", "Open kid", { parent: "60", status: "todo", agent: "claude" }))
  const open = await frame(120, 20, ["b"], made)
  console.log(open)
  expect(open).toMatch(/Todo\s+2/)
  expect(open).toMatch(/Done\s+1/)
})

test("a parent with work of its own stays in its own column: its agent mid-turn, its review (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("50", "Parent at work", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:p" }))
  made.store.put(old("51", "Kid not started", { parent: "50", status: "todo" }))
  made.watcher.see([{ block_id: "block:p", session_id: "s", agent: "claude", state: "working" }])
  const f = await frame(120, 20, ["b"], made)
  console.log(f)
  expect(f).toMatch(/In Progress\s+2/)
  expect(f).toMatch(/Todo\s+1/)
  // In Jacob's review with its one sub-issue done: In Review, and its project stays on Home.
  const quiet = new FakeStore([project("1", "screen", {}, { text: "Board screen\nThe TUI" })], { nextId: 8 })
  quiet.put(old("50", "Parent in review", { project: "screen", status: "review", review: "you" }))
  quiet.put(old("51", "Kid done", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  const w = new Watcher(quiet)
  const mk = () => ({ store: quiet, watcher: w, actions: new Actions(quiet, w) })
  const board = await frame(120, 16, ["b"], mk())
  console.log(board)
  expect(board).toMatch(/In Review\s+1/)
  expect(board).toMatch(/Done\s+0/)
  const home = await frame(120, 16, [], mk())
  console.log(home)
  expect(home).toMatch(/Board screen\s+0\/1\s+● 1 you/)
})

test("< > move a parent visibly, refuse a move that wouldn't show, and Done while a sub-issue is open (DEV-10063)", async () => {
  const both = () => {
    const made = filled()
    made.store.relabel("2", { status: "backlog" }) // DEV-50 is Todo's first card
    made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
    made.store.put(old("51", "Kid", { parent: "50", status: "todo" }))
    return made
  }
  let made = both()
  const one = await frame(120, 20, ["b", ">"], made)
  console.log(one)
  expect(made.store.find("50")!.status).toBe("progress")
  expect(one).toMatch(/Todo\s+0/)
  made = both()
  made.store.relabel("50", { status: "progress" }) // In Progress: DEV-3, DEV-50
  await frame(120, 20, ["b", "j", ">"], made) // Todo is empty: DEV-3 is selected first
  expect(made.store.find("50")!.status).toBe("review")
  made.store.relabel("4", { status: "progress" }) // In Review: DEV-50 alone
  const done = await frame(120, 20, ["b", "l", ">"], made)
  console.log(done)
  expect(made.store.find("50")!.status).toBe("review")
  expect(done).toContain("DEV-50 has open sub-issues: it's done when they are")
  // Its sub-issue started, it shows In Progress: < back to Todo would show nothing.
  made = both()
  made.store.relabel("51", { status: "progress" })
  const back = await frame(120, 20, ["b", "j", "<"], made)
  console.log(back)
  expect(made.store.find("50")!.status).toBe("todo")
  expect(back).toContain("DEV-50 follows its sub-issues")
})

test("< > on a parent shown in Done by its sub-issues: > completes it, < steps it back; a Done parent says it can't reopen (DEV-10063)", async () => {
  const allDone = () => {
    const made = filled()
    made.store.relabel("5", { status: "review" }) // Done: DEV-50 alone
    made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
    made.store.put(old("51", "Kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
    return made
  }
  let made = allDone()
  const before = await frame(120, 20, ["b"], made)
  console.log(before)
  expect(before).toMatch(/Done\s+1/)
  await frame(120, 20, ["b", "l", "l", "l", ">"], made)
  expect(made.store.find("50")!.status).toBe("done")
  made = allDone()
  await frame(120, 20, ["b", "l", "l", "l", "<"], made)
  expect(made.store.find("50")!.status).toBe("review")
  // A Done parent its open sub-issue shows in Todo: the keys say it can't reopen.
  made = filled()
  made.store.relabel("2", { status: "backlog" }) // Todo: DEV-60 alone
  made.store.put(old("60", "Done parent", { project: "screen", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("61", "Open kid", { parent: "60", status: "todo" }))
  for (const k of [">", "<"]) {
    const f = await frame(120, 20, ["b", k], made)
    console.log(f)
    expect(f).toContain("DEV-60 is done and can't reopen")
    expect(made.store.find("60")!.status).toBe("done")
  }
})

test("a thread names no parent for an issue whose parent label loops (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("110", "Loop one", { project: "screen", status: "todo", parent: "111" }))
  made.store.put(old("111", "Loop two", { project: "screen", status: "todo", parent: "110" }))
  const f = await frame(120, 20, ["/", "1", "1", "0", "return", "return"], made)
  console.log(f)
  expect(f).toContain("Todo · screen") // its thread is open
  expect(f).not.toContain("Part of")
})

test("a sub-issue's thread says the column its parent is shown in (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
  made.store.put(old("51", "Kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("52", "Other kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  const f = await frame(120, 20, ["/", "5", "1", "return", "return"], made)
  console.log(f)
  expect(f).toMatch(/Part of\s+DEV-50\s+Parent · Done/)
})

test("two issues that name each other as parent are both cards, in both the board and the search (DEV-10063)", async () => {
  const loop = () => {
    const made = filled()
    made.store.put(old("110", "Loop one", { project: "screen", status: "todo", parent: "111" }))
    made.store.put(old("111", "Loop two", { project: "screen", status: "todo", parent: "110" }))
    return made
  }
  const f = await frame(120, 20, ["b"], loop())
  console.log(f)
  expect(f).toContain("Loop one")
  expect(f).toContain("Loop two")
  expect(f).toMatch(/Todo\s+3/)
  const found = await frame(120, 20, ["b", "/", "l", "o", "o", "p", "return"], loop())
  console.log(found)
  expect(found).toContain("Loop one")
  expect(found).toContain("Loop two")
})

test("home: a sub-issue that waits for Jacob or has an agent at work marks its parent's project (DEV-10063)", async () => {
  // Only the sub-issue has anything to say; it has no project label of its own (made with C).
  const quiet = () => {
    const store = new FakeStore([project("1", "screen", {}, { text: "Board screen\nThe TUI" }), old("2", "Write the README", { project: "screen", status: "todo" })], { nextId: 8 })
    const watcher = new Watcher(store)
    return { store, watcher, actions: new Actions(store, watcher) }
  }
  const working = await frame(120, 16, [], workingKid(undefined, quiet()))
  console.log(working)
  expect(working).toMatch(/Board screen\s+0\/2\s+⠋ 1/)
  const you = await frame(120, 16, [], workingKid({ status: "review", review: "you" }, quiet()))
  console.log(you)
  expect(you).toMatch(/DEV-51 Kid at work/)
  expect(you).toMatch(/Board screen\s+0\/2\s+● 1 you/)
})

test("zo opens a parent in place: its sub-issues under it, each with its own column's icon; zc closes it", async () => {
  const opened = await frame(120, 24, [...ON_PARENT, "z", "o"], withSubs())
  console.log(opened)
  expect(opened).toMatch(/▾ Sub-issues and folds/)
  expect(opened).toMatch(/✓ DEV-11/)
  expect(opened).toMatch(/◐ DEV-12\s+⠋? ?◇ claude|◐ DEV-12/)
  expect(opened).toMatch(/○ DEV-13/)
  expect(opened).not.toContain("DEV-14")
  expect(opened).toMatch(/In Progress\s+2/) // the column's own cards, not its open folds
  // zc on a sub-issue closes its parent's fold and puts the selection back on the parent.
  const closed = await frame(120, 24, [...ON_PARENT, "z", "o", "j", "j", "z", "c", "j"], withSubs())
  console.log(closed)
  expect(closed).toMatch(/▸ Sub-issues and folds/)
  expect(closed).not.toContain("DEV-12")
  // za toggles; zR opens every parent and zM closes them all.
  expect(await frame(120, 24, [...ON_PARENT, "z", "a", "z", "a"], withSubs())).not.toContain("DEV-12")
  const all = await frame(120, 24, ["b", "z", "R"], withSubs())
  expect(all).toContain("DEV-12")
  expect(await frame(120, 24, ["b", "z", "R", "z", "M"], withSubs())).not.toContain("DEV-12")
})

test("zo on an issue with no sub-issues says so; z keys don't approve or review", async () => {
  const f = await frame(120, 20, ["b", "z", "o"], withSubs())
  expect(f).toContain("DEV-2 has no sub-issues · C makes one")
})

test("folds work in the narrow list too", async () => {
  const f = await frame(60, 24, ["b", "j", "j", "j", "z", "o"], withSubs()) // one list: DEV-2, DEV-31, DEV-3, DEV-10
  console.log(f)
  expect(f).toMatch(/◐ In Progress 2/)
  expect(f).toMatch(/▾ Sub-issues and folds/)
  expect(f).toMatch(/◐ DEV-12/)
})

test("a parent's thread lists its sub-issues, a sub-issue's names its parent; enter opens one", async () => {
  const parent = await frame(100, 20, [...ON_PARENT, "return"], withSubs())
  console.log(parent)
  expect(parent).toMatch(/Sub-issues 3\s+DEV-11\s+Parent label · Done/)
  expect(parent).toMatch(/DEV-13\s+Count the children · Todo/)
  expect(parent).not.toContain("DEV-14")
  const child = await frame(100, 20, [...ON_PARENT, "return", "r", "r", "return"], withSubs())
  console.log(child)
  expect(child).toContain("DEV-12  Fold keys")
  expect(child).toMatch(/Part of\s+DEV-10\s+Sub-issues and folds · In Progress/)
  expect(child).toContain("In Progress · screen") // its project is its parent's
})

test("C makes a sub-issue: in its parent's team, labelled parent=, shown under its opened parent", async () => {
  const made = withSubs()
  const f = await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  console.log(f)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "10" } }]) // DEV-10 names no repo
  expect(f).toMatch(/▾ Sub-issues and folds/)
  expect(f).toMatch(/○ DEV-8/)
  expect(f).toContain("DEV-8 is a sub-issue of DEV-10")
  // A backlog parent's sub-issue waits in the backlog with it; a done one takes none.
  await frame(120, 30, ["b", "]", "C", "N", "e", "w", "return"], made)
  expect(asked(made)[1]).toEqual({ text: "New", labels: { parent: "6", status: "backlog" } })
  const done = await frame(120, 30, ["b", "l", "l", "l", "C"], made)
  expect(done).toContain("DEV-5 is done: more work is a follow-up issue, not a sub-issue")
})

test("C copies the parent's repo, so the sub-issue's agent works where the parent's branch is", async () => {
  const made = withSubs({ "10": { repo: "lab" } })
  await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "10", repo: "lab" } }])
})

test("C on a Home Needs-you row makes a sub-issue of its issue", async () => {
  const made = withSubs()
  const f = await frame(120, 30, ["C"], made)
  expect(f).toContain("New sub-issue of DEV-3 Message field keeps history")
  await frame(120, 30, ["C", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "3" } }])
})
