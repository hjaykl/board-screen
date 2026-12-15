// Landing an approved issue (DEV-184): where a project has pull requests off, Jacob's approval is the
// merge. The issue's branch is rebased onto the repo's main branch in its worktree, the project's
// tests run there, and main is fast-forwarded to it (pushed first when the project says so). If any
// step fails nothing lands: main and origin stay as they were, and the error says which step and why.
// Plain git, like src/worktrees.ts; nothing here knows about the board or Rex.

import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withoutBoard } from "./hooks"
import { take } from "./slots"
import { commitLeaks, diffLeaks, leakList, leakSummary, type Leak, type LeakRules } from "./leak"
import * as worktrees from "./worktrees"

export type Step = "repo" | "dirty" | "rebase" | "tests" | "main" | "push" | "leak"

/** Why an issue didn't land: which step, in a sentence, and the output that says more (the test
 *  run's, a rebase's conflicts). */
export class LandError extends Error {
  constructor(
    readonly step: Step,
    message: string,
    readonly output = "",
  ) {
    super(message)
  }
}

export type Landed = {
  base: string // the main branch it landed on
  from: string // the branch's head before the rebase
  to: string // main's head now (the rebased branch)
  was: string // main's head before
  commits: number // how many commits landed
  test: string | null // the test command that passed; null when the project has none
  pushed: boolean
  already: boolean // the branch had nothing that wasn't on base: nothing was rebased, tested or moved
}

type Run = { code: number; out: string }

/** Runs `cmd`, by default without the runner's BOARD_*: git runs the repo's hooks (post-rewrite,
 *  pre-push…) with this environment, and with a committed core.hooksPath they come from the branch
 *  (DEV-11013). */
function run(cmd: string, args: string[], cwd: string, o: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Run> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: o.timeout ?? 60000, maxBuffer: 32 << 20, env: o.env ?? withoutBoard(process.env) }, (err, stdout, stderr) => {
      const out = `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`.trim()
      if (!err) return resolve({ code: 0, out })
      const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string }
      resolve({ code: typeof e.code === "number" ? e.code : 1, out: e.killed ? `${out}\n(stopped after ${Math.round((o.timeout ?? 60000) / 1000)}s)`.trim() : out || err.message })
    })
  })
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd)
async function must(step: Step, why: string, p: Promise<Run>): Promise<string> {
  const r = await p
  if (r.code !== 0) throw new LandError(step, `${why}: ${lastLine(r.out)}`, r.out)
  return r.out
}
const lastLine = (s: string) => s.trim().split("\n").filter(Boolean).pop() ?? ""

/** The last `n` lines of some output, and at most `max` characters of them, for a thread (a board
 *  message holds 10,000). */
export function tail(s: string, n = 40, max = 3000): string {
  const t = s.trim().split("\n").slice(-n).join("\n")
  return t.length > max ? "…" + t.slice(-max) : t
}

/** How to run a project's tests in `dir`, when the project names no command: its package.json's
 *  test script (installing its packages first when the folder has none, as a fresh worktree
 *  doesn't), else a Makefile's test target. Null when it has neither. */
export function testCommand(dir: string): string | null {
  const pkg = join(dir, "package.json")
  if (existsSync(pkg)) {
    let scripts: Record<string, string> = {}
    try {
      scripts = (JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}
    } catch {}
    if (scripts.test) {
      const bun = existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))
      const install = bun ? "bun install --frozen-lockfile" : existsSync(join(dir, "package-lock.json")) ? "npm ci --no-audit --no-fund" : "npm install --no-audit --no-fund"
      return `[ -d node_modules ] || ${install}; ${bun ? "bun run test" : "npm test"}`
    }
  }
  const make = join(dir, "Makefile")
  if (existsSync(make) && /^test\s*:/m.test(readFileSync(make, "utf8"))) return "make test"
  return null
}

