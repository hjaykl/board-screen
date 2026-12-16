// The board, for tests: one fake, so a test never hand-rolls part of Store (DEV-10488).
//   FakeStore   the real Store over a board kept in memory here: every read and write is Store's own
//               code over real MessageViews (so toIssue and toReply run for real), and it's accepted
//               wherever a Store is, with no cast. A new method on Store is there by itself; one that
//               calls the board for something FakeBoard lacks fails loudly. It holds its own copy of
//               the messages, as Store does over the real board: a write shows in it only if Store
//               takes the board's answer, so one that forgets to fails a test here too (DEV-10893).
//   FakeBoard   the board client behind it: it keeps what it's given, records each write (`writes`),
//               refuses one when told to (`refuse`), and follows the board's rules for tasks, which
//               test/store.test.ts holds it to by running the same tests on the real board's code.
//   project(), task(), message()   MessageViews, as the board gives them: a project's root, an issue's
//               root, a reply. issue() and reply() are the Issue and Reply the model makes of them.
// Unlike the board's own in-memory backend (@vercel/board/backend-local), IDs are the test's to choose
// and a change Store isn't answered with (a task made ready when the one it needed completes) arrives at
// once, as put() brings it, where the live feed would bring it a moment later.

import {
  type Board,
  BoardError,
  type ClaimedTask,
  type MessageView,
} from "@vercel/board"
import {
  type Label,
  labelFits,
} from "../src/labels"
import {
  type Issue,
  type Reply,
  type Team,
  toIssue,
  toReply,
} from "../src/model"
import {
  type RepoConfig,
  Store,
} from "../src/store"

export const DEV: Team = { channel: "dev", key: "DEV", name: "Dev" }
/** Labels by names the board knows (src/labels.ts), so a test's typo is tsc's error rather than a
 *  test that passes for nothing; the tests spell them out, which pins what the board holds. */
export type Labels = Partial<Record<Label, string>>
type Task = NonNullable<MessageView["task"]>

/** When what a test makes was written, unless it says: a fixed time, before anything posted in the test. */
export const AT = "2026-12-14T10:00:00.000Z"

// ---- messages

const ME = "lab:user:jacob"
let version = 1 // grows with every view made, so a later one always replaces an earlier one

function view(id: string, o: Partial<MessageView>): MessageView {
  return {
    id,
    channel: DEV.channel,
    text: `#${id}`,
    re: null,
    replyTo: null,
    thread: `thread-${o.re ?? id}`,
    labels: {},
    reactions: {},
    by: { actor: ME, principal: ME, profile: null },
    noSync: false,
    origin: null,
    from: null,
    createdAt: AT,
    editedAt: null,
    deleted: false,
    undelivered: {},
    attachments: [],
    links: [],
    version: version++,
    revision: 1,
    author: { kind: "person", handle: "jacob", name: "Jacob", avatar: null },
    blocks: [],
    ...o,
  }
}

/** An issue's root: a task, ready unless `task` says otherwise (waiting when it only says needs). */
export function task(id: string, labels: Labels = {}, { task: t, ...o }: Partial<Omit<MessageView, "task">> & { task?: Partial<Task> } = {}): MessageView {
  const state = t?.state ?? (t?.needs?.length ? "waiting" : "ready")
  return view(id, { labels, ...o, task: { owner: ME, by: ME, for: null, needs: [], epoch: 0, claim: null, blocked: null, result: null, reason: null, ...t, state } })
}

/** A project's root: its name and description, and its settings (prs, push, test…). */
export const project = (id: string, slug: string, settings: Labels = {}, o: Partial<MessageView> = {}): MessageView => view(id, { text: slug, labels: { kind: "project", project: slug, ...settings }, ...o })

/** A reply in the thread rooted at `re`: Jacob's, unless its labels name an author. */
export const message = (id: string, re: string, text: string, labels: Labels = {}, o: Partial<MessageView> = {}): MessageView => view(id, { re, replyTo: re, text, labels, ...o })

/** An issue as the model makes it, in Todo, with the fields given in place of its own. */
export const issue = (id: string, o: Partial<Issue> = {}): Issue => ({ ...toIssue(task(id), [DEV])!, ...o })

