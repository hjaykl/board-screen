// Approving merges (DEV-184): landing a branch on main in throwaway repos, and the runner's side of
// an approval with the board faked (no network, no panes).
import { afterAll, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { land, LandError, tail, testCommand } from "../src/land"
import { isOn, needsYou, reviewFacts, type Issue, type Reply } from "../src/model"
import { landedText, notLandedForWorker } from "../src/notes"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { notesWarning } from "../src/watch"
import { diffStat, diffText, ensure, parseShortstat } from "../src/worktrees"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
process.env.GIT_CONFIG_GLOBAL = "/dev/null"
for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim()
const commit = (cwd: string, file: string, text: string, msg = file) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", msg)
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-land-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string

// A repo with main checked out, and a worktree on issue-1 with one commit of work.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  commit(repo, "a", "1\n", "first")
  wt = (await ensure(repo, "issue-1", null, root))!.path
  commit(wt, "b", "work\n", "the work")
})

test("an approved branch is rebased onto main, tested and fast-forwarded", async () => {
  commit(repo, "c", "meanwhile\n", "main moved on")
  const was = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-1", push: false, test: "test -f b && test -f c" })
  expect(r).toMatchObject({ base: "main", was, commits: 1, test: "test -f b && test -f c", pushed: false })
  expect(git(repo, "rev-parse", "main")).toBe(r.to)
  expect(git(repo, "rev-parse", "issue-1")).toBe(r.to)
  expect(git(repo, "rev-parse", "main~1")).toBe(was) // rebased: a line, no merge commit
  expect(existsSync(join(repo, "b"))).toBe(true) // the main checkout follows
  expect(landedText("issue-1", r)).toContain("issue-1 rebased onto main, the tests passed (`test -f b && test -f c`)")
})

test("a rebase that conflicts lands nothing and leaves the branch as it was", async () => {
  commit(wt, "a", "theirs\n", "edit a on the branch")
  commit(repo, "a", "ours\n", "edit a on main")
  const main = git(repo, "rev-parse", "main")
  const branch = git(repo, "rev-parse", "issue-1")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e).toBeInstanceOf(LandError)
  expect(e.step).toBe("rebase")
  expect(e.message).toContain("conflicts in a")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(git(repo, "rev-parse", "issue-1")).toBe(branch)
  expect(git(wt, "status", "--porcelain")).toBe("") // the rebase was undone
})

test("tests that fail land nothing", async () => {
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "echo 'FAIL: one' && exit 1" }).catch((e) => e)
  expect(e.step).toBe("tests")
  expect(e.output).toContain("FAIL: one")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(notLandedForWorker("DEV-1", "issue-1", "main", e, "issue")).toContain("FAIL: one")
})

test("uncommitted work in the issue's worktree stops it", async () => {
  writeFileSync(join(wt, "loose"), "x")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e.step).toBe("dirty")
})

