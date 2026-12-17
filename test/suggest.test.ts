// Suggestions on the board (DEV-147): the keeper files one through the runner (`issue suggest`), Jacob
// accepts or drops it (`issue accept|drop`, through Actions), and the runner's look ends one that is
// made or withdraws one that no longer stands. Over the fake board; the rules themselves are
// test/suggestions.test.ts.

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
import {
  jacob,
  type JacobCommand,
  refusedInPane,
} from "../src/issue-cmd"
import {
  type Request,
  takeAnswer,
} from "../src/requests"
import { Runner } from "../src/runner"
import {
  parsePart,
  suggestionLabels,
} from "../src/suggestions"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

const DAY = 86400e3
const iso = (ms: number) => new Date(ms).toISOString()
const PROFILES = { claude: { agent: "claude" as const }, opus: { agent: "claude" as const, model: "opus" } }
const CONFIG = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: PROFILES, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: tmpdir() }
const rex = { listAgents: async () => [], answer: async () => "", spawn: async () => ({ block_id: "block:x", session_id: "s" }), closeTab: async () => true, paneExists: async () => true, waits: [] }

/** Project "screen" (milestone v1), its keeper at work in block:keep; DEV-1 and DEV-2 in Backlog, DEV-3
 *  in Todo waiting on DEV-1, DEV-7 in project "other". The next message is #1000. */
function setup(...more: ReturnType<typeof task>[]) {
  const dir = mkdtempSync(join(tmpdir(), "suggest-"))
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore(
    [
      project("100", "screen", { "keeper.block": "block:keep" }),
      message("101", "100", "v1", { kind: "milestone", milestone: "v1", order: "1" }),
      project("200", "other"),
      task("1", { status: "backlog", project: "screen" }, { text: "One" }),
      task("2", { status: "backlog", project: "screen" }, { text: "Two" }),
      task("3", { status: "backlog", project: "screen" }, { text: "Three", task: { needs: ["1"] } }),
      task("7", { status: "backlog", project: "other" }, { text: "Seven" }),
      ...more,
    ],
    { nextId: 1000 },
  )
  const runner = new Runner(store, CONFIG, dir, undefined, rex)
  const watcher = new Watcher(store)
  watcher.see([])
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const actions = new Actions(store, eyes)
  const run = (cmd: JacobCommand, args: string[] = []) => jacob(cmd, args, { store, actions, eyes, config: CONFIG, said, noPanes: null, json: false, stdin: async () => "" })
  let n = 0
  /** The keeper (or another pane) asks to file; what the runner answered. */
  const suggest = async (parts: Extract<Request, { kind: "suggest" }>["parts"], o: { block?: string; together?: boolean; why?: string; project?: string } = {}) => {
    const id = `s${n++}`
    await runner.handle({ kind: "suggest", block: o.block ?? "block:keep", id, parts, why: o.why ?? "Because.", ...(o.together ? { together: true } : {}), ...(o.project ? { project: o.project } : {}) })
    return takeAnswer(id, dir)
  }
  return { store, runner, actions, run, suggest, said, dir }
}

/** A suggestion already on the board, as the runner files one. */
function filed(id: string, labels: string[], o: { ended?: "accepted" | "dropped" | "withdrawn"; at?: number } = {}) {
  const l = suggestionLabels(labels.map(parsePart), { by: "keeper", project: "screen", together: false }) as Labels
  return task(id, { ...l, ...(o.ended ? { ended: o.ended, "ended.at": iso(o.at ?? Date.now()) } : {}) }, { text: "Line\n\nWhy.", task: { state: o.ended === "accepted" ? "completed" : o.ended ? "canceled" : "ready" } })
}

const p = (act: string, issue: string | null, value = "") => ({ act, issue, value })

// ---- filing

