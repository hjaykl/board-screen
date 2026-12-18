// Resurrecting a stopped agent (DEV-96; DEV-10480, out of src/runner.ts): its tab closed, it opens
// again in the same conversation (its resume record, label resume), told what Jacob wrote meanwhile
// (after label sent.upto). That includes a Done issue's agent, which Done's clear-up closed (DEV-828):
// it comes back told the issue is Done. What he writes while it comes back is sent once its pane is
// listed (catchUp). src/resurrect.ts has the resume line and the words.

import {
  mkdirSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { hookFlags } from "../agents"
import {
  type Issue,
  sessionName,
} from "../model"
import { prMerged } from "../pr-state"
import { stateDir } from "../requests"
import {
  catchUp as catchUpText,
  doneBrief,
  doneWhere,
  inPane,
  isShell,
  parseResume,
  resumeShell,
  unsent,
} from "../resurrect"
import { forGood } from "../writes"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  ISSUE_CLI,
  onceStarted,
} from "./context"
import {
  message,
  onItsWay,
  type Opened,
  opening,
} from "./messages"
import { checkout } from "./worktree"
import {
  BACK,
  BRANCH,
  LEFTOVER,
  LEFTOVER_AT,
  PR_BRANCH,
  RESUME,
  REX_BLOCK,
  SEEN,
  SENT_UPTO,
  START_LABELS,
  STATUS,
  TURN,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
} from "../labels"

const CATCH_UP_FOR = 120_000 // how long a resurrected agent's pane may take to be listed, for what Jacob wrote meanwhile

/** Resurrects the issue's agent whose tab closed, in the same conversation: its resume command
 *  (label resume) in a new tab named after the issue, in the project's session and the issue's
 *  worktree (made again, and set up, when it's gone), told what Jacob wrote while it was down.
 *  A pane that's still open is only brought into view. In the background, as a start is. */
export function resurrect(c: Ctx, issue: Issue, repo: string) {
  // Jacob wrote again while it's coming back (a Done issue's agent comes back on every write,
  // DEV-828): that message goes to it once it's up (catchUp), not to a second one.
  // So does one written after it came back but before Rex lists its new pane.
  if (c.starts.has(issue.id) || c.catchUps.has(issue.id)) return void c.log(`${issue.key}'s agent is already coming back: what Jacob wrote meanwhile goes to it once it's up`)
  const job = resurrectAgent(c, issue, repo)
    .then(() => void c.catchUps.set(issue.id, Date.now()))
    .catch((err) => c.fail(`couldn't resurrect ${issue.key}'s agent: ${(err as Error).message}`))
    .finally(() => c.starts.delete(issue.id))
  c.starts.set(issue.id, job)
}

/** Sends each just-resurrected agent what Jacob wrote after its first message was made (while
 *  its worktree was set up and its tab opened): his replies after sent.upto, once its pane is
 *  listed, as a message he sent (a turn, sent.upto moved on). */
export async function catchUp(c: Ctx, now = Date.now()) {
  for (const [id, since] of c.catchUps) {
    const issue = c.store.find(id)
    const block = issue ? c.blockOf(issue) : null
    if (!issue || !block || now - since > CATCH_UP_FOR) {
      c.catchUps.delete(id)
      continue
    }
    if (!c.rows.has(block)) continue
    // Forgotten only once the board has taken it: a look that can't read or label leaves it to the next.
    let missed: ReturnType<typeof unsent>
    let turn: Opened
    try {
      missed = unsent(await c.store.thread(id), c.store.labelOf(id, SENT_UPTO))
      turn = opening(c, id, new Date(now).toISOString(), true)
      if (missed.length) await c.store.label(id, { [TURN]: turn.opened }, [...WAITING_LABELS, ...UNDELIVERED_LABELS])
    } catch (err) {
      if (forGood(err)) c.catchUps.delete(id)
      await c.notTaken(issue, `catch-up:${id}:${since}`, `send ${issue.key}'s agent what you wrote while it came back`, err)
      continue
    }
    c.catchUps.delete(id)
    if (!missed.length) continue
    const text = missed.map((m) => m.text.trim()).join("\n\n")
    onItsWay(c, id, turn)
    void message(c, issue, block, { kind: "send", issue: id, text, upto: missed.at(-1)!.id }, turn).catch((err) => c.fail(`couldn't send ${issue.key} a message: ${(err as Error).message}`))
    c.log(`sent ${issue.key}'s agent ${missed.length} message${missed.length === 1 ? "" : "s"} written while it came back`)
  }
}

