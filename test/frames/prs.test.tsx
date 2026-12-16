// The PRs tab (DEV-12729; DEV-12564's proposal, section 4): a third tab beside Board and Backlog where a
// project in view has pull requests on, its open PRs grouped by who has each (Yours, With the worker,
// With the team, Not from the board), a row's number, board key, title, one mark and age, and at 120
// columns the detail pane following the selection. Its keys (enter, gx, a, gc, j k, [ ], /), and its
// poll: gh only while the tab is open. Over a fake gh; npm test draws them again under NO_COLOR.
import {
  beforeEach,
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import {
  type GhRun,
  GitHub,
  type Repo,
} from "../../src/github"
import {
  done,
  pending,
} from "../../src/requests"
import { App } from "../../src/ui/app"
import {
  ago,
  config,
  filled,
  HOUR,
  old,
} from "./screen"

const REPO: Repo = { host: "github.com", owner: "acme", name: "app" }
const PR = { project: "screen", status: "review", review: "pr", agent: "claude" }

const check = (name: string, conclusion: string | null, run = 42) => ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt: ago(HOUR), detailsUrl: null, checkSuite: { workflowRun: { databaseId: run, workflow: { name: "CI" } } } })
/** An open PR as GitHub's GraphQL gives it, opened `age` ago. */
const node = (n: number, title: string, age: number, o: Record<string, unknown> = {}) => ({
  number: n,
  url: `https://github.com/acme/app/pull/${n}`,
  title,
  body: "",
  state: "OPEN",
  isDraft: false,
  headRefName: `eng-${n}`,
  headRefOid: `sha${n}`,
  baseRefName: "main",
  mergeable: "MERGEABLE",
  createdAt: ago(age),
  updatedAt: ago(age),
  author: { login: "jacob" },
  mergedBy: null,
  latestReviews: { nodes: [] },
  reviewRequests: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [check("test", "SUCCESS"), check("lint", "SUCCESS"), check("build", "SUCCESS")] } } } }] },
  ...o,
})
const OPEN = [
  node(14, "Add a retry to the fetcher", 3 * HOUR, { isDraft: true }),
  node(9, "Rename the config keys", 4 * HOUR, { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [check("test", "FAILURE", 77)] } } } }] } }),
  node(12, "Parse dates in the importer", 24 * HOUR, { reviewRequests: { nodes: [{ requestedReviewer: { login: "sam" } }] } }),
  node(11, "Fix the flaky upload test", 48 * HOUR, { latestReviews: { nodes: [{ author: { login: "lee" }, state: "APPROVED", submittedAt: ago(HOUR) }] }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [check("test", "FAILURE", 88)] } } } }] } }),
  node(15, "Bump eslint to 9", 5 * 60e3, { author: { login: "renovate" }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [check("test", null)] } } } }] } }),
]
/** PR #16, closed without merging (read only by number: it isn't open). */
const CLOSED = [node(16, "Drop the old importer", 6 * HOUR, { state: "CLOSED" })]
const page = (prs: object[]) => JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: prs } } } })

/** The board with pull requests on for `screen`: DEV-7's draft PR #14, DEV-8 back with its worker
 *  (PR #9), DEV-9's and DEV-10's ready PRs #12 and #11; #15 no issue names. */
function board(prs = "on") {
  const made = filled()
  made.store.relabel("1", { prs })
  made.store.put(
    old("7", "Retry the fetch", { ...PR, pr: "14", "pr.state": "draft" }),
    old("8", "Rename the keys", { project: "screen", status: "progress", agent: "claude", pr: "9", "pr.state": "ready" }),
    old("9", "Parse dates", { ...PR, pr: "12", "pr.state": "ready" }),
    old("10", "Fix the upload test", { ...PR, pr: "11", "pr.state": "ready" }),
  )
  return made
}

