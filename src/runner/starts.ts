// Starting work (DEV-366; DEV-10480, out of src/runner.ts). A only assigns (label agent). On every
// look the runner starts the agent of each issue in Todo that is assigned, has no agent and nothing
// open it waits on, a few per project at once (its root's label agents, default 3; and its repo's cap,
// agents on its entry in the config, when it has one: DEV-16777), the current
// milestone's first and then oldest first (DEV-13974), briefed with what its finished blockers did.
// Reviewers count against the same limit, and a review waiting for room goes first (DEV-13287,
// src/runner/reviews.ts). src/starting.ts has the rule and the brief.

import {
  inOrder,
  type Issue,
  milestoneOf,
  milestoneRank,
  projectOf,
  sessionName,
} from "../model"
import {
  type BlockerWork,
  landedCommits,
  maxAgents,
  type StartFacts,
  toStart,
  wentFirst,
  workerBrief,
} from "../starting"
import { whyOf } from "../writes"
import * as worktrees from "../worktrees"
import {
  type Ctx,
  ISSUE_CLI,
  onceStarted,
  waitsForYou,
} from "./context"
import {
  branchFor,
  checkout,
} from "./worktree"
import {
  AGENT,
  AGENTS,
  BRANCH,
  KINDS,
  RESUME,
  REVIEW_BLOCK,
  REX_BLOCK,
  SENT_UPTO,
  START,
  STATUS,
  TURN,
  UNDELIVERED_LABELS,
  WAITING_LABELS,
} from "../labels"

/** What the start rule (src/starting.ts) reads of the board and Rex: with each issue's milestone's
 *  rank among its project's unfinished ones (DEV-13974), counted from the board on each look. */
export const startFacts = (c: Ctx): StartFacts => ({
  rank: milestoneRank(c.store.milestones(), c.store.issues(), c.store.todos()),
  hasAgent: (i) => {
    const block = c.blockOf(i)
    return (!!block && c.rows.has(block)) || c.starts.has(i.id)
  },
  started: (i) => !!c.blockOf(i),
  openNeeds: (i) => c.store.openNeeds(i.id),
  failed: (i) => c.store.labelOf(i.id, START) === "failed" || c.unmarked.get(i.id) === i.version,
  group: (i) => sessionName(i, c.parentOf(i)),
  max: (g) => maxAgents(c.store.projectLabel(g, AGENTS)),
  repo: (i) => c.repoOf(i),
  repoMax: (folder) => c.config.repoAgents?.[folder] ?? null,
  repoName: (folder) => c.store.repoNameOf(folder),
  reviewing: (i) => c.store.labelOf(i.id, REVIEW_BLOCK) !== null || c.reviewStarts.has(i.id),
  stalled: (i) => c.reviewUnmarked.get(i.id) === i.version,
})

/** Starts the agents of assigned issues in Todo that nothing blocks, as many as their projects
 *  have room for (DEV-366). On every look, so one starts as soon as its last blocker completes or
 *  another agent hands off. A start that fails is marked (start=failed) and not tried again until
 *  Jacob assigns it or moves it to Todo again. */
export function autostart(c: Ctx) {
  const issues = c.store.issues()
  const f = startFacts(c)
  const list = toStart(issues, f)
  const starting = new Set(list.map((i) => i.id))
  for (const issue of list) {
    const profile = issue.agent!
    try {
      start(c, issue, profile, c.repoOf(issue))
      c.log(`starting ${profile} on ${issue.key}: it's in Todo, assigned, and nothing blocks it${wentFirst(issue, issues, f, milestoneName(c, issue), starting)}`)
    } catch (err) {
      c.fail(`couldn't start ${profile} on ${issue.key}: ${(err as Error).message}`)
      void startFailed(c, issue)
    }
  }
}

/** The name of the milestone an issue serves (its own, else its parent's), for the start's note. */
function milestoneName(c: Ctx, issue: Issue): string | null {
  const byId = new Map(c.store.issues().map((i) => [i.id, i]))
  const project = projectOf(issue, byId)
  const slug = milestoneOf(issue, byId)
  return project && slug ? (inOrder(c.store.milestones(), project).find((m) => m.slug === slug)?.name ?? slug) : null
}

/** Starts an agent on an issue in the background, since a new worktree's setup can take minutes
 *  (npm ci) and the runner keeps looking meanwhile. One start per issue at a time. One that fails
 *  is marked start=failed, so the start rule doesn't try it again by itself. */
