// The project keeper (DEV-100, src/keeper.ts has the rules and the brief): each look, a keeper that is
// writing has its turn followed as a reviewer's is, and one that has finished has its update posted in
// the project's thread and its tab closed; a project whose issues have landed since its last update,
// once that burst has gone quiet and an hour after its last run, gets one started. Jacob asks for one
// with `u` or `issue keeper <project>` (askedKeeper). Its pane and when that opened, its run's start,
// the runs in a row that posted nothing and the start of the last run that posted are labels on the
// project's root (keeper.block, keeper.opened, keeper.at, keeper.failed, keeper.posted), so a restarted
// runner follows a keeper it started, the update's key keeps it from being posted twice, and a keeper
// that keeps failing stops running unasked until something new lands. Starting, following, posting and
// counting are a short run's (src/runner/short-run.ts, DEV-16994), which this gives what is the keeper's:
// the project's root and its keeper.* labels, the brief, the folder and session, the update's labels and
// key, and its words.

import {
  KEEPER_LIMIT,
  KEEPER_TRIES,
  keeperBrief,
  keeperDue,
  keeperFacts,
  keeperSince,
} from "../keeper"
import type { Project } from "../model"
import { repoProblem } from "../config"
import {
  askedRun,
  followRun,
  type Run,
  startRun,
  type Tab,
} from "./short-run"
import { runsFailed } from "../short-run"
import {
  type Ctx,
  ISSUE_CLI,
} from "./context"
import {
  AUTHOR,
  KEEPER_AT,
  KEEPER_BLOCK,
  KEEPER_FAILED,
  KEEPER_OPENED,
  KEEPER_POSTED,
  KIND,
  KINDS,
} from "../labels"

/** How long a start that failed before the board knew of it (its keeper.at refused) waits before the
 *  next try: never once a second, which held the runner's top line and opened tab after tab. */
const RETRY_AFTER = 5 * 60_000

/** A look's step: follow each project's keeper, and start the ones that are due. */
export function keepers(c: Ctx, now = Date.now()) {
  const issues = c.store.issues()
  for (const project of c.store.projects()) {
    if (c.store.labelOf(project.id, KEEPER_BLOCK)) {
      followRun(c, runOf(c, project), now)
      continue
    }
    if (c.keeperStarts.has(project.slug) || (c.keeperRetryAt.get(project.slug) ?? 0) > now) continue
    const doneAts = issues.filter((i) => c.projectOf(i) === project.slug).map((i) => i.doneAt)
    if (!keeperDue({ failed: runsFailed(c.store.labelOf(project.id, KEEPER_FAILED)), lastRun: c.store.labelOf(project.id, KEEPER_AT), posted: c.store.labelOf(project.id, KEEPER_POSTED), updateAt: project.updateAt, doneAts, running: false, now })) continue
    void startKeeper(c, project).catch((err) => {
      c.keeperRetryAt.set(project.slug, Date.now() + RETRY_AFTER)
      c.fail(`couldn't start the keeper for ${project.slug}: ${(err as Error).message}`)
    })
  }
}

/** Jacob asked for the project's update now (`u`, `issue keeper`): whatever the hour, unless a
 *  keeper is writing it already. */
export async function askedKeeper(c: Ctx, slug: string) {
  const project = c.store.projects().find((p) => p.slug === slug)
  if (!project) throw new Error(`no project ${slug} on the board`)
  return askedRun(c, runOf(c, project), tabOf(c, project))
}

/** Starts the keeper on a project: the config's keeper profile, in a tab of its own in the project's
 *  Rex session, in the project's repo with no worktree (it only reads), briefed with the project.
 *  Its run's start is on the board before anything else (startRun), so a start that fails waits the
 *  hour as a run does, and a landing after it is in the next run's brief, never in neither. */
const startKeeper = (c: Ctx, project: Project): Promise<void> => startRun(c, runOf(c, project), tabOf(c, project))

/** The keeper's run on a project, as a short run: the project's root and its keeper.* labels, its update
 *  posted in the project's thread (author=keeper, kind=update, keyed by the run), and its words. */
function runOf(c: Ctx, project: Project): Run {
  const slug = project.slug
  return {
    root: project.id,
    labels: { at: KEEPER_AT, block: KEEPER_BLOCK, failed: KEEPER_FAILED, opened: KEEPER_OPENED, posted: KEEPER_POSTED },
    limit: KEEPER_LIMIT,
    tries: KEEPER_TRIES,
    starts: c.keeperStarts,
    key: slug,
    post: async (text, at) => {
      await c.reply(project.id, text, { [AUTHOR]: "keeper", [KIND]: KINDS.update }, `update:${slug}:${at}`.slice(0, 200))
    },
    words: {
      reply: `${slug}'s update`,
      one: "an update",
      who: `${slug}'s keeper`,
      tab: `${slug}'s keeper tab`,
      justOpened: `the keeper's tab just opened for ${slug}`,
      doing: `keeping ${slug}`,
      job: "keep projects",
      busy: `the keeper is already writing ${slug}'s update`,
      again: "when an issue lands, or when you press u",
    },
  }
}

/** The keeper's tab: the config's keeper profile (else the reviewer's), in the project's Rex session
 *  and repo, briefed with the project's facts as they are once its run's start is on the board. */
function tabOf(c: Ctx, project: Project): Tab {
  return {
    profile: c.config.keeper ?? c.config.reviewer,
    label: `${project.slug} keeper`,
    session: project.slug,
    folder: () => folderOf(c, project),
    brief: async () => {
      const since = keeperSince(c.store.labelOf(project.id, KEEPER_POSTED), project.updateAt)
      const facts = keeperFacts({
        blocked: blockedNow(c),
        issues: c.store.issues(),
        milestones: c.store.milestones(),
        since,
        slug: project.slug,
        todos: c.store.todos(),
      })
      const replies = await c.store.thread(project.id)
      return keeperBrief({
        cli: ISSUE_CLI,
        facts,
        project,
        replies,
      })
    },
  }
}

/** The issues whose agent waits at a question in its tab, as Home counts them (Watcher.blocked): from
 *  the panes this look listed. */
export function blockedNow(c: Ctx): Map<string, { msg: string; since: string }> {
  const out = new Map<string, { msg: string; since: string }>()
  for (const i of c.store.issues()) {
    const block = c.blockOf(i)
    const row = block ? c.rows.get(block) : undefined
    if (row?.state === "blocked") out.set(i.id, { msg: row.msg ?? "a question", since: row.since ?? new Date().toISOString() })
  }
  return out
}

/** Where the keeper reads the project's code: the repo most of its issues name (that the config has
 *  and is there), else the config's cwd. It makes no worktree, so it reads main as it is. */
function folderOf(c: Ctx, project: Project): string {
  const counts = new Map<string, number>()
  for (const i of c.store.issues()) {
    if (c.projectOf(i) !== project.slug) continue
    const repo = c.repoName(i)
    if (repo && !repoProblem(c.config, repo)) counts.set(repo, (counts.get(repo) ?? 0) + 1)
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]
  return best ? c.config.repos[best[0]]! : c.config.cwd
}
