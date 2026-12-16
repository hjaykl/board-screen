// What agents spent, for the screen (DEV-16807): a finished issue's, for its thread's header and its
// landing's line, and the month so far, for Home. Counted from the transcripts on disk (src/spend.ts),
// after the frame that asks (a frame never waits for a read), and kept a while: an issue's for a
// minute, the month's for five. What src/usage.ts read is kept in the state folder, so only a
// transcript's new lines are read again; the first look on a machine reads them all, once.

import {
  useRef,
  useState,
} from "react"
import {
  addSpend,
  type Budgets,
  issueSpendText,
  monthText,
  noSpend,
  type Spend,
  spendText,
} from "../cost"
import type { Issue } from "../model"
import {
  boardSpend,
  issueSpend,
  placeOf,
  type SpendConfig,
  thisMonth,
} from "../spend"
import type { Store } from "../store"
import { saveUsage } from "../usage"

/** How long an issue's spend and the month's are kept before they are counted again. */
const ISSUE_EVERY = 60_000
const MONTH_EVERY = 5 * 60_000

export type SpendLines = {
  /** A Done issue's spend: the header's words (`~$2.40 (review ~$0.60)`) and the landing line's
   *  (`~$2.40`); nulls for an issue that isn't Done, or before it is counted. */
  issue: (i: Issue) => { header: string | null; done: string | null }
  /** Home's month so far (`this month ~$84 of $300 · $216 left · Copilot ~412 credits`), or null. */
  month: () => string | null
}

export function useSpend(p: { store: Store; config: SpendConfig & { budgets?: Budgets } }): SpendLines {
  const [, bump] = useState(0)
  const issues = useRef(new Map<string, { at: number; header: string | null; done: string | null }>())
  const month = useRef<{ at: number; text: string | null } | null>(null)
  const pending = useRef(new Set<string>())
  /** `work` once, after this frame; the screen draws again when what it shows changed. A read that
   *  fails is only a figure not shown: the transcripts are Claude Code's and pi's, and may be
   *  mid-write. */
  const later = (key: string, work: () => boolean) => {
    if (pending.current.has(key)) return
    pending.current.add(key)
    setTimeout(() => {
      let changed = false
      try {
        changed = work()
      } catch {
        // tried again when next asked
      } finally {
        pending.current.delete(key)
        if (changed) bump((n) => n + 1)
      }
    }, 0)
  }
  return {
    issue: (i) => {
      if (i.status !== "done") return { header: null, done: null }
      const had = issues.current.get(i.id)
      if (!had || Date.now() - had.at > ISSUE_EVERY)
        later(`issue:${i.id}`, () => {
          const byId = new Map(p.store.issues().map((x) => [x.id, x]))
          const s = issueSpend(placeOf(p.store, p.config, i, byId))
          saveUsage()
          const now = { at: Date.now(), header: issueSpendText(s), done: spendText(addSpend(addSpend(noSpend(), s.worker), s.reviewer)) }
          issues.current.set(i.id, now)
          return now.header !== (had?.header ?? null) || now.done !== (had?.done ?? null)
        })
      return had ? { header: had.header, done: had.done } : { header: null, done: null }
    },
    month: () => {
      const had = month.current
      if (!had || Date.now() - had.at > MONTH_EVERY)
        later("month", () => {
          month.current = { at: Date.now(), text: monthLine(boardSpend(p.store, p.config, thisMonth()), p.config.budgets) }
          return month.current.text !== (had?.text ?? null)
        })
      return had?.text ?? null
    },
  }
}

/** Home's words for the month: the API's, then Copilot's, after `this month`. */
function monthLine(s: Spend, budgets?: Budgets): string | null {
  const m = monthText(s, budgets)
  const parts = [m.api, m.copilot].filter(Boolean)
  return parts.length ? `this month ${parts.join(" · ")}` : null
}
