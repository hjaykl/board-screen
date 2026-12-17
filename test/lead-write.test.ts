// Writing to the lead (DEV-149): `issue lead "…"` posts Jacob's message in the lead's thread, and the
// runner's look starts a run that answers it there. One message; two while it runs; a restart between the
// message and the run; a run that fails. The rule is test/lead-asked.test.ts's; the view's is in
// test/frames/lead-write.test.tsx.

import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Actions,
  type Eyes,
} from "../src/actions"
import type { AgentRow } from "../src/agents"
import {
  jacob,
  type JacobCommand,
  refusedInPane,
} from "../src/issue-cmd"
import { leadRoot } from "../src/lead-thread"
import { pending } from "../src/requests"
import { Runner } from "../src/runner"
import { Watcher } from "../src/watch"
import {
  DEV,
  FakeStore,
  project,
  task,
} from "./fakes"

const iso = (ms: number) => new Date(ms).toISOString()
const PROFILES = { claude: { agent: "claude" as const }, big: { agent: "claude" as const, model: "opus" } }
const row = (block_id: string, state = "working"): AgentRow => ({ block_id, session_id: "s", state, agent: "claude" })

/** A board with project "screen", its DEV-1 (an agent in block:worker) and DEV-2, the lead's thread
 *  (#300, with a focus note), and a runner over it. The next message is #1000. `profiles`: the config's. */
function setup(o: { profiles?: Record<string, { agent: "claude"; model?: string }> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lead-write-"))
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore(
    [
      project("100", "screen"),
      task("1", { status: "progress", project: "screen", agent: "claude", "rex.block": "block:worker" }, { text: "One" }),
      task("2", { status: "backlog", project: "screen" }, { text: "Two" }),
      { ...project("300", "x"), text: "board screen this week", labels: { kind: "lead" } },
    ],
    { nextId: 1000 },
  )
  store.open("300")
  const calls: { spawn: any[]; closed: string[] } = { spawn: [], closed: [] }
  const rex = { rows: [row("block:worker")] as AgentRow[], answers: {} as Record<string, string> }
  const config = { teams: [DEV], profiles: o.profiles ?? PROFILES, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: "/work", lead: "big" }
  const deps = {
    listAgents: async () => rex.rows,
    answer: async (b: string) => rex.answers[b] ?? "",
    spawn: async (x: any) => (calls.spawn.push(x), { block_id: `block:lead${calls.spawn.length}`, session_id: "s" }),
    closeTab: async (b: string) => (calls.closed.push(b), true),
    paneExists: async () => true,
    waits: [],
  }
  const runner = () => new Runner(store, config, dir, undefined, deps)
  const watcher = new Watcher(store)
  watcher.see(rex.rows)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const run = (cmd: JacobCommand, args: string[] = [], x: { pane?: string; stdin?: string } = {}) =>
    jacob(cmd, args, { store, actions: new Actions(store, eyes), eyes, config, said, noPanes: null, ...(x.pane ? { pane: x.pane } : {}), json: false, stdin: async () => x.stdin ?? "", brief: async () => "brief" })
  /** The lead's run in block `b` ends, its turn done, with `answer` (nothing: it posted none). */
  const ends = (b: string, answer: string) => {
    const at = store.labels("300")["lead.at"]!
    rex.rows = [row("block:worker"), { ...row(b, "done"), since: iso(Date.parse(at) + 1000) }]
    rex.answers[b] = answer
  }
  /** What is in the lead's thread now: who and what, oldest first. */
  const thread = () => (store.replies("300") ?? []).map((r) => [r.who === "lead" ? "lead" : "jacob", r.text, r.labels?.answers ?? null])
  return { store, runner, run, calls, rex, ends, thread, dir }
}

/** A look, and the work it started. */
async function look(r: Runner) {
  await r.tick()
  await r.idle()
}

test("one message: posted in the lead's thread as his, then a run whose brief says it is his to answer, answered there once", async () => {
  const { store, runner, run, calls, ends, thread, dir } = setup()
  expect(await run("lead", ["why not the to-dos first?"])).toEqual({ code: 0, out: "posted: the lead answers it in its thread" })
  expect(pending(dir)).toEqual([]) // nothing queued: the look finds it in the thread
  expect(thread()).toEqual([["jacob", "why not the to-dos first?", null]])
  const r = runner()
  await look(r)
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0]).toMatchObject({ profile: { model: "opus" }, label: "lead", cwd: "/work" })
  const brief: string = calls.spawn[0].brief
  expect(brief).toContain("He wrote to you in your own thread")
  expect(brief).toContain("--- Jacob, 0s ago (answer this)\nwhy not the to-dos first?")
  expect(brief).toContain("answers what he wrote, straight")
  // "start it" is a suggestion he accepts with y, and the brief says so.
  expect(brief).toContain("you still don't: you file it as a suggestion, and he says yes to it with `y`")
  expect(brief).not.toContain('your whole message is exactly: Nothing to add.')
  expect(store.labels("300")["lead.asked"]).toBe("1000")
  // Its run is at it: the next look starts none.
  await look(r)
  expect(calls.spawn).toHaveLength(1)
  ends("block:lead1", "Because DEV-1 frees two of them first.")
  await look(r)
  await look(r)
  expect(thread()).toEqual([
    ["jacob", "why not the to-dos first?", null],
    ["lead", "Because DEV-1 frees two of them first.", "1000"],
  ])
  expect(calls.closed).toEqual(["block:lead1"])
  // Answered: nothing more starts.
  await look(r)
  expect(calls.spawn).toHaveLength(1)
  expect(r.lastError).toBeNull()
})