/** A reply as the model makes it: an agent's when `labels` name an author, else Jacob's. */
export const reply = (id: string, text: string, labels: Labels = {}, o: Partial<Reply> = {}): Reply => ({ ...toReply(message(id, "1", text, labels))!, ...o })

// ---- the board

/** An error of the board's own, as its client throws it. */
const refusal = (code: string, why: string, status: number) => new BoardError(code, why, status, { origin: "board" })

/** Refuses, as the board does, a label value over 256 characters or with a control character
 *  (DEV-11367): a runner write that would be refused for real is refused here too. */
function checkLabels(labels: Labels | undefined) {
  for (const [k, v] of Object.entries(labels ?? {})) if (!labelFits(v)) throw refusal("invalid_request", `label ${k}: a label value is at most 256 characters, with no control character`, 400)
}

/** A write the board took, as it was asked. */
export type Write =
  | { kind: "assign"; id: string; to: string | null }
  | { kind: "cancel"; id: string; reason: string }
  | { kind: "claim"; id: string }
  | { kind: "complete"; id: string }
  | {
      kind: "create"
      id: string
      key?: string
      labels: Labels
      needs: string[]
      text: string
    }
  | { kind: "edit"; id: string; text: string }
  | { kind: "label"; id: string; set: Labels; unset: string[] }
  | { kind: "needs"; id: string; needs: string[] }
  | {
      kind: "post"
      channel: string
      id: string
      key?: string
      labels: Labels
      text: string
    }
  | { kind: "reopen"; id: string }
  | { kind: "reply"; id: string; text: string; labels?: Labels; key?: string }
  | { kind: "unblock"; id: string }
type Kind = Write["kind"]
type Of<K extends Kind> = Omit<Extract<Write, { kind: K }>, "kind">

// What Store calls of the client, by the client's own types, so one whose shape changes there doesn't
// compile here (`create` and `claim` have several shapes: only the one Store uses is here). One a line, in
// name order.
type Tasks = Pick<
  Board["tasks"],
  | "assign"
  | "cancel"
  | "list"
  | "needs"
  | "reopen"
  | "unblock"
>
type Client = Pick<
  Board,
  | "edit"
  | "events"
  | "label"
  | "post"
  | "reply"
  | "thread"
  | "threads"
>

export class FakeBoard implements Client {
  roots = new Map<string, MessageView>()
  replies = new Map<string, MessageView[]>() // by their root's ID
  writes: Write[] = []
  private refused = new Map<Kind | "thread", { why: string; status: number }>()
  private keys = new Map<string, MessageView>() // what each idempotency key made
  /** A root changed here in a way no write's answer shows (a task made ready when the one it needed
   *  completes): the live feed brings it to the store over it (FakeStore.put). */
  onFeed = (_m: MessageView) => {}

  /** `nextId`: the ID of the next message posted, counting up from there. */
  constructor(public nextId = 1000) {}

  /** Refuses every write of `kind` from now on ("thread": reading one), saying `why`; none takes them again.
   *  For good (403) unless `status` says the board couldn't just then (502: no answer). */
  refuse(kind: Kind | "thread", why: string | null, status = 403) {
    if (why === null) this.refused.delete(kind)
    else this.refused.set(kind, { why, status })
  }
  private check(kind: Kind | "thread") {
    const no = this.refused.get(kind)
    if (no) throw refusal(no.status === 403 ? "forbidden" : "unreachable", no.why, no.status)
  }

  /** The writes of one kind, in order. */
  wrote<K extends Kind>(kind: K): Of<K>[] {
    return this.writes.filter((w) => w.kind === kind).map(({ kind: _, ...w }) => w as Of<K>)
  }

