// A new agent's branch, named by its project's rule and kept in its `branch` label (DEV-12673): the
// label is the only source of the name afterwards, a sub-issue's parent branch included. Rex and the
// board faked; git real, in a temporary repo whose origin is a bare repo beside it.
import {
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Runner } from "../src/runner"
import {
  FakeStore,
  project,
  task,
} from "./fakes"

const spawned: { cwd: string; brief?: string }[] = []
const rex = {
  listAgents: async () => [],
  answer: async () => "",
  spawn: async (o: { cwd: string }) => (spawned.push(o), { block_id: `block:${spawned.length}`, session_id: "s" }),
  closeTab: async () => true,
  paneExists: async () => true,
}

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }

/** A repo `proj` with one commit, and a board with project `proj` (its settings given) and DEV-7,
 *  "Add a retry to the poll", assigned to claude in Todo in it. */
function world(settings: Record<string, string>, labels: Record<string, string> = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "branch-name-")))
  const repo = join(tmp, "proj")
  mkdirSync(repo)
  const git = (...args: string[]) => new TextDecoder().decode(Bun.spawnSync(["git", ...args], { cwd: repo, env }).stdout).trim()
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  // A team's repo has an origin: with pull requests on, a new worktree starts from origin/main (DEV-12755).
  const origin = join(tmp, "origin.git")
  Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", origin], { env })
  git("remote", "add", "origin", origin)
  git("push", "-q", "origin", "main")
  const state = join(tmp, "st")
  mkdirSync(state)
  spawned.length = 0
  const store = new FakeStore([project("50", "proj", settings), task("7", { project: "proj", repo: "proj", agent: "claude", ...labels }, { text: "Add a retry to the poll" })])
  const runner = (branchPrefix?: string, privateRepos?: string[]) =>
    new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { proj: repo }, cwd: repo, ...(branchPrefix ? { branchPrefix } : {}), ...(privateRepos ? { privateRepos } : {}) }, state, join(tmp, "worktrees"), rex)
  return { tmp, repo, git, store, runner, root: join(tmp, "worktrees") }
}

async function start(r: Runner) {
  await r.tick()
  await r.started()
}

test("a start in a project with pull requests on labels a branch named from the title, after the prefix; its folder has - for /", async () => {
  const w = world({ prs: "on" })
  await start(w.runner("jacob/"))
  expect(w.store.labels("7").branch).toBe("jacob/add-a-retry-to-the-poll")
  expect(spawned).toEqual([expect.objectContaining({ cwd: join(w.root, "proj", "jacob-add-a-retry-to-the-poll") })])
  expect(w.git("branch", "--list", "jacob/*")).toContain("jacob/add-a-retry-to-the-poll")
  expect(w.git("branch", "--list", "issue-*")).toBe("")
})

test("with a Linear key the branch starts with it; a name taken here gets -2", async () => {
  const w = world({ prs: "on" }, { linear: "ENG-482" })
  w.git("branch", "eng-482-add-a-retry-to-the-poll")
  await start(w.runner())
  expect(w.store.labels("7").branch).toBe("eng-482-add-a-retry-to-the-poll-2")
  expect(spawned).toEqual([expect.objectContaining({ cwd: join(w.root, "proj", "eng-482-add-a-retry-to-the-poll-2") })])
})

test("with pull requests off the branch is issue-<n>, as before, prefix or not", async () => {
  const w = world({})
  await start(w.runner("jacob/"))
  expect(w.store.labels("7").branch).toBe("issue-7")
  expect(spawned).toEqual([expect.objectContaining({ cwd: join(w.root, "proj", "issue-7") })])
})

test("a branch is named once: a label already there is used, whatever the title says now", async () => {
  const w = world({ prs: "on" }, { branch: "add-a-retry" })
  await start(w.runner())
  expect(w.store.labels("7").branch).toBe("add-a-retry")
  expect(spawned).toEqual([expect.objectContaining({ cwd: join(w.root, "proj", "add-a-retry") })])
})

test("a sub-issue gets the same kind of name, and starts from its parent's branch as its label names it", async () => {
  const w = world({ prs: "on" })
  w.git("checkout", "-q", "-b", "add-a-retry-to-the-poll")
  w.git("commit", "-q", "--allow-empty", "-m", "the parent's work")
  const parentTip = w.git("rev-parse", "HEAD")
  w.git("checkout", "-q", "main")
  w.store.put(task("7", { project: "proj", repo: "proj", status: "progress", branch: "add-a-retry-to-the-poll" }, { text: "Add a retry to the poll" }), task("8", { parent: "DEV-7", agent: "claude" }, { text: "Back off between retries" }))
  await start(w.runner())
  expect(w.store.labels("8").branch).toBe("back-off-between-retries")
  const wt = join(w.root, "proj", "back-off-between-retries")
  expect(spawned).toEqual([expect.objectContaining({ cwd: wt })])
  expect(new TextDecoder().decode(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: wt, env }).stdout).trim()).toBe(parentTip)
  expect(existsSync(join(w.root, "proj", "issue-8"))).toBe(false)
})

test("two issues starting in one look whose titles make the same name get one each, in worktrees of their own", async () => {
  const w = world({ prs: "on" })
  w.store.put(
    task("7", { project: "proj", repo: "proj", agent: "claude" }, { text: "Show the pull request's checks on the board card" }),
    task("9", { project: "proj", repo: "proj", agent: "claude" }, { text: "Show the pull request's checks on the board list" }),
  )
  await start(w.runner())
  const names = [w.store.labels("7").branch, w.store.labels("9").branch].sort()
  expect(names).toEqual(["show-the-pull-request-s-checks-on-the", "show-the-pull-request-s-checks-on-the-2"])
  expect(spawned.map((s) => s.cwd).sort()).toEqual(names.map((n) => join(w.root, "proj", n!)))
})

test("a name taken only on the remote is taken; with pull requests off the remote isn't asked", async () => {
  const w = world({ prs: "on" })
  w.git("push", "-q", "origin", "main:add-a-retry-to-the-poll")
  w.git("update-ref", "-d", "refs/remotes/origin/add-a-retry-to-the-poll") // on origin only, as if pushed by someone else
  expect(w.git("branch", "-a")).not.toContain("add-a-retry")
  const { branches } = await import("../src/worktrees")
  expect((await branches(w.repo))!.has("add-a-retry-to-the-poll")).toBe(true)
  expect((await branches(w.repo, false))!.has("add-a-retry-to-the-poll")).toBe(false)
  await start(w.runner())
  expect(w.store.labels("7").branch).toBe("add-a-retry-to-the-poll-2")
})

// DEV-12806: a team's repo (private: true in the config) before its PR stage: the brief has the rule,
// and the branch stays issue-<n>, which stays local.
test("in a repo the config calls a team's, with pull requests off, the brief has the rule and not the board's key", async () => {
  const w = world({})
  await start(w.runner(undefined, [w.repo]))
  expect(w.store.labels("7").branch).toBe("issue-7")
  const brief = spawned[0]!.brief!
  expect(brief).toStartWith("You're working on: Add a retry to the poll\n\n")
  expect(brief).not.toContain("DEV-7")
  expect(brief).toContain("This repo is shared with a team, and the board is private.")
})

test("in a repo the config doesn't call a team's, with pull requests off, the brief is as before", async () => {
  const w = world({})
  await start(w.runner(undefined, ["/elsewhere"]))
  expect(spawned[0]!.brief).toStartWith("You're working on DEV-7: Add a retry to the poll")
  expect(spawned[0]!.brief).not.toContain("the board is private")
})
