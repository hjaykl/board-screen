// The lead (DEV-135): its thread and Jacob's focus note, what it is briefed with, its run when he asks,
// and what may be done from its pane.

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
  needsPanes,
  refusedInPane,
} from "../src/issue-cmd"
import {
  BACKLOG_MAX,
  LEAD_LIMIT,
  leadBrief,
  leadFacts,
  type LeadFactsOptions,
  LOG_MAX,
  NOTHING,
  roomNow,
} from "../src/lead"
import {
  badFocus,
  FOCUS_MAX,
  focusAge,
  leadRoot,
  toLead,
} from "../src/lead-thread"
import type { LogEntry } from "../src/log"
import type { Issue } from "../src/model"
import {
  pending,
  type Request,
  takeAnswer,
} from "../src/requests"
import { Runner } from "../src/runner"
import { RUNNER_SESSION } from "../src/start"
import type { StartFacts } from "../src/starting"
import {
  parsePart,
  suggesterOf,
  type Suggestion,
} from "../src/suggestions"
import { Watcher } from "../src/watch"
import {
  DEV,
  FakeStore,
  issue,
  message,
  project,
  task,
} from "./fakes"

const T = new Date(2026, 11, 17, 12).getTime() // noon here: the log's days are local
const MIN = 60_000
const DAY = 86400e3
const iso = (ms: number) => new Date(ms).toISOString()
/** The lead's thread's root on the board. */
const root = (id: string, text: string, labels: Record<string, string> = {}, o = {}) => ({ ...project(id, "x"), text, labels: { kind: "lead", ...labels }, ...o })

// ---- its thread and the focus note

test("the lead's thread read back: its first message is the focus note, none until he sets one; nothing else is it", () => {
  const start = leadRoot("dev")
  expect(toLead(root("1", start.text))).toEqual({ id: "1", focus: null, focusAt: null })
  expect(toLead(root("1", "Work laptop by Monday", { "focus.at": iso(T) }))).toEqual({ id: "1", focus: "Work laptop by Monday", focusAt: iso(T) })
  expect(toLead(root("1", "x", {}, { deleted: true }))).toBeNull()
  expect(toLead(project("2", "screen"))).toBeNull()
  expect(toLead(message("3", "1", "x", { kind: "lead" }))).toBeNull() // a reply
  expect(focusAge({ focus: "x", focusAt: iso(T - 3 * DAY) }, T)).toBe("3d")
  expect(focusAge({ focus: null, focusAt: null }, T)).toBeNull()
})

test("a focus note has words, and at most 500 characters", () => {
  expect(badFocus("  \n")).toBe("a focus note needs some words")
  expect(badFocus("x".repeat(FOCUS_MAX))).toBeNull()
  expect(badFocus(`  ${"x".repeat(FOCUS_MAX)}\n`)).toBeNull()
  expect(badFocus("x".repeat(FOCUS_MAX + 1))).toBe("a focus note is at most 500 characters, and this is 501")
})

// ---- what it is told

const start = (issues: Issue[], o: Partial<StartFacts> = {}): StartFacts => ({
  hasAgent: (i) => i.status === "progress",
  started: () => false,
  openNeeds: (i) => i.blockedBy.filter((b) => issues.find((x) => x.id === b)?.status !== "done"),
  failed: () => false,
  group: (i) => i.project ?? "DEV",
  max: () => 3,
  reviewing: () => false,
  ...o,
})

const suggestion = (id: string, part: string, o: Partial<Suggestion> = {}): Suggestion => ({ id, key: `DEV-${id}`, by: "keeper", project: "p", line: `Line ${id}`, why: `Why ${id}`, parts: [parsePart(part)], together: false, ended: null, endedAt: null, taskState: "ready", team: DEV, createdAt: iso(T - DAY), ...o }) as Suggestion
const entry = (id: string, at: number, kind: LogEntry["entry"], text: string, o: Partial<LogEntry> = {}): LogEntry => ({ id, at: iso(at), author: "jacob", entry: kind, project: null, text, ...o }) as LogEntry

