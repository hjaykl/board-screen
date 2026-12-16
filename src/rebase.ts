// A lighter review after a rebase (DEV-14231, widened by DEV-15075). An approved branch whose landing
// failed because its rebase onto main conflicted goes back to its worker, who rebases it and hands
// off. Its review used to read the whole diff again, though the change was approved and only the
// rebase is new: 64 of 100 issues measured on 15 Dec took a full second review for a conflict. Now
// the runner compares the hand-off with what was approved (labels approved.head and approved.base,
// kept by the failed landing; src/land.ts rebaseFacts reads git) and picks:
//
//   identical  each commit is exactly what git makes of the approved one replayed onto the commit
//              before it (`git merge-tree`, which conflicts nowhere): the rebase the runner could
//              have done itself. No review: it lands, with the approval standing.
//   rebase     the same commits, each differing from git's replay in its conflicts (their
//              resolutions) and in at most a few small edits beyond them, in files that conflicted
//              or not (EDIT_LINES, EDIT_FILES): a rebase review, which reads `git range-diff` of
//              the two, checks the resolutions kept both sides, and looks at each edit beyond them.
//   full       anything else (a commit added, dropped, split or squashed, or a merge; edits beyond
//              the conflicts too big to be a rebase; uncommitted work): a full review, as before.
//
// DEV-15075: the edits beyond the conflicts used to mean a full review, one line anywhere outside a
// conflict hunk. The branches that conflict most are the big ones, where a rebase often needs a line
// to fit main (DEV-12682: one line in src/runner/pr.ts for main's late-delivery rule, two test
// expectations for main's behaviour), and a full review re-read a change that took seven rounds to
// approve. Now the reviewer is named each edit and asks whether it changes behaviour.
//
// The comparison is exact, whitespace included: patch-ids (`--stable`) ignore whitespace, which let a
// re-indented resolution land unread. Pure: the runner (src/runner/agent-requests.ts,
// src/runner/reviews.ts) acts on it.

/** A commit, as named in the thread. */
export type Commit = { sha: string; subject: string; merge: boolean }

/** One approved commit and the worker's in its place: the files git's replay of the approved one
 *  onto the commit before the worker's conflicts in (`conflicts`), the files where the worker's
 *  differs from that replay (`differs`), and for each of those how many lines it changes beyond the
 *  conflicts (`beyond`, added and removed as `git diff --stat` counts them, Infinity for a binary
 *  file): all of a file that didn't conflict; in a conflicted one, what lies outside its conflict
 *  hunks (keptOutside, outsideConflicts), 0 when that is all kept. */
export type Pair = { now: Commit; conflicts: string[]; differs: string[]; beyond: Record<string, number> }

/** The approved commits and the branch's now, oldest first; with as many of each and no merge, each
 *  pair compared (`pairs`, else empty); whether its worktree has uncommitted changes. */
export type RebaseFacts = { approved: Commit[]; now: Commit[]; pairs: Pair[]; dirty: boolean }

/** An edit beyond the conflicts: the commit, the file, how many lines (added and removed), and
 *  whether the file conflicted (then the edit is outside its conflict hunks). */
export type Edit = { sha: string; subject: string; file: string; lines: number; conflicted: boolean }

/** `files`: for a rebase review, the conflicted files the worker resolved; `edits`: what it changed
 *  beyond them, which the reviewer is named one by one. */
export type Check = { scope: "identical" | "rebase" | "full"; why: string; files: string[]; edits: Edit[] }

/** The most a rebase review takes beyond the conflicts, as lines added and removed across every
 *  commit (EDIT_LINES; a changed line counts twice, as `git diff --stat` counts it), and as files
 *  edited beyond their conflicts (EDIT_FILES); past either it is more than a rebase, and a full
 *  review. Measured on 15 Dec 2026 (docs/review.md, "After a rebase"): DEV-12682's rebase, the
 *  day's largest (7 commits, conflicts in 13 files where main had changed the same functions),
 *  needed 43 lines in 6 files to fit main: labels main added, cleared in four more writes; a helper
 *  passing main's new argument; a test count; two test expectations. New work is mostly bigger: of
 *  the day's 69 fix-round commits, 57 were past 50 lines or 6 files. One under it gets this review,
 *  which names each edit for the reviewer to judge; a limit only says how much it is asked to read. */
export const EDIT_LINES = 50
export const EDIT_FILES = 6

