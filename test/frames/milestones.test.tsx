// Milestones (DEV-13974): on Home, in a project's view and a thread's header, picking one (M), and the
// filter by one.
import {
  expect,
  test,
} from "bun:test"
import { act } from "react"
import { message } from "../fakes"
import {
  ago,
  filled,
  frame,
  HOUR,
} from "./screen"

/** filled(), with three milestones in Board screen's thread: Setup (DEV-5, done: finished), Work
 *  laptop (DEV-2 and DEV-3: current), Release (none yet); DEV-6 names one the project doesn't define. */
function withMilestones() {
  const made = filled()
  made.store.put(
    message("50", "1", "Setup\nDone when: it runs", { kind: "milestone", milestone: "setup", order: "1" }, { createdAt: ago(3 * HOUR) }),
    message("51", "1", "Work laptop\nDone when: the PR flow runs on the work laptop", { kind: "milestone", milestone: "work-laptop", order: "2" }, { createdAt: ago(3 * HOUR) }),
    message("52", "1", "Release", { kind: "milestone", milestone: "release", order: "3" }, { createdAt: ago(3 * HOUR) }),
  )
  made.store.relabel("5", { milestone: "setup" })
  made.store.relabel("2", { milestone: "work-laptop" })
  made.store.relabel("3", { milestone: "work-laptop" })
  made.store.relabel("6", { milestone: "typo" })
  return made
}

test("Home's project line shows its current milestone and its progress, at 80 and 120 columns", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 20, [], withMilestones())
    console.log(f)
    expect(f).toMatch(/Board screen\s+1\/5\s+● 2 you\s+◆ Work laptop · 0\/2/)
    expect(f).not.toContain("Setup") // finished: not the current one
  }
  // A project with no milestones shows none, as before.
  expect(await frame(80, 20)).not.toContain("◆")
})

test("a project's view lists its milestones in order with their progress, the current one marked, an unknown one shown", async () => {
  const wide = await frame(120, 20, ["j", "j", "return"], withMilestones())
  console.log(wide)
  expect(wide).toContain("✓ Setup · 1/1   ◆ Work laptop · 0/2   ◇ Release · 0/0   ✕ typo (unknown) · 0/1")
  // The milestones aren't the project's update: that's still none.
  expect(wide).toContain("No update yet.")
  expect(wide).toMatch(/Todo.*In Progress.*In Review.*Done/)
  const narrow = await frame(80, 20, ["j", "j", "return"], withMilestones())
  console.log(narrow)
  expect(narrow).toContain("✓ Setup · 1/1   ◆ Work laptop · 0/2   ◇ Release · 0/0")
  expect(narrow).toMatch(/Todo.*In Progress/)
})

test("a thread's header shows its issue's milestone; an unknown one says so", async () => {
  const f = await frame(120, 18, ["b", "return"], withMilestones())
  console.log(f)
  expect(f).toMatch(/Todo · screen · ◆ Work laptop · /)
  const narrow = await frame(80, 18, ["b", "return"], withMilestones())
  console.log(narrow)
  expect(narrow).toContain("◆ Work laptop")
  const backlog = await frame(120, 18, ["b", "]", "return"], withMilestones())
  console.log(backlog)
  expect(backlog).toContain("✕ typo (unknown)")
})

test("M picks the issue's milestone from its project's, in order with their progress; enter puts it there", async () => {
  const made = withMilestones()
  const f = await frame(100, 24, ["b", "M"], made)
  console.log(f)
  expect(f).toContain("Which of Board screen's milestones is DEV-2 for?")
  expect(f).toMatch(/▌● ◆ Work laptop · 0\/2/) // on the one it's in
  expect(f).toContain("✓ Setup · 1/1")
  expect(f).toContain("no milestone")
  expect(f).toContain("j/k choose · enter puts it there · esc cancel")
  await frame(100, 24, ["b", "M", "j", "return"], made)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(made.store.labels("2").milestone).toBe("release")
  await frame(100, 24, ["b", "M", "j", "j", "j", "return"], made)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(made.store.labels("2").milestone).toBeUndefined()
  // An issue with no project, or a project with no milestones: a note, no picker.
  const none = await frame(100, 24, ["b", "M"])
  console.log(none)
  expect(none).toContain('screen has no milestones yet: issue milestone new screen "name" makes one')
})

test("the filter row narrows by milestone: the project's in order, then no milestone", async () => {
  // f, then l three times: team, project, repo, milestone; j: the first, Setup; j: Work laptop.
  const f = await frame(120, 24, ["j", "j", "return", "f", "l", "l", "l", "j", "j", "return"], withMilestones())
  console.log(f)
  expect(f).toContain("milestone Work laptop")
  expect(f).toContain("Write the README")
  expect(f).toContain("Message field keeps")
  expect(f).not.toContain("Empty states")
  const picker = await frame(80, 24, ["j", "j", "return", "f", "l", "l", "l"], withMilestones())
  console.log(picker)
  expect(picker).toContain("Show which milestone?")
  expect(picker).toMatch(/Setup[\s\S]*Work laptop[\s\S]*Release[\s\S]*typo ✕ unknown[\s\S]*no milestone/)
})

test("a long milestone name is cut, never its progress, on Home, the project's line and the picker (DEV-13974 review 1)", async () => {
  const long = () => {
    const made = withMilestones()
    made.store.put(message("51", "1", "PR flow on the work laptop, end to end\nDone when: it runs", { kind: "milestone", milestone: "work-laptop", order: "2" }, { createdAt: ago(3 * HOUR) }))
    return made
  }
  const home = await frame(80, 20, [], long())
  console.log(home)
  expect(home).toMatch(/◆ PR flow on the[^·\n]*… · 0\/2/)
  const view = await frame(80, 20, ["j", "j", "return"], long())
  console.log(view)
  expect(view).toMatch(/✓ Setup · 1\/1 {3}◆ PR flow on the work laptop, end to end · 0\/2/)
  const narrow = await frame(60, 20, ["j", "j", "return"], long())
  console.log(narrow)
  expect(narrow).toMatch(/◆ PR flow[^·\n]*… · 0\/2/)
  expect(narrow).not.toContain("Release") // what comes after a cut one goes
  const picker = await frame(40, 24, ["b", "M"], long())
  console.log(picker)
  expect(picker).toMatch(/◆ PR flow[^·\n]*… · 0\/2/)
})

test("at 80 columns, a milestone filter and a search keep the search's count whole (DEV-13974 review 1)", async () => {
  // All issues, milestone Work laptop (f, l three times, j j), then / e.
  const f = await frame(80, 24, ["b", "f", "l", "l", "l", "j", "j", "return", "/", "e", "return"], withMilestones())
  console.log(f)
  expect(f).toMatch(/milestone Work laptop \(Board…?[^\n]*\/ e {2}2 found/)
  expect(f).toContain("Write the README")
  expect(f).not.toContain("Empty states")
  // In a project too, where the project is set as well.
  const p = await frame(80, 24, ["j", "j", "return", "f", "l", "l", "l", "j", "j", "return", "/", "e", "return"], withMilestones())
  console.log(p)
  expect(p).toMatch(/project Board screen · milestone Work laptop[^\n]*\/ e {2}2 found/)
})
