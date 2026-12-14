// A repo's hooks (src/hooks.ts): the "worktree created" setup found and run in the right folder with
// the right variables, the config's command when the repo has no script, and a failing setup
// stopping the agent's start (Rex and the board faked; git real).
import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readRepos } from "../src/config"
import { findHook, runHook } from "../src/hooks"
import type { Issue, Reply } from "../src/model"

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)))

// What the hook saw: its folder and variables, one per line.
const REPORT = `#!/bin/sh\necho "cwd=$(pwd)"\necho "repo=$BOARD_REPO"\necho "branch=$BOARD_BRANCH"\necho "event=$BOARD_EVENT"\necho oops >&2\n`

test("the repo's .board/worktree-setup runs in the worktree, with BOARD_REPO and BOARD_BRANCH, its output logged", async () => {
  const dir = temp("hook")
  mkdirSync(join(dir, ".board"))
  writeFileSync(join(dir, ".board/worktree-setup"), REPORT)
  chmodSync(join(dir, ".board/worktree-setup"), 0o755)
  const log = join(dir, "state/x.log")
  const r = await runHook("worktree created", { cwd: dir, repo: "/main", env: { BOARD_BRANCH: "issue-3" }, configured: { worktreeSetup: "exit 9" }, log })
  expect(r).toMatchObject({ source: ".board/worktree-setup", code: 0, log })
  expect(r!.output).toContain(`cwd=${dir}\nrepo=/main\nbranch=issue-3\nevent=worktree created\noops`)
  expect(readFileSync(log, "utf8")).toBe(r!.output)
})

test("a script that isn't executable still runs, with sh", async () => {
  const dir = temp("hook")
  mkdirSync(join(dir, ".board"))
  writeFileSync(join(dir, ".board/worktree-setup"), "echo plain; exit 4\n")
  expect(findHook("worktree created", dir)!.cmd).toEqual(["sh", join(dir, ".board/worktree-setup")])
  const r = await runHook("worktree created", { cwd: dir, repo: dir, log: join(dir, "l.log") })
  expect(r).toMatchObject({ code: 4 })
  expect(r!.output).toContain("plain")
})

test("with no script, the config's worktreeSetup runs; with neither, nothing does", async () => {
  const dir = temp("hook")
  const r = await runHook("worktree created", { cwd: dir, repo: "/main", env: { BOARD_BRANCH: "b" }, configured: { worktreeSetup: 'echo "$BOARD_REPO $BOARD_BRANCH"; pwd' }, log: join(dir, "l.log") })
  expect(r).toMatchObject({ source: "worktreeSetup in the config", code: 0 })
  expect(r!.output).toContain(`/main b\n${dir}`)
  expect(await runHook("worktree created", { cwd: dir, repo: dir, log: join(dir, "n.log") })).toBeNull()
  expect(existsSync(join(dir, "n.log"))).toBe(false)
})

test("a setup that runs too long is stopped and fails", async () => {
  const dir = temp("hook")
  const r = await runHook("worktree created", { cwd: dir, repo: dir, configured: { worktreeSetup: "sleep 5" }, log: join(dir, "l.log"), timeout: 100 })
  expect(r!.code).not.toBe(0)
  expect(r!.output).toContain("stopped after")
})

test("a repo's config entry is its folder, or { path, worktreeSetup }", () => {
  expect(readRepos({ a: "/x/a", b: { path: "/x/b", worktreeSetup: "uv sync" }, c: { path: "/x/c" } })).toEqual({
    repos: { a: "/x/a", b: "/x/b", c: "/x/c" },
    hooks: { "/x/b": { worktreeSetup: "uv sync" } },
  })
  expect(() => readRepos({ d: {} as any })).toThrow("repos.d names no path")
})

// ---- the runner: the setup runs before the agent starts, and a failing one stops it

const spawned: any[] = []
// What the runner asks Rex, faked (its RunnerDeps): passed to each Runner below.
const rex = {
  listAgents: async () => [],
  answer: async () => "",
  spawn: async (o: any) => (spawned.push({ ...o, node_modules: existsSync(join(o.cwd, "node_modules")) }), { block_id: `block:${spawned.length}`, session_id: "s" }),
  closeTab: async () => true,
  paneExists: async () => true,
}

const issue = { id: "7", key: "DEV-7", title: "Do it", body: "", status: "todo", project: null, agent: null, parent: null, waitingYou: false, waitingSince: null, review: null, needs: [], createdAt: "2026-12-14T10:00:00Z", version: 1, team: { channel: "dev", key: "DEV", name: "Dev" } } as unknown as Issue

class FakeStore {
  labels: Record<string, string> = {}
  posted: { text: string; labels?: Record<string, string> }[] = []
  error: string | null = null
  issues = () => [issue]
  labelOf = (_id: string, k: string) => this.labels[k] ?? null
  taskState = () => "ready"
  openNeeds = () => []
  projectLabel = () => null
  label = async (_id: string, set: Record<string, string>, unset: string[] = []) => {
    Object.assign(this.labels, set)
    for (const k of unset) delete this.labels[k]
  }
  reply = async (_id: string, text: string, labels?: Record<string, string>) => (this.posted.push({ text, labels }), { id: "r" })
  thread = async (): Promise<Reply[]> => []
}