test("the keeper files a suggestion through the runner: keys read as IDs, its first line written from the parts, a profile filled in", async () => {
  const { store, suggest } = setup()
  const a = await suggest([p("milestone", "DEV-1", "v1"), p("move", "DEV-1", "todo")], { why: "It's next." })
  expect(a).toEqual({ ok: true, text: "filed DEV-1000: Put DEV-1 in milestone v1; move DEV-1 to Todo for claude" })
  const [c] = store.created
  expect(c!.text).toBe("Put DEV-1 in milestone v1; move DEV-1 to Todo for claude\n\nIt's next.")
  expect(c!.labels as Record<string, string>).toEqual({ by: "keeper", kind: "suggestion", "part.1": "milestone 1 v1", "part.2": "move 1 todo claude", project: "screen" })
  expect(c!.key).toMatch(/^suggestion-[0-9a-f]{40}-0$/)
  // Never an issue, so nothing starts it or lists it.
  expect(store.issues().map((i) => i.id)).toEqual(["1", "2", "3", "7"])
  // Asked again, the same one is open already.
  expect(await suggest([p("move", "DEV-1", "todo"), p("milestone", "DEV-1", "v1")])).toEqual({ ok: true, text: "it's open already, as DEV-1000: Put DEV-1 in milestone v1; move DEV-1 to Todo for claude" })
  expect(store.created).toHaveLength(1)
})

test("filing refuses, with a reason the agent can act on: a pane that is neither, another project, made already, Needs you", async () => {
  const { suggest, store } = setup(task("8", { status: "review", review: "you", project: "screen", waiting: "you" }, { text: "Eight" }))
  expect(await suggest([p("assign", "DEV-1", "opus")], { block: "block:someone" })).toEqual({ ok: false, error: "only a project's keeper, or the lead, files a suggestion, from its own pane, and this pane is neither" })
  expect(await suggest([p("assign", "DEV-7", "opus")])).toEqual({ ok: false, error: "nothing was filed: assign DEV-7 to opus (DEV-7 is in project other, not yours (screen))" })
  expect(await suggest([p("needs", "DEV-3", "+DEV-1")])).toEqual({ ok: false, error: "nothing to suggest: that change is made already" })
  expect(await suggest([p("move", "DEV-8", "done")])).toEqual({ ok: false, error: "nothing was filed: move DEV-8 to Done (DEV-8 is in Needs you already, so Jacob sees it there)" })
  expect(await suggest([p("assign", "DEV-99", "opus")])).toEqual({ ok: false, error: "there's no issue DEV-99 on the board" })
  expect(store.created).toEqual([])
})

test("one Jacob dropped is refused with the date; a dropped part in another bundle is left out, and the rest filed", async () => {
  const at = Date.now() - DAY
  const { suggest, store } = setup(filed("50", ["milestone 1 v1"], { ended: "dropped", at }))
  const day = `${new Date(at).getDate()} ${new Date(at).toLocaleString("en", { month: "short" })}`
  expect(await suggest([p("milestone", "DEV-1", "v1")])).toEqual({ ok: false, error: `nothing was filed: put DEV-1 in milestone v1 (Jacob dropped this on ${day})` })
  const a = await suggest([p("milestone", "DEV-1", "v1"), p("milestone", "DEV-2", "v1")])
  expect(a).toEqual({ ok: true, text: `filed DEV-1000: Put DEV-2 in milestone v1. left out: put DEV-1 in milestone v1 (Jacob dropped this on ${day})` })
  const labels = store.created[0]!.labels as Record<string, string>
  expect(labels).toMatchObject({ "part.1": "milestone 2 v1" })
  expect(labels["part.2"]).toBeUndefined()
})

test("a fourth open suggestion from the same keeper is refused; several parts count once", async () => {
  const { suggest } = setup(filed("50", ["assign 1 opus", "assign 2 opus"]), filed("51", ["cancel 2"]), filed("52", ["milestone 1 v1"]))
  expect(await suggest([p("milestone", "DEV-2", "v1")])).toEqual({ ok: false, error: "you have 3 open suggestions (DEV-50, DEV-51 and DEV-52): one more waits until Jacob accepts or drops one" })
})

// ---- accepting, through `issue accept`

