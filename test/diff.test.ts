// DEV-11046: what the screen's `gd` (Actions.openDiff) says for each way Hunk can fail to show, and
// what hunk-open is given. Rex comes in as HunkDeps and hunk-open is a script of the test's own, so
// nothing reaches Rex or the dotfiles' hunk-open.

import {
  expect,
  test,
} from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Actions,
  type HunkDeps,
} from "../src/actions"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

/** A repo on main with `issue-15` (one changed file) and `empty` (no changes) off it. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "diff-repo-"))
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, env })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  git("branch", "empty")
  git("checkout", "-q", "-b", "issue-15")
  writeFileSync(join(dir, "work.txt"), "the work\n")
  git("add", "work.txt")
  git("commit", "-q", "-m", "the work")
  git("checkout", "-q", "main")
  return dir
}

/** A hunk-open that writes what it was given to `log` (its environment's REX_SESSION and HUNK_AGENT,
 *  its args), prints `stdout`, and exits with `code` after printing `stderr`. Mentions HUNK_AGENT,
 *  as the dotfiles' current one does. */
function hunkOpen(o: { stdout?: string; stderr?: string; code?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hunk-open-"))
  const log = join(dir, "log")
  const cmd = join(dir, "hunk-open")
  writeFileSync(join(dir, "stdout"), o.stdout ?? "")
  writeFileSync(join(dir, "stderr"), o.stderr ?? "")
  writeFileSync(
    cmd,
    `#!/bin/sh
# HUNK_AGENT
printf '%s|%s|%s\\n' "$REX_SESSION" "\${HUNK_AGENT:-}" "$*" > '${log}'
cat '${dir}/stdout'
cat '${dir}/stderr' >&2
exit ${o.code ?? 0}
`,
  )
  chmodSync(cmd, 0o755)
  return { cmd, ran: () => (existsSync(log) ? readFileSync(log, "utf8").trim() : null) }
}

function world(o: { session?: string | null; tab?: boolean | "unknown"; branch?: string; labels?: Labels; hunk?: ReturnType<typeof hunkOpen> } = {}) {
  const store = new FakeStore([task("15", { status: "review", branch: o.branch ?? "issue-15", ...o.labels })])
  const watcher = new Watcher(store)
  const hunk = o.hunk ?? hunkOpen()
  const asked: string[] = []
  const deps: HunkDeps = {
    mySession: async () => (o.session === undefined ? "session:s1" : o.session),
    hasTab: async (session, label) => {
      asked.push(`${session} ${label}`)
      if (o.tab === "unknown") throw new Error("rex is down")
      return o.tab ?? true
    },
    hunkOpen: hunk.cmd,
  }
  const actions = new Actions(store, watcher, deps)
  return { watcher, hunk, asked, open: () => actions.openDiff(store.issue("15"), repo()) }
}

test("hunk-open gets the screen's Rex session, the range, and the agent its notes go to", async () => {
  const w = world({ labels: { "rex.block": "block:w" } })
  w.watcher.see([{ block_id: "block:w", session_id: "s1", state: "idle", since: new Date().toISOString(), agent: "claude" }])
  await w.open()
  expect(w.hunk.ran()).toBe("session:s1|block:w|diff main...issue-15")
  expect(w.asked).toEqual(["session:s1 hunk"])
  expect(w.watcher.error).toBeNull()
})

test("with the agent not running, Hunk opens and the screen says where the notes go", async () => {
  const w = world({ labels: { "rex.block": "block:gone" } })
  await w.open()
  expect(w.hunk.ran()).toBe("session:s1||diff main...issue-15")
  expect(w.watcher.error).toBe("DEV-15's agent isn't running, so Hunk sends your notes to this session's listener, not to it")
})

test("without a Rex session for the screen, hunk-open isn't run", async () => {
  const w = world({ session: null })
  await w.open()
  expect(w.hunk.ran()).toBeNull()
  expect(w.watcher.error).toBe("couldn't open Hunk: no Rex session for this screen")
})

// DEV-10181: hunk-open without a session ran hunk inline, into our pipe, and exited 0: nothing shown.
test("hunk-open that runs Hunk here, printing the diff, is said, not taken as open", async () => {
  const w = world({ hunk: hunkOpen({ stdout: "diff --git a/work.txt b/work.txt" }) })
  await w.open()
  expect(w.watcher.error).toBe("couldn't open Hunk: hunk-open ran it here instead of in a tab")
})

test("a clean exit with no hunk tab after it says Hunk closed straight away", async () => {
  const w = world({ tab: false })
  await w.open()
  expect(w.hunk.ran()).not.toBeNull()
  expect(w.watcher.error).toBe("Hunk closed straight away: its tab in this screen's session is gone")
})

test("when Rex can't say whether the tab is there, the clean exit is trusted", async () => {
  const w = world({ tab: "unknown", labels: { "rex.block": "block:w" } })
  w.watcher.see([{ block_id: "block:w", session_id: "s1", state: "idle", since: new Date().toISOString(), agent: "claude" }])
  await w.open()
  expect(w.watcher.error).toBeNull()
})

test("hunk-open failing says its last line", async () => {
  const w = world({ hunk: hunkOpen({ stderr: "first\nhunk-open: couldn't open a window", code: 1 }) })
  await w.open()
  expect(w.watcher.error).toBe("couldn't open Hunk: hunk-open: couldn't open a window")
})

// Hunk exits at once on an empty diff, and its tab with it: said as it is, before hunk-open runs.
test("a branch with no changes says there's nothing to show, without opening Hunk", async () => {
  const w = world({ branch: "empty" })
  await w.open()
  expect(w.hunk.ran()).toBeNull()
  expect(w.watcher.error).toBe("nothing to show: empty has no changes since main")
})

test("a branch git can't compare is said, without opening Hunk", async () => {
  const w = world({ branch: "nowhere" })
  await w.open()
  expect(w.hunk.ran()).toBeNull()
  expect(w.watcher.error).toBe("couldn't diff DEV-15: git can't compare nowhere with main")
})
