// The project keeper (DEV-100, src/keeper.ts has the rules and the brief): each look, a keeper that is
// writing has its turn followed as a reviewer's is, and one that has finished has its update posted in
// the project's thread and its tab closed; a project whose issues have landed since its last update,
// once that burst has gone quiet and an hour after its last run, gets one started; and each morning
// every project's keeper runs once, unless it is skipped (DEV-14017, src/keeper-morning.ts: the day and
// the facts it ran on are keeper.day and keeper.facts, written with its start). Jacob asks for one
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
  type KeeperFacts,
  keeperFacts,
  keeperSince,
} from "../keeper"
import {
  factsKey,
  keeperMorning,
} from "../keeper-morning"
import {
  type BacklogLook,
  backlogLook,
} from "../keeper-backlog"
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
  FOLLOWS,
  FROM,
  KEEPER_AT,
  KEEPER_BLOCK,
  KEEPER_DAY,
  KEEPER_FACTS,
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
    if (morning(c, project, now)) continue
    if (c.keeperStarts.has(project.slug) || (c.keeperRetryAt.get(project.slug) ?? 0) > now) continue
    const doneAts = issues.filter((i) => c.projectOf(i) === project.slug).map((i) => i.doneAt)
    if (!keeperDue({ failed: runsFailed(c.store.labelOf(project.id, KEEPER_FAILED)), lastRun: c.store.labelOf(project.id, KEEPER_AT), posted: c.store.labelOf(project.id, KEEPER_POSTED), updateAt: project.updateAt, doneAts, running: false, now })) continue
    void startKeeper(c, project).catch((err) => {
      c.keeperRetryAt.set(project.slug, Date.now() + RETRY_AFTER)
      c.fail(`couldn't start the keeper for ${project.slug}: ${(err as Error).message}`)
    })
  }
}

/** The project's morning (DEV-14017, src/keeper-morning.ts): once a day at the config's `morning`, its
 *  keeper runs whatever the hour since the last run, unless it is skipped. Either way keeper.day is
 *  written first (with the run's start, before its tab opens), so a restart doesn't run it twice and
 *  the lead can tell skipped from not yet. True when the morning holds the project this look: its run
 *  starts, or it waits for a keeper writing or starting. Its follow is a run's after landings. */
function morning(c: Ctx, project: Project, now: number): boolean {
  const slug = project.slug
  const posted = c.store.labelOf(project.id, KEEPER_POSTED)
  const due = keeperMorning({
    day: c.store.labelOf(project.id, KEEPER_DAY),
    failed: runsFailed(c.store.labelOf(project.id, KEEPER_FAILED)),
    key: () => factsKey(factsOf(c, project), c.store.issues().filter((i) => c.projectOf(i) === slug).map((i) => i.doneAt)),
    lastPosted: posted !== null && posted === c.store.labelOf(project.id, KEEPER_AT),
    lastKey: c.store.labelOf(project.id, KEEPER_FACTS),
    morning: c.config.morning,
    now,
    open: c.store.issues().some((i) => c.projectOf(i) === slug && i.status !== "done" && i.status !== "canceled"),
    writing: c.keeperStarts.has(slug) || (c.keeperRetryAt.get(slug) ?? 0) > now,
  })
  if (!due) return false
  if (due.act === "wait") return true
  if (due.act === "skip") {
    void c.label(project.id, { [KEEPER_DAY]: due.day }).then(
      () => c.log(`skipped ${slug}'s morning update: ${due.why}`),
      (err) => {
        // Not tried again every look: a look a second held the runner's top line (RETRY_AFTER).
        c.keeperRetryAt.set(slug, now + RETRY_AFTER)
        c.fail(`couldn't mark ${slug}'s morning update skipped: ${(err as Error).message}`)
      },
    )
    return false
  }
  void startRun(c, runOf(c, project, { [KEEPER_DAY]: due.day, [KEEPER_FACTS]: due.key }), tabOf(c, project, now)).catch((err) => {
    c.keeperRetryAt.set(slug, now + RETRY_AFTER)
    c.fail(`couldn't start the morning keeper for ${slug}: ${(err as Error).message}`)
  })
  return true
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
function runOf(c: Ctx, project: Project, marks?: Record<string, string>): Run {
  const slug = project.slug
  return {
    ...(marks ? { marks } : {}),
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
      doing: marks ? `keeping ${slug} (its morning update)` : `keeping ${slug}`,
      job: "keep projects",
      busy: `the keeper is already writing ${slug}'s update`,
      again: "when an issue lands, or when you press u",
    },
  }
}

/** The keeper's tab: the config's keeper profile (else the reviewer's), in the project's Rex session
 *  and repo, briefed with the project's facts as they are once its run's start is on the board. The
 *  morning's run (`morning`, its look's time) is given the project's backlog too, and may file
 *  suggestions (DEV-14020); the others aren't. */
function tabOf(c: Ctx, project: Project, morning?: number): Tab {
  return {
    profile: c.config.keeper ?? c.config.reviewer,
    label: `${project.slug} keeper`,
    session: project.slug,
    folder: () => folderOf(c, project),
    brief: async () => {
      const facts = factsOf(c, project)
      const replies = await c.store.thread(project.id)
      return keeperBrief({
        cli: ISSUE_CLI,
        facts,
        ...(morning !== undefined ? { look: lookOf(c, project, morning) } : {}),
        project,
        replies,
      })
    },
  }
}

/** The project's facts as the board has them now, for its brief and its morning's key. */
function factsOf(c: Ctx, project: Project): KeeperFacts {
  return keeperFacts({
    blocked: blockedNow(c),
    issues: c.store.issues(),
    milestones: c.store.milestones(),
    since: keeperSince(c.store.labelOf(project.id, KEEPER_POSTED), project.updateAt),
    slug: project.slug,
    todos: c.store.todos(),
  })
}

/** The morning's look at the project's backlog (src/keeper-backlog.ts): where each issue came from is
 *  its `from` (filed by an agent: a key) or the Done issue it follows (an ID). */
function lookOf(c: Ctx, project: Project, now: number): BacklogLook {
  return backlogLook({
    fromOf: (i) => {
      const follows = c.store.labelOf(i.id, FOLLOWS)
      return c.store.labelOf(i.id, FROM) ?? (follows ? c.store.keyOf(follows) : null)
    },
    issues: c.store.issues(),
    now,
    slug: project.slug,
    suggestions: c.store.suggestions(),
  })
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
