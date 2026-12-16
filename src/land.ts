// Landing an approved issue (DEV-184): where a project has pull requests off, Jacob's approval is the
// merge. The issue's branch is rebased onto the repo's main branch in its worktree, the project's
// tests run there (unless the board saw them pass on exactly that code, DEV-14206), and main is fast-forwarded to it (pushed first when the project says so; in a
// team's repo, only once the leak check passes, DEV-12806). If any step fails nothing lands: main and origin stay as they were, and the error says which step and why.
// Plain git, like src/worktrees.ts; nothing here knows about the board or Rex.

import {
  execFile,
  spawn,
} from "node:child_process"
import {
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs"
import {
  dirname,
  join,
  resolve,
} from "node:path"
import {
  fingerprint,
  forget,
  lookup,
  repoKey,
} from "./evidence"
import { withoutBoard } from "./hooks"
import {
  landingMark,
  landingSince,
  take,
} from "./slots"
import {
  type Leak,
  leakList,
  type LeakRules,
  leakSummary,
  shownLeaks,
} from "./leak"
import {
  type Commit,
  keptOutside,
  outsideConflicts,
  type Pair,
  type RebaseFacts,
} from "./rebase"
import * as worktrees from "./worktrees"

/** Where a landing stopped; `checks`: an open pull request's checks failed on GitHub (DEV-12697), the
 *  worker's to fix as failing tests are. */
export type Step = "repo" | "dirty" | "rebase" | "tests" | "main" | "push" | "leak" | "inherited" | "github" | "checks"

/** Why an issue didn't land: which step, in a sentence, and the output that says more (the test
 *  run's, a rebase's conflicts). `base`: for a leak, where the branch's own commits start; for a
 *  rebase or tests, what it was rebased onto (main, a parent's branch, origin/main).
 *  `approved`: for a rebase that conflicted, the branch's commit and the commit of its base it was
 *  cut from, so the worker's rebase can be compared with what was approved (DEV-14231). */
export class LandError extends Error {
  constructor(
    readonly step: Step,
    message: string,
    readonly output = "",
    readonly base: string | null = null,
    readonly approved: { head: string; base: string } | null = null,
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
  passed?: string | null // when the tests had passed on exactly the rebased code, so they weren't run again (DEV-14206)
  pushed: boolean
  already: boolean // the branch had nothing that wasn't on base: nothing was rebased, tested or moved
  checkout?: string | null // the checkout of main the fast-forward moved, for the repo's landed hook (DEV-14321); null when main isn't checked out, or it landed on a parent's branch
}

/** The most a command may print before it's stopped. */
const MAX_OUTPUT = 32 << 20

type Run = { code: number; out: string; overflow?: boolean }

/** Runs `cmd`, by default without the runner's BOARD_*: git runs the repo's hooks (post-rewrite,
 *  pre-push…) with this environment, and with a committed core.hooksPath they come from the branch
 *  (DEV-11013). A run stopped at its timeout has failed whatever its exit code: a command that
 *  exits 0 on SIGTERM (turbo did, DEV-14204) would otherwise land untested work. The timeout closes
 *  the output pipes as well as stopping the command, as execFile's timeout did: the processes under it
 *  (the tests themselves) hold them open, and a hung one would hold the landing, its slot and the
 *  landings behind it for as long as it hangs. The command starts in a process group of its own, and
 *  the timeout stops the whole group (DEV-13679): stopping only the `sh -c` of a test command left
 *  `bun test` under it running after its slot had been given back. Being its own group, it no longer
 *  gets the runner's Ctrl-C from the tab. `stopOnExit` (the tests): a runner that exits stops it
 *  then, so the tests don't run on uncounted. Git is left to finish whatever the runner does: one
 *  stopped partway (a rebase, a fast-forward of main's checkout) leaves the landing stuck for a person
 *  to repair, where one that finishes leaves the next landing to carry on (DEV-13679 review 1). */
function run(cmd: string, args: string[], cwd: string, o: { timeout?: number; env?: NodeJS.ProcessEnv; stopOnExit?: boolean; since?: () => number | "waiting" | null } = {}): Promise<Run> {
  const timeout = o.timeout ?? 60000
  const start = Date.now()
  return new Promise((resolve) => {
    // spawn, not execFile: Bun's execFile doesn't start a group of its own for `detached`.
    const child = spawn(cmd, args, { cwd, env: o.env ?? withoutBoard(process.env), detached: true, stdio: ["ignore", "pipe", "pipe"] })
    const group = child.pid ?? 0
    if (group && o.stopOnExit) testGroups.add(group)
    let late = false
    let overflow = false
    let done = false
    const out = { stdout: [] as Buffer[], stderr: [] as Buffer[] }
    const size = { stdout: 0, stderr: 0 }
    for (const name of ["stdout", "stderr"] as const) {
      child[name].on("data", (chunk: Buffer) => {
        size[name] += chunk.length
        if (size[name] > MAX_OUTPUT && !overflow) {
          overflow = true
          stopGroup(group)
        }
        if (!overflow) out[name].push(chunk)
      })
    }
    const finish = (r: Run) => {
      if (done) return
      done = true
      clearTimeout(timer)
      testGroups.delete(group)
      resolve(r)
    }
    child.on("error", (err) => finish({ code: 1, out: err.message }))
    child.on("close", (code) => {
      const stdout = Buffer.concat(out.stdout).toString()
      const stderr = Buffer.concat(out.stderr).toString()
      const text = `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`.trim()
      if (overflow) return finish({ code: 1, out: stderr.trim(), overflow: true })
      if (late) return finish({ code: code ? code : 1, out: `${text}\n(stopped after ${Math.round(timeout / 1000)}s)`.trim() })
      finish({ code: code ?? 1, out: text || (code === 0 ? "" : `Command failed: ${[cmd, ...args].join(" ")}`) })
    })
    // `since` (a landing's tests that queue themselves, DEV-14324 review 1): the timeout counts from
    // when their bin/test-slot took its slot, not while it waits for one.
    const check = () => {
      const since = o.since?.() ?? null
      if (since === "waiting") return void (timer = setTimeout(check, 500))
      const left = Math.max(start, since ?? start) + timeout - Date.now()
      if (left > 0) return void (timer = setTimeout(check, left))
      late = true
      child.stdout.destroy()
      child.stderr.destroy()
      stopGroup(group)
    }
    let timer = setTimeout(check, timeout)
  })
}
/** The process groups of the tests running now, stopped if the runner exits while they run. */
const testGroups = new Set<number>()
process.on("exit", () => testGroups.forEach(stopGroup))
function stopGroup(pid: number) {
  if (!pid) return
  try {
    process.kill(-pid, "SIGTERM")
  } catch {} // already gone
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

/** What land() is told: an option a line, in name order. */
export type LandOptions = {
  /** The branch to land. */
  branch: string
  /** The state folder (src/evidence.ts, DEV-14206): a pass the board saw on exactly the rebased code
   *  (main didn't move since the worker's tested run), of the same tests with the same NO_COLOR, stands
   *  for them, and they aren't run again. Their failure forgets any pass of that code; their pass isn't
   *  recorded here, since board-screen's may be its cache replaying one (its real runs record
   *  themselves, through bin/test-slot). Without it they always run. */
  evidence?: string
  /** A team's repo (DEV-12806): a push to main sends nothing that names the board. Every commit it
   *  would send is checked against these first (pushLeaks), after the rebase and before the tests. */
  leaks?: LeakRules | null
  /** False with pull requests on: only a sub-issue lands here, on its parent's branch, never on main
   *  (DEV-12682). */
  main?: boolean
  /** A sub-issue's parent's branch: landed on when it exists, else the repo's main branch is. */
  parent?: string | null
  /** Whether main is pushed once it has moved. Only main: a parent's branch stays local, and reaches
   *  main when the parent is approved. */
  push: boolean
  /** The remote pushed to: origin unless it says. */
  remote?: string
  /** The repo's folder. */
  repo: string
  /** Where worktrees are made, when the branch's was removed by hand. */
  root?: string
  /** The machine's test slots, their folder and how many: the tests take one, ahead of anyone waiting
   *  (DEV-13285), through their own bin/test-slot when they queue themselves (runTests, DEV-14324).
   *  Whatever the repo, a landing counts against the machine. */
  slots?: { dir: string; n: number }
  /** The command that runs the tests, else what testCommand finds; "none" for none. */
  test?: string | null
  /** How long the tests may take (ms): 15 minutes unless it says. */
  testTimeout?: number
}

/** Lands `branch` on the branch above it: `parent` when that exists, the same base its review diffed
 *  against, else the repo's main branch. Rebase onto it, run the tests, fast-forward it, push when
 *  `push` and it is main. A branch with no commits that aren't on it already is landed as it is
 *  (`already`), skipping all that. LandOptions says what each option does. Throws a LandError
 *  when anything stops it, with nothing landed. A rebase that conflicts is undone; one that
 *  worked stays on the branch when the tests then fail (they failed on top of main). */
export async function land(o: LandOptions): Promise<Landed> {
  const { repo, branch } = o
  const remote = o.remote ?? "origin"
  if ((await git(repo, "rev-parse", "--show-toplevel")).code !== 0) throw new LandError("repo", `${repo} isn't a git repo`)
  // Never main under a sub-issue: its branch was cut from its parent's, so a rebase onto main would
  // carry the parent's unreviewed commits with it.
  const onParent = !!o.parent && (await git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${o.parent}`)).code === 0
  const base = onParent ? o.parent! : await worktrees.mainBranch(repo)
  if (!base) throw new LandError("repo", `${repo} has no main (or master) branch`)
  // With pull requests on (main: false), only a sub-issue lands here, on its parent's branch: main
  // is the team's, and moves only when a PR merges (DEV-12682).
  if (!onParent && o.main === false) throw new LandError("main", `pull requests are on for this project, so nothing lands on ${base}${o.parent ? `, and its parent's branch ${o.parent} isn't there` : ""}`)
  const push = o.push && !onParent
  if (base === branch) throw new LandError("repo", `${branch} is the main branch itself`)
  // Already landed locally (its agent merged it but may not have pushed): main still goes to the
  // remote when the project pushes, as a landing would leave it. Pushing what's there does nothing.
  const pushAlready = async (at: string) => {
    if (push && o.leaks) await pushLeaks(repo, o.leaks, remote, base, at, null)
    if (push) await must("push", `couldn't push to ${remote}`, run("git", ["push", remote, `${at}:refs/heads/${base}`], repo, { timeout: 120000 }))
    return push
  }
  const from = await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
  // Already on base (its agent merged it, say): that is landed, with nothing to do.
  const ahead = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${base}..${branch}`)))
  if (ahead === 0) {
    const at = await must("repo", `couldn't read ${base}`, git(repo, "rev-parse", `refs/heads/${base}`))
    return { base, from, to: at, was: at, commits: 0, test: null, passed: null, pushed: await pushAlready(at), already: true }
  }
  // Its worktree (made again if it was removed by hand), where the rebase and the tests run.
  const wt = await worktrees.ensure(repo, branch, null, o.root)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  const dir = wt.path
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) throw new LandError("dirty", `${dir} has uncommitted changes: commit them (or drop them) first`)

  const was = await must("repo", `couldn't read ${base}`, git(repo, "rev-parse", `refs/heads/${base}`))

  await rebase(dir, branch, base, async () => {
    const fork = (await git(repo, "merge-base", from, was)).out
    return fork ? { head: from, base: fork } : null
  })
  const to = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  const commits = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${was}..${to}`)))
  // Its commits were on base under other hashes (cherry-picked, rebased there): the rebase dropped them.
  if (commits === 0) return { base, from, to, was, commits, test: null, passed: null, pushed: await pushAlready(was), already: true }
  if (push && o.leaks) await pushLeaks(repo, o.leaks, remote, base, was, to)

  // The rebased code's fingerprint, and a pass the board saw on it (DEV-14206). Git that can't say
  // means no evidence: the tests run.
  const command = o.test === "none" ? null : (o.test ?? testCommand(dir))
  const code = command && o.evidence ? await Promise.all([fingerprint(dir), repoKey(dir)]).catch(() => null) : null
  const passed = code ? (lookup(o.evidence!, code[1], code[0], Date.now(), { command: command!, noColor: process.env.NO_COLOR ?? null })?.at ?? null) : null
  let test: string | null = command
  if (!passed) {
    try {
      test = await runTests(dir, branch, base, o)
    } catch (err) {
      if (code && err instanceof LandError && err.step === "tests") forget(o.evidence!, code[1], code[0])
      throw err
    }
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
  return { base, from, to, was, commits, test, passed, pushed: push, already: false, checkout: at && !onParent ? at.path : null }
}

/** Rebases the branch checked out in `dir` onto `onto`. One that conflicts is undone, so the
 *  worktree is as the agent left it, and throws step `rebase` naming the files, with `approved()`:
 *  what was approved, for a landing's lighter review of the worker's rebase (DEV-14231). */
async function rebase(dir: string, branch: string, onto: string, approved: () => Promise<{ head: string; base: string } | null> = async () => null): Promise<void> {
  const rb = await git(dir, "-c", "core.editor=true", "rebase", onto)
  if (rb.code === 0) return
  const conflicts = (await git(dir, "diff", "--name-only", "--diff-filter=U")).out
  await git(dir, "rebase", "--abort")
  throw new LandError("rebase", `${branch} doesn't rebase cleanly onto ${onto}${conflicts ? `: conflicts in ${conflicts.split("\n").join(", ")}` : ""}`, rb.out, onto, await approved())
}

/** What rebasing a handed-off branch onto its base did (DEV-15260): `rebased`, cleanly; `current`,
 *  nothing to do, its base not having moved since the branch left it; `dirty`, not tried, its
 *  worktree having uncommitted changes; `busy`, not tried, a rebase, merge, cherry-pick or revert of
 *  the worker's under way there; `conflict`, tried and undone, the branch as it was, with the files
 *  that conflicted (none when git stopped for another reason: `output` says); `none`, no worktree
 *  has the branch checked out. `onto` is the base as named, `at` its commit. */
export type HandOffRebase =
  | { done: "rebased" | "current"; onto: string; at: string }
  | { done: "dirty"; onto: string; why: string }
  | { done: "busy"; onto: string; why: string }
  | { done: "conflict"; onto: string; at: string; files: string[]; output: string }
  | { done: "none" }

/** The reflog's name for the hand-off's rebase, so one the runner was stopped in the middle of is
 *  known for its own after a restart, and undone, never left for the reviewer or Jacob. */
const HANDOFF_REBASE = "board-handoff"

/** Whether the rebase under way in `dir` is the hand-off's own: the newest rebase started in that
 *  worktree's HEAD reflog is the runner's. The worker waits for its answer meanwhile, so nothing of
 *  its own can be in it. */
async function oursUnderWay(dir: string, name = HANDOFF_REBASE): Promise<boolean> {
  const r = await git(dir, "reflog", "show", "-n", "200", "--format=%gs", "HEAD")
  const started = r.out.split("\n").find((l) => / \(start\): /.test(l))
  return !!started && started.startsWith(`${name} (start)`)
}

/** The reflog's name for an open pull request's update (updatePr, DEV-12697), so one a stop cut off
 *  mid-rebase is known for the runner's own. */
const UPDATE_REBASE = "board-update"

/** What is under way in `dir`: the git operation's name, or null. */
async function underWay(dir: string): Promise<string | null> {
  for (const [busy, what] of [["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]] as const) {
    const path = (await git(dir, "rev-parse", "--git-path", busy)).out
    if (path && existsSync(resolve(dir, path))) return what
  }
  return null
}

/** Rebases a handed-off branch onto `onto` (main, origin/main, a parent's branch) in the worktree
 *  that has it checked out, before its review (DEV-15260): conflicts are found while the work is
 *  still the worker's, not at the landing hours later. Never over work in progress: uncommitted
 *  changes (`dirty`), or a rebase, merge, cherry-pick or revert the worker left under way (`busy`),
 *  so an abort here never throws away the worker's. One that conflicts is undone; one of its own a
 *  restart cut off (named HANDOFF_REBASE in the reflog) is undone first. Throws a LandError when git
 *  can't say (no such base). */
export async function rebaseAtHandOff(o: { repo: string; branch: string; onto: string }): Promise<HandOffRebase> {
  const dir = await checkedOut(o.repo, o.branch)
  if (!dir) return { done: "none" }
  let what = await underWay(dir)
  if (what === "rebase" && (await oursUnderWay(dir))) {
    await must("rebase", "couldn't undo the hand-off's own rebase, cut off by a restart", git(dir, "rebase", "--abort"))
    what = await underWay(dir)
  }
  if (what) return { done: "busy", onto: o.onto, why: `a ${what} is under way in its worktree` }
  const base = await must("repo", `couldn't read ${o.onto}`, git(dir, "rev-parse", "--verify", "--quiet", `${o.onto}^{commit}`))
  if ((await git(dir, "merge-base", "--is-ancestor", base, "HEAD")).code === 0) return { done: "current", onto: o.onto, at: base }
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) return { done: "dirty", onto: o.onto, why: "its worktree has uncommitted changes" }
  const rb = await run("git", ["-c", "core.editor=true", "rebase", base], dir, { env: { ...withoutBoard(process.env), GIT_REFLOG_ACTION: HANDOFF_REBASE } })
  if (rb.code === 0) return { done: "rebased", onto: o.onto, at: base }
  const files = (await git(dir, "diff", "--name-only", "--diff-filter=U")).out.split("\n").filter(Boolean)
  await git(dir, "rebase", "--abort")
  return { done: "conflict", onto: o.onto, at: base, files, output: rb.out }
}

/** The worktree that has `branch` checked out, or is mid-rebase of it (git lists that one as
 *  detached: the rebase's own record names the branch). Null when none does. */
async function checkedOut(repo: string, branch: string): Promise<string | null> {
  const all = (await worktrees.list(repo)).filter((c) => existsSync(c.path))
  const at = all.find((c) => c.branch === branch)
  if (at) return at.path
  for (const c of all.filter((c) => c.branch === null))
    for (const busy of ["rebase-merge", "rebase-apply"]) {
      const path = resolve(c.path, (await git(c.path, "rev-parse", "--git-path", `${busy}/head-name`)).out)
      if (existsSync(path) && readFileSync(path, "utf8").trim() === `refs/heads/${branch}`) return c.path
    }
  return null
}

/** A shell script's commands: split where an unquoted `;`, `&`, `|` or line break ends one, so
 *  `bin/test-slot sh -c 'a && b'` is one command and `bin/test-slot a; b` two (b outside the slot). */
export function commands(script: string): string[] {
  const out: string[] = []
  let cur = ""
  let quote: string | null = null
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!
    if (ch === "\\" && quote !== "'") {
      cur += ch + (script[++i] ?? "") // escaped, outside quotes or in double ones
    } else if (quote) {
      if (ch === quote) quote = null
      cur += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
    } else if (";&|\n".includes(ch)) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out.map((c) => c.trim()).filter(Boolean)
}

/** Whether a test command waits for a test slot itself, so a landing needn't take one for it
 *  (DEV-14324): package.json's script that it runs (`npm test`, `npm run <name>`, `bun run <name>`,
 *  after testCommand's install) is commands (commands()) that each start with bin/test-slot or
 *  name a script that does. Board-screen's `test` is `bin/cached test:run`, and `test:run` is `bin/test-slot
 *  …`. Anything else (another repo's tests, a command typed in a label) doesn't: the landing takes a
 *  slot for it. */
export function queuesItself(dir: string, command: string): boolean {
  let scripts: Record<string, string> = {}
  try {
    scripts = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}
  } catch {
    return false
  }
  const c = command.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "").trim()
  const m = /^(?:npm (?:test|t|run test|run-script test)|bun run test)$/.test(c) ? "test" : /^(?:npm run(?:-script)?|bun run) ([\w:.-]+)$/.exec(c)?.[1]
  const seen = new Set<string>()
  const queues = (name: string): boolean => {
    const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined
    if (typeof script !== "string" || seen.has(name)) return false // not a script, or one that names itself
    seen.add(name)
    const parts = commands(script)
    const all = parts.length > 0 && parts.every((p) => /^(?:\S*\/)?test-slot(?:\s|$)/.test(p) || p.split(/\s+/).some(queues))
    seen.delete(name)
    return all
  }
  return !!m && queues(m)
}

