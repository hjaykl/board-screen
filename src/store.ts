// The board, as the screen and the runner each hold it: a snapshot of every team's tasks and
// projects, kept current by the board's live feed, and the writes they make. Readers ask `issues()`,
// `projects()` and `replies()`; `subscribe` tells them when something changed. A write the board
// doesn't take throws its own WriteError (src/writes.ts), to whoever asked for it.

import {
  board,
  type MessageView,
} from "@vercel/board"
import {
  type Config,
  cwdFor,
} from "./config"
import {
  andList,
  branchOf,
  type Issue,
  type Milestone,
  newest,
  parentBranch,
  type Project,
  type Reply,
  repoOf,
  type TaskState,
  type Team,
  toIssue,
  toMilestone,
  toProject,
  toReply,
} from "./model"
import { WriteError } from "./writes"
import { dayRoot } from "./log"
import {
  type Lead,
  leadRoot,
  toLead,
} from "./lead-thread"
import {
  JACOB,
  type Todo,
  toTodo,
} from "./todos"
import {
  type Ended,
  type Suggestion,
  toSuggestion,
} from "./suggestions"
import {
  ASSIGNEE,
  BRANCH,
  DAY,
  DUE,
  ENDED,
  ENDED_AT,
  FOLLOWED,
  FROM,
  KIND,
  KINDS,
  type Label,
  PROJECT,
  REPO,
  STATUS,
} from "./labels"
import {
  settingOf,
  settingsReader,
  type Source,
} from "./settings"

type Listener = () => void

/** What the store needs of the config to read an issue's settings (DEV-16777): where each repo is, the
 *  folder of an issue that names none, and each repo's settings and cap, by folder. */
export type RepoConfig = Pick<Config, "cwd" | "repoAgents" | "repoSettings" | "repos">

/** A label write the board hasn't answered yet: what it left each label it changed at, and what that
 *  was before (undefined: not there), on the view of the root it changed. */
type Labelling = { version: number; now: Record<string, string | undefined>; had: Record<string, string | undefined> }

export class Store {
  private team = board()
  private roots = new Map<string, MessageView>() // task roots, project roots and the lead's, by ID
  private lastReply = new Map<string, MessageView>() // a project's latest reply, by its root's ID
  private milestoneReplies = new Map<string, MessageView>() // the milestones in projects' threads (DEV-13974), by their reply's ID
  private milestoned: { version: number; milestones: Milestone[] } | null = null // what milestones() made, of which version
  private threads = new Map<string, Map<string, MessageView>>() // replies of threads that are open, by root ID
  private listeners = new Set<Listener>()
  private labelling = new Map<string, Labelling[]>() // label writes under way, oldest first, by root ID
  private listed: { version: number; issues: Issue[] } | null = null // what issues() made, of which version
  private projectRoots: { version: number; roots: Map<string, MessageView> } | null = null // the same, projects' roots by slug
  private abort = new AbortController()
  version = 0
  /** The live feed. `stopped`: the board refused it (a 4xx), so nothing more arrives until load() is
   *  called again, which begins a new one, as the runner does (src/runner/outage.ts, DEV-18137). */
  feed: "connecting" | "live" | "retrying" | "stopped" = "connecting"
  /** Why something nobody waits for couldn't be read: the live feed stopped, or a thread being shown.
   *  Never a write's: that one is thrown to its caller. */
  readError: string | null = null

  /** `repos`: the config's, for the repos' settings and caps (DEV-16777); none, as a board tool that
   *  reads no settings (the log, setup) has it: no repo has settings, and every issue works in `~`. */
  constructor(
    readonly teams: Team[],
    private repos: RepoConfig = { cwd: "~", repos: {} },
  ) {}

  subscribe = (fn: Listener) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private changed() {
    this.version++
    for (const fn of this.listeners) fn()
  }

