// A repo's settings (DEV-16777): the project settings a repo's entry in the config gives every project
// on it, and every issue working in it with no project, unless the project sets its own on its root.
// At work several Linear projects share one codebase, each a board project, and each needed the same
// `test` and `prs` set twice, free to drift apart; an issue in no project had none at all. The test
// command belongs to the repo, not the project. Also the repo's own `agents` cap, counted across all
// its projects beside each project's (src/starting.ts). Pure: the store reads through it.

import {
  APPROVAL,
  PR_OPEN,
  PR_UPDATE,
  PRS,
  PRS_OLD,
  PUSH,
  REVIEW_AGENT,
  REVIEW_ROUNDS,
  REVIEW_YOU,
  TEST,
  WORKING_LIMIT,
} from "./labels"

/** The project settings a repo may set for its projects, one a line, in name order: every setting of
 *  docs/board.md's Project settings but `agents` (the repo's is a cap of its own, not a project's
 *  default) and `branch` (a project's own branch). */
export const REPO_SETTINGS: readonly string[] = [
  APPROVAL,
  PR_OPEN,
  PR_UPDATE,
  PRS,
  PUSH,
  REVIEW_AGENT,
  REVIEW_ROUNDS,
  REVIEW_YOU,
  TEST,
  WORKING_LIMIT,
]

/** Where a setting's value comes from: the project's root, or its repo's entry in the config. */
export type Source = "project" | "repo"

/** A setting as an issue or project gets it, and where from; null when neither sets it (the
 *  default). `project` reads a label on the project's root; `repo` is the repo's settings, if any.
 *  The project's own always wins, `review.team` (`prs`'s old name) counting as its `prs`, so a project
 *  that sets its own behaves as it did before repos had settings. */
export function settingOf(project: (key: string) => string | null, repo: Readonly<Record<string, string>> | undefined, key: string): { value: string; from: Source } | null {
  const own = project(key) ?? (key === PRS ? project(PRS_OLD) : null)
  if (own !== null) return { value: own, from: "project" }
  const theirs = repo?.[key]
  return theirs !== undefined ? { value: theirs, from: "repo" } : null
}

/** The getter the settings' readers take (stagesOf, roundsOf, …): settingOf's value. */
export const settingsReader =
  (project: (key: string) => string | null, repo: Readonly<Record<string, string>> | undefined) =>
  (key: string): string | null =>
    settingOf(project, repo, key)?.value ?? null
