// An issue's worktree for whoever works in it (DEV-10480, out of src/runner.ts): an agent starting,
// a reviewer, a resurrected agent, a follow-up. Made if need be, and set up by the repo's hook.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { runHook } from "../hooks"
import type { Issue } from "../model"
import { setupFailedText } from "../notes"
import { stateDir } from "../requests"
import { whyOf } from "../writes"
import * as worktrees from "../worktrees"
import { waitsForYou, type Ctx } from "./context"
import { AUTHOR, KIND, KINDS } from "../labels"

/** The issue's worktree (null when `repo` isn't a git checkout), made if need be. A new one is set
 *  up first by the repo's "worktree created" hook (src/hooks.ts), so what works in it finds its
 *  packages; so is one whose setup didn't finish (it failed, or the runner stopped mid-way). When
 *  the setup fails the issue's thread says so, with its log's end, it's Jacob's, and this throws:
 *  `who` doesn't start. */
export async function checkout(c: Ctx, issue: Issue, repo: string, branch: string, base: string | null, who: string): Promise<worktrees.Worktree | null> {
  const wt = await worktrees.ensure(repo, branch, base, c.worktreeRoot)
  if (!wt) return null
  const main = await worktrees.mainCheckout(repo)
  const log = join(c.stateDir ?? stateDir(), "worktrees", basename(main), `${worktrees.slug(branch)}.log`)
  const unfinished = log.replace(/\.log$/, ".unfinished")
  if (!wt.created && !existsSync(unfinished)) return wt
  mkdirSync(join(log, ".."), { recursive: true })
  writeFileSync(unfinished, "")
  const configured = c.config.hooks?.[repo] ?? c.config.hooks?.[main]
  const r = await runHook("worktree created", { cwd: wt.path, repo: main, env: { BOARD_BRANCH: branch }, configured, log })
  if (r && r.code !== 0) {
    await c.note(issue, setupFailedText(who, r), { [AUTHOR]: "runner", [KIND]: KINDS.setupFailed })
    await c.label(issue.id, waitsForYou()).catch((err) => c.fail(`couldn't mark ${issue.key} as waiting for you: ${whyOf(err)}`))
    throw new Error(`its worktree's setup (${r.source}) failed with exit ${r.code}; see ${log}`)
  }
  rmSync(unfinished)
  if (r) c.log(`set up ${issue.key}'s worktree (${r.source})`)
  return wt
}