  private root(id: string): MessageView {
    const m = this.roots.get(id)
    if (!m) throw refusal("message_not_found", `message not found: #${id}`, 404)
    return m
  }
  private taskAt(id: string): Task {
    const t = this.root(id).task
    if (!t) throw refusal("not_a_task", `#${id} isn't a task`, 409)
    return t
  }
  private set(id: string, o: Partial<MessageView>): MessageView {
    const m = { ...this.root(id), ...o, version: version++ }
    this.roots.set(id, m)
    return m
  }
  /** A task's next state: `waiting` in place of ready while something it needs hasn't completed. */
  private move(id: string, o: Partial<Task>): MessageView {
    const t = { ...this.taskAt(id), ...o }
    const open = t.needs.some((n) => this.roots.get(n)?.task?.state !== "completed")
    return this.set(id, { task: { ...t, state: t.state === "ready" && open ? "waiting" : t.state } })
  }
  private unfinished(id: string, over: Task["state"][] = ["completed", "canceled"]): Task {
    const t = this.taskAt(id)
    if (over.includes(t.state)) throw refusal("task_finished", `#${id} is ${t.state}`, 409)
    return t
  }

  // ---- what Store calls

  /** `after`: only the replies after that one (the root: all), `limit` the first that many of them. */
  async thread(id: string, range: { after?: string; limit?: unknown } = {}) {
    this.check("thread")
    const limit = Number(range.limit) || 0
    let replies = [...(this.replies.get(id) ?? [])]
    if (range.after && range.after !== id) replies = replies.slice(replies.findIndex((r) => r.id === range.after) + 1)
    if (limit) replies = range.after ? replies.slice(0, limit) : replies.slice(-limit)
    return { message: this.root(id), replies, cursor: "" }
  }

  /** The threads in `channel` whose root has every label asked for: as Store asks, by a record. */
  async threads(q: { channel?: string; label?: Record<string, string> | string[] } = {}) {
    const want = Object.entries(Array.isArray(q.label) ? {} : (q.label ?? {}))
    const roots = [...this.roots.values()].filter((m) => (!q.channel || m.channel === q.channel) && want.every(([k, v]) => m.labels[k] === v))
    const threads = roots.map((m) => {
      const replies = this.replies.get(m.id) ?? []
      return { message: m, replies: replies.length, last: replies.at(-1) ?? null }
    })
    return { threads, cursor: "", older: null }
  }

  /** Labels a root, or a reply (a milestone's, DEV-13974), as the board labels any message. */
  async label(id: string, { set = {}, unset = [] }: { set?: Record<string, string>; unset?: string[] }) {
    this.check("label")
    checkLabels(set)
    const reply = this.roots.has(id) ? undefined : [...this.replies.values()].flat().find((r) => r.id === id && !r.deleted)
    const labels = { ...(reply ?? this.root(id)).labels, ...set }
    for (const k of unset) delete labels[k]
    if (reply) this.replies.set(reply.re!, this.replies.get(reply.re!)!.map((r) => (r.id === id ? { ...r, labels, version: version++ } : r)))
    else this.set(id, { labels })
    this.writes.push({ kind: "label", id, set, unset })
    return { ok: true as const }
  }

  async reply(id: string, input: string | { text: string; labels?: Labels; id?: string }) {
    this.check("reply")
    const o = typeof input === "string" ? { text: input } : input
    checkLabels(o.labels)
    const had = o.id ? this.keys.get(`reply ${o.id}`) : undefined
    if (had) return this.replies.get(had.re!)?.find((r) => r.id === had.id) ?? had // as it is now: deleted since, the board gives its tombstone
    this.root(id)
    const m = message(String(this.nextId++), id, o.text, o.labels, { createdAt: new Date().toISOString() })
    this.replies.set(id, [...(this.replies.get(id) ?? []), m])
    if (o.id) this.keys.set(`reply ${o.id}`, m)
    this.writes.push({ kind: "reply", id, text: o.text, ...(o.labels ? { labels: o.labels } : {}), ...(o.id ? { key: o.id } : {}) })
    return m
  }

  /** Starts a thread: once per idempotency key, as the board does. */
  async post(channel: string, input: string | { text: string; labels?: Labels; id?: string }) {
    this.check("post")
    const o = typeof input === "string" ? { text: input } : input
    const had = o.id ? this.keys.get(`post ${o.id}`) : undefined
    if (had) return this.roots.get(had.id) ?? had // as it is now: deleted since, the board gives its tombstone
    const id = String(this.nextId++)
    const m = view(id, { channel, text: o.text, labels: o.labels ?? {}, createdAt: new Date().toISOString() })
    this.roots.set(id, m)
    if (o.id) this.keys.set(`post ${o.id}`, m)
    this.writes.push({ kind: "post", id, channel, text: o.text, labels: o.labels ?? {}, ...(o.id ? { key: o.id } : {}) })
    return m
  }