const short = (c: Commit) => `${c.sha.slice(0, 7)} ${c.subject}`.trim()
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
const listed = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? `, and ${xs.length - 5} more` : ""}`

/** Which review a hand-off after a failed rebase gets, and why, in a line for the thread. */
export function classify(f: RebaseFacts): Check {
  const full = (why: string): Check => ({ scope: "full", why, files: [], edits: [] })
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
  // Compared by place, so a commit whose place holds another approved commit was dropped or moved:
  // comparing it with its neighbour would read as edits (DEV-13111's second rebase on 15 Dec).
  // A subject found nowhere else is the same commit reworded.
  const moved = f.approved.find((a, i) => f.now[i]!.subject !== a.subject && f.approved.some((b, j) => j !== i && b.subject === f.now[i]!.subject))
  if (moved) return full(`an approved commit was dropped or moved, ${short(moved)}`)
  const files = new Set<string>()
  const edits: Edit[] = []
  for (const p of f.pairs) {
    if (p.conflicts.length && !p.differs.length) return full(`${short(p.now)} keeps git's conflict markers`)
    const mine: Edit[] = []
    for (const x of p.differs) {
      const conflicted = p.conflicts.includes(x)
      if (conflicted) files.add(x)
      const lines = p.beyond[x] ?? 0
      if (lines === Infinity) return full(`${short(p.now)} changes ${x}, a binary file, differently from the approved commit`)
      // A file that didn't conflict is an edit even at 0 lines (a mode change, an empty file): it
      // differs, so the patches aren't identical. A conflicted one at 0 is its resolution alone.
      if (lines > 0 || !conflicted) mine.push({ sha: p.now.sha, subject: p.now.subject, file: x, lines, conflicted })
    }
    // A subject that changed is a reword only where the commit changed nothing beyond its
    // conflicts; with edits as well, it's another commit in the approved one's place.
    const was = f.approved[f.pairs.indexOf(p)]
    if (mine.length && was && was.subject !== p.now.subject) return full(`an approved commit was dropped or replaced, ${short(was)}, where it has ${short(p.now)}`)
    edits.push(...mine)
  }
  const lines = edits.reduce((n, e) => n + e.lines, 0)
  const edited = [...new Set(edits.map((e) => e.file))].sort()
  if (lines > EDIT_LINES || edited.length > EDIT_FILES)
    return full(`beyond its conflicts it changes ${plural(lines, "line")} in ${plural(edited.length, "file")} (${listed(edited)}), more than a rebase needs (at most ${EDIT_LINES} lines in ${EDIT_FILES} files)`)
  if (!files.size && !edits.length) return { scope: "identical", why: "rebase only, identical patches", files: [], edits: [] }
  const list = [...files].sort()
  if (!edits.length) return { scope: "rebase", why: `rebase only: the same commits, changed only in their conflicts (${listed(list)})`, files: list, edits }
  const beyond = `${plural(lines, "line")} in ${listed(edited)}`
  const why = list.length ? `the same commits, changed in their conflicts (${listed(list)}) and beyond them, ${beyond}` : `the same commits, with ${beyond} changed`
  return { scope: "rebase", why, files: list, edits }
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

/** How many lines of `diff` (a `git diff -U0` of `merged`, git's replay with conflict markers, against
 *  the worker's file) change something outside merged's conflict hunks (from `<<<<<<<` to `>>>>>>>`):
 *  each removed line outside them, and for a hunk that touches no conflict, each line it adds; a hunk
 *  that touches both counts as many added lines as it removes outside, or as it adds beyond the
 *  conflict lines it removes, whichever is more (a line beside a conflict replaced by 200 is 200
 *  or so, not 2). What a hunk does inside a conflict is the resolution, not counted. Used when keptOutside says something outside
 *  changed, to say how much (classify's threshold). */
export function outsideConflicts(merged: string, diff: string): number {
  const inside: boolean[] = [false] // 1-based: whether merged's line n is in a conflict hunk
  let open = false
  for (const line of merged.split("\n")) {
    if (!open && line.startsWith("<<<<<<< ")) open = true
    inside.push(open)
    if (open && line.startsWith(">>>>>>> ")) open = false
  }
  let n = 0
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) {
    const from = Number(m[1])
    const removed = m[2] === undefined ? 1 : Number(m[2])
    const added = m[3] === undefined ? 1 : Number(m[3])
    if (!removed) {
      // An insertion after line `from`: the resolution's when it falls between a hunk's markers.
      if (!(inside[from] && inside[from + 1])) n += added
      continue
    }
    let out = 0
    for (let i = from; i < from + removed; i++) if (!inside[i]) out++
    n += out + (out === removed ? added : Math.max(Math.min(added, out), added - (removed - out)))
  }
  return n
}

/** How much of `git range-diff` a rebase review's brief carries; past it, the command to run. */
const RANGE_MAX = 12000

/** The edits beyond the conflicts by file, for the brief and the thread: `file` (N lines, outside its
 *  conflicts | in a file that didn't conflict; commit, commit). */
export function editLines(edits: Edit[]): string[] {
  const files = [...new Set(edits.map((e) => e.file))].sort()
  return files.map((file) => {
    const mine = edits.filter((e) => e.file === file)
    const lines = mine.reduce((n, e) => n + e.lines, 0)
    const where = mine[0]!.conflicted ? "outside its conflicts" : "in a file that didn't conflict"
    return `- \`${file}\`: ${lines ? plural(lines, "line") : "no lines (its mode, or an empty file)"} ${where} (${mine.map((e) => e.sha.slice(0, 7)).join(", ")})`
  })
}