/** A fake gh: the open PRs (or `fail`'s complaint), re-runs taken; every call recorded. */
function fakeGh(o: { fail?: string } = {}) {
  const calls: string[][] = []
  const run: GhRun = async (args) => {
    calls.push(args)
    if (o.fail) return { code: 1, stdout: "", stderr: o.fail }
    const query = args.find((a) => a.startsWith("query=")) ?? ""
    // A read by number: the issues' own PRs closed without merging.
    if (query.includes("pullRequest(number:")) return { code: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(CLOSED.filter((c) => query.includes(`number: ${c.number})`)).map((c) => [`p${c.number}`, c])) } }), stderr: "" }
    if (args[0] === "api" && args[1] === "graphql") return { code: 0, stdout: page(OPEN), stderr: "" }
    if (args[0] === "run" && args[1] === "rerun") return { code: 0, stdout: "", stderr: "" }
    return { code: 1, stdout: "", stderr: `no fake for gh ${args.join(" ")}` }
  }
  return { github: new GitHub(run), calls }
}

/** The App at `width`, over `made` and a fake gh, its keys pressed (`settle` lets gh answer). */
async function screen(width: number, height: number, made = board(), gh = fakeGh(), conf = config) {
  const opened: string[] = []
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={conf} github={gh.github} origin={async () => REPO} openUrl={(u) => opened.push(u) > 0} />, { width, height })
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      await act(async () => {
        if (k === "settle") await new Promise((r) => setTimeout(r, 30))
        else if (k === "return") s.mockInput.pressEnter()
        else if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50))
        } else if (k.length > 1 && k.startsWith("type:")) await s.mockInput.typeText(k.slice(5))
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    await s.renderOnce()
    return s.captureCharFrame()
  }
  return { press, opened, calls: gh.calls, end: () => s.renderer.destroy() }
}

beforeEach(() => {
  for (const q of pending()) done(q)
})

