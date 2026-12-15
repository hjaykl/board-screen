// Rebasing at hand-off (DEV-15260): the rule and the words, the git (real git in throwaway repos), and
// the runner from `issue ready` (the board and Rex faked: no network, no panes): a clean rebase the
// reviewer then reads, a conflict that goes back to the worker with no review and no round, a
// worktree with uncommitted work, and a project with pull requests on before and after its PR opens.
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { toItem } from "../src/events"
import {
  conflictForWorker,
  conflictNote,
  noRebase,
  rebasedForWorker,
  rebasedLabels,
  type RebaseFacts,
} from "../src/handoff"
import { rebaseAtHandOff } from "../src/land"
import { takeAnswer } from "../src/requests"
import { Runner } from "../src/runner"
import { ensure } from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

// ---- the rule and the words

test("a hand-off is rebased unless nothing new follows, its PR is open, it's approved, or a reviewer reads it", () => {
  const f: RebaseFacts = { same: false, pr: false, approved: false, reviewing: false, branch: true }
  expect(noRebase(f)).toBeNull()
  expect(noRebase({ ...f, branch: false })).toBe("it has no branch")
  expect(noRebase({ ...f, same: true })).toBe("nothing changed since its review")
  expect(noRebase({ ...f, pr: true })).toBe("its pull request is open")
  expect(noRebase({ ...f, approved: true })).toBe("it is approved and on its way")
  expect(noRebase({ ...f, reviewing: true })).toBe("a reviewer is reading it")
})

test("a conflict tells the worker what to do and Jacob why no review started", () => {
  const r = { done: "conflict" as const, onto: "main", at: "1a2b3c4d5e", files: ["src/a.ts", "docs/b.md"], output: "CONFLICT (content)" }
  expect(conflictForWorker("issue-9", r)).toBe("main moved since issue-9 left it: rebase onto main (1a2b3c4), resolving the conflicts in src/a.ts, docs/b.md, then hand off again. Nothing was handed off, no review started, and your branch is as you left it")
  expect(conflictNote("claude", "issue-9", r)).toBe("↻ Not handed off: main moved, and issue-9 doesn't rebase onto it (conflicts in src/a.ts, docs/b.md). Back to claude to rebase; no review started.")
  const many = { ...r, files: ["1", "2", "3", "4", "5", "6", "7", "8"] }
  expect(conflictNote("claude", "issue-9", many)).toContain("(conflicts in 1, 2, 3, 4, 5, 6 and 2 more)")
  const other = { ...r, files: [], output: "error: a hook said no\n" }
  expect(conflictForWorker("issue-9", other)).toContain("rebase onto main (1a2b3c4), which git couldn't do (error: a hook said no), then hand off again")
})

test("the hand-off's line says it was rebased, and from which commit, or why not", () => {
  const line = (labels: Labels) => {
    const item = toItem(reply("1", "Done.", { author: "claude", kind: "summary", ...labels }))
    return item.type === "event" ? item.line : null
  }
  expect(line({})).toBe("claude: ready for review")
  expect(line(rebasedLabels({ done: "rebased", onto: "main", at: "1a2b3c4d5e" }))).toBe("claude: ready for review · rebased onto main (1a2b3c4)")
  expect(line(rebasedLabels({ done: "dirty", onto: "origin/main", why: "its worktree has uncommitted changes" }))).toBe("claude: ready for review · not rebased onto origin/main: its worktree has uncommitted changes")
  expect(rebasedLabels({ done: "current", onto: "main", at: "1a2b3c4" })).toEqual({})
  expect(rebasedForWorker({ done: "rebased", onto: "main", at: "1a2b3c4d5e" })).toBe(". Your branch was rebased onto main (1a2b3c4) first, cleanly")
  expect(rebasedForWorker({ done: "current", onto: "main", at: "1a2b3c4" })).toBe("")
  expect(rebasedForWorker(null)).toBe("")
})

// ---- the git

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", file)
}
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-handoff-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string

