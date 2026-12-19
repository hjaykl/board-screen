// Jacob's to-dos (DEV-160): the model (src/todos.ts), the store's reads and writes, and finishing one
// through Actions over the fake board.
import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { pending } from "../src/requests"
import { toIssue } from "../src/model"
import {
  dueText,
  parseTodo,
  sortTodos,
  type Todo,
  todoDoneText,
  todoWaiters,
  toTodo,
  waitsOnYou,
} from "../src/todos"
import { finishedText } from "../src/ui/use-todos"
import { Watcher } from "../src/watch"
import {
  AT,
  DEV,
  FakeStore,
  issue,
  type Labels,
  task,
} from "./fakes"

const TODO: Labels = { kind: "todo", assignee: "jacob" }
const todo = (id: string, o: Partial<Todo> = {}): Todo => ({ ...toTodo(task(id, TODO), [DEV])!, ...o })

test("a suggestion left on the board from before DEV-18141 is never an issue: read as one it would start an agent", () => {
  expect(toIssue(task("7", { kind: "suggestion", by: "runner" }), [DEV])).toBeNull()
  const store = new FakeStore([task("7", { kind: "suggestion", by: "runner" })])
  expect([store.issues(), store.todos()]).toEqual([[], []])
})

test("a to-do is a task labelled kind=todo and assignee=jacob, and never an issue", () => {
  const m = task("7", { ...TODO, project: "screen", due: "2026-12-20", from: "DEV-3", milestone: "laptop" }, { text: "Ask Sam for the API key\nFor the staging deploy." })
  expect(toTodo(m, [DEV])).toEqual({ id: "7", key: "DEV-7", team: DEV, title: "Ask Sam for the API key", why: "For the staging deploy.", project: "screen", due: "2026-12-20", from: "DEV-3", milestone: "laptop", done: false, canceled: false, createdAt: AT })
  expect(toIssue(m, [DEV])).toBeNull()
  // Someone else's to-do is nobody's here, and still not an issue; a date that isn't one is none.
  expect(toTodo(task("8", { kind: "todo", assignee: "sam" }), [DEV])).toBeNull()
  expect(toIssue(task("8", { kind: "todo", assignee: "sam" }), [DEV])).toBeNull()
  expect(toTodo(task("9", { ...TODO, due: "friday" }), [DEV])!.due).toBeNull()
  expect(toTodo(task("10", {}), [DEV])).toBeNull()
  expect(toTodo(task("11", TODO, { task: { state: "completed" } }), [DEV])!.done).toBe(true)
})

test("Home's order: to-dos an issue waits on apart, oldest first; the rest dated first, soonest first, then oldest", () => {
  const todos = [
    todo("1", { createdAt: "2026-12-10T00:00:00Z" }),
    todo("2", { createdAt: "2026-12-01T00:00:00Z" }),
    todo("3", { due: "2026-12-30", createdAt: "2026-12-12T00:00:00Z" }),
    todo("4", { due: "2026-12-18", createdAt: "2026-12-13T00:00:00Z" }),
    todo("5", { done: true }),
    todo("6", { createdAt: "2026-12-14T00:00:00Z" }),
    todo("7", { createdAt: "2026-12-02T00:00:00Z" }),
  ]
  const waits = { "6": [issue("20")], "7": [issue("21")] } as Record<string, ReturnType<typeof issue>[]>
  const { waited, yours } = sortTodos(todos, (id) => waits[id] ?? [])
  expect(waited.map((w) => [w.todo.id, w.issues.map((i) => i.id)])).toEqual([["7", ["21"]], ["6", ["20"]]])
  expect(yours.map((t) => t.id)).toEqual(["4", "3", "2", "1"])
})

test("t's text: a title, and a date when it ends in due <date>", () => {
  const now = new Date(2026, 11, 15, 23, 30) // late in the day: tomorrow is still the 16th
  expect(parseTodo("  Ask Sam for the key ", now)).toEqual({ title: "Ask Sam for the key", due: null })
  expect(parseTodo("Ask Sam due 2026-12-20", now)).toEqual({ title: "Ask Sam", due: "2026-12-20" })
  expect(parseTodo("Ask Sam due today", now)).toEqual({ title: "Ask Sam", due: "2026-12-15" })
  expect(parseTodo("Ask Sam DUE tomorrow", now)).toEqual({ title: "Ask Sam", due: "2026-12-16" })
  expect(parseTodo("Ask Sam due friday", now)).toEqual({ bad: "due friday: a date is 2026-12-20, today or tomorrow" })
  expect(parseTodo("Pay what's due", now)).toEqual({ title: "Pay what's due", due: null })
})

test("a to-do's date as its row says it: late when today or past", () => {
  const now = new Date(2026, 11, 15, 9)
  expect(dueText("2026-12-13", now)).toEqual({ text: "overdue 2d", late: true })
  expect(dueText("2026-12-15", now)).toEqual({ text: "due today", late: true })
  expect(dueText("2026-12-16", now)).toEqual({ text: "due tomorrow", late: false })
  expect(dueText("2027-01-04", now)).toEqual({ text: "due 4 Jan", late: false })
})

