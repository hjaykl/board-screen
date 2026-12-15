// Finishing an import from Linear (DEV-13111; out of src/actions.ts for DEV-13125): the comments made
// before it as one keyed event, then `linear.at`. Actions.importLinear and `issue edit --linear` call
// it, and so does the runner's look (src/runner/linear.ts) for an import it finds stopped before its
// comments (an issue with `linear.id` and no `linear.at`), so both finish one the same way.

import type { LinearIssue } from "./linear"
import {
  beforeText,
  linearAt,
} from "./linear-import"
import type { Issue } from "./model"
import type { Store } from "./store"
import { whyOf } from "./writes"
import {
  KIND,
  KINDS,
  LINEAR_AT,
} from "./labels"

/** Finishes an import: an issue with no `linear.at` gets the comments so far, as one event keyed
 *  `linear:<its ID>:<Linear's UUID>:before` (an issue tied to another Linear issue by hand gets that
 *  one's own), then `linear.at`, the newest time read. When the key hands back an event posted before
 *  (an import that stopped after it, with comments added since), `linear.at` is that event's time at
 *  most, so the look brings what came after. `madeAt`: when the issue was made, for an import that
 *  stopped and is finished now: its text is Linear's as it was then, so it is finished as of then
 *  (the comments up to then, `linear.at` then), and the look brings any edit, state change or
 *  comment since rather than `linear.at` passing over them. Null when there was nothing to finish;
 *  else what it did, or why it couldn't. */
export async function finishImport(store: Store, issue: Issue, read: LinearIssue, madeAt: string | null = null): Promise<string | null | { refused: string }> {
  if (store.labelOf(issue.id, LINEAR_AT)) return null
  const asOf = madeAt && Date.parse(madeAt) < Date.parse(linearAt(read)) ? madeAt : null
  const li = asOf ? { ...read, updatedAt: asOf, comments: read.comments.filter((c) => Date.parse(c.createdAt) <= Date.parse(asOf)) } : read
  let at = linearAt(li)
  const text = beforeText(li)
  let said: string | null = null
  if (text) {
    try {
      const m = await store.reply(issue.id, text, { [KIND]: KINDS.linear }, `linear:${issue.id}:${li.id}:before`)
      const n = li.comments.length
      if (m.text === text) said = `${n} comment${n === 1 ? "" : "s"} from Linear in its thread`
      else {
        said = "its comments from Linear were in its thread already; those since come with the look"
        if (Date.parse(m.createdAt) < Date.parse(at)) at = m.createdAt
      }
    } catch (err) {
      return { refused: `its comments from Linear didn't go in its thread: ${whyOf(err)}` }
    }
  }
  try {
    await store.label(issue.id, { [LINEAR_AT]: at })
  } catch (err) {
    return { refused: `couldn't note what was read from Linear: ${whyOf(err)}` }
  }
  return said
}