function facts(issues: Issue[], o: Partial<LeadFactsOptions> = {}) {
  return leadFacts({
    blocked: new Map(),
    issues,
    lead: null,
    log: [],
    milestones: [],
    now: T,
    projects: [{ slug: "p", id: "900", name: "Screen", about: "", branch: null, update: "**Moving along.**\n\nMore.", updateAt: iso(T - 120 * MIN) }],
    replies: [],
    start: start(issues),
    suggestions: [],
    todos: [],
    waiters: () => [],
    world: { issue: (id) => issues.find((i) => i.id === id), keyOf: (id) => `DEV-${id}`, taskState: () => "ready" } as LeadFactsOptions["world"],
    ...o,
  })
}

const board = () => [
  issue("1", { title: "Landed", status: "done", project: "p" }),
  issue("2", { title: "At work", status: "progress", project: "p", agent: "claude" }),
  issue("3", { title: "Reviewed", status: "review", review: "you", project: "p" }),
  issue("4", { title: "Goes by itself", status: "todo", project: "p", agent: "claude" }),
  issue("5", { title: "Nobody's", status: "todo", project: "p" }),
  issue("6", { title: "Behind two", status: "todo", project: "p", agent: "claude", blockedBy: ["2"] }),
  issue("7", { title: "Old idea", status: "backlog", project: "p", createdAt: iso(T - 5 * DAY) }),
  issue("8", { title: "Laptop part", status: "backlog", project: "p", milestone: "laptop", createdAt: iso(T - 9 * DAY), blockedBy: ["7"] }),
  issue("9", { title: "Elsewhere", status: "backlog", createdAt: iso(T - DAY) }),
]
const LAPTOP = { id: "m1", project: "p", slug: "laptop", name: "Work laptop", doneWhen: "the PR flow runs there", order: 1, target: null, createdAt: iso(T - 20 * DAY) }

test("the facts: each project's counts, milestone and keeper's first line, what is ready, waiting and in flight, and the room left", () => {
  const issues = board()
  const f = facts(issues, { milestones: [LAPTOP] })
  expect(f.projects).toEqual([{ backlog: 2, done: 1, inFlight: 2, milestone: { name: "Work laptop", done: 0, total: 1, doneWhen: "the PR flow runs there" }, name: "Screen", slug: "p", todo: 3, total: 8, update: { text: "Moving along.", age: "2h" } }])
  expect(f.inFlight.lines.map((i) => [i.key, i.where])).toEqual([["DEV-2", "In Progress"], ["DEV-3", "In Review, your review"]])
  expect(f.ready.lines.map((i) => [i.key, i.how])).toEqual([["DEV-4", "claude starts by itself"], ["DEV-5", "nobody on it"]])
  expect(f.waiting.lines).toEqual([{ key: "DEV-6", title: "Behind two", on: ["DEV-2"] }])
  // One at work and one about to start by itself, of three: room for one more.
  expect(f.room).toContainEqual({ name: "p", kind: "project", working: 1, max: 3, left: 1 })
  // What Home says, for it to leave out.
  expect(f.needsYou).toEqual([{ key: "DEV-3", title: "Reviewed", why: "your review" }])
  expect(f.stand).toBe("Wait for DEV-2 to land, then DEV-6 starts")
})

test("the room is counted against the project's cap and its repo's", () => {
  const issues = [issue("1", { status: "progress", project: "p" }), issue("2", { status: "backlog", project: "p" }), issue("3", { status: "progress", project: "q" })]
  const f = start(issues, { repo: () => "/app", repoMax: () => 2, repoName: () => "app" })
  expect(roomNow(issues, f)).toEqual([
    { name: "p", kind: "project", working: 1, max: 3, left: 2 },
    { name: "q", kind: "project", working: 1, max: 3, left: 2 },
    { name: "app", kind: "repo", working: 2, max: 2, left: 0 },
  ])
})

