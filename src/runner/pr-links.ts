// Pull requests linked to issues by their Linear key or branch, and what their merges do (DEV-12726;
// DEV-12564's proposal, section 3). The rule (which words link, and how) is src/pr-link.ts's; this does
// it. The poll (src/runner/pr-poll.ts) calls findPrs in the same job as its read of the repo, so two
// writes of an issue's PR lists never race.
//
// - Finding them: every 5 minutes per repo with pull requests on, every open PR (paged to the end) and
//   those merged since the last look (a day back on the first look after a start, so a PR opened and
//   merged while the runner was stopped is still seen), read for the Linear keys and branches of the
//   repo's open issues. A board key in a PR links nothing: only the issues' Linear keys are looked for.
// - Linking one: the event `◇ PR #21 by sam is linked (ENG-482)`, keyed pr:<issue>:<n>:linked, then
//   its number on the issue's pr list (it closes it) or pr.ref (it only refers to it). Nothing else
//   moves: the issue stays where it is. From then on the poll reads it by number, as it reads the
//   runner's own.
// - A closing PR merging: pr.merged. The issue is Done when the last PR that closes it merges
//   (Linear's rule), and only by itself when it is already its PR's (review=pr) or the PR is the
//   runner's own; otherwise Jacob is asked (pr.ask, a Needs-you row `PR #21 merged and closes ENG-482:
//   Done?`), since a stranger's PR finishing an issue an agent is still on would surprise him.
// - A linked PR closed without merging drops out of its list (the runner's own is the poll's: his).
//
// Restart safety: each event is keyed and posted before the label that records it, so a runner stopped
// between them posts it again harmlessly and then labels; the labels are what it compares with.

import type {
  Pr,
  Repo,
} from "../github"
import type { Issue } from "../model"
import {
  type MergedThen,
  prLinkLabels,
  prLinkText,
  prMergedLabels,
  prMergedText,
} from "../notes"
import {
  type Found,
  type Link,
  linksOf,
  type LinkTarget,
  PR_FIND,
  prList,
  prListLabel,
} from "../pr-link"
import { catchUpMain } from "../worktrees"
import type { Ctx } from "./context"
import { toDone } from "./landing"
import {
  BRANCH,
  type Label,
  LINEAR,
  PR,
  PR_ASK,
  PR_ASK_AT,
  PR_BRANCH,
  PR_MERGED,
  PR_PUSH,
  PR_REF,
  PR_STATE,
  PR_TEXT,
  REVIEW,
} from "../labels"

/** An issue's PRs, as its labels say: those that close it (pr: the runner's own first, when pr.state
 *  says it has one), those that only refer to it (pr.ref), and those of either that merged. */
export type Prs = {
  closing: number[]
  merged: number[]
  own: number | null
  ownState: string | null
  refs: number[]
}

export function prsOf(c: Ctx, id: string): Prs {
  const closing = prList(c.store.labelOf(id, PR))
  const ownState = c.store.labelOf(id, PR_STATE)
  const own = ownState ? (closing[0] ?? null) : null
  const merged = prList(c.store.labelOf(id, PR_MERGED))
  // The runner's own, merged, counts as merged whether or not pr.merged says so (DEV-12691 wrote only pr.state).
  if (own !== null && ownState === "merged" && !merged.includes(own)) merged.push(own)
  return { closing, refs: prList(c.store.labelOf(id, PR_REF)), merged, own, ownState }
}

/** The PRs the poll reads for an issue: its own until it merges (closed too, since it may reopen),
 *  and each linked one until it merges. */
export function toRead(p: Prs): number[] {
  const out = p.own !== null && p.ownState !== "merged" ? [p.own] : []
  for (const n of [...p.closing, ...p.refs]) if (n !== p.own && !p.merged.includes(n) && !out.includes(n)) out.push(n)
  return out
}

/** Whether an issue is its PR's, so a PR's merge may finish it by itself: In Review at review=pr,
 *  with its own PR open or merged. Not while its own is being opened (review=pr from the description's
 *  turn on, before any PR: its approved work isn't pushed yet), nor once its own closed unmerged (his,
 *  a Needs-you row): then a linked PR's merge asks him. */
function atPr(c: Ctx, issue: Issue): boolean {
  const l = (k: Parameters<typeof c.store.labelOf>[1]) => c.store.labelOf(issue.id, k)
  const own = l(PR_STATE)
  if (issue.status !== "review" || l(REVIEW) !== "pr" || l(PR_TEXT) !== null || l(PR_PUSH) !== null || c.prAsking.has(issue.id)) return false
  return own === "draft" || own === "ready" || own === "merged"
}

/** The PRs that close the issue and haven't merged: what its Done waits for. Its own, closed without
 *  merging, isn't one (a teammate's PR may have replaced it): his row says it's closed. */
export const pending = (p: Prs) => p.closing.filter((n) => !p.merged.includes(n) && !(n === p.own && p.ownState === "closed"))

