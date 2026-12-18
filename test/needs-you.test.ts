// Needs you holds only what needs Jacob (DEV-14988): a turn that ends waiting on another issue, or
// that answers the lead, isn't his move; a turn opening takes his move away; and what the issue
// waited on landing tells its agent. The rules with plain values, then the runner over FakeStore.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import {
  prompts,
  turnPrompt,
  Undelivered,
} from "../src/deliver"
import { needsYou } from "../src/model"
import { Runner } from "../src/runner"
import {
  forJacob,
  fromLead,
  openedBy,
  OPENING_WAIT,
  type Prompt,
  turnEnd,
} from "../src/turns"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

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
  const dev = (key: string, kind: "issue" | "other" = "issue") => ({ kind, key })
  const end = (text: string, lead = false, needs = [] as ReturnType<typeof dev>[], jacob = false) => turnEnd({ text, lead, jacob, needs })
  expect(end("All done.")).toBe("you")
  expect(end("Should I go ahead?")).toBe("you")
  // DEV-14206: its agent ended a turn saying it waits for DEV-14824 to land.
  expect(end("Committed. Once DEV-14824 has landed I'll rebase and hand off.", false, [dev("DEV-14824")])).toBe("needs")
  expect(end("Committed; waiting on 14824 before I hand off.", false, [dev("DEV-14824")])).toBe("needs") // by number
  expect(end("DEV-14824 isn't in yet. Should I work around it?", false, [dev("DEV-14824")])).toBe("you") // asks him
  expect(end("Waiting on your to-do DEV-20.", false, [dev("DEV-20", "other")])).toBe("you") // he's the one it waits on
  // A reply that doesn't say it waits on the need isn't waiting on it (review 1).
  expect(end("Yes: the flag is gone and the tests pass.", false, [dev("DEV-14824")])).toBe("you")
  expect(end("Done in 148245 ms.", false, [dev("DEV-14824")])).toBe("you")
  // The answer to Jacob's own message is his, whatever it says (review 1).
  expect(end("Still waiting on DEV-14824.", false, [dev("DEV-14824")], true)).toBe("you")
  // Unless all it says it waits on landed while it wrote that (DEV-18133): it carries on.
  const landed = { ...dev("DEV-14824"), landed: true }
  expect(end("Still waiting on DEV-14824.", false, [landed], true)).toBe("needs")
  expect(end("Still waiting on DEV-14824 and DEV-9.", false, [landed, dev("DEV-9")], true)).toBe("you")
  expect(end("Waiting on DEV-14824. Or should I drop it?", false, [landed], true)).toBe("you")
  // DEV-14137 and DEV-14206: a report to the lead.
  expect(end("Done. Want me to hand off?", true)).toBe("lead")
  expect(end("Done, and waiting on DEV-14824 before I hand off.", true, [dev("DEV-14824")])).toBe("needs")
  expect(end("Done.\n\nJacob: the remote needs your token. Can you add it?", true)).toBe("you")
  expect(end("Waiting on DEV-1.\n\nJacob: or should I drop it?", false, [dev("DEV-1")])).toBe("you")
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

// Review 1: replayed over the real transcripts, 5 of 12 turns after a [lead] message were missed.
test("a [lead] message is found when sent mid-turn, pasted long, after a compaction, an interruption, or far back", () => {
  const user = (content: unknown, o = {}) => JSON.stringify({ type: "user", message: { role: "user", content }, ...o })
  const midTurn = user([{ type: "tool_result", content: "ok" }, { type: "text", text: "The user sent a new message while you were working:\n[lead] Change of plan." }])
  expect(fromLead(turnPrompt([user("Jacob's brief"), midTurn]))).toBe(true)
  const pasted = user('\n\n<pasted_content id="ec69">\n[lead] STOP running the test suite.\n</pasted_content id="ec69">')
  expect(fromLead(turnPrompt([pasted]))).toBe(true)
  const compacted = [
    pasted,
    user("This session is being continued from a previous conversation that ran out of context.", { isCompactSummary: true }),
    JSON.stringify({ type: "api-request-blob", message: { role: "user", content: "This session is being continued from a previous conversation" } }),
    user("[Request interrupted by user for tool use]\n\n<system-reminder>a notification</system-reminder>"),
  ]
  expect(fromLead(turnPrompt(compacted))).toBe(true)
  const long = Array.from({ length: 900 }, () => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "…" }] } }))
  expect(fromLead(turnPrompt([pasted, ...long]))).toBe(true)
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
    prompts: () => (o.prompt == null ? null : [{ text: o.prompt, at: new Date().toISOString() }]),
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
  expect(sent[0]).toBe("DEV-8 landed: rebase onto your base branch if you need it, then carry on.")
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
  const { store, look } = ended("Done: the guard is reverted. Want me to hand off now?", { prompt: "[lead] Revert the guard and report back.", labels: { "turn.lead": at } })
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
    prompts: () => null,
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