/** The project's tests in `dir` (`test`, else what testCommand finds; "none" for none), with the
 *  runner's own bun on the PATH (a fresh worktree has none), and without the runner's board address
 *  and secret: a test never reaches the real board. They take one of the machine's test slots
 *  (`slots`), ahead of anyone waiting (DEV-13285): the landing takes it before they start, unless the
 *  command queues itself (queuesItself, DEV-14324), when bin/test-slot takes it as the landing's, and
 *  only if the tests really run: board-screen's replayed from the cache (DEV-14204) take none. The
 *  command that passed, or null for none; throws step `tests` when they fail. */
async function runTests(dir: string, branch: string, onto: string, o: { test?: string | null; testTimeout?: number; slots?: { dir: string; n: number } }): Promise<string | null> {
  const test = o.test === "none" ? null : (o.test ?? testCommand(dir))
  if (!test) return null
  const env = withoutBoard({ ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}`, CI: "1" })
  delete env.TEST_SLOT_HELD
  delete env.TEST_SLOT_LANDING
  delete env.TEST_SLOT_MARK
  delete env.TEST_SLOTS
  let release = () => {}
  let since: (() => number | "waiting" | null) | undefined
  if (o.slots && queuesItself(dir, test)) {
    // TEST_SLOT_LANDING, TEST_SLOTS: bin/test-slot waits in this queue of this many slots, as the
    // landing, ahead of anyone waiting. Board-screen's tests are cached (bin/cached, DEV-14204): on
    // code that already passed, a landing where main hasn't moved, they replay that pass, and turbo
    // looks before bin/test-slot runs, so a replay waits for no slot (DEV-14324). TEST_SLOT_MARK:
    // where it says it waits, then when it took the slot, so the wait isn't counted against the
    // tests' timeout, as the landing's own wait isn't (review 1).
    const mark = landingMark(o.slots.dir)
    Object.assign(env, { TEST_SLOT_LANDING: o.slots.dir, TEST_SLOTS: String(o.slots.n), TEST_SLOT_MARK: mark })
    since = () => landingSince(mark)
    release = () => rmSync(mark, { force: true })
  } else if (o.slots) {
    // TEST_SLOT_HELD: a bin/test-slot somewhere in the tests runs in this slot, not waiting for a second.
    env.TEST_SLOT_HELD = "1"
    release = await take({ ...o.slots, label: "landing", first: true, poll: 200 })
  }
  const r = await run("sh", ["-c", test], dir, { timeout: o.testTimeout ?? 15 * 60000, env, stopOnExit: true, since }).finally(release)
  if (r.code !== 0) throw new LandError("tests", `the tests failed on ${branch} rebased onto ${onto} (\`${test}\`)`, r.out, onto)
  return test
}

/** What preparing a pull request found: the remote's main branch it goes onto (`base`, as GitHub
 *  names it, and `onto`, as git does: origin/main), the branch's head once rebased, how many commits
 *  it has that the remote's main hasn't, and the test command that passed (null for none). */
export type Prepared = { base: string; onto: string; head: string; commits: number; test: string | null }

/** What preparePr() is told: an option a line, in name order. */
export type PreparePrOptions = {
  /** The branch the pull request is of. */
  branch: string
  /** The repo's folder. */
  repo: string
  /** Where worktrees are made, when the branch's was removed by hand. */
  root?: string
  /** The machine's test slots, their folder and how many: the tests take one, as a landing's do. */
  slots?: { dir: string; n: number }
  /** The command that runs the tests, else what testCommand finds; "none" for none. */
  test?: string | null
  /** How long the tests may take (ms): 15 minutes unless it says. */
  testTimeout?: number
}

/** A landing up to the fast-forward, against the remote (DEV-12682): with pull requests on, what
 *  Jacob's approval does before the branch is pushed. Fetch origin, rebase the branch onto the
 *  remote's main in its worktree, run the tests. Nothing is pushed and no main moves. Throws a
 *  LandError as land() does: `rebase`, `tests` and `dirty` are the worker's to fix; `push` when
 *  origin can't be fetched; `repo` when git can't say, or the branch has nothing to send. */
export async function preparePr(o: PreparePrOptions): Promise<Prepared> {
  const { repo, branch } = o
  if ((await git(repo, "rev-parse", "--show-toplevel")).code !== 0) throw new LandError("repo", `${repo} isn't a git repo`)
  await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
  try {
    await worktrees.fetchOrigin(repo)
  } catch (err) {
    throw new LandError("push", `couldn't fetch origin: ${(err as Error).message}`)
  }
  const onto = await worktrees.remoteMain(repo)
  if (!onto) throw new LandError("repo", `origin has no main (or master) branch`)
  const base = onto.replace(/^origin\//, "")
  if (base === branch) throw new LandError("repo", `${branch} is the main branch itself`)
  const wt = await worktrees.ensure(repo, branch, null, o.root)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  const dir = wt.path
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) throw new LandError("dirty", `${dir} has uncommitted changes: commit them (or drop them) first`)
  await rebase(dir, branch, onto)
  const head = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  const commits = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${onto}..${head}`)))
  if (commits === 0) throw new LandError("repo", `${branch} has nothing that isn't on ${onto} already, so there's no pull request to open`)
  const test = await runTests(dir, branch, onto, o)
  return { base, onto, head, commits, test }
}

/** The commit `branch` is at on origin now (`git ls-remote`), "" when origin hasn't it. Throws step
 *  `push` when origin can't be reached. */
export async function remoteHead(repo: string, branch: string): Promise<string> {
  const there = await run("git", ["ls-remote", "origin", `refs/heads/${branch}`], repo, { timeout: 30000, env: { ...withoutBoard(process.env), GIT_TERMINAL_PROMPT: "0" } })
  if (there.code !== 0) throw new LandError("push", `couldn't reach origin: ${lastLine(there.out)}`, there.out)
  return there.out.split(/\s/)[0] ?? ""
}

/** Pushes `head` to the branch `branch` on origin, with a lease that names what the runner pushed
 *  there last (`lease`, its label pr.head; null: nothing, so the branch must not be there yet). An
 *  explicit lease, never a plain one: a fetch moves the remote-tracking ref, and a plain lease then
 *  passes over someone else's push (tried on the sandbox, DEV-12564). Already there at `head` (a
 *  runner stopped after pushing, before it labelled): nothing to push. `mine`: a commit an earlier
 *  push of the runner's may have left there before it could label it (pr.push); found there, it is
 *  the lease, so a stop between a push and its label never blocks the next one. A branch origin hasn't
 *  (deleted on GitHub after its PR closed, DEV-12691) is pushed with an empty lease: it must still not
 *  be there, and an old pr.head would name a commit on a ref that's gone, which git refuses. Throws step `push`
 *  when the push is refused, someone else having pushed among the reasons. */
export async function pushBranch(o: { repo: string; branch: string; head: string; lease: string | null; mine?: string | null }): Promise<"pushed" | "already"> {
  const { repo, branch } = o
  const ref = `refs/heads/${branch}`
  const env = { ...withoutBoard(process.env), GIT_TERMINAL_PROMPT: "0" }
  const at = await remoteHead(repo, branch)
  if (at === o.head) return "already"
  // Not on origin (deleted there, as GitHub offers when a PR is closed): nothing to lease against.
  const lease = !at ? null : at === o.mine ? at : o.lease
  const r = await run("git", ["push", "--porcelain", `--force-with-lease=${ref}:${lease ?? ""}`, "origin", `${o.head}:${ref}`], repo, { timeout: 120000, env })
  if (r.code === 0) return "pushed"
  const stale = /stale info|fetch first|rejected/i.test(r.out)
  const why = stale && at ? (lease ? `${branch} on origin isn't what the runner pushed last (${lease.slice(0, 7)}): someone else pushed to it (it's at ${at.slice(0, 7)})` : `${branch} is on origin already (at ${at.slice(0, 7)}), and the runner didn't push it`) : `couldn't push ${branch} to origin: ${lastLine(r.out)}`
  throw new LandError("push", why, r.out)
}

/** What updatePr() is told: an option a line, in name order. */
export type UpdatePrOptions = {
  /** The branch the open pull request is of. */
  branch: string
  /** How: rebase onto the base, or merge the base in (the project's pr.update). */
  how: "rebase" | "merge"
  /** The base as git names it, once fetched: origin/main. */
  onto: string
  /** The repo's folder. */
  repo: string
  /** Where worktrees are made, when the branch's was removed by hand. */
  root?: string
  /** The machine's test slots, as preparePr's. */
  slots?: { dir: string; n: number }
  /** The command that runs the tests, else what testCommand finds; "none" for none. */
  test?: string | null
  /** How long the tests may take (ms): 15 minutes unless it says. */
  testTimeout?: number
  /** Told the branch's new commit once it's rebased or merged, before the tests run: the runner
   *  records it, so an update a stop cuts off is known for its own (undoUpdate). */
  moved?: (head: string) => Promise<void>
}

/** Brings an open pull request's branch up to date with its base, in its worktree (DEV-12697): fetch
 *  origin, then rebase onto `onto` or merge it in (`how`), and run the tests when that changed
 *  anything. Nothing is pushed. `changed` false: it was up to date already (GitHub's word was stale),
 *  so nothing was tested. Throws a LandError as preparePr does: `rebase` when it conflicts (undone,
 *  the branch as it was), `tests`, `dirty`; `push` when origin can't be fetched. */
export async function updatePr(o: UpdatePrOptions): Promise<{ head: string; changed: boolean; test: string | null }> {
  const { repo, branch, onto } = o
  await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
  try {
    await worktrees.fetchOrigin(repo)
  } catch (err) {
    throw new LandError("push", `couldn't fetch origin: ${(err as Error).message}`)
  }
  const wt = await worktrees.ensure(repo, branch, null, o.root)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  const dir = wt.path
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) throw new LandError("dirty", `${dir} has uncommitted changes: commit them (or drop them) first`)
  const was = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  const named = { env: { ...withoutBoard(process.env), GIT_REFLOG_ACTION: UPDATE_REBASE } }
  if (o.how === "rebase") {
    const rb = await run("git", ["-c", "core.editor=true", "rebase", onto], dir, named)
    if (rb.code !== 0) {
      const conflicts = (await git(dir, "diff", "--name-only", "--diff-filter=U")).out
      await git(dir, "rebase", "--abort")
      throw new LandError("rebase", `${branch} doesn't rebase cleanly onto ${onto}${conflicts ? `: conflicts in ${conflicts.split("\n").join(", ")}` : ""}`, rb.out, onto)
    }
  } else {
    const m = await run("git", ["merge", "--no-edit", "--quiet", onto], dir, named)
    if (m.code !== 0) {
      const conflicts = (await git(dir, "diff", "--name-only", "--diff-filter=U")).out
      await git(dir, "merge", "--abort")
      throw new LandError("rebase", `${branch} doesn't merge ${onto} in cleanly${conflicts ? `: conflicts in ${conflicts.split("\n").join(", ")}` : ""}`, m.out, onto)
    }
  }
  const head = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  if (head === was) return { head, changed: false, test: null }
  await o.moved?.(head)
  const test = await runTests(dir, branch, onto, o)
  return { head, changed: true, test }
}

