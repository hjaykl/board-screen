// Landings pushed after the fact (DEV-17906): a landing in a project with push=false labels its issue
// landed=<main> and landed.sha=<the commit it put there> without landed.pushed, and its Done card says
// `● main (not pushed)`. Jacob pushing main by hand, or a later push=true landing pushing all of main,
// pushes it too, so every EVERY the runner asks git whether origin's main (as git last knew it: a push
// moves it, no fetch is needed) contains each such commit, and labels the ones it does landed.pushed.
// A repo with no origin, or no such branch there, is left: its work is truly not pushed. Restart-safe:
// it only reads git and writes a label.

import { git } from "../git"
import type { Ctx } from "./context"
import {
  LANDED,
  LANDED_PUSHED,
  LANDED_SHA,
} from "../labels"

/** How often it looks. */
export const EVERY = 5 * 60_000

/** Labels landed.pushed on each Done issue whose landed commit origin's main now has. At the first
 *  look, then every EVERY. One a repo's git can't answer for is left for the next. */
export async function pushedSince(c: Ctx, now = Date.now()) {
  if ((c.pushedNext ?? 0) > now) return
  c.pushedNext = now + EVERY
  const known = new Map<string, boolean>() // <repo>\0<main>: whether origin has that branch
  for (const issue of c.store.issues()) {
    if (issue.status !== "done" || !issue.landed || issue.landed.pushed) continue
    const sha = c.store.labelOf(issue.id, LANDED_SHA)
    const main = c.store.labelOf(issue.id, LANDED)
    if (!sha || !main) continue
    const repo = c.repoOf(issue)
    const ref = `refs/remotes/origin/${main}`
    const k = `${repo}\0${main}`
    if (!known.has(k)) known.set(k, await git(repo, ["rev-parse", "--verify", "--quiet", ref]).then(() => true, () => false))
    if (!known.get(k)) continue
    const has = await git(repo, ["merge-base", "--is-ancestor", sha, ref]).then(() => true, () => false)
    if (!has) continue
    await c.label(issue.id, { [LANDED_PUSHED]: "yes" }).catch((err) => c.fail(`couldn't note that ${issue.key}'s landing is pushed: ${(err as Error).message}`))
    c.log(`${issue.key}'s landing is on origin's ${main} now`)
  }
}
