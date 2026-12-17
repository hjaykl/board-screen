// The runner filing the counted rules' suggestions (DEV-14023, src/runner/counted.ts) on its look, over
// the fake board and a real git repo: several ready at once as one suggestion, one more ready after
// that as another, a dropped one left out of the next and its drop holding, a canceled need, a parent
// whose sub-issues are done (and not one whose branch has commits not on main, whatever its name), a
// rule that stops holding taking its suggestion away, and a second look filing nothing new. The rules
// themselves are test/counted.test.ts.

import {
  afterAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Actions,
  type Eyes,
} from "../src/actions"
import {
  jacob,
  type JacobCommand,
} from "../src/issue-cmd"
import { Runner } from "../src/runner"
import { BRANCH_RECHECK } from "../src/runner/counted"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  project,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim()
const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), file)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", file)
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-counted-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0

const PROFILES = { claude: { agent: "claude" as const }, opus: { agent: "claude" as const, model: "opus" } }
const rex = { listAgents: async () => [], answer: async () => "", spawn: async () => ({ block_id: "block:x", session_id: "s" }), closeTab: async () => true, paneExists: async () => true, waits: [] }

/** Project "screen" (agents=3 unless said) and the tasks given, over a git repo with main and one
 *  commit; the next message is #1000. */
function setup(tasks: ReturnType<typeof task>[], o: { agents?: string } = {}) {
  const dir = join(tmp, String(n++))
  const repo = join(dir, "repo")
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  commit(repo, "a")
  process.env.BOARD_SCREEN_STATE = dir
  const config = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: PROFILES, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: repo }
  const store = new FakeStore([project("100", "screen", o.agents ? { agents: o.agents } : {}), ...tasks], { nextId: 1000 })
  const runner = new Runner(store, config, dir, undefined, rex)
  const watcher = new Watcher(store)
  watcher.see([])
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const actions = new Actions(store, eyes)
  const run = (cmd: JacobCommand, args: string[] = []) => jacob(cmd, args, { store, actions, eyes, config, said, noPanes: null, json: false, stdin: async () => "" })
  /** The runner's suggestions, open or not: their line, parts, and how they ended. */
  const filed = () => store.suggestions().filter((s) => s.by === "runner").map((s) => ({ key: s.key, line: s.line, parts: s.parts.map((p) => `${p.act} ${p.issue ?? ""} ${p.value}`.replace("  ", " ")), ended: s.ended }))
  return { store, runner, run, filed, repo }
}

const todo = (id: string, labels: Record<string, string> = {}, o: Parameters<typeof task>[2] = {}) => task(id, { status: "todo", project: "screen", ...labels }, { text: `Issue ${id}`, ...o })

// ---- 1. ready, with nobody on it

test("several ready at once are one suggestion, assigning the default profile; a second look files nothing new", async () => {
  const { runner, filed, store } = setup([todo("1"), todo("2"), todo("3", { status: "backlog" })])
  await runner.look([])
  expect(filed()).toEqual([{ key: "DEV-1000", line: "Assign DEV-1 and DEV-2 to claude", parts: ["assign 1 claude", "assign 2 claude"], ended: null }])
  expect(store.find("1000")).toBeNull() // never an issue
  const made = store.created.length
  await runner.look([])
  await runner.look([])
  expect(store.created).toHaveLength(made)
})

test("one more ready after that is a new suggestion of its own", async () => {
  const { runner, filed, store } = setup([todo("1"), todo("3", { status: "backlog" })])
  await runner.look([])
  await store.label("3", { status: "todo" })
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-1 to claude", "Assign DEV-3 to claude"])
})

test("at most as many as the project has room for, and none when it has no room", async () => {
  const busy = task("9", { status: "progress", project: "screen", agent: "claude", "rex.block": "block:9" }, { text: "Busy" })
  const some = setup([busy, todo("1"), todo("2"), todo("3")], { agents: "2" })
  await some.runner.look([])
  expect(some.filed().map((s) => s.line)).toEqual(["Assign DEV-1 to claude"])
  const none = setup([busy, todo("1")], { agents: "1" })
  await none.runner.look([])
  expect(none.filed()).toEqual([])
})

