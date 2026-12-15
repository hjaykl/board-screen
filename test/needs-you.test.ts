// Needs you holds only what needs Jacob (DEV-14988): a turn that ends waiting on another issue, or
// that answers the lead, isn't his move; a turn opening takes his move away; and what the issue
// waited on landing tells its agent. The rules with plain values, then the runner over FakeStore.

import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import { Undelivered, turnPrompt } from "../src/deliver"
import { needsYou } from "../src/model"
import { Runner } from "../src/runner"
import { forJacob, fromLead, turnEnd } from "../src/turns"
import { FakeStore, task, type Labels } from "./fakes"

const CONFIG = { profiles: { claude: { agent: "claude" } }, reviewer: "reviewer", repos: {}, cwd: tmpdir() }
const stateDir = () => mkdtempSync(join(tmpdir(), "needs-you-"))
const at = new Date(Date.now() - 60_000).toISOString()
const later = () => new Date(Date.now() + 1000).toISOString()
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5)
  expect(ok()).toBe(true)
}

// ---- the rules

test("a prompt from the lead is told by its [lead] tag, or by its sign-off naming the lead", () => {
  expect(fromLead("[lead] Done? Report back.")).toBe(true)
  expect(fromLead("  [LEAD] hand off again")).toBe(true)
  expect(fromLead("Rebase onto main. (from claude in tab 3, the lead. Do just this and end your turn with a short summary, which goes back to it)")).toBe(true)
  expect(fromLead("What's the lead time on this?")).toBe(false)
  expect(fromLead(null)).toBe(false)
})

test("a reply is for Jacob when its last paragraph starts with his name", () => {
  expect(forJacob("Done.\n\nJacob: should I drop the old flag?")).toBe(true)
  expect(forJacob("Done.\n\n**For Jacob:** the remote is yours to set up.")).toBe(true)
  expect(forJacob("Jacob asked for this earlier.\n\nAll committed.")).toBe(false)
  expect(forJacob("Should I go ahead?")).toBe(false)
})

test("whose move a turn's end is: Jacob's, the lead's, or the issue it waits on", () => {
  const end = (text: string, lead = false, needs: ("issue" | "other")[] = []) => turnEnd({ text, lead, needs })
  expect(end("All done.")).toBe("you")
  expect(end("Should I go ahead?")).toBe("you")
  // DEV-14206: its agent ended a turn saying it waits for DEV-14824 to land.
  expect(end("Committed. Once DEV-14824 has landed I'll rebase and hand off.", false, ["issue"])).toBe("needs")
  expect(end("DEV-14824 isn't in yet. Should I work around it?", false, ["issue"])).toBe("you") // asks him
  expect(end("Waiting on your to-do.", false, ["other"])).toBe("you") // he's the one it waits on
  // DEV-14137 and DEV-14206: a report to the lead.
  expect(end("Done. Want me to hand off?", true)).toBe("lead")
  expect(end("Done, and waiting on DEV-14824 before I hand off.", true, ["issue"])).toBe("needs")
  expect(end("Done.\n\nJacob: the remote needs your token. Can you add it?", true)).toBe("you")
  expect(end("Waiting on DEV-1.\n\nJacob: or should I drop it?", false, ["issue"])).toBe("you")
})

test("a turn's prompt is the last message a person sent, not a skill's text or a notice of Claude Code's", () => {
  const user = (content: unknown, o = {}) => JSON.stringify({ type: "user", message: { role: "user", content }, ...o })
  const lines = [
    user("[lead] report back"),
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }),
    user([{ type: "tool_result", content: "x" }]),
    user([{ type: "text", text: "Base directory for this skill: …" }], { isMeta: true }),
    user("<task-notification>a background task finished</task-notification>"),
  ]
  expect(turnPrompt(lines)).toBe("[lead] report back")
  expect(turnPrompt([...lines, user([{ type: "text", text: "now this" }])])).toBe("now this")
  expect(turnPrompt([])).toBeNull()
})

// ---- the runner

/** DEV-7, In Progress, its agent in block:a with a turn open since `at` that has now ended with
 *  `reply`; the turn's prompt `prompt`. DEV-8 is an issue it may need. */
function ended(reply: string, o: { prompt?: string | null; labels?: Labels; needs?: string[] } = {}) {
  const store = new FakeStore([
    task("7", { status: "progress", agent: "claude", "rex.block": "block:a", "turn.at": at, ...o.labels }, o.needs ? { task: { needs: o.needs } } : {}),
    task("8", { status: "progress" }),
  ])
  const sent: string[] = []
  let rows: AgentRow[] = [{ block_id: "block:a", session_id: "s", state: "done", since: later(), agent: "claude" }]
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    listAgents: async () => rows,
    answer: async () => reply,
    prompt: () => o.prompt ?? null,
    deliver: async (_row, text) => void sent.push(text),
    waits: [],
  })
  const look = async () => (await r.tick(), await Bun.sleep(5))
  return { store, r, sent, look, setRows: (x: AgentRow[]) => (rows = x) }
}