test("two while it runs: both posted, never two runs at once, then one more run with what he wrote since", async () => {
  const { store, runner, run, calls, ends, thread, rex } = setup()
  const r = runner()
  await run("lead", ["why not the to-dos first?"])
  await look(r)
  expect(calls.spawn).toHaveLength(1)
  rex.rows = [row("block:worker"), row("block:lead1")]
  expect(await run("lead", ["and DEV-2?"])).toEqual({ code: 0, out: "posted: the lead answers it once it has finished what it's on" })
  expect(await run("lead", ["start it if so"])).toMatchObject({ code: 0 })
  await look(r)
  await look(r)
  expect(calls.spawn).toHaveLength(1) // never two at once
  ends("block:lead1", "DEV-1 first: it frees the rest.")
  await look(r) // its answer
  await look(r) // the run for what came since
  expect(calls.spawn).toHaveLength(2)
  // The answer to the first came after the two he wrote while it ran, and says it answers the first.
  expect(thread().map(([who, , answers]) => [who, answers])).toEqual([["jacob", null], ["jacob", null], ["jacob", null], ["lead", "1000"]])
  const brief: string = calls.spawn[1].brief
  // The first is answered, so not marked; the two since are.
  expect(brief).toContain("--- Jacob, 0s ago\nwhy not the to-dos first?")
  expect(brief).toContain("--- you, 0s ago\nDEV-1 first: it frees the rest.")
  expect(brief).toContain("(answer this)\nand DEV-2?")
  expect(brief).toContain("(answer this)\nstart it if so")
  const [, second, third] = (store.replies("300") ?? []).map((x) => x.id)
  expect(store.labels("300")["lead.asked"]).toBe(third)
  ends("block:lead2", "Filed it: y on Home starts DEV-2.")
  await look(r)
  await look(r)
  expect(thread().at(-1)).toEqual(["lead", "Filed it: y on Home starts DEV-2.", third])
  expect(second).not.toBe(third)
  expect(calls.spawn).toHaveLength(2)
})

test("a restart between his message and its run: the new runner finds it in the thread and starts it", async () => {
  const { runner, run, calls } = setup()
  runner() // the runner that was up when he wrote, stopped before its next look
  await run("lead", ["why not the to-dos first?"])
  const again = runner()
  await look(again)
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).toContain("(answer this)\nwhy not the to-dos first?")
})