// main, and issue-9's worktree with one commit of work (on `b`); main hasn't moved yet.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  state = join(dir, "state")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  git(repo, "init", "-q", "-b", "main")
  commit(repo, "a", "1\n")
  wt = (await ensure(repo, "issue-9", null, root))!.path
  commit(wt, "b", "work\n")
})
const head = () => git(wt, "rev-parse", "HEAD")

test("a branch whose base moved is rebased onto it; one whose base didn't is left alone", async () => {
  expect(await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })).toEqual({ done: "current", onto: "main", at: git(repo, "rev-parse", "main") })
  commit(repo, "c", "main's\n")
  const main = git(repo, "rev-parse", "main")
  expect(await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })).toEqual({ done: "rebased", onto: "main", at: main })
  expect(git(wt, "rev-parse", "HEAD^")).toBe(main)
  expect(git(wt, "show", "HEAD:b")).toBe("work")
}, GIT_TIMEOUT)

test("a conflict is undone, the branch as it was, with the files that conflicted", async () => {
  commit(wt, "a", "theirs\n")
  commit(repo, "a", "main's\n")
  const was = head()
  const r = await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })
  expect(r).toMatchObject({ done: "conflict", onto: "main", at: git(repo, "rev-parse", "main"), files: ["a"] })
  expect(head()).toBe(was)
  expect(git(wt, "status", "--porcelain")).toBe("")
  expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(false)
}, GIT_TIMEOUT)

test("uncommitted work, or a rebase the worker left under way, is never rebased over", async () => {
  commit(repo, "c", "main's\n")
  writeFileSync(join(wt, "b"), "more work\n")
  const was = head()
  expect(await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })).toEqual({ done: "dirty", onto: "main", why: "its worktree has uncommitted changes" })
  expect(head()).toBe(was)
  git(wt, "checkout", "--", "b")
  // The worker's own rebase, stopped at a conflict and left: an abort here would throw it away.
  commit(wt, "c", "theirs\n")
  try {
    git(wt, "rebase", "main")
  } catch {}
  expect(await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })).toEqual({ done: "busy", onto: "main", why: "a rebase is under way in its worktree" })
  expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(true)
}, GIT_TIMEOUT)

test("the hand-off's own rebase, cut off by a restart, is undone and tried again", async () => {
  commit(wt, "a", "theirs\n")
  commit(repo, "a", "main's\n")
  const was = head()
  // The runner stopped between the conflict and its abort: the rebase is still under way, by its name.
  try {
    execFileSync("git", ["rebase", "main"], { cwd: wt, env: { ...env, GIT_REFLOG_ACTION: "board-handoff" }, stdio: "ignore" })
  } catch {}
  expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(true)
  expect(await rebaseAtHandOff({ repo, branch: "issue-9", onto: "main" })).toMatchObject({ done: "conflict", files: ["a"] })
  expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(false)
  expect(head()).toBe(was)
}, GIT_TIMEOUT)

test("a branch no worktree has checked out isn't rebased", async () => {
  git(repo, "branch", "issue-10", "main")
  commit(repo, "c", "main's\n")
  expect(await rebaseAtHandOff({ repo, branch: "issue-10", onto: "main" })).toEqual({ done: "none" })
}, GIT_TIMEOUT)

// ---- the runner

/** DEV-9 In Progress with its worker in block:w mid-turn, in project `p` (agent review on), and a
 *  runner over it. */
function board(settings: Labels = {}, extra: Labels = {}) {
  const store = new FakeStore([project("1", "p", { test: "none", ...settings }), task("9", { project: "p", status: "progress", agent: "claude", "rex.block": "block:w", branch: "issue-9", "turn.at": "2026-12-15T09:00:00Z", ...extra })])
  const briefs: string[] = []
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => [{ block_id: "block:w", session_id: "s", state: "busy", agent: "claude" }],
    answer: async () => "",
    spawn: async (o: any) => (briefs.push(o.brief), { block_id: `block:rev${briefs.length}`, session_id: "s" }),
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async () => {},
  })
  runner.see([{ block_id: "block:w", session_id: "s", state: "busy", agent: "claude" } as any])
  let k = 0
  return {
    store,
    briefs,
    runner,
    /** The worker's `issue ready`, and the runner's answer to it. */
    async handOff() {
      const id = `h${k++}`
      await runner.handle({ kind: "ready", issue: "", block: "block:w", text: "Done.", id })
      return takeAnswer(id, state)!
    },
    get labels() {
      return store.labels("9")
    },
    get summary() {
      return store.posted.findLast((p) => p.labels?.kind === "summary")
    },
  }
}

