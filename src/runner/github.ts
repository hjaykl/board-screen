// GitHub's start check (DEV-12611), as the dotfiles' (DEV-10490): before the runner opens a PR for a
// project with pull requests on, gh must be logged in to that repo's host. It looks once per repo and
// once per host, as soon as an open issue of such a project names the repo (so a project turned on
// later is looked at then, not at the next restart), and says what's missing in its tab and in its
// heartbeat (`github`), which the screen's top line shows. Not as its error: a trial fails a new
// version on any, and a login isn't the new version's fault. What's missing is looked at again every
// few minutes, so a login made meanwhile clears the line by itself; a host gh couldn't reach (the
// network down at start) isn't called logged out, and is asked again 30 s later.
//
// What it finds is kept in memory only (Ctx.ghRepos, ghHosts): a restart looks again.

import { git } from "../git"
import { parseRemote } from "../github"
import { repoProblem } from "../config"
import type { Issue } from "../model"
import type { Ctx } from "./context"

/** Whether the issue's project sends approved work to a pull request. Today that's the team stage
 *  (`review.team`); DEV-12608 renames it `prs=on`, and this follows. */
const prsOn = (c: Ctx, issue: Issue) => c.stagesFor(issue).team

/** The repo folders of open issues in projects with pull requests on, by folder: the repo's name. */
function prRepos(c: Ctx): Map<string, string> {
  const out = new Map<string, string>()
  for (const issue of c.store.issues()) {
    if (issue.status === "done" || issue.status === "canceled" || !prsOn(c, issue)) continue
    const name = c.repoName(issue)
    if (name && repoProblem(c.config, name)) continue // its start is refused and said already (DEV-9967)
    out.set(c.repoOf(issue), name ?? c.repoOf(issue))
  }
  return out
}

/** How soon it looks again at a repo or host whose check found something missing, so a login made
 *  meanwhile clears the top line by itself; and at a host gh couldn't reach (offline at start: nothing
 *  is known, as when Rex can't answer the dotfiles' check). */
export const GH_AGAIN = { missing: 5 * 60_000, unreachable: 30_000 } as const

/** Looks at the repos and hosts not looked at yet, or due again, in the background: a look doesn't
 *  wait for git or gh. What each finds is said in the runner's tab when it changes. */
export function checkGitHub(c: Ctx, now = Date.now()) {
  for (const [folder, name] of prRepos(c)) {
    const had = c.ghRepos.get(folder)
    if ((had && had.again > now) || c.ghChecking.has(folder)) continue
    c.ghChecking.add(folder)
    void git(folder, ["remote", "get-url", "origin"])
      .then(parseRemote, () => null)
      .then((repo) => {
        const found = repo ?? noRepo(name)
        if (!repo && had?.found !== found) c.warn(`GitHub: ${found}`)
        c.ghRepos.set(folder, { found, again: repo ? Infinity : Date.now() + GH_AGAIN.missing })
      })
      .finally(() => c.ghChecking.delete(folder))
  }
  for (const { found: repo } of c.ghRepos.values()) {
    if (typeof repo === "string") continue
    const host = repo.host
    const had = c.ghHosts.get(host)
    if ((had && had.again > now) || (c.ghAgain.get(host) ?? 0) > now || c.ghChecking.has(host)) continue
    c.ghChecking.add(host)
    void c.deps.github
      .authStatus(host)
      .then(
        (found) => {
          if (found && had?.found !== found) c.warn(`GitHub: ${found}`)
          if (!found && had?.found) c.log(`GitHub: gh is logged in to ${host} now`)
          c.ghHosts.set(host, { found, again: found ? Date.now() + GH_AGAIN.missing : Infinity })
          c.ghAgain.delete(host)
        },
        (err: Error) => {
          // Nothing is known: not said as missing (nor as the runner's error), asked again shortly.
          c.log(`couldn't check gh's login to ${host} yet: ${err.message}`)
          c.ghAgain.set(host, Date.now() + GH_AGAIN.unreachable)
        },
      )
      .finally(() => c.ghChecking.delete(host))
  }
}

const noRepo = (name: string) => `${name} has no GitHub origin, so no pull requests`

/** What the heartbeat's `github` says: what the start check found missing, then the orgs and hosts gh
 *  is backed off from (an SSO 403, a rate limit). */
export const githubProblems = (c: Ctx): string[] => [
  ...new Set([
    ...[...c.ghRepos.values()].map((r) => r.found).filter((r): r is string => typeof r === "string"),
    ...[...c.ghHosts.values()].map((h) => h.found).filter((m): m is string => !!m),
    ...c.deps.github.problems(),
  ]),
]