/** Lands `branch` on the branch above it: `parent` (a sub-issue's parent's branch) when that
 *  exists, the same base its review diffed against, else the repo's main branch. Rebase onto it, run the tests (`test`, else what
 *  testCommand finds; "none" for none), fast-forward it, push when `push` and it is main (a
 *  parent's branch stays local: it reaches main when the parent is approved). A branch with no
 *  commits that aren't on it already is landed as it is (`already`), skipping all that. The tests
 *  take one of the machine's test slots (`slots`: its folder and how many), ahead of anyone waiting
 *  (DEV-13285): whatever the repo, a landing counts against the machine. Throws a LandError
 *  when anything stops it, with nothing landed. A rebase that conflicts is undone; one that
 *  worked stays on the branch when the tests then fail (they failed on top of main). */
export async function land(o: { repo: string; branch: string; push: boolean; test?: string | null; testTimeout?: number; slots?: { dir: string; n: number }; remote?: string; root?: string; parent?: string | null }): Promise<Landed> {
  const { repo, branch } = o
  const remote = o.remote ?? "origin"
  if ((await git(repo, "rev-parse", "--show-toplevel")).code !== 0) throw new LandError("repo", `${repo} isn't a git repo`)
  // Never main under a sub-issue: its branch was cut from its parent's, so a rebase onto main would
  // carry the parent's unreviewed commits with it.
  const onParent = !!o.parent && (await git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${o.parent}`)).code === 0
  const base = onParent ? o.parent! : await worktrees.mainBranch(repo)
  if (!base) throw new LandError("repo", `${repo} has no main (or master) branch`)
  const push = o.push && !onParent
  if (base === branch) throw new LandError("repo", `${branch} is the main branch itself`)
  // Already landed locally (its agent merged it but may not have pushed): main still goes to the
  // remote when the project pushes, as a landing would leave it. Pushing what's there does nothing.
  const pushAlready = async (at: string) => {
    if (push) await must("push", `couldn't push to ${remote}`, run("git", ["push", remote, `${at}:refs/heads/${base}`], repo, { timeout: 120000 }))
    return push
  }
  const from = await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
  // Already on base (its agent merged it, say): that is landed, with nothing to do.
  const ahead = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${base}..${branch}`)))
  if (ahead === 0) {
    const at = await must("repo", `couldn't read ${base}`, git(repo, "rev-parse", `refs/heads/${base}`))
    return { base, from, to: at, was: at, commits: 0, test: null, pushed: await pushAlready(at), already: true }
  }
  // Its worktree (made again if it was removed by hand), where the rebase and the tests run.
  const wt = await worktrees.ensure(repo, branch, null, o.root)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  const dir = wt.path
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) throw new LandError("dirty", `${dir} has uncommitted changes: commit them (or drop them) first`)

  const was = await must("repo", `couldn't read ${base}`, git(repo, "rev-parse", `refs/heads/${base}`))

  // Rebase onto main. One that conflicts is undone, so the worktree is as the agent left it.
  const rb = await git(dir, "-c", "core.editor=true", "rebase", base)
  if (rb.code !== 0) {
    const conflicts = (await git(dir, "diff", "--name-only", "--diff-filter=U")).out
    await git(dir, "rebase", "--abort")
    throw new LandError("rebase", `${branch} doesn't rebase cleanly onto ${base}${conflicts ? `: conflicts in ${conflicts.split("\n").join(", ")}` : ""}`, rb.out)
  }
  const to = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  const commits = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${was}..${to}`)))
  // Its commits were on base under other hashes (cherry-picked, rebased there): the rebase dropped them.
  if (commits === 0) return { base, from, to, was, commits, test: null, pushed: await pushAlready(was), already: true }

  // The tests, in the worktree, with the runner's own bun on the PATH (a fresh worktree has none),
  // and without the runner's board address and secret: a test never reaches the real board.
  const test = o.test === "none" ? null : (o.test ?? testCommand(dir))
  if (test) {
    // TEST_SLOT_HELD: a test script that goes through bin/test-slot itself (board-screen's) runs in
    // this slot, not waiting for a second.
    const env = withoutBoard({ ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`, CI: "1", ...(o.slots ? { TEST_SLOT_HELD: "1" } : {}) })
    const release = o.slots ? await take({ ...o.slots, label: "landing", first: true, poll: 200 }) : () => {}
    const r = await run("sh", ["-c", test], dir, { timeout: o.testTimeout ?? 15 * 60000, env }).finally(release)
    if (r.code !== 0) throw new LandError("tests", `the tests failed on ${branch} rebased onto ${base} (\`${test}\`)`, r.out)
  }

  // Main may have moved while the tests ran: then this isn't a fast-forward any more.
  const now = await must("repo", `couldn't read ${base}`, git(repo, "rev-parse", `refs/heads/${base}`))
  if (now !== was) throw new LandError("main", `${base} moved while the tests ran: approve again to rebase onto it`)

  // Where main is checked out, the fast-forward updates that checkout too: it must not have changes
  // to the files that land. Checked before pushing, so a push is never left without main following.
  const at = (await worktrees.list(repo)).find((c) => c.branch === base)
  if (at) {
    const touched = new Set((await must("main", "couldn't diff", git(repo, "diff", "--name-only", was, to))).split("\n").filter(Boolean))
    const dirty = (await must("main", `couldn't read ${at.path}`, git(at.path, "status", "--porcelain"))).split("\n").filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, ""))
    const clash = dirty.filter((f) => touched.has(f))
    if (clash.length) throw new LandError("main", `${at.path} has uncommitted changes to ${clash.join(", ")}, which this changes`)
  }

  if (push) await must("push", `couldn't push to ${remote}`, run("git", ["push", remote, `${to}:refs/heads/${base}`], repo, { timeout: 120000 }))

  if (at) await must("main", `couldn't fast-forward ${base} in ${at.path}${push ? ` (it is pushed to ${remote}: pull it there by hand)` : ""}`, git(at.path, "merge", "--ff-only", "--quiet", to))
  else await must("main", `couldn't move ${base}`, git(repo, "update-ref", `refs/heads/${base}`, to, was))
  return { base, from, to, was, commits, test, pushed: push, already: false }
}