test("main's checkout with changes to the files that land stops it before anything moves", async () => {
  writeFileSync(join(repo, "b"), "mine\n") // untracked there, and the branch adds b
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-1", push: false, test: "none" }).catch((e) => e)
  expect(e.step).toBe("main")
  expect(e.message).toContain("b")
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("with push it goes to origin first; a refused push lands nothing", async () => {
  const bare = join(tmp, `origin-${n}.git`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare)
  git(repo, "push", "-q", "origin", "main")
  const r = await land({ root, repo, branch: "issue-1", push: true, test: "none" })
  expect(r.pushed).toBe(true)
  expect(git(bare, "rev-parse", "main")).toBe(r.to)

  // Someone else pushed meanwhile: the push is refused, and main here stays.
  const other = join(tmp, `other-${n}`)
  git(tmp, "clone", "-q", bare, other)
  commit(other, "z", "theirs\n")
  git(other, "push", "-q", "origin", "main")
  const w2 = (await ensure(repo, "issue-2", null, root))!.path
  commit(w2, "d", "more\n")
  const main = git(repo, "rev-parse", "main")
  const e = await land({ root, repo, branch: "issue-2", push: true, test: "none" }).catch((e) => e)
  expect(e.step).toBe("push")
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("a sub-issue lands on its parent's branch, never on main with the parent's work", async () => {
  // issue-1 (the parent) has unreviewed work; issue-2 was cut from it and adds its own.
  const sub = (await ensure(repo, "issue-2", "issue-1", root))!.path
  commit(sub, "s", "sub\n", "the sub-issue's work")
  commit(wt, "p", "more\n", "the parent's later work") // so this is a rebase, not a plain fast-forward
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-2", parent: "issue-1", push: true, test: "none" })
  expect(r).toMatchObject({ base: "issue-1", commits: 1, pushed: false }) // only its own commit; a parent's branch isn't pushed
  expect(git(repo, "rev-parse", "issue-1")).toBe(r.to)
  expect(existsSync(join(wt, "s"))).toBe(true) // the parent's worktree follows
  expect(git(repo, "rev-parse", "main")).toBe(main)
  // A parent with no branch of its own: main, as its branch was cut from there.
  const lone = (await ensure(repo, "issue-4", null, root))!.path
  commit(lone, "l", "x\n")
  expect((await land({ root, repo, branch: "issue-4", parent: "issue-99", push: false, test: "none" })).base).toBe("main")
})

test("approving a sub-issue lands it on its parent's branch", async () => {
  const sub = (await ensure(repo, "issue-2", "issue-1", root))!.path
  commit(sub, "s", "sub\n")
  const b = board({ branch: "issue-2" }, { test: "none" })
  b.store.issues = () => [{ ...b.toIssue(), parent: "1" }] as Issue[] // parent label 1: branch issue-1
  const r = new Runner(b.store, CONFIG(repo))
  const main = git(repo, "rev-parse", "main")
  await r.approve({ ...b.toIssue(), parent: "1" }, repo)
  await r.landed()
  expect(b.issue.labels.status).toBe("done")
  expect(b.posted.at(-1)?.text).toContain("issue-2 rebased onto issue-1")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(git(repo, "rev-parse", "issue-1")).toBe(git(repo, "rev-parse", "issue-2"))
})

test("a missing branch is refused; one with nothing new is already landed, untouched", async () => {
  expect((await land({ root, repo, branch: "issue-9", push: false }).catch((e) => e)).message).toContain("no branch issue-9")
  git(repo, "branch", "issue-3")
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-3", push: false, test: "exit 1" })
  expect(r).toMatchObject({ base: "main", to: main, was: main, commits: 0, test: null, pushed: false, already: true })
  expect(landedText("issue-3", r)).toContain("already on main")
  expect(existsSync(join(root, "proj", "issue-3"))).toBe(false) // no worktree made for it
})

test("a branch merged into main but not pushed: main is pushed when the project pushes", async () => {
  const bare = join(tmp, `bare-already-${n}`)
  git(tmp, "init", "-q", "--bare", "-b", "main", bare)
  git(repo, "remote", "add", "origin", bare)
  git(repo, "push", "-q", "origin", "main")
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it, and didn't push
  const r = await land({ root, repo, branch: "issue-1", push: true, test: "none" })
  expect(r).toMatchObject({ already: true, pushed: true })
  expect(git(bare, "rev-parse", "main")).toBe(git(repo, "rev-parse", "issue-1"))
  expect(landedText("issue-1", r)).toContain("pushed to origin")
})

test("commits already on main under other hashes land as already there", async () => {
  git(repo, "cherry-pick", "issue-1")
  const main = git(repo, "rev-parse", "main")
  const r = await land({ root, repo, branch: "issue-1", push: false, test: "exit 1" })
  expect(r).toMatchObject({ commits: 0, already: true, to: main })
  expect(git(repo, "rev-parse", "main")).toBe(main)
})

test("the project's tests: its test script (installing first), else make test, else none", () => {
  const d = join(tmp, "pkg")
  mkdirSync(d)
  expect(testCommand(d)).toBeNull()
  writeFileSync(join(d, "Makefile"), "build:\n\ttrue\ntest:\n\ttrue\n")
  expect(testCommand(d)).toBe("make test")
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }))
  writeFileSync(join(d, "package-lock.json"), "{}")
  expect(testCommand(d)).toBe("[ -d node_modules ] || npm ci --no-audit --no-fund; npm test")
  writeFileSync(join(d, "bun.lock"), "")
  expect(testCommand(d)).toBe("[ -d node_modules ] || bun install --frozen-lockfile; bun run test")
})

test("the diff's size", async () => {
  expect(parseShortstat(" 4 files changed, 120 insertions(+), 3 deletions(-)")).toEqual({ files: 4, added: 120, removed: 3 })
  expect(parseShortstat(" 1 file changed, 1 insertion(+)")).toEqual({ files: 1, added: 1, removed: 0 })
  expect(diffText({ files: 1, added: 1, removed: 0 })).toBe("+1 −0 · 1 file")
  expect(await diffStat(repo, "issue-1", "main")).toEqual({ files: 1, added: 1, removed: 0 })
  expect(await diffStat(repo, "issue-9", "main")).toBeNull()
  expect(tail("a\n".repeat(100), 3)).toBe("a\na\na")
})

// ---- the runner's side

const team = { channel: "dev", key: "DEV", name: "Dev" }
type Labels = Record<string, string>
function board(labels: Labels, project: Labels = {}) {
  const issue = { id: "1", key: "DEV-1", status: "review", labels: { status: "review", review: "you", branch: "issue-1", project: "p", ...labels } as Labels }
  const posted: { text: string; labels?: Labels }[] = []
  const toIssue = (): Issue =>
    ({ id: "1", key: "DEV-1", team, title: "x", body: "", status: issue.labels.status, project: "p", agent: "claude", parent: null, waitingYou: false, waitingSince: null, review: issue.labels.review ?? null, merging: !!issue.labels.merge, createdAt: "", version: 1 }) as Issue
  const store = {
    error: null,
    issues: () => [toIssue()],
    labelOf: (_id: string, k: string) => issue.labels[k] ?? null,
    projectLabel: (slug: string | null, k: string) => (slug === "p" ? (project[k] ?? null) : null),
    taskState: () => "ready",
    openNeeds: () => [],
    keyOf: (id: string) => `DEV-${id}`,
    async reply(_id: string, text: string, l?: Labels) {
      posted.push({ text, labels: l })
      return { id: "m" }
    },
    async label(_id: string, set: Labels, unset: string[] = []) {
      Object.assign(issue.labels, set)
      for (const k of unset) delete issue.labels[k]
    },
  }
  return { issue, toIssue, posted, store: store as unknown as Store }
}
const CONFIG = (cwd: string) => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd })

