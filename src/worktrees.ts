// Each issue's own git checkout: a worktree on its own branch (its `branch` label), so several agents can work on one
// repo at once. Plain `git worktree`, in the dotfiles' wt layout (~/Dev/.worktrees/<repo>/<branch>,
// $WT_ROOT to move it) so `wt open` still finds them by hand; nothing here calls wt, and nothing here
// knows about Rex.

import {
  existsSync,
  mkdirSync,
} from "node:fs"
import { homedir } from "node:os"
import {
  basename,
  dirname,
  join,
} from "node:path"
import { git } from "./git"

export const ROOT = process.env.WT_ROOT ?? join(homedir(), "Dev/.worktrees")

const ok = (p: Promise<unknown>) => p.then(() => true, () => false)
const hasRef = (repo: string, ref: string) => ok(git(repo, ["show-ref", "--verify", "--quiet", ref]))

/** A branch as a folder name, as wt makes it. */
export const slug = (branch: string) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "")

export type Checkout = { path: string; branch: string | null; head: string }

/** The repo's checkouts, the main one first. */
export async function list(repo: string): Promise<Checkout[]> {
  const out: Checkout[] = []
  let cur: Checkout | null = null
  for (const line of (await git(repo, ["worktree", "list", "--porcelain"])).split("\n")) {
    if (line.startsWith("worktree ")) out.push((cur = { path: line.slice(9), branch: null, head: "" }))
    else if (cur && line.startsWith("HEAD ")) cur.head = line.slice(5)
    else if (cur && line.startsWith("branch refs/heads/")) cur.branch = line.slice(18)
  }
  return out
}

export type Worktree = { path: string; branch: string; base: string | null; created: boolean }

/** The checkout of `branch` in the repo at `repo`, made if need be. An existing checkout of the
 *  branch is reused; else it goes in <root>/<repo>/<branch>. A new branch starts from `base` when
 *  that branch exists (a sub-issue from its parent's), else from origin/<branch> when only the remote
 *  has it, else from the repo checkout's HEAD; with pull requests on (`remote`), from the remote's
 *  main branch as last fetched instead (DEV-12755: local main moves only when one of the board's own
 *  PRs merges, so it is stale once a teammate merges), and throws when there's none. Null when `repo`
 *  isn't a git checkout; throws when there's no folder `repo` at all, which git's failing in it made
 *  look like "not a git checkout" (DEV-9967). */
