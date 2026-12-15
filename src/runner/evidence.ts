// Test results as evidence, on the issue (DEV-14206; src/evidence.ts keeps the records). At hand-off
// and when its reviewer starts, the runner looks for a pass of the project's tests that the board saw
// on exactly the branch's code as it is in its worktree, and labels the issue with it (tests.passed,
// tests.at), or takes those labels off when there is none. The reviewer's brief then says so
// (src/review.ts testsPart), and isn't told to run the suite again.
//
// Only board-screen records passes as its agents work, since its `npm test` goes through
// bin/test-slot --evidence. In any other repo the only pass the board sees is its landing's, so its
// reviewers are briefed as before.

import { evidenceIn, type Evidence } from "../evidence"
import type { Issue } from "../model"
import { stateDir } from "../requests"
import * as worktrees from "../worktrees"
import type { Ctx } from "./context"
import { BRANCH, TESTS_AT, TESTS_LABELS, TESTS_PASSED } from "../labels"

/** The pass recorded for the code in worktree `dir` as it is, or null. */
export const evidenceAt = (c: Ctx, dir: string): Promise<Evidence | null> => evidenceIn(c.stateDir ?? stateDir(), dir)

/** The labels that say so: set (tests.passed, tests.at) when there's a pass, else unset. */
export function testsLabels(e: Evidence | null): { set: Record<string, string>; unset: (typeof TESTS_LABELS)[number][] } {
  return e ? { set: { [TESTS_PASSED]: e.tree, [TESTS_AT]: e.at }, unset: [] } : { set: {}, unset: [...TESTS_LABELS] }
}

/** The pass recorded for the issue's branch as it is in its worktree: null when it has none, or
 *  no worktree (nothing to fingerprint). */
export async function evidenceOf(c: Ctx, issue: Issue): Promise<Evidence | null> {
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (!branch) return null
  const at = await worktrees
    .list(c.repoOf(issue))
    .then((l) => l.find((w) => w.branch === branch))
    .catch(() => undefined)
  return at ? evidenceAt(c, at.path) : null
}
