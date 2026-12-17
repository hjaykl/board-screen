// Suggestions' rules (DEV-147, src/suggestions.ts): a part's label, the first line, whether each part
// stands, what may be done of one with several (each kind of tie), drops and how long they hold, filing
// and its key. Over the real Store's reading of a fake board (worldOf), so what the rules read is what the
// runner and `issue` read.

import {
  expect,
  test,
} from "bun:test"
import {
  acceptOrder,
  dropOf,
  judge,
  lineOf,
  mayFile,
  parsePart,
  parseSuggest,
  type Part,
  partLabel,
  PARTS_MAX,
  suggesterOf,
  type Suggestion,
  suggestionKey,
  suggestionLabels,
  toSuggestion,
  type Who,
  worldOf,
} from "../src/suggestions"
import {
  DEV,
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

const T = Date.parse("2026-12-16T12:00:00.000Z")
const DAY = 86400e3
const iso = (ms: number) => new Date(ms).toISOString()
const PROFILES = ["claude", "opus"]
const KEEPER: Who = { by: "keeper", project: "screen" }

/** Project "screen" (its milestone v1) with DEV-1 and DEV-2 in Backlog, DEV-3 in Todo with claude on
 *  it, DEV-4 in Todo waiting on DEV-1, DEV-5 Done, DEV-6 canceled, DEV-7 in project "other", DEV-8 In
 *  Progress; and the suggestions given. */
function board(...more: ReturnType<typeof task>[]) {
  return new FakeStore([
    project("100", "screen", { "keeper.block": "block:keep" }),
    message("101", "100", "v1", { kind: "milestone", milestone: "v1", order: "1" }),
    project("200", "other"),
    task("1", { status: "backlog", project: "screen" }, { text: "One" }),
    task("2", { status: "backlog", project: "screen" }, { text: "Two" }),
    task("3", { status: "todo", project: "screen", agent: "claude" }, { text: "Three" }),
    task("4", { status: "todo", project: "screen" }, { text: "Four", task: { needs: ["1"] } }),
    task("5", { status: "done", project: "screen" }, { text: "Five", task: { state: "completed" } }),
    task("6", { status: "todo", project: "screen" }, { text: "Six", task: { state: "canceled" } }),
    task("7", { status: "backlog", project: "other" }, { text: "Seven" }),
    task("8", { status: "progress", project: "screen", agent: "claude" }, { text: "Eight" }),
    ...more,
  ])
}

const part = (label: string): Part => parsePart(label)
const parts = (...labels: string[]) => labels.map(part)

/** A suggestion's root, as the board holds it: `ended` and when, if it has. */
function suggestion(id: string, labels: string[], o: { ended?: "accepted" | "dropped" | "withdrawn"; at?: number; together?: boolean; by?: string; project?: string; createdAt?: string } = {}) {
  const l = suggestionLabels(parts(...labels), { by: (o.by ?? "keeper") as "keeper", project: o.project ?? "screen", together: !!o.together }) as Labels
  const state = o.ended === "accepted" ? "completed" : o.ended ? "canceled" : "ready"
  return task(id, { ...l, ...(o.ended ? { ended: o.ended, "ended.at": iso(o.at ?? T) } : {}) }, { text: "Line\n\nWhy.", task: { state }, ...(o.createdAt ? { createdAt: o.createdAt } : {}) })
}

const world = (store: FakeStore, now = T) => worldOf(store, PROFILES, now)
const plan = (store: FakeStore, labels: string[], o: { together?: boolean; now?: number } = {}) => judge({ parts: parts(...labels), together: !!o.together }, world(store, o.now))
const is = (p: ReturnType<typeof plan>) => p.verdicts.map((v) => (v.is === "refused" ? `refused: ${v.why}` : v.is))

// ---- what one is

test("a part's label is the act, the issue's ID and the value; new and todo have a title and no issue", () => {
  expect(partLabel({ act: "move", issue: "14490", value: "todo opus" })).toBe("move 14490 todo opus")
  expect(partLabel({ act: "cancel", issue: "3", value: "" })).toBe("cancel 3")
  expect(partLabel({ act: "new", issue: null, value: "Retry the push" })).toBe("new Retry the push")
  for (const l of ["move 14490 todo opus", "cancel 3 same as DEV-4", "new Retry the push", "needs 4 -1"]) expect(partLabel(parsePart(l))).toBe(l)
  expect(parsePart("cancel 3 same as DEV-4")).toEqual({ act: "cancel", issue: "3", value: "same as DEV-4" })
})

test("a suggestion is read from its task: its parts in order, who, its project, together, how it ended; never an issue", () => {
  const store = board(suggestion("50", ["assign 1 opus", "move 1 todo"], { together: true }), suggestion("51", ["cancel 2"], { ended: "dropped" }))
  const s = store.suggestion("DEV-50")!
  expect(s).toMatchObject({ key: "DEV-50", by: "keeper", project: "screen", together: true, ended: null, line: "Line", why: "Why.", finished: false })
  expect(s.parts).toEqual(parts("assign 1 opus", "move 1 todo"))
  expect(store.suggestion("51")).toMatchObject({ ended: "dropped", endedAt: iso(T), finished: true })
  expect(store.issues().map((i) => i.id)).not.toContain("50")
  expect(store.find("DEV-50")).toBeNull()
  expect(store.keyOf("50")).toBe("DEV-50")
  // A to-do neither: kind=todo.
  const todo = new FakeStore([task("9", { kind: "todo", assignee: "jacob" })])
  expect(todo.issues()).toEqual([])
  expect(toSuggestion(store.root("1"), [DEV])).toBeNull()
})

test("its first line is written from its parts: the same change to several issues said once", () => {
  const store = board()
  const keyOf = (id: string) => store.keyOf(id)
  expect(lineOf(parts("assign 1 opus", "assign 2 opus", "move 1 todo opus", "move 2 todo opus"), keyOf)).toBe("Assign DEV-1 and DEV-2 to opus; move DEV-1 and DEV-2 to Todo for opus")
  expect(lineOf(parts("cancel 2 same work as DEV-8"), keyOf)).toBe("Cancel DEV-2 (same work as DEV-8)")
  expect(lineOf(parts("needs 4 -1", "needs 2 +3", "milestone 1 v1", "milestone 2 none"), keyOf)).toBe("Stop DEV-4 waiting on DEV-1; make DEV-2 wait on DEV-3; put DEV-1 in milestone v1; take DEV-2 out of its milestone")
  expect(lineOf(parts("new Retry the push"), keyOf)).toBe('File "Retry the push" in Backlog')
  expect(lineOf(parts("todo Ask Sam for the key"), keyOf)).toBe('Add a to-do for you: "Ask Sam for the key"')
})

// ---- each act: stands, made already, refused

test("each act stands, is made already, or is refused with why", () => {
  const store = board()
  const one = (l: string) => is(plan(store, [l]))[0]
  expect(one("assign 1 opus")).toBe("do")
  expect(one("assign 3 claude")).toBe("done")
  expect(one("assign 1 gpt")).toBe("refused: there's no profile gpt: there are claude and opus")
  expect(one("assign 8 opus")).toBe("refused: DEV-8 is In Progress: assigning it now would start another agent on it")
  expect(one("assign 5 opus")).toBe("refused: DEV-5 is Done: there's nothing to start")
  expect(one("cancel 2")).toBe("do")
  expect(one("cancel 6")).toBe("done")
  expect(one("cancel 5")).toBe("refused: DEV-5 is Done: there's nothing to cancel")
  expect(one("milestone 1 v1")).toBe("do")
  expect(one("milestone 1 none")).toBe("done")
  expect(one("milestone 1 v2")).toBe("refused: screen has no milestone v2")
  expect(one("move 2 todo opus")).toBe("do")
  expect(one("move 3 todo")).toBe("done")
  expect(one("move 2 todo")).toBe("refused: DEV-2 has nobody on it, so a move to Todo needs a profile")
  expect(one("move 5 backlog")).toBe("refused: DEV-5 is done, and a done issue can't reopen: make a follow-up issue")
  expect(one("move 2 sideways")).toBe("refused: a move goes to backlog, todo, progress, review or done, not sideways")
  expect(one("needs 2 +3")).toBe("do")
  expect(one("needs 4 +1")).toBe("done")
  expect(one("needs 4 -1")).toBe("do")
  expect(one("needs 2 -1")).toBe("done")
  expect(one("needs 2 +6")).toBe("refused: DEV-6 is canceled, so DEV-2 would wait on it for good")
  expect(one("new Retry the push")).toBe("do")
  expect(one("todo Ask Sam")).toBe("do")
  expect(one("new ")).toBe("refused: a new issue needs a title")
  expect(one("rename 1 x")).toContain("refused: rename isn't a change a suggestion makes")
  expect(one("assign 99 opus")).toBe("refused: there's no issue #99 on the board")
})

test("a new issue or to-do is made already once one carries the suggestion's key as from", () => {
  const store = board(task("9", { status: "backlog", from: "DEV-50" }))
  expect(judge({ parts: parts("new Retry"), together: false, key: "DEV-50" }, world(store)).may).toBe("done")
  expect(judge({ parts: parts("new Retry"), together: false, key: "DEV-51" }, world(store)).may).toBe("all")
})

// ---- several parts

test("several parts, all fine: all of it; all made already: done", () => {
  const store = board()
  expect(plan(store, ["assign 1 opus", "assign 2 opus", "milestone 1 v1"])).toMatchObject({ may: "all", todo: parts("assign 1 opus", "assign 2 opus", "milestone 1 v1") })
  expect(plan(store, ["assign 3 claude", "cancel 6"]).may).toBe("done")
})

test("one refused and the rest safe without it: the rest, naming what was left out", () => {
  const store = board()
  const p = plan(store, ["assign 1 opus", "assign 5 opus", "milestone 2 v1"])
  expect(p).toMatchObject({ may: "rest", todo: parts("assign 1 opus", "milestone 2 v1") })
  expect(p.why).toBe("left out: assign DEV-5 to opus (DEV-5 is Done: there's nothing to start)")
  // A part made already isn't a refusal, and nothing is tied to it.
  expect(plan(store, ["assign 3 claude", "move 3 todo", "assign 1 opus"]).may).toBe("all")
})

test("one refused and tied to one still to do: none, saying why, for each kind of tie", () => {
  const store = board(task("10", { status: "backlog", project: "screen" }, { text: "Ten", task: { needs: ["2"] } }))
  const none = (labels: string[], o: { together?: boolean } = {}) => {
    const p = plan(store, labels, o)
    expect(p.may).toBe("none")
    expect(p.todo).toEqual([])
    return p.why
  }
  // The same issue.
  expect(none(["milestone 1 v9", "move 1 todo opus"])).toBe("put DEV-1 in milestone v9 is refused (screen has no milestone v9), and move DEV-1 to Todo for opus goes with it: they change the same issue")
  // One's issue waits on the other's, on the board…
  expect(none(["assign 1 gpt", "assign 4 opus"])).toEndWith("DEV-4 waits on DEV-1")
  expect(none(["assign 10 opus", "assign 2 gpt"])).toEndWith("DEV-10 waits on DEV-2")
  // …or would by a needs part.
  expect(none(["needs 7 +2", "milestone 2 v9", "assign 7 opus"])).toContain("DEV-7 waits on DEV-2")
  // One names the other's issue as the reason it is canceled.
  expect(none(["assign 1 gpt", "cancel 2 overtaken by DEV-1"])).toEndWith("DEV-2 is canceled for DEV-1")
  // Filed all or none.
  expect(none(["assign 1 gpt", "assign 2 opus"], { together: true })).toEndWith("it was filed as all or none")
  // Nothing tied, but nothing left to do either.
  expect(none(["assign 1 gpt", "assign 3 claude"])).toBe("assign DEV-1 to gpt (there's no profile gpt: there are claude and opus)")
})

test("accepting goes issue by issue: needs, milestone, assign, a move, a cancel, and a move to Todo last", () => {
  const order = acceptOrder(parts("move 1 todo opus", "assign 2 opus", "milestone 1 v1", "needs 1 +3", "assign 1 opus", "move 2 review", "cancel 7"))
  expect(order.map(partLabel)).toEqual(["needs 1 +3", "milestone 1 v1", "assign 1 opus", "move 1 todo opus", "assign 2 opus", "move 2 review", "cancel 7"])
})

// ---- drops

test("a dropped part is refused wherever it turns up next, alone or in another bundle, with the date", () => {
  const store = board(suggestion("50", ["milestone 1 v1", "cancel 2"], { ended: "dropped", at: T - 3 * DAY }))
  const p = plan(store, ["cancel 2 it's done elsewhere", "assign 7 opus"])
  expect(is(p)).toEqual([`refused: Jacob dropped this on ${new Date(T - 3 * DAY).getDate()} Dec`, "do"])
  expect(p.may).toBe("rest")
  expect(is(plan(store, ["milestone 1 v1"]))[0]).toStartWith("refused: Jacob dropped this on")
  // Another value is another change.
  expect(is(plan(store, ["milestone 2 v1"]))[0]).toBe("do")
})

test("a drop holds for good, but starting an issue only for 7 days, whatever the profile", () => {
  const store = board(suggestion("50", ["assign 1 opus"], { ended: "dropped", at: T - 2 * DAY }), suggestion("51", ["move 2 review"], { ended: "dropped", at: T - 400 * DAY }))
  expect(dropOf(part("assign 1 opus"))).toEqual(dropOf(part("move 1 todo claude")))
  expect(dropOf(part("assign 1 opus")).days).toBe(7)
  expect(dropOf(part("move 1 review")).days).toBeNull()
  expect(is(plan(store, ["assign 1 claude"]))[0]).toStartWith("refused: Jacob dropped this")
  expect(is(plan(store, ["move 1 todo claude"]))[0]).toStartWith("refused: Jacob dropped this")
  expect(is(plan(store, ["assign 1 claude"], { now: T + 5 * DAY }))[0]).toBe("do")
  expect(is(plan(store, ["move 2 review"], { now: T + 5 * DAY }))[0]).toStartWith("refused: Jacob dropped this")
  // A withdrawn one is no drop.
  const back = board(suggestion("52", ["assign 1 opus"], { ended: "withdrawn" }))
  expect(is(plan(back, ["assign 1 opus"]))[0]).toBe("do")
})

// ---- filing

const file = (store: FakeStore, labels: string[], o: { who?: Who; together?: boolean; needsYou?: string[]; now?: number; project?: string } = {}) =>
  mayFile({ parts: parts(...labels), together: !!o.together, who: o.who ?? KEEPER, w: world(store, o.now), all: store.suggestions(), needsYou: new Set(o.needsYou ?? []), project: o.project ?? null })

test("filing: the parts to do, what was left out, its project and key", () => {
  const store = board()
  const f = file(store, ["assign 1 opus", "assign 3 claude", "assign 5 opus"])
  expect(f).toMatchObject({ parts: parts("assign 1 opus"), project: "screen" })
  if (!("parts" in f)) throw new Error("not filed")
  expect(f.leftOut.map((v) => v.is)).toEqual(["done", "refused"])
  expect(f.key).toMatch(/^suggestion-[0-9a-f]{40}-0$/)
})

test("filing refuses: another keeper's project, Needs you, made already, a new with others, too many, a fourth open one", () => {
  const store = board()
  expect(file(store, ["assign 7 opus"])).toEqual({ refused: "nothing was filed: assign DEV-7 to opus (DEV-7 is in project other, not yours (screen))" })
  expect(file(store, ["assign 7 opus"], { who: { by: "lead" } })).toMatchObject({ parts: parts("assign 7 opus"), project: "other" })
  expect(file(store, ["assign 1 opus"], { needsYou: ["1"] })).toEqual({ refused: "nothing was filed: assign DEV-1 to opus (DEV-1 is in Needs you already, so Jacob sees it there)" })
  expect(file(store, ["assign 3 claude"])).toEqual({ refused: "nothing to suggest: that change is made already" })
  expect(file(store, ["new A", "assign 1 opus"])).toEqual({ refused: "a new issue or a to-do is a suggestion of its own, with no other change in it" })
  expect(file(store, Array.from({ length: PARTS_MAX + 1 }, (_, n) => `cancel 1 reason ${n}`))).toMatchObject({ refused: expect.stringContaining("at most 8") })
  expect(file(store, [])).toEqual({ refused: "a suggestion needs a change to make" })
  const full = board(suggestion("50", ["assign 1 opus"]), suggestion("51", ["assign 2 opus"]), suggestion("52", ["cancel 8"]), suggestion("53", ["cancel 7"], { project: "other" }))
  expect(file(full, ["milestone 1 v1"])).toEqual({ refused: "you have 3 open suggestions (DEV-50, DEV-51 and DEV-52): one more waits until Jacob accepts or drops one" })
  // The lead's count is its own.
  expect(file(full, ["milestone 1 v1"], { who: { by: "lead" } })).toHaveProperty("parts")
  // The same as one open is that one, not a fourth.
  expect(file(full, ["assign 2 opus"])).toMatchObject({ open: { key: "DEV-51" } })
})

test("eight parts with long values: the key still fits the board's 200 characters, and is the same in any order", () => {
  const store = board()
  const long = Array.from({ length: 8 }, (_, n) => `cancel ${[1, 2, 3, 4, 7, 8, 1, 2][n]} ${"a long reason that goes on ".repeat(8)}${n}`)
  const key = suggestionKey(parts(...long), [], T)
  expect(key.length).toBeLessThanOrEqual(200)
  expect(long.reduce((n, l) => n + l.length, 0)).toBeGreaterThan(200)
  expect(suggestionKey(parts(...[...long].reverse()), [], T)).toBe(key)
  expect(store.suggestions()).toEqual([])
})

test("the key counts the earlier ones of the same parts that no longer count: withdrawn, accepted, a drop that lapsed", () => {
  const same = ["assign 1 opus", "milestone 1 v1"]
  const k = (ended: Suggestion[], now = T) => suggestionKey(parts(...same), ended, now).split("-").at(-1)
  const ended = (...views: ReturnType<typeof task>[]) => new FakeStore(views).suggestions()
  expect(k([])).toBe("0")
  expect(k(ended(suggestion("50", same, { ended: "withdrawn" })))).toBe("1")
  expect(k(ended(suggestion("50", [...same].reverse(), { ended: "accepted" })))).toBe("1")
  // A drop for good holds: the same key, so the board hands back the dropped one.
  expect(k(ended(suggestion("50", same, { ended: "dropped", at: T - 30 * DAY })))).toBe("0")
  // Starting only, 7 days on: lapsed.
  expect(k(ended(suggestion("50", ["assign 1 opus"], { ended: "dropped", at: T - 8 * DAY })))).toBe("0") // not the same parts
  const start = (now: number) => suggestionKey(parts("assign 1 opus"), ended(suggestion("50", ["assign 1 opus"], { ended: "dropped", at: T })), now).split("-").at(-1)
  expect(start(T + 2 * DAY)).toBe("0")
  expect(start(T + 7 * DAY)).toBe("1")
})

test("who may file: a project's keeper by its root's keeper.block, nobody else", () => {
  const store = board()
  expect(suggesterOf(store, "block:keep")).toEqual(KEEPER)
  expect(suggesterOf(store, "block:other")).toBeNull()
  expect(suggesterOf(store, undefined)).toBeNull()
})

test("what issue suggest typed: changes joined by --and, each needs key its own, --why, --together, --project", () => {
  expect(parseSuggest(["assign", "DEV-1", "opus", "--and", "move", "DEV-1", "Todo", "--why", "ready", "--together"])).toEqual({
    parts: [{ act: "assign", issue: "DEV-1", value: "opus" }, { act: "move", issue: "DEV-1", value: "todo" }],
    why: "ready",
    together: true,
    project: null,
  })
  expect(parseSuggest(["needs", "DEV-4", "+DEV-1", "-DEV-2", "--why=order"])).toMatchObject({ parts: [{ act: "needs", issue: "DEV-4", value: "+DEV-1" }, { act: "needs", issue: "DEV-4", value: "-DEV-2" }] })
  expect(parseSuggest(["new", "Retry", "the", "push", "--why", "x", "--project", "screen"])).toMatchObject({ parts: [{ act: "new", issue: null, value: "Retry the push" }], project: "screen" })
  expect(parseSuggest(["cancel", "DEV-2", "same", "as", "DEV-8", "--why", "x"])).toMatchObject({ parts: [{ act: "cancel", issue: "DEV-2", value: "same as DEV-8" }] })
  expect(parseSuggest(["assign", "DEV-1"])).toContain("--why")
  expect(parseSuggest(["rename", "DEV-1", "--why", "x"])).toContain("rename isn't a change")
  expect(parseSuggest(["move", "--why", "x"])).toContain("move needs an issue")
  expect(parseSuggest(["move", "DEV-1", "--why", "x"])).toContain("move needs where to")
  expect(parseSuggest(["needs", "DEV-1", "DEV-2", "--why", "x"])).toContain("needs takes +DEV-a or -DEV-b")
  expect(parseSuggest(["assign", "DEV-1", "--and", "--why", "x"])).toContain("each change after --and needs an act")
  expect(parseSuggest(["assign", "DEV-1", "--nope", "--why", "x"])).toBe("no option --nope")
})

// ---- review 1

test("a move to Todo is made once the issue has started, so it never pulls a running issue back; filing one is made already", () => {
  const store = board()
  expect(is(plan(store, ["move 8 todo claude"]))[0]).toBe("done")
  expect(is(plan(store, ["move 5 todo claude"]))[0]).toBe("done")
  expect(file(store, ["move 8 todo claude"])).toEqual({ refused: "nothing to suggest: that change is made already" })
})

test("a move to Todo for a profile is refused while someone else is on the issue: the line would say one thing and do another", () => {
  const store = board(task("9", { status: "backlog", project: "screen", agent: "claude" }, { text: "Nine" }))
  expect(is(plan(store, ["move 9 todo opus"]))[0]).toBe("refused: DEV-9 has claude on it, not opus")
  expect(is(plan(store, ["move 9 todo claude"]))[0]).toBe("do")
})

test("made already is never refused, closed or not: a milestone, a need, an assign on a Done issue", () => {
  const store = board(task("9", { status: "done", project: "screen", milestone: "v1", agent: "opus" }, { text: "Nine", task: { state: "completed", needs: ["5"] } }))
  expect(plan(store, ["milestone 9 v1", "move 9 done", "needs 9 +5", "needs 9 -1", "assign 9 opus"]).may).toBe("done")
})

test("a keeper's new issue or to-do goes in its own project only; a project the board doesn't have is refused", () => {
  const store = board()
  expect(file(store, ["new A thing"], { project: "other" })).toEqual({ refused: "you keep screen: a new issue or to-do you suggest goes there, not in other" })
  expect(file(store, ["new A thing"], { project: "nope", who: { by: "lead" } })).toEqual({ refused: "there's no project nope on the board" })
  expect(file(store, ["new A thing"], { project: "other", who: { by: "lead" } })).toMatchObject({ project: "other" })
})

test("a new issue's title in one project is another suggestion from the same title in another: its key, the open one, a drop", () => {
  const store = board(suggestion("50", ["new Update the deps"], { project: "screen" }), suggestion("51", ["todo Ask Sam"], { project: "screen", ended: "dropped" }))
  const lead: Who = { by: "lead" }
  expect(file(store, ["new Update the deps"])).toMatchObject({ open: { key: "DEV-50" } })
  expect(file(store, ["new Update the deps"], { who: lead, project: "other" })).toMatchObject({ project: "other" })
  expect(file(store, ["todo Ask Sam"])).toMatchObject({ refused: expect.stringContaining("Jacob dropped this") })
  expect(file(store, ["todo Ask Sam"], { who: lead, project: "other" })).toMatchObject({ project: "other" })
  expect(suggestionKey(parts("new A"), [], T, "screen")).not.toBe(suggestionKey(parts("new A"), [], T, "other"))
  // An issue's parts are the same whatever project is said.
  expect(suggestionKey(parts("assign 1 opus"), [], T, "screen")).toBe(suggestionKey(parts("assign 1 opus"), [], T, null))
})
