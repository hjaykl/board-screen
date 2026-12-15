// Jacob's to-dos (DEV-160): the model (src/todos.ts), the store's reads and writes, and finishing one
// through Actions over the fake board.
import { expect, test } from "bun:test"
import { Actions } from "../src/actions"
import { toIssue } from "../src/model"
import { dueText, parseTodo, sortTodos, todoDoneText, toTodo, type Todo } from "../src/todos"
import { Watcher } from "../src/watch"
import { AT, DEV, FakeStore, issue, task, type Labels } from "./fakes"

const TODO: Labels = { kind: "todo", assignee: "jacob" }
const todo = (id: string, o: Partial<Todo> = {}): Todo => ({ ...toTodo(task(id, TODO), [DEV])!, ...o })

test("a to-do is a task labelled kind=todo and assignee=jacob, and never an issue", () => {
  const m = task("7", { ...TODO, project: "screen", due: "2026-12-20", from: "DEV-3" }, { text: "Ask Sam for the API key\nFor the staging deploy." })
  expect(toTodo(m, [DEV])).toEqual({ id: "7", key: "DEV-7", team: DEV, title: "Ask Sam for the API key", why: "For the staging deploy.", project: "screen", due: "2026-12-20", from: "DEV-3", done: false, createdAt: AT })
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
  expect(await actions.finishTodo(store.todo("3")!, "  It's in 1Password under staging. ")).toBe(true)
  expect(store.posted).toEqual([
    { id: "3", text: "It's in 1Password under staging.", key: "todo-note:3" },
    { id: "2", text: "Done: Ask Sam for the API key\n\nIt's in 1Password under staging.", key: expect.any(String) },
  ])
  // Told before the task completes, so an agent that starts on it has the note in its brief.
  expect(store.board.writes.map((w) => w.kind)).toEqual(["reply", "reply", "claim", "complete"])
  expect(store.completed).toEqual(["3"])
  expect(store.todo("3")!.done).toBe(true)
  expect(store.issue("2").blockedBy).toEqual([])
})

test("x with no note: nothing on the to-do, the waiting issue told what was done", async () => {
  const { store, actions } = waiting()
  expect(await actions.finishTodo(store.todo("3")!, "")).toBe(true)
  expect(store.posted.map((p) => [p.id, p.text])).toEqual([["2", todoDoneText({ title: "Ask Sam for the API key" }, "")]])
  expect(store.completed).toEqual(["3"])
})

test("a to-do the board won't complete isn't finished, and the screen says why", async () => {
  const { store, watcher, actions } = waiting()
  store.board.refuse("claim", "the board is read-only today")
  expect(await actions.finishTodo(store.todo("3")!, "")).toBe(false)
  expect(watcher.error).toBe("DEV-3 isn't finished: the board is read-only today")
  expect(store.todo("3")!.done).toBe(false)
})

test("a note the board refuses finishes nothing and tells no one", async () => {
  const { store, watcher, actions } = waiting()
  store.board.refuse("reply", "no replies today")
  expect(await actions.finishTodo(store.todo("3")!, "the key")).toBe(false)
  expect(watcher.error).toMatch(/^DEV-3 isn't finished: your note didn't go on the board/)
  expect(store.board.writes).toEqual([])
})
