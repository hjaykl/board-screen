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

// No reviewer profile, so a hand-off's review can't start here (test/review.test.ts covers it).
const CONFIG = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }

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

test("completing a done issue's task leaves what needs it where it is", async () => {
  const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
  const view = (id: string, status: string, state: string, needs: string[] = []) =>
    ({ id, channel: "dev", text: `#${id}`, re: null, labels: { status }, deleted: false, createdAt: "", version: 1, task: { state, needs } }) as unknown as MessageView
  const completed: string[] = []
  const labelled: string[] = []
  const store = {
    error: null,
    issues: () => [view("1", "done", "ready"), view("2", "backlog", "waiting", ["1"])].map((m) => toIssue(m, [team])!),
    taskState: () => "ready",
    labelOf: () => null,
    completeTask: async (id: string) => void completed.push(id),
    label: async (id: string) => void labelled.push(id),
  } as unknown as Store
  await new Runner(store, CONFIG).complete(store.issues()[0]!)
  expect(completed).toEqual(["1"])
  expect(labelled).toEqual([]) // #2 stays in Backlog: nothing leaves it by itself
})

test("a done issue whose task still waits is left open, and its thread told once", async () => {
  const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
  const m = { id: "15", channel: "dev", text: "x", re: null, labels: { status: "done" }, deleted: false, createdAt: "", version: 1, task: { state: "waiting", needs: ["12"] } } as unknown as MessageView
  const completed: string[] = []
  const replies: { text: string; key?: string }[] = []
  const store = {
    error: null,
    issues: () => [toIssue(m, [team])!],
    taskState: () => "waiting",
    openNeeds: () => ["12"],
    keyOf: (id: string) => `DEV-${id}`,
    labelOf: () => null,
    completeTask: async (id: string) => void completed.push(id),
    reply: async (_id: string, text: string, _l: unknown, key?: string) => (replies.push({ text, key }), { id: "r" }),
  } as unknown as Store
  const runner = new Runner(store, CONFIG) as unknown as { settle(): void }
  runner.settle()
  runner.settle()
  await Bun.sleep(0)
  expect(completed).toEqual([])
  expect(replies).toHaveLength(1)
  expect(replies[0]!.text).toContain("still waits on DEV-12")
  expect(replies[0]!.key).toBe("waits-15:12")
})

// ---- issue ready: the agent hands its issue to review

type Labels = Record<string, string>
function fakeStore(issues: { id: string; key: string; status: string; labels: Labels }[]) {
  const posted: { id: string; text: string; labels?: Labels; key: string }[] = []
  const keys = new Set<string>()
  const store = {
    error: null as string | null,
    issues: () => issues.map((i) => ({ id: i.id, key: i.key, status: i.status, agent: i.labels.agent ?? null })),
    labelOf: (id: string, k: string) => issues.find((i) => i.id === id)?.labels[k] ?? null,
    async reply(id: string, text: string, labels: Labels | undefined, key: string) {
      if (!keys.has(key)) posted.push({ id, text, labels, key })
      keys.add(key)
      return { id: "m" }
    },
    async label(id: string, set: Labels) {
      const i = issues.find((x) => x.id === id)!
      Object.assign(i.labels, set)
      if (set.status) i.status = set.status
    },
  }
  return { store, posted }
}

test("ready posts the summary and moves the agent's issue to In Review", async () => {
  const issues = [
    { id: "7", key: "DEV-7", status: "progress", labels: { agent: "claude", "rex.block": "block:a" } },
    { id: "8", key: "DEV-8", status: "progress", labels: { agent: "pi", "rex.block": "block:b" } },
  ]
  const { store, posted } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG)
  const req = { kind: "ready" as const, issue: "", block: "block:b", text: " Added X; tests pass. ", id: "r1" }
  await r.handle(req)
  await r.handle(req) // tried again: posted once
  expect(posted).toEqual([{ id: "8", text: "Added X; tests pass.", labels: { author: "pi", kind: "summary" }, key: "ready:r1" }])
  expect(issues.map((i) => i.status)).toEqual(["progress", "review"])
})

test("ready finds the issue by its branch when not in an agent's pane, and refuses a done one", async () => {
  const issues = [{ id: "7", key: "DEV-7", status: "progress", labels: {} as Labels }]
  const { store } = fakeStore(issues)
  const r = new Runner(store as unknown as Store, CONFIG)
  await r.handle({ kind: "ready", issue: "7", text: "done", id: "r2" })
  expect(issues[0]!.status).toBe("review")
  issues[0]!.status = "done"
  expect(r.handle({ kind: "ready", issue: "7", text: "again", id: "r3" })).rejects.toThrow("already done")
  expect(r.handle({ kind: "ready", issue: "9", block: "block:x", text: "x", id: "r4" })).rejects.toThrow("no issue has the agent")
  expect(r.handle({ kind: "ready", issue: "7", text: "  ", id: "r5" })).rejects.toThrow()
})