export function start(c: Ctx, issue: Issue, profileName: string, repo: string) {
  if (c.starts.has(issue.id)) throw new Error(`${issue.key}'s agent is already starting`)
  if (!c.config.profiles[profileName]) throw new Error(`no agent profile named ${profileName}`)
  const job = assign(c, issue, profileName, repo)
    .catch((err) => {
      c.fail(`couldn't start ${profileName} on ${issue.key}: ${(err as Error).message}`)
      return startFailed(c, issue)
    })
    .finally(() => c.starts.delete(issue.id))
  c.starts.set(issue.id, job)
}

/** Marks an issue whose agent didn't start, so the start rule leaves it until Jacob does something.
 *  Told only here when the board doesn't take the mark: otherwise every look would start it again,
 *  worktree, setup, tab and all. It's tried again once anything about the issue changes. */
async function startFailed(c: Ctx, issue: Issue) {
  c.unmarked.set(issue.id, c.store.find(issue.id)?.version ?? issue.version)
  try {
    await c.label(issue.id, { [START]: "failed" })
    c.unmarked.delete(issue.id)
  } catch (err) {
    c.fail(`couldn't mark that ${issue.key}'s agent didn't start: ${whyOf(err)}`)
  }
}

/** Starts an agent on an issue, briefed with the issue and its thread so far. */
async function assign(c: Ctx, issue: Issue, profileName: string, repo: string) {
  const profile = c.config.profiles[profileName]
  if (!profile) throw new Error(`no agent profile named ${profileName}`)
  await c.refuseNoRepo(issue, "start", waitsForYou())
  // Its own worktree on its own branch (a sub-issue's starts from its parent's), set up.
  const wt = await checkout(c, issue, repo, await branchFor(c, issue, repo), c.store.parentBranchOf(issue), "the agent")
  const replies = await c.store.thread(issue.id)
  const brief = workerBrief({
    blockers: await blockerWork(c, issue),
    cli: ISSUE_CLI,
    issue,
    private: c.privateFor(issue),
    replies,
    worktree: wt,
  })
  const started = new Date().toISOString()
  const r = await c.openTab(() => c.deps.spawn({ profile, cwd: wt?.path ?? repo, label: issue.key, brief, session: sessionName(issue, c.parentOf(issue)) }))
  const status = onceStarted(issue.status)
  const upto = replies.at(-1)?.id
  await c.attach(
    issue,
    r,
    {
      [AGENT]: profileName,
      ...(wt ? { [BRANCH]: wt.branch } : {}),
      [REX_BLOCK]: r.block_id,
      ...(upto ? { [SENT_UPTO]: upto } : {}),
      [STATUS]: status,
      [TURN]: started,
    },
    [
      RESUME,
      ...(upto ? [] : [SENT_UPTO]),
      START,
      ...UNDELIVERED_LABELS,
      ...WAITING_LABELS,
    ],
  )
  c.log(`started ${profileName} on ${issue.key}`)
}

/** What the issue's finished blockers did, for its brief: each one's final summary (its hand-off,
 *  else its agent's last reply) and its commits (what its landing put on main, else what its
 *  branch has that main hasn't). One that can't be read is left out rather than stop the start, and
 *  so is a to-do of Jacob's (DEV-160): it has no summary or commits, and what he noted when he
 *  finished it is in the issue's thread, which the brief carries. */
export async function blockerWork(c: Ctx, issue: Issue): Promise<BlockerWork[]> {
  const out: BlockerWork[] = []
  for (const id of issue.needs) {
    if (c.store.taskState(id) !== "completed" || c.store.todo(id)) continue
    const b = c.store.find(id)
    try {
      const replies = await c.store.thread(id)
      const summary = replies.findLast((r) => r.handOff) ?? replies.findLast((r) => r.agent && r.kind === null && r.who !== "runner")
      const landed = replies.findLast((r) => r.kind === KINDS.merged)
      const at = landed ? landedCommits(landed.text) : null
      const branch = c.store.labelOf(id, BRANCH)
      const repo = b ? c.repoOf(b) : c.config.cwd
      const commits = at ? await worktrees.commits(repo, { to: at.to, n: at.commits }) : branch ? await worktrees.commits(repo, { branch, remote: !!b && c.stagesFor(b).prs }) : []
      out.push({ key: b?.key ?? c.store.keyOf(id), title: b?.title ?? "", summary: summary?.text ?? null, commits })
    } catch (err) {
      c.fail(`couldn't read what ${c.store.keyOf(id)} did for ${issue.key}'s brief: ${(err as Error).message}`)
    }
  }
  return out
}
