// An agent's own entries in the daily log (`issue log`, DEV-12640): through the runner, since agents
// hold no board secret, posted under their issue as themselves (author=<profile>) with its project,
// once however often the request is tried. The entries are found by their labels, not their day, so
// nothing here depends on the time of day.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseLog } from "../src/issue-args"
import { agentEntry } from "../src/log"
import { takeAnswer } from "../src/requests"
import { Runner } from "../src/runner"
import {
  FakeStore,
  task,
} from "./fakes"

const LOG = { channel: "log", export: null }
const config = (log: typeof LOG | null = LOG) => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), ...(log ? { log } : {}) })

// DEV-7 (claude in block:a, project board), DEV-8 (pi, its reviewer opus in block:rev, no project),
// DEV-9 done, and DEV-10 a sub-issue of DEV-7.
const world = () =>
  new FakeStore([
    task("7", { status: "progress", agent: "claude", "rex.block": "block:a", project: "board" }, { text: "Message field" }),
    task("8", { status: "review", agent: "pi", "rex.block": "block:b", "review.block": "block:rev", reviewer: "opus" }, { text: "Export" }),
    task("9", { status: "done", agent: "pi" }, { text: "Old one" }),
    task("10", { status: "progress", parent: "7" }, { text: "A part" }),
  ])

const entries = (store: FakeStore) => store.posted.filter((p) => p.labels?.entry).map((p) => [p.text, p.labels])
const run = (log: typeof LOG | null = LOG) => {
  const store = world()
  const dir = mkdtempSync(join(tmpdir(), "agent-log-"))
  return { store, dir, r: new Runner(store, config(log), dir) }
}

test("issue log reads a note unless it says --decision, from words or stdin", async () => {
  expect(await parseLog(["kept", "the", "old", "key"])).toEqual({ entry: "note", text: "kept the old key" })
  expect(await parseLog(["--decision", "drop the peek line: nobody reads it"])).toEqual({ entry: "decision", text: "drop the peek line: nobody reads it" })
  expect(await parseLog(["-", "--note"], async () => "From stdin\n\nTwo lines.\n")).toEqual({ entry: "note", text: "From stdin\n\nTwo lines." })
  expect(await parseLog([])).toBe("log needs what to log")
  expect(await parseLog(["--decision"])).toBe("log needs what to log")
  expect(await parseLog(["--done", "x"])).toContain("no option --done")
  expect(await parseLog(["--meeting", "x"])).toContain("no option --meeting")
  expect(await parseLog(["--note", "--decision", "x"])).toBe("an entry has one kind")
})

test("an agent's entry is under its issue, as itself, with its project, posted once", async () => {
  const { store, dir, r } = run()
  const req = { kind: "log" as const, issue: "", block: "block:a", id: "l1", text: " Kept the old key: the board refuses a new one. ", entry: "decision" as const }
  await r.handle(req)
  await r.handle(req) // a restart replays it: one entry
  expect(entries(store)).toEqual([["DEV-7 Message field: Kept the old key: the board refuses a new one.", { entry: "decision", project: "board", author: "claude" }]])
  expect(store.board.wrote("post")).toMatchObject([{ channel: "log", labels: { kind: "log" } }])
  expect(takeAnswer("l1", dir)).toEqual({ ok: true, text: "logged in today's log, as a decision of DEV-7 (project board)" })
  expect(agentEntry("DEV-1", "T", "  x\n")).toBe("DEV-1 T: x")
})

test("a sub-issue's entry takes its parent's project; from the reviewer's pane it's the reviewer's; a Done issue's agent may log", async () => {
  const { store, dir, r } = run()
  await r.handle({ kind: "log", issue: "10", id: "l2", text: "Split it in two.", entry: "note" })
  await r.handle({ kind: "log", issue: "", block: "block:rev", id: "l3", text: "The export skips deleted entries on purpose.", entry: "note" })
  await r.handle({ kind: "log", issue: "9", id: "l4", text: "Left the old flag in for a week.", entry: "note" })
  expect(entries(store)).toEqual([
    ["DEV-10 A part: Split it in two.", { entry: "note", project: "board", author: "agent" }], // no agent of its own on the board
    ["DEV-8 Export: The export skips deleted entries on purpose.", { entry: "note", author: "opus" }],
    ["DEV-9 Old one: Left the old flag in for a week.", { entry: "note", author: "pi" }],
  ])
  expect(takeAnswer("l3", dir)).toEqual({ ok: true, text: "logged in today's log, as a note of DEV-8" })
})

test("refused: no text, a kind that isn't an agent's, too long, an unknown pane, a board with no log", async () => {
  const { store, dir, r } = run()
  const ask = async (id: string, o: { text?: string; entry?: string; block?: string }) => {
    await r.handle({ kind: "log", issue: "", block: o.block ?? "block:a", id, text: o.text ?? "x", entry: (o.entry ?? "note") as "note" })
    return takeAnswer(id, dir)
  }
  expect(await ask("e1", { text: "  " })).toEqual({ ok: false, error: "log needs what to log" })
  expect(await ask("e2", { entry: "done" })).toEqual({ ok: false, error: "an agent logs a note or a decision, not a done" })
  expect(await ask("e3", { text: "y".repeat(2001) })).toMatchObject({ ok: false, error: expect.stringContaining("at most 2000 characters, and this is 2001") })
  expect(await ask("e4", { block: "block:elsewhere" })).toEqual({ ok: false, error: "no issue has the agent in block:elsewhere" })
  expect(store.board.wrote("post")).toEqual([])
  expect(r.lastError).toBeNull()

  const none = run(null)
  await none.r.handle({ kind: "log", issue: "", block: "block:a", id: "e5", text: "x", entry: "note" })
  expect(takeAnswer("e5", none.dir)).toEqual({ ok: false, error: "this board keeps no daily log" })
})

test("an entry the board refuses is the agent's answer and the runner's error", async () => {
  const { store, dir, r } = run()
  store.board.refuse("post", "not allowed in this channel")
  await r.handle({ kind: "log", issue: "", block: "block:a", id: "f1", text: "x", entry: "note" })
  expect(takeAnswer("f1", dir)).toMatchObject({ ok: false, error: expect.stringContaining("not allowed in this channel") })
  expect(r.lastError).toContain("couldn't do what an agent asked (log")
  expect(entries(store)).toEqual([])
})