test("the backlog: the current milestone's first, then the newest, those in no project last; past the cap it says how many are left out", () => {
  const issues = board()
  const rank = (i: Issue) => (i.milestone === "laptop" ? 0 : Infinity)
  const f = facts(issues, { start: start(issues, { rank }) })
  expect(f.backlog).toEqual([
    { project: "p", lines: [{ key: "DEV-8", title: "Laptop part", notes: ["milestone laptop", "waits on DEV-7"] }, { key: "DEV-7", title: "Old idea", notes: [] }], left: 0 },
    { project: null, lines: [{ key: "DEV-9", title: "Elsewhere", notes: [] }], left: 0 },
  ])
  const many = [...Array.from({ length: BACKLOG_MAX + 20 }, (_, k) => issue(String(100 + k), { status: "backlog", project: "p" })), issue("9", { status: "backlog", project: "q" })]
  const g = facts(many)
  expect(g.backlog.map((b) => [b.project, b.lines.length, b.left])).toEqual([["p", BACKLOG_MAX - 1, 21], ["q", 1, 0]]) // a small project isn't crowded out
  expect(leadBrief({ cli: "issue", facts: g })).toContain("p (21 more left out: `issue list --project p --status backlog` lists them)")
})

test("the log: two days' notes, meetings and decisions, not done; an agent's entry without its issue's title", () => {
  const issues = board()
  const log = [
    entry("3", T - MIN, "decision", "DEV-2 At work: dropped the peek line", { author: "opus", project: "p" }),
    entry("1", T - DAY, "note", "started on the export"),
    entry("2", T - 60 * MIN, "done", "DEV-1 Landed: merged"),
    entry("0", T - 2 * DAY, "note", "too old"),
    entry("4", T - 2 * MIN, "meeting", "with Sam: he needs it Friday"),
  ]
  const f = facts(issues, { log })
  if ("unread" in f.log) throw new Error("unread")
  expect(f.log.lines.map((e) => [e.when.split(" ")[0], e.entry, e.text])).toEqual([
    ["yesterday", "note", "started on the export"],
    ["today", "meeting", "with Sam: he needs it Friday"],
    ["today", "decision", "DEV-2: dropped the peek line"],
  ])
  const many = facts(issues, { log: Array.from({ length: LOG_MAX + 5 }, (_, k) => entry(String(k), T - (100 - k) * MIN, "note", `n${k}`)) })
  if ("unread" in many.log) throw new Error("unread")
  expect([many.log.lines.length, many.log.left, many.log.lines[0]!.text]).toEqual([LOG_MAX, 5, "n5"]) // the newest
  // How many, and no command: none of the lead's lists them (review 1).
  expect(leadBrief({ cli: "issue", facts: many })).toContain("decisions) (5 more left out):")
  expect(leadBrief({ cli: "issue", facts: facts(issues, { log: { unread: "board down" } }) })).toContain("(it couldn't be read: board down)")
})

test("its last three answers, and what Jacob accepted and dropped in two weeks, newest first", () => {
  const reply = (id: string, who: string, text: string) => ({ id, who, agent: true, kind: null, text, at: iso(T - 60 * MIN), version: 1 })
  const f = facts(board(), {
    replies: [reply("1", "lead", "one"), reply("2", "lead", "two"), reply("3", "jacob", "thanks"), reply("4", "lead", "three"), reply("5", "lead", "four")],
    suggestions: [
      suggestion("50", "cancel 7", { ended: "dropped", endedAt: iso(T - DAY), by: "lead" }),
      suggestion("51", "assign 5 opus", { ended: "accepted", endedAt: iso(T - 2 * MIN) }),
      suggestion("52", "cancel 8", { ended: "dropped", endedAt: iso(T - 15 * DAY) }),
      suggestion("53", "cancel 9", { ended: "withdrawn", endedAt: iso(T - DAY) }),
      suggestion("54", "move 7 todo claude", { by: "lead" }),
    ],
  })
  expect(f.answers.map((a) => a.text)).toEqual(["two", "three", "four"])
  expect(f.ended.lines.map((s) => [s.how, s.line])).toEqual([["accepted", "Line 51"], ["dropped", "Line 50"]])
  expect(f.mine).toBe(1)
  expect(leadBrief({ cli: "issue", facts: f })).toContain("You have 1 open, so at most 2 more.")
})

