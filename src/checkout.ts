// The runner's own checkout (DEV-1071): it runs from a checkout pinned to the last version known good,
// not from the main checkout, so a merge, or Jacob's work in progress there, can't change what it
// runs. Two detached git worktrees of the repo, <state>/runner/a and <state>/runner/b, and a link
// <state>/runner-checkout to the one in use. A new version is checked out in the other one and tried
// there (src/update.ts); once it has taken over, the link moves to it (the old runner moves it, or the new one when the old
// died mid-hand-over, DEV-10114). So the known-good one is never touched while it runs (a new version
// never goes in the folder the runner runs from, whatever the link says), and the link always names a
// whole checkout.
//
// Each has its own packages, from the repo's worktree hook (.board/worktree-setup: the main checkout's
// node_modules linked when the lockfile is the same and that node_modules has what it asks for, else
// `npm ci`), set up again when the package files change. A link is then made a copy of its own
// (ownPackages, DEV-14321): a landing's landed hook installs the main checkout's packages again, and a
// runner still linked there would run its known-good code on the new packages, and fail while they
// install.

import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import {
  basename,
  dirname,
  join,
} from "node:path"
import { git } from "./git"
import { runHook } from "./hooks"
import { mainCheckout } from "./worktrees"

export const slots = (dir: string) => [join(dir, "runner", "a"), join(dir, "runner", "b")] as const
export const pinnedLink = (dir: string) => join(dir, "runner-checkout")

/** The checkout the runner runs from (where the link points), or null when there's none yet. */
export function pinned(dir: string): string | null {
  try {
    const p = realpathSync(pinnedLink(dir))
    return existsSync(join(p, "src", "runner-main.ts")) ? p : null
  } catch {
    return null
  }
}

export const headOf = (checkout: string) => git(checkout, ["rev-parse", "HEAD"])

/** Whether `a` is `b` or comes before it. */
export const isAncestor = (checkout: string, a: string, b: string) => git(checkout, ["merge-base", "--is-ancestor", a, b]).then(() => true, () => false)

/** The commit `main` names, read from any checkout of the repo. */
export const mainSha = (checkout: string) => git(checkout, ["rev-parse", "refs/heads/main"])

/** The files that differ between two commits. */
export const changedFiles = async (checkout: string, from: string, to: string) => (await git(checkout, ["diff", "--name-only", from, to])).split("\n").filter(Boolean)

/** The issue keys (DEV-12) named at the start of the subjects of the commits from..to, newest first. */
export async function keysBetween(checkout: string, from: string, to: string): Promise<string[]> {
  const subjects = (await git(checkout, ["log", "--format=%s", `${from}..${to}`]).catch(() => "")).split("\n")
  return [...new Set(subjects.map((s) => s.match(/^([A-Z][A-Z0-9]*-\d+)\b/)?.[1]).filter((k): k is string => !!k))]
}

/** Points the link at `slot`, in one step (a new link renamed over the old). */
export function pin(dir: string, slot: string) {
  const link = pinnedLink(dir)
  const tmp = `${link}.${process.pid}.tmp`
  rmSync(tmp, { force: true })
  symlinkSync(slot, tmp)
  renameSync(tmp, link)
}

/** Checks out `sha` in `slot` (a detached worktree of the repo, made if need be), and sets up its
 *  packages: again when the package files changed. `setup: false` skips that (tests). */
export async function checkoutAt(repo: string, slot: string, sha: string, dir: string, setup = true): Promise<void> {
  const isWorktree = existsSync(join(slot, ".git")) && (await git(slot, ["rev-parse", "--show-toplevel"]).then((t) => realpathSync(t) === realpathSync(slot), () => false))
  let before: string | null = null
  if (isWorktree) {
    before = await headOf(slot)
    await git(slot, ["checkout", "--quiet", "--detach", "--force", sha])
    await git(slot, ["clean", "-fdq"]) // ignored files (node_modules) stay
  } else {
    rmSync(slot, { recursive: true, force: true })
    await git(repo, ["worktree", "prune"])
    mkdirSync(dirname(slot), { recursive: true })
    await git(repo, ["worktree", "add", "--quiet", "--detach", slot, sha])
  }
  if (!setup) return
  const nm = join(slot, "node_modules")
  const pkgsChanged = before !== null && before !== sha && (await git(slot, ["diff", "--quiet", before, sha, "--", "package.json", "package-lock.json"]).then(() => false, () => true))
  if (pkgsChanged || isLink(nm)) rmSync(nm, { recursive: true, force: true })
  const main = await mainCheckout(repo)
  const r = await runHook("worktree created", { cwd: slot, repo: main, env: { BOARD_BRANCH: "runner" }, log: join(dir, "runner", `setup-${basename(slot)}.log`) })
  if (r && r.code !== 0) throw new Error(`its packages didn't install (${r.source} exited ${r.code}; ${r.log})`)
  ownPackages(slot)
}