/** Puts an open pull request's branch back at `to`, the commit the PR has, undoing an update of the
 *  runner's own (updatePr) that wasn't pushed (DEV-12697 reviews 1 and 2), but only when nothing else
 *  is on it: its branch at `made`, the commit the update made (then `git reset --keep`, which also
 *  refuses over uncommitted changes in the way), or a rebase of the update's still under way (named
 *  UPDATE_REBASE in the reflog: aborted). `undone`: the branch is at `to` now (or was already).
 *  `other`: anything else is on it (a commit of the worker's on top, a rebase of its own), and it is
 *  left exactly as it is, for the caller to say. Throws step `dirty` when uncommitted changes stop
 *  the reset, `repo` when git can't say. */
export async function undoUpdate(o: { repo: string; branch: string; to: string; made: string | null }): Promise<"undone" | "other"> {
  const dir = await checkedOut(o.repo, o.branch)
  const head = async () => (dir ? await must("repo", `couldn't read ${o.branch}`, git(dir, "rev-parse", "HEAD")) : await must("repo", `couldn't read ${o.branch}`, git(o.repo, "rev-parse", `refs/heads/${o.branch}`)))
  if (dir) {
    const what = await underWay(dir)
    if (what === "rebase" && (await oursUnderWay(dir, UPDATE_REBASE))) await must("rebase", "couldn't undo the update's rebase", git(dir, "rebase", "--abort"))
    else if (what) return "other"
  }
  const at = await head()
  if (at === o.to) return "undone"
  if (!o.made || at !== o.made) return "other"
  if (!dir) await must("repo", `couldn't put ${o.branch} back at ${o.to.slice(0, 7)}`, git(o.repo, "update-ref", `refs/heads/${o.branch}`, o.to, at))
  else await must("dirty", `couldn't put ${o.branch} back at ${o.to.slice(0, 7)}`, git(dir, "reset", "--keep", "--quiet", o.to))
  return "undone"
}

