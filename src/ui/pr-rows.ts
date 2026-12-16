// The PRs tab's rows (DEV-12729; DEV-12564's proposal, section 4), pure: the open pull requests grouped
// by who has each, as Home groups issues by who has them, so the first group is always what needs
// Jacob; a row's one mark; what the search matches; and the lines of the detail pane at 120 columns.
// Drawing is src/ui/prs.tsx; the poll that fills it, src/ui/use-prs.ts.

import type {
  Check,
  Pr,
  Repo,
} from "../github"
import {
  ago,
  type Issue,
  prFeedback,
} from "../model"

/** Who has a PR. Yours: a draft of the board's (his to mark ready), one closed without merging, or
 *  teammates' feedback waiting for his go; the worker: its issue is back in progress (checks failed, conflicts, feedback he sent on);
 *  the team: ready, waiting on review; other: an open PR no issue names (Renovate, a teammate). */
export type Group = "yours" | "worker" | "team" | "other"
export const GROUPS: { group: Group; name: string }[] = [
  { group: "yours", name: "Yours" },
  { group: "worker", name: "With the worker" },
  { group: "team", name: "With the team" },
  { group: "other", name: "Not from the board" },
]

/** What a mark's colour says, which the view turns into one (and NO_COLOR into none: the shape and
 *  the word say it too). */
export type Tone = "you" | "working" | "bad" | "dim" | "ok"
export type PrMark = { s: string; tone: Tone }

/** One row: the PR, its repo (`name`: as the config names it, `key`: host/owner/name), and the issue
 *  that holds it, if one does. `id` is the selection's. */
export type PrRow = {
  group: Group
  id: string
  issue: Issue | null
  key: string
  mark: PrMark
  name: string
  pr: Pr
  repo: Repo
}

export const repoKey = (r: Repo) => `${r.host}/${r.owner}/${r.name}`

/** Whether PR `n` is the issue's own, the runner's: the first its `pr` label lists, and only while
 *  pr.state is set (src/runner/pr-links.ts prsOf, DEV-12726). Without pr.state the issue has none of
 *  its own, and every number on `pr` is a teammate's PR that closes it. */
export const ownPr = (issue: Issue | null, n: number) => !!issue?.pr?.state && issue.pr.number === n

/** Its group. Of the issue's own PR: back in progress it is the worker's, whatever GitHub says; a
 *  draft, or one closed without merging while the issue waits on him (nothing moves until he says),
 *  is Jacob's; so is one whose issue waits on him otherwise (teammates' feedback with the worker's
 *  view). A PR the issue only links (a teammate's, closing it or referring to it: DEV-12726) is the
 *  team's, and so is its own once ready. */
export function groupOf(pr: Pr, issue: Issue | null): Group {
  if (!issue) return "other"
  if (!ownPr(issue, pr.number)) return "team"
  if (issue.status === "progress" || issue.status === "todo") return "worker"
  if (pr.draft || pr.state === "closed") return "yours"
  // Teammates' feedback with its worker's view, waiting for his go (DEV-12718), is his.
  if (issue.waitingYou || prFeedback(issue)) return "yours"
  return "team"
}

/** What a PR's checks and reviews say, by GitHub's state alone: the mark of a PR with the team, or
 *  not from the board. The first that applies: someone else's draft, conflicts, a failed check,
 *  changes asked for, checks still running, approved, who it waits on (`◇ team` when no one is asked). */
export function githubMark(pr: Pr): PrMark {
  if (pr.draft) return { s: "◌ draft", tone: "dim" }
  if (pr.mergeable === "conflict") return { s: "✕ conflicts", tone: "bad" }
  if (pr.checks.some((c) => c.state === "fail")) return { s: "✕ checks", tone: "bad" }
  const changes = pr.reviews.find((r) => r.state === "changes")
  if (changes) return { s: `✕ ${changes.by}`, tone: "bad" }
  if (pr.checks.some((c) => c.state === "pending")) return { s: "◌ checks", tone: "dim" }
  if (pr.reviews.some((r) => r.state === "approved")) return { s: "✓ approved", tone: "ok" }
  const asked = pr.requested ?? []
  return { s: `◇ ${asked[0] ?? "team"}${asked.length > 1 ? ` +${asked.length - 1}` : ""}`, tone: "dim" }
}

/** A row's one mark: `● draft` and `● feedback` are his; the worker's is its agent's, a spinner while
 *  it works (as its card); the rest go by GitHub. */
export function markOf(group: Group, pr: Pr, issue: Issue | null, working: boolean, spin: string): PrMark {
  if (group === "yours") return pr.state === "closed" ? { s: "● closed", tone: "you" } : pr.draft ? { s: "● draft", tone: "you" } : { s: "● feedback", tone: "you" }
  if (group === "worker") return working ? { s: `${spin} ${issue?.agent ?? "agent"}`, tone: "working" } : { s: `◇ ${issue?.agent ?? "agent"}`, tone: "dim" }
  return githubMark(pr)
}

/** The numbers a `pr` or `pr.ref` label lists (pr=14, or pr=14,17 with several: DEV-12726). */
export const prNumbers = (label: string | null): number[] => (label ?? "").split(",").map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n > 0)

/** Whether a row matches the / search: `#14` or `14` its number, else every word in its board key,
 *  title, branch or author. */
