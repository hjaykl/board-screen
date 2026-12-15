import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Issue, Reply } from "../src/model"
import { Runner } from "../src/runner"
import { blockersText, landedCommits, maxAgents, startNote, toStart, workerBrief, type StartFacts } from "../src/starting"
import type { Store } from "../src/store"
import { commits } from "../src/worktrees"
import { landedText } from "../src/notes"

const team = { channel: "dev", key: "DEV", name: "Dev" }
let n = 0
function issue(id: string, o: Partial<Issue> = {}): Issue {
  return { id, key: `DEV-${id}`, team, title: `#${id}`, body: "", status: "todo", project: "board", repo: null, agent: "claude", parent: null, waitingYou: false, waitingSince: null, back: false, leftover: null, review: null, merging: false, approved: null, stuck: null, turnAt: null, needs: [], blockedBy: [], createdAt: `2026-12-14T10:00:${String(n++ % 60).padStart(2, "0")}.000Z`, version: 1, ...o }
}

// A world for the rule: which issues have an agent, what each waits on, which starts failed.
function facts(o: { agents?: string[]; needs?: Record<string, string[]>; failed?: string[]; max?: number } = {}): StartFacts {
  return {
    hasAgent: (i) => (o.agents ?? []).includes(i.id),
    openNeeds: (i) => o.needs?.[i.id] ?? [],
    failed: (i) => (o.failed ?? []).includes(i.id),
    group: (i) => i.project ?? i.team.key.toLowerCase(),
    max: () => o.max ?? 3,
  }
}
const ids = (xs: Issue[]) => xs.map((i) => i.id)

test("an assigned issue in Todo with nothing open starts", () => {
  expect(ids(toStart([issue("1")], facts()))).toEqual(["1"])
})

test("nothing in Backlog starts, nor anything past Todo, even assigned and unblocked", () => {
  const issues = ["backlog", "progress", "review", "done", "canceled"].map((s, k) => issue(String(k + 1), { status: s as Issue["status"] }))
  expect(toStart(issues, facts())).toEqual([])
})

test("an issue with no assignee waits for one", () => {
  expect(toStart([issue("1", { agent: null })], facts())).toEqual([])
})

test("an issue that already has an agent doesn't get another", () => {
  expect(toStart([issue("1")], facts({ agents: ["1"] }))).toEqual([])
})

test("open needs hold it, canceled ones included; once they complete it starts", () => {
  expect(toStart([issue("2", { needs: ["1"] })], facts({ needs: { "2": ["1"] } }))).toEqual([])
  // all it waits on completed: openNeeds is empty
  expect(ids(toStart([issue("2", { needs: ["1"] })], facts()))).toEqual(["2"])
})

test("a start that failed isn't tried again by itself", () => {
  expect(toStart([issue("1")], facts({ failed: ["1"] }))).toEqual([])
})

test("at most N agents per project at work; the rest wait, oldest first", () => {
  const working = [issue("1", { status: "progress" }), issue("2", { status: "progress" })]
  const waiting = [issue("5"), issue("3"), issue("4")]
  waiting[0]!.createdAt = "2026-12-14T09:00:00.000Z" // the oldest, whatever its number
  const f = facts({ agents: ["1", "2"] })
  expect(ids(toStart([...working, ...waiting], f))).toEqual(["5"])
  expect(ids(toStart([...working, ...waiting], { ...f, max: () => 4 }))).toEqual(["5", "3"])
  // an agent in review has finished its part: it doesn't count
  const reviewing = [issue("1", { status: "review" }), issue("2", { status: "review" })]
  expect(ids(toStart([...reviewing, ...waiting], f))).toEqual(["5", "3", "4"])
})

test("agents still starting count against the limit, look after look", () => {
  const issues = ["1", "2", "3", "4", "5"].map((id) => issue(id))
  const starting: string[] = []
  // each look starts what it may; those stay in Todo while they start (minutes, for a fresh worktree)
  for (let look = 0; look < 3; look++) starting.push(...ids(toStart(issues, facts({ agents: starting }))))
  expect(starting).toEqual(["1", "2", "3"])
  // one starts and hands off: the next waiting one starts
  issues[0]!.status = "review"
  expect(ids(toStart(issues, facts({ agents: starting })))).toEqual(["4"])
})