  async load(): Promise<void> {
    let head: string | undefined
    for (const t of this.teams) {
      for (let after: string | undefined; ; ) {
        const page = await this.team.tasks.list({ channel: t.channel, state: "all", limit: 200, ...(after ? { after } : {}) })
        newest(this.roots, page.tasks.map((s) => s.message))
        head = head ?? page.cursor
        if (page.tasks.length < 200) break
        after = page.cursor
      }
      const [projects, leads] = await Promise.all([
        this.team.threads({ channel: t.channel, label: { [KIND]: KINDS.project }, limit: 500 }),
        this.team.threads({ channel: t.channel, label: { [KIND]: KINDS.lead }, limit: 20 }),
      ])
      for (const p of projects.threads) {
        newest(this.roots, [p.message])
        if (p.last) this.lastReply.set(p.message.id, p.last)
      }
      newest(this.roots, leads.threads.map((l) => l.message))
      await Promise.all(projects.threads.map((p) => this.loadMilestones(p.message, p.last)))
    }
    this.changed()
    void this.follow()
  }

  /** A project's milestones (DEV-13974): the replies in its thread labelled kind=milestone, and its
   *  update, the latest reply that isn't one and isn't deleted (the board's own `last` may be a
   *  milestone). The board can't find replies by label, so the thread is read whole, a page at a time,
   *  and taken only once it all came: one that can't be read is said (readError), not fatal, and leaves
   *  what was held (the board's `last`, unless that is a milestone) rather than half a thread. */
  private async loadMilestones(root: MessageView, last: MessageView | null = this.lastReply.get(root.id) ?? null) {
    const all: MessageView[] = []
    try {
      for (let after = root.id; ; ) {
        const page = (await this.team.thread(root.id, { after, limit: THREAD_PAGE })).replies
        all.push(...page)
        if (page.length < THREAD_PAGE) break
        after = page.at(-1)!.id
      }
    } catch (err) {
      if (last?.labels?.[KIND] === KINDS.milestone) this.lastReply.delete(root.id)
      this.readError = `couldn't read the milestones of ${root.labels?.[PROJECT] ?? `#${root.id}`}: ${(err as Error).message}`
      return
    }
    let update: MessageView | null = null
    for (const m of all) {
      if (m.labels?.[KIND] === KINDS.milestone || this.milestoneReplies.has(m.id)) newest(this.milestoneReplies, [m])
      else if (!m.deleted && (!update || update.createdAt <= m.createdAt)) update = m
    }
    if (update) this.lastReply.set(root.id, update)
    else this.lastReply.delete(root.id)
  }

  /** A reply the board gave, in a project's thread: a milestone (or a reply that was one: its labels
   *  may have changed) is kept; any other is the project's update when it's the latest. A milestone is
   *  never the update: Home and the project's head would show its name as news. A deleted reply
   *  replaces only itself (the update was deleted: none shows until the next load finds the one
   *  before), never a live update. */
  private keepReply(m: MessageView) {
    if (m.re === null) return
    const root = this.roots.get(m.re)
    if (root?.labels?.[KIND] !== KINDS.project) return
    if (m.labels?.[KIND] === KINDS.milestone || this.milestoneReplies.has(m.id)) return void newest(this.milestoneReplies, [m])
    const had = this.lastReply.get(m.re)
    if (m.deleted) return void (had?.id === m.id && this.lastReply.set(m.re, m))
    if (!had || had.deleted || had.createdAt <= m.createdAt) this.lastReply.set(m.re, m)
  }

  private async follow() {
    this.feed = "connecting"
    const channels = new Set(this.teams.map((t) => t.channel))
    try {
      for await (const e of this.team.events({}, { signal: this.abort.signal, onState: (s) => ((this.feed = s), this.changed()) })) {
        const m = e.message
        if (!m || !channels.has(m.channel)) continue
        if (m.re === null) newest(this.roots, [m])
        else {
          this.keepReply(m)
          const open = this.threads.get(m.re)
          if (open) newest(open, [m])
        }
        this.changed()
      }
    } catch (err) {
      if (!this.abort.signal.aborted) {
        this.feed = "stopped"
        this.readError = `the board's feed stopped: ${(err as Error).message}`
        this.changed()
      }
    }
  }

  stop() {
    this.abort.abort()
  }

