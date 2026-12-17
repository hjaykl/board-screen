// A repo's settings and its agents cap (DEV-16777): what the config's repo entry gives its projects and
// the issues in none, where a project's own label still wins, and the repo's cap counted across its
// projects beside each project's, as the start rule, the runner, the screen's notes and `issue next`
// see them.
import {
  expect,
  test,
} from "bun:test"
import { tmpdir } from "node:os"
import {
  Actions,
  type Eyes,
} from "../src/actions"
import { readRepos } from "../src/config"
import {
  jacob,
  type JacobCommand,
} from "../src/issue-cmd"
import type { Issue } from "../src/model"
import { stagesOf } from "../src/review"
import { Runner } from "../src/runner"
import { settingOf } from "../src/settings"
import {
  fullCap,
  reviewFull,
  type StartFacts,
  taken,
  toReview,
  toStart,
} from "../src/starting"
import { Watcher } from "../src/watch"
import {
  DEV,
  FakeStore,
  issue as make,
  project,
  task,
} from "./fakes"

// ---- the config

test("a repo's entry takes agents and settings, by its folder", () => {
  const r = readRepos({ app: { path: "/x/app", agents: 2, settings: { test: "npm test", prs: "on", "review.rounds": 2, push: true } }, mine: "/x/mine" })
  expect(r.repoAgents).toEqual({ "/x/app": 2 })
  expect(r.repoSettings).toEqual({ "/x/app": { test: "npm test", prs: "on", "review.rounds": "2", push: "true" } })
})

test("a repo's bad cap or unknown setting is refused, not read as none", () => {
  expect(() => readRepos({ app: { path: "/x/app", agents: 0 } })).toThrow("repos.app.agents isn't a whole number from 1")
  expect(() => readRepos({ app: { path: "/x/app", agents: "2" } })).toThrow("repos.app.agents isn't a whole number from 1")
  expect(() => readRepos({ app: { path: "/x/app", settings: { tests: "npm test" } } })).toThrow("repos.app.settings.tests isn't a project setting: it takes approval, pr.open, pr.update, prs, push, review.agent, review.rounds, review.you, test and working.limit")
  expect(() => readRepos({ app: { path: "/x/app", settings: { agents: "2" } } })).toThrow("a repo's cap goes on its entry (agents), not in its settings")
  expect(() => readRepos({ app: { path: "/x/app", settings: "npm test" } })).toThrow("repos.app.settings isn't a map of project settings")
})

// ---- which wins

test("a project's own label wins over its repo's; its old review.team counts as its own prs", () => {
  const own = (l: Record<string, string>) => (k: string) => l[k] ?? null
  expect(settingOf(own({ test: "make check" }), { test: "npm test" }, "test")).toEqual({ value: "make check", from: "project" })
  expect(settingOf(own({}), { test: "npm test" }, "test")).toEqual({ value: "npm test", from: "repo" })
  expect(settingOf(own({}), undefined, "test")).toBeNull()
  expect(settingOf(own({ "review.team": "on" }), { prs: "off" }, "prs")).toEqual({ value: "on", from: "project" })
})

const REPOS = { cwd: "/x/app", repos: { app: "/x/app", tool: "/x/tool" }, repoSettings: { "/x/app": { prs: "on", test: "npm test" } }, repoAgents: { "/x/app": 2 } }

/** Two projects on the app repo (signup, which sets its own test, and discounts) and one on tool. */
const world = () =>
  new FakeStore(
    [
      project("90", "signup", { repo: "app", test: "make check" }),
      project("91", "discounts", { repo: "app" }),
      project("92", "toolkit", { repo: "tool" }),
      task("1", { status: "todo", agent: "claude", project: "signup", repo: "app" }),
      task("2", { status: "todo", agent: "claude", project: "discounts", repo: "app" }),
      task("3", { status: "todo", agent: "claude" }), // no project, no repo: works in the cwd, the app repo
      task("4", { status: "todo", agent: "claude", project: "toolkit", repo: "tool" }),
    ],
    { repos: REPOS },
  )

