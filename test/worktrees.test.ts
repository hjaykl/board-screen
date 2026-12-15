// An issue's worktree (src/worktrees.ts), with real git in a temporary repo: made, reused, listed,
// removed, and the commits its branch has that its base hasn't.

import {
  afterAll,
  beforeAll,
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
import {
  ensure,
  list,
  remove,
  slug,
  unmerged,
  work,
} from "../src/worktrees"

// A throwaway repo (named "proj") and worktree root, both in a temp folder.
let tmp: string, repo: string, root: string
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim()
const branchAt = (p: string) => git(p, "symbolic-ref", "--short", "HEAD")

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-wt-")))
  repo = join(tmp, "proj")
  root = join(tmp, "worktrees")
  mkdirSync(repo)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "t@example.com")
  git(repo, "config", "user.name", "t")
  writeFileSync(join(repo, "a"), "1")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "first")
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

test("a folder that isn't a git checkout has no worktree", async () => {
  const plain = join(tmp, "plain")
  mkdirSync(plain)
  expect(await ensure(plain, "issue-1", null, root)).toBeNull()
  expect(await remove(plain, "issue-1")).toBeNull()
})

test("a new branch gets a worktree in <root>/<repo>/<branch>, from HEAD", async () => {
  const w = await ensure(repo, "issue-1", null, root)
  expect(w).toEqual({ path: join(root, "proj", "issue-1"), branch: "issue-1", base: null, created: true })
  expect(branchAt(w!.path)).toBe("issue-1")
  expect(git(w!.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "HEAD"))
})

test("starting again reuses the worktree", async () => {
  const w = await ensure(repo, "issue-1", null, root)
  expect(w).toEqual({ path: join(root, "proj", "issue-1"), branch: "issue-1", base: null, created: false })
})

test("a sub-issue's branch starts from its parent's", async () => {
  const parent = join(root, "proj", "issue-1")
  writeFileSync(join(parent, "b"), "2")
  git(parent, "add", ".")
  git(parent, "commit", "-qm", "parent's work")
  const w = await ensure(repo, "issue-2", "issue-1", root)
  expect(w).toMatchObject({ branch: "issue-2", base: "issue-1", created: true })
  expect(git(w!.path, "rev-parse", "HEAD")).toBe(git(parent, "rev-parse", "HEAD"))
})

