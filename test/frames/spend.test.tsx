// What agents spent, as the screen shows it (DEV-16807): a Done issue's in its thread's header and at
// the end of its landing's line, and the month so far beside Home's Projects heading, against the
// budgets. Over transcripts in the tests' own folders (test/preload.ts), counted after the frame that
// asks, so each test lets the screen settle.
import {
  beforeEach,
  expect,
  test,
} from "bun:test"
import { join } from "node:path"
import { landedLabels } from "../../src/notes"
import { claudeFolder } from "../../src/spend"
import { forgetUsage } from "../../src/usage"
import { ROOT } from "../../src/worktrees"
import { message } from "../fakes"
import {
  claudeReply,
  claudeUser,
  temp,
  writeTranscript,
} from "../transcripts"
import {
  ago,
  config,
  filled,
  HOUR,
  old,
  typed,
} from "./screen"

const M = 1_000_000

beforeEach(() => {
  process.env.BOARD_SCREEN_STATE = temp("spend-frames")
  forgetUsage()
})

/** DEV-7, Done and landed, its worker's and reviewer's transcripts in its worktree (config.cwd is /tmp). */
function spent(branch: string) {
  const made = filled()
  const now = new Date().toISOString() // this month's, for Home
  const wt = join(ROOT, "tmp", branch)
  const at = (name: string) => join(process.env.BOARD_CLAUDE_PROJECTS!, claudeFolder(wt), name)
  writeTranscript(at("w.jsonl"), [claudeUser("You're working on DEV-7: Add a .gitignore", now), claudeReply("m1", "claude-opus-5-5", { input: M / 2 }, now)])
  writeTranscript(at("r.jsonl"), [claudeUser("You're reviewing DEV-7: Add a .gitignore", now), claudeReply("m2", "claude-opus-5-5", { output: M / 20 }, now)])
  made.store.put(
    old("7", "Add a .gitignore", { project: "screen", status: "done", agent: "claude", branch }),
    message("70", "7", "**Approved and merged**", landedLabels({ base: "main", from: "a", to: "b", was: "c", commits: 2, test: null, pushed: false, already: false }, "claude"), { createdAt: ago(HOUR) }),
  )
  return made
}

test("a Done issue's thread: what it cost in the header, its review's part, and at the end of its landing's line", async () => {
  for (const width of [80, 120]) {
    const f = await typed(width, 20, ["b", "l", "l", "l", "return", "settle"], spent(`issue-cost-${width}`))
    console.log(f)
    expect(f).toContain("~$3.00 (review ~$1.00)")
    expect(f).toContain("merged into main (2 commits) · ~$3.00")
  }
})

test("Home: the month so far beside Projects, against the API's budget; none without anything billed", async () => {
  const f = await typed(120, 24, ["settle"], spent("issue-cost-home"), {}, { ...config, budgets: { api: 300 } })
  console.log(f)
  expect(f).toMatch(/Projects\s+this month ~\$3\.00 of \$300 · \$297 left/)
  const none = await typed(120, 24, ["settle"], filled())
  expect(none).not.toContain("this month")
})