export function prMatches(row: PrRow, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (/^#?\d+$/.test(q)) return String(row.pr.number) === q.replace("#", "") || (!!row.issue && row.issue.id === q.replace("#", ""))
  const text = [row.issue?.key ?? "", row.pr.title, row.pr.head, row.pr.author ?? ""].join(" ").toLowerCase()
  return q.split(/\s+/).every((w) => text.includes(w))
}

/** The rows in their groups, in GROUPS' order, newest PR first within each; an empty group is left out. */
export function grouped(rows: PrRow[]): { group: Group; name: string; rows: PrRow[] }[] {
  return GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => r.group === g.group).sort((a, b) => b.pr.number - a.pr.number || a.key.localeCompare(b.key)) })).filter((g) => g.rows.length)
}

/** Its age: since it was opened (else last updated). */
export const prAge = (pr: Pr, now = Date.now()) => ago(pr.createdAt ?? pr.updatedAt, now)

// ---- the detail pane

/** A line of the detail pane: a label (`Checks`) or none, its text, and its tone. */
export type DetailLine = { label?: string; s: string; tone: Tone }

/** The failed checks' workflow runs, once each: what gc re-runs. A check that isn't an Actions run
 *  (a commit status, another app's) has none. */
export const failedRuns = (pr: Pr): number[] => [...new Set(pr.checks.filter((c) => c.state === "fail" && c.runId !== null).map((c) => c.runId!))]

/** The checks, the latest run of each by name (src/github.ts latestChecks): every failure and running
 *  one by name, then how many passed. */
function checkLines(checks: Check[]): DetailLine[] {
  if (!checks.length) return [{ label: "Checks", s: "none", tone: "dim" }]
  const named = [...checks.filter((c) => c.state === "fail").map((c) => ({ s: `✕ ${c.name} failed`, tone: "bad" as const })), ...checks.filter((c) => c.state === "pending").map((c) => ({ s: `◌ ${c.name} running`, tone: "dim" as const }))]
  const passed = checks.filter((c) => c.state === "pass" || c.state === "skipped").length
  const all = [...named, ...(passed ? [{ s: `✓ ${passed} passed`, tone: named.length ? ("dim" as const) : ("ok" as const) }] : [])]
  return all.map((l, k) => (k ? l : { label: "Checks", ...l }))
}

/** The reviews, each reviewer's latest (latestReviews), and who is asked and hasn't answered. */
function reviewLines(pr: Pr): DetailLine[] {
  const said = pr.reviews.filter((r) => r.state !== "dismissed")
  const lines: DetailLine[] = said.map((r) =>
    r.state === "approved" ? { s: `✓ ${r.by} approved`, tone: "ok" } : r.state === "changes" ? { s: `✕ ${r.by} asked for changes`, tone: "bad" } : { s: `◇ ${r.by} commented`, tone: "dim" },
  )
  const waiting = (pr.requested ?? []).filter((x) => !said.some((r) => r.by === x))
  if (waiting.length) lines.push({ s: `◇ waiting on ${waiting.join(", ")}`, tone: "dim" })
  if (!lines.length) lines.push({ s: pr.draft ? "none: it's a draft" : "none asked yet", tone: "dim" })
  return lines.map((l, k) => (k ? l : { label: "Review", ...l }))
}

/** The pane's lines for a row: the PR and its issue, its branch, checks, reviews, whether it merges
 *  cleanly, who opened it; then what a key does here, when one does (a, gc). `status` names an issue's
 *  column (In Review). */
export function detailLines(row: PrRow, status: (i: Issue) => string, now = Date.now()): DetailLine[] {
  const { pr, issue } = row
  const merge: DetailLine =
    pr.mergeable === "conflict" ? { label: "Merge", s: `✕ conflicts with ${pr.base || "its base"}`, tone: "bad" } : pr.mergeable === "clean" ? { label: "Merge", s: "clean", tone: "ok" } : { label: "Merge", s: "◌ GitHub is working it out", tone: "dim" }
  const by = pr.author ? `${pr.author}${ownPr(issue, pr.number) ? " (the runner)" : ""}` : "someone"
  const age = prAge(pr, now)
  const lines: DetailLine[] = [
    { s: `#${pr.number} ${pr.title}`, tone: "you" },
    issue ? { s: [issue.key, status(issue), issue.agent].filter(Boolean).join(" · "), tone: "dim" } : { s: `not from the board · ${row.name}`, tone: "dim" },
    { s: `${pr.head} → ${pr.base || "?"}${pr.state === "closed" ? " · closed without merging" : pr.draft ? " · draft" : ""}`, tone: "dim" },
    { s: "", tone: "dim" },
    ...checkLines(pr.checks),
    ...reviewLines(pr),
    merge,
    { label: "By", s: age ? `${by} · ${age} ago` : by, tone: "dim" },
  ]
  const hint = hintFor(row)
  if (hint.length) lines.push({ s: "", tone: "dim" }, ...hint.map((s) => ({ s, tone: "dim" as const })))
  return lines
}

/** What a key does on this row, said under its detail, a line each short enough for the pane: a marks
 *  a draft of his ready; gc re-runs failed checks, which only helps a flaky one. */
function hintFor(row: PrRow): string[] {
  if (row.group === "yours" && row.pr.state === "closed") return ["enter: its thread, to write to the worker,", "> Done, or cancel"]
  if (row.group === "yours" && row.pr.draft) return ["a marks it ready for review"]
  if (failedRuns(row.pr).length) return ["gc re-runs the failed checks: a re-run", "replays the old event, so it only helps", "a flaky check"]
  return []
}
