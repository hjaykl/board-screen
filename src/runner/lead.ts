// The lead's run (DEV-135; src/lead.ts has the rule, the facts and the brief): when Jacob asks
// (`issue lead`), one short turn of the config's `lead` profile in a tab `lead` in the runner's Rex
// session, in the config's cwd with no worktree: it reads the board through `issue` and changes nothing
// but by `issue suggest`. Its answer is posted in its thread as author=lead, keyed by the run. One at a
// time, and counted in no project's `agents`: it is no issue's agent.
//
// Starting, following, posting and counting are a short run's (src/runner/short-run.ts), as the keeper's
// are: this gives it the lead's root and lead.* labels, its brief, folder and session, and its words.

import {
  LEAD_LIMIT,
  LEAD_TRIES,
} from "../lead"
import { readBrief } from "../lead-read"
import {
  AUTHOR,
  LEAD_AT,
  LEAD_BLOCK,
  LEAD_FAILED,
  LEAD_OPENED,
  LEAD_POSTED,
} from "../labels"
import { RUNNER_SESSION } from "../start"
import { persist } from "../writes"
import {
  type Ctx,
  ISSUE_CLI,
} from "./context"
import { blockedNow } from "./keeper"
import {
  askedRun,
  followRun,
  type Run,
  type Tab,
} from "./short-run"
import { startFacts } from "./starts"

/** A look's step: follow the lead while it runs, and post its answer once its turn has ended. */
export function followLead(c: Ctx, now = Date.now()) {
  const lead = c.store.lead()
  if (lead) followRun(c, runOf(c, lead.id), now)
}

/** Jacob asked what's next: its thread is made when this is the first time, and it runs unless it is at
 *  it already, which it throws. */
export async function askedLead(c: Ctx) {
  const lead = await persist(() => c.store.leadThread(), c.deps.waits)
  return askedRun(c, runOf(c, lead.id), tabOf(c))
}

/** The lead's run, as a short run: its thread's root and its lead.* labels, its answer posted there
 *  (author=lead, keyed by the run), and its words. */
const runOf = (c: Ctx, root: string): Run => ({
  root,
  labels: { at: LEAD_AT, block: LEAD_BLOCK, failed: LEAD_FAILED, opened: LEAD_OPENED, posted: LEAD_POSTED },
  limit: LEAD_LIMIT,
  tries: LEAD_TRIES,
  starts: c.leadStarts,
  key: "lead",
  post: async (text, at) => {
    await c.reply(root, text, { [AUTHOR]: "lead" }, `lead:${root}:${at}`)
  },
  words: {
    reply: "the lead's answer",
    one: "an answer",
    who: "the lead",
    tab: "the lead's tab",
    justOpened: "the lead's tab just opened",
    doing: "to say what's next",
    job: "lead",
    busy: "the lead is already at it",
    again: "when you ask",
  },
})

/** Its tab: the config's lead profile (else the default one), in the runner's own session and the
 *  config's cwd, briefed with the board as it is once its run's start is on it. */
const tabOf = (c: Ctx): Tab => ({
  profile: c.config.lead ?? c.config.defaultProfile ?? Object.keys(c.config.profiles)[0] ?? "",
  label: "lead",
  session: RUNNER_SESSION(),
  folder: () => c.config.cwd,
  brief: () =>
    readBrief(c.store, {
      blocked: blockedNow(c),
      cli: ISSUE_CLI,
      log: c.config.log?.channel ?? null,
      profiles: Object.keys(c.config.profiles),
      start: startFacts(c),
    }),
})