test("a restart while it runs: the new runner follows that run, starts none beside it, and posts its answer once", async () => {
  const { runner, run, calls, ends, thread, rex } = setup()
  await run("lead", ["why not the to-dos first?"])
  await look(runner())
  rex.rows = [row("block:worker"), row("block:lead1")]
  const again = runner()
  await look(again)
  expect(calls.spawn).toHaveLength(1)
  ends("block:lead1", "Because.")
  await look(again)
  await look(again)
  expect(thread().filter(([who]) => who === "lead")).toHaveLength(1)
  expect(calls.spawn).toHaveLength(1)
})

test("a run that fails: nothing posted, not run again by itself, the message kept; u, or his next message, answers it", async () => {
  const { store, runner, run, calls, ends, thread } = setup()
  const r = runner()
  await run("lead", ["why not the to-dos first?"])
  await look(r)
  ends("block:lead1", "") // its transcript had nothing to read
  await look(r)
  expect(r.lastError).toContain("the lead ended without an answer")
  expect(store.labels("300")["lead.failed"]).toBe("1")
  await look(r)
  await look(r)
  expect(calls.spawn).toHaveLength(1) // never again by itself
  expect(thread()).toEqual([["jacob", "why not the to-dos first?", null]]) // not lost
  // u: the run has it, still his to answer.
  await r.handle({ kind: "lead" })
  expect(calls.spawn).toHaveLength(2)
  expect(calls.spawn[1].brief).toContain("(answer this)\nwhy not the to-dos first?")
  ends("block:lead2", "")
  await look(r)
  // His next message: one run, for both.
  await run("lead", ["hello?"])
  await look(r)
  expect(calls.spawn).toHaveLength(3)
  expect(calls.spawn[2].brief).toContain("(answer this)\nwhy not the to-dos first?")
  expect(calls.spawn[2].brief).toContain("(answer this)\nhello?")
})

test("a run that can't start (no such profile) is said once, and tried again only after a wait", async () => {
  const { runner, run, calls } = setup({ profiles: { claude: { agent: "claude" } } }) // the config's lead, big, is gone
  const r = runner()
  await run("lead", ["why not the to-dos first?"])
  await look(r)
  expect(calls.spawn).toEqual([])
  expect(r.lastError).toContain("no agent profile named big")
  // The profile is looked up before its start is on the board, so only the wait keeps the next look from trying.
  await look(r)
  expect(calls.spawn).toEqual([])
})

test("a morning brief doesn't answer what he wrote: the run for it follows the morning's", async () => {
  const { store, runner, run, calls, rex, thread } = setup()
  const r = runner()
  // The morning's run is at it when he writes.
  const at = iso(Date.now())
  store.relabel("300", { "lead.block": "block:morning", "lead.at": at, "lead.opened": at, "lead.morning": at })
  rex.rows = [row("block:worker"), row("block:morning")]
  await run("lead", ["why not the to-dos first?"])
  await look(r)
  expect(calls.spawn).toEqual([])
  rex.rows = [row("block:worker"), { ...row("block:morning", "done"), since: iso(Date.parse(at) + 1000) }]
  rex.answers["block:morning"] = "DEV-1 first today."
  await look(r) // the morning's answer, with no `answers`
  expect(thread().at(-1)).toEqual(["lead", "DEV-1 first today.", null])
  await look(r)
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).toContain("(answer this)\nwhy not the to-dos first?")
})

