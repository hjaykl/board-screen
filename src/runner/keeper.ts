// The project keeper (DEV-100, src/keeper.ts has the rules and the brief): each look, a keeper that is
// writing has its turn followed as a reviewer's is, and one that has finished has its update posted in
// the project's thread and its tab closed; a project whose issues have landed since its last update,
// once that burst has gone quiet and an hour after its last run, gets one started. Jacob asks for one
// with `u` or `issue keeper <project>` (askedKeeper). Its pane and its run's start are labels on the
// project's root (keeper.block, keeper.at), so a restarted runner follows a keeper it started and the
// update's key keeps it from being posted twice.

import { keeperBrief, keeperDue, keeperFacts, keeperSince, KEEPER_LIMIT } from "../keeper"
import type { Project } from "../model"
import { repoProblem } from "../config"
import { judge } from "../turns"
import { forGood, whyOf } from "../writes"
import { ISSUE_CLI, type Ctx } from "./context"
import { AUTHOR, KEEPER_AT, KEEPER_BLOCK, KIND, KINDS } from "../labels"

/** The board takes a message of at most 10,000 characters: a longer update is cut, not refused. */
const REPLY_MAX = 10_000

/** A look's step: follow each project's keeper, and start the ones that are due. */
export function keepers(c: Ctx, now = Date.now()) {
  const issues = c.store.issues()
  for (const project of c.store.projects()) {
    const block = c.store.labelOf(project.id, KEEPER_BLOCK)
    if (block) {
      follow(c, project, block, now)
      continue
    }
    if (c.keeperStarts.has(project.slug)) continue
    const lastRun = c.store.labelOf(project.id, KEEPER_AT)
    const doneAts = issues.filter((i) => c.projectOf(i) === project.slug).map((i) => i.doneAt)
    if (!keeperDue({ lastRun, updateAt: project.updateAt, doneAts, running: false, now })) continue
    void startKeeper(c, project).catch((err) => c.fail(`couldn't start the keeper for ${project.slug}: ${(err as Error).message}`))
  }
}

/** Jacob asked for the project's update now (`u`, `issue keeper`): whatever the hour, unless a
 *  keeper is writing it already. */
export async function askedKeeper(c: Ctx, slug: string) {
  const project = c.store.projects().find((p) => p.slug === slug)
  if (!project) throw new Error(`no project ${slug} on the board`)
  const block = c.store.labelOf(project.id, KEEPER_BLOCK)
  if ((block && c.rows.has(block)) || c.keeperStarts.has(slug)) throw new Error(`the keeper is already writing ${slug}'s update`)
  if (block) await c.label(project.id, {}, [KEEPER_BLOCK]) // its tab is gone: a new run replaces it
  return startKeeper(c, project)
}

/** Starts the keeper on a project: the config's keeper profile, in a tab of its own in the project's
 *  Rex session, in the project's repo with no worktree (it only reads), briefed with the project. */
function startKeeper(c: Ctx, project: Project): Promise<void> {
  const run = (async () => {
    const name = c.config.keeper ?? c.config.reviewer
    const profile = c.config.profiles[name]
    if (!profile) throw new Error(`no agent profile named ${name} to keep projects`)
    const since = keeperSince(c.store.labelOf(project.id, KEEPER_AT), project.updateAt)
    const facts = keeperFacts(project.slug, c.store.issues(), since)
    const replies = await c.store.thread(project.id)
    const brief = keeperBrief({ project, facts, replies, cli: ISSUE_CLI })
    const at = new Date().toISOString()
    const tab = await c.openTab(() => c.deps.spawn({ profile, cwd: folderOf(c, project), label: `${project.slug} keeper`, brief, session: project.slug }))
    try {
      await c.label(project.id, { [KEEPER_BLOCK]: tab.block_id, [KEEPER_AT]: at })
    } catch (err) {
      // Nobody would follow it: its tab goes again, and the next look may start another.
      await c.deps.closeTab(tab.block_id, tab.session_id).catch((e) => c.fail(`couldn't close the keeper's tab just opened for ${project.slug}: ${(e as Error).message}`))
      throw err
    }
    c.log(`started ${name} keeping ${project.slug}`)
  })()
  c.keeperStarts.set(project.slug, run)
  return run.finally(() => c.keeperStarts.delete(project.slug))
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

/** A keeper's turn, followed as a reviewer's is: when it ends (or has run past KEEPER_LIMIT, or its
 *  tab is gone), what it wrote is posted. */
function follow(c: Ctx, project: Project, block: string, now: number) {
  if (c.posting.has(block)) return
  const row = c.rows.get(block)
  const at = c.store.labelOf(project.id, KEEPER_AT) ?? ""
  const state = row ? (row.state ?? "idle") : "gone"
  const over = now - Date.parse(at) > KEEPER_LIMIT
  if (!over && judge({ turnAt: at, state, since: row?.since, now }) !== "end") return
  c.posting.add(block)
  void kept(c, project, block, over && state !== "done" ? "over" : state, at)
    .catch((err) => c.fail(`couldn't post ${project.slug}'s update: ${whyOf(err)}`))
    .finally(() => c.posting.delete(block))
}

/** The keeper finished: its last reply is posted in the project's thread as the update, keyed by the
 *  run so it's posted once, and its tab closes. With no reply (its tab gone, an error, past its time)
 *  nothing is posted and the runner says why. A reply the board will never take is said and dropped;
 *  one it can't take just then is tried again by the next look. */
async function kept(c: Ctx, project: Project, block: string, state: string, at: string) {
  const text = state === "over" ? "" : await c.deps.answer(block).then((t) => t.trim(), () => "")
  const close = () => c.deps.closeTab(block, c.rows.get(block)?.session_id).catch((err) => c.fail(`couldn't close ${project.slug}'s keeper tab: ${(err as Error).message}`))
  if (text) {
    const update = text.length > REPLY_MAX ? `${text.slice(0, REPLY_MAX - 1)}…` : text
    try {
      await c.reply(project.id, update, { [AUTHOR]: "keeper", [KIND]: KINDS.update }, `update:${project.slug}:${at}`.slice(0, 200))
      c.log(`posted ${project.slug}'s update`)
    } catch (err) {
      if (!forGood(err)) throw err // its labels stay, so the next look posts it
      c.fail(`the board refused ${project.slug}'s update: ${whyOf(err)}`)
    }
  } else c.fail(state === "over" ? `${project.slug}'s keeper ran past ${KEEPER_LIMIT / 60_000} minutes without an update, so its tab was closed` : `${project.slug}'s keeper ended without an update (${state === "gone" ? "its tab closed" : state === "error" ? "it stopped with an error" : "nothing to read in its transcript"})`)
  await c.label(project.id, {}, [KEEPER_BLOCK])
  if (state !== "gone") await close()
}