test("a parent nobody is on isn't suggested, nor listed by issue next (DEV-16591)", async () => {
  const { runner, filed, run } = setup([todo("1"), task("2", { status: "backlog", project: "screen", parent: "1" }, { text: "Sub" }), todo("3")])
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-3 to claude"])
  const next = await run("next")
  expect(next.out).toContain("DEV-3")
  expect(next.out).not.toContain("DEV-1 ")
})

test("a dropped one is left out of the next, and the drop holds", async () => {
  const { runner, filed, run, store } = setup([todo("1"), todo("2"), todo("3", { status: "backlog" })])
  await runner.look([])
  expect((await run("drop", ["DEV-1000"])).code).toBe(0)
  await runner.look([])
  await runner.look([])
  expect(filed()).toEqual([{ key: "DEV-1000", line: "Assign DEV-1 and DEV-2 to claude", parts: ["assign 1 claude", "assign 2 claude"], ended: "dropped" }])
  // One more ready: suggested alone, the dropped ones left out.
  await store.label("3", { status: "todo" })
  await runner.look([])
  expect(filed().filter((s) => !s.ended).map((s) => s.parts)).toEqual([["assign 3 claude"]])
})

test("a dropped start holds for 7 days, then it is suggested again", async () => {
  const { runner, filed, run } = setup([todo("1")])
  await runner.look([])
  await run("drop", ["DEV-1000"])
  await runner.look([], Date.now() + 6 * 86400e3)
  expect(filed().map((s) => s.ended)).toEqual(["dropped"])
  await runner.look([], Date.now() + 8 * 86400e3)
  expect(filed().map((s) => [s.parts, s.ended])).toEqual([
    [["assign 1 claude"], "dropped"],
    [["assign 1 claude"], null],
  ])
})

test("a rule that stops holding takes its suggestion away on the next look", async () => {
  const { runner, filed, store } = setup([todo("1"), todo("5", { status: "backlog" })])
  await runner.look([])
  await store.label("1", { status: "backlog" })
  await runner.look([])
  expect(filed()).toEqual([{ key: "DEV-1000", line: "Assign DEV-1 to claude", parts: ["assign 1 claude"], ended: "withdrawn" }])
  // Back in Todo, it is suggested again, as a new one.
  await store.label("1", { status: "todo" })
  await runner.look([])
  expect(filed().map((s) => s.ended)).toEqual(["withdrawn", null])
})

test("accepted, the issue is assigned and the suggestion ends", async () => {
  const { runner, filed, run, store } = setup([todo("1", {}, { task: { needs: [] } })])
  await runner.look([])
  expect((await run("accept", ["DEV-1000"])).code).toBe(0)
  expect(store.find("1")!.agent).toBe("claude")
  expect(filed()[0]!.ended).toBe("accepted")
})

// ---- 2. waits on a canceled issue

test("one waiting on a canceled issue gets one suggestion an issue to stop waiting; in Backlog it can wait", async () => {
  const { runner, filed } = setup([
    task("1", { status: "backlog", project: "screen" }, { text: "Gone", task: { state: "canceled" } }),
    todo("2", { agent: "claude" }, { task: { needs: ["1"] } }),
    task("3", { status: "review", project: "screen", agent: "claude" }, { text: "Three", task: { needs: ["1"] } }),
    task("4", { status: "backlog", project: "screen" }, { text: "Four", task: { needs: ["1"] } }),
  ])
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Stop DEV-2 waiting on DEV-1", "Stop DEV-3 waiting on DEV-1"])
  const made = filed().length
  await runner.look([])
  expect(filed()).toHaveLength(made)
})

// ---- 3. a parent whose sub-issues are done

const family = (labels: Record<string, string> = {}) => [
  todo("1", labels),
  task("2", { status: "done", project: "screen", parent: "1" }, { text: "Sub A", task: { state: "completed" } }),
  task("3", { status: "done", project: "screen", parent: "1" }, { text: "Sub B", task: { state: "completed" } }),
]

test("a parent whose sub-issues are all done is suggested Done, when its branch has nothing not on main", async () => {
  const { runner, filed, store } = setup(family())
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Move DEV-1 to Done"])
  expect(store.suggestions()[0]!.why).toContain("DEV-2 and DEV-3")
})