/** What a fix on its way to an open pull request is (DEV-12697): the branch's commit, and how many
 *  commits it has that origin's main hasn't. Throws step `dirty` when its worktree has uncommitted
 *  changes (the worker's to commit), `rebase` when it doesn't have `keep` (someone else's push to the
 *  branch, which a push of it would throw away: the worker rebases onto origin/<branch>), `repo` when
 *  git can't say. Nothing is rebased: an open PR's branch moves onto its base only when GitHub needs
 *  it (updatePr). */
export async function fixToPush(o: { repo: string; branch: string; root?: string; keep?: string | null }): Promise<{ head: string; commits: number }> {
  const { repo, branch } = o
  await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
  const wt = await worktrees.ensure(repo, branch, null, o.root)
  if (!wt) throw new LandError("repo", `${repo} isn't a git repo`)
  if (await must("dirty", "couldn't read its worktree", git(wt.path, "status", "--porcelain"))) throw new LandError("dirty", `${wt.path} has uncommitted changes: commit them (or drop them) first`)
  const head = await must("repo", `couldn't read ${branch}`, git(repo, "rev-parse", `refs/heads/${branch}`))
  if (o.keep && (await git(repo, "merge-base", "--is-ancestor", o.keep, head)).code !== 0)
    throw new LandError("rebase", `${branch} doesn't have the commits someone else pushed to it (up to ${o.keep.slice(0, 7)}), and pushing it would throw them away`, "", `origin/${branch}`)
  const onto = await worktrees.remoteMain(repo)
  const commits = onto ? Number((await git(repo, "rev-list", "--count", `${onto}..${head}`)).out) || 0 : 0
  return { head, commits }
}