  async edit(id: string, text: string) {
    this.check("edit")
    const m = this.roots.get(id) ? this.root(id) : [...this.replies.values()].flat().find((r) => r.id === id)
    if (!m || m.deleted) throw refusal("message_not_found", `message not found: #${id}`, 404)
    if (m.re === null) this.set(id, { text, editedAt: new Date().toISOString(), revision: m.revision + 1 })
    else this.replies.set(m.re, this.replies.get(m.re)!.map((r) => (r.id === id ? { ...r, text, version: version++, revision: r.revision + 1 } : r)))
    this.writes.push({ kind: "edit", id, text })
    return { ok: true as const }
  }

  /** No live feed: a test says what arrives (FakeStore.put). */
  async *events() {}

  tasks = {
    list: async () => ({ tasks: [...this.roots.values()].filter((m) => m.task).map((m) => ({ message: m, replies: this.replies.get(m.id)?.length ?? 0, last: this.replies.get(m.id)?.at(-1) ?? null })), cursor: "" }),

    create: async (channel: string, o: { text: string; labels?: Labels; needs?: string[]; id?: string }) => {
      this.check("create")
      checkLabels(o.labels)
      const had = o.id ? this.keys.get(`create ${o.id}`) : undefined
      // The board keeps a key for good, and only for the write that first used it: in another channel
      // it is a different write.
      if (had && had.channel !== channel) throw refusal("duplicate_id", "that id was already used for a different write", 409)
      if (had) return { task: this.root(had.id) }
      const id = String(this.nextId++)
      const needs = o.needs ?? []
      this.roots.set(id, task(id, o.labels, { channel, text: o.text, createdAt: new Date().toISOString(), task: { state: "ready", needs } }))
      const m = this.move(id, {})
      if (o.id) this.keys.set(`create ${o.id}`, m)
      this.writes.push({ kind: "create", id, text: o.text, labels: o.labels ?? {}, needs, ...(o.id ? { key: o.id } : {}) })
      return { task: m }
    },

    needs: async (id: string, needs: string[]) => {
      this.check("needs")
      const t = this.unfinished(id, ["completed", "canceled", "failed"])
      if (t.state === "claimed") throw refusal("task_claimed", `#${id} is claimed until ${t.claim!.until}: what it needs changes once no one holds it`, 409)
      const waitsOn = (n: string): boolean => n === id || !!this.roots.get(n)?.task?.needs.some(waitsOn)
      const loop = needs.find(waitsOn)
      if (loop) throw refusal("invalid_needs", `needs: #${loop} waits for #${id} already: they would wait for each other`, 400)
      const m = this.move(id, { needs, ...(t.state === "waiting" ? { state: "ready" as const } : {}) })
      this.writes.push({ kind: "needs", id, needs })
      return m
    },

    reopen: async (id: string) => {
      this.check("reopen")
      const t = this.unfinished(id)
      this.writes.push({ kind: "reopen", id })
      return t.state === "failed" ? this.move(id, { state: "ready", reason: null }) : this.root(id)
    },

    unblock: async (id: string) => {
      this.check("unblock")
      const t = this.unfinished(id)
      this.writes.push({ kind: "unblock", id })
      return t.state === "blocked" ? this.move(id, { state: "ready", blocked: null }) : this.root(id)
    },

    assign: async (id: string, to: string | null) => {
      this.check("assign")
      this.unfinished(id)
      this.writes.push({ kind: "assign", id, to })
      return this.move(id, { for: to })
    },

    cancel: async (id: string, reason: string) => {
      this.check("cancel")
      const t = this.unfinished(id)
      this.writes.push({ kind: "cancel", id, reason })
      return this.set(id, { task: { ...t, state: "canceled", claim: null, reason } })
    },

    claim: async (id: string): Promise<Pick<ClaimedTask, "complete">> => {
      this.check("claim")
      const t = this.unfinished(id, ["completed", "canceled", "failed"])
      if (t.state !== "ready") throw refusal(`task_${t.state}`, t.state === "claimed" ? `#${id} is claimed until ${t.claim!.until}` : `#${id} is ${t.state}`, 409)
      if (t.for && t.for !== ME) throw refusal("task_assigned", `#${id} is for ${t.for}`, 409)
      this.move(id, { state: "claimed", epoch: t.epoch + 1, claim: { actor: ME, until: new Date(Date.now() + 60_000).toISOString() } })
      this.writes.push({ kind: "claim", id })
      return {
        complete: async (result?: string) => {
          this.check("complete")
          const m = this.move(id, { state: "completed", claim: null, result: result ?? null })
          this.writes.push({ kind: "complete", id })
          // What waited only for this one is ready.
          for (const w of [...this.roots.values()]) if (w.task?.state === "waiting" && w.task.needs.includes(id)) this.onFeed(this.move(w.id, { state: "ready" }))
          return m
        },
      }
    },
  } satisfies Tasks & Record<"create" | "claim", unknown>
}