test("issue lead \"…\": empty, too long, with --brief, and from an agent's pane or the lead's own, refused, with nothing posted", async () => {
  const { run, thread } = setup()
  expect(await run("lead", ["   "])).toEqual({ code: 1, out: "a message to the lead needs some words" })
  expect((await run("lead", ["x".repeat(10_001)])).out).toContain("at most")
  expect((await run("lead", ["why", "--brief"])).code).toBe(2)
  expect(await run("lead", ["why"], { pane: "block:worker" })).toMatchObject({ code: 1, out: expect.stringContaining("writing to the lead is Jacob's: no agent does") })
  expect(refusedInPane("lead", ["why"], { by: "lead" })).toStartWith("you're the lead: `issue lead` is Jacob's")
  expect(refusedInPane("lead", ["why"], { by: "keeper", project: "screen" })).toStartWith("you're screen's keeper")
  expect(thread()).toEqual([])
  // `-` reads it from stdin; a plain shell of his posts it.
  expect((await run("lead", ["-"], { stdin: "why not\nthe to-dos?\n" })).code).toBe(0)
  expect(thread()).toEqual([["jacob", "why not\nthe to-dos?", null]])
})

test("the first message makes the lead's thread when there is none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lead-write-"))
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore([project("100", "screen")], { nextId: 1000 })
  const watcher = new Watcher(store)
  const eyes: Eyes = { say: () => {}, listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  expect(await new Actions(store, eyes).writeLead("hello")).toMatchObject({ text: expect.stringContaining("posted") })
  const lead = store.lead()!
  expect(store.root(lead.id).text).toBe(leadRoot("dev").text)
  expect((await store.thread(lead.id)).map((r) => r.text)).toEqual(["hello"])
})

test("u as the look starts a run for what he wrote: that run is the answer, with no second and no error", async () => {
  const { runner, run, calls } = setup()
  const r = runner()
  await run("lead", ["why not the to-dos first?"])
  await r.tick() // the look starts it, not yet done
  await r.handle({ kind: "lead" })
  await r.idle()
  expect(calls.spawn).toHaveLength(1)
  expect(r.lastError).toBeNull()
})

test("the runner stops while the run's tab is opening: the new runner starts it again (review 1)", async () => {
  const { store, runner, run, calls } = setup()
  await run("lead", ["why not the to-dos first?"])
  const first = runner()
  first["c"].deps.spawn = () => new Promise(() => {}) // never opens: the runner is stopped meanwhile
  await first.tick()
  expect(store.labels("300")["lead.at"]).toBeDefined()
  expect(store.labels("300")["lead.asked"]).toBeUndefined() // not in hand until its tab opens
  const again = runner()
  await look(again)
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).toContain("(answer this)\nwhy not the to-dos first?")
  expect(store.labels("300")["lead.asked"]).toBe("1000")
})

test("a spawn that fails after the run's start leaves the message due: tried again after the wait (review 1)", async () => {
  const { store, runner, run, calls, rex } = setup()
  const r = runner()
  const spawn = r["c"].deps.spawn
  let fails = 1
  r["c"].deps.spawn = (x: any) => (fails-- > 0 ? Promise.reject(new Error("rex timed out")) : spawn(x))
  await run("lead", ["why not the to-dos first?"])
  await look(r)
  expect(r.lastError).toContain("rex timed out")
  expect(store.labels("300")["lead.asked"]).toBeUndefined()
  await look(r)
  expect(calls.spawn).toEqual([]) // the wait
  await r.look(rex.rows, Date.now() + 6 * 60_000)
  await r.idle()
  expect(calls.spawn).toHaveLength(1)
  expect(store.labels("300")["lead.asked"]).toBe("1000")
})

test("his message with no answer is given whole, however long; older ones are cut (review 1)", async () => {
  const { runner, run, calls, ends, rex } = setup()
  const r = runner()
  const long = `${"x".repeat(1500)} which of these two first, A or B?`
  await run("lead", [long])
  await look(r)
  expect(calls.spawn[0].brief).toContain(long)
  ends("block:lead1", "A.")
  await look(r)
  await run("lead", ["and then?"])
  rex.rows = [row("block:worker")]
  await look(r)
  await look(r)
  expect(calls.spawn).toHaveLength(2)
  expect(calls.spawn[1].brief).not.toContain("which of these two first")
  expect(calls.spawn[1].brief).toContain("(answer this)\nand then?")
})