/** The leak check (DEV-12676, src/leak.ts), before what would be pushed is pushed, in a project with
 *  pull requests on: the commit messages of `branch` that the remote's main hasn't
 *  (`git log origin/<main>..<branch>`) and the lines its diff from there adds. Local main when the
 *  remote has none (never fetched, or no remote). Throws a LandError, step `leak`, naming each commit
 *  or line that names the board, its output the whole list; step `repo` when git can't say. */
export async function leakCheck(o: { repo: string; branch: string; rules: LeakRules; remote?: string }): Promise<void> {
  const { repo, branch } = o
  const remote = o.remote ?? "origin"
  if ((await git(repo, "rev-parse", "--show-toplevel")).code !== 0) throw new LandError("repo", `${repo} isn't a git repo`)
  const main = await worktrees.mainBranch(repo)
  if (!main) throw new LandError("repo", `${repo} has no main (or master) branch`)
  const theirs = `refs/remotes/${remote}/${main}`
  const base = (await git(repo, "rev-parse", "--verify", "--quiet", theirs)).code === 0 ? theirs : `refs/heads/${main}`
  const head = `refs/heads/${branch}`
  await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", head))
  const log = await must("repo", "couldn't read its commits", git(repo, "log", "--no-color", "--format=%H%x1f%B%x1e", `${base}..${head}`))
  const commits = log
    .split("\x1e")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => ({ sha: c.split("\x1f")[0]!, message: c.split("\x1f").slice(1).join("\x1f") }))
  const diff = await must("repo", "couldn't diff it", git(repo, "diff", "--no-color", "--no-ext-diff", "-M", "-U0", `${base}...${head}`))
  const leaks: Leak[] = [...commitLeaks(commits, o.rules), ...diffLeaks(diff, o.rules)]
  if (leaks.length) throw new LandError("leak", leakSummary(leaks), leakList(leaks))
}