/** Someone else's push to an open pull request's branch (DEV-12697): fetched as origin/<branch>, and
 *  the branch fast-forwarded to it in its worktree when it can be without losing anything (its own
 *  commits all in theirs, nothing uncommitted). `moved` false: left as it was, theirs only fetched.
 *  Never a reset, never a merge: what the worker has that they haven't is the worker's to rebase. */
export async function fetchTheirs(o: { repo: string; branch: string; sha: string }): Promise<{ moved: boolean }> {
  const { repo, branch } = o
  const r = await run("git", ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], repo, { timeout: 120000, env: { ...withoutBoard(process.env), GIT_TERMINAL_PROMPT: "0" } })
  if (r.code !== 0) throw new LandError("push", `couldn't fetch ${branch} from origin: ${lastLine(r.out)}`, r.out)
  await must("repo", `origin's ${branch} isn't at ${o.sha.slice(0, 7)}`, git(repo, "cat-file", "-e", `${o.sha}^{commit}`))
  const dir = await checkedOut(repo, branch)
  if (!dir || (await underWay(dir))) return { moved: false }
  if ((await git(dir, "merge-base", "--is-ancestor", "HEAD", o.sha)).code !== 0) return { moved: false }
  if (await must("dirty", "couldn't read its worktree", git(dir, "status", "--porcelain"))) return { moved: false }
  await must("repo", `couldn't fast-forward ${branch} to ${o.sha.slice(0, 7)}`, git(dir, "merge", "--ff-only", "--quiet", o.sha))
  return { moved: true }
}

