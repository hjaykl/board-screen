// Merged means the PR merged, not git's ancestry, with pull requests on (DEV-12694). A rebase merge on
// GitHub writes new commits, and a squash merge one commit for many, so the branch's commits are never
// ancestors of main afterwards. Each reader of "unmerged" is tried on such a branch: `>`'s question
// (Actions.beforeDone), the resurrected agent's brief (src/runner/resurrect.ts) and the clear-up of a
// Done issue (src/runner/clear-up.ts, which never read git's ancestry: tried so it stays that way).
// Real git with a real remote in a temporary folder, squash-merged from a teammate's clone; the board
// and Rex faked.

import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { prMerged } from "../src/pr-state"
import { Runner } from "../src/runner"
import { Watcher } from "../src/watch"
import { ensure } from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  message,
  project,
  reply,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", file)
}
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-merged-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string
const BRANCH = "eng-482-add-a-retry"
const MERGED_EVENT = { author: "runner", kind: "merged", into: "main", by: "sam", pr: "14", url: "https://github.com/acme/app/pull/14" }

// The issue's branch has two commits; a teammate squash-merged them into origin's main as one, and
// the main checkout has fetched it, so origin/main has the work but none of the branch's commits.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  const origin = join(dir, "origin.git")
  const mate = join(dir, "mate")
  repo = join(dir, "app")
  root = join(dir, "wt")
  state = join(dir, "state")
  mkdirSync(state, { recursive: true })
  git(dir, "init", "-q", "--bare", "-b", "main", origin)
  git(dir, "clone", "-q", origin, repo)
  commit(repo, "a", "1\n")
  git(repo, "push", "-q", "origin", "main")
  wt = (await ensure(repo, BRANCH, null, root, true))!.path
  commit(wt, "retry", "retry()\n")
  commit(wt, "backoff", "backoff()\n")
  git(dir, "clone", "-q", origin, mate)
  git(mate, "fetch", "-q", repo, BRANCH)
  git(mate, "merge", "-q", "--squash", "FETCH_HEAD")
  git(mate, "commit", "-qm", "Add a retry (#14)")
  git(mate, "push", "-q", "origin", "main")
  git(repo, "fetch", "-q", "origin")
  expect(git(repo, "rev-list", "--count", `origin/main..${BRANCH}`)).toBe("2") // git calls it unmerged
})

/** DEV-9 in project p (pull requests on unless `prs` says), on BRANCH, with `labels`, and `replies`. */
function world(labels: Labels = {}, replies: Labels[] = [], prs = "on") {
  return new FakeStore([
    project("1", "p", { test: "none", prs }),
    task("9", { project: "p", status: "review", review: "pr", agent: "claude", branch: BRANCH, pr: "14", "pr.state": "ready", ...labels }, { text: "Add a retry" }),
    ...replies.map((l, i) => message(String(20 + i), "9", "event", l)),
  ])
}

test("a PR merged: pr.state says so, or its merged event does; a landing on local main isn't a PR's", () => {
  expect(prMerged({ state: "merged" })).toBe(true)
  expect(prMerged({ state: "ready" })).toBe(false)
  expect(prMerged({ state: "ready" }, [reply("1", "merged", MERGED_EVENT)])).toBe(true)
  expect(prMerged({ state: "ready" }, [reply("1", "merged", { author: "runner", kind: "merged", into: "main" })])).toBe(false)
  expect(prMerged(null, [reply("1", "merged", MERGED_EVENT)])).toBe(false) // no PR
  // A linked PR's merge (DEV-12726) isn't the issue's own PR's.
  expect(prMerged({ number: 14, state: "ready" }, [reply("1", "merged", { ...MERGED_EVENT, pr: "21" })])).toBe(false)
  expect(prMerged({ number: 14, state: "ready" }, [reply("1", "merged", MERGED_EVENT)])).toBe(true)
})

test("> on an issue whose PR merged asks nothing of its commits; with no merged PR it asks as before", async () => {
  // pr.state merged: whatever git says.
  let store = world({ "pr.state": "merged" })
  expect(await new Actions(store, new Watcher(store)).beforeDone(store.issue("9"), repo)).toBeNull()
  // The runner stopped between the merged event and its label: the event is enough, open or not.
  store = world({}, [MERGED_EVENT])
  expect(await new Actions(store, new Watcher(store)).beforeDone(store.issue("9"), repo)).toBeNull()
  // Its PR still open: asked about, as before.
  store = world()
  expect((await new Actions(store, new Watcher(store)).beforeDone(store.issue("9"), repo))?.question).toBe("PR #14 is still open (it stays open on GitHub): Done anyway?")
  // No PR at all: git's count, as before.
  store = world({ pr: undefined, "pr.state": undefined })
  expect((await new Actions(store, new Watcher(store)).beforeDone(store.issue("9"), repo))?.question).toBe(`${BRANCH} has 2 commits not on origin/main: Done anyway?`)
  // Pull requests off: a PR's state isn't read, and git decides.
  store = world({ "pr.state": "merged" }, [], "off")
  expect((await new Actions(store, new Watcher(store)).beforeDone(store.issue("9"), repo))?.question).toBe(`${BRANCH} has 2 commits not on main: Done anyway?`)
}, GIT_TIMEOUT)

/** Writing to Done DEV-9 brings its agent back: the brief it's sent. */
async function resurrected(labels: Labels, replies: Labels[] = []) {
  git(repo, "worktree", "remove", "--force", wt) // cleared up at Done; the branch stays
  const store = new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "done", agent: "claude", branch: BRANCH, resume: JSON.stringify(["claude", "--resume", "c9"]), "sent.upto": "2", ...labels }, { text: "Add a retry" }),
    message("2", "9", "done", { author: "claude" }),
    ...replies.map((l, i) => message(String(20 + i), "9", "event", l)),
    message("30", "9", "one more thing"),
  ])
  const lines: string[] = []
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    resume: async (o) => (lines.push(o.line), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
  })
  await r.handle({ kind: "resurrect", issue: "9", repo })
  await r.started()
  expect(r.lastError).toBeNull()
  return readFileSync(lines[0]!.match(/cat (\S+) &&/)![1]!, "utf8")
}

test("a resurrected agent whose PR merged is told it's Done and merged, not that its commits never reached main", async () => {
  expect(await resurrected({ pr: "14", "pr.state": "merged" })).toStartWith("DEV-9 is Done and merged.")
}, GIT_TIMEOUT)

test("its merged event alone is enough for the brief", async () => {
  expect(await resurrected({ pr: "14", "pr.state": "ready" }, [MERGED_EVENT])).toStartWith("DEV-9 is Done and merged.")
}, GIT_TIMEOUT)

test("with no merged PR the brief goes by git, as before", async () => {
  expect(await resurrected({})).toStartWith(`DEV-9 is Done, but ${BRANCH} has 2 commits that never reached main.`)
}, GIT_TIMEOUT)

test("a Done issue whose PR merged is cleared up though git calls its branch unmerged", async () => {
  const store = world({ status: "done", review: undefined, "pr.state": "merged", "rex.block": "block:w" })
  let closed = 0
  const r = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    closeTab: async () => (closed++, true),
  })
  await r.clearLeftover()
  expect(r.lastError).toBeNull()
  expect(closed).toBe(1)
  expect(existsSync(wt)).toBe(false) // the worktree went
  expect(git(repo, "branch", "--list", BRANCH)).toContain(BRANCH) // the branch stays
  expect(store.labels("9")["rex.block"]).toBeUndefined()
  expect(store.labels("9").leftover).toBeUndefined()
}, GIT_TIMEOUT)