test("the brief: the focus note and its age first, what Home shows to leave out, its limits, and how to answer", () => {
  const f = facts(board(), { lead: { id: "1", focus: "The work laptop\nby Monday", focusAt: iso(T - 3 * DAY) }, suggestions: [suggestion("60", "move 7 todo claude")] })
  const b = leadBrief({ cli: "/x/bin/issue", facts: f })
  expect(b).toContain("**Jacob's focus note**, set 3d ago. Weigh everything against it")
  expect(b).toContain("> The work laptop\n> by Monday")
  expect(b.indexOf("focus note")).toBeLessThan(b.indexOf("**The board now**"))
  expect(b).toContain("DEV-60 (keeper's): Line 60 · Why 60")
  expect(b).toContain(`where things stand: ${f.stand}`)
  expect(b).toContain("never count, estimate or make up one")
  expect(b).toContain("/x/bin/issue suggest move DEV-a todo --and move DEV-b todo")
  expect(b).toContain("/x/bin/issue suggest needs DEV-b +DEV-a --and move DEV-b todo")
  expect(b).toContain("Don't change the board yourself")
  expect(b).toContain("start no agent and write to none")
  expect(b).toContain(`your whole message is exactly: ${NOTHING}`)
  expect(NOTHING).toBe("Nothing to add.")
})

test("with no focus note it says so once; with three suggestions open it files none", () => {
  const b = leadBrief({ cli: "issue", facts: facts(board(), { suggestions: ["61", "62", "63"].map((id) => suggestion(id, "cancel 7", { by: "lead" })) }) })
  expect(b).toContain("**Jacob has no focus note.** Go by the projects' current milestones")
  expect(b).toContain("if one does, don't mention it")
  expect(b).toContain("you have 3 open, the most you may, so file none now")
  expect(b).not.toContain("issue suggest move")
})

test("a full board's brief stays near 6,000 tokens", () => {
  const issues = [...board(), ...Array.from({ length: 200 }, (_, k) => issue(String(1000 + k), { title: "Landing against the remote: fetch, rebase onto origin, push, try again", status: "backlog", project: "p" }))]
  const log = Array.from({ length: 60 }, (_, k) => entry(String(k), T - k * MIN, "decision", "a decision and its reason ".repeat(40)))
  const ended = Array.from({ length: 40 }, (_, k) => suggestion(String(5000 + k), "cancel 7", { ended: "dropped", endedAt: iso(T - k * MIN), why: "a reason ".repeat(60) }))
  expect(leadBrief({ cli: "/Users/someone/.local/state/board-screen/runner-checkout/bin/issue", facts: facts(issues, { log, suggestions: ended }) }).length).toBeLessThan(40_000)
})

// ---- the run, and the commands

const PROFILES = { claude: { agent: "claude" as const }, big: { agent: "claude" as const, model: "opus" } }
const row = (block_id: string, state = "working"): AgentRow => ({ block_id, session_id: "s", state, agent: "claude" })

/** A board with project "screen" and its DEV-1 (an agent in block:worker) and DEV-2, the lead's thread
 *  when `lead` gives its labels, and a runner over it. The next message is #1000. */
