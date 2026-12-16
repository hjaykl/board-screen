// Teammates' feedback on a pull request on the screen (DEV-12718): with its worker's view in, the issue
// is his: ● PR #14 on its card, a Needs-you row, the view's event in the thread with the feedback and
// the view folded, and its bottom line x make changes · a no changes · i write to ask · gx open PR. x
// opens the field with his go, to send or edit; a says no changes. At 80 and 120 columns; npm test
// draws them again under NO_COLOR, where the shape and the words say it all.
import {
  beforeEach,
  expect,
  test,
} from "bun:test"
import {
  done,
  pending,
} from "../../src/requests"
import {
  ago,
  APPROVE,
  filled,
  frame,
  HANDOFF,
  old,
  type Said,
  withThread,
} from "./screen"

const PR_URL = "https://github.com/acme/app/pull/14"
const WHAT = "sam asked for changes on PR #14"
const PR = { project: "screen", status: "review", review: "pr", agent: "claude", pr: "14", "pr.state": "ready" }
/** The runner's event: sam's review and claude's view of it. */
const VIEWED: Said = [
  "46",
  `**${WHAT}**: ${PR_URL}\n\n## The feedback\n\n**sam** asked for changes:\n\n> Please rename \`go\`.\n\n## claude's view\n\n## Would change\n\n- Rename \`go\` to \`run\`.\n\n## Would push back on\n\nnothing`,
  { author: "runner", kind: "pr", event: "feedback", pr: "14", url: PR_URL, what: `${WHAT} · claude would change 1`, change: "1", "push.back": "0" },
]
/** DEV-4 with feedback waiting for his go. */
const waiting = () => withThread([HANDOFF, APPROVE, VIEWED], { ...PR, "pr.feedback": ago(60e3), "pr.feedback.what": WHAT })

beforeEach(() => {
  for (const q of pending()) done(q)
})

test("the card is his, ● PR #14, and Needs you says what the feedback was", async () => {
  const made = filled()
  made.store.put(old("7", "Retry the fetch", { ...PR, "pr.feedback": ago(120e3), "pr.feedback.what": WHAT }))
  for (const width of [80, 120]) {
    const home = await frame(width, 18, [], made)
    console.log(home)
    expect(home).toMatch(/DEV-7\s+Retry the fet\S*\s+● sam asked for changes on PR #14: x to m/)
    const board = await frame(width, 24, ["b"], made)
    expect(board).toMatch(/DEV-7\s+● PR #14/)
  }
})

test("its thread: the view's event, its state, and x make changes · a no changes · i write to ask · gx open PR", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 30, ["j", "return"], waiting())
    console.log(f)
    expect(f).toContain("◇ sam asked for changes on PR #14 · claude would change 1")
    expect(f).toContain("● sam asked for changes on PR #14: x to make changes, a for none")
    expect(f).toContain("x make changes · a no changes · i write to ask · gx open PR · ? keys")
  }
})

test("x opens the field with his go, to send or edit", async () => {
  const f = await frame(100, 30, ["j", "return", "x"], waiting())
  console.log(f)
  expect(f).toContain("Make the changes you proposed.")
  expect(f).toContain("write what to change")
})

test("a says no changes: the PR is the team's again", async () => {
  const made = waiting()
  const f = await frame(100, 30, ["j", "return", "a"], made)
  expect(f).toContain("no changes for DEV-4: PR #14 is the team's again")
  expect(made.store.labels("4")["pr.feedback"]).toBeUndefined()
  expect(pending()).toEqual([]) // nothing for the runner: no landing, no gh
})