test("a clean rebase at hand-off: the reviewer starts on the rebased head, and the hand-off says from which commit", async () => {
  commit(repo, "c", "main's\n")
  const main = git(repo, "rev-parse", "main")
  const b = board()
  const a = await b.handOff()
  expect(a).toEqual({ ok: true, text: `handed off; it is In Review with your summary on its thread. Your branch was rebased onto main (${main.slice(0, 7)}) first, cleanly` })
  expect(git(wt, "rev-parse", "HEAD^")).toBe(main)
  expect(b.briefs).toHaveLength(1)
  expect(b.labels).toMatchObject({ status: "review", review: "agent", "review.round": "1", "review.head": head() })
  expect(b.summary!.labels).toMatchObject({ rebased: main, "rebased.onto": "main" })
  // Nobody is told anything else: no note beside the hand-off.
  expect(b.store.posted.filter((p) => p.labels?.author === "runner")).toEqual([])
}, GIT_TIMEOUT)

test("a hand-off whose base hasn't moved isn't rebased, and its line says nothing of it", async () => {
  const was = head()
  const b = board()
  expect((await b.handOff()).ok).toBe(true)
  expect(head()).toBe(was)
  expect(b.summary!.labels?.rebased).toBeUndefined()
  expect(b.labels).toMatchObject({ status: "review", review: "agent" })
}, GIT_TIMEOUT)

test("a conflicting rebase goes back to the worker: nothing handed off, no review, no round counted", async () => {
  commit(wt, "a", "theirs\n")
  commit(repo, "a", "main's\n")
  const was = head()
  // A fix round (review.fix): a refused hand-off doesn't count as its review.
  const b = board({}, { "review.fix": "1", "review.round": "1" })
  const a = await b.handOff()
  expect(a.ok).toBe(false)
  expect(!a.ok && a.error).toBe(`main moved since issue-9 left it: rebase onto main (${git(repo, "rev-parse", "main").slice(0, 7)}), resolving the conflicts in a, then hand off again. Nothing was handed off, no review started, and your branch is as you left it`)
  expect(head()).toBe(was)
  expect(git(wt, "status", "--porcelain")).toBe("")
  expect(b.briefs).toEqual([])
  expect(b.labels).toMatchObject({ status: "progress", "review.fix": "1", "review.round": "1", "turn.at": "2026-12-15T09:00:00Z" })
  expect(b.labels.review).toBeUndefined()
  expect(b.summary).toBeUndefined()
  expect(b.store.posted.map((p) => p.text)).toEqual(["↻ Not handed off: main moved, and issue-9 doesn't rebase onto it (conflicts in a). Back to claude to rebase; no review started."])

  // The worker rebases, resolving it, and hands off again: its next round, as if the first never was.
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, "a", "both\n")
  expect((await b.handOff()).ok).toBe(true)
  expect(b.briefs).toHaveLength(1)
  expect(b.labels).toMatchObject({ status: "review", review: "agent", "review.round": "2" })
}, GIT_TIMEOUT)

test("uncommitted work at hand-off isn't rebased: the hand-off goes on, saying so", async () => {
  commit(repo, "c", "main's\n")
  writeFileSync(join(wt, "b"), "more work\n")
  const was = head()
  const b = board()
  const a = await b.handOff()
  expect(a).toEqual({ ok: true, text: "handed off; it is In Review with your summary on its thread. It wasn't rebased onto main first: its worktree has uncommitted changes" })
  expect(head()).toBe(was)
  expect(b.summary!.labels).toMatchObject({ rebased: "no", "rebased.onto": "main", why: "its worktree has uncommitted changes" })
  expect(b.briefs).toHaveLength(1)
}, GIT_TIMEOUT)