test("the store makes a to-do with its labels and no status, lists it, and names it by key", async () => {
  const store = new FakeStore([task("2", { status: "todo" })], { nextId: 30 })
  const made = await store.createTodo(DEV, "Ask Sam for the key", { project: "screen", due: "2026-12-20", from: "DEV-2" })
  expect(store.created).toEqual([{ id: "30", text: "Ask Sam for the key", labels: { kind: "todo", assignee: "jacob", project: "screen", due: "2026-12-20", from: "DEV-2" }, needs: [] }])
  expect(made).toMatchObject({ id: "30", key: "DEV-30", title: "Ask Sam for the key", project: "screen", due: "2026-12-20", from: "DEV-2" })
  expect(store.todos().map((t) => t.id)).toEqual(["30"])
  expect(store.issues().map((i) => i.id)).toEqual(["2"])
  expect(store.keyOf("30")).toBe("DEV-30")
  expect(store.todo("2")).toBeNull()
})

/** DEV-2 waits on the to-do DEV-3; DEV-4 waits on nothing. */
function waiting() {
  const store = new FakeStore([task("3", TODO, { text: "Ask Sam for the API key" }), task("2", { status: "todo", agent: "claude" }, { task: { needs: ["3"] } }), task("4", { status: "todo" })], { nextId: 50 })
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("x with a note: the note on the to-do, the waiting issue told, then the to-do done and the issue ready", async () => {
  const { store, actions } = waiting()
  expect(store.issue("2").blockedBy).toEqual(["3"])
  expect(await actions.finishTodo(store.todo("3")!, "  It's in 1Password under staging. ")).toEqual({ done: true, told: [{ key: "DEV-2", how: "posted" }] })
  expect(store.posted).toEqual([
    { id: "3", text: "It's in 1Password under staging.", key: expect.stringMatching(/^todo-note:3:/) },
    { id: "2", text: "Done: Ask Sam for the API key\n\nIt's in 1Password under staging.", labels: { todo: "3" }, key: expect.stringMatching(/^todo-done:3:2:/) },
  ])
  // Told before the task completes, so an agent that starts on it has the note in its brief.
  expect(store.board.writes.map((w) => w.kind)).toEqual(["reply", "reply", "claim", "complete"])
  expect(store.completed).toEqual(["3"])
  expect(store.todo("3")!.done).toBe(true)
  expect(store.issue("2").blockedBy).toEqual([])
})

test("x with no note: nothing on the to-do, the waiting issue told what was done", async () => {
  const { store, actions } = waiting()
  expect((await actions.finishTodo(store.todo("3")!, "")).done).toBe(true)
  expect(store.posted.map((p) => [p.id, p.text])).toEqual([["2", todoDoneText({ title: "Ask Sam for the API key" }, "")]])
  expect(store.completed).toEqual(["3"])
})

test("a to-do the board won't complete isn't finished, and the screen says why", async () => {
  const { store, watcher, actions } = waiting()
  store.board.refuse("claim", "the board is read-only today")
  expect((await actions.finishTodo(store.todo("3")!, "")).done).toBe(false)
  expect(watcher.error).toBe("DEV-3 isn't finished: the board is read-only today")
  expect(store.todo("3")!.done).toBe(false)
})

test("a note the board refuses finishes nothing and tells no one", async () => {
  const { store, watcher, actions } = waiting()
  store.board.refuse("reply", "no replies today")
  expect((await actions.finishTodo(store.todo("3")!, "the key")).done).toBe(false)
  expect(watcher.error).toMatch(/^DEV-3 isn't finished: your note didn't go on the board/)
  expect(store.board.writes).toEqual([])
})

test("an issue the board won't tell stops the finish: the to-do stays open, so its agent can't start without the note", async () => {
  const { store, watcher, actions } = waiting()
  store.board.refuse("reply", "no replies today")
  expect(await actions.finishTodo(store.todo("3")!, "")).toEqual({ done: false, told: [] })
  expect(watcher.error).toBe("DEV-3 isn't finished, so DEV-2 doesn't start without your note: it wasn't told: no replies today")
  expect(store.completed).toEqual([])
  expect(store.issue("2").blockedBy).toEqual(["3"])
})

test("x again after a refusal with a corrected note: the issue is told the new one, and the bottom line says so", async () => {
  const { store, actions } = waiting()
  store.board.refuse("claim", "not now")
  expect((await actions.finishTodo(store.todo("3")!, "wrong")).done).toBe(false)
  store.board.refuse("claim", null)
  const r = await actions.finishTodo(store.todo("3")!, "right")
  expect(r).toEqual({ done: true, told: [{ key: "DEV-2", how: "posted" }] })
  expect(finishedText(r.told)).toBe(" · DEV-2 was told")
  expect(store.posted.map((p) => [p.id, p.text])).toEqual([
    ["3", "wrong"],
    ["2", "Done: Ask Sam for the API key\n\nwrong"],
    ["3", "right"],
    ["2", "Done: Ask Sam for the API key\n\nright"],
  ])
  // Each note has its own key, so the board doesn't take the second for a repeat of the first.
  expect(new Set(store.posted.map((p) => p.key)).size).toBe(4)
  expect(store.completed).toEqual(["3"])
})

test("x again after a refusal with the same note: no issue is told twice, and the bottom line says it was told already", async () => {
  const { store, actions } = waiting()
  store.board.refuse("claim", "not now")
  expect((await actions.finishTodo(store.todo("3")!, "the key")).done).toBe(false)
  store.board.refuse("claim", null)
  const r = await actions.finishTodo(store.todo("3")!, " the key ")
  expect(r).toEqual({ done: true, told: [{ key: "DEV-2", how: "already" }] })
  expect(finishedText(r.told)).toBe(" · DEV-2 was told already")
  expect(store.posted.map((p) => p.id)).toEqual(["3", "2"])
})

test("x again after a refusal: a running agent gets the corrected note, and a stopped one is still said to be stopped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "todos-"))
  const was = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  try {
    const store = new FakeStore(
      [
        task("3", TODO, { text: "Ask Sam" }),
        task("2", { status: "progress", agent: "claude", "rex.block": "b1" }, { task: { needs: ["3"] } }),
        task("4", { status: "progress", agent: "claude", "rex.block": "b2" }, { task: { needs: ["3"] } }),
      ],
      { nextId: 50 },
    )
    const watcher = new Watcher(store)
    watcher.see([{ block_id: "b1", session_id: "s", state: "idle", agent: "claude" }])
    const actions = new Actions(store, watcher)
    store.board.refuse("claim", "not now")
    expect(await actions.finishTodo(store.todo("3")!, "wrong")).toEqual({ done: false, told: [{ key: "DEV-2", how: "sent" }, { key: "DEV-4", how: "stopped" }] })
    expect(await actions.finishTodo(store.todo("3")!, "right")).toEqual({ done: false, told: [{ key: "DEV-2", how: "sent" }, { key: "DEV-4", how: "stopped" }] })
    expect(pending(dir).map((q) => q.req)).toMatchObject([
      { kind: "send", issue: "2", text: "Done: Ask Sam\n\nwrong" },
      { kind: "send", issue: "2", text: "Done: Ask Sam\n\nright" },
    ])
    // The same note a third time tells no one again, and DEV-4's closed tab is still news.
    store.board.refuse("claim", null)
    const again = await actions.finishTodo(store.todo("3")!, "right")
    expect(again).toEqual({ done: true, told: [{ key: "DEV-2", how: "already" }, { key: "DEV-4", how: "stopped" }] })
    expect(finishedText(again.told)).toBe(" · DEV-2 was told already · DEV-4's agent is stopped: it's in the thread, and writing there resurrects it")
    expect(pending(dir)).toHaveLength(2)
  } finally {
    process.env.BOARD_SCREEN_STATE = was
  }
})

