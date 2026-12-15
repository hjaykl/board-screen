// A lighter review after a rebase (DEV-14231). An approved branch whose landing failed because its
// rebase onto main conflicted goes back to its worker, who rebases it and hands off. Its review used
// to read the whole diff again, though the change was approved and only the rebase is new: 64 of 100
// issues measured on 15 Dec took a full second review for a conflict. Now the runner compares the
// hand-off with what was approved (labels approved.head and approved.base, kept by the failed
// landing; src/land.ts rebaseFacts reads git) and picks:
//
//   identical  each commit is exactly what git makes of the approved one replayed onto the commit
//              before it (`git merge-tree`, which conflicts nowhere): the rebase the runner could
//              have done itself. No review: it lands, with the approval standing.
//   rebase     the same commits, each differing from git's replay only inside the hunks git couldn't
//              merge (its conflicts, and their resolutions): a rebase review, which reads
//              `git range-diff` of the two and checks the resolutions kept both sides.
//   full       anything else (a commit added, dropped or a merge; a change in a file that didn't
//              conflict, or outside a conflicted file's conflict hunks; uncommitted work): a full
//              review, as before.
//
// The comparison is exact, whitespace included: patch-ids (`--stable`) ignore whitespace, which let a
// re-indented resolution land unread. Pure: the runner (src/runner/agent-requests.ts,
// src/runner/reviews.ts) acts on it.

/** A commit, as named in the thread. */
export type Commit = { sha: string; subject: string; merge: boolean }

/** One approved commit and the worker's in its place: the files git's replay of the approved one
 *  onto the commit before the worker's conflicts in (`conflicts`), the files where the worker's
 *  differs from that replay (`differs`), and for each conflicted file among them whether it keeps
 *  every line git merged, outside the conflict hunks (`kept`, keptOutside). */
export type Pair = { now: Commit; conflicts: string[]; differs: string[]; kept: Record<string, boolean> }

/** The approved commits and the branch's now, oldest first; with as many of each and no merge, each
 *  pair compared (`pairs`, else empty); whether its worktree has uncommitted changes. */
export type RebaseFacts = { approved: Commit[]; now: Commit[]; pairs: Pair[]; dirty: boolean }

export type Check = { scope: "identical" | "rebase" | "full"; why: string; files: string[] }

const short = (c: Commit) => `${c.sha.slice(0, 7)} ${c.subject}`.trim()

/** Which review a hand-off after a failed rebase gets, and why, in a line for the thread. `files`:
 *  for a rebase review, the conflicted files the worker resolved. */
export function classify(f: RebaseFacts): Check {
  const full = (why: string): Check => ({ scope: "full", why, files: [] })
  if (f.dirty) return full("it has uncommitted changes")
  const merge = f.now.find((c) => c.merge)
  if (merge) return full(`it has a merge, ${short(merge)}`)
  const subjects = (cs: Commit[]) => cs.map((c) => c.subject)
  if (f.now.length !== f.approved.length) {
    const added = f.now.filter((c) => !subjects(f.approved).includes(c.subject))
    const dropped = f.approved.filter((c) => !subjects(f.now).includes(c.subject))
    if (f.now.length > f.approved.length) return full(added.length ? `a commit was added since the approval, ${short(added[0]!)}` : `it has ${f.now.length} commits where ${f.approved.length} were approved`)
    return full(dropped.length ? `an approved commit was dropped, ${short(dropped[0]!)}` : `it has ${f.now.length} commits where ${f.approved.length} were approved`)
  }
  if (!f.now.length) return full("it has no commits of its own")
  const files = new Set<string>()
  for (const p of f.pairs) {
    const outside = p.differs.find((x) => !p.conflicts.includes(x))
    if (outside) return full(`${short(p.now)} changes ${outside}, which didn't conflict, differently from the approved commit`)
    const moved = p.differs.find((x) => p.kept[x] === false)
    if (moved) return full(`${short(p.now)} changes ${moved} outside its conflicts`)
    if (p.conflicts.length && !p.differs.length) return full(`${short(p.now)} keeps git's conflict markers`)
    for (const x of p.differs) files.add(x)
  }
  if (!files.size) return { scope: "identical", why: "rebase only, identical patches", files: [] }
  const list = [...files].sort()
  return { scope: "rebase", why: `rebase only: the same commits, changed only in their conflicts (${list.slice(0, 5).join(", ")}${list.length > 5 ? `, and ${list.length - 5} more` : ""})`, files: list }
}