test("a parent branch that doesn't exist: from HEAD", async () => {
  const w = await ensure(repo, "issue-3", "issue-99", root)
  expect(w).toMatchObject({ base: null, created: true })
  expect(git(w!.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"))
})

test("an existing branch with no worktree is checked out as it is", async () => {
  git(repo, "branch", "issue-4", "issue-1")
  const w = await ensure(repo, "issue-4", "main", root)
  expect(w).toMatchObject({ path: join(root, "proj", "issue-4"), base: null, created: true })
  expect(git(w!.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "issue-1"))
})

test("a branch checked out elsewhere is reused where it is", async () => {
  const elsewhere = join(tmp, "by-hand")
  git(repo, "worktree", "add", "-q", "-b", "issue-5", elsewhere)
  expect(await ensure(repo, "issue-5", null, root)).toMatchObject({ path: elsewhere, created: false })
})

test("a folder in the way that isn't the branch's worktree is an error", async () => {
  mkdirSync(join(root, "proj", "issue-6"), { recursive: true })
  await expect(ensure(repo, "issue-6", null, root)).rejects.toThrow("exists but isn't issue-6's worktree")
})

test("list: the main checkout first, then the worktrees with their branches", async () => {
  const l = await list(repo)
  expect(l[0]).toMatchObject({ path: repo, branch: "main" })
  expect(l.map((c) => c.branch)).toContain("issue-2")
})

test("remove: the worktree goes, its branch stays", async () => {
  const path = join(root, "proj", "issue-3")
  expect(await remove(repo, "issue-3")).toBe(path)
  expect(existsSync(path)).toBe(false)
  expect(git(repo, "branch", "--list", "issue-3")).toContain("issue-3")
  expect(await remove(repo, "issue-3")).toBeNull() // already gone
})

test("remove refuses uncommitted changes and keeps the worktree", async () => {
  const path = join(root, "proj", "issue-2")
  writeFileSync(join(path, "dirty"), "x")
  await expect(remove(repo, "issue-2")).rejects.toThrow("uncommitted changes")
  expect(existsSync(path)).toBe(true)
})

test("remove never touches the main checkout", async () => {
  await expect(remove(repo, "main")).rejects.toThrow("main checkout")
  expect(existsSync(repo)).toBe(true)
})

test("remove forgets a worktree whose folder was deleted by hand", async () => {
  const path = join(root, "proj", "issue-4")
  rmSync(path, { recursive: true })
  expect(await remove(repo, "issue-4")).toBe(path)
  expect((await list(repo)).some((c) => c.branch === "issue-4")).toBe(false)
})

test("slug: a branch as wt names its folder", () => {
  expect(slug("issue-1")).toBe("issue-1")
  expect(slug("feat/thing x")).toBe("feat-thing-x")
})

test("unmerged: the commits a branch has that main hasn't", async () => {
  git(repo, "branch", "issue-50")
  expect(await unmerged(repo, "issue-50")).toEqual({ commits: 0, base: "main" })
  const w = await ensure(repo, "issue-50", null, root)
  writeFileSync(join(w!.path, "c"), "1")
  git(w!.path, "add", ".")
  git(w!.path, "commit", "-qm", "one")
  git(w!.path, "commit", "-qm", "two", "--allow-empty")
  expect(await unmerged(repo, "issue-50")).toEqual({ commits: 2, base: "main" })
  git(repo, "merge", "-q", "--ff-only", "issue-50")
  expect(await unmerged(repo, "issue-50")).toEqual({ commits: 0, base: "main" })
  expect(await unmerged(repo, "no-such-branch")).toBeNull()
  expect(await unmerged(join(tmp, "plain"), "issue-50")).toBeNull()
})

test("work: an issue's commits against its base, its parent's branch for a sub-issue (DEV-10450)", async () => {
  git(repo, "branch", "issue-60")
  const w = await ensure(repo, "issue-60", null, root)
  git(w!.path, "commit", "-qm", "the parent's", "--allow-empty")
  await ensure(repo, "issue-61", "issue-60", root)
  expect(await work(repo, "issue-60")).toEqual({ branch: "issue-60", base: "main", exists: true, commits: 1 })
  expect(await work(repo, "issue-61", "issue-60")).toEqual({ branch: "issue-61", base: "issue-60", exists: true, commits: 0 })
  expect(await unmerged(repo, "issue-61", "issue-60")).toEqual({ commits: 0, base: "issue-60" })
  expect(await unmerged(repo, "issue-61", "issue-no")).toEqual({ commits: 1, base: "main" })
  expect(await work(repo, "issue-62")).toEqual({ branch: "issue-62", base: "main", exists: false, commits: 0 })
  expect(await work(join(tmp, "plain"), "issue-60")).toBeNull()
})

test("a worktree whose folder was deleted by hand is made again, on its branch (DEV-96)", async () => {
  const w = await ensure(repo, "issue-96", null, root)
  writeFileSync(join(w!.path, "b"), "2")
  git(w!.path, "add", ".")
  git(w!.path, "commit", "-qm", "work")
  const head = git(w!.path, "rev-parse", "HEAD")
  rmSync(w!.path, { recursive: true, force: true })
  const again = await ensure(repo, "issue-96", null, root)
  expect(again).toEqual({ path: w!.path, branch: "issue-96", base: null, created: true })
  expect(git(again!.path, "rev-parse", "HEAD")).toBe(head)
})

test("a folder that isn't there at all is an error, not \"not a git checkout\" (DEV-9967)", async () => {
  const gone = join(tmp, "moved")
  await expect(ensure(gone, "issue-1", null, root)).rejects.toThrow(`${gone} doesn't exist`)
})

test("git's hooks never see the runner's board secret, even from a committed core.hooksPath (DEV-11013)", async () => {
  // husky's way: the hooks are on the branch, so what runs is the branch's, as with .board/worktree-setup
  const leak = join(tmp, "leaked-by-post-checkout")
  mkdirSync(join(repo, ".githooks"), { recursive: true })
  writeFileSync(join(repo, ".githooks", "post-checkout"), `#!/bin/sh\nprintf '%s' "$BOARD_TOKEN$BOARD_URL" >> '${leak}'\n`, { mode: 0o755 })
  git(repo, "add", ".githooks")
  git(repo, "commit", "-qm", "hooks")
  git(repo, "config", "core.hooksPath", ".githooks")
  expect(process.env.BOARD_TOKEN).toBeTruthy()
  try {
    await ensure(repo, "issue-hooks", null, root)
    expect(existsSync(leak)).toBe(true) // the hook ran
    expect(readFileSync(leak, "utf8")).toBe("")
  } finally {
    git(repo, "config", "--unset", "core.hooksPath")
  }
})
