// What the lead's brief reads of the board (DEV-135): the store's side of src/lead.ts's facts, which stay
// pure. The runner reads them for a run (src/runner/lead.ts), and `issue lead --brief` to print the brief
// and run nothing, so both are given the same.

import {
  leadBrief,
  type LeadFacts,
  leadFacts,
} from "./lead"
import { askedOf } from "./lead-asked"
import {
  leadKey,
  newestOf,
} from "./lead-morning"
import type { Lead } from "./lead-thread"
import {
  dayOf,
  daysBefore,
  type LogEntry,
  toEntry,
} from "./log"
import type { Reply } from "./model"
import type { StartFacts } from "./starting"
import type { Store } from "./store"
import { worldOf } from "./suggestions"
import { todoWaiters } from "./todos"

/** What readBrief() is told: a field a line, in name order. */
type ReadBriefOptions = {
  /** The run's lead.asked (DEV-149): what Jacob wrote that it answers. Left out for a morning run. */
  asked?: string | null
  /** The issues whose agent waits at a question in its tab, from the panes listed last. */
  blocked: Map<string, { msg: string; since: string }>
  /** The `issue` command the brief names. */
  cli: string
  /** A focus note to brief it with in place of Jacob's (`issue lead --brief --focus`). */
  focus?: string
  /** The log's channel; null when the config has none. */
  log: string | null
  now?: number
  /** The config's profiles. */
  profiles: readonly string[]
  start: StartFacts
}

/** What an asked run answers now (its lead.asked, DEV-149): the id of Jacob's newest message in the lead's
 *  thread with no answer, read from the board when the thread isn't held yet; null when there is none. */
export async function readAsked(store: Store): Promise<string | null> {
  const lead = store.lead()
  return lead ? askedOf(await store.thread(lead.id)) : null
}

/** The lead's brief, from the board as it is now. A log that can't be read is said in it: the rest of the
 *  board is worth an answer without it. A thread that can't be read throws. `morning`: it is the morning
 *  brief (DEV-145). */
export async function readBrief(store: Store, o: ReadBriefOptions & { morning?: boolean }): Promise<string> {
  const { facts } = await readFacts(store, o)
  return leadBrief({ cli: o.cli, facts, ...(o.morning ? { morning: true } : {}) })
}

/** The hash of what the brief is counted from that lead.facts keeps (DEV-145, leadKey), and the newest
 *  log entry or accept or drop it reads (newestOf), so a morning where nothing changed since the lead's
 *  last answer is skipped. */
export async function readKey(store: Store, o: ReadBriefOptions): Promise<{ key: string; newest: string | null }> {
  const { facts, logNewest } = await readFacts(store, o)
  return { key: leadKey(facts), newest: newestOf(facts, logNewest) }
}

/** The lead's facts from the board, and when the newest entry of the log they read was written. */
async function readFacts(store: Store, o: ReadBriefOptions): Promise<{ facts: LeadFacts; logNewest: string | null }> {
  const now = o.now ?? Date.now()
  const held = store.lead()
  const replies: Reply[] = held ? await store.thread(held.id) : []
  const lead: Lead | null = o.focus !== undefined ? { id: held?.id ?? "", focus: o.focus, focusAt: new Date(now).toISOString() } : held
  const log = await readLog(store, o.log, now)
  const facts = leadFacts({
    ...(o.asked !== undefined ? { asked: o.asked } : {}),
    blocked: o.blocked,
    issues: store.issues(),
    lead,
    log,
    milestones: store.milestones(),
    now,
    projects: store.projects(),
    replies,
    start: o.start,
    suggestions: store.suggestions(),
    todos: store.todos(),
    waiters: (id) => todoWaiters(store, id),
    world: worldOf(store, o.profiles, now),
  })
  const logNewest = "unread" in log ? null : log.reduce<string | null>((a, e) => (a === null || e.at > a ? e.at : a), null)
  return { facts, logNewest }
}

/** Today's and yesterday's entries, or why they couldn't be read. */
async function readLog(store: Store, channel: string | null, now: number): Promise<LogEntry[] | { unread: string }> {
  if (!channel) return []
  const today = dayOf(new Date(now))
  try {
    const days = await Promise.all([daysBefore(today, 1), today].map((d) => store.logEntries(channel, d)))
    return days.flatMap((d) => d ?? []).flatMap((m) => toEntry(m) ?? [])
  } catch (err) {
    return { unread: (err as Error).message }
  }
}