/** Whether `resolved` (the worker's file) keeps every line of `merged` (git's replay, with conflict
 *  markers) that is outside its conflict hunks, in order, with nothing added between them: only the
 *  hunks between `<<<<<<<` and `>>>>>>>` may become something else. Exact, whitespace included. */
export function keptOutside(merged: string, resolved: string): boolean {
  const chunks: string[][] = [[]]
  let inside = false
  for (const line of merged.split("\n")) {
    if (!inside && line.startsWith("<<<<<<< ")) {
      inside = true
      chunks.push([])
    } else if (inside && line.startsWith(">>>>>>> ")) {
      inside = false
      chunks.push([])
    } else if (!inside) chunks.at(-1)!.push(line)
  }
  if (inside) return false
  const lines = resolved.split("\n")
  const at = (i: number, chunk: string[]) => chunk.every((l, j) => lines[i + j] === l)
  // Segments alternate: outside, a conflict, outside… so chunks 0, 2, 4… are git's merged lines.
  const keep = chunks.filter((_, i) => i % 2 === 0)
  if (keep.length === 1) return lines.length === keep[0]!.length && at(0, keep[0]!)
  const first = keep[0]!
  const last = keep.at(-1)!
  if (!at(0, first)) return false
  let pos = first.length
  for (const chunk of keep.slice(1, -1)) {
    let i = pos
    while (i + chunk.length <= lines.length && !at(i, chunk)) i++
    if (i + chunk.length > lines.length) return false
    pos = i + chunk.length
  }
  const end = lines.length - last.length
  return end >= pos && at(end, last)
}

/** How much of `git range-diff` a rebase review's brief carries; past it, the command to run. */
const RANGE_MAX = 12000

/** The part of a reviewer's brief that makes it a rebase review: what was approved, what failed,
 *  the range-diff and the files the rebase changed, and what to check. It doesn't re-review the
 *  approved change. `onto`: the branch it lands on. */
export function rebaseBriefPart(o: { approved: { head: string; base: string }; base: string; onto: string; failed: string | null; range: string; files: string[] }): string {
  const cmd = `git range-diff --creation-factor=100 ${o.approved.base.slice(0, 12)}..${o.approved.head.slice(0, 12)} ${o.base.slice(0, 12)}..HEAD`
  const range = o.range.trim()
  const shown = range.length > RANGE_MAX ? `${range.slice(0, RANGE_MAX)}\n…(cut; run \`${cmd}\` for all of it)` : range
  return [
    `This is a rebase review. The work was approved as commit ${o.approved.head.slice(0, 7)}, on ${o.onto} at ${o.approved.base.slice(0, 7)}, but it didn't merge${o.failed ? `: ${o.failed}` : ""}. The worker rebased the approved commits onto ${o.onto} (now ${o.base.slice(0, 7)}) and resolved that, with no new work. Don't review the original change again: it was approved. Review what the rebase changed.`,
    `Check that:\n- each conflict was resolved keeping both sides' intent: the approved commits' and ${o.onto}'s;\n- nothing from the approved commits or from ${o.onto} was lost, or added twice (both sides adding the same import, table row or test, and the resolution keeping both, is the classic);\n- the result builds and the project's tests pass: run them, since they test the merged code.\nA change the range-diff shows that isn't resolving a conflict with ${o.onto} is new work, and a finding.`,
    o.files.length ? `The conflicted files the worker resolved: ${o.files.join(", ")}.` : "",
    shown ? `What the rebase changed, \`${cmd}\`:\n\n\`\`\`\n${shown.replace(/```/g, "ˋˋˋ")}\n\`\`\`` : `What the rebase changed: \`${cmd}\`.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The rebase check's note in the thread: which review the hand-off gets, and why (its event line
 *  says the same, src/events.ts). */
export function checkText(c: Check): string {
  if (c.scope === "identical") return "**Rebase only, identical patches**: the same commits as approved, so it lands without another review."
  if (c.scope === "rebase") return `**A rebase review**: ${c.why.replace(/^rebase only: /, "")}. The reviewer reads what the rebase changed, not the approved change again.`
  return `**A full review**: not only a rebase of what was approved: ${c.why}.`
}
