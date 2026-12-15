// Test results as evidence, on the issue (DEV-14206; src/evidence.ts keeps the records). At hand-off
// and when its reviewer starts, the runner looks for a pass of the project's tests that the board saw
// on exactly the branch's code as it is in its worktree, and labels the issue with it (tests.passed,
// tests.at), or takes those labels off when there is none. The reviewer's brief then says so
// (src/review.ts testsPart), and isn't told to run the suite again.
//
// A pass counts only for the tests the landing would run: the project's `test` label, else what
// testCommand finds (`npm test`), with NO_COLOR as the runner has it (review 1). Only board-screen
// records passes as its agents work, since its `npm test` goes through bin/test-slot --evidence; in
// any other repo its reviewers are briefed as before.

import {
  type Evidence,
  evidenceIn,
} from "../evidence"
import { testCommand } from "../land"
import type { Issue } from "../model"
import { stateDir } from "../requests"
import * as worktrees from "../worktrees"
import type { Ctx } from "./context"
import {
  BRANCH,
  TEST,
  TESTS_AT,
  TESTS_LABELS,
  TESTS_PASSED,
} from "../labels"

/** The pass recorded for the issue's code in worktree `dir` as it is, of the tests its landing would
 *  run, or null: none, or the project has no tests. */
export async function evidenceAt(c: Ctx, issue: Issue, dir: string): Promise<Evidence | null> {
  const label = c.store.projectLabel(c.projectOf(issue), TEST)
  const command = label === "none" ? null : (label ?? testCommand(dir))
  if (!command) return null
  return evidenceIn(c.stateDir ?? stateDir(), dir, { command, noColor: process.env.NO_COLOR ?? null })
}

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
  return at ? evidenceAt(c, issue, at.path) : null
}
