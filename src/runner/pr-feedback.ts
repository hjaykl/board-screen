// Teammates' feedback on a pull request comes to Jacob with the worker's view (DEV-12718; the rule in
// src/pr-feedback.ts). With its PR ready (the team's), the PR poll (pr-poll.ts) hands each read here:
// when GitHub's newest review, comment or line comment is newer than pr.seen.*, the feedback is read,
// and once it's due (a review at once, loose comments after five quiet minutes) the worker is asked, in
// a turn of its own (pr.view: that turn's turn.at), only for its view: what it would change, what it
// would push back on, and why, touching nothing and answering nothing on GitHub. Its answer is posted
// as an event (kind=pr, event=feedback) with the feedback and the view folded under it, in place of the
// reply its turn would post; pr.seen.* move to what it covered (pr.view.upto), and the issue is his
// (pr.feedback: ● PR #14, a Needs-you row) until he says: `x` sends the work, `a` keeps the PR as it
// is (src/actions.ts). With no worker to ask, the feedback comes to him all the same, saying why.
// Nothing here writes to GitHub.
//
// Restart safety: pr.seen.* move only once the event is posted (keyed by the IDs it covers), so a
// runner stopped before that asks again or posts it once. The message is on its way only in this
// runner's memory until pr.view.sent: a restarted runner that finds pr.view without it drops the turn,
// and the next poll asks again (viewUnasked), as it does for a view whose turn went with no end (a
// resurrect takes turn.at off, DEV-16010). One whose message arrived ends its turn as any other, and
// its end is read from the labels.

import {
  GhError,
  type Pr,
  type Repo,
  repoArg,
} from "../github"
import type { Issue } from "../model"
import {
  anyNewer,
  due,
  feedbackText,
  feedbackWhat,
  type New,
  newFeedback,
  parseSeen,
  parseSubmitted,
  type Seen,
  seenText,
  submittedText,
  viewCounts,
  viewForWorker,
  viewKey,
  viewTail,
  viewText,
} from "../pr-feedback"
import { whyOf } from "../writes"
import type { Ctx } from "./context"
import { originRepo } from "./github"
import { toAgent } from "./messages"
import {
  AUTHOR,
  KIND,
  KINDS,
  type Label,
  labelText,
  PR,
  PR_EVENT,
  PR_FEEDBACK,
  PR_FEEDBACK_LABELS,
  PR_FEEDBACK_WHAT,
  PR_SEEN_COMMENT,
  PR_SEEN_REVIEW,
  PR_STATE,
  PR_URL,
  PR_VIEW,
  PR_VIEW_SENT,
  PR_VIEW_UPTO,
  PR_VIEWING,
  REVIEW,
  TURN,
  UNDELIVERED_LABELS,
  VIEW_CHANGE,
  VIEW_PUSH,
  VIEW_WHAT,
  WAITING_LABELS,
} from "../labels"

/** What the worker has given its view on (pr.seen.*). */
function seenOf(c: Ctx, id: string): Seen {
  const comment = Number.parseInt(c.store.labelOf(id, PR_SEEN_COMMENT) ?? "", 10)
  return { review: parseSubmitted(c.store.labelOf(id, PR_SEEN_REVIEW)), comment: comment > 0 ? comment : null }
}

/** pr.seen.* as `upto` has them; a kind it has nothing of keeps what it had. */
function seenLabels(upto: Seen): Record<string, string> {
  const out: Record<string, string> = {}
  if (upto.review !== null) out[PR_SEEN_REVIEW] = labelText(submittedText(upto.review))
  if (upto.comment !== null) out[PR_SEEN_COMMENT] = String(upto.comment)
  return out
}

/** Whether new feedback would be asked about now: its PR is ready (the team's) and has it, nobody is
 *  at work on it (no turn open, not landing), and no view is asked for or waits for Jacob already.
 *  Feedback that comes meanwhile waits, unseen, until then. */
function free(c: Ctx, issue: Issue): boolean {
  const l = (k: Label) => c.store.labelOf(issue.id, k)
  if (issue.status !== "review" || l(REVIEW) !== "pr" || l(PR_STATE) !== "ready") return false
  if (l(PR_VIEW) !== null || l(PR_FEEDBACK) !== null || l(TURN) !== null) return false
  return !issue.merging && !c.merging.has(issue.id) && !c.prViewing.has(issue.id)
}

/** The PR's address on GitHub. */
const prUrl = (gh: Repo, n: number) => `https://${gh.host}/${gh.owner}/${gh.name}/pull/${n}`

/** The poll read the issue's PR (`pr`, at `now`): new feedback, once due, goes to its worker for a view.
 *  A failed read of it is said once, until one works. */