/** The leak check (DEV-12676, src/leak.ts), before what would be pushed is pushed, in a project with
 *  pull requests on, before its pull request (push=true's push has its own: pushLeaks). Every commit a push of `branch` would send, each on its own (a key one commit
 *  adds and a later one removes is still pushed): its message, the lines it adds and the names of
 *  the files it adds. The branch's own commits start at the remote's main (local main when the
 *  remote has none), and leave out what's on local main: a leak there is the worker's (step `leak`,
 *  with `base` where its commits start, for the fix). What local main has that the remote hasn't would
 *  be pushed with it, but isn't the worker's to fix: that is step `inherited`, Jacob's. A sub-issue's
 *  own commits start at its parent's branch (`parent`, when it exists); its parent's are checked when
 *  the parent's work goes, so not here. Step `repo` when git can't say. */
export async function leakCheck(o: { repo: string; branch: string; rules: LeakRules; parent?: string | null; remote?: string }): Promise<void> {
  const { repo, branch } = o
  const remote = o.remote ?? "origin"
  if ((await git(repo, "rev-parse", "--show-toplevel")).code !== 0) throw new LandError("repo", `${repo} isn't a git repo`)
  const head = `refs/heads/${branch}`
  await must("repo", `there's no branch ${branch}`, git(repo, "rev-parse", "--verify", "--quiet", head))
  const exists = async (ref: string) => (await git(repo, "rev-parse", "--verify", "--quiet", ref)).code === 0
  const main = await worktrees.mainBranch(repo)
  if (!main) throw new LandError("repo", `${repo} has no main (or master) branch`)
  const theirs = `refs/remotes/${remote}/${main}`
  const ours = `refs/heads/${main}`
  const onRemote = await exists(theirs)
  const mains = [ours, ...(onRemote ? [theirs] : [])]
  if (o.parent && (await exists(`refs/heads/${o.parent}`))) {
    // main's own commits aren't the sub-issue's either, when it has merged main in
    const leaks = await readLeaks(repo, o.rules, head, "--not", `refs/heads/${o.parent}`, ...mains)
    if (leaks.length) throw new LandError("leak", leakSummary(leaks), leakList(leaks), o.parent)
    return
  }
  const own = await readLeaks(repo, o.rules, head, "--not", ...mains)
  if (own.length) throw new LandError("leak", leakSummary(own), leakList(own), onRemote ? `${remote}/${main}` : main)
  if (!onRemote) return
  // What the branch has of local main that the remote hasn't: it would go with the push.
  const from = (await git(repo, "merge-base", head, ours)).out
  if (!from) return
  const inherited = await readLeaks(repo, o.rules, from, "--not", theirs)
  if (inherited.length) throw new LandError("inherited", `${main} has commits that aren't on ${remote} and would be pushed with it, and ${leakSummary(inherited)}`, leakList(inherited))
}