// ---- review 1

/** DEV-7 with no turn open, its agent starting work on a message whose transcript says `prompt`. */
function opening(labels: Labels, prompt: string | null, reply: string) {
  const c = ended(reply, { prompt, labels: { ...labels, "turn.at": "" } })
  c.store.relabel("7", { "turn.at": undefined })
  c.setRows([{ block_id: "block:a", session_id: "s", state: "working", since: new Date().toISOString(), agent: "claude" }])
  const finish = async () => {
    c.setRows([{ block_id: "block:a", session_id: "s", state: "done", since: new Date(Date.now() + 5000).toISOString(), agent: "claude" }])
    await c.look()
    await until(() => !c.store.labels("7")["turn.at"])
  }
  return { ...c, finish }
}

test("the lead asking for status leaves a question for Jacob in Needs you, before, during and after its turn", async () => {
  const { store, look, finish } = opening({ waiting: "you", "waiting.at": at, asked: "yes" }, "[lead] Where are you up to?", "Waiting on Jacob's answer about the flag.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ waiting: "you", "waiting.at": at })
  await finish()
  expect(store.labels("7")).toMatchObject({ waiting: "you", "waiting.at": at })
  expect(needsYou(store.issues()).map((n) => n.kind)).toEqual(["reply"])
})

test("the lead asking an issue in Jacob's review something leaves it in his review", async () => {
  const { store, look, finish } = opening({ status: "review", review: "you", waiting: "you", "waiting.at": at }, "[lead] Did you run the full suite?", "Yes, all pass.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  await finish()
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("the answer to Jacob's own message is his, though the issue waits on another", async () => {
  const c = ended("Committed. Once DEV-8 has landed I'll rebase.", { needs: ["8"] })
  c.store.relabel("7", { "turn.jacob": at })
  await c.look()
  await until(() => !c.store.labels("7")["turn.at"])
  expect(c.store.labels("7").waiting).toBe("you")
  expect(c.store.labels("7")["turn.jacob"]).toBeUndefined()
})

test("what it waited on dropped by Jacob, or the issue moved out of In Progress, tells the agent nothing", async () => {
  const dropped = ended("", { labels: { "turn.at": "", waiting: "needs", "waiting.at": at }, needs: ["8"] })
  dropped.store.relabel("7", { "turn.at": undefined })
  dropped.setRows([{ block_id: "block:a", session_id: "s", state: "done", since: at, agent: "claude" }])
  await dropped.store.dropNeeds("7")
  await dropped.look()
  await until(() => dropped.store.labels("7").waiting === "you")
  expect(dropped.sent).toEqual([])

  const moved = ended("", { labels: { "turn.at": "", waiting: "needs", "waiting.at": at, status: "backlog" }, needs: ["8"] })
  moved.store.relabel("7", { "turn.at": undefined })
  moved.setRows([{ block_id: "block:a", session_id: "s", state: "done", since: at, agent: "claude" }])
  moved.store.relabel("8", { status: "done" })
  await moved.store.completeTask("8")
  await moved.look()
  await until(() => moved.store.labels("7").waiting === undefined)
  await moved.look()
  expect(moved.sent).toEqual([])
  expect(moved.store.labels("7")["turn.at"]).toBeUndefined()
})

test("a nudge that fails after Jacob's message opened a turn doesn't leave his move beside it", async () => {
  const gate = Promise.withResolvers<void>()
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", waiting: "needs", "waiting.at": at }, { task: { needs: ["8"] } }), task("8", { status: "done", "done.at": new Date().toISOString() })])
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    listAgents: async () => [{ block_id: "block:a", session_id: "s", state: "done", since: at, agent: "claude" }],
    answer: async () => "",
    prompts: () => null,
    deliver: async () => {
      await gate.promise
      throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true)
    },
    waits: [],
  })
  await store.completeTask("8")
  await r.tick()
  // Meanwhile Jacob's message opens a turn.
  store.relabel("7", { "turn.at": new Date().toISOString(), waiting: undefined, "waiting.at": undefined })
  gate.resolve()
  await until(() => store.posted.some((p) => p.labels?.kind === "need-landed"))
  expect(store.labels("7").waiting).toBeUndefined()
  expect(store.labels("7")["turn.at"]).toBeString()
})

// ---- review 2: who opened the turn decides, not what arrived during it

test("a [lead] message arriving in a turn the runner opened leaves the worker's question to Jacob his", async () => {
  const { store, look } = ended("Two ways to store it: a label or a reply. Which do you want?", { prompt: "[lead] FYI: main dropped the test-file count. No reply needed." })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
  expect(needsYou(store.issues()).map((n) => n.kind)).toEqual(["reply"])
})

test("the answer to Jacob's message is his though the lead wrote during that turn", async () => {
  const { store, look } = ended("Yes, it's done.", { prompt: "[lead] Are you nearly done?", labels: { "turn.jacob": at } })
  await look()
  await until(() => !store.labels("7")["turn.at"])
  expect(store.labels("7").waiting).toBe("you")
})

test("a turn the lead opens is marked so when it opens, and its end judged by that", async () => {
  const { store, look, finish } = opening({}, "[lead] Rebase and report back.", "Rebased; all tests pass.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")["turn.lead"]).toBe(store.labels("7")["turn.at"])
  await finish()
  expect(store.labels("7").waiting).toBeUndefined()
  expect(store.labels("7")["turn.lead"]).toBeUndefined()
})