test("approving lands it and moves it to Done, which clears up its worktree", async () => {
  const b = board({}, { test: "test -f b" })
  const r = new Runner(b.store, CONFIG(repo))
  await r.approve(b.toIssue(), repo)
  expect(b.issue.labels.merge).toBe("running")
  await r.landed()
  expect(b.issue.labels.status).toBe("done")
  expect(b.issue.labels.merge).toBeUndefined()
  expect(b.issue.labels.review).toBeUndefined()
  expect(b.posted.at(-1)?.text).toContain("**Approved and merged**")
  expect(git(repo, "rev-parse", "main")).toBe(git(repo, "rev-parse", "issue-1"))
  expect(existsSync(wt)).toBe(false) // cleared up; the branch stays
})

test("approving a branch already on main ends in Done, as a merge would", async () => {
  git(repo, "merge", "-q", "--ff-only", "issue-1") // its agent merged it
  const main = git(repo, "rev-parse", "main")
  const b = board({}, { test: "exit 1" }) // never run
  const r = new Runner(b.store, CONFIG(repo))
  await r.approve(b.toIssue(), repo)
  await r.landed()
  expect(b.issue.labels.status).toBe("done")
  expect(b.issue.labels.merge).toBeUndefined()
  expect(b.issue.labels.waiting).toBeUndefined()
  expect(b.posted.some((p) => p.text.includes("didn't merge"))).toBe(false)
  expect(b.posted.find((p) => p.labels?.kind === "merged")?.text).toContain("issue-1 is already on main")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(existsSync(wt)).toBe(false) // cleared up
})