/** The leak check before push=true's push of main in a team's repo (DEV-12806): every commit the
 *  push would send that the remote's main hasn't. The branch's own, rebased (`was..to`), are the
 *  worker's to fix (step `leak`, `base` where they start); what local main had already (`was`) that
 *  the remote hasn't would go too, but is Jacob's (step `inherited`). `to` null: the branch is on
 *  main already, so only main is pushed, and all of it is inherited. With no `<remote>/<main>` here
 *  (a remote with no main yet, or one never fetched) the push may send all of main's history, so all
 *  of it is checked: a hit there is Jacob's, who can fetch if the remote has it. Step `repo` when git
 *  can't say. */
async function pushLeaks(repo: string, rules: LeakRules, remote: string, base: string, was: string, to: string | null): Promise<void> {
  const theirs = `refs/remotes/${remote}/${base}`
  const onRemote = (await git(repo, "rev-parse", "--verify", "--quiet", theirs)).code === 0
  if (to) {
    const own = await readLeaks(repo, rules, to, "--not", was, ...(onRemote ? [theirs] : []))
    if (own.length) throw new LandError("leak", leakSummary(own), leakList(own), base)
  }
  const inherited = await readLeaks(repo, rules, was, ...(onRemote ? ["--not", theirs] : []))
  const unknown = onRemote ? "" : ` (there's no ${remote}/${base} here, so all of ${base} was checked: fetch ${remote} if it has ${base})`
  if (inherited.length) throw new LandError("inherited", `${base} has commits that aren't on ${remote} and would be pushed with it, and ${leakSummary(inherited)}${unknown}`, leakList(inherited))
}

/** The leaks in each commit of `range`, read one commit at a time: its message, then (after a NUL,
 *  which a message can't hold) its patch, so nothing a file holds can be read as the next commit. A
 *  binary file shows as one line, not its bytes: one git finds a NUL in (in its first 8 KB), never
 *  one the repo's `.gitattributes` call binary or `-diff`, which are read with an empty tree's
 *  attributes and no global attributes file, so a lockfile marked so is searched. A merge shows what its resolution changed
 *  (`--remerge-diff`): what it merges in is checked as the commits that brought it. */