test("what it waited on dropped, though an older need landed before, isn't news to the agent: it's Jacob's", async () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString()
  const c = ended("", { labels: { "turn.at": "", waiting: "needs", "waiting.at": at }, needs: ["6", "8"] })
  c.store.put(task("6", { status: "done", "done.at": yesterday }))
  await c.store.completeTask("6")
  c.store.relabel("7", { "turn.at": undefined })
  c.setRows([{ block_id: "block:a", session_id: "s", state: "done", since: at, agent: "claude" }])
  await c.store.dropNeeds("7")
  await c.store.setNeeds("7", ["6"])
  await c.look()
  await until(() => c.store.labels("7").waiting === "you")
  expect(c.sent).toEqual([])
})

// ---- review 3

test("the message that opened a turn is the first one stamped from its start, waited for while it isn't written", () => {
  const t0 = Date.parse("2026-12-15T21:00:00.000Z")
  const iso = (ms: number) => new Date(t0 + ms).toISOString()
  const old = { text: "[lead] report back", at: iso(-60_000) }
  const his = { text: "carry on", at: iso(200) }
  const midTurn = { text: "[lead] FYI", at: iso(30_000) }
  expect(openedBy([old], iso(0), t0 + 500)).toBe("wait") // Rex said working; Claude Code hasn't written it yet
  expect(openedBy([old], iso(0), t0 + OPENING_WAIT)).toBeNull() // never came: the agent began on its own
  expect(openedBy([old, his, midTurn], iso(0), t0 + 1000)).toEqual(his) // not the old [lead], nor a later one
  expect(openedBy([{ text: "[lead] go", at: iso(-1000) }], iso(0), t0)).toEqual({ text: "[lead] go", at: iso(-1000) }) // stamped just before
  expect(openedBy([{ text: "[lead] go", at: null }], iso(0), t0)).toEqual({ text: "[lead] go", at: null }) // pi: no times
  expect(openedBy(null, iso(0), t0)).toBeNull()
})

/** DEV-7 waiting for Jacob, its agent starting work; `written` says, look by look, what its transcript holds. */
function startingWith(written: () => Prompt[], labels: Labels = { waiting: "you", "waiting.at": at, asked: "yes" }, reply = "") {
  const store = new FakeStore([task("7", { status: "progress", agent: "claude", "rex.block": "block:a", ...labels })])
  let state = "working"
  const since = new Date().toISOString()
  const r = new Runner(store, CONFIG, stateDir(), undefined, {
    listAgents: async () => [{ block_id: "block:a", session_id: "s", state, since: state === "done" ? new Date(Date.now() + 5000).toISOString() : since, agent: "claude" }],
    answer: async () => reply,
    prompts: written,
    deliver: async () => {},
    waits: [],
  })
  const look = async () => (await r.tick(), await Bun.sleep(5))
  const finish = async () => {
    state = "done"
    await look()
    await until(() => !store.labels("7")["turn.at"])
  }
  return { store, look, finish }
}

test("a [lead] message written a look after Rex says working still makes the turn the lead's, keeping Jacob's question", async () => {
  const old = { text: "Earlier: what about the flag?", at: new Date(Date.now() - 600_000).toISOString() }
  let msgs = [old]
  const { store, look } = startingWith(() => msgs)
  await look()
  expect(store.labels("7")["turn.at"]).toBeUndefined() // waits for its message
  msgs = [old, { text: "[lead] Where are you up to?", at: new Date().toISOString() }]
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")["turn.lead"]).toBe(store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
})