function setup(o: { lead?: Record<string, string>; focus?: string; profile?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lead-"))
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore(
    [
      project("100", "screen"),
      project("200", "other"),
      task("1", { status: "progress", project: "screen", agent: "claude", "rex.block": "block:worker" }, { text: "One" }),
      task("2", { status: "backlog", project: "screen" }, { text: "Two" }),
      task("3", { status: "backlog", project: "other" }, { text: "Three" }),
      ...(o.lead ? [root("300", o.focus ?? leadRoot("dev").text, o.lead)] : []),
    ],
    { nextId: 1000 },
  )
  const calls: { spawn: any[]; closed: string[] } = { spawn: [], closed: [] }
  const rex = { rows: [row("block:worker")] as AgentRow[], answers: {} as Record<string, string> }
  const config = { teams: [DEV], profiles: PROFILES, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: "/work", ...(o.profile ? { lead: o.profile } : {}) }
  const runner = new Runner(store, config, dir, undefined, {
    listAgents: async () => rex.rows,
    answer: async (b: string) => rex.answers[b] ?? "",
    spawn: async (x: any) => (calls.spawn.push(x), { block_id: `block:lead${calls.spawn.length}`, session_id: "s" }),
    closeTab: async (b: string) => (calls.closed.push(b), true),
    paneExists: async () => true,
    waits: [],
  })
  const watcher = new Watcher(store)
  watcher.see(rex.rows)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const run = (cmd: JacobCommand, args: string[] = [], x: { pane?: string; noPanes?: string; stdin?: string; json?: boolean } = {}) =>
    jacob(cmd, args, { store, actions: new Actions(store, eyes), eyes, config, said, noPanes: x.noPanes ?? null, ...(x.pane ? { pane: x.pane } : {}), json: !!x.json, stdin: async () => x.stdin ?? "", brief: async (focus) => `brief with ${focus ?? "his note"}` })
  return { store, runner, run, calls, rex, watcher, dir, queued: () => pending(dir).map((q) => q.req) }
}

test("issue focus sets the note, making the thread the first time, and prints it with its age; set again it is replaced", async () => {
  const { store, run } = setup()
  expect(await run("focus")).toEqual({ code: 0, out: 'no focus note yet: issue focus "…" sets one' })
  expect(store.lead()).toBeNull() // reading makes nothing
  expect(await run("focus", ["The work laptop", "by Monday"])).toMatchObject({ code: 0 })
  expect(store.lead()).toMatchObject({ focus: "The work laptop by Monday", focusAt: expect.stringMatching(/^\d{4}-/) })
  const { id } = store.lead()!
  expect((await run("focus")).out).toMatch(/^The work laptop by Monday\n\(set \d+s ago\)$/)
  expect((await run("focus", ["-"], { stdin: "Release v1\n" })).code).toBe(0)
  expect(store.lead()).toMatchObject({ id, focus: "Release v1" })
  expect(JSON.parse((await run("focus", [], { json: true })).out)).toMatchObject({ ok: true, focus: "Release v1" })
  expect(await run("focus", ["x".repeat(501)])).toEqual({ code: 1, out: "a focus note is at most 500 characters, and this is 501" })
  expect(store.lead()).toMatchObject({ focus: "Release v1" })
  // Never a project or an issue.
  expect(store.projects().map((p) => p.slug).sort()).toEqual(["other", "screen"])
  expect(store.issues().map((i) => i.id)).toEqual(["1", "2", "3"])
})

test("no agent writes the focus note: refused in a pane Rex lists an agent in, an issue's pane, and one that can't be told", async () => {
  const { store, run, watcher } = setup({ lead: {}, focus: "Mine" })
  for (const x of [{ pane: "block:worker" }, { pane: "block:mystery", noPanes: "rex is down" }]) {
    const r = await run("focus", ["theirs"], x)
    expect(r).toMatchObject({ code: 1, out: expect.stringContaining("the focus note is Jacob's: no agent writes it") })
  }
  watcher.see([row("block:other-agent")])
  expect((await run("focus", ["theirs"], { pane: "block:other-agent" })).code).toBe(1)
  expect((await run("focus", ["theirs"], { pane: "block:worker" })).code).toBe(1) // by the issue's label
  expect(store.lead()!.focus).toBe("Mine")
  // Reading is anyone's; a plain shell of Jacob's sets it, with or without Rex.
  expect((await run("focus", [], { pane: "block:worker" })).out).toBe("Mine")
  expect((await run("focus", ["In a shell"], { pane: "block:shell" })).code).toBe(0)
  expect((await run("focus", ["Outside Rex"], { noPanes: "rex is down" })).code).toBe(0)
  expect(store.lead()!.focus).toBe("Outside Rex")
})

test("issue lead asks the runner, not while one runs; --brief prints what it would be told and asks nothing", async () => {
  const { run, queued } = setup()
  expect(await run("lead", ["--brief"])).toEqual({ code: 0, out: "brief with his note" })
  expect(await run("lead", ["--brief", "--focus", "v1"])).toEqual({ code: 0, out: "brief with v1" })
  expect((await run("lead", ["--focus", "v1"])).code).toBe(2)
  expect((await run("lead", ["now", "--brief"])).code).toBe(2) // words are a message to it (DEV-149), which --brief doesn't post
  expect(queued()).toEqual([])
  expect(await run("lead")).toEqual({ code: 0, out: "asked the lead what's next: its answer is posted in its thread" })
  expect(queued()).toEqual([{ kind: "lead" }])
  const busy = setup({ lead: { "lead.block": "block:lead1", "lead.at": iso(Date.now()), "lead.opened": iso(Date.now()) } })
  expect(await busy.run("lead")).toMatchObject({ code: 1, out: expect.stringContaining("already at it") })
  expect(busy.queued()).toEqual([])
})

test("asked, the runner makes its thread, runs the config's lead in the runner's session and cwd, and posts its answer there once", async () => {
  const { store, runner, calls, rex } = setup({ profile: "big" })
  await runner.tick()
  expect(calls.spawn).toEqual([]) // never unasked
  await runner.handle({ kind: "lead" })
  const lead = store.lead()!
  expect(store.root(lead.id).channel).toBe("dev")
  // lead.facts: what its brief was counted from, so the morning knows whether anything changed since (DEV-145).
  expect(Object.keys(store.labels(lead.id)).sort()).toEqual(["kind", "lead.at", "lead.block", "lead.facts", "lead.opened"])
  expect(store.labels(lead.id)["lead.block"]).toBe("block:lead1")
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0]).toMatchObject({ profile: { agent: "claude", model: "opus" }, cwd: "/work", label: "lead", session: RUNNER_SESSION() })
  expect(calls.spawn[0].brief).toStartWith("You're the lead of Jacob's board")
  expect(calls.spawn[0].brief).toContain("DEV-2 Two")
  await expect(runner.handle({ kind: "lead" })).rejects.toThrow("the lead is already at it")
  // Its answer, when its turn ends.
  const at = store.labels(lead.id)["lead.at"]!
  rex.rows = [row("block:worker"), { ...row("block:lead1", "done"), since: iso(Date.parse(at) + 1000) }]
  rex.answers["block:lead1"] = "DEV-2 first: it unblocks the rest."
  await runner.tick()
  await runner.idle()
  await runner.tick()
  await runner.idle()
  const mine = store.posted.filter((p) => p.id === lead.id)
  expect(mine.map((p) => [p.text, p.labels, p.key])).toEqual([["DEV-2 first: it unblocks the rest.", { author: "lead" }, `lead:${lead.id}:${at}`]])
  expect(store.labels(lead.id)["lead.block"]).toBeUndefined()
  expect(store.labels(lead.id)["lead.posted"]).toBe(at)
  expect(calls.closed).toEqual(["block:lead1"])
  expect(store.issues().map((i) => i.status)).toEqual(["progress", "backlog", "backlog"]) // nothing else changed
  expect(runner.lastError).toBeNull()
})

