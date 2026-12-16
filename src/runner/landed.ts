// The repo's "landed" hook after a landing (DEV-14321, src/hooks.ts): the fast-forward updates the
// main checkout's files but nothing they drive, so a landing that changed package-lock.json left the
// main checkout's node_modules behind it. Then every new worktree, whose setup links that
// node_modules only when it has what the lockfile asks for, ran a full `npm ci` instead, until
// someone ran npm test there. The hook runs in that checkout, in the repo's landing queue, so the
// next landing's tests (in a worktree that may link this node_modules) don't run while it installs.
// The runner's own checkouts are kept off it first (ownRunnerPackages in src/checkout.ts): their
// packages are the known-good version's, and a reinstall here mustn't change them.

import {
  basename,
  join,
} from "node:path"
import { ownRunnerPackages } from "../checkout"
import {
  findHook,
  runHook,
} from "../hooks"
import type { Landed } from "../land"
import { stateDir } from "../requests"
import { mainCheckout } from "../worktrees"
import type { Ctx } from "./context"

/** Runs the repo's landed hook in the checkout `r` fast-forwarded, when it moved one and the repo has
 *  the hook. One that fails is said (the heartbeat), with its log; the issue has landed whatever it
 *  does, so nothing else follows from it. */
export async function landedHook(c: Ctx, repo: string, r: Landed): Promise<void> {
  if (!r.checkout || r.already) return
  try {
    const main = await mainCheckout(repo)
    const configured = c.config.hooks?.[repo] ?? c.config.hooks?.[main]
    if (!findHook("landed", r.checkout, configured)) return
    const dir = c.stateDir ?? stateDir()
    const log = join(dir, "landed", `${basename(main)}.log`)
    const env = { BOARD_BRANCH: r.base, BOARD_FROM: r.was, BOARD_TO: r.to }
    // The runner's own checkouts never run on what this installs: a link of theirs to it is made a
    // copy first (DEV-14321). One that can't be copied stops the hook, which waits for the next landing.
    for (const slot of ownRunnerPackages(dir, r.checkout)) c.log(`gave ${slot} its own node_modules, before ${basename(main)}'s landed hook`)
    const run = await runHook("landed", { cwd: r.checkout, repo: main, env, configured, log })
    if (!run) return
    if (run.code !== 0) return c.fail(`${basename(main)}'s landed hook (${run.source}) failed in ${r.checkout} with exit ${run.code}; see ${log}`)
    c.log(`ran ${basename(main)}'s landed hook (${run.source})`)
  } catch (err) {
    c.fail(`couldn't run ${basename(repo)}'s landed hook: ${(err as Error).message}`)
  }
}
