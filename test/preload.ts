// Loaded before every test file (bunfig.toml): nothing a test does reaches Jacob's own state, config,
// history, worktrees, runner session, board or Rex (DEV-1328). A test enqueued an `approve` into the
// real queue once and the live runner acted on it. Everything points into one temporary folder,
// removed when the tests end; a test that needs its own folder still sets its own. src/guard.ts makes
// a default path throw under test, in case a test unsets one of these.

import { afterAll } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "board-screen-tests-"))
afterAll(() => rmSync(root, { recursive: true, force: true })) // in a preload: once, after every file

Object.assign(process.env, {
  BOARD_CLAUDE_PROJECTS: join(root, "claude-projects"), // none: Claude Code's transcripts, read for what agents spent (src/spend.ts)
  BOARD_LINEAR_API: "http://127.0.0.1:9/graphql", // nothing listens: a Linear a test didn't fake never reaches Linear
  BOARD_LINEAR_KEY: "test", // the keychain's Linear key (src/linear.ts): never read under test
  BOARD_PI_SESSIONS: join(root, "pi-sessions"), // none: pi's sessions, likewise
  BOARD_REX_AGENTS: join(root, "rex-agents"), // none: the dotfiles' agents library (src/dotfiles.ts)
  BOARD_RUNNER_SESSION: "board-screen-tests", // no such Rex session
  BOARD_SCREEN_CONFIG: join(root, "config.json"), // none: a test that needs one writes its own
  BOARD_SCREEN_HISTORY: join(root, "history.json"),
  BOARD_SCREEN_STATE: join(root, "state"),
  BOARD_SCREEN_VIEWS: join(root, "views.json"), // which board views show sub-issues flat and the last view (src/ui/view-prefs.ts): no test writes it but through its own ViewPrefs
  BOARD_SERVER_DIR: join(root, "board"), // a local board's folder (src/setup.ts)
  BOARD_TOKEN: "test",
  BOARD_TURBO_CACHE: join(root, "turbo"), // bin/cached's shared cache (DEV-14204), should a test run npm test
  BOARD_URL: "http://127.0.0.1:9/api/board", // nothing listens: a test's store never reaches the board
  CLAUDE_CONFIG_DIR: join(root, "claude"), // none: Claude Code's settings, read for their deny rules (src/hook-main.ts)
  VB_SETTINGS: join(root, "vb/settings"), // none: bin/issue and bin/board-screen find no board of Jacob's (DEV-334); bin/board-setup's and the local board's settings (src/server/settings.ts)
  WT_ROOT: join(root, "worktrees"),
  XDG_STATE_HOME: join(root, "xdg-state"),
})

// Rex, Hunk and gh are faked by the tests that use them (gh: a GitHub over a fake GhRun, src/github.ts);
// a call that slips through fails, loudly.
const bin = join(root, "bin")
mkdirSync(bin)
for (const cmd of ["rex", "hunk-open", "gh"]) {
  writeFileSync(join(bin, cmd), `#!/bin/sh\necho "${cmd} isn't reachable from tests (test/preload.ts)" >&2\nexit 1\n`)
  chmodSync(join(bin, cmd), 0o755)
}

// git only ever reaches a test's own temporary repos (DEV-10480). Tests run under `git rebase -x` in a
// linked worktree inherited GIT_DIR, the worktree's own: every test's git went to the real repo, its
// `git init` of a temporary folder made the real one bare, and its commits moved main. So the tests
// don't start with a variable that says which repo git works on (Bun.spawn would hand a child the
// environment the process started with, whatever this file changes), and a git shim refuses any
// command whose repo isn't under the temporary folder, before running it, and any GIT_DIR or
// --git-dir a test sets. init and clone are let through: they make a repo where they're told.
const located = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"].filter((k) => process.env[k] !== undefined)
if (located.length) throw new Error(`test/preload.ts: ${located.join(", ")} would point the tests' git at a real repo (set by git rebase -x or a hook): run them without, e.g. \`env -u ${located.join(" -u ")} npm test\``)
for (const k of ["GIT_PREFIX", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"]) delete process.env[k]
// No test run inside a test run (DEV-14206): every process a test starts inherits this, and a `bun
// test` under one refuses to start. test/turbo.test.ts's dry runs once became real suite runs in its
// copies of the repo (bin/cached's fallback without turbo), each starting the next, orphaned by the
// test's timeout, until the machine ran out of processes. Checked after GIT_DIR, which guard.test.ts
// checks under a run of its own. Not named BOARD_*, which withoutBoard strips from git's, hooks' and
// a landing's environment: the marker must reach every process a test starts.
if (process.env.TESTS_RUNNING_BOARD_SCREEN) throw new Error("test/preload.ts: a test run started inside another test run (TESTS_RUNNING_BOARD_SCREEN is set): a test must never run the suite")
process.env.TESTS_RUNNING_BOARD_SCREEN = "1"
const git = Bun.which("git")
if (!git) throw new Error("test/preload.ts: no git on PATH")
const tmp = realpathSync(tmpdir())
writeFileSync(
  join(bin, "git"),
  `#!/bin/sh
# test/preload.ts: git, but only on a repo under ${tmp}.
real='${git}'
if [ -n "$GIT_DIR$GIT_WORK_TREE" ]; then echo "git: GIT_DIR/GIT_WORK_TREE aren't allowed in tests (test/preload.ts)" >&2; exit 1; fi
dir=.
sub=
n=$#
i=0
while [ $i -lt $n ]; do
  a=$1; shift; i=$((i + 1)); set -- "$@" "$a"
  case "$a" in
    -C) b=$1; shift; i=$((i + 1)); set -- "$@" "$b"; case "$b" in /*) dir=$b ;; *) dir=$dir/$b ;; esac ;;
    -c|--exec-path|--namespace) b=$1; shift; i=$((i + 1)); set -- "$@" "$b" ;;
    --git-dir=*|--work-tree=*|--git-dir|--work-tree) echo "git: --git-dir/--work-tree aren't allowed in tests (test/preload.ts)" >&2; exit 1 ;;
    -*) ;;
    *) sub=$a; break ;;
  esac
done
while [ $i -lt $n ]; do a=$1; shift; i=$((i + 1)); set -- "$@" "$a"; done
case "$sub" in init|clone) exec "$real" "$@" ;; esac # they make a repo where they're told
repo=$(cd "$dir" 2>/dev/null && "$real" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
if [ -n "$repo" ]; then
  repo=$(cd "$repo" && pwd -P)
  case "$repo" in
    '${tmp}'/*) ;;
    *) echo "git: a test's git reached $repo, outside ${tmp} (test/preload.ts): $*" >&2; exit 1 ;;
  esac
fi
exec "$real" "$@"
`,
)
chmodSync(join(bin, "git"), 0o755)
process.env.PATH = `${bin}:${process.env.PATH}`
// Bun.spawn's default environment is the one the process started with, not process.env: without
// this, a test's Bun.spawn skipped the shims above, and the overrides at the top.
const { spawn, spawnSync } = Bun
type Spawn = (cmd: unknown, opts?: object) => unknown
const withEnv = (f: Spawn): Spawn => (cmd, opts) => (Array.isArray(cmd) ? f(cmd, { env: process.env, ...opts }) : f({ env: process.env, ...(cmd as object) }))
Object.assign(Bun, { spawn: withEnv(spawn as Spawn), spawnSync: withEnv(spawnSync as Spawn) })
process.env.REX_BIN = join(bin, "rex")
