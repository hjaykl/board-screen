import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { done, enqueue, lock, pending, runnerPid, unlock } from "../src/requests"
import type { MessageView } from "@vercel/board"
import { toIssue, type Team } from "../src/model"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { judge, replyKey } from "../src/turns"

const at = "2026-12-14T10:00:00.000Z"
const t = Date.parse(at)
const after = (ms: number) => new Date(t + ms).toISOString()

test("an agent working with no turn open opens one", () => {
  expect(judge({ turnAt: null, state: "working", now: t })).toBe("start")
  expect(judge({ turnAt: null, state: "done", since: after(5), now: t })).toBeNull()
  expect(judge({ turnAt: null, state: "blocked", now: t })).toBeNull()
})

test("a turn ends at done or error set after it started", () => {
  expect(judge({ turnAt: at, state: "done", since: after(1000), now: t + 2000 })).toBe("end")
  expect(judge({ turnAt: at, state: "error", since: after(1000), now: t + 2000 })).toBe("end")
  // the last turn's done, before this one began: still waiting
  expect(judge({ turnAt: at, state: "done", since: after(-1000), now: t + 2000 })).toBeNull()
  expect(judge({ turnAt: at, state: "working", since: after(500), now: t + 2000 })).toBeNull()
  // a question in its tab doesn't end it
  expect(judge({ turnAt: at, state: "blocked", since: after(500), now: t + 2000 })).toBeNull()
})

test("a turn that ended while the runner was down still ends when it comes back", () => {
  expect(judge({ turnAt: at, state: "done", since: after(60_000), now: t + 3_600_000 })).toBe("end")
})

test("a turn whose pane is gone ends after a grace period", () => {
  expect(judge({ turnAt: at, state: "gone", now: t + 5000 })).toBeNull()
  expect(judge({ turnAt: at, state: "gone", now: t + 16000 })).toBe("end")
})

test("a turn's reply key is the same for the same turn", () => {
  expect(replyKey("block:1", at)).toBe(replyKey("block:1", at))
  expect(replyKey("block:1", at)).not.toBe(replyKey("block:1", after(1)))
})

test("the queue keeps requests in order until done", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-q-"))
  expect(pending(dir)).toEqual([])
  enqueue({ kind: "send", issue: "1", text: "a" }, dir)
  enqueue({ kind: "command", issue: "1", text: "/b" }, dir)
  const q = pending(dir)
  expect(q.map((x) => x.req)).toEqual([
    { kind: "send", issue: "1", text: "a" },
    { kind: "command", issue: "1", text: "/b" },
  ])
  done(q[0]!)
  expect(pending(dir).map((x) => x.req.kind)).toEqual(["command"])
})

test("one runner at a time; a dead runner's lock is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "runner-lock-"))
  expect(lock(dir)).toBe(true)
  expect(runnerPid(dir)).toBe(process.pid)
  expect(lock(dir, process.ppid)).toBe(false) // another process, while this one lives
  unlock(dir)
  expect(runnerPid(dir)).toBeNull()
  writeFileSync(join(dir, "runner.lock"), "999999") // no such process
  expect(lock(dir)).toBe(true)
  unlock(dir)
})

// A stand-in for the board: tasks by ID, with their status labels and needs.
function fakeStore(tasks: { id: string; status: string; state: string; needs?: string[] }[]) {
  const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
  const view = (t: (typeof tasks)[number]) =>
    ({ id: t.id, channel: "dev", text: `#${t.id}`, re: null, labels: { status: t.status }, deleted: false, createdAt: "", version: 1, task: { state: t.state, needs: t.needs ?? [] } }) as unknown as MessageView
  const by = new Map(tasks.map((t) => [t.id, t]))
  const labelled: [string, Record<string, string>][] = []
  const store = {
    error: null,
    issues: () => tasks.map((t) => toIssue(view(t), [team])!),
    taskState: (id: string) => by.get(id)?.state ?? null,
    labelOf: () => null,
    async completeTask(id: string) {
      by.get(id)!.state = "completed"
      return { dropped: [] }
    },
    async dependents(id: string) {
      return tasks.filter((t) => t.needs?.includes(id)).map(view)
    },
    async label(id: string, set: Record<string, string>) {
      labelled.push([id, set])
    },
  }
  return { store: store as unknown as Store, labelled, by }
}

test("completing a task moves what waited only on it from Backlog to Todo", async () => {
  const { store, labelled, by } = fakeStore([
    { id: "1", status: "done", state: "ready" },
    { id: "2", status: "done", state: "completed" },
    { id: "3", status: "backlog", state: "waiting", needs: ["1", "2"] }, // now free
    { id: "4", status: "backlog", state: "waiting", needs: ["1", "5"] }, // 5 is still open
    { id: "5", status: "todo", state: "ready" },
    { id: "6", status: "progress", state: "waiting", needs: ["1"] }, // not in Backlog: stays where it is
  ])
  await new Runner(store, {}).complete(store.issues()[0]!)
  expect(by.get("1")!.state).toBe("completed")
  expect(labelled).toEqual([["3", { status: "todo" }]])
})