test("not when its branch, issue-<n>, has commits not on main: then it has work of its own, so it is ready, and issue next lists it", async () => {
  const { runner, filed, repo, run } = setup(family())
  git(repo, "checkout", "-qb", "issue-1")
  commit(repo, "parent-work")
  git(repo, "checkout", "-q", "main")
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-1 to claude"])
  expect((await run("next")).out).toContain("DEV-1")
})

test("not when its branch has another name, from its branch label, with commits not on main", async () => {
  const { runner, filed, repo } = setup(family({ branch: "jacob/the-parent" }))
  git(repo, "checkout", "-qb", "jacob/the-parent")
  commit(repo, "parent-work")
  git(repo, "checkout", "-q", "main")
  // An issue-1 branch with nothing on it doesn't count: the label names its branch.
  git(repo, "branch", "issue-1", "main")
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-1 to claude"])
})

test("not while it is in review or a sub-issue is open", async () => {
  const review = setup(family({ status: "review" }))
  await review.runner.look([])
  expect(review.filed()).toEqual([])
  const open = setup([...family(), task("4", { status: "todo", project: "screen", parent: "1" }, { text: "Sub C" })])
  await open.runner.look([])
  expect(open.filed().filter((s) => s.line.includes("Done"))).toEqual([])
})

test("a new sub-issue takes the suggestion away", async () => {
  const { runner, filed, store } = setup(family())
  await runner.look([])
  await store.createIssue(store.teams[0]!, "Sub C", { status: "todo", project: "screen", parent: "1" })
  await runner.look([])
  expect(filed().find((s) => s.line === "Move DEV-1 to Done")!.ended).toBe("withdrawn")
})

test("a parent suggested Done isn't suggested to start too; dropped, it is ready again", async () => {
  const { runner, filed, run } = setup(family())
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Move DEV-1 to Done"])
  await run("drop", ["DEV-1000"])
  await runner.look([])
  expect(filed().map((s) => [s.line, s.ended])).toEqual([
    ["Move DEV-1 to Done", "dropped"],
    ["Assign DEV-1 to claude", null],
  ])
})

test("its branch gaining commits after it was suggested withdraws it, within BRANCH_RECHECK", async () => {
  const { runner, filed, repo, store } = setup(family())
  await runner.look([])
  git(repo, "checkout", "-qb", "issue-1")
  commit(repo, "parent-work")
  git(repo, "checkout", "-q", "main")
  await runner.look([], Date.now() + BRANCH_RECHECK + 1000)
  expect(filed()[0]).toMatchObject({ line: "Move DEV-1 to Done", ended: "withdrawn" })
  const said = (await store.thread("1000")).map((m) => m.text)
  expect(said.some((t) => t.includes("issue-1 has commits not on main"))).toBe(true)
})

// ---- review 1

test("more ready than a suggestion holds are filed PARTS_MAX to a suggestion", async () => {
  const { runner, filed } = setup(Array.from({ length: 10 }, (_, k) => todo(String(k + 1))), { agents: "10" })
  await runner.look([])
  expect(filed().map((s) => s.parts.length)).toEqual([8, 2])
  const made = filed().length
  await runner.look([])
  expect(filed()).toHaveLength(made)
})

test("someone else assigned to one part of a bundle: that part is refused, the rest is accepted", async () => {
  const { runner, filed, run, store } = setup([todo("1"), todo("2")])
  await runner.look([])
  expect(filed()[0]!.parts).toEqual(["assign 1 claude", "assign 2 claude"])
  await store.label("1", { agent: "opus" })
  await runner.look([])
  expect(filed()[0]!.ended).toBeNull()
  expect((await run("accept", ["DEV-1000"])).code).toBe(0)
  expect(store.find("1")!.agent).toBe("opus")
  expect(store.find("2")!.agent).toBe("claude")
})

test("an open suggestion holds its room: one earlier in start order isn't suggested past the room", async () => {
  const { runner, filed, store } = setup([todo("1", { status: "backlog" }), todo("2")], { agents: "1" })
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-2 to claude"])
  await store.label("1", { status: "todo" })
  await runner.look([])
  expect(filed().map((s) => s.line)).toEqual(["Assign DEV-2 to claude"])
})