export async function lookFeedback(c: Ctx, id: string, folder: string, gh: Repo, pr: Pr, now: number) {
  const issue = c.store.find(id)
  if (!issue || !free(c, issue) || pr.state !== "open") return
  const seen = seenOf(c, id)
  if (!anyNewer(pr.newest, seen)) return
  const down = `${folder}#${pr.number}:feedback`
  let n: New
  try {
    n = newFeedback(await c.deps.github.feedback(gh, pr.number), seen)
  } catch (err) {
    if (err instanceof GhError && (err.trouble === "sso" || err.trouble === "rate")) return void (err.first && c.warn(`GitHub: ${err.message}`))
    const why = `couldn't read the feedback on ${repoArg(gh)}#${pr.number}: ${(err as Error).message}`
    if (c.prDown.get(down) !== why) c.warn(`GitHub: ${why}`)
    return void c.prDown.set(down, why)
  }
  c.prDown.delete(down)
  const again = c.store.find(id)
  if (!again || !free(c, again)) return // moved on while GitHub answered
  const when = due(n, now)
  // Nothing a person said (a bot's comment, an approval with nothing written): passed over quietly.
  if (when.at === "none") return seenText(n.upto) === seenText(seen) ? undefined : c.label(id, seenLabels(n.upto))
  if (when.at === "wait") return // a burst of comments: the next poll looks again
  await ask(c, again, gh, pr.number, n)
}

/** Asks the worker for its view of `n`, in a turn of its own (pr.view), in the background, as the
 *  description's ask is: delivering waits while someone types in its prompt. A worker that isn't running,
 *  or a message that doesn't arrive, brings the feedback to Jacob without a view. */
async function ask(c: Ctx, issue: Issue, gh: Repo, number: number, n: New) {
  const what = feedbackWhat(n, number)
  const url = prUrl(gh, number)
  const feedback = feedbackText(n)
  const worker = c.blockOf(issue)
  if (!worker || !c.rows.has(worker)) return noView(c, issue, { number, url, what, feedback, upto: n.upto, why: `${issue.agent ?? "Its agent"} isn't running, so it has no view yet: start it (A) and write to it to ask.` })
  const now = new Date().toISOString()
  c.prViewing.add(issue.id)
  try {
    await c.label(issue.id, { [PR_VIEW]: now, [PR_VIEW_UPTO]: seenText(n.upto), [PR_FEEDBACK_WHAT]: labelText(what), [TURN]: now }, [
      PR_VIEW_SENT,
      ...UNDELIVERED_LABELS,
      ...WAITING_LABELS,
    ])
  } catch (err) {
    c.prViewing.delete(issue.id)
    throw err
  }
  c.log(`asking ${issue.key}'s agent for its view of ${what}`)
  void toAgent(c, worker, viewForWorker({ what, url, feedback }))
    .then(
      async () => {
        if (c.store.labelOf(issue.id, PR_VIEW) === now) await c.label(issue.id, { [PR_VIEW_SENT]: now })
      },
      async (err) => {
        c.fail(`couldn't ask ${issue.key}'s agent for its view of the feedback on PR #${number}, so it's yours without one: ${(err as Error).message}`)
        if (c.store.labelOf(issue.id, PR_VIEW) !== now) return
        const off = c.store.labelOf(issue.id, TURN) === now ? [TURN] : []
        await noView(c, issue, { number, url, what, feedback, upto: n.upto, why: `It couldn't be asked: ${(err as Error).message}.` }, off)
      },
    )
    .catch((e) => c.fail(`couldn't label ${issue.key} after asking its agent for its view of the feedback: ${whyOf(e)}`))
    .finally(() => c.prViewing.delete(issue.id))
}

type Asked = { number: number; url: string; what: string; feedback: string; upto: Seen }

/** The feedback comes to Jacob without a view (`why`): the event, then pr.seen.* and his. */
async function noView(c: Ctx, issue: Issue, o: Asked & { why: string }, off: readonly Label[] = []) {
  const agent = issue.agent ?? "its agent"
  await c.reply(issue.id, viewText({ ...o, agent, view: null }), eventLabels(o, "no view"), viewKey(issue.id, o.number, o.upto))
  await toJacob(c, issue.id, o.upto, o.what, off)
}

function eventLabels(o: Pick<Asked, "number" | "url" | "what">, tail: string, counts: { change: number; push: number } | null = null): Record<string, string> {
  return {
    [AUTHOR]: "runner",
    [KIND]: KINDS.pr,
    [PR]: String(o.number),
    [PR_EVENT]: "feedback",
    [PR_URL]: o.url,
    [VIEW_WHAT]: labelText(`${o.what} · ${tail}`),
    ...(counts ? { [VIEW_CHANGE]: String(counts.change), [VIEW_PUSH]: String(counts.push) } : {}),
  }
}

