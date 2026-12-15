// GitHub's start check (DEV-12611), as the dotfiles' (DEV-10490): before the runner opens a PR for a
// project with pull requests on, gh must be logged in to that repo's host. It looks once per repo and
// once per host, as soon as an open issue of such a project names the repo (so a project turned on
// later is looked at then, not at the next restart), and says what's missing in its tab and in its
// heartbeat (`github`), which the screen's top line shows. Not as its error: a trial fails a new
// version on any, and a login isn't the new version's fault. `gr` restarts the runner, which looks again.
//
// What it finds is kept in memory only (Ctx.ghRepos, ghHosts): a restart looks again, which is the point.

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

/** Looks at the repos and hosts not looked at yet, in the background: a look doesn't wait for git or
 *  gh. What each finds is said once, in the runner's tab. */
export function checkGitHub(c: Ctx) {
  for (const [folder, name] of prRepos(c)) {
    if (c.ghRepos.has(folder) || c.ghChecking.has(folder)) continue
    c.ghChecking.add(folder)
    void git(folder, ["remote", "get-url", "origin"])
      .then(parseRemote, () => null)
      .then((repo) => {
        if (!repo) c.warn(`GitHub: ${noRepo(name)}`)
        c.ghRepos.set(folder, repo ?? noRepo(name))
      })
      .finally(() => c.ghChecking.delete(folder))
  }
  for (const repo of c.ghRepos.values()) {
    if (typeof repo === "string" || c.ghHosts.has(repo.host) || c.ghChecking.has(repo.host)) continue
    const host = repo.host
    c.ghChecking.add(host)
    void c.deps.github
      .authStatus(host)
      .catch((err: Error) => `couldn't ask gh about ${host}: ${err.message}`)
      .then((missing) => {
        if (missing) c.warn(`GitHub: ${missing}`)
        c.ghHosts.set(host, missing)
      })
      .finally(() => c.ghChecking.delete(host))
  }
}

const noRepo = (name: string) => `${name} has no GitHub origin, so no pull requests`

/** What the heartbeat's `github` says: what the start check found missing, then the hosts gh is
 *  backed off from (an SSO 403, a rate limit). */
export const githubProblems = (c: Ctx): string[] => [
  ...new Set([...[...c.ghRepos.values()].filter((r): r is string => typeof r === "string"), ...[...c.ghHosts.values()].filter((m): m is string => !!m), ...c.deps.github.problems()]),
]