test("each project has its own limit", () => {
  const issues = [issue("1", { status: "progress" }), issue("2"), issue("3", { project: "other" }), issue("4", { project: null })]
  expect(ids(toStart(issues, facts({ agents: ["1"], max: 1 })))).toEqual(["3", "4"])
})

test("a project's agents setting: a positive whole number, else 3", () => {
  expect(maxAgents(null)).toBe(3)
  expect(maxAgents("5")).toBe(5)
  expect(maxAgents(" 1 ")).toBe(1)
  expect(maxAgents("0")).toBe(3)
  expect(maxAgents("lots")).toBe(3)
})

// ---- what the status line says

const none = { blockers: [], hasAgent: false, busy: 0, max: 3, group: "board" }

test("moving or assigning says when work starts", () => {
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, none, true)).toBe("→ Todo: claude starts now")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, none)).toBe("claude starts now")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, { ...none, blockers: [{ key: "DEV-106", canceled: false }] }, true)).toBe("→ Todo: ⊘ waits for DEV-106; then claude starts")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, { ...none, busy: 3 }, true)).toBe("→ Todo: claude starts when one of board's 3 agents finishes")
  expect(startNote({ key: "DEV-1", status: "todo", agent: null }, none, true)).toBe("→ Todo: DEV-1 starts once it's assigned (A)")
  expect(startNote({ key: "DEV-1", status: "backlog", agent: "pi" }, none)).toBe("pi is assigned; it starts once DEV-1 is in Todo")
})

test("a canceled blocker is said, with how to remove it", () => {
  const f = { ...none, blockers: [{ key: "DEV-106", canceled: true }, { key: "DEV-107", canceled: false }] }
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, f)).toBe("⊘ waits for DEV-106 and DEV-107 (DEV-106 canceled: B removes it); then claude starts")
})

// ---- the brief carries what the blockers did

test("a landing's note gives the commits it put on main", () => {
  const r = { base: "main", to: "abc1234def", commits: 2, already: false, pushed: false, test: null }
  expect(landedCommits(landedText("issue-12", r as never))).toEqual({ to: "abc1234", commits: 2 })
  expect(landedCommits(landedText("issue-12", { ...r, commits: 1 } as never))).toEqual({ to: "abc1234", commits: 1 })
  expect(landedCommits(landedText("issue-12", { ...r, already: true } as never))).toBeNull()
})

test("the brief carries each finished blocker's summary and commits", () => {
  const brief = workerBrief({
    issue: { key: "DEV-15", title: "Use the field", body: "Body." },
    replies: [{ who: "jacob", text: "Go." }],
    blockers: [{ key: "DEV-12", title: "Message field", summary: "Added the field in src/field.ts.", commits: ["abc1234 DEV-12: the field", "def5678 DEV-12: tests"] }],
    worktree: { branch: "issue-15", base: null },
    cli: "/x/bin/issue",
  })
  expect(brief).toContain("This issue waited on DEV-12, now finished")
  expect(brief).toContain("### DEV-12: Message field")
  expect(brief).toContain("Added the field in src/field.ts.")
  expect(brief).toContain("- abc1234 DEV-12: the field\n- def5678 DEV-12: tests")
  // in order: the issue, its thread, its blockers, then where and how it works
  expect(brief.indexOf("jacob: Go.")).toBeLessThan(brief.indexOf("DEV-12"))
  expect(brief.indexOf("DEV-12")).toBeLessThan(brief.indexOf("your own git worktree"))
  expect(blockersText([])).toBe("")
  expect(blockersText([{ key: "DEV-1", title: "x", summary: null, commits: [] }])).toContain("(it left no summary)")
})

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "starting-repo-"))
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim()
  git("init", "-q", "-b", "main")
  const commit = (f: string, m: string) => (writeFileSync(join(dir, f), m), git("add", f), git("commit", "-qm", m))
  commit("a", "first")
  git("checkout", "-qb", "issue-12")
  commit("b", "DEV-12: the field")
  commit("c", "DEV-12: tests")
  git("checkout", "-q", "main")
  return dir
}