test("an issue takes its repo's settings where its project sets none, and an issue in no project its repo's", () => {
  const store = world()
  const of = (id: string) => store.settingsFor(store.find(id)!)
  expect(of("1")("test")).toBe("make check")
  expect(of("2")("test")).toBe("npm test")
  expect(stagesOf(of("2")).prs).toBe(true)
  expect(of("3")("test")).toBe("npm test")
  expect(stagesOf(of("3")).prs).toBe(true)
  expect(of("4")("test")).toBeNull()
  expect(stagesOf(of("4")).prs).toBe(false)
  expect(store.projectSetting("signup", "test")).toEqual({ value: "make check", from: "project" })
  expect(store.projectSetting("discounts", "test")).toEqual({ value: "npm test", from: "repo" })
  expect(store.projectSetting("toolkit", "test")).toBeNull()
})

test("a store with no repos in its config reads only projects' labels, as before", () => {
  const store = new FakeStore([project("90", "signup", { test: "make check" }), task("1", { project: "signup" }), task("2", {})])
  expect(store.settingsFor(store.find("1")!)("test")).toBe("make check")
  expect(store.settingsFor(store.find("2")!)("test")).toBeNull()
})

test("the runner reads an issue's settings the same way, from its own config", () => {
  const store = world()
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", ...REPOS })
  const c = r["c"]
  expect(c.setting(store.find("1")!, "test")).toBe("make check")
  expect(c.setting(store.find("3")!, "test")).toBe("npm test")
  expect(c.stagesFor(store.find("3")!).prs).toBe(true)
  expect(c.setting(store.find("4")!, "test")).toBeNull()
})

// ---- the repo's cap

let n = 0
const issue = (id: string, o: Partial<Issue> = {}): Issue => make(id, { agent: "claude", createdAt: new Date(Date.parse("2026-12-16T10:00:00.000Z") + 1000 * n++).toISOString(), ...o })

/** The start rule's facts with repo caps: `repo` from each issue's repo, `caps` by repo. */
const facts = (o: { agents?: string[]; reviewing?: string[]; max?: number; maxes?: Record<string, number>; caps?: Record<string, number> } = {}): StartFacts => ({
  hasAgent: (i) => (o.agents ?? []).includes(i.id),
  started: (i) => (o.agents ?? []).includes(i.id),
  openNeeds: () => [],
  failed: () => false,
  group: (i) => i.project ?? "dev",
  max: (g) => o.maxes?.[g] ?? o.max ?? 3,
  repo: (i) => i.repo ?? "cwd",
  repoMax: (r) => o.caps?.[r] ?? null,
  reviewing: (i) => (o.reviewing ?? []).includes(i.id),
})

test("a repo's cap counts across its projects: an issue starts only when both have room", () => {
  const issues = [issue("1", { project: "signup", repo: "app" }), issue("2", { project: "discounts", repo: "app" }), issue("3", { project: "discounts", repo: "app" }), issue("4", { project: "toolkit", repo: "tool" })]
  // without a repo cap each project has its 3: everything starts
  expect(toStart(issues, facts()).map((i) => i.id)).toEqual(["1", "2", "3", "4"])
  // app's 2 across signup and discounts: the third waits; tool has no cap of its own
  expect(toStart(issues, facts({ caps: { app: 2 } })).map((i) => i.id)).toEqual(["1", "2", "4"])
  // a project's own cap still holds under the repo's
  expect(toStart(issues, facts({ caps: { app: 2 }, max: 1 })).map((i) => i.id)).toEqual(["1", "2", "4"])
})

test("reviewers count against the repo's cap too, and a waiting review goes before a start", () => {
  const working = issue("1", { project: "signup", repo: "app", status: "progress" })
  const waiting = issue("2", { project: "discounts", repo: "app", status: "review", review: "agent", reviewDue: "2026-12-16T09:00:00.000Z" })
  const ready = issue("3", { project: "discounts", repo: "app" })
  const f = facts({ agents: ["1"], caps: { app: 2 } })
  expect(toReview([working, waiting, ready], f).map((i) => i.id)).toEqual(["2"])
  expect(toStart([working, waiting, ready], f)).toEqual([])
})

