// An issue in review: the keys of Jacob's review, and what its row, its card and its thread say of the
// verdict, the approval and the pull request.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { message } from "../fakes"
import {
  ago,
  APPROVE,
  CHANGES,
  config,
  filled,
  frame,
  HANDOFF,
  HOUR,
  old,
  type Said,
  withThread,
} from "./screen"

test("an issue in Jacob's review says how to approve, request changes, diff or ask", async () => {
  const f = await frame(120, 16, ["j", "return"])
  console.log(f)
  // The state line says whose it is; the keys are on the bottom line, the review's first (DEV-10160).
  expect(f).toMatch(/In Review · screen · ● your review +\n/)
  expect(f).toContain(" a approve · x request changes · gd diff · i write · j/k scroll · ? keys")
})

test("x in Jacob's review opens the field for what to change", async () => {
  const f = await frame(120, 16, ["j", "return", "x"])
  console.log(f)
  expect(f).toMatch(/What should \S+ change\?/)
  expect(f).toContain("write what to change · enter sends it back · ctrl+g editor · esc cancel")
})

test("a on an issue with nothing to land, after the reviewer asked for changes, asks before Done (DEV-10450)", async () => {
  const { store, watcher, actions } = filled()
  store.put(message("41", "4", "**Changes requested** (review 1)", { author: "pi", kind: "review", verdict: "changes" }, { createdAt: ago(HOUR) }))
  const approved: string[] = []
  actions.approve = async (i) => approved.push(i.key) > 0
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} />, { width: 80, height: 16 })
  const press = async (k: string) => {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
  }
  for (const k of ["j", "return", "a"]) await press(k) // DEV-4, with no branch
  expect(s.captureCharFrame()).toContain("? nothing to land, and the reviewer asked for changes: Done anyway? y yes")
  await press("n")
  expect(approved).toEqual([])
  for (const k of ["a", "y"]) await press(k)
  expect(approved).toEqual(["DEV-4"])
  s.renderer.destroy()
})

test("an In Review card says ● you alone: the reviewer's verdict is on Home and in the thread (DEV-608, DEV-10158)", async () => {
  const approved = withThread([HANDOFF, APPROVE])
  const card = await frame(200, 16, ["b"], approved)
  console.log(card)
  expect(card).toMatch(/DEV-4\s+● you\s/)
  expect(card).not.toContain("✓ pi")
  expect(await frame(120, 24, [], withThread([HANDOFF, APPROVE]))).toContain("✓ pi approved")
  const last: Said = ["43", "**Changes requested** (review 2 of 2): no agreement after 2 reviews, so it's yours\n\n- still missing", { author: "pi", kind: "review", verdict: "changes", round: "2", to: "you" }]
  expect(await frame(200, 16, ["b"], withThread([HANDOFF, CHANGES, last]))).not.toContain("✕ pi")
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, CHANGES, last]))).toMatch(/Empty states\s+● you\s*$/m)
  // In review with nothing else to say, the verdict is the one mark.
  // Its round is out of the project's review.rounds (DEV-15154): 4 unless set.
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, last], { project: "screen", status: "review" }))).toMatch(/DEV-4\s+✕ pi 2\/4/)
  const two = withThread([HANDOFF, last], { project: "screen", status: "review" })
  two.store.relabel("1", { "review.rounds": "2" })
  expect(await frame(120, 16, ["b"], two)).toMatch(/DEV-4\s+✕ pi 2\/2/)
  // Handed off again since: the old verdict says nothing, so the card is there with no mark.
  const stale = await frame(120, 16, ["b"], withThread([HANDOFF, CHANGES, ["42", "Fixed.", { author: "claude", kind: "summary" }]], { project: "screen", status: "review" }))
  expect(stale).toMatch(/Empty states/)
  expect(stale).toMatch(/DEV-4 +DEV-5/) // nothing between its key and the next column
  expect(stale).not.toContain("✕ pi")
  // Nothing on a card that isn't in review: the card is there with its own mark, and no verdict.
  // (verdictOf in src/ui/app.tsx and oneMark in src/ui/board.tsx both hold this; it takes both gone to fail.)
  const working = await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], { project: "screen", status: "progress", agent: "claude" }))
  expect(working).toMatch(/DEV-4\s+◇ claude\s/)
  expect(working).not.toContain("✓ pi")
})

