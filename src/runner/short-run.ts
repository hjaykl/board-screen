// A short run (DEV-16994, step 4 of docs/proposals/lead.md): one agent's short turn in a tab of its
// own, followed by labels on a thread's root, its last reply posted once, its tab closed, its failures
// counted. The project keeper's runs are these (src/runner/keeper.ts: when one is due, its facts, its
// brief, what it posts), and so are the lead's (src/runner/lead.ts, DEV-135), so it doesn't copy what
// DEV-100 and DEV-14132 got right (a slow start, a failed read, an agent that always fails).
//
// What the runs differ in is given (Run, Tab): the root, the label names, how long a run may take, the
// brief, the folder and Rex session, how the reply is posted, and what it is called in what the runner
// says. The work in flight stays on the context (a start in Run.starts, a reply in c.posting), so
// idle() waits for it.
//
// Restart safety: the run's start is on the root before its tab opens, its pane as soon as that has
// opened, and the reply is keyed by the run's start, so a restarted runner follows a run it started and
// never posts its reply twice.

import type { Label } from "../labels"
import {
  runsFailed,
  runWrites,
} from "../short-run"
import {
  judge,
  TURN_ENDS_AFTER_GONE,
} from "../turns"
import {
  forGood,
  whyOf,
} from "../writes"
import type { Ctx } from "./context"

/** The board takes a message of at most 10,000 characters: a longer reply is cut, not refused. */
const REPLY_MAX = 10_000

/** A run's labels on its root: its pane while it writes (block) and when that was written (opened),
 *  when its last run started (at), the runs in a row that posted nothing (failed), and the start of the
 *  last run that posted (posted). */
export type RunLabels = { at: Label; block: Label; failed: Label; opened: Label; posted: Label }

/** What the runner says about a run, as whole phrases, so each kind of run keeps its own words. */
export type RunWords = {
  /** what it writes, owned: "p's update" */
  reply: string
  /** what it writes, as one: "an update" */
  one: string
  /** the run: "p's keeper" */
  who: string
  /** its tab: "p's keeper tab" */
  tab: string
  /** its tab, when the board refused the pane's label: "the keeper's tab just opened for p" */
  justOpened: string
  /** in the log's "started <profile> …": "keeping p" */
  doing: string
  /** in "no agent profile named <profile> to …": "keep projects" */
  job: string
  /** when one asked for runs while another writes: "the keeper is already writing p's update" */
  busy: string
  /** when it runs again after `tries` that posted nothing: "when an issue lands, or when you press u" */
  again: string
}

export type Run = {
  /** the board item whose labels follow the run (a project's root) */
  root: string
  labels: RunLabels
  /** how long a run may take before its tab is closed with nothing posted (ms) */
  limit: number
  /** after this many runs in a row that posted nothing, the runner says it runs again only `again` */
  tries: number
  /** the starts in flight, on the context, and this run's key among them */
  starts: Map<string, Promise<void>>
  key: string
  /** labels written with its start, before its tab opens: the keeper's morning run's keeper.day and
   *  keeper.facts (DEV-14017), so a restart doesn't run it twice; the lead's lead.facts, and its morning
   *  brief's lead.day and lead.morning, which is the run's start (DEV-145), so given it. None unless it
   *  says. */
  marks?: Record<string, string> | ((at: string) => Record<string, string>)
  /** labels written with its pane, once its tab has opened: the lead's lead.asked (DEV-149), which says
   *  what Jacob wrote is in hand, so a start that never got a tab (the runner stopped, the spawn failed)
   *  leaves it due. None unless it says. */
  withPane?: Record<string, string>
  /** posts its reply, keyed by the run's start (`at`) so that posting it again is harmless; throws
   *  what the board said */
  post: (text: string, at: string) => Promise<void>
  words: RunWords
}

/** Where and how a run's tab opens. `brief` and `folder` are worked out once its start is on the
 *  board, so what happens meanwhile is in this run's brief or the next, never in neither. */
export type Tab = {
  profile: string
  label: string
  session: string
  brief: () => Promise<string>
  folder: () => string
}

/** When the run's tab opened: its opened label, else (one started before there was that label) its
 *  run's start. */
const openedOf = (c: Ctx, run: Run) => c.store.labelOf(run.root, run.labels.opened) ?? c.store.labelOf(run.root, run.labels.at)

/** Starts a run: the profile, in a tab of its own (one at a time, c.openTab). Its start is on the
 *  board before anything else, so a start that fails counts as a run for when the next is due. */
export function startRun(c: Ctx, run: Run, tab: Tab): Promise<void> {
  const started = (async () => {
    const profile = c.config.profiles[tab.profile]
    if (!profile) throw new Error(`no agent profile named ${tab.profile} to ${run.words.job}`)
    const at = new Date().toISOString()
    await c.label(run.root, { ...(typeof run.marks === "function" ? run.marks(at) : run.marks), [run.labels.at]: at })
    const brief = await tab.brief()
    const opened = await c.openTab(() => c.deps.spawn({ profile, cwd: tab.folder(), label: tab.label, brief, session: tab.session }))
    try {
      // When its tab opened, for the grace Rex has to list it: the start before it may be slow.
      await c.label(run.root, { ...run.withPane, [run.labels.block]: opened.block_id, [run.labels.opened]: new Date().toISOString() })
    } catch (err) {
      // Nobody would follow it: its tab goes again.
      await c.deps.closeTab(opened.block_id, opened.session_id).catch((e) => c.fail(`couldn't close ${run.words.justOpened}: ${(e as Error).message}`))
      throw err
    }
    c.log(`started ${tab.profile} ${run.words.doing}`)
  })()
  run.starts.set(run.key, started)
  return started.finally(() => run.starts.delete(run.key))
}

