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
// node_modules linked when the lockfile is the same, else `npm ci`), set up again when the package
// files change.

import { existsSync, lstatSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, mkdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { git } from "./git"
import { runHook } from "./hooks"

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

/** The repo's main checkout (where `main` is checked out), from any of its checkouts. */
export async function mainCheckout(code: string): Promise<string> {
  const common = await git(code, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  return basename(common) === ".git" ? dirname(common) : common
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