test("at 80 columns: a third tab, the PRs grouped by who has each, a row's number, key, title, mark and age", async () => {
  const s = await screen(80, 24)
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  console.log(out)
  expect(out).toMatch(/Board\s+Backlog\s+▸ PRs/)
  const lines = out.split("\n")
  const at = (re: RegExp) => lines.findIndex((l) => re.test(l))
  // The groups in order, the first what needs Jacob.
  expect(at(/Yours · 1/)).toBeLessThan(at(/With the worker · 1/))
  expect(at(/With the worker · 1/)).toBeLessThan(at(/With the team · 2/))
  expect(at(/With the team · 2/)).toBeLessThan(at(/Not from the board · 1/))
  expect(out).toMatch(/▌ #14\s+DEV-7\s+Add a retry to the fetcher\s+● draft\s+3h/)
  expect(out).toMatch(/#9\s+DEV-8\s+Rename the config keys\s+◇ claude\s+4h/)
  expect(out).toMatch(/#12\s+DEV-9\s+Parse dates in the importer\s+◇ sam\s+1d/)
  expect(out).toMatch(/#11\s+DEV-10\s+Fix the flaky upload test\s+✕ checks\s+2d/) // a failed check comes before the approval
  expect(out).toMatch(/#15\s+—\s+Bump eslint to 9\s+◌ checks\s+5m/)
  // The newest first within a group: #12 above #11.
  expect(at(/#12 /)).toBeLessThan(at(/#11 /))
  expect(out).toContain("enter thread · gx open · a ready · gc re-run checks · [ ] tabs · ? keys")
  expect(out).not.toContain("│") // no detail pane under 120
})

test("a PR an issue only links (pr.ref, DEV-12726) shows its key, and is the team's, not his", async () => {
  const made = board()
  made.store.relabel("9", { "pr.ref": "15" })
  const s = await screen(80, 24, made)
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  expect(out).toMatch(/With the team · 3/)
  expect(out).toMatch(/#15\s+DEV-9\s+Bump eslint to 9\s+◌ checks/)
  expect(out).not.toContain("Not from the board")
})

test("a teammate's PR that closes an issue with none of its own (no pr.state) is the team's, not the worker's or his", async () => {
  const made = board()
  // DEV-8 in progress and DEV-7 waiting on him, each closed by a teammate's PR: #9, and draft #14.
  made.store.relabel("8", { "pr.state": undefined })
  made.store.relabel("7", { "pr.state": undefined, status: "review", review: "you", waiting: "you" })
  const s = await screen(120, 24, made)
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  console.log(out)
  expect(out).not.toContain("Yours")
  expect(out).not.toContain("With the worker")
  expect(out).toMatch(/#14\s+DEV-7\s+Add a retry to the fetcher\s+◌ draft/)
  expect(out).toMatch(/#9\s+DEV-8\s+Rename the config keys\s+✕ checks/)
  expect(out).not.toContain("a marks it ready")
})

test("an issue that only refers to a PR (pr.ref) doesn't take it from the issue whose own it is", async () => {
  const made = board()
  made.store.relabel("3", { "pr.ref": "14" }) // DEV-3 comes before DEV-7, whose own draft #14 is
  const s = await screen(80, 24, made)
  const out = await s.press("b", "]", "]", "settle")
  expect(out).toMatch(/Yours · 1\s*\n.*#14\s+DEV-7\s+Add a retry to the fetcher\s+● draft/)
  const asked = await s.press("a")
  s.end()
  expect(asked).toContain("marking DEV-7's PR #14 ready for review")
})

test("its own PR closed without merging, while it waits on him, is in Yours as ● closed, read by number", async () => {
  const made = board()
  made.store.put(old("11", "Drop the importer", { ...PR, pr: "16", "pr.state": "closed", "pr.by": "sam" }))
  const s = await screen(120, 24, made)
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  console.log(out)
  expect(out).toMatch(/Yours · 2/)
  expect(out).toMatch(/#16\s+DEV-11\s+Drop the old importer\s+● closed\s+6h/)
  expect(s.calls.some((c) => c.some((a) => a.includes("pullRequest(number: 16)")))).toBe(true)
})

test("two config folders with one origin: the second folder's issues still link their PRs", async () => {
  const made = board()
  made.store.relabel("8", { repo: "app-too" })
  made.store.relabel("7", { repo: "app" })
  const conf = { ...config, repos: { app: "/tmp", "app-too": import.meta.dir } }
  const s = await screen(80, 24, made, fakeGh(), conf)
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  console.log(out)
  expect(out).toMatch(/#9\s+DEV-8\s+Rename the config keys\s+◇ claude/)
  expect(out).toMatch(/#14\s+DEV-7/)
  expect(out).not.toContain("app#") // one repo, so its rows don't name it
})

test("below 80 columns a row drops its age, below 60 its key too", async () => {
  const s = await screen(70, 24)
  const seventy = await s.press("b", "]", "]", "settle")
  s.end()
  expect(seventy).toMatch(/#14\s+DEV-7\s+Add a retry to the fetcher\s+● draft\s*$/m)
  const t = await screen(50, 24)
  const fifty = await t.press("b", "]", "]", "settle")
  t.end()
  console.log(fifty)
  expect(fifty).toMatch(/#14\s+Add a retry to the fetcher\s+● draft\s*$/m)
  expect(fifty).not.toContain("DEV-7")
})

test("at 120 columns the detail pane follows the selection: checks, reviews, merge, branch, author", async () => {
  const s = await screen(120, 24)
  const draft = await s.press("b", "]", "]", "settle")
  console.log(draft)
  expect(draft).toMatch(/▌ #14\s+DEV-7\s+Add a retry to the fetcher\s+● draft\s+3h │ DEV-7 · In Review/)
  expect(draft).toMatch(/Yours · 1\s+│ #14 Add a retry to the fetcher/)
  expect(draft).toMatch(/│ DEV-7 · In Review · claude/)
  expect(draft).toMatch(/│ eng-14 → main · draft/)
  expect(draft).toMatch(/│ Checks   ✓ 3 passed/)
  expect(draft).toMatch(/│ Review   none: it's a draft/)
  expect(draft).toMatch(/│ Merge    clean/)
  expect(draft).toMatch(/│ By       jacob \(the runner\) · 3h ago/)
  expect(draft).toMatch(/│ a marks it ready for review/)
  // Down to #11: its failed check by name, the approval, and what gc does.
  const failed = await s.press("j", "j", "j")
  expect(failed).toMatch(/▌ #11/)
  expect(failed).toMatch(/│ Checks   ✕ test failed/)
  expect(failed).toMatch(/│ Review   ✓ lee approved/)
  expect(failed).toMatch(/│ gc re-runs the failed checks: a re-run\s*\n.*│ replays the old event, so it only helps\s*\n.*│ a flaky check/)
  // #15, not from the board.
  const other = await s.press("G")
  expect(other).toMatch(/│ not from the board · tmp/)
  expect(other).toMatch(/│ Checks   ◌ test running/)
  expect(other).toMatch(/│ By       renovate · 5m ago/)
  s.end()
})

test("no PRs tab without pull requests on; [ ] switch Board and Backlog only, and gh isn't asked", async () => {
  const s = await screen(80, 24, board("off"))
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  expect(out).not.toContain("PRs")
  expect(out).toMatch(/▸ Board/)
  expect(s.calls).toHaveLength(0)
})

test("gh only while the tab is open: once on opening, none on the board, again on coming back", async () => {
  const s = await screen(80, 24)
  await s.press("b", "settle")
  expect(s.calls).toHaveLength(0)
  await s.press("]", "]", "settle")
  expect(s.calls).toHaveLength(1)
  expect(s.calls[0]!.slice(0, 2)).toEqual(["api", "graphql"])
  // Back on the board (] wraps round): no reading. The tab again: it reads at once.
  const back = await s.press("]", "settle")
  expect(back).toMatch(/▸ Board/)
  expect(s.calls).toHaveLength(1)
  await s.press("[", "settle")
  expect(s.calls).toHaveLength(2)
  s.end()
})

test("enter opens the issue's thread, or the browser for a PR no issue names; gx the PR's page", async () => {
  const s = await screen(80, 24)
  await s.press("b", "]", "]", "settle")
  const thread = await s.press("return")
  expect(thread).toMatch(/DEV-7\s+Retry the fetch/)
  const back = await s.press("escape")
  expect(back).toMatch(/▸ PRs/) // back to the tab it came from
  await s.press("G", "return")
  expect(s.opened).toEqual(["https://github.com/acme/app/pull/15"])
  const gx = await s.press("g", "g", "g", "x")
  s.end()
  expect(s.opened.at(-1)).toBe("https://github.com/acme/app/pull/14")
  expect(gx).toContain("opened https://github.com/acme/app/pull/14")
})

test("a marks a draft of his ready (a request to the runner); on a ready PR, or one not from the board, it says why not", async () => {
  const s = await screen(80, 24)
  const asked = await s.press("b", "]", "]", "settle", "a")
  expect(asked).toContain("marking DEV-7's PR #14 ready for review")
  expect(pending().map((q) => q.req)).toEqual([{ kind: "prReady", issue: "7", id: expect.any(String) }])
  const ready = await s.press("j", "j", "a")
  expect(ready).toContain("PR #12 is ready for review already: it's the team's to merge, on GitHub")
  expect(pending()).toHaveLength(1)
  s.end()
})

test("gc re-runs the failed checks' runs with gh and says it only helps a flaky check; with none, says so", async () => {
  const s = await screen(80, 24)
  const none = await s.press("b", "]", "]", "settle", "g", "c")
  expect(none).toContain("PR #14 has no failed checks to re-run")
  const rerun = await s.press("j", "j", "j", "g", "c", "settle")
  s.end()
  expect(s.calls.filter((c) => c[0] === "run")).toEqual([["run", "rerun", "88", "--failed", "--repo", "acme/app"]])
  expect(rerun).toContain("re-running PR #11's failed checks · a replay: it only fixes a flaky check")
  expect(s.calls.filter((c) => c[0] === "api")).toHaveLength(2) // and read again after it
})

test("/ narrows the rows; the filter row counts what it found", async () => {
  const s = await screen(80, 24)
  const out = await s.press("b", "]", "]", "settle", "/", "type:eslint", "return")
  s.end()
  console.log(out)
  expect(out).toMatch(/1 found/)
  expect(out).toMatch(/#15\s+—\s+Bump eslint to 9/)
  expect(out).not.toContain("#14")
  expect(out).not.toContain("Yours")
})

test("a read gh refuses says why, in the tab", async () => {
  const s = await screen(80, 24, board(), fakeGh({ fail: "gh: To get started with GitHub CLI, please run:  gh auth login" }))
  const out = await s.press("b", "]", "]", "settle")
  s.end()
  console.log(out)
  expect(out).toMatch(/✕ couldn't read acme\/app: To get started with GitHub CLI/)
  expect(out).not.toContain("No open pull requests") // nothing is known
})