test("a hand-off with a rebase of the worker's under way is refused: no reviewer could read it", async () => {
  commit(wt, "a", "theirs\n")
  commit(repo, "a", "main's\n")
  try {
    git(wt, "rebase", "main")
  } catch {}
  const b = board()
  const a = await b.handOff()
  expect(!a.ok && a.error).toBe("not handed off: a rebase is under way in its worktree. Finish it (`git rebase --continue`, or commit the merge) or abort it, then hand off again. Nothing was handed off and no review started")
  expect(existsSync(join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge"))).toBe(true) // the worker's, left alone
  expect(b.briefs).toEqual([])
  expect(b.labels.status).toBe("progress")
  expect(b.summary).toBeUndefined()
}, GIT_TIMEOUT)

// Review 1: the main checkout on a branch of Jacob's own; the hand-off goes onto main, as the
// landing does, and the reviewer diffs against main, so that branch never rides along.
test("a hand-off is rebased onto main, not onto whatever the main checkout has", async () => {
  git(repo, "checkout", "-q", "-b", "jacobs-wip")
  commit(repo, "wip", "unfinished\n")
  git(repo, "checkout", "-q", "main")
  commit(repo, "c", "main's\n")
  const main = git(repo, "rev-parse", "main")
  git(repo, "checkout", "-q", "jacobs-wip")
  const b = board()
  const a = await b.handOff()
  expect(a.ok && a.text).toContain(`rebased onto main (${main.slice(0, 7)})`)
  expect(git(wt, "rev-parse", "HEAD^")).toBe(main)
  expect(git(wt, "log", "--format=%s", "main..HEAD")).toBe("b")
  expect(b.briefs[0]).toContain("main...")
  expect(b.briefs[0]).not.toContain("jacobs-wip")
}, GIT_TIMEOUT)

test("a hand-off while a reviewer reads its worktree isn't rebased under it", async () => {
  commit(repo, "c", "main's\n")
  const was = head()
  const b = board({}, { status: "review", review: "agent", "review.block": "block:rev" })
  b.runner.see([{ block_id: "block:w", session_id: "s", state: "busy", agent: "claude" }, { block_id: "block:rev", session_id: "s", state: "busy", agent: "pi" }] as any)
  expect((await b.handOff()).ok).toBe(true)
  expect(head()).toBe(was)
  expect(b.briefs).toEqual([])
}, GIT_TIMEOUT)

/** main on a remote of its own, and a teammate's commit on it since issue-9 started: origin/main
 *  moves once the runner fetches. Local main stays behind, as it does with pull requests on. */
function teammateMoved(): string {
  const origin = join(repo, "..", "origin.git")
  git(repo, "init", "-q", "--bare", origin)
  git(repo, "remote", "add", "origin", origin)
  git(repo, "push", "-q", "origin", "main")
  git(repo, "fetch", "-q", "origin")
  const mate = join(repo, "..", "mate")
  git(join(repo, ".."), "clone", "-q", origin, mate)
  commit(mate, "c", "a teammate's\n")
  git(mate, "push", "-q", "origin", "main")
  return git(mate, "rev-parse", "HEAD")
}

test("with pull requests on, before its PR exists: fetched, and rebased onto origin/main", async () => {
  const theirs = teammateMoved()
  const b = board({ prs: "on" })
  const a = await b.handOff()
  expect(a).toEqual({ ok: true, text: `handed off; it is In Review with your summary on its thread. Your branch was rebased onto origin/main (${theirs.slice(0, 7)}) first, cleanly` })
  expect(git(wt, "rev-parse", "HEAD^")).toBe(theirs)
  expect(b.summary!.labels).toMatchObject({ rebased: theirs, "rebased.onto": "origin/main" })
  expect(b.briefs).toHaveLength(1)
}, GIT_TIMEOUT)

test("with pull requests on, once its PR is open: never rebased at hand-off", async () => {
  teammateMoved()
  const was = head()
  const b = board({ prs: "on" }, { pr: "14", "pr.state": "draft", "pr.head": was })
  expect((await b.handOff()).ok).toBe(true)
  expect(head()).toBe(was)
  expect(b.summary!.labels?.rebased).toBeUndefined()
}, GIT_TIMEOUT)