/** Whether an issue can take a link now: open, and not being landed or opened. */
const open = (c: Ctx, issue: Issue) => issue.status !== "done" && issue.status !== "canceled" && !issue.merging && !c.merging.has(issue.id)

/** The repos to look in for PRs to link, by folder, with each one's issues that could be named. */
export function findable(c: Ctx): Map<string, { gh: Repo; targets: LinkTarget[] }> {
  const out = new Map<string, { gh: Repo; targets: LinkTarget[] }>()
  for (const issue of c.store.issues()) {
    if (!open(c, issue) || !c.stagesFor(issue).prs) continue
    const target = { id: issue.id, linear: c.store.labelOf(issue.id, LINEAR), branch: c.store.labelOf(issue.id, BRANCH) }
    if (!target.linear && !target.branch) continue
    const folder = c.repoOf(issue)
    const found = c.ghRepos.get(folder)?.found
    if (!found || typeof found === "string") continue
    const had = out.get(folder)
    if (had) had.targets.push(target)
    else out.set(folder, { gh: found, targets: [target] })
  }
  return out
}

/** Looks for PRs to link in one repo: every open one, and those merged since the last look. Throws
 *  what gh threw (the poll says it once). `now`: the look's time, for tests. */
export async function findPrs(c: Ctx, folder: string, gh: Repo, targets: LinkTarget[], now: number) {
  c.prFindNext.set(folder, now + PR_FIND.every) // whatever happens below, not again before then
  const since = c.prSince.get(folder) ?? new Date(now - PR_FIND.back).toISOString()
  const prs = [...(await c.deps.github.openPrs(gh)), ...(await c.deps.github.mergedSince(gh, since))]
  // A minute's overlap: GitHub's clock and ours needn't agree, and a PR seen twice links once.
  c.prSince.set(folder, new Date(now - 60_000).toISOString())
  for (const pr of prs)
    for (const found of linksOf(pr, targets))
      await link(c, folder, pr, found).catch((err) => c.fail(`couldn't link PR #${pr.number} to ${c.store.keyOf(found.id)}: ${(err as Error).message}`))
}

/** Links a PR to an issue, re-read now that the read is back: one already on its lists, or the
 *  runner's own on its way (the opening labels that), is left alone. A merged one is acted on at once. */
async function link(c: Ctx, folder: string, pr: Pr, found: Found) {
  const issue = c.store.find(found.id)
  if (!issue || !open(c, issue) || !c.stagesFor(issue).prs) return
  const p = prsOf(c, issue.id)
  if ([...p.closing, ...p.refs].includes(pr.number)) return
  const opening = c.store.labelOf(issue.id, PR_TEXT) !== null || c.store.labelOf(issue.id, PR_PUSH) !== null || c.prAsking.has(issue.id)
  if (opening && pr.head === c.store.labelOf(issue.id, BRANCH)) return
  const o = { number: pr.number, url: pr.url, by: pr.author, how: found.how, via: found.via }
  await c.reply(issue.id, prLinkText("linked", { ...o, title: pr.title, moves: atPr(c, issue) }), prLinkLabels("linked", o), `pr:${issue.id}:${pr.number}:linked`)
  // From its own branch: its merge merges the agent's work, and the branch is the PR's now.
  const onBranch: Record<string, string> = found.how === "close" && pr.head === c.store.labelOf(issue.id, BRANCH) ? { [PR_BRANCH]: String(pr.number) } : {}
  await c.label(issue.id, found.how === "close" ? { [PR]: prListLabel([...p.closing, pr.number])!, ...onBranch } : { [PR_REF]: prListLabel([...p.refs, pr.number])! })
  c.log(`${issue.key}: PR #${pr.number}${pr.author ? ` by ${pr.author}` : ""} linked by ${found.via}${found.how === "ref" ? " (refers to it)" : ""}`)
  if (pr.state !== "merged") return
  const now = c.store.find(issue.id)
  if (now) await (found.how === "close" ? closingMerged(c, now, folder, pr, `pr:${issue.id}:${pr.number}:merged`) : refMerged(c, now, pr))
}

/** One of the PRs that close the issue merged: the event (kind=merged), with pr.merged (and, for the
 *  runner's own, pr.state=merged) in the write after it; then Done when it was the last, by itself
 *  when the issue is its PR's or the PR is the runner's own, else Jacob is asked. Done is under
 *  merging, so a clear-up or `a` meanwhile waits; main is caught up in the main checkout after. */
