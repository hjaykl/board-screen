// Landing an approved issue (DEV-184): where a project has pull requests off, Jacob's approval is the
// merge. The issue's branch is rebased onto the repo's main branch in its worktree, the project's
// tests run there, and main is fast-forwarded to it (pushed first when the project says so; in a
// team's repo, only once the leak check passes, DEV-12806). If any step fails nothing lands: main and origin stay as they were, and the error says which step and why.
// Plain git, like src/worktrees.ts; nothing here knows about the board or Rex.

import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withoutBoard } from "./hooks"
import { take } from "./slots"
import { leakList, leakSummary, shownLeaks, type Leak, type LeakRules } from "./leak"
import { keptOutside, type Commit, type Pair, type RebaseFacts } from "./rebase"
import * as worktrees from "./worktrees"

export type Step = "repo" | "dirty" | "rebase" | "tests" | "main" | "push" | "leak" | "inherited"

/** Why an issue didn't land: which step, in a sentence, and the output that says more (the test
 *  run's, a rebase's conflicts). `base`: for a leak, where the branch's own commits start.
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
  pushed: boolean
  already: boolean // the branch had nothing that wasn't on base: nothing was rebased, tested or moved
}

/** The most a command may print before it's stopped. */
const MAX_OUTPUT = 32 << 20

type Run = { code: number; out: string; overflow?: boolean }

/** Runs `cmd`, by default without the runner's BOARD_*: git runs the repo's hooks (post-rewrite,
 *  pre-push…) with this environment, and with a committed core.hooksPath they come from the branch
 *  (DEV-11013). A run stopped at its timeout has failed whatever its exit code: a command that
 *  exits 0 on SIGTERM (turbo did, DEV-14204) would otherwise land untested work. The timeout closes
 *  the output pipes as well as stopping the command, as execFile's own did: the processes under it
 *  (the tests themselves) hold them open, and a hung one would hold the landing, its slot and the
 *  landings behind it for as long as it hangs. */
function run(cmd: string, args: string[], cwd: string, o: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Run> {
  const timeout = o.timeout ?? 60000
  return new Promise((resolve) => {
    let late = false
    const child = execFile(cmd, args, { cwd, maxBuffer: MAX_OUTPUT, env: o.env ?? withoutBoard(process.env) }, (err, stdout, stderr) => {
      clearTimeout(timer)
      const out = `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`.trim()
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      if (e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ code: 1, out: stderr.trim(), overflow: true })
      if (late) return resolve({ code: typeof e?.code === "number" && e.code !== 0 ? e.code : 1, out: `${out}\n(stopped after ${Math.round(timeout / 1000)}s)`.trim() })
      if (!e) return resolve({ code: 0, out })
      resolve({ code: typeof e.code === "number" ? e.code : 1, out: out || e.message })
    })
    const timer = setTimeout(() => {
      late = true
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.kill("SIGTERM")
    }, timeout)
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
 *  (DEV-13285): whatever the repo, a landing counts against the machine. With `leaks` (a team's
 *  repo, DEV-12806), a push to main sends nothing that names the board: every commit it would send
 *  is checked first (pushLeaks), after the rebase and before the tests. Throws a LandError
 *  when anything stops it, with nothing landed. A rebase that conflicts is undone; one that
 *  worked stays on the branch when the tests then fail (they failed on top of main). */
export async function land(o: { repo: string; branch: string; push: boolean; leaks?: LeakRules | null; test?: string | null; testTimeout?: number; slots?: { dir: string; n: number }; remote?: string; root?: string; parent?: string | null }): Promise<Landed> {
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
    if (push && o.leaks) await pushLeaks(repo, o.leaks, remote, base, at, null)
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
    const fork = (await git(repo, "merge-base", from, was)).out
    throw new LandError("rebase", `${branch} doesn't rebase cleanly onto ${base}${conflicts ? `: conflicts in ${conflicts.split("\n").join(", ")}` : ""}`, rb.out, null, fork ? { head: from, base: fork } : null)
  }
  const to = await must("repo", `couldn't read ${branch}`, git(dir, "rev-parse", "HEAD"))
  const commits = Number(await must("repo", "couldn't count commits", git(repo, "rev-list", "--count", `${was}..${to}`)))
  // Its commits were on base under other hashes (cherry-picked, rebased there): the rebase dropped them.
  if (commits === 0) return { base, from, to, was, commits, test: null, pushed: await pushAlready(was), already: true }
  if (push && o.leaks) await pushLeaks(repo, o.leaks, remote, base, was, to)

  // The tests, in the worktree, with the runner's own bun on the PATH (a fresh worktree has none),
  // and without the runner's board address and secret: a test never reaches the real board.
  const test = o.test === "none" ? null : (o.test ?? testCommand(dir))
  if (test) {
    // TEST_SLOT_HELD: a test script that goes through bin/test-slot itself (board-screen's) runs in
    // this slot, not waiting for a second. Board-screen's is cached too (bin/cached, DEV-14204): on
    // code that already passed, a landing where main hasn't moved, it replays that pass.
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
 *  files that conflicted, the files that differ, and whether a conflicted one keeps every line git
 *  merged outside its conflicts. Also `git range-diff` of the two, for a rebase review's brief.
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
      const kept: Record<string, boolean> = {}
      for (const file of differs.filter((x) => conflicts.includes(x))) {
        const merged = await blob(repo, `${tree}:${file}`)
        const resolved = await blob(repo, `${c.sha}:${file}`)
        // Gone on one side (a modify/delete conflict): nothing to hold it to, the reviewer reads it.
        kept[file] = merged === null || resolved === null || keptOutside(merged, resolved)
      }
      pairs.push({ now: c, conflicts: [...new Set(conflicts)], differs, kept })
    }
  }
  const range = await git(repo, "range-diff", "--no-color", "--creation-factor=100", `${o.approved.base}..${o.approved.head}`, `${base}..${head}`)
  return { approved, now, pairs, dirty, range: range.code === 0 ? range.out : "", base, head }
}

/** A file at a commit (`<rev>:<path>`), exactly as it is (run() trims), or null when there's none. */
function blob(repo: string, spec: string): Promise<string | null> {
  return new Promise((resolve) => execFile("git", ["cat-file", "blob", spec], { cwd: repo, maxBuffer: MAX_OUTPUT, encoding: "utf8" }, (err, out) => resolve(err ? null : out)))
}
