// GitHub's start check (DEV-12611), as the dotfiles' (DEV-10490): before the runner opens a PR for a
// project with pull requests on, gh must be logged in to that repo's host. It looks once per repo and
// once per host, as soon as an open issue of such a project names the repo (so a project turned on
// later is looked at then, not at the next restart), and says what's missing in its tab and in its
// heartbeat (`github`), which the screen's top line shows, while such an issue still names it. Not as its error: a trial fails a new
// version on any, and a login isn't the new version's fault. What's missing is looked at again every
// few minutes, so a login made meanwhile clears the line by itself; a host gh couldn't reach (the
// network down at start, or gh killed by its timeout) isn't called logged out, and is asked again 30 s later.
//
// What it finds is kept in memory only (Ctx.ghRepos, ghHosts): a restart looks again.

import { git } from "../git"
import {
  parseRemote,
  type Repo,
} from "../github"
import { repoProblem } from "../config"
import type { Issue } from "../model"
import type { Ctx } from "./context"

/** Whether the issue's project sends approved work to a pull request (its `prs=on` setting). */
const prsOn = (c: Ctx, issue: Issue) => c.stagesFor(issue).prs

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
  const repos = prRepos(c)
  for (const [folder, name] of repos) {
    const had = c.ghRepos.get(folder)
    if ((had && had.again > now) || c.ghChecking.has(folder)) continue
    c.ghChecking.add(folder)
    void originRepo(folder)
      .then((repo) => {
        const found = repo ?? noRepo(name)
        if (!repo && had?.found !== found) c.warn(`GitHub: ${found}`)
        c.ghRepos.set(folder, { found, again: repo ? Infinity : Date.now() + GH_AGAIN.missing })
      })
      .finally(() => c.ghChecking.delete(folder))
  }
  for (const host of hostsOf(c, repos)) {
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

/** The GitHub repo of a repo folder's origin: its URL as git uses it, else as configured (one an
 *  insteadOf rewrites into an alias or a path, DEV-12682). Null when neither names one. */
export async function originRepo(folder: string): Promise<Repo | null> {
  const used = await git(folder, ["remote", "get-url", "origin"]).catch(() => "")
  return parseRemote(used) ?? parseRemote(await git(folder, ["config", "--get", "remote.origin.url"]).catch(() => ""))
}

const noRepo = (name: string) => `${name} has no GitHub origin, so no pull requests`

/** The hosts of the repos in `repos` whose origin is known. */
function hostsOf(c: Ctx, repos: Map<string, string>): Set<string> {
  const out = new Set<string>()
  for (const folder of repos.keys()) {
    const found = c.ghRepos.get(folder)?.found
    if (found && typeof found !== "string") out.add(found.host)
  }
  return out
}

/** What the heartbeat's `github` says, for the repos and hosts that still matter (an open issue of a
 *  project with pull requests on names them; one done, or a project turned off, drops out at once):
 *  what the start check found missing, then the orgs and hosts gh is backed off from (an SSO 403, a
 *  rate limit), which nothing would call again to clear once their repo stops mattering. */
export function githubProblems(c: Ctx): string[] {
  const found = [...prRepos(c).keys()].map((folder) => c.ghRepos.get(folder)?.found).filter((f) => f !== undefined)
  const missing = found.filter((f): f is string => typeof f === "string")
  const repos = found.filter((f): f is Repo => typeof f !== "string")
  const hosts = [...new Set(repos.map((r) => r.host))].map((host) => c.ghHosts.get(host)?.found).filter((m): m is string => !!m)
  return [...new Set([...missing, ...hosts, ...c.deps.github.problems(repos)])]
}