test("with no lead profile the default one runs; a run past its limit is closed with nothing posted", async () => {
  const { store, runner, calls, rex } = setup()
  await runner.handle({ kind: "lead" })
  expect(calls.spawn[0].profile).toEqual({ agent: "claude" })
  const { id } = store.lead()!
  store.relabel(id, { "lead.at": iso(Date.now() - LEAD_LIMIT - MIN) })
  rex.rows = [row("block:worker"), row("block:lead1")]
  await runner.tick()
  await runner.idle()
  expect(calls.closed).toEqual(["block:lead1"])
  expect(store.posted.filter((p) => p.id === id)).toEqual([])
  expect(store.labels(id)["lead.failed"]).toBe("1")
})

// ---- from its pane

test("the lead's pane files suggestions in any project, side by side or one behind another, three open at most", async () => {
  const { store, runner, dir } = setup({ lead: { "lead.block": "block:lead1" } })
  expect(suggesterOf(store, "block:lead1")).toEqual({ by: "lead" })
  expect(suggesterOf(store, "block:worker")).toBeNull()
  let n = 0
  const suggest = async (parts: [string, string | null, string?][], block = "block:lead1") => {
    const id = `s${n++}`
    await runner.handle({ kind: "suggest", block, id, parts: parts.map(([act, issue, value = ""]) => ({ act, issue, value })), why: "Because." } as Extract<Request, { kind: "suggest" }>)
    return takeAnswer(id, dir)
  }
  // As the brief has it: several together, across projects; and one behind another, started when that lands.
  expect(await suggest([["move", "DEV-2", "todo"], ["move", "DEV-3", "todo"]])).toMatchObject({ ok: true })
  expect(await suggest([["needs", "DEV-2", "+DEV-1"], ["move", "DEV-2", "todo"]])).toMatchObject({ ok: true })
  expect(await suggest([["cancel", "DEV-3"]])).toMatchObject({ ok: true })
  expect(store.suggestions().map((s) => s.by)).toEqual(["lead", "lead", "lead"])
  expect(await suggest([["assign", "DEV-3", "big"]])).toMatchObject({ ok: false, error: expect.stringContaining("3") })
  expect(await suggest([["assign", "DEV-3", "big"]], "block:worker")).toMatchObject({ ok: false, error: expect.stringContaining("this pane is neither") })
})