test("a review waiting for room says so on its card and in its thread (DEV-13287)", async () => {
  const labels = { project: "screen", status: "review", review: "agent", "review.due": "2026-12-15T10:00:00.000Z" }
  expect(await frame(120, 16, ["b"], withThread([HANDOFF], labels))).toMatch(/DEV-4\s+◌ reviewer waits\s/)
  expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF], labels))).toContain("◌ reviewer starts when one of screen's 3 agents finishes")
  // once its reviewer runs it's reviewing, not waiting
  expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF], { ...labels, "review.block": "block:rev", "review.at": new Date().toISOString() }))).not.toContain("reviewer starts when")
})

test("approved with pull requests on, the card says ◇ PR and the thread that it waits for one (DEV-12608)", async () => {
  // review=team is review=pr before DEV-12608, read as it for one release.
  for (const review of ["pr", "team"]) {
    const labels = { project: "screen", status: "review", review }
    expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], labels))).toMatch(/DEV-4\s+◇ PR\s/)
    expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], labels))).toMatch(/DEV-4 Empty states\s+◇ PR/)
    expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF, APPROVE], labels))).toContain("◇ approved: waits for its pull request")
  }
})

test("an approval standing through a fix shows on the card and in the thread, until it's gone (DEV-10841)", async () => {
  const at = new Date().toISOString()
  const fixing = { project: "screen", status: "progress", agent: "claude", approved: "jacob", "approved.at": at }
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4\s+◇ claude ✓ you/)
  // Beside the reviewer's verdict, while the landing waits for the worker's turn to end.
  const passed = { ...fixing, status: "review", review: "handoff" }
  expect(await frame(160, 16, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4\s+◌ to merge ✓ you\s/)
  // The narrow list too.
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4 Empty states\s+◇ claude ✓ you/)
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4 Empty states\s+◌ to merge ✓ you\s*\n/)
  // The thread says it on its state line.
  for (const width of [80, 120]) {
    const thread = await frame(width, 30, ["j", "return"], withThread([HANDOFF, APPROVE], { ...fixing, waiting: "you" }))
    console.log(thread)
    expect(thread).toMatch(/● your turn · ✓ your approval stands \(\d\d:\d\d\)/)
  }
  const { approved: _, "approved.at": __, ...without } = fixing
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], without))).not.toContain("✓ you")
})

// DEV-12691: a draft PR and one closed without merging are his, on old issues: the rows say so in
// full and are as old as the PR's move (pr.at), not the issue.
test("a draft or closed PR's row says so in full, as old as its PR's move", async () => {
  const made = filled()
  const PR = { project: "screen", status: "review", review: "pr", agent: "claude" }
  made.store.put(
    old("7", "Retry the fetch", { ...PR, pr: "14", "pr.state": "draft", "pr.at": ago(120e3) }, { createdAt: ago(12 * 24 * HOUR) }),
    old("8", "Parse dates", { ...PR, pr: "15", "pr.state": "closed", "pr.at": ago(300e3) }, { createdAt: ago(12 * 24 * HOUR) }),
  )
  for (const width of [80, 120]) {
    const f = await frame(width, 18, [], made)
    expect(f).toMatch(/DEV-7\s+Retry the fetch\s+● draft PR #14: mark it ready\s+2m/)
    expect(f).toMatch(/DEV-8\s+Parse dates\s+● PR #15 closed without merging\s+5m/)
    // Oldest first: DEV-3's reply has waited an hour, longer than either.
    const lines = f.split("\n")
    const row = (key: string) => lines.findIndex((l) => l.includes(key))
    expect(row("DEV-3")).toBeLessThan(row("DEV-8"))
    expect(row("DEV-8")).toBeLessThan(row("DEV-7"))
  }
})