test("Jacob typing after an old [lead] message opens a turn that isn't the lead's", async () => {
  const { store, look } = startingWith(() => [
    { text: "[lead] Revert the guard.", at: new Date(Date.now() - 600_000).toISOString() },
    { text: "That's answered: go with the label.", at: new Date().toISOString() },
  ])
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")["turn.lead"]).toBeUndefined()
  expect(store.labels("7").waiting).toBeUndefined()
})

test("a need that lands during the turn that says it waits on it is told to the agent", async () => {
  const c = ended("Committed. Once DEV-8 has landed I'll rebase and hand off.", { needs: ["8"] })
  c.store.relabel("8", { status: "done", "done.at": new Date().toISOString() })
  await c.store.completeTask("8")
  await c.look() // the turn ends waiting on it, and the same look tells the agent
  await until(() => c.sent.length === 1)
  expect(c.store.labelled.some((w) => w.id === "7" && w.set.waiting === "needs")).toBe(true)
  expect(c.sent[0]).toBe("DEV-8 landed: rebase onto your base branch if you need it, then carry on.")
})

test("a need that landed in the very millisecond the turn opened (the nudge's own turn) isn't told again", async () => {
  const c = ended("Rebased onto DEV-8; carrying on once DEV-8's change is in.", { needs: ["8"] })
  c.store.relabel("8", { status: "done", "done.at": at })
  await c.store.completeTask("8")
  await c.look()
  await until(() => !c.store.labels("7")["turn.at"])
  expect(c.store.labels("7").waiting).toBe("you")
  expect(c.sent).toEqual([])
})

// ---- review 4: a background task's notice after a [lead] turn

test("a turn a background task's notice opened belongs to whoever started the task", () => {
  const t0 = Date.parse("2026-12-15T21:00:00.000Z")
  const iso = (ms: number) => new Date(t0 + ms).toISOString()
  const lead = { text: "[lead] Run the suite once and report.", at: iso(-300_000) }
  const task = { text: "<task-notification>\n<task-id>b1</task-id>", at: iso(100), kind: "task" as const }
  expect(openedBy([lead, task], iso(0), t0 + 200)).toEqual(lead) // no wait: the notice is there
  const his = { text: "Go with the label.", at: iso(-120_000) }
  expect(openedBy([lead, his, task], iso(0), t0 + 200)).toEqual(his) // he typed since: his task's report
  expect(openedBy([lead, { text: "<local-command-stdout>x", at: iso(100), kind: "notice" }], iso(0), t0 + 200)).toBeNull()
  // As the transcript has it: a queued notice.
  const lines = [
    JSON.stringify({ type: "user", message: { role: "user", content: "[lead] Run the suite once and report." }, timestamp: iso(-300_000) }),
    JSON.stringify({ type: "queue-operation", operation: "enqueue", content: "<task-notification>\n<task-id>b1</task-id>", timestamp: iso(100) }),
  ]
  expect(fromLead((openedBy(prompts(lines), iso(0), t0 + 200) as Prompt).text)).toBe(true)
  expect(turnPrompt(lines)).toBe("[lead] Run the suite once and report.") // notices aren't what a person typed
})

const reported = () => [
  { text: "[lead] Run the suite once and report back.", at: new Date(Date.now() - 300_000).toISOString() },
  { text: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>", at: new Date().toISOString(), kind: "task" as const },
]

test("a notice after a [lead] turn reports to the lead: nothing comes to Needs you", async () => {
  const { store, look, finish } = startingWith(reported, {}, "The suite passed: 1072 tests.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")["turn.lead"]).toBe(store.labels("7")["turn.at"])
  await finish()
  expect(store.labels("7").waiting).toBeUndefined()
  expect(needsYou(store.issues())).toEqual([])
})

test("a notice after a [lead] turn keeps an open question to Jacob as it was", async () => {
  const { store, look, finish } = startingWith(reported, { waiting: "you", "waiting.at": at, asked: "yes" }, "The suite passed.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ waiting: "you", asked: "yes" })
  await finish()
  expect(store.labels("7")).toMatchObject({ waiting: "you", "waiting.at": at, asked: "yes" })
})

test("a notice after a [lead] turn leaves an issue in Jacob's review there", async () => {
  const { store, look, finish } = startingWith(reported, { status: "review", review: "you", waiting: "you", "waiting.at": at }, "The suite passed.")
  await look()
  await until(() => !!store.labels("7")["turn.at"])
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", waiting: "you" })
  await finish()
  expect(store.labels("7")).toMatchObject({ status: "review", review: "you", waiting: "you" })
})