test("tests that fail send it back to In Progress with the error in the thread", async () => {
  const b = board({}, { test: "echo broken; exit 1" })
  const r = new Runner(b.store, CONFIG(repo))
  const main = git(repo, "rev-parse", "main")
  await r.approve(b.toIssue(), repo)
  await r.landed()
  expect(b.issue.labels.status).toBe("progress")
  expect(b.issue.labels.review).toBeUndefined()
  expect(b.issue.labels.waiting).toBe("you") // its agent isn't running here
  expect(b.posted.at(-1)?.text).toContain("**Approved, but it didn't merge**")
  expect(b.posted.at(-1)?.text).toContain("broken")
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(existsSync(wt)).toBe(true)
})

test("main's checkout in the way is Jacob's to sort out: it stays in his review", async () => {
  writeFileSync(join(repo, "b"), "in the way\n")
  const b = board({}, { test: "none" })
  const r = new Runner(b.store, CONFIG(repo))
  await r.approve(b.toIssue(), repo)
  await r.landed()
  expect(b.issue.labels.status).toBe("review")
  expect(b.issue.labels.waiting).toBe("you")
  expect(b.issue.labels.merge).toBeUndefined()
})

test("with the team stage on, approving hands it to the team instead", async () => {
  const b = board({}, { "review.team": "pr" })
  const r = new Runner(b.store, CONFIG(repo))
  const main = git(repo, "rev-parse", "main")
  await r.approve(b.toIssue(), repo)
  await r.landed()
  expect(b.issue.labels).toMatchObject({ status: "review", review: "team" })
  expect(git(repo, "rev-parse", "main")).toBe(main)
  expect(needsYou([b.toIssue()])).toEqual([]) // a teammate has it now
})

test("only an issue in review is approved, and not twice", async () => {
  const b = board({ status: "progress" })
  const r = new Runner(b.store, CONFIG(repo))
  expect(r.approve(b.toIssue(), repo)).rejects.toThrow("isn't in review")
  const c = board({ merge: "running" })
  expect(new Runner(c.store, CONFIG(repo)).approve(c.toIssue(), repo)).rejects.toThrow("already being merged")
  expect(needsYou([c.toIssue()])).toEqual([]) // while it merges, it isn't waiting for Jacob
})

test("settings are on unless off", () => {
  expect([isOn(null), isOn("off"), isOn("false"), isOn("true"), isOn("pr"), isOn("on")]).toEqual([false, false, false, true, true, true])
})

test("a review row's facts: the summary's first line and the latest verdict", () => {
  const replies: Reply[] = [
    { id: "1", who: "claude", agent: true, kind: "summary", text: "## Approve merges\n\nmore", at: "", version: 1, summary: true },
    { id: "2", who: "pi", agent: true, kind: "review", text: "**Changes requested**", at: "", version: 1, verdict: "changes" },
    { id: "3", who: "pi", agent: true, kind: "review", text: "**Approved**", at: "", version: 1, verdict: "approve" },
  ]
  expect(reviewFacts(replies)).toEqual({ summary: "Approve merges", verdict: "approve", reviewer: "pi" })
  expect(reviewFacts([])).toEqual({ summary: null, verdict: null, reviewer: null })
})

test("gd says when Hunk's notes won't reach the issue's agent", () => {
  const i = { key: "DEV-1" } as Issue
  expect(notesWarning(i, true, 'win=$(... env ${HUNK_AGENT:+HUNK_AGENT="$HUNK_AGENT"} ...)')).toBeNull()
  expect(notesWarning(i, true, "an older hunk-open")).toContain("needs the dotfiles' HUNK_AGENT change")
  expect(notesWarning(i, false, "HUNK_AGENT")).toContain("isn't running")
})