async function resurrectAgent(c: Ctx, issue: Issue, repo: string) {
  const block = c.blockOf(issue)
  // Only a pane its agent still runs in is brought into view. One left at a shell (the agent
  // exited, or Rex restored the pane without it) gets the resume line typed in, below.
  if (block && c.rows.has(block)) {
    await c.deps.focusBlock(block)
    return c.log(`${issue.key}'s agent is still running: brought it into view`)
  }
  const command = parseResume(c.store.labelOf(issue.id, RESUME))
  if (!command) throw new Error("it has no conversation to resume (A re-assigns it)")
  c.mustHaveRepo(issue)
  const branch = c.store.labelOf(issue.id, BRANCH)
  // A Done issue's (DEV-828) comes back on its branch while that's there, else in the main checkout.
  const done = issue.status === "done"
  const where = done ? doneWhere(!!branch && (await worktrees.hasBranch(repo, branch))) : branch ? "worktree" : null
  const wt = where === "worktree" ? await checkout(c, issue, repo, branch!, c.store.parentBranchOf(issue), "the agent") : null
  const home = where === "main" ? await worktrees.mainCheckout(repo).catch(() => repo) : repo
  const replies = await c.store.thread(issue.id)
  const missed = unsent(replies, c.store.labelOf(issue.id, SENT_UPTO))
  // With pull requests on, a PR that merged is merged whatever git's ancestry says (DEV-12694): a
  // rebase or squash merge leaves the branch's commits off main.
  const prs = c.stagesFor(issue).prs
  const prDone = prs && prMerged(issue.pr, replies, Number(c.store.labelOf(issue.id, PR_BRANCH)) || null)
  const unmerged = done && branch && where === "worktree" && !prDone ? ((await worktrees.unmerged(repo, branch, null, prs).catch(() => null))?.commits ?? 0) : 0
  const text =
    done && missed.length
      ? doneBrief({
          branch,
          cli: ISSUE_CLI,
          dir: wt?.path ?? home,
          key: issue.key,
          messages: missed,
          private: c.privateFor(issue),
          unmerged,
          where: where!,
        })
      : catchUpText(missed)
  let file: string | null = null
  if (text) {
    const dir = join(c.stateDir ?? stateDir(), "prompts")
    mkdirSync(dir, { recursive: true })
    file = join(dir, `${issue.id}-${Date.now()}.md`)
    writeFileSync(file, text)
  }
  const dir = wt?.path ?? home
  const line = resumeShell([...command, ...hookFlags(command[0]!, c.stateDir ?? stateDir())], file)
  // Typed into its old pane only when a shell runs in front there; an agent Rex's list missed, any
  // other program, or not knowing gets a new tab, and the old pane is left as it is.
  const atShell = !!block && isShell(await c.deps.foreground(block).catch(() => null))
  const reused = atShell && (await c.deps.typeInto(block!, inPane(dir, line)))
  const r = reused ? { block_id: block! } : await c.openTab(() => c.deps.resume({ agent: command[0]!, cwd: dir, label: issue.key, line, session: sessionName(issue, c.parentOf(issue)) }))
  // Its first message opens a turn, as a sent one does; without one it waits for Jacob.
  const upto = missed.at(-1)?.id
  const status = onceStarted(issue.status)
  // A Done issue's (DEV-828) is labelled back, so what it answers comes to Home though it stays Done,
  // and seen.at says Jacob was just there (he wrote), which is what its quiet while counts from.
  const set = {
    ...(done ? { [BACK]: "yes", [SEEN]: new Date().toISOString() } : {}),
    [REX_BLOCK]: r.block_id,
    ...(upto ? { [SENT_UPTO]: upto } : {}),
    [STATUS]: status,
    ...(text ? { [TURN]: new Date().toISOString() } : {}),
  }
  const unset = [
    ...(done ? [LEFTOVER, LEFTOVER_AT] : []),
    ...(text ? [] : [TURN]),
    ...START_LABELS, // a new agent that didn't start no longer matters: the old one is back
    ...UNDELIVERED_LABELS, // a failed delivery is old news: the agent's told afresh
    ...(text ? WAITING_LABELS : []),
  ]
  // Its old pane isn't the runner's to close, whatever the board says.
  await (reused ? c.label(issue.id, set, unset) : c.attach(issue, r, set, unset))
  c.log(`resurrected ${issue.key}'s agent${reused ? " in its open pane" : ""}${missed.length ? `, with ${missed.length} message${missed.length === 1 ? "" : "s"} from while it was down` : ""}`)
}