// ---- the store over it

export class FakeStore extends Store {
  readonly board: FakeBoard

  /** Filled with `views` (project(), task(), message()), every thread among them read already. */
  /** `repos`: the config's repos, for their settings and caps (DEV-16777); none unless given. */
  constructor(views: MessageView[] = [], o: { teams?: Team[]; nextId?: number; repos?: RepoConfig } = {}) {
    super(o.teams ?? [DEV], o.repos)
    this.board = new FakeBoard(o.nextId)
    this["team"] = this.board as unknown as Board // the one cast: the rest of the client isn't faked
    this.board.onFeed = (m) => this.put(m)
    this.put(...views)
  }

  /** Messages arriving on the board, as its feed brings them: new ones, or newer views of old ones.
   *  The board and the store each take their own copy. */
  put(...views: MessageView[]) {
    for (const m of views) {
      if (m.re === null) {
        this.board.roots.set(m.id, m)
        this["roots"].set(m.id, m)
        continue
      }
      this.board.replies.set(m.re, [...(this.board.replies.get(m.re) ?? []).filter((r) => r.id !== m.id), m])
      this["keepReply"](m) // a project's update, or a milestone (DEV-13974)
      this.open(m.re)
    }
    this["changed"]()
  }

  /** Its thread as if already read, so replies() answers at once. */
  open(...ids: string[]) {
    for (const id of ids) this["threads"].set(id, new Map(this.board.replies.get(id)?.map((r) => [r.id, r])))
  }

  /** A root as the board holds it. */
  root(id: string): MessageView {
    const m = this.board.roots.get(id)
    if (!m) throw new Error(`the test's board has no #${id}`)
    return m
  }
  labels = (id: string): Labels => this.root(id).labels

  /** The issue with this ID, as the screen and the runner see it. */
  issue(id: string): Issue {
    const i = this.issues().find((i) => i.id === id)
    if (!i) throw new Error(`the test's board has no issue #${id}`)
    return i
  }

  /** Someone else's change to a root's labels (undefined takes one off): not recorded as a write. */
  relabel(id: string, change: Record<string, string | undefined>) {
    const labels = Object.fromEntries(Object.entries({ ...this.labels(id), ...change }).filter((e): e is [string, string] => e[1] !== undefined))
    this.put({ ...this.root(id), labels, version: version++ })
  }

  /** The same for its task: its state, what it needs. */
  retask(id: string, change: Partial<Task>) {
    const { task: t, ...m } = this.root(id)
    this.put({ ...m, task: { ...t!, ...change }, version: version++ })
  }

  // The writes tests ask about most.
  get posted() {
    return this.board.wrote("reply")
  }
  get created() {
    return this.board.wrote("create")
  }
  get labelled() {
    return this.board.wrote("label")
  }
  get completed() {
    return this.board.wrote("complete").map((w) => w.id)
  }
}

/** The time a test that runs git many times gets (DEV-12950): bun's 5s is plenty alone, but the
 *  landing check runs the whole suite on the machine the agents load, and there three of these timed
 *  out with nothing wrong. It only bounds a hang: no result depends on how long one took. */
export const GIT_TIMEOUT = 30_000