/** Makes `slot`'s node_modules its own when it is a link (DEV-14321): a copy of what the link names,
 *  made beside it, then swapped in by two renames, so a runner running from it never finds it
 *  missing for longer than that. On APFS the copy clones each file (a second or two, no space).
 *  `from`: only a link to that checkout's node_modules. Whether it copied. */
export function ownPackages(slot: string, from?: string): boolean {
  const nm = join(slot, "node_modules")
  if (!isLink(nm)) return false
  let target: string
  try {
    target = realpathSync(nm)
  } catch {
    return false // a link to nothing: the next setup replaces it
  }
  if (from !== undefined && target !== real(join(from, "node_modules"))) return false
  const next = join(slot, ".node_modules-next")
  const old = join(slot, ".node_modules-old")
  rmSync(next, { recursive: true, force: true })
  rmSync(old, { recursive: true, force: true })
  cpSync(target, next, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true })
  renameSync(nm, old)
  renameSync(next, nm)
  rmSync(old, { force: true })
  return true
}

/** The runner's checkouts' own packages, for those still linked to `from`'s node_modules (a runner
 *  set up before DEV-14321), before the landed hook may install that again. */
export function ownRunnerPackages(dir: string, from: string): string[] {
  return slots(dir).filter((s) => ownPackages(s, from))
}

const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink() && readlinkSync(p) !== ""
  } catch {
    return false
  }
}

/** The pinned checkout, made at `main` when there's none yet (the first start). `repo`: any checkout
 *  of the repo (the code that's starting it). */
export async function ensurePinned(repo: string, dir: string): Promise<string> {
  const have = pinned(dir)
  if (have) return have
  const [a] = slots(dir)
  await checkoutAt(repo, a, await mainSha(repo), dir)
  pin(dir, a)
  return a
}

/** For a restart (DEV-16822): when main no longer has the commit the runner's checkout is at, because
 *  Jacob moved it back on purpose (docs/work.md, rolling back), checks main out in the slot not in use,
 *  for the runner started next to run once the link names it (the caller pins it, with no runner
 *  running: one running moves the link back to its own checkout, keepPin). Moving forward stays the
 *  self-update's (src/update.ts), with its trial. The commit and its slot, or null when it stays. */
export async function backToMain(dir: string, setup = true): Promise<{ sha: string; slot: string } | null> {
  const code = pinned(dir)
  if (!code) return null
  const [head, main] = await Promise.all([headOf(code), mainSha(code)])
  if (await isAncestor(code, head, main)) return null
  return { sha: main, slot: await prepareNext(code, dir, main, setup) }
}

/** Checks out `sha` in the slot not in use, for a new version to be tried there. `code`: the checkout
 *  the caller runs from (any checkout of the repo will do for git). The slot in use is the one `code`
 *  is, whatever the link says, and only when `code` is neither slot, the one the link names: a link left
 *  behind (an old runner that died mid-hand-over before moving it, DEV-10114) must not get the live
 *  runner's own folder checked out under it. */
export async function prepareNext(code: string, dir: string, sha: string, setup = true): Promise<string> {
  const [a, b] = slots(dir)
  const real = (p: string | null) => {
    try {
      return p ? realpathSync(p) : null
    } catch {
      return null
    }
  }
  const here = real(code)
  const inUse = [a, b].find((s) => real(s) === here) ?? [a, b].find((s) => real(s) !== null && real(s) === pinned(dir))
  const next = inUse === a ? b : a
  await checkoutAt(code, next, sha, dir, setup)
  return next
}

/** Whether the link names `code`. */
export const pinnedTo = (dir: string, code: string) => {
  try {
    return pinned(dir) === realpathSync(code)
  } catch {
    return false
  }
}
