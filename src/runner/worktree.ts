// An issue's worktree for whoever works in it (DEV-10480, out of src/runner.ts): an agent starting,
// a reviewer, a resurrected agent, a follow-up. Made if need be, and set up by the repo's hook.

import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import {
  basename,
  join,
} from "node:path"
import { runHook } from "../hooks"
import {
  branchName,
  type Issue,
  issueBranch,
} from "../model"
import { setupFailedText } from "../notes"
import { stateDir } from "../requests"
import { whyOf } from "../writes"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  waitsForYou,
} from "./context"
import {
  AUTHOR,
  BRANCH,
  KIND,
  KINDS,
  LINEAR,
  LINEAR_BRANCH,
} from "../labels"

/** A new worktree's setup that failed: `output` is its log (DEV-18131: its last line is why). */
export class SetupFailed extends Error {
  constructor(message: string, readonly output: string, readonly code: number) {
    super(message)
  }
}

/** The issue's worktree (null when `repo` isn't a git checkout), made if need be. With pull requests
 *  on, a new one starts from the remote's main (origin/main), fetched first unless it starts from
 *  `base` (a sub-issue's parent's branch, when that exists), so it starts from, and is compared
 *  with, what the team has now (DEV-12755). A new one is set up first by the repo's "worktree created" hook (src/hooks.ts), so
 *  what works in it finds its packages; so is one whose setup didn't finish (it failed, or the runner stopped mid-way). When
 *  the setup fails the issue's thread says so, with its log's end, it's Jacob's, and this throws:
 *  `who` doesn't start. With `again` (a start about to be tried once more, DEV-18131) it only throws. */
export async function checkout(c: Ctx, issue: Issue, repo: string, branch: string, base: string | null, who: string, again = false): Promise<worktrees.Worktree | null> {
  const remote = c.stagesFor(issue).prs
  if (remote && !(base && (await worktrees.hasBranch(repo, base)))) await fetched(c, repo)
  const wt = await worktrees.ensure(repo, branch, base, c.worktreeRoot, remote)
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
    if (!again) {
      await c.note(issue, setupFailedText(who, r), { [AUTHOR]: "runner", [KIND]: KINDS.setupFailed })
      await c.label(issue.id, waitsForYou()).catch((err) => c.fail(`couldn't mark ${issue.key} as waiting for you: ${whyOf(err)}`))
    }
    throw new SetupFailed(`its worktree's setup (${r.source}) failed with exit ${r.code}; see ${log}`, r.output, r.code)
  }
  rmSync(unfinished)
  if (r) c.log(`set up ${issue.key}'s worktree (${r.source})`)
  return wt
}

/** Fetches origin in `repo`, for a project with pull requests on (DEV-12755). One that fails
 *  (offline) is said once, until a fetch there works again, and what was fetched last is compared
 *  with: never local main. */
export async function fetched(c: Ctx, repo: string) {
  try {
    await worktrees.fetchOrigin(repo)
    c.unfetched.delete(repo)
  } catch (err) {
    if (c.unfetched.has(repo)) return
    c.unfetched.add(repo)
    c.fail(`couldn't fetch origin in ${repo}, so its issues are compared with origin/main as last fetched: ${whyOf(err)}`)
  }
}

/** The branch a new agent on the issue works on (DEV-12673): its `branch` label when it has one, so
 *  a branch is named once and renaming the issue doesn't rename it; else named by its project's rule
 *  (branchName: issue-<n> with pull requests off; with them on, Linear's suggested name when it was
 *  imported from Linear, else a slug of its title; a sub-issue by
 *  its own project's or its parent's) and labelled before anything is made on it, so a runner
 *  stopped between the two doesn't find its own branch taken and name it again with -2. Another
 *  issue's label counts as taken, as a branch does: several agents start in one look, and two titles
 *  can share their first 40 characters before either branch exists. So the names in a repo are
 *  chosen one at a time, each labelled (shown in the store at once) before the next is chosen.
 *  When `repo` isn't a git checkout there's no branch to name: issue-<n>, unlabelled, as checkout()
 *  makes none. */
export function branchFor(c: Ctx, issue: Issue, repo: string): Promise<string> {
  const job = (c.naming.get(repo) ?? Promise.resolve()).catch(() => {}).then(() => nameBranch(c, issue, repo))
  c.naming.set(repo, job)
  return job
}

async function nameBranch(c: Ctx, issue: Issue, repo: string): Promise<string> {
  const have = c.store.labelOf(issue.id, BRANCH)
  if (have) return have
  const prs = c.stagesFor(issue).prs
  // With pull requests off the name is issue-<n> whatever is taken: no need to ask the remote.
  const taken = await worktrees.branches(repo, prs)
  if (!taken) return issueBranch(issue.id)
  for (const other of c.store.issues()) {
    const b = other.id === issue.id ? null : c.store.labelOf(other.id, BRANCH)
    if (b) taken.add(b)
  }
  const name = branchName({ id: issue.id, title: issue.title, prs, linear: c.store.labelOf(issue.id, LINEAR), linearBranch: c.store.labelOf(issue.id, LINEAR_BRANCH), prefix: c.config.branchPrefix, keys: c.store.teams.map((t) => t.key) }, (n) => taken.has(n))
  await c.label(issue.id, { [BRANCH]: name })
  return name
}