test("a turn that ends waiting on another issue isn't Jacob's: the thread says what it waits on, and the landing tells its agent", async () => {
  const { store, sent, look } = ended("Committed. Once DEV-8 has landed I'll rebase and hand off.", { needs: ["8"] })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBe("needs")
  expect(store.posted.map((p) => p.text)).toEqual(["Committed. Once DEV-8 has landed I'll rebase and hand off."])
  expect(needsYou(store.issues())).toEqual([])
  expect(store.issue("7").waitingNeeds).toBe(true)
  // Nothing more while DEV-8 is open.
  await look()
  expect(sent).toEqual([])
  // DEV-8 lands: its task completes, and DEV-7's agent is told, its turn opened.
  store.relabel("8", { status: "done", "done.at": new Date().toISOString() })
  await store.completeTask("8")
  await look()
  await until(() => sent.length === 1)
  expect(sent[0]).toStartWith("DEV-8, which DEV-7 waited on, has landed.")
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBeUndefined()
  await until(() => store.posted.some((p) => p.labels?.kind === "need-landed"))
  expect(store.posted.at(-1)!.text).toBe("DEV-8 landed: claude was told to carry on.")
  await look()
  expect(sent).toHaveLength(1) // told once
})

test("a turn waiting on another issue that asks Jacob something is his", async () => {
  const { store, look } = ended("DEV-8 isn't in yet. Should I work around it?", { needs: ["8"] })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBe("you")
  expect(needsYou(store.issues()).map((n) => n.kind)).toEqual(["reply"])
})

test("waiting on a need that isn't on this board, or only on a canceled one, is Jacob's", async () => {
  const { store, look } = ended("Waiting for DEV-99 to land.", { needs: ["99"] })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBe("you")
})

test("a turn answering the lead's [lead] message isn't Jacob's move", async () => {
  const { store, look } = ended("Done: the guard is reverted. Want me to hand off now?", { prompt: "[lead] Revert the guard and report back." })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.posted.map((p) => p.text)).toEqual(["Done: the guard is reverted. Want me to hand off now?"]) // still in the thread
  expect(store.labels("7").waiting).toBeUndefined()
  expect(needsYou(store.issues())).toEqual([])
})

test("an answer to the lead that says it's for Jacob reaches him", async () => {
  const { store, look } = ended("Reverted.\n\nJacob: the main checkout needs `npm ci`, which is outside my worktree. Should I file it?", { prompt: "[lead] Revert the guard." })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
})

test("a turn opening takes waiting=you away: never Jacob's move beside an open turn", async () => {
  const { store, look, setRows } = ended("", { labels: { "turn.at": "", waiting: "you", "waiting.at": at } })
  store.relabel("7", { "turn.at": undefined })
  setRows([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBeUndefined()
})

// DEV-14285: the agent's earlier turn ended while Jacob's message was on its way, closing the
// message's turn and writing waiting=you; then the message was called undelivered (giveBack had
// nothing to give back, so it left no mark), arrived late, and the agent worked on it.
test("a message that fails after the turn before it ended is marked, so arriving late opens its turn without waiting=you and moves sent.upto", async () => {
  let fail!: () => void
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((res) => (arrive = res))
  const failed = new Promise<void>((res) => (fail = res))
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", "turn.at": at, "sent.upto": "1" })])
  let rows: AgentRow[] = [{ block_id: "block:a", session_id: "s", state: "working", since: at, agent: "claude" }]
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    listAgents: async () => rows,
    answer: async () => "Earlier work, done.",
    prompt: () => null,
    deliver: async () => {
      await failed
      throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
    },
    waits: [],
  })
  await r.tick()
  await r.handle({ kind: "send", issue: "7", text: "and now this", upto: "2" })
  // The earlier turn ends after the message opened its turn: that turn closes, waiting for Jacob.
  rows = [{ block_id: "block:a", session_id: "s", state: "done", since: later(), agent: "claude" }]
  await r.tick()
  await until(() => store.labels("7").waiting === "you" && !store.labels("7")["turn.at"])
  fail()
  await r.delivered()
  await until(() => !!store.labels("7").undelivered)
  expect(store.labels("7").undelivered).toMatch(/^message@.+@2$/)
  // It arrived after all, and the agent works on it.
  rows = [{ block_id: "block:a", session_id: "s", state: "working", since: new Date(Date.now() + 2000).toISOString(), agent: "claude" }]
  await r.tick()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBeUndefined()
  arrive(true)
  await until(() => store.labels("7")["sent.upto"] === "2")
  expect(store.labels("7").undelivered).toBeUndefined()
  expect(store.posted.some((p) => p.text.startsWith("Your message reached the agent after all"))).toBe(true)
})
