// An issue's pull request on the screen (DEV-12700; DEV-12564's proposal, sections 2 and 4): the card's
// mark says whose move it is (● PR #14 his draft, ◇ PR #14 the team's, ● PR #14 closed, ◇ 2 PRs), Needs
// you names who made it a draft again or closed it, and a draft's thread is his review: its state
// line, its bottom line (a ready for review · gx open PR · gd diff · i write to ask), a queuing the
// runner's gh pr ready, gx opening the PR, x asking for changes. At 80 and 120 columns; npm test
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
import type { Labels } from "../fakes"
import {
  ago,
  APPROVE,
  filled,
  frame,
  HANDOFF,
  old,
  type Said,
  typed,
  withThread,
} from "./screen"

const PR_URL = "https://github.com/acme/app/pull/14"
const PR = { project: "screen", status: "review", review: "pr", agent: "claude" }
/** The runner's event: DEV-4's draft PR #14 opened, its address folded under the line. */
const OPENED: Said = ["44", `**You approved: draft PR #14 opened**: ${PR_URL}\n\neng-482-empty-states rebased onto origin/main, tests passed, and pushed (3 commits). It's yours until you mark it ready for review.`, { author: "runner", kind: "pr", event: "opened", pr: "14", url: PR_URL, commits: "3" }]
/** After it, a reply with a link of its own: gx still opens the PR. */
const LATER: Said = ["45", "The empty states follow https://example.com/brief", { author: "claude" }]

/** DEV-4 at review=pr, its PR #14 as `labels` say. */
const draft = (labels: Labels = {}) => withThread([HANDOFF, APPROVE, OPENED, LATER], { ...PR, pr: "14", "pr.state": "draft", "pr.at": ago(60e3), ...labels })

beforeEach(() => {
  for (const q of pending()) done(q)
})

test("the card says whose move it is: ● PR #14 his draft, ◇ PR #14 the team's, ● closed, ◇ 2 PRs", async () => {
  const made = filled()
  made.store.put(
    old("7", "Retry the fetch", { ...PR, pr: "14", "pr.state": "draft" }),
    old("8", "Parse dates", { ...PR, pr: "15", "pr.state": "ready" }),
    old("9", "Rename the keys", { ...PR, pr: "16", "pr.state": "closed", "pr.by": "sam" }),
    old("10", "Split the upload", { ...PR, pr: "17,21", "pr.state": "ready" }),
  )
  const narrow = await frame(80, 24, ["b"], made)
  console.log(narrow)
  expect(narrow).toMatch(/DEV-7\s+● PR #14/)
  expect(narrow).toMatch(/DEV-8\s+◇ PR #15/)
  expect(narrow).toMatch(/DEV-9\s+● closed/) // its short form: the key, the shape and the word read whole
  expect(narrow).toMatch(/DEV-10 ◇ 2 PRs/)
  const wide = await frame(120, 24, ["b"], made)
  console.log(wide)
  expect(wide).toMatch(/DEV-7\s+● PR #14\s/)
  expect(wide).toMatch(/DEV-8\s+◇ PR #15\s/)
  expect(wide).toMatch(/DEV-9\s+● PR #16 closed/)
  expect(wide).toMatch(/DEV-10 ◇ 2 PRs/)
})

test("Needs you names who made it a draft again, or closed it", async () => {
  const made = filled()
  made.store.put(
    old("7", "Retry the fetch", { ...PR, pr: "14", "pr.state": "draft", "pr.by": "lee", "pr.at": ago(120e3) }),
    old("8", "Parse dates", { ...PR, pr: "15", "pr.state": "closed", "pr.by": "sam", "pr.at": ago(300e3) }),
  )
  for (const width of [80, 120]) {
    const f = await frame(width, 18, [], made)
    console.log(f)
    expect(f).toMatch(/DEV-7\s+Retry the fetch\s+● lee made PR #14 a draft: mark it ready\s+2m/)
    expect(f).toMatch(/DEV-8\s+Parse dates\s+● PR #15 closed without merging \(by sam\)\s+5m/)
  }
})

test("a draft's thread is his review: its state, and a ready for review · gx open PR · gd diff · i write to ask", async () => {
  for (const width of [80, 120]) {
    // From Home: DEV-3's reply is older, so DEV-4's draft is the second row.
    const f = await frame(width, 30, ["j", "return"], draft())
    console.log(f)
    expect(f).toContain("● draft PR #14: mark it ready")
    expect(f).toContain("◇ draft PR #14 opened · 3 commits")
    expect(f).toContain("a ready for review · gx open PR · gd diff · i write to ask · ? keys")
  }
  // Ready, it's the team's: no longer his review, and the line says whose it is.
  const ready = await frame(120, 30, ["b", "l", "l", "return"], draft({ "pr.state": "ready" }))
  console.log(ready)
  expect(ready).toContain("◇ PR #14 is the team's: they review and merge it on GitHub")
  expect(ready).not.toContain("a ready for review")
})

test("a on a draft queues the runner's gh pr ready, and says so; on Home's row too", async () => {
  const thread = await frame(100, 30, ["j", "return", "a"], draft())
  expect(pending().map((q) => q.req)).toMatchObject([{ kind: "prReady", issue: "4" }])
  expect(thread).toContain("marking DEV-4's PR #14 ready for review")
  for (const q of pending()) done(q)
  await frame(100, 30, ["j", "a"], draft())
  expect(pending().map((q) => q.req)).toMatchObject([{ kind: "prReady", issue: "4" }])
})

test("gx opens the PR, whatever came after it; x asks for changes", async () => {
  const opened: string[] = []
  const f = await typed(100, 30, ["j", "return", "g", "x"], draft(), { openUrl: (u) => (opened.push(u), true) })
  expect(opened).toEqual([PR_URL])
  expect(f).toContain(`opened ${PR_URL}`)
  const x = await frame(100, 30, ["j", "return", "x"], draft())
  expect(x).toContain("write what to change")
})