test("each act accepted makes its change as its key does, then the suggestion ends accepted with a reply saying what was done", async () => {
  const { store, run } = setup(
    filed("50", ["assign 2 opus"]),
    filed("51", ["cancel 2 same as DEV-1"]),
    filed("52", ["milestone 1 v1"]),
    filed("53", ["move 1 todo opus"]),
    filed("54", ["needs 2 +1", "needs 3 -1"]),
    filed("55", ["new Retry the push"]),
    filed("56", ["todo Ask Sam for the key"]),
  )
  expect(await run("accept", ["DEV-52"])).toEqual({ code: 0, out: "Accepted DEV-52. Done: put DEV-1 in milestone v1." })
  expect(store.labels("1")).toMatchObject({ milestone: "v1" })
  expect(store.suggestion("52")).toMatchObject({ ended: "accepted", finished: true })
  expect(store.posted.at(-1)).toMatchObject({ id: "52", text: "Accepted DEV-52. Done: put DEV-1 in milestone v1." })
  expect((await run("accept", ["DEV-53"])).code).toBe(0)
  expect(store.labels("1")).toMatchObject({ status: "todo", agent: "opus" })
  expect((await run("accept", ["DEV-54"])).out).toBe("Accepted DEV-54. Done: make DEV-2 wait on DEV-1; stop DEV-3 waiting on DEV-1.")
  expect(store.root("2").task!.needs).toEqual(["1"])
  expect(store.root("3").task!.needs).toEqual([])
  expect((await run("accept", ["DEV-50"])).code).toBe(0)
  expect(store.labels("2")).toMatchObject({ agent: "opus" })
  expect((await run("accept", ["DEV-51"])).code).toBe(0)
  expect(store.root("2").task).toMatchObject({ state: "canceled", reason: "same as DEV-1" })
  expect((await run("accept", ["DEV-55"])).code).toBe(0)
  expect(store.created.at(-1)).toMatchObject({ text: "Retry the push\n\nWhy.", labels: { status: "backlog", from: "DEV-55", project: "screen" }, key: "suggested:55" })
  expect((await run("accept", ["DEV-56"])).code).toBe(0)
  expect(store.created.at(-1)).toMatchObject({ text: "Ask Sam for the key", labels: { kind: "todo", assignee: "jacob", from: "DEV-56", project: "screen" }, key: "suggested:56" })
  expect(store.todos().map((t) => t.title)).toEqual(["Ask Sam for the key"])
  expect(store.suggestions().map((s) => s.ended)).toEqual(Array(7).fill("accepted"))
  expect(await run("accept", ["DEV-55"])).toEqual({ code: 1, out: "DEV-55 was accepted already" })
})

test("within an issue: what it waits on, its milestone, who has it, then the move to Todo last", async () => {
  const { store, run } = setup(filed("50", ["move 2 todo opus", "milestone 2 v1", "needs 2 +1"]))
  await run("accept", ["DEV-50"])
  const onTwo = store.board.writes.filter((w) => "id" in w && w.id === "2").map((w) => (w.kind === "label" ? Object.keys(w.set).join(",") : w.kind))
  expect(onTwo).toEqual(["needs", "milestone", "agent", "status"])
})

test("one refused by the rule and the rest safe: the rest is made and it ends accepted, naming what was left out", async () => {
  const { store, run } = setup(filed("50", ["milestone 1 v1", "milestone 2 v9"]))
  const r = await run("accept", ["DEV-50"])
  expect(r).toEqual({ code: 0, out: "Accepted DEV-50. Done: put DEV-1 in milestone v1. Left out: put DEV-2 in milestone v9 (screen has no milestone v9)." })
  expect(store.suggestion("50")!.ended).toBe("accepted")
})

test("one refused and tied: nothing is done, and it stays open", async () => {
  const { store, run } = setup(filed("50", ["milestone 1 v9", "move 1 todo opus"]))
  expect(await run("accept", ["DEV-50"])).toEqual({ code: 1, out: "DEV-50 can't be done: put DEV-1 in milestone v9 is refused (screen has no milestone v9), and move DEV-1 to Todo for opus goes with it: they change the same issue" })
  expect(store.labels("1").status).toBe("backlog")
  expect(store.suggestion("50")!.ended).toBeNull()
})

