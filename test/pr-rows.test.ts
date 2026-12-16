// The PRs tab's rows (src/ui/pr-rows.ts, DEV-12729): who has each PR, its one mark, what the search
// matches, and the detail pane's lines; and the two fields the open PRs' read adds for it.
import {
  expect,
  test,
} from "bun:test"
import {
  type Pr,
  prOf,
} from "../src/github"
import type { Issue } from "../src/model"
import {
  detailLines,
  failedRuns,
  githubMark,
  grouped,
  groupOf,
  markOf,
  prMatches,
  prNumbers,
  type PrRow,
} from "../src/ui/pr-rows"

const REPO = { host: "github.com", owner: "acme", name: "app" }
const pr = (o: Partial<Pr> = {}): Pr => ({
  number: 14,
  url: "https://github.com/acme/app/pull/14",
  title: "Add a retry",
  state: "open",
  draft: false,
  head: "eng-482-add-a-retry",
  headSha: "abc",
  body: "",
  base: "main",
  mergeable: "clean",
  behind: false,
  headBy: null,
  checks: [],
  reviews: [],
  author: "jacob",
  mergedBy: null,
  updatedAt: null,
  ...o,
})
const issue = (o: Partial<Issue> = {}) => ({ id: "31", key: "DEV-31", status: "review", review: "pr", agent: "claude", waitingYou: false, pr: { number: 14, state: "ready", at: null, by: null, count: 1, feedback: null, theirs: null }, ...o }) as Issue
const pass = (name: string) => ({ name, state: "pass" as const, at: null, url: null, runId: 1, workflow: "CI" })
const fail = (name: string, runId: number | null = 7) => ({ name, state: "fail" as const, at: null, url: null, runId, workflow: "CI" })
const running = (name: string) => ({ name, state: "pending" as const, at: null, url: null, runId: 1, workflow: "CI" })
const row = (p: Pr, i: Issue | null = null): PrRow => {
  const group = groupOf(p, i)
  return { group, id: `x#${p.number}`, issue: i, key: "github.com/acme/app", mark: markOf(group, p, i, false, "⠹"), name: "app", pr: p, repo: REPO }
}

test("who has it: back in progress is the worker's; a draft or one waiting on him is his; the rest the team's; none named, not the board's", () => {
  expect(groupOf(pr({ draft: true }), issue())).toBe("yours")
  expect(groupOf(pr(), issue({ waitingYou: true }))).toBe("yours")
  expect(groupOf(pr({ draft: true }), issue({ status: "progress" }))).toBe("worker") // x on the draft: the worker fixes it
  expect(groupOf(pr(), issue())).toBe("team")
  expect(groupOf(pr({ draft: true }), null)).toBe("other")
  // Without pr.state the issue has no PR of its own: the first on `pr` is a teammate's that closes it
  // (review 1), the team's whether the issue is in progress, waits on him, or the PR is a draft.
  const linked = (o: Partial<Issue>) => issue({ pr: { number: 14, state: null, at: null, by: null, count: 1, feedback: null, theirs: null }, ...o })
  expect(groupOf(pr(), linked({ status: "progress" }))).toBe("team")
  expect(groupOf(pr(), linked({ waitingYou: true }))).toBe("team")
  expect(groupOf(pr({ draft: true }), linked({}))).toBe("team")
  // Its own closed without merging, while it waits on him, is his.
  expect(groupOf(pr({ state: "closed" }), issue({ pr: { number: 14, state: "closed", at: null, by: "sam", count: 1, feedback: null, theirs: null } }))).toBe("yours")
  expect(markOf("yours", pr({ state: "closed" }), issue(), false, "⠹").s).toBe("● closed")
  // Teammates' feedback with its worker's view, waiting for his go (DEV-12718): his, ● feedback.
  const waits = issue({ pr: { number: 14, state: "ready", at: null, by: null, count: 1, feedback: { at: "2026-12-15T12:05:00Z", what: "sam asked for changes on PR #14" }, theirs: null } })
  expect(groupOf(pr(), waits)).toBe("yours")
  expect(markOf("yours", pr(), waits, false, "⠹").s).toBe("● feedback")
  // A PR the issue only links (a teammate's, DEV-12726) is the team's, a draft or not, whatever the issue is at.
  expect(groupOf(pr({ number: 21, draft: true }), issue({ status: "progress" }))).toBe("team")
  expect(groupOf(pr({ number: 21 }), issue({ waitingYou: true }))).toBe("team")
})

