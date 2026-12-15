// The board, as the screen and the runner each hold it: a snapshot of every team's tasks and
// projects, kept current by the board's live feed, and the writes they make. Readers ask `issues()`,
// `projects()` and `replies()`; `subscribe` tells them when something changed.

import { board, type MessageView } from "@vercel/board"
import { andList, newest, toIssue, toProject, toReply, type Issue, type Project, type Reply, type TaskState, type Team } from "./model"

type Listener = () => void

export class Store {
  private team = board()
  private roots = new Map<string, MessageView>() // task roots and project roots, by ID
  private lastReply = new Map<string, MessageView>() // a project's latest reply, by its root's ID
  private threads = new Map<string, Map<string, MessageView>>() // replies of threads that are open, by root ID
  private listeners = new Set<Listener>()
  private abort = new AbortController()
  version = 0
  feed: "connecting" | "live" | "retrying" = "connecting"
  error: string | null = null

  constructor(readonly teams: Team[]) {}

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
      const projects = await this.team.threads({ channel: t.channel, label: { kind: "project" }, limit: 500 })
      for (const p of projects.threads) {
        newest(this.roots, [p.message])
        if (p.last) this.lastReply.set(p.message.id, p.last)
      }
    }
    this.changed()
    void this.follow()
  }

  private async follow() {
    const channels = new Set(this.teams.map((t) => t.channel))
    try {
      for await (const e of this.team.events({}, { signal: this.abort.signal, onState: (s) => ((this.feed = s), this.changed()) })) {
        const m = e.message
        if (!m || !channels.has(m.channel)) continue
        if (m.re === null) newest(this.roots, [m])
        else {
          const root = this.roots.get(m.re)
          if (root?.labels?.kind === "project") {
            const had = this.lastReply.get(m.re)
            if (!had || had.createdAt <= m.createdAt) this.lastReply.set(m.re, m)
          }
          const open = this.threads.get(m.re)
          if (open) newest(open, [m])
        }
        this.changed()
      }
    } catch (err) {
      if (!this.abort.signal.aborted) {
        this.error = `the board's feed stopped: ${(err as Error).message}`
        this.changed()
      }
    }
  }

  stop() {
    this.abort.abort()
  }

  issues(): Issue[] {
    const out: Issue[] = []
    for (const m of this.roots.values()) {
      const i = toIssue(m, this.teams)
      if (i) out.push({ ...i, blockedBy: this.openNeeds(i.id) })
    }
    return out.sort((a, b) => Number(a.id) - Number(b.id))
  }

  projects(): Project[] {
    const out: Project[] = []
    for (const m of this.roots.values()) {
      const p = toProject(m, this.lastReply.get(m.id) ?? null)
      if (p) out.push(p)
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  labelOf(id: string, key: string): string | null {
    return this.roots.get(id)?.labels?.[key] ?? null
  }

  /** A label on a project's root (its settings: review.team, push, test), by its slug; null when
   *  there's no such project or label. */
  projectLabel(slug: string | null, key: string): string | null {
    if (!slug) return null
    for (const m of this.roots.values()) if (m.re === null && m.labels?.kind === "project" && m.labels.project === slug && !m.deleted) return m.labels[key] ?? null
    return null
  }

  /** An issue's key (DEV-12) when it's one held here, else its ID (#12). */
  keyOf(id: string): string {
    const m = this.roots.get(id)
    return (m && toIssue(m, this.teams)?.key) || `#${id}`
  }

  /** What the task rooted at `id` waits for and hasn't completed, by ID: none unless the board says
   *  it's waiting. A need not held here counts as open. */
  openNeeds(id: string): string[] {
    const task = this.roots.get(id)?.task
    if (task?.state !== "waiting") return []
    return task.needs.filter((n) => this.taskState(n) !== "completed")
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
        (err) => ((this.error = `couldn't read #${id}: ${err.message}`), this.changed()),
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
      const open = this.threads.get(m.re)
      if (open) newest(open, [m])
    }
    this.changed()
  }

  private async attempt<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn()
    } catch (err) {
      this.error = `${what}: ${(err as Error).message}`
      this.changed()
      return null
    }
  }

  clearError() {
    this.error = null
    this.changed()
  }

  /** Why the write that just failed was refused, without what it was (the caller says that), and
   *  taken, so the screen doesn't say it a second time. */
  takeError(): string {
    const why = this.error?.replace(/^couldn't [^:]+: /, "") ?? "the board refused it"
    this.clearError()
    return why
  }

  /** `o.needs`: the task IDs it waits for; `o.key`: an idempotency key, so a retry makes it once. */
  async createIssue(team: Team, title: string, labels: Record<string, string>, o: { needs?: string[]; key?: string } = {}): Promise<Issue | null> {
    const r = await this.attempt("couldn't create the issue", () =>
      this.team.tasks.create(team.channel, { text: title, labels: { status: "todo", ...labels }, ...(o.needs?.length ? { needs: o.needs } : {}), ...(o.key ? { id: o.key } : {}) }),
    )
    if (!r) return null
    this.take(r.task)
    return toIssue(r.task, this.teams)
  }

  /** Labels a root. `label` answers no message, so the change shows at once here, and the feed's
   *  newer view of the message (a higher version) replaces it. */
  async label(id: string, set: Record<string, string>, unset: string[] = []) {
    const root = this.roots.get(id)
    if (root) {
      const labels = { ...root.labels, ...set }
      for (const k of unset) delete labels[k]
      this.roots.set(id, { ...root, labels })
      this.changed()
    }
    await this.attempt(`couldn't label #${id}`, () => this.team.label(id, { set, unset }))
  }

  /** An issue's replies, oldest first, read from the board when they aren't held yet. */
  async thread(id: string): Promise<Reply[]> {
    if (!this.threads.get(id)?.size) {
      const v = await this.team.thread(id)
      newest(this.threads.get(id) ?? this.threads.set(id, new Map()).get(id)!, v.replies)
    }
    return this.replies(id) ?? []
  }

  /** Completes the task rooted at `id`, as Jacob, for an issue moved to Done. The board can't
   *  complete a task no one holds, so it claims it first, after taking down what stops a claim: a
   *  failed task is reopened, a held one unblocked, and one kept for a profile returned to the
   *  pool. Throws when it can't: canceled, still waiting for a task it needs (only Jacob drops a
   *  need, when he answers the screen's question), or held by an agent's live claim. */
  async completeTask(id: string): Promise<void> {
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
    this.take(await claim.complete("moved to Done"))
  }

  /** `key` makes it idempotent: the same key never posts twice (the board's idempotency key). */
  async reply(id: string, text: string, labels?: Record<string, string>, key: string = crypto.randomUUID()) {
    const m = await this.attempt(`couldn't reply on #${id}`, () => this.team.reply(id, { text, ...(labels ? { labels } : {}), id: key }))
    if (m) this.take(m)
    return m
  }
}
