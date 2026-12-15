// Test results as evidence (DEV-14206): a run of the project's tests that the board itself saw pass
// is recorded by the code's fingerprint, so the reviewer isn't told to run the same suite again on the
// same code, and a landing whose rebase changed nothing (main didn't move) doesn't run it a third time.
//
// Only a run that went through something the board controls counts, never an agent's claim:
// bin/test-slot with `--evidence`, as package.json's test script (board-screen's `npm test`), recorded
// as `npm test`. A pass counts only for the same tests with the same NO_COLOR (covers): a landing or
// a review whose project's tests are something else runs them. Only passes are recorded; a failure,
// a landing's included, forgets any pass of the same code. A landing's own pass isn't recorded: it
// can't tell a real run from board-screen's cache replaying one.
//
// The fingerprint is the tree git would write for the worktree as it is: tracked files as they are
// on disk and untracked ones that aren't ignored, through a temporary index (GIT_INDEX_FILE), so the
// worktree's own index is never touched. An ignored file (node_modules, .turbo) doesn't change it.
//
// The records are files in the state folder, a cache rather than the truth (the board's labels say
// what it saw; losing these only means a run is repeated):
//   evidence/<repo>/<tree>.json   { tree, command, env: { NO_COLOR }, at, by }
// <repo> names the repo by its git common folder, so every worktree of it shares one set. A record
// older than MAX_AGE is dropped by whoever next looks.

import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { git } from "./git"

export type Evidence = {
  tree: string // the code's fingerprint
  command: string // what ran
  env: { NO_COLOR: string | null } // what of its environment changes what the tests check
  at: string // when it passed (ISO)
  by: "test-slot" // what of the board's ran it
}

/** How long a pass counts: a day. Main, the tools and the machine move on. */
export const MAX_AGE = 24 * 60 * 60 * 1000

const TREE = /^[0-9a-f]{40,64}$/

/** The worktree's fingerprint: the tree of everything in it that git would track, untracked files
 *  included and ignored ones not, written with a temporary index. The real index is copied in first
 *  only so git can skip the files whose stat hasn't changed; a copy git can't read (caught while it
 *  was written) is dropped and the tree is built from nothing. Throws when `dir` isn't a worktree. */
export async function fingerprint(dir: string): Promise<string> {
  const top = await git(dir, ["rev-parse", "--show-toplevel"])
  const index = await git(top, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
  const tmp = mkdtempSync(join(tmpdir(), "board-evidence-"))
  const file = join(tmp, "index")
  const write = async () => {
    const env = { GIT_INDEX_FILE: file, GIT_OPTIONAL_LOCKS: "0" }
    // No fsmonitor: where the config turns it on, `git add` would leave a daemon per worktree.
    await git(top, ["-c", "core.fsmonitor=false", "add", "-A"], 120000, env)
    return git(top, ["write-tree"], 60000, env)
  }
  try {
    try {
      copyFileSync(index, file)
      // With the index's own times: git rehashes a file changed in the same second as the index was
      // written (racy git), and a copy dated now would hide an edit made then that keeps its size.
      const t = statSync(index)
      utimesSync(file, t.atime, t.mtime)
      return await write()
    } catch {
      rmSync(file, { force: true })
      return await write()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** The repo `dir` is in, as a folder name: a hash of its git common folder, the same from each of
 *  its worktrees. */
export async function repoKey(dir: string): Promise<string> {
  const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  return createHash("sha256").update(common).digest("hex").slice(0, 16)
}

const folder = (state: string, repo: string) => join(state, "evidence", repo)
const path = (state: string, repo: string, tree: string) => join(folder(state, repo), `${tree}.json`)

/** What a pass must have run to count for a landing or a review: the project's test command, and
 *  NO_COLOR as it is there (a run without colour skips a test that needs it). */
export type Want = { command: string; noColor: string | null }

/** The tests a command runs, so the same tests are one key: the install a landing puts first
 *  (testCommand's `[ -d node_modules ] || …;`) is dropped, and npm's names for its test script are
 *  `npm test`, which is what bin/test-slot records for package.json's test script. */
export function testsKey(command: string): string {
  const c = command.replace(/^\[ -d node_modules \] \|\| [^;]+; /, "").trim()
  return /^npm (test|t|run test|run-script test)$/.test(c) ? "npm test" : c
}

/** Whether a pass covers what `want` would run (DEV-14206 review 1): a pass of one test file, or of
 *  `npm test` where the project's tests are `npm test && npm run check`, doesn't. */
export const covers = (e: Evidence, want: Want) => testsKey(e.command) === testsKey(want.command) && (e.env.NO_COLOR || null) === (want.noColor || null)

/** Records a pass, and drops the repo's records that have expired. */
export function record(state: string, repo: string, e: Evidence, now = Date.now()) {
  if (!TREE.test(e.tree)) throw new Error(`not a tree: ${e.tree}`)
  mkdirSync(folder(state, repo), { recursive: true })
  const to = path(state, repo, e.tree)
  const tmp = `${to}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(e))
  renameSync(tmp, to)
  for (const name of readdirSync(folder(state, repo)).filter((n) => n.endsWith(".json"))) {
    const tree = name.slice(0, -5)
    if (tree !== e.tree) lookup(state, repo, tree, now)
  }
}

/** The pass recorded for this code, if there is one younger than MAX_AGE and, with `want`, it covers
 *  that (covers). An older one is deleted. */
export function lookup(state: string, repo: string, tree: string, now = Date.now(), want: Want | null = null): Evidence | null {
  if (!TREE.test(tree)) return null
  let e: Evidence
  try {
    e = JSON.parse(readFileSync(path(state, repo, tree), "utf8")) as Evidence
  } catch {
    return null
  }
  const at = Date.parse(e.at)
  if (e.tree !== tree || !Number.isFinite(at) || now - at > MAX_AGE || at - now > MAX_AGE) {
    forget(state, repo, tree)
    return null
  }
  return want && !covers(e, want) ? null : e
}

/** A failure on this code: any pass recorded for it no longer counts. */
export function forget(state: string, repo: string, tree: string) {
  if (TREE.test(tree)) rmSync(path(state, repo, tree), { force: true })
}

/** The pass recorded for the code in worktree `dir` as it is now that covers `want`, or null: none,
 *  or git can't say.
 *  A repo with no records isn't fingerprinted: only board-screen records any. */
export async function evidenceIn(state: string, dir: string, want: Want | null = null, now = Date.now()): Promise<Evidence | null> {
  try {
    const repo = await repoKey(dir)
    if (!readdirSync(folder(state, repo)).some((n) => n.endsWith(".json"))) return null
    return lookup(state, repo, await fingerprint(dir), now, want)
  } catch {
    return null
  }
}
