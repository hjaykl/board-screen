// A repo's hooks (DEV-389): what a repo needs done at a point in an issue's life, which is the repo's
// business, not the screen's. The first is "worktree created": a new worktree gets its packages
// (bun install, npm ci, uv sync, an .env copied, or nothing) before its agent starts. The second is
// "landed" (DEV-14321): a landing has fast-forwarded the main checkout, which git updates but nothing
// else does, so what it installed is now behind its package files. It runs there, with BOARD_BRANCH
// (the main branch) and BOARD_FROM and BOARD_TO (main's head before and after) for a repo that only
// cares when some files changed. board-screen's runs its worktree-setup, so new worktrees link
// node_modules again instead of each running `npm ci`.
//
// A hook is a script in the repo, .board/<file> (committed, so it travels with the repo), run in the
// folder the event is about with BOARD_REPO (the repo's main checkout), BOARD_EVENT and the event's
// own variables set, and none of the runner's other BOARD_* (its board address and secret, its state
// folder): what runs there is the repo's, from the branch, and its dependencies' install scripts
// (DEV-10156). Failing that, a shell command on the repo's entry in the config (repos: { name:
// { path, <key> } }) for repos that can't carry the file. Neither: nothing runs. Its output goes to a
// log in the state folder. More events (ready, approved, done, merged: DEV-190) are more rows in
// HOOKS, run the same way.

import { spawn } from "node:child_process"
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs"
import {
  dirname,
  join,
} from "node:path"

export const HOOKS = {
  landed: { file: "landed", key: "landed" },
  "worktree created": { file: "worktree-setup", key: "worktreeSetup" },
} as const
export type Hook = keyof typeof HOOKS

/** A repo's hooks from its config entry, by config key (worktreeSetup: "npm ci"). */
export type RepoHooks = Partial<Record<(typeof HOOKS)[Hook]["key"], string>>

/** What runs for a hook: the repo's script (in `cwd`, the folder the event is about), else the
 *  config's command; null when neither. */
export function findHook(hook: Hook, cwd: string, configured: RepoHooks = {}): { cmd: string[]; source: string } | null {
  const { file, key } = HOOKS[hook]
  const script = join(cwd, ".board", file)
  if (existsSync(script)) return { cmd: executable(script) ? [script] : ["sh", script], source: `.board/${file}` }
  const command = configured[key]?.trim()
  return command ? { cmd: ["sh", "-c", command], source: `${key} in the config` } : null
}

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** `env` without any BOARD_* variable: the runner's board address and secret (BOARD_URL, BOARD_TOKEN,
 *  BOARD_CALLER) and the screen's own (BOARD_SCREEN_*, BOARD_RUNNER_*), which nothing the runner
 *  starts for a repo (its hooks, its tests) may see. */
export function withoutBoard(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  for (const k of Object.keys(out)) if (k.startsWith("BOARD_")) delete out[k]
  return out
}

export type HookRun = { source: string; code: number; log: string; output: string }

/** Runs a hook, if the repo has one, in `cwd` with `env` added to the runner's environment less its
 *  BOARD_* (`withoutBoard`), its output (both streams) to the
 *  file `log`. Null when there's nothing to run. `code` is non-zero when it failed or ran past
 *  `timeout` (then `output`, the log, says so at its end). */
export async function runHook(
  hook: Hook,
  o: {
    configured?: RepoHooks
    cwd: string
    env?: Record<string, string>
    log: string
    repo: string
    timeout?: number
  },
): Promise<HookRun | null> {
  const found = findHook(hook, o.cwd, o.configured)
  if (!found) return null
  mkdirSync(dirname(o.log), { recursive: true })
  const fd = openSync(o.log, "w")
  writeSync(fd, `# ${hook}: ${found.source}, in ${o.cwd} at ${new Date().toISOString()}\n`)
  const timeout = o.timeout ?? 10 * 60_000
  const code = await new Promise<number>((resolve) => {
    const child = spawn(found.cmd[0]!, found.cmd.slice(1), {
      cwd: o.cwd,
      env: { ...withoutBoard(process.env), ...o.env, BOARD_REPO: o.repo, BOARD_EVENT: hook },
      stdio: ["ignore", fd, fd],
    })
    let late = false
    const timer = setTimeout(() => {
      late = true
      child.kill("SIGTERM")
    }, timeout)
    child.on("error", (err) => {
      clearTimeout(timer)
      writeSync(fd, `\n${err.message}\n`)
      resolve(127)
    })
    child.on("close", (c) => {
      clearTimeout(timer)
      if (late) writeSync(fd, `\n(stopped after ${Math.round(timeout / 1000)}s)\n`)
      resolve(late ? 124 : (c ?? 1))
    })
  })
  closeSync(fd)
  return { source: found.source, code, log: o.log, output: readFileSync(o.log, "utf8") }
}
