// A lighter review after a rebase (DEV-14231). An approved branch whose landing failed because its
// rebase onto main conflicted goes back to its worker, who rebases it and hands off. Its review used
// to read the whole diff again, though the change was approved and only the rebase is new: 64 of 100
// issues measured on 15 Dec took a full second review for a conflict. Now the runner compares the
// hand-off with what was approved (labels approved.head and approved.base, kept by the failed
// landing; src/land.ts rebaseFacts reads git) and picks:
//
//   identical  the same commits with the same patches (patch-id): a rebase the runner could have
//              done itself. No review: it lands, with the approval standing.
//   rebase     the same commits, differing only in files main changed too (the conflicts' and
//              their resolutions): a rebase review, which reads `git range-diff` of the two and
//              checks the resolution kept both sides, rather than the approved change again.
//   full       anything else (a commit added, dropped or a merge; a commit that changes other files,
//              or changes a file main didn't touch; uncommitted work): a full review, as before.
//
// Pure: the runner (src/runner/agent-requests.ts, src/runner/reviews.ts) acts on it.

/** One commit, as compared: its patch-id (`git patch-id --stable`), and per file the lines its patch
 *  adds and removes (`+line`, `-line`), context left out, since a rebase moves the context. */
export type Commit = { sha: string; subject: string; merge: boolean; patch: string; changes: Record<string, string[]> }

/** The approved commits and the branch's now, oldest first; the files main changed between the
 *  approved commits' base and the branch's new one; whether its worktree has uncommitted changes. */
export type RebaseFacts = { approved: Commit[]; now: Commit[]; mainFiles: string[]; dirty: boolean }

export type Check = { scope: "identical" | "rebase" | "full"; why: string; files: string[] }

const short = (c: Commit) => `${c.sha.slice(0, 7)} ${c.subject}`.trim()
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i])

/** Which review a hand-off after a failed rebase gets, and why, in a line for the thread. `files`:
 *  for a rebase review, the files the rebase changed the approved patches in. */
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
  const main = new Set(f.mainFiles)
  const files = new Set<string>()
  for (const [i, now] of f.now.entries()) {
    const was = f.approved[i]!
    if (now.patch && now.patch === was.patch) continue
    const before = files.size
    const nowFiles = Object.keys(now.changes)
    if (!same(nowFiles, Object.keys(was.changes))) return full(`${short(now)} changes other files than the approved commit did`)
    for (const file of nowFiles) {
      if (same(now.changes[file]!, was.changes[file]!)) {
        if (main.has(file)) files.add(file) // only its context moved, where main changed: a duplicate hides there
        continue
      }
      if (!main.has(file)) return full(`${short(now)} changes ${file} differently, and main didn't change that file`)
      files.add(file)
    }
    if (files.size === before && ![...nowFiles].some((x) => files.has(x))) return full(`${short(now)} has a different patch, though no line of it changed`)
  }
  if (!files.size) return { scope: "identical", why: "rebase only, identical patches", files: [] }
  const list = [...files].sort()
  return { scope: "rebase", why: `rebase only: the same commits, changed only in ${list.length === 1 ? "a file" : "files"} main changed too (${list.slice(0, 5).join(", ")}${list.length > 5 ? `, and ${list.length - 5} more` : ""})`, files: list }
}

/** The lines a commit's patch (`git show -p`, no renames) adds and removes, per file, without its
 *  context. A file's name is the side of it that exists (`+++ b/x`, else `--- a/x`), or for a binary
 *  file the header's. Headers end at the first hunk, so a removed line that starts `--` is a line. */
export function changesOf(patch: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  let file: string | null = null
  let header = false
  let from: string | null = null
  const name = (s: string) => {
    const t = s.replace(/^"(.*)"$/, "$1")
    return t.replace(/^[ab]\//, "")
  }
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ") || line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      header = true
      from = null
      const b = line.lastIndexOf(" b/")
      file = b >= 0 ? line.slice(b + 3) : line.replace(/^diff --\w+ /, "")
      out[file] = []
      continue
    }
    if (file === null) continue
    if (header) {
      if (line.startsWith("--- ")) from = line.slice(4) === "/dev/null" ? null : name(line.slice(4))
      else if (line.startsWith("+++ ")) {
        const to = line.slice(4) === "/dev/null" ? from : name(line.slice(4))
        if (to && to !== file) {
          out[to] = out[file] ?? []
          delete out[file]
          file = to
        }
      } else if (line.startsWith("@@")) header = false
      continue
    }
    if (line.startsWith("@@")) continue
    if (line.startsWith("+") || line.startsWith("-")) out[file]!.push(line)
  }
  return out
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
    o.files.length ? `The files the rebase changed the approved patches in: ${o.files.join(", ")}.` : "",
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
