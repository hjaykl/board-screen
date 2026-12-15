// Running git, for the modules that read or change a repo (src/worktrees.ts, src/checkout.ts,
// src/watch.ts). src/land.ts has its own runner, since a landing needs the exit code and both streams.
// Both run git without the runner's BOARD_* (`withoutBoard`): git runs the repo's hooks with its
// environment, and a repo whose core.hooksPath is a committed folder (husky's .husky/) takes them
// from the branch (DEV-11013, the leak DEV-10156 closed for .board/worktree-setup).

import { execFile } from "node:child_process"
import { withoutBoard } from "./hooks"

/** `git <args>` in `cwd`: its output, trimmed. Throws `git <command>: <the last line of what it
 *  said>` when it fails or runs past `timeout`. `env` is added to git's environment. */
export function git(cwd: string, args: string[], timeout = 60000, env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout, maxBuffer: 8 << 20, env: { ...withoutBoard(process.env), ...env } }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]}: ${(stderr || err.message).trim().split("\n").pop()}`))
      else resolve(stdout.trim())
    })
  })
}