test("the board refuses one halfway: what's tied to it stops, the rest goes on, it stays open; y again makes what's left and ends it", async () => {
  const { store, run } = setup(filed("50", ["needs 2 +7", "move 2 todo opus", "milestone 1 v1"]))
  store.board.refuse("needs", "the board is read-only just now")
  const r = await run("accept", ["DEV-50"])
  expect(r.code).toBe(1)
  expect(r.out).toBe("DEV-50, partly. Done: put DEV-1 in milestone v1. Not done: make DEV-2 wait on DEV-7 (DEV-2 can't wait on DEV-7: the board is read-only just now). Not done: move DEV-2 to Todo for opus (it goes with make DEV-2 wait on DEV-7: they change the same issue). DEV-50 stays open with what is left: accept it again once that can be done, or drop it.")
  expect(store.labels("1").milestone).toBe("v1")
  expect(store.labels("2").status).toBe("backlog")
  expect(store.suggestion("50")).toMatchObject({ ended: null, finished: false })
  expect(store.posted.at(-1)).toMatchObject({ id: "50", text: r.out })
  store.board.refuse("needs", null)
  const again = await run("accept", ["DEV-50"])
  expect(again).toEqual({ code: 0, out: "Accepted DEV-50. Done: make DEV-2 wait on DEV-7; move DEV-2 to Todo for opus." })
  // The milestone, made the first time, isn't made again.
  expect(store.labelled.filter((w) => w.id === "1")).toHaveLength(1)
  expect(store.suggestion("50")!.ended).toBe("accepted")
})

test("a move to Done asks what > asks; --yes answers it, dropping what it waits on", async () => {
  const { store, run } = setup(filed("50", ["move 3 done"]))
  const q = await run("accept", ["DEV-50"])
  expect(q).toEqual({ code: 1, out: "DEV-3 still waits on DEV-1: Done anyway? (--yes accepts it all the same, dropping what it waits on)" })
  expect(store.labels("3").status).toBe("backlog")
  expect((await run("accept", ["DEV-50", "--yes"])).code).toBe(0)
  expect(store.labels("3").status).toBe("done")
  expect(store.root("3").task!.needs).toEqual([])
})

// ---- dropping, and the look

test("a drop ends it, cancels its task, and holds: the same filed again is refused, and comes back after 7 days only for a start", async () => {
  const { store, run, suggest } = setup(filed("50", ["assign 1 opus"]))
  expect(await run("drop", ["DEV-50"])).toEqual({ code: 0, out: "dropped DEV-50: Line. It isn't suggested again for 7 days" })
  expect(store.suggestion("50")).toMatchObject({ ended: "dropped", finished: true })
  expect(store.root("50").task!.state).toBe("canceled")
  // Starting DEV-1 with another profile is the same drop.
  expect((await suggest([p("assign", "DEV-1", "claude")]))?.ok).toBe(false)
  expect((await suggest([p("move", "DEV-1", "todo")]))?.ok).toBe(false)
  expect(await run("drop", ["DEV-50"])).toEqual({ code: 1, out: "DEV-50 was dropped already" })
  // Eight days on.
  store.relabel("50", { "ended.at": iso(Date.now() - 8 * DAY) })
  expect(await suggest([p("assign", "DEV-1", "claude")])).toEqual({ ok: true, text: "filed DEV-1000: Assign DEV-1 to claude" })
})

test("the look ends as accepted one whose parts are all made (by Jacob's own keys, or a stop before the ending), and withdraws one that no longer stands", async () => {
  const { store, runner } = setup(filed("50", ["milestone 1 v1"]), filed("51", ["milestone 2 v1", "move 2 review"]), filed("52", ["assign 1 opus"]))
  store.relabel("100", { "keeper.block": undefined }) // no keeper at work, so the look says nothing of it
  store.relabel("1", { milestone: "v1" })
  store.relabel("2", { status: "done" })
  await runner.look([])
  expect(store.suggestion("50")).toMatchObject({ ended: "accepted", finished: true })
  expect(store.suggestion("51")).toMatchObject({ ended: "withdrawn", finished: true })
  expect(store.posted.find((r) => r.id === "51")!.text).toStartWith("Withdrawn: it no longer stands. ")
  expect(store.suggestion("52")).toMatchObject({ ended: null })
  expect(runner.lastError).toBeNull()
})