async function readLeaks(repo: string, rules: LeakRules, ...range: string[]): Promise<Leak[]> {
  const shas = (await must("repo", "couldn't list its commits", git(repo, "rev-list", "--reverse", ...range))).split("\n").filter(Boolean)
  const out: Leak[] = []
  const none = await must("repo", "couldn't name the empty tree", git(repo, "hash-object", "-t", "tree", "/dev/null"))
  for (const sha of shas) {
    const r = await git(repo, `--attr-source=${none}`, "-c", "core.attributesFile=/dev/null", "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-show-signature", "--remerge-diff", "-p", "-M", "-U0", "--format=%B%x00", sha)
    const short = sha.slice(0, 7)
    if (r.overflow) throw new LandError("repo", `commit ${short} changes more than ${MAX_OUTPUT >> 20} MB of text, too much to check for the board's keys: check it by hand, or split it`)
    if (r.code !== 0) throw new LandError("repo", `couldn't read commit ${short}: ${lastLine(r.out).slice(0, 300)}`, tail(r.out))
    out.push(...shownLeaks(sha, r.out, rules))
  }
  return out
}

/** How the worker's branch now compares with what was approved before its landing's rebase failed
 *  (DEV-14231, src/rebase.ts decides what it means): the approved commits (`approved.base..head`)
 *  and the branch's now, from where it meets `onto` (the branch it lands on). With as many of each
 *  and no merge, each approved commit is replayed by git onto the commit before the worker's in its
 *  place (`git merge-tree`, as a rebase would), and the worker's compared with that, exactly: the
 *  files that conflicted, the files that differ, and how many lines each changes beyond its
 *  conflicts (DEV-15075). Also `git range-diff` of the two, for a rebase review's brief.
 *  Throws when git can't say (an approved commit gone, say): the caller gives it a full review then. */
export async function rebaseFacts(o: { repo: string; branch: string; onto: string; approved: { head: string; base: string } }): Promise<RebaseFacts & { range: string; base: string; head: string }> {
  const { repo } = o
  const head = await must("repo", `there's no branch ${o.branch}`, git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${o.branch}`))
  const base = await must("repo", `${o.branch} and ${o.onto} have no commit in common`, git(repo, "merge-base", head, o.onto))
  const commits = async (from: string, to: string): Promise<Commit[]> => {
    const lines = (await must("repo", "couldn't list its commits", git(repo, "log", "--reverse", "--format=%H %P%x00%s", `${from}..${to}`))).split("\n").filter(Boolean)
    return lines.map((line) => {
      const [shas, subject] = line.split("\0")
      const [sha, ...parents] = shas!.trim().split(" ")
      return { sha: sha!, subject: subject ?? "", merge: parents.length > 1 }
    })
  }
  const approved = await commits(o.approved.base, o.approved.head)
  const now = await commits(base, head)
  const at = (await worktrees.list(repo)).find((c) => c.branch === o.branch)
  const dirty = !!at && existsSync(at.path) && !!(await git(at.path, "status", "--porcelain")).out
  const pairs: Pair[] = []
  if (approved.length === now.length && !now.some((c) => c.merge) && !approved.some((c) => c.merge)) {
    for (const [i, c] of now.entries()) {
      const was = approved[i]!.sha
      const parent = i === 0 ? base : now[i - 1]!.sha
      const m = await run("git", ["-c", "core.quotePath=false", "merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${was}^`, parent, was], repo)
      if (m.code !== 0 && m.code !== 1) throw new LandError("repo", `couldn't replay commit ${was.slice(0, 7)}: ${lastLine(m.out)}`)
      const [tree, ...conflicts] = m.out.split("\n").filter(Boolean)
      const differs = (await must("repo", `couldn't compare commit ${c.sha.slice(0, 7)}`, git(repo, "diff", "--name-only", "-z", "--no-renames", tree!, c.sha))).split("\0").filter(Boolean)
      // Lines changed beyond the conflicts (DEV-15075): all of a file that didn't conflict, as
      // --numstat counts them ("-" for a binary file); in a conflicted one, what lies outside its
      // conflict hunks.
      const stat = (await must("repo", `couldn't compare commit ${c.sha.slice(0, 7)}`, git(repo, "diff", "--numstat", "-z", "--no-renames", tree!, c.sha))).split("\0").filter(Boolean)
      const beyond: Record<string, number> = {}
      for (const row of stat) {
        const [added, removed, ...file] = row.split("\t")
        beyond[file.join("\t")] = added === "-" || removed === "-" ? Infinity : Number(added) + Number(removed)
      }
      // A conflicted binary file keeps numstat's Infinity: no diff can show its resolution.
      for (const file of differs.filter((x) => conflicts.includes(x) && beyond[x] !== Infinity)) {
        const merged = await blob(repo, `${tree}:${file}`)
        const resolved = await blob(repo, `${c.sha}:${file}`)
        // Gone on one side (a modify/delete conflict): nothing to hold it to, the reviewer reads it.
        if (merged === null || resolved === null || keptOutside(merged, resolved)) beyond[file] = 0
        else {
          const d = await must("repo", `couldn't compare ${file} in commit ${c.sha.slice(0, 7)}`, git(repo, "diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", `${tree}:${file}`, `${c.sha}:${file}`))
          beyond[file] = Math.max(1, outsideConflicts(merged, d))
        }
      }
      pairs.push({ now: c, conflicts: [...new Set(conflicts)], differs, beyond })
    }
  }
  const range = await git(repo, "range-diff", "--no-color", "--creation-factor=100", `${o.approved.base}..${o.approved.head}`, `${base}..${head}`)
  return { approved, now, pairs, dirty, range: range.code === 0 ? range.out : "", base, head }
}

/** A file at a commit (`<rev>:<path>`), exactly as it is (run() trims), or null when there's none. */
function blob(repo: string, spec: string): Promise<string | null> {
  return new Promise((resolve) => execFile("git", ["cat-file", "blob", spec], { cwd: repo, maxBuffer: MAX_OUTPUT, encoding: "utf8" }, (err, out) => resolve(err ? null : out)))
}
