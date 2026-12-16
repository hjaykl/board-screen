// Events in the thread (DEV-608): each a line in its own colour, with what's folded under it.
import {
  expect,
  test,
} from "bun:test"
import {
  APPROVE,
  CHANGES,
  frame,
  HANDOFF,
  withThread,
} from "./screen"

// An event's time is `23:01` today and `14 Dec 23:01` before (src/events.ts clock), and these replies are
// an hour old: the patterns take both, or the tests fail in the hour after midnight.
test("the thread's events are lines in their own colour: hand-off, verdicts, approval and merge as one (DEV-608)", async () => {
  const made = withThread(
    [
      ["39", "Approved.", {}], // from before: no label, so it stays a message
      HANDOFF,
      CHANGES,
      ["42", "Added the backlog's empty state.", { author: "claude", kind: "summary" }],
      APPROVE,
      ["44", "Approved.", { kind: "approval", by: "jacob" }],
      ["45", "**Approved and merged**: issue-4 rebased onto main, the tests passed, and main fast-forwarded to abc1234 (3 commits).", { author: "runner", kind: "merged", by: "jacob", into: "main", commits: "3" }],
    ],
    { project: "screen", status: "done" },
  )
  const f = await frame(120, 40, ["j", "j", "j", "/", "4", "return", "return"], made)
  console.log(f)
  expect(f).toMatch(/jacob\s+1h\s*\n\s*Approved\./) // the old one, a message as before
  expect(f).toMatch(/◑ claude: ready for review · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ summary: Empty states for every view/)
  expect(f).toMatch(/✕ pi asked for changes \(review 1\) · sent to the worker · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ findings: the backlog's empty state is missing/)
  expect(f).toMatch(/✓ pi approved \(review 2\) · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ findings: Checked the backlog/)
  expect(f).toMatch(/✓ you approved · merged into main \(3 commits\) · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f.match(/you approved/g)).toHaveLength(1) // the approval and its landing are one line
  expect(f).not.toContain("Changes requested") // the head is the line now, not a message
})

test("enter on a focused event opens what's folded under it, and folds it again (DEV-608)", async () => {
  const made = () => withThread([HANDOFF, CHANGES])
  const closed = await frame(120, 30, ["j", "return", "{"], made())
  console.log(closed)
  expect(closed).toMatch(/▸ findings: the backlog's empty state is missing.*enter opens/)
  const open = await frame(120, 30, ["j", "return", "{", "return"], made())
  console.log(open)
  expect(open).toMatch(/▾ findings\s+enter folds[^\n]*\n.*the backlog's empty state is missing \(src\/ui\/app\.tsx:900\)/)
  expect(open).not.toContain("▸ findings")
  const again = await frame(120, 30, ["j", "return", "{", "return", "return"], made())
  expect(again).toContain("▸ findings")
})

test("a long fold opened at the end of the thread shows from its event line down (DEV-10407)", async () => {
  const many = Array.from({ length: 14 }, (_, k) => `- finding ${k + 1}`).join("\n")
  const made = withThread([HANDOFF, [CHANGES[0], `**Changes requested** (review 1 of 2): sent to the worker\n\n${many}`, CHANGES[2]]])
  const open = await frame(120, 20, ["j", "return", "{", "return"], made)
  console.log(open)
  expect(open).toMatch(/✕ pi asked for changes \(review 1\)/)
  expect(open).toContain("▾ findings")
  expect(open).toMatch(/- finding 1 /)
  expect(open).not.toContain("finding 14")
})

test("a failed merge is an error line saying why; the approval before it stays its own line (DEV-608)", async () => {
  const made = withThread([
    HANDOFF,
    ["44", "Approved.", { kind: "approval", by: "jacob" }],
    ["45", "**Approved, but it didn't merge**: the rebase onto main conflicts. Nothing landed. It's back In Progress.", { author: "runner", kind: "merge-failed", why: "the rebase onto main conflicts" }],
    // From before the why label: taken from the text.
    ["46", "**Approved, but it didn't merge**: main moved while it was tested. Nothing landed. It stays in your review.", { author: "runner", kind: "merge-failed" }],
  ])
  const f = await frame(120, 30, ["j", "return"], made)
  console.log(f)
  expect(f).toMatch(/✓ you approved · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f).toMatch(/✕ didn't merge: the rebase onto main conflicts · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f).toMatch(/✕ didn't merge: main moved while it was tested · (?:\d+ \w+ )?\d\d:\d\d/)
})
