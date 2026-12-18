// When the runner may hand over to a new version (Runner.idle, src/runner.ts, DEV-15399): each kind of
// work in flight keeps it from that by itself, so a move never cuts a landing or a start off. A new
// kind of work gets its line in WORK here and in idle(), where its name goes.
// It sets the work in flight on the runner's context itself: that is what idle() reads, and no look
// leaves one kind of work under way alone.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  done,
  enqueue,
  pending,
} from "../src/requests"
import { Runner } from "../src/runner"
import {
  FakeStore,
  task,
} from "./fakes"

const job = Promise.resolve()

/** A runner with nothing to do, over a board with one issue. */
function quiet() {
  const dir = mkdtempSync(join(tmpdir(), "idle-"))
  const store = new FakeStore([task("1", { status: "progress" })])
  const runner = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }, dir, join(dir, "wt"))
  return { c: runner["c"], dir, runner, store }
}
type Quiet = ReturnType<typeof quiet>

/** Each kind of work in flight, in name order (an issue labelled merge, and the queue of requests, aren't
 *  the context's): how it starts, and how it ends. */
const WORK: Record<string, { start: (q: Quiet) => unknown; end: (q: Quiet) => unknown }> = {
  boardDown: { start: ({ c }) => (c.boardDown = 1), end: ({ c }) => (c.boardDown = null) },
  completing: { start: ({ c }) => c.completing.add("1"), end: ({ c }) => c.completing.delete("1") },
  keeperStarts: { start: ({ c }) => c.keeperStarts.set("p", job), end: ({ c }) => c.keeperStarts.delete("p") },
  "labelled merge": { start: ({ store }) => store.relabel("1", { merge: "running" }), end: ({ store }) => store.relabel("1", { merge: undefined }) },
  leadStarts: { start: ({ c }) => c.leadStarts.set("lead", job), end: ({ c }) => c.leadStarts.delete("lead") },
  linearLook: { start: ({ c }) => (c.linearLook = job), end: ({ c }) => (c.linearLook = null) },
  logExport: { start: ({ c }) => (c.logExport = job), end: ({ c }) => (c.logExport = null) },
  merging: { start: ({ c }) => c.merging.add("1"), end: ({ c }) => c.merging.delete("1") },
  posting: { start: ({ c }) => c.posting.add("block:a"), end: ({ c }) => c.posting.delete("block:a") },
  nudging: { start: ({ c }) => c.nudging.add("1"), end: ({ c }) => c.nudging.delete("1") },
  prAsking: { start: ({ c }) => c.prAsking.add("1"), end: ({ c }) => c.prAsking.delete("1") },
  prPolls: { start: ({ c }) => c.prPolls.set("/repo", job), end: ({ c }) => c.prPolls.delete("/repo") },
  prReadies: { start: ({ c }) => c.prReadies.set("1", job), end: ({ c }) => c.prReadies.delete("1") },
  prViewing: { start: ({ c }) => c.prViewing.add("1"), end: ({ c }) => c.prViewing.delete("1") },
  queue: { start: ({ dir }) => enqueue({ kind: "review", issue: "1", repo: "/repo" }, dir), end: ({ dir }) => pending(dir).forEach(done) },
  reviewStarts: { start: ({ c }) => c.reviewStarts.set("1", job), end: ({ c }) => c.reviewStarts.delete("1") },
  sends: { start: ({ c }) => c.sends.set("block:a", job), end: ({ c }) => c.sends.delete("block:a") },
  starts: { start: ({ c }) => c.starts.set("1", job), end: ({ c }) => c.starts.delete("1") },
}

test("a runner with nothing in flight is idle", () => {
  expect(quiet().runner.idle()).toBe(true)
})

for (const [name, work] of Object.entries(WORK))
  test(`not idle while there's only this: ${name}`, () => {
    const q = quiet()
    work.start(q)
    expect(q.runner.idle()).toBe(false)
    work.end(q)
    expect(q.runner.idle()).toBe(true)
  })

test("no kind of work makes it idle while another is in flight: only the last one's end does", () => {
  const q = quiet()
  for (const work of Object.values(WORK)) {
    work.start(q)
    expect(q.runner.idle()).toBe(false)
  }
  const left = Object.values(WORK)
  while (left.length) {
    expect(q.runner.idle()).toBe(false)
    left.pop()!.end(q)
  }
  expect(q.runner.idle()).toBe(true)
})
