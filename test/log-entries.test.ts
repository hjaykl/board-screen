// The daily log's `done` entries from the day's board events (DEV-12637, src/runner/log-entries.ts):
// an issue done, worded as its landing when it landed, and a hand-off, each logged once however often
// the runner does the step. The entries are found by their labels, not their day, so nothing here
// depends on the time of day.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  doneEntry,
  handOffEntry,
} from "../src/log"
import { takeAnswer } from "../src/requests"
import { Runner } from "../src/runner"
import {
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

const LOG = { channel: "log", export: null }
const config = (log: typeof LOG | null = LOG) => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), ...(log ? { log } : {}) })
const DONE = { entry: "done", project: "screen", author: "runner" }

// DEV-620 in Done, its task not completed yet; its project's agent review is off, so a hand-off
// goes straight to Jacob's review and no reviewer starts.
const world = (labels: Labels = {}, ...more: ReturnType<typeof message>[]) =>
  new FakeStore([project("90", "screen", { "review.agent": "off" }), task("620", { status: "done", agent: "claude", project: "screen", ...labels }, { text: "Install X" }), ...more])

/** The entries logged, as [text, labels], in the order posted. */
const entries = (store: FakeStore) => store.posted.filter((p) => p.labels?.entry).map((p) => [p.text, p.labels])

test("the words of a done entry and a hand-off's", () => {
  expect(doneEntry("DEV-1", "Message field", null)).toBe("DEV-1 Message field: done")
  expect(doneEntry("DEV-1", "Message field", { into: "main", commits: 3, already: false })).toBe("DEV-1 Message field: merged into main (3 commits)")
  expect(doneEntry("DEV-2", "A sub-issue", { into: "issue-1", commits: 1, already: false })).toBe("DEV-2 A sub-issue: merged into issue-1 (1 commit)")
  expect(doneEntry("DEV-1", "Message field", { into: "main", commits: 0, already: true })).toBe("DEV-1 Message field: done, already on main")
  expect(handOffEntry("DEV-1", "Message field", "\n## **The field is multi-line**\n\nMore below.")).toBe("DEV-1 Message field: ready for review: The field is multi-line")
  expect(handOffEntry("DEV-1", "Message field", "")).toBe("DEV-1 Message field: ready for review")
  const long = handOffEntry("DEV-1", "T", "x".repeat(300))
  expect(long).toEndWith("x…")
  expect(long.length).toBe("DEV-1 T: ready for review: ".length + 200)
})

test("an issue moved to Done is logged as done when its task completes, once, even after a restart", async () => {
  const store = world()
  await new Runner(store, config()).complete(store.issue("620"))
  expect(store.completed).toEqual(["620"])
  expect(entries(store)).toEqual([["DEV-620 Install X: done", DONE]])
  const day = store.board.wrote("post")
  expect(day).toHaveLength(1)
  expect(day[0]).toMatchObject({ channel: "log", labels: { kind: "log", day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } })
  // A runner stopped after logging it, before the task completed, does it all again: logged once.
  store.retask("620", { state: "ready" })
  await new Runner(store, config()).complete(store.issue("620"))
  expect(entries(store)).toHaveLength(1)
})

test("an issue that landed is logged as its landing, from its thread's note of it", async () => {
  const merged = message("1", "620", "**Approved and merged**: …", { author: "runner", kind: "merged", by: "jacob", into: "main", commits: "3" })
  const store = world({}, merged)
  await new Runner(store, config()).complete(store.issue("620"))
  expect(entries(store)).toEqual([["DEV-620 Install X: merged into main (3 commits)", DONE]])
})

test("a log the board refuses is the runner's error, and the task still completes", async () => {
  const store = world()
  store.board.refuse("post", "not allowed in this channel")
  const r = new Runner(store, config())
  await r.complete(store.issue("620"))
  expect(store.completed).toEqual(["620"])
  expect(entries(store)).toEqual([])
  expect(r.lastError).toContain("couldn't log DEV-620 in today's log")
})

test("a runner with no log in its config logs nothing", async () => {
  const store = world()
  await new Runner(store, config(null)).complete(store.issue("620"))
  expect(store.completed).toEqual(["620"])
  expect(store.board.wrote("post")).toEqual([])
})

test("a hand-off is logged with its summary's first line, once for its turn", async () => {
  const store = world({ status: "progress", "rex.block": "block:a", "turn.at": "2026-12-15T10:00:00.000Z" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = new Runner(store, config(), dir)
  await r.handle({ kind: "ready", issue: "", block: "block:a", text: "Installed X on the mini.\n\nChecked it with `x --version`.", id: "r1" })
  expect(takeAnswer("r1", dir)).toMatchObject({ ok: true })
  expect(store.issue("620").status).toBe("review")
  expect(entries(store)).toEqual([["DEV-620 Install X: ready for review: Installed X on the mini.", DONE]])
  // Told it failed, the agent hands off again in the same turn: one entry.
  await r.handle({ kind: "ready", issue: "", block: "block:a", text: "Installed X on the mini.\n\nChecked it with `x --version`.", id: "r2" })
  expect(entries(store)).toHaveLength(1)
})