export async function closingMerged(c: Ctx, issue: Issue, folder: string, pr: Pr, key: string) {
  const p = prsOf(c, issue.id)
  const own = p.own === pr.number
  const merged = [...p.merged, pr.number]
  const waits = pending({ ...p, merged })
  const then: MergedThen = waits.length ? { waits } : own || atPr(c, issue) ? { done: true } : { ask: true }
  const set: Record<string, string> = { [PR_MERGED]: prListLabel(merged)!, ...(own ? { [PR_STATE]: "merged" } : {}) }
  const o = { number: pr.number, url: pr.url, by: pr.mergedBy, into: pr.base, commits: pr.commits ?? null }
  if (!("done" in then)) {
    await c.reply(issue.id, prMergedText({ ...o, then }), prMergedLabels(o), key)
    await c.label(issue.id, "ask" in then ? { ...set, ...asked(pr.number) } : set)
    return c.log(`${issue.key}'s PR #${pr.number} merged${pr.mergedBy ? ` by ${pr.mergedBy}` : ""}: ${"ask" in then ? "Done? is yours" : `waits for ${waits.map((n) => `#${n}`).join(", ")}`}`)
  }
  c.merging.add(issue.id)
  try {
    await c.reply(issue.id, prMergedText(o), prMergedLabels(o), key)
    await toDone(c, issue, folder, [], set)
  } finally {
    c.merging.delete(issue.id)
  }
  c.log(`${issue.key}'s PR #${pr.number} merged${pr.mergedBy ? ` by ${pr.mergedBy}` : ""} into ${pr.base}: Done`)
  await catchUpMain(folder, pr.base).then(
    (what) => c.log(`after ${issue.key}'s PR merged: ${what}`),
    (err: Error) => c.warn(`after ${issue.key}'s PR merged, main couldn't be caught up with origin: ${err.message}`),
  )
}

/** The question whether it's Done, about PR `n`. */
const asked = (n: number) => ({ [PR_ASK]: String(n), [PR_ASK_AT]: new Date().toISOString() })

/** A PR that only refers to the issue merged: said, and not read again. Nothing moves. */
export async function refMerged(c: Ctx, issue: Issue, pr: Pr) {
  const p = prsOf(c, issue.id)
  const o = { number: pr.number, url: pr.url, by: pr.mergedBy, how: "ref" as Link, via: c.store.labelOf(issue.id, LINEAR) ?? "its key" }
  await c.reply(issue.id, prLinkText("merged", { ...o, title: pr.title, moves: false }), prLinkLabels("merged", o), `pr:${issue.id}:${pr.number}:merged`)
  await c.label(issue.id, { [PR_MERGED]: prListLabel([...p.merged, pr.number])! })
}

/** A linked PR (not the runner's own) closed without merging: it drops out of its list. If the PRs
 *  left that close the issue have all merged, that is the last merge: Done or his, as closingMerged,
 *  in the same write as the list (DEV-15918), so a stop or a failed write between them can't leave it
 *  with no PR to read and no row. */
export async function unlink(c: Ctx, issue: Issue, folder: string, pr: Pr, how: Link) {
  const p = prsOf(c, issue.id)
  const o = { number: pr.number, url: pr.url, by: null, how, via: c.store.labelOf(issue.id, LINEAR) ?? "its branch" }
  await c.reply(issue.id, prLinkText("unlinked", { ...o, title: pr.title, moves: false }), prLinkLabels("unlinked", o), `pr:${issue.id}:${pr.number}:unlinked`)
  const left = (how === "close" ? p.closing : p.refs).filter((n) => n !== pr.number)
  const label = how === "close" ? PR : PR_REF
  const value = prListLabel(left)
  const set: Record<string, string> = value ? { [label]: value } : {}
  const unset = [...(value ? [] : [label]), ...(c.store.labelOf(issue.id, PR_BRANCH) === String(pr.number) ? [PR_BRANCH] : [])]
  const then = how === "close" ? lastMerge(c, issue.id, { ...p, closing: left }, atPr(c, issue)) : null
  if (then !== "done") {
    await c.label(issue.id, { ...set, ...then }, unset)
    return c.log(`${issue.key}: PR #${pr.number} closed without merging, no longer linked`)
  }
  // Done now that the last PR that closes it has merged (this one was all it waited for): the merge's
  // event is in its thread already.
  c.merging.add(issue.id)
  try {
    await toDone(c, issue, folder, [], set, unset)
  } finally {
    c.merging.delete(issue.id)
  }
  c.log(`${issue.key}: PR #${pr.number} closed without merging, no longer linked; every PR that closes it has merged: Done`)
}

/** What's left once a PR that closes the issue closed without merging (a linked one dropping out, or
 *  its own), with `p` its PRs as the write that records the close leaves them and `itsPrs` whether the
 *  issue is its PR's then: when what's left has merged, that was the last merge. Done when its own
 *  merged or it's its PR's, else his question, about the last of them to merge (labels for that
 *  write). Nothing when none merged, one is still open, or he was asked already. */
export function lastMerge(c: Ctx, id: string, p: Prs, itsPrs: boolean): "done" | Record<string, string> | null {
  const merged = p.closing.filter((n) => p.merged.includes(n))
  if (!merged.length || pending(p).length || c.store.labelOf(id, PR_ASK) !== null) return null
  return (p.own !== null && p.ownState === "merged") || itsPrs ? "done" : asked(merged.at(-1)!)
}
