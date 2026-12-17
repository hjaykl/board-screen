// Landings pushed after the fact (DEV-17906, src/runner/pushed.ts): a landing in a project that doesn't
// push labels its issue landed and landed.sha without landed.pushed, so its Done card says `● main (not
// pushed)`; once origin's main has that commit (Jacob pushed by hand, or a later push=true landing
// pushed all of main), the runner labels it landed.pushed and the mark goes. Real git with a real remote
// in a temporary folder; the board and Rex faked.
import {
  afterAll,
  beforeEach,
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
import { doneMark } from "../src/parked"
import { Runner } from "../src/runner"
import { EVERY } from "../src/runner/pushed"
import { ensure } from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", file)
  git(cwd, "commit", "-q", "-m", file)
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pushed-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, state: string

// main on origin; issue-9 adds `b` on top of it.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  state = join(dir, "state")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  const origin = join(dir, "origin.git")
  git(dir, "init", "-q", "--bare", "-b", "main", origin)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "remote", "add", "origin", origin)
  commit(repo, "a", "1\n")
  git(repo, "push", "-q", "origin", "main")
  const wt = (await ensure(repo, "issue-9", null, root))!.path
  commit(wt, "b", "2\n")
})

/** DEV-9 in Jacob's review, its worker idle, in project `p` with these settings; approved and landed. */
async function landed(settings: Labels) {
  const store = new FakeStore([
    project("1", "p", { test: "none", ...settings }),
    task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "issue-9" }),
  ])
  const rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async () => "",
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async () => {},
  })
  await runner.tick()
  await runner.approve(store.issue("9"), repo)
  await runner.landed()
  return { store, runner, labels: () => store.labels("9") }
}

test("a landing that didn't push says so until origin's main has it, then it's pushed: by hand, or by a later landing", async () => {
  const b = await landed({})
  const head = git(repo, "rev-parse", "main")
  expect(b.labels()).toMatchObject({ status: "done", landed: "main", "landed.sha": head })
  expect(b.labels()["landed.pushed"]).toBeUndefined()
  expect(doneMark({ merged: null, landed: b.store.issue("9").landed!.into, pushed: b.store.issue("9").landed!.pushed })?.s).toBe("● main (not pushed)")
  // Not pushed yet: a look leaves it.
  const t0 = Date.now()
  await b.runner.look([], t0)
  expect(b.labels()["landed.pushed"]).toBeUndefined()
  // Jacob pushes main by hand (more on top of it too); the next look past EVERY sees it.
  commit(repo, "c", "3\n")
  git(repo, "push", "-q", "origin", "main")
  await b.runner.look([], t0 + 1000)
  expect(b.labels()["landed.pushed"]).toBeUndefined() // not looked again so soon
  await b.runner.look([], t0 + EVERY + 1)
  expect(b.labels()["landed.pushed"]).toBe("yes")
  expect(doneMark({ merged: null, landed: b.store.issue("9").landed!.into, pushed: b.store.issue("9").landed!.pushed })).toBeNull()
}, GIT_TIMEOUT)

test("a landing that pushed is pushed at once", async () => {
  const b = await landed({ push: "true" })
  expect(b.labels()).toMatchObject({ status: "done", landed: "main", "landed.pushed": "yes", "landed.sha": git(repo, "rev-parse", "main") })
}, GIT_TIMEOUT)
