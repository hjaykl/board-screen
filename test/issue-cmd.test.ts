// Jacob's side of `issue` (src/issue-cmd.ts, DEV-334): each command over the fake board, through the
// same Actions the screen's keys call, with the Watcher's view of the panes given by see(). What it
// leaves the runner is read from the queue; the move to Done is followed through a runner's look, since
// the point of the command is that a shell's Done is the screen's (its task completes).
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
  asStatus,
  parseNeeds,
  parseOptions,
} from "../src/issue-args"
import {
  isJacobCommand,
  jacob,
  type JacobCommand,
  needsPanes,
} from "../src/issue-cmd"
import { pending } from "../src/requests"
import { Runner } from "../src/runner"
import { Watcher } from "../src/watch"
import {
  parsePart,
  suggestionLabels,
} from "../src/suggestions"
import {
  DEV,
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

const temp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`))
const CONFIG = { teams: [DEV], profiles: { claude: { agent: "claude" as const }, opus: { agent: "claude" as const, model: "opus" } }, defaultProfile: "claude", repos: {}, cwd: "/nowhere" }
const row = (block_id: string, state = "idle"): AgentRow => ({ block_id, session_id: "s", state, agent: "claude" })

/** A board in project "screen": DEV-10 (Todo, older), DEV-11 (Todo, waiting on DEV-10), DEV-12
 *  (In Progress, claude in block:a, with a thread), DEV-13 (In Review, Jacob's), DEV-14 (Done),
 *  DEV-15 (a sub-issue of DEV-12), DEV-16 (Backlog, project "other"). `panes`: what Rex lists. */
function world(o: { panes?: AgentRow[] | string } = {}) {
  const dir = temp("issue-cmd")
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore(
    [
      project("1", "screen"),
      task("10", { status: "todo", project: "screen" }, { text: "First", createdAt: "2026-12-14T09:00:00.000Z" }),
      task("11", { status: "todo", project: "screen", agent: "claude" }, { text: "Second", task: { needs: ["10"] } }),
      task("12", { status: "progress", project: "screen", agent: "claude", "rex.block": "block:a", repo: "app", resume: '["claude","--resume","x"]' }, { text: "Working\nIts details." }),
      message("30", "12", "How's it going?"),
      task("13", { status: "review", review: "you", project: "screen", waiting: "you" }, { text: "Reviewed" }),
      task("14", { status: "done", project: "screen" }, { text: "Finished", task: { state: "completed" } }),
      task("15", { status: "todo", parent: "12" }, { text: "Part of it" }),
      task("16", { status: "backlog", project: "other" }, { text: "Later" }),
    ],
    { nextId: 100 },
  )
  const watcher = new Watcher(store)
  const panes = o.panes ?? [row("block:a")]
  if (typeof panes !== "string") watcher.see(panes)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const actions = new Actions(store, eyes)
  const run = (cmd: JacobCommand, args: string[] = [], x: { json?: boolean; stdin?: string } = {}) =>
    jacob(cmd, args, { store, actions, eyes, config: CONFIG, said, noPanes: typeof panes === "string" ? panes : null, json: !!x.json, stdin: async () => x.stdin ?? "" })
  const queued = () => pending(dir).map((q) => q.req)
  return { dir, store, run, queued, said }
}

test("its options: words, values (given twice, joined), flags; keys to add and take off; status names", () => {
  expect(parseOptions(["DEV-3", "--status", "todo", "--status=review", "--yes"], ["status"], ["yes"])).toEqual({ words: ["DEV-3"], opts: { status: "todo,review" }, on: new Set(["yes"]) })
  expect(parseOptions(["--nope"], [])).toBe("no option --nope")
  expect(parseOptions(["--status"], ["status"])).toBe("--status needs a value")
  expect(parseOptions(["--yes=1"], [], ["yes"])).toBe("--yes takes no value")
  expect(parseNeeds(["+DEV-1", "-dev-2", "#3,4"])).toEqual({ add: ["DEV-1", "3", "4"], remove: ["DEV-2"] })
  expect(parseNeeds(["DEV"])).toContain("not DEV")
  expect(parseNeeds([])).toContain("what to add")
  expect([asStatus("In Progress"), asStatus("in-review"), asStatus("Done"), asStatus("cancelled"), asStatus("soon")] as (string | null)[]).toEqual(["progress", "review", "done", "canceled", null])
})

test("list: open issues one a line, by status, project (a sub-issue's parent's) or what waits for Jacob; --json too", async () => {
  const { run } = world()
  const open = await run("list")
  expect(open.code).toBe(0)
  expect(open.out.split("\n").map((l) => l.split(/\s+/)[0])).toEqual(["DEV-10", "DEV-11", "DEV-12", "DEV-13", "DEV-15", "DEV-16"])
  expect(open.out).toContain("DEV-11  todo      claude  screen  Second  ⊘ DEV-10")
  expect((await run("list", ["--status", "todo", "--project", "screen"])).out.split("\n").map((l) => l.split(" ")[0])).toEqual(["DEV-10", "DEV-11", "DEV-15"])
  expect((await run("list", ["--status", "done"])).out).toStartWith("DEV-14")
  expect((await run("list", ["--all"])).out.split("\n")).toHaveLength(7)
  expect((await run("list", ["--waiting"])).out).toBe("DEV-13  review  -  screen  Reviewed  ← your review")
  expect(await run("list", ["what"])).toMatchObject({ code: 2 })
  const json = JSON.parse((await run("list", ["--status", "todo"], { json: true })).out)
  expect(json.issues[1]).toMatchObject({ key: "DEV-11", status: "todo", agent: "claude", needs: ["DEV-10"], waitsOn: ["DEV-10"] })
  expect(await run("list", ["--status", "soon"])).toMatchObject({ code: 2, out: expect.stringContaining("not soon") })
})

test("list --waiting is Home's Needs you: a Done issue's unread answer, a refused clear-up, a question in a tab; unsure without the panes", async () => {
  const w = world({ panes: [row("block:a", "blocked")] })
  w.store.relabel("12", { turn: "2026-12-14T11:00:00.000Z" })
  w.store.put(task("19", { status: "done", back: "yes", waiting: "you", "waiting.at": "2026-12-14T12:00:00.000Z" }, { text: "Answered", task: { state: "completed" } }))
  w.store.put(task("20", { status: "done", leftover: "its worktree has changes", "leftover.at": "2026-12-14T13:00:00.000Z" }, { text: "Left over", task: { state: "completed" } }))
  const out = (await w.run("list", ["--waiting"])).out.split("\n")
  expect(out.map((l) => l.split(" ")[0]).sort()).toEqual(["DEV-12", "DEV-13", "DEV-19", "DEV-20"])
  expect(out.find((l) => l.startsWith("DEV-12"))).toContain("← a question in its tab")
  expect(out.find((l) => l.startsWith("DEV-19"))).toContain("← its answer, unread")
  expect(out.find((l) => l.startsWith("DEV-20"))).toContain("← not cleared up")
  const blind = world({ panes: "rex: no server" })
  expect((await blind.run("list", ["--waiting"])).out).toEndWith("(couldn't check for questions in agents' tabs (rex: no server))")
})

test("list --waiting has the to-dos of Jacob's an issue waits on, as Home's Needs you does (DEV-160)", async () => {
  const w = world()
  w.store.put(task("40", { kind: "todo", assignee: "jacob" }, { text: "Ask Sam for the key" }), task("41", { status: "progress", project: "screen" }, { text: "Waits on Sam", task: { needs: ["40"] } }), task("42", { status: "backlog", project: "screen" }, { text: "Later too", task: { needs: ["40"] } }))
  const out = (await w.run("list", ["--waiting"])).out.split("\n")
  expect(out.find((l) => l.startsWith("DEV-41"))).toContain("← your to-do DEV-40: Ask Sam for the key")
  expect(out.some((l) => l.startsWith("DEV-42"))).toBe(false) // Backlog waits on nobody yet
  const json = JSON.parse((await w.run("list", ["--waiting"], { json: true })).out)
  expect(json.issues.at(-1)).toMatchObject({ key: "DEV-41", waiting: "todo", todo: { key: "DEV-40", title: "Ask Sam for the key", for: ["DEV-41"] } })
  expect((await w.run("list", ["--waiting", "--project", "other"])).out).toBe("nothing waits for you")
})

test("list --waiting has a suggestion to drop a canceled need, as Home's Needs you does (DEV-1095)", async () => {
  const w = world()
  w.store.put(
    task("40", { status: "canceled", project: "screen" }, { text: "The old plan", task: { state: "canceled" } }),
    task("41", { status: "todo", project: "screen", agent: "claude" }, { text: "Waits for good", task: { needs: ["40"] } }),
    task("50", suggestionLabels([parsePart("needs 41 -40")], { by: "runner", project: "screen", together: false }) as Labels, { text: "Stop DEV-41 waiting on DEV-40\n\nDEV-40 is canceled." }),
  )
  const out = (await w.run("list", ["--waiting"])).out.split("\n")
  expect(out.find((l) => l.startsWith("DEV-41"))).toContain("← waits on canceled DEV-40: issue accept DEV-50 drops it")
  const json = JSON.parse((await w.run("list", ["--waiting"], { json: true })).out)
  expect(json.issues.find((i: { key: string }) => i.key === "DEV-41")).toMatchObject({ waiting: "suggestion", suggestion: { key: "DEV-50", line: "Stop DEV-41 waiting on DEV-40" } })
})

test("next: Todo with nothing open it waits on and no agent yet, oldest first, saying which aren't assigned", async () => {
  const { run, store } = world()
  expect((await run("next")).out).toBe(["DEV-10  todo  -  screen  First  unassigned", "DEV-15  todo  -  -       Part of it  unassigned"].join("\n"))
  await store.completeTask("10")
  expect((await run("next")).out.split("\n").map((l) => l.split(" ")[0])).toEqual(["DEV-11", "DEV-15"])
  // DEV-162's `todo "…"` would make a to-do: not a word `next` takes, nor a command of its own yet.
  expect(await run("next", ["ask", "X"])).toMatchObject({ code: 2, out: expect.stringContaining("next takes options only") })
  expect(isJacobCommand("todo")).toBe(false)
})

test("show: where it is, what it waits on and blocks, its sub-issues and labels, then the thread", async () => {
  const { run } = world()
  const shown = await run("show", ["dev-12"])
  expect(shown.out.split("\n\n").slice(0, 3)).toEqual([
    "# DEV-12: Working",
    ["Status: progress · project screen · agent claude · repo app", "Sub-issues: DEV-15 (todo)", 'Labels: status=progress project=screen agent=claude rex.block=block:a repo=app resume=["claude","--resume","x"]'].join("\n"),
    "Its details.",
  ])
  expect(shown.out).toContain("## jacob · 2026-12-14 10:00 UTC · #30\n\nHow's it going?")
  expect((await run("show", ["DEV-11"])).out).toContain("Waits on: DEV-10 (todo)")
  expect((await run("show", ["DEV-10"])).out).toContain("Blocks: DEV-11 (todo)")
  expect(JSON.parse((await run("show", ["DEV-12"], { json: true })).out)).toMatchObject({ ok: true, issue: { key: "DEV-12", body: "Its details.", labels: { "rex.block": "block:a" } }, thread: [{ id: "30", text: "How's it going?" }] })
  expect(await run("show", ["DEV-404"])).toEqual({ code: 1, out: "no issue DEV-404 on the board" })
})

test("new: Jacob's, in Backlog unless --status todo, in a project the board has, a sub-issue as C makes one, waiting on its needs", async () => {
  const { run, store } = world()
  expect(await run("new", ["A", "plan", "--body", "-", "--project", "screen", "--needs", "DEV-10,DEV-13"], { stdin: "Why.\n" })).toEqual({ code: 0, out: "made DEV-100: A plan (Backlog, project screen, waits on DEV-10 and DEV-13)" })
  expect(store.created.at(-1)).toMatchObject({ text: "A plan\n\nWhy.", labels: { status: "backlog", project: "screen" }, needs: ["10", "13"] })
  expect((await run("new", ["Go", "--status", "todo"])).out).toBe("made DEV-101: Go (Todo)")
  // C's sub-issue: its parent's team and repo, its project through the parent.
  expect((await run("new", ["Piece", "--parent", "DEV-12", "--status", "todo"])).out).toBe("made DEV-102: Piece (Todo, a sub-issue of DEV-12)")
  expect(store.created.at(-1)?.labels).toEqual({ status: "todo", parent: "12", repo: "app" })
  expect(await run("new", ["X", "--project", "scren"])).toEqual({ code: 1, out: "no project scren on the board: it has other and screen" })
  expect(await run("new", ["X", "--parent", "DEV-14"])).toEqual({ code: 1, out: "not created: DEV-14 is done: more work is a follow-up issue, not a sub-issue" })
  expect(await run("new", ["X", "--status", "progress"])).toMatchObject({ code: 2 })
  expect(await run("new", ["X", "--repo", "nope"])).toEqual({ code: 1, out: "the config has no repo `nope`: it names none" })
  expect(store.created).toHaveLength(3)
})

test("edit: its title and description, and its project and parent (none takes one off); a parent under it is refused", async () => {
  const { run, store } = world()
  expect(await run("edit", ["DEV-10", "--title", "Renamed", "--project", "none"])).toEqual({ code: 0, out: 'DEV-10: titled "Renamed", no project' })
  expect(store.issue("10")).toMatchObject({ title: "Renamed", project: null })
  expect((await run("edit", ["DEV-12", "--body", "-"], { stdin: "New details.\n" })).out).toBe("DEV-12: its description changed")
  expect(store.issue("12")).toMatchObject({ title: "Working", body: "New details." })
  expect((await run("edit", ["DEV-16", "--parent", "DEV-12"])).out).toBe("DEV-16: parent DEV-12")
  expect(await run("edit", ["DEV-12", "--parent", "DEV-15"])).toEqual({ code: 1, out: "DEV-15 can't be DEV-12's parent: it is under it" })
  // A finished parent's branch is kept and a sub-issue lands there: refused, as C refuses it.
  expect(await run("edit", ["DEV-10", "--parent", "DEV-14"])).toEqual({ code: 1, out: "DEV-14 is done: more work is a follow-up issue, not a sub-issue" })
  await run("cancel", ["DEV-16"])
  expect(await run("edit", ["DEV-10", "--parent", "DEV-16"])).toEqual({ code: 1, out: "DEV-16 is canceled: more work is a follow-up issue, not a sub-issue" })
  expect(store.issue("10").parent).toBeNull()
  expect(await run("edit", ["DEV-12"])).toMatchObject({ code: 1, out: expect.stringContaining("nothing to change") })
})

test("move to Done is the screen's: it asks while the issue waits, --yes drops the need, and the runner completes its task so what waited on it is ready", async () => {
  const { run, store, dir } = world()
  store.relabel("11", { status: "review" })
  const asked = await run("move", ["DEV-11", "done"])
  expect(asked).toEqual({ code: 1, out: "DEV-11 still waits on DEV-10: Done anyway? (--yes moves it all the same, dropping what it waits on)" })
  expect(store.labels("11").status).toBe("review")
  // DEV-10 waits on nothing: Done straight away; then a runner's look completes its task.
  store.put(task("17", { status: "todo" }, { task: { needs: ["10"] } }))
  expect(await run("move", ["DEV-10", "done"])).toEqual({ code: 0, out: "moved DEV-10 to Done; the runner completes its task and clears up after its agent" })
  const runner = new Runner(store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir }, dir, temp("issue-cmd-worktrees"), { listAgents: async () => [] })
  await runner.look([])
  expect(store.completed).toContain("10")
  expect(store.taskState("17")).toBe("ready")
  store.put(task("18", { status: "review" }, { task: { needs: ["13"] } }))
  expect((await run("move", ["DEV-18", "done", "--yes"])).out).toStartWith("moved DEV-18 to Done")
  expect(store.posted.at(-1)).toMatchObject({ id: "18", text: expect.stringContaining("Moved to Done while it still waited on DEV-13") })
  expect(store.issue("18").needs).toEqual([])
})

test("move elsewhere: a start note into Todo, a parent its sub-issues decide, Done never reopens, and not blind to the panes", async () => {
  const { run, store, queued } = world()
  expect((await run("move", ["DEV-16", "todo"])).out).toBe("moved DEV-16 to Todo\n→ Todo: DEV-16 starts once it's assigned (A)")
  expect(store.labels("16").status).toBe("todo")
  expect(await run("move", ["DEV-12", "done"])).toEqual({ code: 1, out: "DEV-12 has open sub-issues: it's done when they are" })
  expect(await run("move", ["DEV-14", "review"])).toEqual({ code: 1, out: "DEV-14 is done, and a done issue can't reopen: make a follow-up issue" })
  expect(await run("move", ["DEV-13", "review"])).toEqual({ code: 0, out: "DEV-13 is already in In Review" })
  expect(await run("move", ["DEV-13", "canceled"])).toMatchObject({ code: 2, out: expect.stringContaining("issue cancel DEV-13") })
  expect(queued()).toEqual([])
  const blind = world({ panes: "rex: no server" })
  expect(await blind.run("move", ["DEV-10", "progress"])).toEqual({ code: 1, out: "DEV-10 didn't move: couldn't tell whether DEV-10's agent runs (rex: no server)" })
  expect(blind.store.labelled).toEqual([])
})

test("needs: adds and takes off by key, as B does; a cycle and a done issue are refused", async () => {
  const { run, store } = world()
  expect(await run("needs", ["DEV-13", "+DEV-10", "DEV-16"])).toEqual({ code: 0, out: "DEV-13 waits on DEV-10 and DEV-16" })
  expect(store.issue("13").needs).toEqual(["10", "16"])
  expect(await run("needs", ["DEV-13", "-DEV-10"])).toEqual({ code: 0, out: "DEV-13 no longer waits on DEV-10" })
  expect(await run("needs", ["DEV-10", "+DEV-11"])).toEqual({ code: 1, out: "DEV-10 can't wait on DEV-11: that would make it wait on itself (a cycle)" })
  expect(await run("needs", ["DEV-14", "+DEV-10"])).toEqual({ code: 1, out: "DEV-14 is done: what it waits on can't change" })
  expect(await run("needs", ["DEV-13", "+DEV-404"])).toEqual({ code: 1, out: "no issue DEV-404 on the board" })
  expect(await run("needs", ["DEV-13", "-DEV-11"])).toEqual({ code: 1, out: "DEV-13 doesn't wait on DEV-11" })
  await run("cancel", ["DEV-10"])
  expect(await run("needs", ["DEV-13", "+DEV-10"])).toEqual({ code: 1, out: "DEV-13 can't wait on DEV-10: it's canceled, so it would never complete" })
  expect(await run("new", ["X", "--needs", "DEV-10"])).toEqual({ code: 1, out: "not created: DEV-10 is canceled, so it would never complete" })
  expect([needsPanes("list", ["--waiting"]), needsPanes("list", []), needsPanes("reply", [])]).toEqual([true, false, true])
})

test("cancel: its task is canceled, what waits on it is named, and a finished one is refused", async () => {
  const { run, store } = world()
  expect(await run("cancel", ["DEV-10", "--reason", "not needed"])).toEqual({ code: 0, out: "canceled DEV-10; DEV-11 still waits on it" })
  expect(store.issue("10").status).toBe("canceled")
  expect(store.board.wrote("cancel")).toEqual([{ id: "10", reason: "not needed" }])
  expect(await run("cancel", ["DEV-10"])).toEqual({ code: 1, out: "DEV-10 is canceled: there's nothing to cancel" })
  expect(await run("cancel", ["DEV-14"])).toEqual({ code: 1, out: "DEV-14 is done: there's nothing to cancel" })
  // Its open sub-issues would still start, and land on its kept branch: refused, as Done refuses it.
  expect(await run("cancel", ["DEV-12"])).toEqual({ code: 1, out: "DEV-12 has open sub-issues (DEV-15): cancel or finish them first" })
  expect(store.issue("12").status).toBe("progress")
  expect((await run("cancel", ["DEV-15"])).out).toBe("canceled DEV-15")
  expect((await run("cancel", ["DEV-12"])).out).toBe("canceled DEV-12")
})

test("answer is enter on a question about Linear: yes does what it asks, no only clears it; a yes to Done asks what a move there asks (DEV-14909)", async () => {
  const { run, store } = world()
  const ask = (kind: string) => ({ linear: "ENG-1", "linear.ask": kind, "linear.ask.at": "2026-12-15T09:00:00.000Z" })
  store.put(task("40", { status: "progress", ...ask("canceled") }))
  store.put(task("41", { status: "review", ...ask("reassigned") }))
  store.put(task("42", { status: "review", ...ask("done") }, { task: { needs: ["10"] } }))
  // Without yes or no it says the question; an issue with none is refused.
  expect(await run("answer", ["DEV-40"])).toMatchObject({ code: 2, out: expect.stringMatching(/^ENG-1 was canceled in Linear: cancel DEV-40\? Answer yes or no: issue answer DEV-40 yes\|no\n/) })
  expect(await run("answer", ["DEV-10", "yes"])).toEqual({ code: 1, out: "DEV-10 has no question about Linear" })
  expect(await run("answer", ["DEV-40", "yes"])).toEqual({ code: 0, out: 'answered "ENG-1 was canceled in Linear: cancel DEV-40?" yes: canceled DEV-40' })
  expect(store.board.wrote("cancel")).toEqual([{ id: "40", reason: "canceled in Linear (ENG-1)" }])
  expect(store.issue("40").linearAsk).toBeNull()
  expect(await run("answer", ["DEV-41", "no"])).toEqual({ code: 0, out: 'answered "ENG-1 is someone else\'s in Linear now: carry on with DEV-41?" no: DEV-41 stays as it is' })
  expect(store.issue("41").linearAsk).toBeNull()
  expect(store.labels("41").status).toBe("review")
  // Into Done while it waits on DEV-10: asked, and the question stays until --yes.
  expect(await run("answer", ["DEV-42", "yes"])).toEqual({ code: 1, out: "DEV-42 still waits on DEV-10: Done anyway? (--yes moves it all the same, dropping what it waits on)" })
  expect(store.issue("42").linearAsk?.kind).toBe("done")
  expect(store.labels("42").status).toBe("review")
  expect(await run("answer", ["DEV-42", "yes", "--yes"])).toEqual({ code: 0, out: 'answered "ENG-1 is done in Linear: Done here?" yes: DEV-42 is Done' })
  expect(store.labels("42").status).toBe("done")
  expect(store.issue("42").needs).toEqual([])
  expect(store.issue("42").linearAsk).toBeNull()
  // A yes to Done is a move: not made blind to the panes.
  const blind = world({ panes: "rex: no server" })
  blind.store.put(task("42", { status: "review", ...ask("done") }))
  expect(await blind.run("answer", ["DEV-42", "yes"])).toEqual({ code: 1, out: "DEV-42 isn't Done: the question stays: couldn't tell whether DEV-42's agent runs (rex: no server)" })
  expect(blind.store.labels("42")["linear.ask"]).toBe("done")
  expect(needsPanes("answer", [])).toBe(true)
})

test("answer's yes to Done asks about a repo the config doesn't have, as move does, and says what Actions said (DEV-14909 review 1)", async () => {
  const { run, store } = world()
  const ask = { linear: "ENG-1", "linear.ask": "done", "linear.ask.at": "2026-12-15T09:00:00.000Z" }
  store.put(task("43", { status: "review", repo: "typo", branch: "issue-43", ...ask }))
  const moved = await run("move", ["DEV-43", "done"])
  const answered = await run("answer", ["DEV-43", "yes"])
  expect(moved.code).toBe(1)
  expect(answered).toEqual({ code: 1, out: moved.out })
  expect(answered.out).toContain("the config has no repo `typo`")
  expect(store.labels("43").status).toBe("review")
  expect(store.issue("43").linearAsk?.kind).toBe("done")
  // A dropped need its thread couldn't note: said, not lost behind the success.
  store.put(task("44", { status: "review", ...ask }, { task: { needs: ["10"] } }))
  store.board.refuse("reply", "board down")
  expect(await run("answer", ["DEV-44", "yes", "--yes"])).toEqual({ code: 0, out: 'answered "ENG-1 is done in Linear: Done here?" yes: DEV-44 is Done (couldn\'t note in DEV-44\'s thread what was dropped: board down)' })
})

test("reply is writing in its thread: posted as Jacob, then sent to its running agent; --changes sends a review back", async () => {
  const { run, store, queued } = world()
  expect(await run("reply", ["DEV-12", "Carry", "on."])).toEqual({ code: 0, out: "posted to DEV-12's thread and sent to claude" })
  expect(store.posted.at(-1)).toMatchObject({ id: "12", text: "Carry on." })
  expect(queued()).toEqual([{ kind: "send", issue: "12", text: "Carry on.", upto: "100" }])
  expect((await run("reply", ["DEV-13", "Fix", "the", "test.", "--changes"])).out).toBe("posted to DEV-13's thread; it's back In Progress")
  expect(store.posted.at(-1)).toMatchObject({ id: "13", labels: { kind: "changes" } })
  expect(store.labels("13").status).toBe("progress")
  expect(await run("reply", ["DEV-10", "x", "--changes"])).toMatchObject({ code: 1, out: expect.stringContaining("isn't in your review") })
})

test("reply sends the agent what the screen sends: what its @mentions name, and a leading / said to be Jacob's", async () => {
  const { run, store, queued } = world()
  await run("reply", ["DEV-12", "like", "@DEV-16", "did"])
  await run("reply", ["DEV-12", "/tmp", "is", "full"])
  expect(queued().map((q) => (q as { text: string }).text)).toEqual(['like @DEV-16 did\n\n(@DEV-16 is the issue "Later", backlog)', "Jacob writes:\n\n/tmp is full"])
  expect(store.posted.map((p) => p.text)).toEqual(["like @DEV-16 did", "/tmp is full"]) // the board keeps his words
})

test("reply to an agent whose tab closed says how to bring it back; with no listing of the panes nothing is posted", async () => {
  const closed = world({ panes: [] })
  expect(await closed.run("reply", ["DEV-12", "Still", "there?"])).toEqual({ code: 0, out: "posted to DEV-12's thread, but claude's tab is closed: `issue resurrect DEV-12` resumes its conversation, told this; `issue assign DEV-12` starts a new one" })
  expect(closed.queued()).toEqual([])
  const blind = world({ panes: "rex: no server" })
  expect(await blind.run("reply", ["DEV-12", "Hello"])).toEqual({ code: 1, out: "nothing was posted: couldn't tell whether DEV-12's agent runs (rex: no server)" })
  expect(blind.store.posted).toEqual([])
})

test("send types into its agent's pane through the queue, never on the board; with no agent running it says so", async () => {
  const { run, store, queued, said } = world()
  expect(await run("send", ["DEV-12", "/model", "opus"])).toEqual({ code: 0, out: "sent to DEV-12's claude: /model opus" })
  expect(queued()).toEqual([{ kind: "command", issue: "12", text: "/model opus" }])
  expect(store.posted).toEqual([])
  expect(await run("send", ["DEV-13", "/compact"])).toEqual({ code: 1, out: "DEV-13 has no running agent for /compact" })
  // Words aren't a command: unchecked and with no turn, they'd be "sent" whether or not they arrived.
  const words = await run("send", ["DEV-12", "carry", "on"])
  expect(words).toMatchObject({ code: 2, out: expect.stringContaining('issue reply DEV-12 "…"') })
  expect(queued()).toHaveLength(1)
  expect(said).toEqual(["DEV-13 has no running agent for /compact"])
})

test("assign: the profile it names, else the default; in Todo the runner starts it once nothing blocks it", async () => {
  const { run, store, queued } = world()
  expect(await run("assign", ["DEV-10", "--profile", "opus"])).toEqual({ code: 0, out: "opus starts now" })
  expect(store.labels("10").agent).toBe("opus")
  expect((await run("assign", ["DEV-16"])).out).toContain("claude")
  expect(store.labels("16").agent).toBe("claude")
  expect(await run("assign", ["DEV-10", "--profile", "gpt"])).toEqual({ code: 1, out: "no profile gpt: the config has claude and opus" })
  expect(queued()).toEqual([])
})

test("assign's answer counts reviewers, and reviews waiting for room, against the limit (DEV-13287)", async () => {
  const { run, store } = world()
  // DEV-12's worker, and a reviewer on DEV-13: two of screen's three
  store.relabel("13", { review: "agent", "review.block": "block:r", waiting: undefined })
  expect((await run("assign", ["DEV-10"])).out).toBe("claude starts now")
  // a review waiting for room goes first: it takes the third
  store.put(task("17", { status: "review", review: "agent", "review.due": "2026-12-15T10:00:00.000Z", project: "screen" }, { text: "Waits" }))
  expect((await run("assign", ["DEV-10"])).out).toBe("claude starts when one of screen's 3 agents finishes")
})

test("resurrect: queued for the runner when its tab closed, nothing when it runs (never moving Jacob's screen to it)", async () => {
  const running = world()
  expect(await running.run("resurrect", ["DEV-12"])).toEqual({ code: 0, out: "DEV-12's claude is running already" })
  expect(running.queued()).toEqual([])
  const closed = world({ panes: [] })
  expect(await closed.run("resurrect", ["DEV-12"])).toEqual({ code: 0, out: "resurrecting DEV-12's claude" })
  expect(closed.queued()).toEqual([{ kind: "resurrect", issue: "12", repo: "/nowhere" }])
  expect(await closed.run("resurrect", ["DEV-13"])).toEqual({ code: 1, out: "DEV-13's agent has no conversation to resume: A re-assigns it" })
})

test("pr: parked issues' pull requests queued for the runner, several at once, as O does (DEV-17906); one that isn't parked is said", async () => {
  const w = world()
  w.store.relabel("13", { review: undefined, waiting: undefined, parked: "2026-12-16T09:00:00Z" })
  w.store.relabel("10", { status: "review", parked: "2026-12-16T10:00:00Z" })
  expect(await w.run("pr", ["DEV-13", "DEV-10", "DEV-12"])).toEqual({ code: 0, out: "opening the pull request of DEV-13 and DEV-10: its agent writes the description, then it's rebased onto the latest main, tested and checked first; DEV-12 isn't parked: only parked work waits for O to open its pull request" })
  expect(w.queued()).toEqual([
    { kind: "openPr", issue: "13", repo: "/nowhere" },
    { kind: "openPr", issue: "10", repo: "/nowhere" },
  ])
  const none = world()
  expect(await none.run("pr", ["DEV-12"])).toEqual({ code: 1, out: "DEV-12 isn't parked: only parked work waits for O to open its pull request" })
  expect((await none.run("pr", [])).code).toBe(2)
})

test("keeper: the project's update asked of the runner, as u asks it (DEV-100); refused for a project that isn't there", async () => {
  const w = world()
  expect(await w.run("keeper", ["screen"])).toEqual({ code: 0, out: "asked the keeper for screen's update: it's posted in the project's thread" })
  expect(w.queued()).toEqual([{ kind: "keeper", issue: "1", project: "screen" }])
  expect(await w.run("keeper", ["nope"])).toEqual({ code: 1, out: "no project nope on the board" })
  expect((await w.run("keeper", [])).code).toBe(2)
  expect(w.queued()).toHaveLength(1)
  expect(w.store.labelled).toEqual([]) // only the runner writes: the keeper's labels, its reply
})

test("--json says the same as a result: ok and its text, or the error", async () => {
  const { run } = world()
  expect(JSON.parse((await run("needs", ["DEV-13", "+DEV-10"], { json: true })).out)).toEqual({ ok: true, text: "DEV-13 waits on DEV-10" })
  const r = await run("move", ["DEV-11", "done"], { json: true })
  expect(r.code).toBe(1)
  expect(JSON.parse(r.out)).toEqual({ ok: false, error: expect.stringContaining("Done anyway?"), question: "DEV-11 still waits on DEV-10: Done anyway?" })
})

// ---- milestones (DEV-13974)

test("milestone new: a reply in the project's thread, its slug from the name, last unless --after says", async () => {
  const { store, run } = world()
  const made = await run("milestone", ["new", "screen", "Work", "laptop", "--done-when", "the PR flow runs there", "--target", "2026-12-20"])
  expect(made).toEqual({ out: "made the milestone Work laptop (work-laptop) in screen, aiming for 2026-12-20", code: 0 })
  expect(store.posted.at(-1)).toMatchObject({ id: "1", text: "Work laptop\nDone when: the PR flow runs there", labels: { kind: "milestone", milestone: "work-laptop", order: "1", target: "2026-12-20" } })
  await run("milestone", ["new", "screen", "Release"])
  // First: the others move down one.
  const first = await run("milestone", ["new", "screen", "Setup", "--after", "first"], { json: true })
  expect(JSON.parse(first.out)).toMatchObject({ ok: true, milestone: { slug: "setup", order: 1 } })
  expect((await run("milestone", ["list", "--project", "screen"])).out).toBe(
    ["screen", "  ◆ Setup · 0/0  (setup, current)", "  ◇ Work laptop · 0/0  (work-laptop, target 2026-12-20)", "      done when: the PR flow runs there", "  ◇ Release · 0/0  (release)"].join("\n"),
  )
  // The same name again gets a slug of its own; no such project, a bad date, an unknown --after: refused.
  expect((await run("milestone", ["new", "screen", "Release"])).out).toContain("(release-2)")
  expect(await run("milestone", ["new", "nope", "X"])).toMatchObject({ code: 1, out: expect.stringContaining("no project nope") })
  expect(await run("milestone", ["new", "screen", "X", "--target", "friday"])).toMatchObject({ code: 1, out: "a target is a date like 2026-12-20, not friday" })
  expect(await run("milestone", ["new", "screen", "X", "--after", "zzz"])).toMatchObject({ code: 1, out: expect.stringContaining("no milestone zzz to go after") })
  expect((await run("milestone", ["new", "screen"])).code).toBe(2)
  expect((await run("milestone", ["nope"])).code).toBe(2)
})

test("milestone set, new --milestone and list --milestone: an issue in one of its project's milestones; progress counts it", async () => {
  const { store, run } = world()
  await run("milestone", ["new", "screen", "Work laptop"])
  await run("milestone", ["new", "screen", "Release"])
  expect(await run("milestone", ["set", "DEV-10", "work-laptop"])).toEqual({ out: "DEV-10 is in Work laptop", code: 0 })
  expect(store.labels("10")).toMatchObject({ milestone: "work-laptop" })
  expect(await run("milestone", ["set", "DEV-14", "work-laptop"])).toEqual({ out: "DEV-14 is in Work laptop", code: 0 })
  // A sub-issue's project is its parent's.
  expect((await run("milestone", ["set", "DEV-15", "release"])).out).toBe("DEV-15 is in Release")
  // Not a milestone of its project, or no project: refused, with what there is.
  expect(await run("milestone", ["set", "DEV-16", "release"])).toMatchObject({ code: 1, out: 'other has no milestones yet (issue milestone new other "name")' })
  expect(await run("milestone", ["set", "DEV-10", "typo"])).toMatchObject({ code: 1, out: "screen has no milestone typo: it has work-laptop and release" })
  const made = await run("new", ["Laptop", "setup", "--project", "screen", "--milestone", "work-laptop"])
  expect(made.out).toContain("(Backlog, project screen, milestone work-laptop)")
  expect(await run("new", ["X", "--milestone", "work-laptop"])).toMatchObject({ code: 1, out: expect.stringContaining("needs --project") })
  expect(await run("new", ["X", "--project", "screen", "--milestone", "typo"])).toMatchObject({ code: 1, out: expect.stringContaining("screen has no milestone typo") })
  const list = await run("list", ["--milestone", "work-laptop", "--all"])
  expect(list.out.split("\n").map((l) => l.split(/\s+/)[0])).toEqual(["DEV-10", "DEV-14", "DEV-102"])
  expect((await run("list", ["--milestone", "none"])).out.split("\n").map((l) => l.split(/\s+/)[0])).toEqual(["DEV-11", "DEV-12", "DEV-13", "DEV-16"])
  expect(await run("list", ["--milestone", "zzz"])).toMatchObject({ code: 1 })
  // Progress: DEV-14 done of DEV-10, DEV-14 and the new one.
  const rows = JSON.parse((await run("milestone", ["list"], { json: true })).out)
  expect(rows.projects).toEqual([{ project: "screen", milestones: [expect.objectContaining({ slug: "work-laptop", done: 1, total: 3, current: true }), expect.objectContaining({ slug: "release", done: 0, total: 1, current: false })] }])
  expect(await run("milestone", ["set", "DEV-10", "none"])).toEqual({ out: "DEV-10 is in no milestone (it was in Work laptop)", code: 0 })
  expect(store.labels("10").milestone).toBeUndefined()
})

test("milestone edit: its name, done-when, target and place change; its slug stays, so its issues keep it", async () => {
  const { store, run } = world()
  await run("milestone", ["new", "screen", "Work laptop", "--target", "2026-12-20"])
  await run("milestone", ["new", "screen", "Release"])
  await run("milestone", ["set", "DEV-10", "work-laptop"])
  const r = await run("milestone", ["edit", "work-laptop", "--name", "Laptop build", "--done-when", "it builds", "--target", "none", "--after", "release"])
  expect(r).toEqual({ out: "Work laptop: named Laptop build, its done-when line changed, no target, after Release", code: 0 })
  expect((await run("milestone", ["list"])).out).toBe(["screen", "  ◆ Release · 0/0  (release, current)", "  ◇ Laptop build · 0/1  (work-laptop)", "      done when: it builds"].join("\n"))
  expect(store.labels("10").milestone).toBe("work-laptop")
  expect(await run("milestone", ["edit", "zzz"])).toMatchObject({ code: 1, out: expect.stringContaining("no milestone zzz") })
  expect(await run("milestone", ["edit", "release"])).toMatchObject({ code: 1, out: expect.stringContaining("nothing to change") })
  expect(await run("milestone", ["edit", "release", "--after", "release"])).toMatchObject({ code: 1, out: "release can't go after itself" })
})

test("next lists Todo in the runner's order: the current milestone's first (DEV-13974)", async () => {
  const { run } = world()
  await run("milestone", ["new", "screen", "Work laptop"])
  const made = await run("new", ["Laptop", "fix", "--project", "screen", "--status", "todo", "--milestone", "work-laptop"])
  expect(made.code).toBe(0)
  expect((await run("next")).out.split("\n").map((l) => l.split(/\s+/)[0])).toEqual(["DEV-101", "DEV-10", "DEV-15"])
})