test("a blocker's commits: what its landing put on main, else what its branch has", async () => {
  const dir = repo()
  const tip = execFileSync("git", ["rev-parse", "--short", "issue-12"], { cwd: dir }).toString().trim()
  expect(await commits(dir, { branch: "issue-12" })).toEqual([expect.stringMatching(/ DEV-12: tests$/), expect.stringMatching(/ DEV-12: the field$/)])
  expect(await commits(dir, { to: tip, n: 1 })).toEqual([expect.stringMatching(/ DEV-12: tests$/)])
  expect(await commits(dir, { branch: "nope" })).toEqual([])
  expect(await commits(join(dir, "not-a-repo"), { branch: "issue-12" })).toEqual([])
})

test("the runner reads a finished blocker's summary and commits for the brief; an open one isn't in it", async () => {
  const dir = repo()
  const tip = execFileSync("git", ["rev-parse", "issue-12"], { cwd: dir }).toString().trim()
  const reply = (who: string, text: string, kind: string | null = null, agent = true): Reply => ({ id: String(n++), who, agent, kind, text, at: "", version: 1, ...(kind === "summary" ? { summary: true } : {}) })
  const threads: Record<string, Reply[]> = {
    "12": [reply("claude", "Added the field."), reply("claude", "The field, with tests.", "summary"), reply("runner", landedText("issue-12", { base: "main", to: tip, commits: 2, already: false, pushed: false, test: null } as never), "merged")],
    "13": [reply("pi", "Last words, no hand-off.")],
  }
  const issues = [issue("12", { status: "done", title: "Message field" }), issue("13", { status: "done", title: "Other" }), issue("14", { status: "progress" }), issue("15", { needs: ["12", "13", "14"] })]
  const store = {
    error: null,
    issues: () => issues,
    taskState: (id: string) => (id === "14" ? "ready" : "completed"),
    labelOf: (id: string, k: string) => (k === "branch" && id === "13" ? "issue-13" : null),
    keyOf: (id: string) => `DEV-${id}`,
    thread: async (id: string) => threads[id] ?? [],
  } as unknown as Store
  const work = await new Runner(store, { profiles: {}, reviewer: "r", repos: {}, cwd: dir }).blockerWork(issues[3]!)
  expect(work).toEqual([
    { key: "DEV-12", title: "Message field", summary: "The field, with tests.", commits: [expect.stringMatching(/ DEV-12: tests$/), expect.stringMatching(/ DEV-12: the field$/)] },
    { key: "DEV-13", title: "Other", summary: "Last words, no hand-off.", commits: [] },
  ])
})

test("the runner starts an assigned Todo issue whose blockers completed, and marks a failed start", async () => {
  const issues = [issue("15", { needs: ["12"], agent: "ghost" })]
  const labelled: Record<string, string>[] = []
  const store = {
    error: null,
    issues: () => issues,
    openNeeds: () => [],
    taskState: () => "ready",
    labelOf: () => null,
    projectLabel: () => null,
    label: async (_id: string, set: Record<string, string>) => void labelled.push(set),
  } as unknown as Store
  const r = new Runner(store, { profiles: {}, reviewer: "r", repos: {}, cwd: tmpdir() }, mkdtempSync(join(tmpdir(), "starting-state-")), undefined, { listAgents: async () => [] })
  await r.tick()
  // no profile named ghost: it can't start, so it's marked and left alone
  expect(labelled).toEqual([{ start: "failed" }])
})

test("the brief teaches issue thread and issue new next to issue ready (DEV-1280)", () => {
  const brief = workerBrief({ issue: { key: "DEV-1", title: "T", body: "" }, replies: [], blockers: [], worktree: null, cli: "/x/bin/issue" })
  expect(brief).toContain("`/x/bin/issue thread`")
  expect(brief).toContain('`/x/bin/issue new "title" --body "what and why"`')
  expect(brief).toContain("Backlog")
  expect(brief.indexOf("ready")).toBeLessThan(brief.indexOf("issue thread"))
})