/** The part of a reviewer's brief that makes it a rebase review: what was approved, what failed,
 *  the range-diff, the files the rebase resolved and each edit beyond them, and what to check. It
 *  reads everything that differs from the approved commits (DEV-15075), not the approved change
 *  again, and main's changes are context. `onto`: the branch it lands on. */
export function rebaseBriefPart(o: {
  approved: { head: string; base: string }
  base: string
  edits: Edit[]
  failed: string | null
  files: string[]
  onto: string
  range: string
}): string {
  const cmd = `git range-diff --creation-factor=100 ${o.approved.base.slice(0, 12)}..${o.approved.head.slice(0, 12)} ${o.base.slice(0, 12)}..HEAD`
  const range = o.range.trim()
  const shown = range.length > RANGE_MAX ? `${range.slice(0, RANGE_MAX)}\n…(cut; run \`${cmd}\` for all of it)` : range
  const edits = o.edits.length > 0
  return [
    `This is a rebase review. The work was approved as commit ${o.approved.head.slice(0, 7)}, on ${o.onto} at ${o.approved.base.slice(0, 7)}, but it didn't merge${o.failed ? `: ${o.failed}` : ""}. The worker rebased the approved commits onto ${o.onto} (now ${o.base.slice(0, 7)}) and resolved that${edits ? ", with a few edits beyond the conflicts" : ", with no new work"}. Don't review the original change again: it was approved. Review everything that differs from the approved commits: the range-diff below shows it, commit by commit, as the change to each change. ${o.onto}'s own changes, which the branch now sits on, are context for those differences, not something to review.`,
    `Check that:\n- each conflict was resolved keeping both sides' intent: the approved commits' and ${o.onto}'s;\n- nothing from the approved commits or from ${o.onto} was lost, or added twice (both sides adding the same import, table row or test, and the resolution keeping both, is the classic);${edits ? `\n- each edit beyond the conflicts, listed below, only fits the approved change to ${o.onto} (a name, a call or a test expectation that ${o.onto}'s changes made necessary): say for each whether it changes what the branch does, beyond what was approved and what ${o.onto} requires, and why;` : ""}\n- the result builds and the project's tests pass: run them, since they test the merged code.\nA change the range-diff shows that ${edits ? "is neither a conflict's resolution nor fitting the approved change to " + o.onto : "isn't resolving a conflict with " + o.onto} is new work, and a finding.`,
    o.files.length ? `The conflicted files the worker resolved: ${o.files.join(", ")}.` : "",
    edits ? `The edits beyond the conflicts, each to look at (lines added and removed, and the commits they are in):\n\n${editLines(o.edits).join("\n")}` : "",
    shown ? `What differs from the approved commits, \`${cmd}\`:\n\n\`\`\`\n${shown.replace(/```/g, "ˋˋˋ")}\n\`\`\`` : `What differs from the approved commits: \`${cmd}\`.`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The rebase check's note when the branch moved between a hand-off's identical check and its
 *  landing (DEV-14604: a commit made after `issue ready`, in the same turn): from the commit compared
 *  to the one there now (null: no commit to read), and what checking it again found (null: nothing
 *  approved to compare with any more, so a full review). */
export function movedText(from: string, to: string | null, c: Check | null): string {
  const tip = to === null ? "no commit it can read" : to.endsWith("+dirty") ? `${to.slice(0, 7)} with uncommitted changes` : to.slice(0, 7)
  // A skip written before DEV-14604 says only `identical`, not which commit.
  const was = /^[0-9a-f]{7,}$/.test(from) ? `from ${from.slice(0, 7)} ` : ""
  const moved = `**Its branch moved after the hand-off's check** (${was}to ${tip}), so it was checked again before landing.`
  if (c?.scope === "identical") return `${moved} Still the same commits as approved: it lands without another review.`
  return `${moved} ${c ? checkText(c) : "**A full review**: there is nothing approved to compare it with any more."}`
}

/** The rebase check's note in the thread: which review the hand-off gets, and why (its event line
 *  says the same, src/events.ts); for a rebase review with edits beyond the conflicts, each by file. */
export function checkText(c: Check): string {
  if (c.scope === "identical") return "**Rebase only, identical patches**: the same commits as approved, so it lands without another review."
  if (c.scope === "rebase" && c.edits.length) return `**A rebase review**: ${c.why}. The reviewer reads everything that differs from the approved commits, not the approved change again, and looks at each edit beyond the conflicts:\n\n${editLines(c.edits).join("\n")}`
  if (c.scope === "rebase") return `**A rebase review**: ${c.why.replace(/^rebase only: /, "")}. The reviewer reads what the rebase changed, not the approved change again.`
  return `**A full review**: not only a rebase of what was approved: ${c.why}.`
}
