// The rebase check (DEV-14231, src/rebase.ts has the rule): a hand-off after an approved branch's
// landing failed on its rebase is compared with what was approved (labels approved.head and
// approved.base), and gets no review, a rebase review or a full one.

import { rebaseFacts } from "../land"
import type { Issue } from "../model"
import {
  type Check,
  classify,
} from "../rebase"
import * as worktrees from "../worktrees"
import type { Ctx } from "./context"
import {
  APPROVED_BASE,
  APPROVED_HEAD,
  BRANCH,
} from "../labels"

export type Rebased = Check & { approved: { head: string; base: string }; base: string; onto: string; range: string }

/** What a hand-off is against what was approved, when a failed rebase kept that (labels
 *  approved.head, approved.base); null when it didn't, so it is reviewed as any hand-off. One git
 *  can't compare (an approved commit gone) gets a full review, saying why. */
export async function rebaseCheck(c: Ctx, issue: Issue): Promise<Rebased | null> {
  const head = c.store.labelOf(issue.id, APPROVED_HEAD)
  const base = c.store.labelOf(issue.id, APPROVED_BASE)
  const branch = c.store.labelOf(issue.id, BRANCH)
  if (!head || !base || !branch) return null
  const approved = { head, base }
  const repo = c.repoOf(issue)
  const onto = await worktrees.baseOf(repo, c.store.parentBranchOf(issue), false).catch(() => "main")
  try {
    const f = await rebaseFacts({ repo, branch, onto, approved })
    return { ...classify(f), approved, base: f.base, onto, range: f.range }
  } catch (err) {
    return { scope: "full", why: `it couldn't be compared with the approved commits (${(err as Error).message})`, files: [], edits: [], approved, base: "", onto, range: "" }
  }
}
