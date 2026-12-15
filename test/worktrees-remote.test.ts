// With pull requests on, an issue's base is the remote's main, not local main (DEV-12755): local main
// moves only when one of the board's own PRs merges, so a teammate's merged commits showed as the
// issue's. Real git with a real remote, all in a temp folder: `origin` (bare), `proj` (the main
// checkout, cloned from it) and `mate` (a teammate's clone, pushing to origin's main).

import {
  afterAll,
  beforeAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  baseOf,
  commits,
  diffStat,
  ensure,
  fetchOrigin,
  unmerged,
  work,
} from "../src/worktrees"

let tmp: string, origin: string, repo: string, mate: string, root: string
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim()
const commit = (cwd: string, file: string, msg: string) => {
  writeFileSync(join(cwd, file), msg)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", msg)
}
const ident = (cwd: string) => (git(cwd, "config", "user.email", "t@example.com"), git(cwd, "config", "user.name", "t"))
const subjects = (range: string) => git(repo, "log", "--format=%s", range).split("\n").filter(Boolean)

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-remote-")))
  origin = join(tmp, "origin.git")
  repo = join(tmp, "proj")
  mate = join(tmp, "mate")
  root = join(tmp, "worktrees")
  git(tmp, "init", "-q", "--bare", "-b", "main", origin)
  git(tmp, "clone", "-q", origin, repo)
  ident(repo)
  commit(repo, "a", "first")
  git(repo, "push", "-q", "origin", "main")
  git(tmp, "clone", "-q", origin, mate)
  ident(mate)
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

test("a teammate's commit on the remote's main never shows in the issue's diff or count", async () => {
  commit(mate, "m1", "teammate's first")
  git(mate, "push", "-q", "origin", "main")
  await fetchOrigin(repo)
  expect(git(repo, "rev-parse", "main")).not.toBe(git(repo, "rev-parse", "origin/main")) // local main is stale

  // A new issue starts from origin/main, the teammate's work included, and doesn't track it.
  const w = (await ensure(repo, "issue-1", null, root, true))!
  expect(w).toMatchObject({ branch: "issue-1", base: "origin/main", created: true })
  expect(git(w.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "origin/main"))
  expect(() => git(w.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toThrow()

  commit(w.path, "i1", "the issue's")
  expect(await baseOf(repo, null, true)).toBe("origin/main")
  expect(await work(repo, "issue-1", null, true)).toEqual({ branch: "issue-1", base: "origin/main", exists: true, commits: 1 })
  expect(await unmerged(repo, "issue-1", null, true)).toEqual({ commits: 1, base: "origin/main" })
  expect(await diffStat(repo, "issue-1", await baseOf(repo, null, true))).toEqual({ files: 1, added: 1, removed: 0 })
  // Against local main, as before: the teammate's commit counted as the issue's.
  expect((await work(repo, "issue-1"))!.commits).toBe(2)

  // The teammate merges more; the issue's branch is rebased onto it, as a PR's is.
  commit(mate, "m2", "teammate's second")
  git(mate, "push", "-q", "origin", "main")
  await fetchOrigin(repo)
  git(w.path, "rebase", "-q", "origin/main")
  const base = await baseOf(repo, null, true)
  expect(subjects(`${base}...issue-1`)).toEqual(["the issue's"])
  expect(await work(repo, "issue-1", null, true)).toMatchObject({ commits: 1 })
  expect(await unmerged(repo, "issue-1", null, true)).toEqual({ commits: 1, base: "origin/main" })
  expect(await diffStat(repo, "issue-1", base)).toEqual({ files: 1, added: 1, removed: 0 })
})

test("a finished blocker's commits, for the next agent's brief, are its own, not a teammate's", async () => {
  expect((await commits(repo, { branch: "issue-1", remote: true })).map((l) => l.replace(/^\S+ /, ""))).toEqual(["the issue's"])
  expect(await commits(repo, { branch: "issue-1" })).toHaveLength(3) // against local main: the teammate's too
})

test("fetches of one repo at once share one fetch, rather than failing on git's lock", async () => {
  commit(mate, "m-at-once", "teammate's, fetched three at once")
  git(mate, "push", "-q", "origin", "main")
  const all = [fetchOrigin(repo), fetchOrigin(repo), fetchOrigin(repo)]
  expect(all[1]).toBe(all[0])
  await Promise.all(all)
  expect(git(repo, "rev-parse", "origin/main")).toBe(git(mate, "rev-parse", "HEAD"))
  await fetchOrigin(repo) // and once it's done, the next asks again
})

test("a sub-issue keeps its parent's branch", async () => {
  const w = (await ensure(repo, "issue-2", "issue-1", root, true))!
  expect(w).toMatchObject({ base: "issue-1", created: true })
  expect(git(w.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "issue-1"))
  expect(await baseOf(repo, "issue-1", true)).toBe("issue-1")
  expect(await work(repo, "issue-2", "issue-1", true)).toMatchObject({ base: "issue-1", commits: 0 })
})

test("a fetch that fails throws, and what was fetched last is still the base, never local main", async () => {
  const fetched = git(repo, "rev-parse", "origin/main")
  commit(mate, "m3", "teammate's third")
  git(mate, "push", "-q", "origin", "main")
  git(repo, "remote", "set-url", "origin", join(tmp, "gone.git"))
  try {
    await expect(fetchOrigin(repo)).rejects.toThrow("git fetch")
    expect(await baseOf(repo, null, true)).toBe("origin/main")
    expect(git(repo, "rev-parse", "origin/main")).toBe(fetched)
    const w = (await ensure(repo, "issue-3", null, root, true))!
    expect(git(w.path, "rev-parse", "HEAD")).toBe(fetched)
  } finally {
    git(repo, "remote", "set-url", "origin", origin)
  }
})

test("with no origin/main at all it says so, rather than falling back to local main", async () => {
  const lone = join(tmp, "lone")
  git(tmp, "init", "-q", "-b", "main", lone)
  ident(lone)
  commit(lone, "a", "first")
  await expect(baseOf(lone, null, true)).rejects.toThrow("has no origin/main")
  await expect(ensure(lone, "issue-4", null, root, true)).rejects.toThrow("has no origin/main")
  expect(await unmerged(lone, "main", null, true)).toBeNull()
})

test("with pull requests off, nothing changes: local main", async () => {
  expect(await baseOf(repo)).toBe("main")
  const w = (await ensure(repo, "issue-5", null, root))!
  expect(w.base).toBeNull()
  expect(git(w.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"))
})