test("a stop between the ending's label and its task: the look finishes the task as the label says", async () => {
  const { store, runner } = setup(filed("50", ["milestone 1 v1"]), filed("51", ["cancel 2"]))
  store.relabel("50", { ended: "accepted", "ended.at": iso(Date.now()) })
  store.relabel("51", { ended: "dropped", "ended.at": iso(Date.now()) })
  await runner.look([])
  expect(store.root("50").task!.state).toBe("completed")
  expect(store.root("51").task!.state).toBe("canceled")
  expect(store.labels("1").milestone).toBeUndefined() // nothing was made by the look
})

test("a withdrawn one comes back once it stands again: a new key", async () => {
  const { store, suggest } = setup(filed("50", ["milestone 1 v1"], { ended: "withdrawn" }))
  const a = await suggest([p("milestone", "DEV-1", "v1")])
  expect(a).toEqual({ ok: true, text: "filed DEV-1000: Put DEV-1 in milestone v1" })
  expect(store.created[0]!.key).toEndWith("-1")
})

test("issue suggestions lists the open ones with what accepting would leave out; --ended the rest", async () => {
  const { run } = setup(filed("50", ["milestone 1 v1", "milestone 2 v9"]), filed("51", ["cancel 7"], { ended: "dropped" }))
  const open = await run("suggestions")
  expect(open.out).toBe("DEV-50  keeper  screen  Line  (would leave out: put DEV-2 in milestone v9 (screen has no milestone v9))\n    Why.")
  expect((await run("suggestions", ["--ended"])).out).toStartWith("DEV-51  keeper  screen  Line  (dropped ")
})

// ---- the keeper's pane

test("from a keeper's pane only reading runs of Jacob's commands; the rest say to use issue suggest", () => {
  const keeper = { by: "keeper" as const, project: "screen" }
  for (const c of ["list", "next", "show", "suggestions"] as const) expect(refusedInPane(c, [], keeper)).toBeNull()
  expect(refusedInPane("milestone", ["list"], keeper)).toBeNull()
  expect(refusedInPane("milestone", ["set", "DEV-1", "v1"], keeper)).toContain("issue suggest")
  for (const c of ["move", "assign", "cancel", "new", "accept", "drop", "reply", "edit", "needs"] as const) expect(refusedInPane(c, [], keeper)).toStartWith("you're screen's keeper: `issue " + c + "` is Jacob's")
  expect(refusedInPane("move", [], null)).toBeNull()
})

// ---- review 1

test("stopped halfway, then the runner starts the issue: a second accept doesn't pull it back to Todo, and the look ends it once the rest is made", async () => {
  const { store, run, runner } = setup(filed("50", ["move 1 todo opus", "needs 2 +7"]))
  store.relabel("100", { "keeper.block": undefined })
  store.board.refuse("needs", "read-only just now")
  expect((await run("accept", ["DEV-50"])).code).toBe(1)
  store.relabel("1", { status: "progress" }) // the runner started it
  store.board.refuse("needs", null)
  expect(await run("accept", ["DEV-50"])).toEqual({ code: 0, out: "Accepted DEV-50. Done: make DEV-2 wait on DEV-7." })
  expect(store.labels("1").status).toBe("progress")
  // The same, made by Jacob's own keys, with the look after the start.
  const other = setup(filed("51", ["move 1 todo opus"]))
  other.store.relabel("100", { "keeper.block": undefined })
  other.store.relabel("1", { status: "progress", agent: "opus" })
  await other.runner.look([])
  expect(other.store.suggestion("51")).toMatchObject({ ended: "accepted", finished: true })
  expect(runner.lastError).toBeNull()
})

test("a fully made suggestion with a stop before the ending is accepted, by the look and by a second accept, never withdrawn", async () => {
  const one = setup(filed("50", ["milestone 1 v1", "move 1 done"]))
  one.store.relabel("100", { "keeper.block": undefined })
  one.store.relabel("1", { milestone: "v1", status: "done" })
  await one.runner.look([])
  expect(one.store.suggestion("50")).toMatchObject({ ended: "accepted" })
  expect(one.store.root("50").task!.state).toBe("completed")
  expect(one.store.posted.filter((r) => r.id === "50")).toEqual([])
  const two = setup(filed("50", ["milestone 1 v1", "move 1 done"]))
  two.store.relabel("1", { milestone: "v1", status: "done" })
  expect(await two.run("accept", ["DEV-50"])).toEqual({ code: 0, out: "Accepted DEV-50. Every change was made already." })
})