// A repo whose committed setup makes node_modules, once $BOARD_REPO/../ok exists.
function world(script = '#!/bin/sh\n[ -e "$BOARD_REPO/../ok" ] || { echo "no packages for $BOARD_BRANCH"; exit 3; }\nmkdir node_modules\n') {
  const tmp = temp("hook-run")
  const repo = join(tmp, "proj")
  mkdirSync(join(repo, ".board"), { recursive: true })
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "main")
  if (script) {
    writeFileSync(join(repo, ".board/worktree-setup"), script)
    chmodSync(join(repo, ".board/worktree-setup"), 0o755)
    git("add", ".")
  }
  git("commit", "-q", "--allow-empty", "-m", "first")
  spawned.length = 0
  return { tmp, repo, state: join(tmp, "state"), root: join(tmp, "worktrees"), store: new FakeStore() }
}

test("a new worktree is set up before its agent starts", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  const runner = new Runner(w.store as any, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", cwd: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0]).toMatchObject({ cwd: join(w.root, "proj", "issue-7"), node_modules: true })
  expect(readFileSync(join(w.state, "worktrees/proj/issue-7.log"), "utf8")).toContain(".board/worktree-setup")
  expect(existsSync(join(w.state, "worktrees/proj/issue-7.unfinished"))).toBe(false)
  expect(w.store.labels).toMatchObject({ "rex.block": "block:1", branch: "issue-7" })
})

test("a sub-issue with no repo of its own starts in its parent's repo, from its parent's branch (DEV-90)", async () => {
  const { Runner } = await import("../src/runner")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  Bun.spawnSync(["git", "branch", "issue-6"], { cwd: w.repo })
  const parent = { ...issue, id: "6", key: "DEV-6", status: "progress", repo: "proj" }
  const sub = { ...issue, agent: "claude", parent: "6", repo: null, blockedBy: [] }
  w.store.issues = () => [parent, sub] as unknown as Issue[]
  w.store.labelOf = (id: string, k: string) => (id === "6" ? ((parent as any)[k] ?? null) : (w.store.labels[k] ?? null))
  mkdirSync(w.state, { recursive: true })
  // cwd is elsewhere: a start there would be the wrong folder.
  const runner = new Runner(w.store as any, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { proj: w.repo }, cwd: temp("elsewhere") }, w.state, w.root, rex)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0]).toMatchObject({ cwd: join(w.root, "proj", "issue-7") })
})

test("a failing setup stops the start and says why in the thread; started again, it runs again", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world()
  const runner = new Runner(w.store as any, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", cwd: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(0)
  expect(w.store.posted).toHaveLength(1)
  expect(w.store.posted[0]!.labels).toMatchObject({ author: "runner", kind: "setup-failed" })
  expect(w.store.posted[0]!.text).toContain("The agent didn't start")
  expect(w.store.posted[0]!.text).toContain("exit 3")
  expect(w.store.posted[0]!.text).toContain("no packages for issue-7")
  expect(w.store.labels.waiting).toBe("you")
  expect(w.store.labels["rex.block"]).toBeUndefined()

  // Fixed, and started again: the worktree is there now, but its setup never finished, so it runs.
  writeFileSync(join(w.tmp, "ok"), "")
  enqueue({ kind: "assign", issue: "7", profile: "claude", cwd: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0].node_modules).toBe(true)
  expect(w.store.labels.waiting).toBeUndefined()
})

test("a repo with no script uses its config entry's worktreeSetup", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const w = world("")
  const hooks = { [w.repo]: { worktreeSetup: 'echo "$BOARD_BRANCH" > from-config' } }
  const runner = new Runner(w.store as any, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { proj: w.repo }, hooks, cwd: w.repo }, w.state, w.root, rex)
  enqueue({ kind: "assign", issue: "7", profile: "claude", cwd: w.repo }, w.state)
  await runner.tick()
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(readFileSync(join(w.root, "proj/issue-7/from-config"), "utf8")).toBe("issue-7\n")
})

test("an assigned issue in Todo starts by itself, briefed with what its finished blocker did", async () => {
  const { Runner } = await import("../src/runner")
  const w = world()
  writeFileSync(join(w.tmp, "ok"), "")
  const blocker = { ...issue, id: "6", key: "DEV-6", title: "The groundwork", status: "done" } as Issue
  const mine = { ...issue, agent: "claude", needs: ["6"] } as Issue
  w.store.issues = () => [blocker, mine]
  w.store.taskState = () => "completed"
  mkdirSync(w.state, { recursive: true })
  w.store.thread = async () => [{ id: "s", who: "pi", agent: true, kind: "summary", summary: true, text: "Laid the groundwork.", at: "", version: 1 }]
  const runner = new Runner(w.store as any, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd: w.repo }, w.state, w.root, rex)
  await runner.tick()
  await runner.tick() // already starting: not started twice
  await runner.started()
  expect(spawned).toHaveLength(1)
  expect(spawned[0].brief).toContain("### DEV-6: The groundwork")
  expect(spawned[0].brief).toContain("Laid the groundwork.")
  expect(w.store.labels).toMatchObject({ agent: "claude", status: "progress", "rex.block": "block:1" })
})