test("a waiting issue whose agent runs gets the message; one whose tab closed is only posted to, and keeps its labels", async () => {
  const store = new FakeStore(
    [
      task("3", TODO, { text: "Ask Sam" }),
      task("2", { status: "progress", agent: "claude", "rex.block": "b1" }, { task: { needs: ["3"] } }),
      task("4", { status: "progress", agent: "claude", "rex.block": "b2", waiting: "you", "waiting.at": AT, approved: "jacob", "approved.at": AT }, { task: { needs: ["3"] } }),
    ],
    { nextId: 50 },
  )
  const watcher = new Watcher(store)
  watcher.see([{ block_id: "b1", session_id: "s", state: "idle", agent: "claude" }])
  const r = await new Actions(store, watcher).finishTodo(store.todo("3")!, "")
  expect(r).toEqual({ done: true, told: [{ key: "DEV-2", how: "sent" }, { key: "DEV-4", how: "stopped" }] })
  // Telling changes no label: DEV-4 still waits for Jacob, his approval stands.
  expect(store.labelled).toEqual([])
  expect(store.issue("4").waitingYou).toBe(true)
  expect(store.issue("4").approved).toBe(AT)
})

test("Done, canceled and Backlog issues don't put a to-do in Needs you; only Done and canceled ones go untold", () => {
  const store = new FakeStore([
    task("3", TODO),
    task("5", { status: "done" }, { task: { needs: ["3"] } }),
    task("6", { status: "backlog" }, { task: { needs: ["3"] } }),
    task("7", {}, { task: { needs: ["3"], state: "canceled" } }),
  ])
  expect(todoWaiters(store, "3").map((i) => i.key)).toEqual(["DEV-6"])
  expect(sortTodos(store.todos(), (id) => todoWaiters(store, id).filter(waitsOnYou))).toMatchObject({ waited: [], yours: [{ id: "3" }] })
})

test("the bottom line after x: who was told, and whose agent is stopped", () => {
  expect(finishedText([])).toBe("")
  expect(finishedText([{ key: "DEV-2", how: "sent" }, { key: "DEV-5", how: "posted" }])).toBe(" · DEV-2, DEV-5 were told")
  expect(finishedText([{ key: "DEV-4", how: "stopped" }])).toBe(" · DEV-4's agent is stopped: it's in the thread, and writing there resurrects it")
})