export async function ensure(repo: string, branch: string, base?: string | null, root = ROOT, remote = false): Promise<Worktree | null> {
  if (!existsSync(repo)) throw new Error(`${repo} doesn't exist`)
  if (!(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  await git(repo, ["check-ref-format", "--branch", branch])
  let all = await list(repo)
  // A worktree whose folder was deleted by hand is still listed until pruned: made again below.
  if (all.some((c) => c.branch === branch && !existsSync(c.path))) {
    await git(repo, ["worktree", "prune"])
    all = await list(repo)
  }
  const have = all.find((c) => c.branch === branch)
  if (have) return { path: have.path, branch, base: null, created: false }

  const path = join(root, basename(all[0]!.path), slug(branch))
  if (existsSync(path)) throw new Error(`${path} exists but isn't ${branch}'s worktree`)
  mkdirSync(dirname(path), { recursive: true })
  const has = (ref: string) => hasRef(repo, ref)
  let from: string | null = null
  if (await has(`refs/heads/${branch}`)) await git(repo, ["worktree", "add", path, branch])
  else if (base && (await has(`refs/heads/${base}`))) {
    await git(repo, ["worktree", "add", "-b", branch, path, base])
    from = base
  } else if (await has(`refs/remotes/origin/${branch}`)) await git(repo, ["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`])
  else if (remote) {
    // Not tracking it: the branch is the issue's own, and `git pull` in it mustn't pull main.
    from = await mustRemoteMain(repo)
    await git(repo, ["worktree", "add", "--no-track", "-b", branch, path, from])
  } else await git(repo, ["worktree", "add", "-b", branch, path, "HEAD"])
  return { path, branch, base: from, created: true }
}

/** Why a worktree may not be removed: the whole of it (with its path) as the message, and `why` in
 *  a few words, for a row on the screen. `dirty`: it has uncommitted changes. */
export class NotRemovable extends Error {
  constructor(
    message: string,
    readonly why: string,
    readonly dirty = false,
  ) {
    super(message)
  }
}

/** The worktree that has `branch` checked out, if it may be removed: its path, or null when no
 *  worktree has the branch (or `repo` isn't a git checkout). Throws (NotRemovable) when it may not: it is the
 *  repo's main checkout, or it has uncommitted changes. */
export async function removable(repo: string, branch: string): Promise<string | null> {
  if (!(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  const all = await list(repo)
  const i = all.findIndex((c) => c.branch === branch)
  if (i < 0) return null
  const path = all[i]!.path
  if (i === 0) throw new NotRemovable(`${branch} is checked out in the repo's main checkout, not a worktree`, "its branch is checked out in the main checkout")
  if (existsSync(path) && (await git(path, ["status", "--porcelain"]))) throw new NotRemovable(`${path} has uncommitted changes`, "its worktree has uncommitted changes", true)
  return path
}

/** Removes the worktree that has `branch` checked out; the branch stays. Never the repo's main
 *  checkout, and never one with uncommitted changes (it throws, and the worktree stays). Returns
 *  its path, or null when there was none. */
export async function remove(repo: string, branch: string): Promise<string | null> {
  const path = await removable(repo, branch)
  if (!path) return null
  // Its folder deleted by hand: only git's record of it is left.
  await git(repo, existsSync(path) ? ["worktree", "remove", path] : ["worktree", "prune"])
  return path
}

/** What `branch` has that the repo's main branch (main, else master) hasn't: how many commits, and
 *  that branch's name. With `parent` (a sub-issue's parent's branch), against that when it exists,
 *  as a landing does. With pull requests on (`remote`), against the remote's main branch as last
 *  fetched (origin/main, DEV-12755) rather than local main. Null when there's nothing to compare:
 *  `repo` isn't a git checkout, or it has no such branch, or no main branch. */
export async function unmerged(repo: string, branch: string, parent?: string | null, remote = false): Promise<{ commits: number; base: string } | null> {
  if (!(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  if (!(await hasRef(repo, `refs/heads/${branch}`))) return null
  const base = parent && (await hasRef(repo, `refs/heads/${parent}`)) ? parent : remote ? await remoteMain(repo) : await mainBranch(repo)
  if (!base || base === branch) return null
  return { commits: Number(await git(repo, ["rev-list", "--count", `${base}..${branch}`])), base }
}

/** Where `branch`'s work started, for a reviewer's diff, `gd` and the diff's size: `parent` (a
 *  sub-issue's parent's branch) when that exists; else, with pull requests on (`remote`), the
 *  remote's main branch as last fetched (origin/main, DEV-12755), throwing when there's none (never
 *  local main, which shows a teammate's merged commits as the issue's); else main (or master), what
 *  the landing lands on, and only in a repo with neither the branch (or commit) its main checkout
 *  has. Not whatever that checkout is on (DEV-15260 review 1): a hand-off is rebased onto this, and
 *  a feature branch there would have ridden onto main, unreviewed, with the issue's work. */
export async function baseOf(repo: string, parent?: string | null, remote = false): Promise<string> {
  if (parent && (await hasRef(repo, `refs/heads/${parent}`))) return parent
  if (remote) return mustRemoteMain(repo)
  const named = await mainBranch(repo)
  if (named) return named
  const main = (await list(repo))[0]!
  return main.branch ?? main.head
}

/** An issue's work as a reviewer would read it: what its branch has that its base hasn't. */
export type Work = { branch: string; base: string; exists: boolean; commits: number }

/** The work on `branch` (the remote's when only it has the branch, as ensure() takes it), against
 *  the base a review diffs from (baseOf, with `remote` as there). `exists` is false when there is no
 *  such branch. Null when `repo` isn't a git checkout. */
export async function work(repo: string, branch: string, parent?: string | null, remote = false): Promise<Work | null> {
  if (!(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  const base = await baseOf(repo, parent, remote)
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`])
    if (await hasRef(repo, ref)) return { branch, base, exists: true, commits: Number(await git(repo, ["rev-list", "--count", `${base}..${ref}`])) }
  return { branch, base, exists: false, commits: 0 }
}

/** What a review of `branch` reads (DEV-10407): its commit, with `+dirty` after it when the
 *  worktree that has it checked out has uncommitted changes. Null when there's no such branch (or
 *  `repo` isn't a git checkout). Two equal tips are the same work. */
export async function tip(repo: string, branch: string): Promise<string | null> {
  if (!(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  if (!(await hasRef(repo, `refs/heads/${branch}`))) return null
  const sha = await git(repo, ["rev-parse", `refs/heads/${branch}`])
  const at = (await list(repo)).find((c) => c.branch === branch)
  const dirty = !!at && existsSync(at.path) && !!(await git(at.path, ["status", "--porcelain"]))
  return dirty ? `${sha}+dirty` : sha
}

/** Every branch name the repo knows: its own, its remote-tracking ones (origin/ dropped) and, with
 *  `remote`, what `origin` has now when it can be asked (a repo with no `origin`, or offline, goes
 *  by the remote-tracking ones). For naming a new branch that isn't taken (DEV-12673). Null when
 *  `repo` isn't a git checkout. */
export async function branches(repo: string, remote = true): Promise<Set<string> | null> {
  if (!existsSync(repo) || !(await ok(git(repo, ["rev-parse", "--show-toplevel"])))) return null
  const out = new Set<string>()
  for (const ref of (await git(repo, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])).split("\n"))
    if (ref.startsWith("refs/heads/")) out.add(ref.slice(11))
    else if (ref.startsWith("refs/remotes/origin/") && ref !== "refs/remotes/origin/HEAD") out.add(ref.slice(20))
  const heads = remote ? await git(repo, ["ls-remote", "--heads", "origin"], 15000).catch(() => "") : ""
  for (const line of heads.split("\n")) {
    const at = line.indexOf("refs/heads/")
    if (at >= 0) out.add(line.slice(at + 11))
  }
  return out
}

/** Whether the repo has a local branch named `branch` (false when `repo` isn't a git checkout). */
export const hasBranch = (repo: string, branch: string) => hasRef(repo, `refs/heads/${branch}`)

/** The repo's main checkout's folder (where its main branch is checked out), from any of its
 *  checkouts: the first `git worktree list` names. Throws when `repo` isn't a git checkout. The one
 *  way to ask (DEV-10480): src/checkout.ts asked git for the common dir, which is the same folder
 *  for a repo of its own but not for a submodule. */
export async function mainCheckout(repo: string): Promise<string> {
  const main = (await list(repo))[0]
  if (!main) throw new Error(`${repo} lists no checkout`)
  return main.path
}

/** The repo's main branch: main, else master; null when it has neither. */
export async function mainBranch(repo: string): Promise<string | null> {
  return (await hasRef(repo, "refs/heads/main")) ? "main" : (await hasRef(repo, "refs/heads/master")) ? "master" : null
}

/** The remote's main branch as last fetched: origin/main, else origin/master; null when it has
 *  neither (no remote, or never fetched). With pull requests on it stands for main (DEV-12755). */
export async function remoteMain(repo: string): Promise<string | null> {
  for (const b of ["main", "master"]) if (await hasRef(repo, `refs/remotes/origin/${b}`)) return `origin/${b}`
  return null
}
async function mustRemoteMain(repo: string): Promise<string> {
  const ref = await remoteMain(repo)
  if (!ref) throw new Error(`${repo} has no origin/main to compare with: pull requests need its remote fetched`)
  return ref
}

/** Fetches origin, so origin/main is the remote's as it is now: before a worktree starts from it or
 *  a review compares with it, with pull requests on (DEV-12755). Throws when it can't (offline, no
 *  remote): what was fetched last is left as it was. One fetch at a time per repo: two at once
 *  (the runner starting several issues in one look) fail on git's lock of origin/main, so a second
 *  ask while one runs shares it. Never prompts for a password (there's no one at the terminal to
 *  answer), and gives up after 30s, since a review or `gd` waits on it. */
export function fetchOrigin(repo: string): Promise<void> {
  const had = fetching.get(repo)
  if (had) return had
  const p = git(repo, ["fetch", "--quiet", "origin"], 30000, { GIT_TERMINAL_PROMPT: "0" })
    .then(() => undefined)
    .finally(() => fetching.delete(repo))
  fetching.set(repo, p)
  return p
}
const fetching = new Map<string, Promise<void>>()

/** After one of the board's pull requests merged on GitHub (DEV-12691): fetches origin, then
 *  fast-forwards the main checkout's `base` to origin's, so new work there isn't on stale code. Only
 *  when that checkout is on `base` with no uncommitted changes to tracked files, and only a
 *  fast-forward: never forced, never a merge (an untracked file in the way makes git refuse, which
 *  throws). What it did, in a few words, for the runner's tab. Throws when the fetch fails. */
export async function catchUpMain(repo: string, base: string): Promise<string> {
  const dir = await mainCheckout(repo)
  await fetchOrigin(repo)
  const on = await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")
  if (on !== base) return `left the main checkout alone: it's on ${on || "a detached HEAD"}, not ${base}`
  if (await git(dir, ["status", "--porcelain", "--untracked-files=no"])) return `left ${base} alone: the main checkout has uncommitted changes`
  const target = `origin/${base}`
  if (!(await hasRef(dir, `refs/remotes/${target}`))) return `left ${base} alone: origin has no ${base}`
  const [here, there] = [await git(dir, ["rev-parse", "HEAD"]), await git(dir, ["rev-parse", target])]
  if (here === there) return `${base} is up to date with origin`
  if (!(await ok(git(dir, ["merge-base", "--is-ancestor", "HEAD", target])))) return `left ${base} alone: it has commits origin's hasn't`
  await git(dir, ["merge", "--ff-only", "--quiet", target])
  return `fast-forwarded ${base} to ${there.slice(0, 7)}`
}

export type DiffStat = { files: number; added: number; removed: number }

/** The size of `branch`'s work since it left `base` (`git diff --shortstat base...branch`). Null
 *  when there's nothing to compare: not a git checkout, or either branch is missing. */
export async function diffStat(repo: string, branch: string, base: string): Promise<DiffStat | null> {
  try {
    return parseShortstat(await git(repo, ["diff", "--shortstat", `${base}...${branch}`]))
  } catch {
    return null
  }
}

/** " 4 files changed, 120 insertions(+), 3 deletions(-)" → { files: 4, added: 120, removed: 3 }. */
export function parseShortstat(s: string): DiffStat {
  const n = (re: RegExp) => Number(s.match(re)?.[1] ?? 0)
  return { files: n(/(\d+) files? changed/), added: n(/(\d+) insertions?/), removed: n(/(\d+) deletions?/) }
}

/** "+120 −3 · 4 files", or "no changes". */
export const diffText = (d: DiffStat) => (d.files ? `+${d.added} −${d.removed} · ${d.files} file${d.files === 1 ? "" : "s"}` : "no changes")

/** Commits as `<short sha> <subject>`, newest first: the `n` ending at `to` when given (what a
 *  landing put on its base), else what `branch` has that the main branch hasn't (work that never
 *  landed; with pull requests on, `remote`, the remote's main as last fetched, DEV-12755, so a
 *  teammate's merged commits aren't listed as the branch's). Empty when there's nothing to read:
 *  not a git checkout, or no such commit or branch. */
export async function commits(repo: string, at: { to: string; n: number } | { branch: string; remote?: boolean }, max = 30): Promise<string[]> {
  const fmt = "--format=%h %s"
  try {
    if ("to" in at) return lines(await git(repo, ["log", fmt, "-n", String(Math.min(at.n, max)), at.to]))
    const base = at.remote ? await remoteMain(repo) : await mainBranch(repo)
    if (!base || base === at.branch || !(await hasRef(repo, `refs/heads/${at.branch}`))) return []
    return lines(await git(repo, ["log", fmt, "-n", String(max), `${base}..${at.branch}`]))
  } catch {
    return []
  }
}
const lines = (s: string) => s.split("\n").filter(Boolean)