test("from the lead's pane Jacob's writing commands are refused, the focus note and the lead's own run among them; reading ones run", () => {
  const lead = { by: "lead" as const }
  for (const [cmd, ...args] of [["move", "DEV-1", "todo"], ["new", "x"], ["focus", "theirs"], ["lead"], ["reply", "DEV-1", "x"], ["accept", "DEV-1"]] as [JacobCommand, ...string[]][])
    expect(refusedInPane(cmd, args, lead)).toStartWith(`you're the lead: \`issue ${cmd}\` is Jacob's`)
  for (const [cmd, ...args] of [["show", "DEV-1"], ["list"], ["next"], ["suggestions"], ["focus"], ["lead", "--brief"], ["milestone", "list"]] as [JacobCommand, ...string[]][]) expect(refusedInPane(cmd, args, lead)).toBeNull()
})

test("a focus note that starts with -- is a note to the guards too, not an option: refused from an agent's pane, Jacob's to set (review 1)", async () => {
  for (const args of [["--ship the laptop"], ["--ship the laptop", "--json"], ["--", "laptop"], ["--Laptop"]]) {
    expect(refusedInPane("focus", args, { by: "lead" })).toStartWith("you're the lead: `issue focus` is Jacob's")
    expect(refusedInPane("focus", args, { by: "keeper", project: "screen" })).toStartWith("you're screen's keeper")
    expect(needsPanes("focus", args)).toBe(true) // so Rex is asked whose pane it is
  }
  expect(refusedInPane("lead", ["--focus", "--brief"], { by: "lead" })).not.toBeNull() // --brief is the note here
  expect([refusedInPane("focus", ["--json"], { by: "lead" }), needsPanes("focus", ["--json"])]).toEqual([null, false])
  const { store, run } = setup()
  expect((await run("focus", ["--ship the laptop"])).code).toBe(0)
  expect(store.lead()!.focus).toBe("--ship the laptop")
})