test("one mark, the first that applies: draft, conflicts, a failed check, changes, running, approved, who it waits on", () => {
  expect(githubMark(pr({ draft: true, mergeable: "conflict" })).s).toBe("◌ draft")
  expect(githubMark(pr({ mergeable: "conflict", checks: [fail("test")] })).s).toBe("✕ conflicts")
  expect(githubMark(pr({ checks: [fail("test")], reviews: [{ id: "1", by: "lee", state: "approved", at: null }] })).s).toBe("✕ checks")
  expect(githubMark(pr({ checks: [running("test")], reviews: [{ id: "1", by: "sam", state: "changes", at: null }] })).s).toBe("✕ sam")
  expect(githubMark(pr({ checks: [running("test")], reviews: [{ id: "1", by: "lee", state: "approved", at: null }] })).s).toBe("◌ checks")
  expect(githubMark(pr({ checks: [pass("test")], reviews: [{ id: "1", by: "lee", state: "approved", at: null }] }))).toEqual({ s: "✓ approved", tone: "ok" })
  expect(githubMark(pr({ requested: ["sam", "lee"] })).s).toBe("◇ sam +1")
  expect(githubMark(pr()).s).toBe("◇ team")
  // His and the worker's marks don't go by GitHub.
  expect(markOf("yours", pr({ draft: true }), issue(), false, "⠹")).toEqual({ s: "● draft", tone: "you" })
  expect(markOf("yours", pr(), issue({ waitingYou: true }), false, "⠹").s).toBe("● feedback")
  expect(markOf("worker", pr(), issue({ status: "progress" }), true, "⠹")).toEqual({ s: "⠹ claude", tone: "working" })
  expect(markOf("worker", pr(), issue({ status: "progress" }), false, "⠹").s).toBe("◇ claude")
})

test("the search: a number, or every word in the key, title, branch or author", () => {
  const r = row(pr(), issue())
  expect(prMatches(r, "#14")).toBe(true)
  expect(prMatches(r, "14")).toBe(true)
  expect(prMatches(r, "31")).toBe(true) // the board's number
  expect(prMatches(r, "15")).toBe(false)
  expect(prMatches(r, "retry dev-31")).toBe(true)
  expect(prMatches(r, "eng-482")).toBe(true)
  expect(prMatches(r, "jacob")).toBe(true)
  expect(prMatches(r, "eslint")).toBe(false)
  expect(prNumbers("14, 17")).toEqual([14, 17])
  expect(prNumbers(null)).toEqual([])
})

test("groups in order, newest first in each, the empty ones left out", () => {
  const own = (n: number) => issue({ pr: { number: n, state: "ready", at: null, by: null, count: 1, feedback: null, theirs: null } })
  const g = grouped([row(pr({ number: 11 }), own(11)), row(pr({ number: 15 })), row(pr({ number: 12 }), own(12)), row(pr({ number: 14, draft: true }), own(14))])
  expect(g.map((x) => [x.name, x.rows.map((r) => r.pr.number)])).toEqual([
    ["Yours", [14]],
    ["With the team", [12, 11]],
    ["Not from the board", [15]],
  ])
})

test("the detail: each failure and running check by name then the passes, reviews and who's still asked, a conflict, gc's warning", () => {
  const p = pr({ checks: [fail("test", 7), fail("e2e", 7), running("lint"), pass("build")], reviews: [{ id: "1", by: "sam", state: "changes", at: null }], requested: ["sam", "lee"], mergeable: "conflict" })
  const lines = detailLines(row(p, issue()), () => "In Review").map((l) => `${l.label ?? ""}|${l.s}`)
  expect(lines).toEqual([
    "|#14 Add a retry",
    "|DEV-31 · In Review · claude",
    "|eng-482-add-a-retry → main",
    "|",
    "Checks|✕ test failed",
    "|✕ e2e failed",
    "|◌ lint running",
    "|✓ 1 passed",
    "Review|✕ sam asked for changes",
    "|◇ waiting on lee",
    "Merge|✕ conflicts with main",
    "By|jacob (the runner)",
    "|",
    "|gc re-runs the failed checks: a re-run",
    "|replays the old event, so it only helps",
    "|a flaky check",
  ])
  expect(failedRuns(p)).toEqual([7]) // one run, re-run once
  expect(failedRuns(pr({ checks: [fail("ci/legacy", null)] }))).toEqual([]) // a commit status: no run to re-run
  // Only the issue's own PR is the runner's: a linked one is credited to its author alone (review 1).
  const by = (r: PrRow) => detailLines(r, () => "").find((l) => l.label === "By")!.s
  expect(by(row(pr({ author: "renovate" }), issue({ pr: { number: 14, state: null, at: null, by: null, count: 1, feedback: null, theirs: null } })))).toBe("renovate")
  expect(by(row(pr({ number: 21, author: "sam" }), issue()))).toBe("sam")
  expect(by(row(pr(), issue()))).toBe("jacob (the runner)")
  const none = detailLines(row(pr({ mergeable: null })), () => "")
  expect(none.map((l) => l.s)).toContain("not from the board · app")
  expect(none.map((l) => l.s)).toContain("◌ GitHub is working it out")
  expect(none.map((l) => l.s)).toContain("none asked yet")
})

test("the open PRs' read gives when each was opened and who's asked to review it", () => {
  // Users only: a team's name would need read:org (review 1), so a team asked reads as no one, ◇ team.
  const p = prOf({ number: 3, createdAt: "2026-12-15T10:00:00Z", reviewRequests: { nodes: [{ requestedReviewer: { login: "sam" } }, { requestedReviewer: {} }, { requestedReviewer: null }] } })
  expect(p.createdAt).toBe("2026-12-15T10:00:00Z")
  expect(p.requested).toEqual(["sam"])
  // A read that doesn't ask (a tracked one) has neither.
  expect("requested" in prOf({ number: 3 })).toBe(false)
})