  /** Every issue, oldest first. Made once and kept until something changes, so a look that asks again
   *  and again costs one pass over the board, not one each (DEV-10154). The caller doesn't change it. */
  issues(): Issue[] {
    if (this.listed?.version !== this.version) this.listed = { version: this.version, issues: this.listIssues() }
    return this.listed.issues
  }
  private listIssues(): Issue[] {
    const out: Issue[] = []
    for (const m of this.roots.values()) {
      const i = toIssue(m, this.teams)
      if (i) out.push({ ...i, blockedBy: this.openNeeds(i.id) })
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id))
  }

  /** The issue with this ID or key (DEV-12), as it is now; null when it isn't held here. */
  find(idOrKey: string): Issue | null {
    const m = this.roots.get(idOrKey) ?? this.roots.get(idOrKey.slice(idOrKey.lastIndexOf("-") + 1))
    const i = m ? toIssue(m, this.teams) : null
    return i && (i.id === idOrKey || i.key === idOrKey) ? { ...i, blockedBy: this.openNeeds(i.id) } : null
  }

  projects(): Project[] {
    const out: Project[] = []
    for (const m of this.roots.values()) {
      const p = toProject(m, this.lastReply.get(m.id) ?? null)
      if (p) out.push(p)
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The lead's thread (DEV-135), with Jacob's focus note: the oldest, should there be two; null until
   *  it is first needed (leadThread). */
  lead(): Lead | null {
    let first: MessageView | null = null
    for (const m of this.roots.values()) if (toLead(m) && (!first || Number(m.id) < Number(first.id))) first = m
    return first && toLead(first)
  }

  /** Every project's milestones (DEV-13974), in no order: model's inOrder and milestoneRows order and
   *  count them. Made once a version, as issues() is. */
  milestones(): Milestone[] {
    if (this.milestoned?.version !== this.version) {
      const out: Milestone[] = []
      for (const m of this.milestoneReplies.values()) {
        const root = m.re ? this.roots.get(m.re) : undefined
        const p = root ? toProject(root, null) : null
        const ms = p ? toMilestone(m, p.slug) : null
        if (ms) out.push(ms)
      }
      this.milestoned = { version: this.version, milestones: out }
    }
    return this.milestoned.milestones
  }

  /** Every label on a root (`issue show`). */
  labelsOf(id: string): Record<string, string> {
    return { ...this.roots.get(id)?.labels }
  }

  labelOf(id: string, key: string): string | null {
    return this.roots.get(id)?.labels?.[key] ?? null
  }

  /** An issue's branch, from its `branch` label (issue-<n> for one started before DEV-12673). */
  branchOf(id: string): string {
    return branchOf(id, this.branchLabel)
  }

  /** A sub-issue's parent's branch, from the parent's `branch` label; null with no parent or a
   *  parent label that loops (DEV-12532: then main, as the screen shows it a card of its own). */
  parentBranchOf(issue: Pick<Issue, "id" | "parent">): string | null {
    return parentBranch(issue, this.branchLabel, { get: (id) => this.find(id) ?? undefined })
  }

  private branchLabel = (id: string) => this.labelOf(id, BRANCH)

  /** The issues whose `branch` label is `branch`, but for a Done one its follow-up moved on from
   *  (FOLLOWED: the branch and its agent are the follow-up's now). Oldest first. */
  onBranch(branch: string): Issue[] {
    return this.issues().filter((i) => this.branchLabel(i.id) === branch && !this.labelOf(i.id, FOLLOWED))
  }

  /** A label on a project's root (its settings: prs, push, test), by its slug; null when
   *  there's no such project or label. */
  projectLabel(slug: string | null, key: string): string | null {
    if (!slug) return null
    if (this.projectRoots?.version !== this.version) {
      const roots = new Map<string, MessageView>()
      for (const m of this.roots.values()) if (m.re === null && m.labels?.[KIND] === KINDS.project && m.labels[PROJECT] && !m.deleted && !roots.has(m.labels[PROJECT])) roots.set(m.labels[PROJECT], m)
      this.projectRoots = { version: this.version, roots }
    }
    return this.projectRoots.roots.get(slug)?.labels?.[key] ?? null
  }

  /** The folder an issue works in: its repo label's (its own, else its parent's, and so on up),
   *  else the config's cwd, as the runner starts it there. */
  repoFolderOf(issue: Issue): string {
    return cwdFor(this.repos, this.labelOf(issue.id, REPO) ?? repoOf(issue, { get: (id) => this.find(id) ?? undefined }))
  }

  /** The folder a project's issues work in, as its root's `repo` label names it, else the config's
   *  cwd: whose settings it takes where it sets none (DEV-16777). */
  projectFolderOf(slug: string): string {
    return cwdFor(this.repos, this.projectLabel(slug, REPO))
  }

  /** A repo's name in the config by its folder (`app`), for what the screen says; else the folder's
   *  last part, as the cwd may be no repo of the config's. */
  repoNameOf(folder: string): string {
    return Object.keys(this.repos.repos).find((n) => this.repos.repos[n] === folder) ?? folder.split("/").filter(Boolean).pop() ?? folder
  }

  /** A repo's own `agents` cap by its folder (DEV-16777), counted across its projects; null for none. */
  repoCap(folder: string): number | null {
    return this.repos.repoAgents?.[folder] ?? null
  }

  /** An issue's settings, as stagesOf and the others read them (DEV-16777): its project's own (a
   *  sub-issue with none, its parent's; `project` says it when the caller has it), else those of the
   *  repo it works in. */
  settingsFor(issue: Issue, project: string | null = issue.project ?? (issue.parent ? (this.find(issue.parent)?.project ?? null) : null)): (key: string) => string | null {
    return settingsReader((k) => this.projectLabel(project, k), this.repos.repoSettings?.[this.repoFolderOf(issue)])
  }

  /** A project's settings likewise: its root's own, else its repo's (projectFolderOf). */
  projectSettings(slug: string | null): (key: string) => string | null {
    return settingsReader((k) => this.projectLabel(slug, k), slug ? this.repos.repoSettings?.[this.projectFolderOf(slug)] : undefined)
  }

  /** A project's setting and where it comes from (its root, or its repo's entry), for what the screen
   *  shows of it; null when neither sets it. */
  projectSetting(slug: string, key: string): { value: string; from: Source } | null {
    return settingOf((k) => this.projectLabel(slug, k), this.repos.repoSettings?.[this.projectFolderOf(slug)], key)
  }

  /** An issue's key (DEV-12) when it's one held here, a to-do's or a suggestion's likewise, else its ID (#12). */
  keyOf(id: string): string {
    const m = this.roots.get(id)
    return (m && (toIssue(m, this.teams) ?? toTodo(m, this.teams) ?? toSuggestion(m, this.teams))?.key) || `#${id}`
  }

  /** Every suggestion, open and ended, oldest first (DEV-147): the ended ones are what keeps a drop. */
  suggestions(): Suggestion[] {
    const out: Suggestion[] = []
    for (const m of this.roots.values()) {
      const s = toSuggestion(m, this.teams)
      if (s) out.push(s)
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id))
  }

  /** The suggestion with this ID or key, as it is now; null when it isn't one held here. */
  suggestion(idOrKey: string): Suggestion | null {
    const m = this.roots.get(idOrKey) ?? this.roots.get(idOrKey.slice(idOrKey.lastIndexOf("-") + 1))
    const s = m ? toSuggestion(m, this.teams) : null
    return s && (s.id === idOrKey || s.key === idOrKey) ? s : null
  }

  /** Jacob's to-dos, open and done, oldest first (DEV-160). */
  todos(): Todo[] {
    const out: Todo[] = []
    for (const m of this.roots.values()) {
      const t = toTodo(m, this.teams)
      if (t) out.push(t)
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id))
  }

  /** The to-do with this ID, as it is now; null when it isn't one held here. */
  todo(id: string): Todo | null {
    const m = this.roots.get(id)
    return m ? toTodo(m, this.teams) : null
  }

  /** What the task rooted at `id` waits for and hasn't completed, by ID: none unless the board says
   *  it's waiting. A need not held here counts as open. */
  openNeeds(id: string): string[] {
    const task = this.roots.get(id)?.task
    if (task?.state !== "waiting") return []
    return task.needs.filter((n) => this.taskState(n) !== "completed")
  }

  /** Everything the task rooted at `id` needs, completed or not, by ID. */
  needsOf(id: string): string[] {
    return this.roots.get(id)?.task?.needs ?? []
  }

  /** The tasks that wait on the task rooted at `id` (it blocks them), by ID, oldest first: those
   *  held here, unfinished, while `id` hasn't completed. */
  dependents(id: string): string[] {
    if (this.taskState(id) === "completed") return []
    const out: string[] = []
    for (const m of this.roots.values()) {
      const s = m.task?.state
      if (m.re === null && !m.deleted && m.task?.needs?.includes(id) && s !== "completed" && s !== "canceled") out.push(m.id)
    }
    return out.sort((a, b) => Number(a) - Number(b))
  }

  /** Sets what the task rooted at `id` waits for (its blockers), in place of what it waited for.
   *  The board refuses a cycle, a task someone holds and a finished one: that comes back as the
   *  reason, and nothing changes. */
  async setNeeds(id: string, needs: string[]): Promise<string | null> {
    try {
      this.take(await this.team.tasks.needs(id, needs))
      return null
    } catch (err) {
      const e = err as Error & { code?: string }
      const code = e.code ?? e.message
      if (/invalid_needs/.test(code)) return "that would make it wait on itself (a cycle)"
      if (/task_claimed/.test(code)) return "its task is held: blockers change only while no one holds it"
      if (/task_finished/.test(code)) return "its task is finished"
      return e.message
    }
  }

  /** Makes the task rooted at `id` wait for nothing (Jacob said it's done anyway). */
  async dropNeeds(id: string): Promise<void> {
    this.take(await this.team.tasks.needs(id, []))
  }

  /** The state of the task rooted at `id`, as held here; null when it isn't a task held here. */
  taskState(id: string): TaskState | null {
    return this.roots.get(id)?.task?.state ?? null
  }

  /** An issue's replies, oldest first. Loads the thread the first time it's asked for. */
  replies(id: string): Reply[] | null {
    const t = this.threads.get(id)
    if (!t) {
      this.threads.set(id, new Map())
      this.team.thread(id).then(
        (v) => {
          newest(this.threads.get(id)!, v.replies)
          this.changed()
        },
        (err) => ((this.readError = `couldn't read #${id}: ${err.message}`), this.changed()),
      )
      return null
    }
    return [...t.values()]
      .map(toReply)
      .filter((r): r is Reply => r !== null)
      .sort((a, b) => a.at.localeCompare(b.at) || Number(a.id) - Number(b.id))
  }

  // ---- writes. Each takes the board's answer straight away rather than waiting for the feed.


  private take(m: MessageView) {
    if (m.re === null) newest(this.roots, [m])
    else {
      this.keepReply(m)
      const open = this.threads.get(m.re)
      if (open) newest(open, [m])
    }
    this.changed()
  }

  private async write<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      throw new WriteError(what, err)
    }
  }

  clearReadError() {
    this.readError = null
    this.changed()
  }

  /** `o.needs`: the task IDs it waits for; `o.key`: an idempotency key, so a retry makes it once.
   *  The board hands back what a key first made for good, deleted or not: a key whose issue was
   *  deleted makes a fresh one under a key named after it (as startDay does, DEV-13111), so it is
   *  never an issue that isn't there. */
  async createIssue(team: Team, title: string, labels: Record<string, string>, o: { needs?: string[]; key?: string } = {}): Promise<Issue> {
    const create = (key: string | undefined) =>
      this.write("couldn't create the issue", () => this.team.tasks.create(team.channel, { text: title, labels: { [STATUS]: "todo", ...labels }, ...(o.needs?.length ? { needs: o.needs } : {}), ...(key ? { id: key } : {}) }))
    let r = await create(o.key)
    for (let n = 0; r.task.deleted && o.key && n < DAY_RESTARTS; n++) r = await create(`${o.key}-after-${r.task.id}`)
    const issue = toIssue(r.task, this.teams)
    if (!issue) throw new WriteError("couldn't create the issue", new Error(r.task.deleted ? "the issue its key made was deleted each time" : "the board answered with something that isn't an issue"))
    this.take(r.task)
    return issue
  }

  /** A to-do for Jacob (DEV-160): a task labelled kind=todo and assignee=jacob, with no status (it has
   *  no column). `o.project`, `o.due`, `o.from`: its project, date and the issue it came from. */
  async createTodo(team: Team, text: string, o: { project?: string | null; due?: string | null; from?: string | null; key?: string } = {}): Promise<Todo> {
    const labels: Record<string, string> = {
      [ASSIGNEE]: JACOB,
      ...(o.due ? { [DUE]: o.due } : {}),
      ...(o.from ? { [FROM]: o.from } : {}),
      [KIND]: KINDS.todo,
      ...(o.project ? { [PROJECT]: o.project } : {}),
    }
    const r = await this.write("couldn't make the to-do", () => this.team.tasks.create(team.channel, { text, labels, ...(o.key ? { id: o.key } : {}) }))
    this.take(r.task)
    return toTodo(r.task, this.teams)!
  }

  /** Files a suggestion (DEV-147): a task labelled kind=suggestion, with no status, made once per `key`.
   *  The board hands back what a key first made, for good, even ended: that is what keeps a dropped one
   *  dropped, so the answer may be an ended suggestion. Throws a WriteError. */
  async createSuggestion(team: Team, text: string, labels: Record<string, string>, key: string): Promise<Suggestion> {
    const r = await this.write("couldn't file the suggestion", () => this.team.tasks.create(team.channel, { text, labels, id: key }))
    this.take(r.task)
    const s = toSuggestion(r.task, this.teams)
    if (!s) throw new WriteError("couldn't file the suggestion", new Error("its key made something that isn't a suggestion"))
    return s
  }

  /** Ends a suggestion: its `ended` label first, then its task, completed when accepted, else canceled.
   *  Stopped in between, the label says how it ended and this finishes the task (the runner's look
   *  calls it again for one ended whose task is still open). Throws a WriteError. */
  async endSuggestion(id: string, how: Ended, at: string): Promise<void> {
    if (this.labelOf(id, ENDED) !== how) await this.label(id, { [ENDED]: how, [ENDED_AT]: at })
    const state = this.taskState(id)
    if (state === "completed" || state === "canceled") return
    if (how === "accepted") await this.write("couldn't complete the suggestion", () => this.completeTask(id, "accepted"))
    else await this.cancel(id, how)
  }

  /** The lead's thread, made in the first team's channel when there is none (DEV-135): keyed, so two
   *  that need it at once make one. When the one that key made was deleted, the board hands that one
   *  back, and a fresh one is started, keyed after it, as startDay does. Throws a WriteError. */
  async leadThread(): Promise<Lead> {
    const had = this.lead()
    if (had) return had
    const channel = this.teams[0]!.channel
    const r = leadRoot(channel)
    const post = (id: string) => this.write("couldn't start the lead's thread", () => this.team.post(channel, { text: r.text, labels: r.labels, id }))
    let root = await post(r.key)
    for (let n = 0; root.deleted && n < DAY_RESTARTS; n++) root = await post(`${r.key}-after-${root.id}`)
    this.take(root)
    const lead = toLead(root)
    if (!lead) throw new WriteError("couldn't start the lead's thread", new Error("it was deleted each time it was started"))
    return lead
  }

  /** Labels a root. `label` answers no message, so the change shows at once here, and the feed's
   *  newer view of the message (a higher version) replaces it. One the board refuses is taken back
   *  here too (DEV-10152), and throws. */
  async label(id: string, set: Record<string, string>, unset: readonly Label[] = []): Promise<void> {
    const mine = this.showLabels(id, set, unset)
    try {
      await this.write(`couldn't label #${id}`, () => this.team.label(id, { set, unset: [...unset] }))
    } catch (err) {
      if (mine) this.labelDone(id, mine, false)
      throw err
    }
    if (mine) this.labelDone(id, mine, true)
  }

  /** Shows a label write here before the board has answered it. */
  private showLabels(id: string, set: Record<string, string>, unset: readonly Label[]): Labelling | null {
    const root = this.roots.get(id)
    if (!root) return null
    const now: Labelling["now"] = { ...set, ...Object.fromEntries(unset.map((k) => [k, undefined])) }
    const mine = { version: root.version, now, had: Object.fromEntries(Object.keys(now).map((k) => [k, root.labels?.[k]])) }
    this.labelling.set(id, [...(this.labelling.get(id) ?? []), mine])
    this.roots.set(id, { ...root, labels: withLabels(root.labels, now) })
    this.changed()
    return mine
  }

  /** The board answered a label write. Refused, each label it changed goes back to what it was, unless
   *  another write has changed it since: if that one is refused in turn, it goes back to the same. Once
   *  the board's own newer view of the root is here, that's the truth and there's nothing to take back. */
  private labelDone(id: string, mine: Labelling, ok: boolean) {
    const all = this.labelling.get(id) ?? []
    const at = all.indexOf(mine)
    const rest = all.filter((l) => l !== mine)
    if (rest.length) this.labelling.set(id, rest)
    else this.labelling.delete(id)
    // Taken: what an earlier write, still unanswered, would put back isn't what's on the board now.
    if (ok) return void all.slice(0, at).forEach((l) => Object.keys(mine.now).forEach((k) => delete l.had[k]))
    const root = this.roots.get(id)
    if (root?.version !== mine.version) return
    const back: Labelling["had"] = {}
    for (const [k, v] of Object.entries(mine.had)) {
      const after = all.slice(at + 1).find((l) => l.version === mine.version && k in l.had)
      if (after) after.had[k] = v
      else if (root.labels?.[k] === mine.now[k]) back[k] = v
    }
    this.roots.set(id, { ...root, labels: withLabels(root.labels, back) })
    this.changed()
  }

  /** An issue's replies, oldest first, read from the board when they aren't held yet. */
  async thread(id: string): Promise<Reply[]> {
    if (!this.threads.get(id)?.size) {
      const v = await this.team.thread(id)
      newest(this.threads.get(id) ?? this.threads.set(id, new Map()).get(id)!, v.replies)
    }
    return this.replies(id) ?? []
  }

  /** Completes the task rooted at `id`, as Jacob, for an issue moved to Done (or a to-do finished,
   *  `result` saying so). The board can't
   *  complete a task no one holds, so it claims it first, after taking down what stops a claim: a
   *  failed task is reopened, a held one unblocked, and one kept for a profile returned to the
   *  pool. Throws when it can't: canceled, still waiting for a task it needs (only Jacob drops a
   *  need, when he answers the screen's question), or held by an agent's live claim. */
  async completeTask(id: string, result = "moved to Done"): Promise<void> {
    const tasks = this.team.tasks
    let task = (await this.team.thread(id, { limit: 1 })).message.task
    if (!task) throw new Error("it isn't a task")
    const step = (m: MessageView) => (this.take(m), (task = m.task))
    if (task.state === "completed") return
    if (task.state === "canceled") throw new Error("its task was canceled")
    if (task.state === "failed") step(await tasks.reopen(id))
    if (task?.state === "blocked") step(await tasks.unblock(id))
    if (task?.state === "waiting") throw new Error(`it still waits on ${andList(task.needs.map((n) => this.keyOf(n)))}`)
    if (task?.for) step(await tasks.assign(id, null))
    const claim = await tasks.claim(id, { lease: 60 })
    this.take(await claim.complete(result))
  }

  /** Cancels the task rooted at `id` (`issue cancel`): it never completes, and what waits on it keeps
   *  waiting. The board refuses a finished one. */
  async cancel(id: string, reason: string): Promise<void> {
    this.take(await this.write(`couldn't cancel #${id}`, () => this.team.tasks.cancel(id, reason)))
  }

  /** Replaces the text of the message `id` (an issue's title and description, `issue edit`). The board
   *  answers no message, so it's read again for the change to show here. */
  async edit(id: string, text: string): Promise<void> {
    await this.write(`couldn't edit #${id}`, () => this.team.edit(id, text))
    this.take((await this.team.thread(id, { limit: 1 })).message)
  }

  /** `key` makes it idempotent: the same key never posts twice (the board's idempotency key). */
  async reply(id: string, text: string, labels?: Record<string, string>, key: string = crypto.randomUUID()): Promise<MessageView> {
    const m = await this.write(`couldn't reply on #${id}`, () => this.team.reply(id, { text, ...(labels ? { labels } : {}), id: key }))
    this.take(m)
    return m
  }

  /** Changes a milestone's reply (`issue milestone edit`, DEV-13974): its text when `text` isn't null,
   *  then its labels. The board answers neither with the message, so the project's thread is read again
   *  for the change to show here. Throws a WriteError. */
  async changeMilestone(m: Milestone, text: string | null, set: Record<string, string>, unset: readonly Label[] = []): Promise<void> {
    if (text !== null) await this.write(`couldn't edit the milestone ${m.name}`, () => this.team.edit(m.id, text))
    if (Object.keys(set).length || unset.length) await this.write(`couldn't label the milestone ${m.name}`, () => this.team.label(m.id, { set, unset: [...unset] }))
    const root = this.milestoneReplies.get(m.id)?.re
    const r = root ? this.roots.get(root) : undefined
    if (r) await this.loadMilestones(r)
    this.changed()
  }

  /** Posts a milestone's reply in a project's thread (`issue milestone new`, DEV-13974), once per
   *  `key`. When the reply that key made was deleted (a milestone made, deleted by hand, made again),
   *  the board hands that one back: a fresh one is posted then, keyed after the deleted one, as
   *  startDay does for the log (DEV-12668). Throws a WriteError. */
  async postMilestone(root: string, text: string, labels: Record<string, string>, key: string): Promise<MessageView> {
    let m = await this.reply(root, text, labels, key)
    for (let n = 0; m.deleted && n < DAY_RESTARTS; n++) m = await this.reply(root, text, labels, `${key}-after-${m.id}`)
    if (m.deleted) throw new WriteError("couldn't make the milestone", new Error("its reply was deleted each time it was made"))
    return m
  }

  /** A project's root, by its slug; null when there's no such project. */
  projectRoot(slug: string): string | null {
    return this.projects().find((p) => p.slug === slug)?.id ?? null
  }

  /** The team whose channel a project's root is in: where a suggestion about it goes (DEV-147). */
  projectTeam(slug: string): Team | null {
    const root = this.projectRoot(slug)
    const channel = root ? this.roots.get(root)?.channel : undefined
    return (channel && this.teams.find((t) => t.channel === channel)) || null
  }

  // ---- the daily log (DEV-133, src/log.ts). Its channel isn't a team's, so none of it is held here:
  // each of these asks the board.

  /** A day's thread in the log channel, its oldest if two were started; null when nothing was logged
   *  that day. */
  async logDay(channel: string, day: string): Promise<MessageView | null> {
    const found = await this.team.threads({ channel, label: { [KIND]: KINDS.log, [DAY]: day }, limit: 20 })
    const roots = found.threads.map((t) => t.message).filter((m) => m.re === null && !m.deleted && m.labels?.[DAY] === day)
    return roots.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null
  }

  /** Posts an entry in a day's thread, starting the thread with the day's first. `key` makes the
   *  entry's own post idempotent. Throws a WriteError. */
  async logEntry(channel: string, day: string, text: string, labels: Record<string, string>, key: string = crypto.randomUUID()): Promise<MessageView> {
    return this.write("couldn't log it", async () => {
      const root = (await this.logDay(channel, day)) ?? (await this.startDay(channel, day))
      return this.team.reply(root.id, { text, labels, id: key })
    })
  }

  /** Starts a day's thread, posted with the day's key so two writers starting it at once make one.
   *  When the thread that key made was deleted, the board hands that one back, and an entry replied to
   *  it would be lost from the day (DEV-12668): a fresh thread is started then, with a key named after
   *  the deleted one, so two writers still make one. */
  private async startDay(channel: string, day: string): Promise<MessageView> {
    const r = dayRoot(day)
    let root = await this.team.post(channel, { text: r.text, labels: r.labels, id: r.key })
    for (let n = 0; root.deleted && n < DAY_RESTARTS; n++) root = await this.team.post(channel, { text: r.text, labels: r.labels, id: `${r.key}-after-${root.id}` })
    if (root.deleted) throw new Error(`the log's thread for ${day} was deleted each time it was started`)
    return root
  }

  /** Every reply of a day's thread, oldest first; null when nothing was logged that day. */
  async logEntries(channel: string, day: string): Promise<MessageView[] | null> {
    const root = await this.logDay(channel, day)
    if (!root) return null
    const out: MessageView[] = []
    for (let after = root.id; ; ) {
      const page = (await this.team.thread(root.id, { after, limit: LOG_PAGE })).replies
      out.push(...page)
      if (page.length < LOG_PAGE) break
      after = page.at(-1)!.id
    }
    return out
  }
}

/** How many deleted threads of a day, or of the lead's, are started again after before it gives up, and deleted
 *  issues a keyed createIssue makes again after: past one or two, someone is deleting them on purpose. */
const DAY_RESTARTS = 5

/** How many of a project's replies one read of the board takes, looking for its milestones. */
const THREAD_PAGE = 200

/** How many of a day's entries one read of the board takes. */
const LOG_PAGE = 200

/** `labels` with each of `change` set, or taken off where it's undefined. */
function withLabels(labels: MessageView["labels"], change: Record<string, string | undefined>): MessageView["labels"] {
  return Object.fromEntries(Object.entries({ ...labels, ...change }).filter((e): e is [string, string] => e[1] !== undefined))
}