test("a review its project's cap holds back holds no room in the repo (review 1)", () => {
  // app's 2, signup at 1: DEV-1 works in signup, DEV-2's review waits in signup; discounts has room
  const working = issue("1", { project: "signup", repo: "app", status: "progress" })
  const held = issue("2", { project: "signup", repo: "app", status: "review", review: "agent", reviewDue: "2026-12-16T09:00:00.000Z" })
  const ready = issue("3", { project: "discounts", repo: "app" })
  const due = issue("4", { project: "discounts", repo: "app", status: "review", review: "agent", reviewDue: "2026-12-16T09:30:00.000Z" })
  const f = facts({ agents: ["1"], caps: { app: 2 }, maxes: { signup: 1 } })
  expect(toStart([working, held, ready], f).map((i) => i.id)).toEqual(["3"])
  expect(fullCap(taken([working, held, ready], f), ready, f)).toBeNull()
  expect(toReview([working, held, due], f).map((i) => i.id)).toEqual(["4"])
  expect(reviewFull([working, held, due], due, f)).toBeNull()
  // and DEV-2 itself is held by its project, not the repo
  expect(reviewFull([working, held, due], held, f)?.kind).toBe("project")
})

const CONFIG = { teams: [DEV], profiles: { claude: { agent: "claude" as const } }, defaultProfile: "claude", ...REPOS }

/** The screen's watcher and `issue` over the world, signup's DEV-1 already at work (its pane listed). */
function screen() {
  const store = world()
  store.relabel("1", { status: "progress", "rex.block": "block:1" })
  const watcher = new Watcher(store)
  watcher.see([{ block_id: "block:1", session_id: "s", state: "working", agent: "claude" }])
  const eyes: Eyes = { say: () => {}, listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const run = (cmd: JacobCommand, args: string[] = [], json = false) => jacob(cmd, args, { store, actions: new Actions(store, eyes), eyes, config: CONFIG, said: [], noPanes: null, json, stdin: async () => "" })
  return { store, watcher, run }
}

test("the screen and issue next say which cap an issue waits on: its repo's", async () => {
  const { store, watcher, run } = screen()
  // DEV-1 (signup) runs, so the app repo has room for one more: DEV-2, the older, takes it and DEV-3 would wait
  expect(watcher.startNote(store.find("2")!)).toBe("claude starts now")
  store.relabel("2", { status: "progress", "rex.block": "block:2" })
  watcher.see([
    { block_id: "block:1", session_id: "s", state: "working", agent: "claude" },
    { block_id: "block:2", session_id: "s", state: "working", agent: "claude" },
  ])
  expect(watcher.startNote(store.find("3")!)).toBe("claude starts when one of the app repo's 2 agents finishes")
  expect(watcher.startNote(store.find("4")!)).toBe("claude starts now")
  const out = (await run("next")).out
  expect(out).toContain("waits for one of the app repo's 2 agents to finish")
  expect(out.split("\n").find((l) => l.startsWith("DEV-4"))).not.toContain("waits")
  const json = JSON.parse((await run("next", [], true)).out)
  expect(json.issues.find((i: { key: string }) => i.key === "DEV-3").waitsFor).toEqual({ cap: "repo", name: "app", max: 2 })
})

test("a review waiting on the repo's cap says so in its thread", () => {
  const { store, watcher } = screen()
  store.relabel("2", { status: "progress", "rex.block": "block:2" })
  store.relabel("4", { status: "review", review: "agent", "review.due": "2026-12-16T09:00:00.000Z", repo: "app" })
  watcher.see([
    { block_id: "block:1", session_id: "s", state: "working", agent: "claude" },
    { block_id: "block:2", session_id: "s", state: "working", agent: "claude" },
  ])
  expect(watcher.reviewWait(store.find("4")!)).toBe("reviewer starts when one of the app repo's 2 agents finishes")
})

test("a runner's start facts carry the repo's cap from its config, an issue in no repo counting where it works", () => {
  const store = world()
  const r = new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", ...REPOS })
  // app's 2: DEV-1 and DEV-2; DEV-3 names no repo but works in the cwd, the app repo, so it waits
  expect(toStart(store.issues(), r.startFacts()).map((i) => i.key)).toEqual(["DEV-1", "DEV-2", "DEV-4"])
  const elsewhere = new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", ...REPOS, cwd: tmpdir() })
  expect(toStart(store.issues(), elsewhere.startFacts()).map((i) => i.key)).toEqual(["DEV-1", "DEV-2", "DEV-3", "DEV-4"])
})