test("filing a move to Todo for a profile while someone else is on it is refused", async () => {
  const { suggest } = setup(task("9", { status: "backlog", project: "screen", agent: "claude" }, { text: "Nine" }))
  expect(await suggest([p("move", "DEV-9", "todo opus")])).toEqual({ ok: false, error: "nothing was filed: move DEV-9 to Todo for opus (DEV-9 has claude on it, not opus)" })
})

test("accepting a move to Done asks what issue move asks when its repo can't be read", async () => {
  const { store, run } = setup(task("9", { status: "review", project: "screen", branch: "issue-9", repo: "nowhere" }, { text: "Nine" }), filed("50", ["move 9 done"]))
  const q = await run("accept", ["DEV-50"])
  expect(q.code).toBe(1)
  expect(q.out).toStartWith("couldn't tell whether issue-9 is on main")
  expect(q.out).toContain("Done anyway? (--yes accepts it all the same")
  expect(store.labels("9").status).toBe("review")
})

test("a keeper's suggestion of a new issue in another project, or one the board doesn't have, is refused", async () => {
  const { suggest, store } = setup()
  expect(await suggest([p("new", null, "A thing")], { project: "other" })).toEqual({ ok: false, error: "you keep screen: a new issue or to-do you suggest goes there, not in other" })
  expect(store.created).toEqual([])
})

// ---- review 2: an assign and a move to Todo of the same issue

test("assign and move to Todo with the profile left out: the move takes the assign's, and accepting starts that one", async () => {
  const { store, suggest, run } = setup()
  expect(await suggest([p("assign", "DEV-1", "opus"), p("move", "DEV-1", "todo")])).toEqual({ ok: true, text: "filed DEV-1000: Assign DEV-1 to opus; move DEV-1 to Todo for opus" })
  expect(store.created[0]!.labels as Record<string, string>).toMatchObject({ "part.2": "move 1 todo opus" })
  expect(await run("accept", ["DEV-1000"])).toEqual({ code: 0, out: "Accepted DEV-1000. Done: assign DEV-1 to opus; move DEV-1 to Todo for opus." })
  expect(store.labels("1")).toMatchObject({ status: "todo", agent: "opus" })
})

test("an assign and a move to Todo that name different profiles are refused", async () => {
  const { suggest, store } = setup()
  const a = await suggest([p("assign", "DEV-1", "claude"), p("move", "DEV-1", "todo opus")])
  expect(a).toEqual({ ok: false, error: "nothing was filed: move DEV-1 to Todo for opus is refused (it says opus, but its assign of DEV-1 says claude), and assign DEV-1 to claude goes with it: they change the same issue" })
  expect(store.created).toEqual([])
})

test("reassigning an issue someone is on, and moving it to Todo, is filed and accepted", async () => {
  const { suggest, run, store } = setup(task("9", { status: "backlog", project: "screen", agent: "claude" }, { text: "Nine" }))
  expect(await suggest([p("assign", "DEV-9", "opus"), p("move", "DEV-9", "todo")])).toEqual({ ok: true, text: "filed DEV-1000: Assign DEV-9 to opus; move DEV-9 to Todo for opus" })
  expect((await run("accept", ["DEV-1000"])).code).toBe(0)
  expect(store.labels("9")).toMatchObject({ status: "todo", agent: "opus" })
})

test("a stop between the assign and the move: the look leaves it open, and a second accept makes the move and ends it", async () => {
  const { store, runner, run } = setup(task("9", { status: "backlog", project: "screen", agent: "claude" }, { text: "Nine" }), filed("50", ["assign 9 opus", "move 9 todo opus"]))
  store.relabel("100", { "keeper.block": undefined })
  store.relabel("9", { agent: "opus" }) // the assign was made, then the accept stopped
  await runner.look([])
  expect(store.suggestion("50")).toMatchObject({ ended: null, finished: false })
  expect(store.posted.filter((r) => r.id === "50")).toEqual([])
  expect(await run("accept", ["DEV-50"])).toEqual({ code: 0, out: "Accepted DEV-50. Done: move DEV-9 to Todo for opus." })
  expect(store.labels("9")).toMatchObject({ status: "todo", agent: "opus" })
})