/** pr.seen.* move to what the view covered and, while its PR still has it, the issue is his: a
 *  Needs-you row until his `x` or `a`. Moved on meanwhile (back to work, Done), it isn't, and the view
 *  stays in the thread. The view's labels go in the same write. */
function toJacob(c: Ctx, id: string, upto: Seen, what: string, off: readonly Label[] = []) {
  const issue = c.store.find(id)
  const still = issue?.status === "review" && c.store.labelOf(id, REVIEW) === "pr"
  return c.label(id, { ...seenLabels(upto), ...(still ? { [PR_FEEDBACK]: new Date().toISOString(), [PR_FEEDBACK_WHAT]: labelText(what) } : {}) }, [
    ...off,
    ...(still ? [] : PR_FEEDBACK_LABELS),
    ...PR_VIEWING,
  ])
}

/** The turn the worker gave its view in has ended (`text` its answer, empty when its tab closed with
 *  none): posted as the view's event, in place of its reply, the feedback read again from GitHub to
 *  fold under it (or, when GitHub doesn't answer, said so: the PR has it). `moved`: a new turn opened
 *  meanwhile (Jacob wrote), which stays open. */
export async function viewed(c: Ctx, issue: Issue, text: string, moved: boolean) {
  const number = Number.parseInt(c.store.labelOf(issue.id, PR) ?? "", 10)
  const upto = parseSeen(c.store.labelOf(issue.id, PR_VIEW_UPTO)) ?? seenOf(c, issue.id)
  const off = moved ? [] : [TURN]
  if (!(number > 0)) return c.label(issue.id, {}, [...PR_VIEWING, ...off])
  const gh = await originRepo(c.repoOf(issue))
  const url = gh ? prUrl(gh, number) : `PR #${number}`
  let feedback: string
  try {
    if (!gh) throw new Error("its repo's origin isn't on GitHub")
    feedback = feedbackText(newFeedback(await c.deps.github.feedback(gh, number), seenOf(c, issue.id), upto))
  } catch (err) {
    feedback = `(GitHub didn't give the feedback again: ${(err as Error).message}. gx opens the PR.)`
  }
  const what = c.store.labelOf(issue.id, PR_FEEDBACK_WHAT) ?? `feedback on PR #${number}`
  const agent = issue.agent ?? "its agent"
  const counts = text.trim() ? viewCounts(text) : null
  const tail = text.trim() ? viewTail(agent, counts) : "no view"
  const o = { number, url, what, feedback, upto }
  await c.reply(issue.id, viewText({ ...o, agent, view: text, why: `${agent}'s tab closed before it gave its view.` }), eventLabels(o, tail, counts), viewKey(issue.id, number, upto))
  c.log(`${issue.key}: ${what} · ${tail}`)
  await toJacob(c, issue.id, upto, what, off)
}

/** Drops a view under way (its turn replaced by another, review 1): pr.seen.* never moved, so the next
 *  poll asks again once the worker is free. */
export const dropView = (c: Ctx, id: string) => c.label(id, {}, [PR_FEEDBACK_WHAT, ...PR_VIEWING])

/** A view whose turn will never end, dropped so the next poll asks again (pr.seen.* never moved). Each
 *  look. Either its message never arrived: asked by a runner that stopped first (pr.view without
 *  pr.view.sent, and not on its way from this runner). Or its turn is gone with no other open: a
 *  resurrect with nothing unsent from Jacob takes turn.at off (DEV-16010), so no turn ends to post the
 *  view or drop it. Not while a message he wrote as it came back waits to go (catchUps): its turn is
 *  the one whose end drops the view. */
export function viewUnasked(c: Ctx) {
  for (const issue of c.store.issues()) {
    const at = c.store.labelOf(issue.id, PR_VIEW)
    if (at === null || c.prViewing.has(issue.id)) continue
    const sent = c.store.labelOf(issue.id, PR_VIEW_SENT) === at
    const turn = c.store.labelOf(issue.id, TURN)
    if (sent && (turn !== null || c.catchUps.has(issue.id))) continue
    c.prViewing.add(issue.id) // until the labels are written, so it's done once
    void c
      .label(issue.id, {}, [PR_FEEDBACK_WHAT, ...PR_VIEWING, ...(turn === at ? [TURN] : [])])
      .then(() => c.log(sent ? `${issue.key}'s agent's turn ended before it gave its view of the feedback (its tab came back): asking again` : `${issue.key}'s agent was never asked for its view of the feedback (the runner stopped): asking again`))
      .catch((err) => c.fail(`couldn't drop ${issue.key}'s unasked view of the feedback: ${whyOf(err)}`))
      .finally(() => c.prViewing.delete(issue.id))
  }
}