/** A run asked for (`u`): whatever the hour, unless one is writing already, which it throws. One whose
 *  tab is gone is replaced. */
export async function askedRun(c: Ctx, run: Run, tab: Tab) {
  const block = c.store.labelOf(run.root, run.labels.block)
  if (runWrites(block, openedOf(c, run), (b) => c.rows.has(b)) || run.starts.has(run.key)) throw new Error(run.words.busy)
  if (block) await c.label(run.root, {}, [run.labels.block, run.labels.opened]) // its tab is gone: a new run replaces it
  return startRun(c, run, tab)
}

/** A look's step for a run whose pane is labelled: its turn, followed as a reviewer's is. When it ends
 *  (or has run past its limit, or its tab is gone), what it wrote is posted. A pane Rex doesn't list
 *  is gone only once its tab opened TURN_ENDS_AFTER_GONE ago, counted from its opened label, not the
 *  run's start (DEV-14132). */
export function followRun(c: Ctx, run: Run, now: number) {
  const block = c.store.labelOf(run.root, run.labels.block)
  if (!block || c.posting.has(block)) return
  const row = c.rows.get(block)
  const at = c.store.labelOf(run.root, run.labels.at) ?? ""
  const state = row ? (row.state ?? "idle") : "gone"
  const over = now - Date.parse(at) > run.limit
  if (!over) {
    if (state === "gone" ? now - Date.parse(openedOf(c, run) ?? "") <= TURN_ENDS_AFTER_GONE : judge({ turnAt: at, state, since: row?.since, now }) !== "end") return
  }
  c.posting.add(block)
  void ended(c, run, block, over && state !== "done" ? "over" : state, at, over)
    .catch((err) => c.fail(`couldn't post ${run.words.reply}: ${whyOf(err)}`))
    .finally(() => c.posting.delete(block))
}

/** The run finished: its last reply, when its turn ended done, is posted (Run.post, keyed by the run
 *  so it's posted once), and the run is marked as the one that posted. Its tab closes. Ended any other
 *  way (its tab gone, an error, past its time), nothing is posted, since what it last said may be a
 *  half-done turn or an error, and the runner says why. A reply the board will never take is said and
 *  dropped; one it can't take just then is tried again by the next look, and so is a reply that
 *  couldn't be read (a Rex timeout), until the run is past its limit (DEV-14132). A run that posted
 *  nothing counts in its failed label; at `tries` in a row the runner says when it runs again. */
async function ended(c: Ctx, run: Run, block: string, state: string, at: string, over: boolean) {
  const { labels, words } = run
  let text = ""
  let unread = ""
  if (state === "done") {
    try {
      text = (await c.deps.answer(block)).trim()
    } catch (err) {
      const why = (err as Error).message
      // Its labels stay, so the next look reads it again.
      if (!over) return c.fail(`couldn't read ${words.reply} (${why}): the next look tries again`)
      unread = why
    }
  }
  const close = () => c.deps.closeTab(block, c.rows.get(block)?.session_id).catch((err) => c.fail(`couldn't close ${words.tab}: ${(err as Error).message}`))
  let posted = false
  if (text) {
    const reply = text.length > REPLY_MAX ? `${text.slice(0, REPLY_MAX - 1)}…` : text
    try {
      await run.post(reply, at)
      posted = true
      c.log(`posted ${words.reply}`)
    } catch (err) {
      if (!forGood(err)) throw err // its labels stay, so the next look posts it
      c.fail(`the board refused ${words.reply}: ${whyOf(err)}`)
    }
  }
  const failed = posted ? 0 : runsFailed(c.store.labelOf(run.root, labels.failed)) + 1
  const stopped = `it has posted nothing ${failed} runs in a row, so it runs again ${words.again}`
  const stops = failed >= run.tries ? `; ${stopped}` : ""
  if (!text)
    c.fail(
      state === "over"
        ? `${words.who} ran past ${run.limit / 60_000} minutes without ${words.one}, so its tab was closed${stops}`
        : `${words.who} ended without ${words.one} (${unread ? `its transcript couldn't be read: ${unread}` : state === "gone" ? "its tab closed" : state === "error" ? "it stopped with an error" : "nothing to read in its transcript"})${stops}`,
    )
  else if (stops) c.fail(`${words.who}: ${stopped}`) // the board refused what it wrote
  await c.label(run.root, posted ? { [labels.posted]: at } : { [labels.failed]: String(failed) }, posted ? [labels.block, labels.failed, labels.opened] : [labels.block, labels.opened])
  if (state !== "gone") await close()
}
