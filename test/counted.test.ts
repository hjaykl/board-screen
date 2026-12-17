// The counted rules (DEV-14023, src/counted.ts), pure, over plain issues: ready with nobody on it (and
// what it leaves out, room for none), waiting on a canceled issue, a parent whose sub-issues are done,
// and whether a part a rule filed still holds. The runner filing them is test/counted-runner.test.ts.

import {
  expect,
  test,
} from "bun:test"
import {
  canceledNeeds,
  type CountedFacts,
  doneParents,
  hasOpenSubs,
  heldNoLonger,
  readyUnassigned,
} from "../src/counted"
import {
  type Issue,
  subIssues,
  type TaskState,
} from "../src/model"
import { issue as make } from "./fakes"

let n = 0
/** In Todo, nobody on it, in project board, each made a second after the one before. */
const issue = (id: string, o: Partial<Issue> = {}): Issue => make(id, { project: "board", agent: null, createdAt: new Date(Date.parse("2026-12-14T10:00:00.000Z") + 1000 * n++).toISOString(), ...o })
const ids = (xs: Issue[]) => xs.map((i) => i.id)

function facts(o: { agents?: string[]; max?: number; states?: Record<string, TaskState>; reviewing?: string[]; dropped?: string[]; rank?: Record<string, number> } = {}): CountedFacts {
  const state = (id: string) => o.states?.[id] ?? "ready"
  return {
    hasAgent: (i) => (o.agents ?? []).includes(i.id),
    started: (i) => (o.agents ?? []).includes(i.id),
    openNeeds: (i) => i.needs.filter((x) => state(x) !== "completed"),
    failed: () => false,
    group: (i) => i.project ?? "dev",
    max: () => o.max ?? 3,
    reviewing: (i) => (o.reviewing ?? []).includes(i.id),
    taskState: state,
    dropped: (i) => (o.dropped ?? []).includes(i.id),
    ...(o.rank ? { rank: (i: Issue) => o.rank![i.id] ?? Infinity } : {}),
  }
}
const ready = (issues: Issue[], f = facts(), o: { suggested?: string[]; leaveOut?: string[] } = {}) => ids(readyUnassigned(issues, subIssues(issues), f, { suggested: new Set(o.suggested), leaveOut: new Set(o.leaveOut) }))

// ---- 1. ready, with nobody on it

test("ready with nobody on it: in Todo, nothing open in its way, nobody assigned, no agent", () => {
  expect(ready([issue("1")])).toEqual(["1"])
})

test("it leaves out what is assigned, has an agent, is in another column, or waits on something open", () => {
  const issues = [
    issue("1", { agent: "claude" }),
    issue("2"),
    issue("3", { status: "backlog" }),
    issue("4", { status: "progress" }),
    issue("5", { needs: ["90"] }),
    issue("6", { needs: ["91"] }),
  ]
  expect(ready(issues, facts({ agents: ["2"], states: { "91": "completed" } }))).toEqual(["6"])
})

test("a parent with open sub-issues is left out (DEV-16591), and one rule 3 suggests Done; one whose sub-issues are done is ready otherwise", () => {
  const open = [issue("1"), issue("2", { parent: "1", status: "backlog" })]
  expect(ready(open)).toEqual([])
  expect(hasOpenSubs(open[0]!, subIssues(open))).toBe(true)
  // Its sub-issues done: work of its own may be left (its branch not landed), unless rule 3 has it.
  const done = [issue("1"), issue("2", { parent: "1", status: "done" })]
  expect(ready(done)).toEqual(["1"])
  expect(ready(done, facts(), { leaveOut: ["1"] })).toEqual([])
  // A sub-issue canceled makes no parent.
  expect(ready([issue("1"), issue("2", { parent: "1", status: "canceled" })])).toEqual(["1"])
})

test("in the runner's start order: the current milestone's first, then oldest first", () => {
  const issues = [issue("1"), issue("2"), issue("3")]
  expect(ready(issues, facts({ rank: { "3": 0, "1": 1, "2": 1 } }))).toEqual(["3", "1", "2"])
})

test("only as many as the project has room for, once those at work and those about to start have theirs", () => {
  const issues = [issue("1", { status: "progress", agent: "claude" }), issue("2", { agent: "claude" }), issue("3"), issue("4"), issue("5", { project: "other" })]
  // agents=3: one at work, one about to start, room for one more here; the other project has its own.
  expect(ready(issues, facts({ agents: ["1"] }))).toEqual(["3", "5"])
})

test("room for none: nothing is suggested", () => {
  const issues = [issue("1", { status: "progress", agent: "claude" }), issue("2")]
  expect(ready(issues, facts({ agents: ["1"], max: 1 }))).toEqual([])
})

test("those suggested already hold their room first, and aren't given again", () => {
  // agents=1, DEV-2 suggested: DEV-1, earlier in start order, gets no room of its own.
  expect(ready([issue("1"), issue("2")], facts({ max: 1 }), { suggested: ["2"] })).toEqual([])
  expect(ready([issue("1"), issue("2"), issue("3")], facts({ max: 2 }), { suggested: ["3"] })).toEqual(["1"])
})

test("one whose start Jacob dropped is left out and holds no room", () => {
  expect(ready([issue("1"), issue("2")], facts({ max: 1, dropped: ["1"] }))).toEqual(["2"])
})

// ---- 2. waits on a canceled issue

test("waits on a canceled issue: in Todo or later, each canceled need; in Backlog it can wait", () => {
  const issues = [
    issue("1", { needs: ["80", "81"] }),
    issue("2", { status: "review", needs: ["80"] }),
    issue("3", { status: "backlog", needs: ["80"] }),
    issue("4", { status: "done", needs: ["80"] }),
    issue("5", { needs: ["81"] }),
  ]
  const found = canceledNeeds(issues, facts({ states: { "80": "canceled", "81": "ready" } }))
  expect(found.map((f) => [f.issue.id, f.needs])).toEqual([
    ["1", ["80"]],
    ["2", ["80"]],
  ])
})

// ---- 3. a parent whose sub-issues are done

test("a parent whose sub-issues are all done, open itself and not at work", () => {
  const issues = [issue("1"), issue("2", { parent: "1", status: "done" }), issue("3", { parent: "1", status: "done" }), issue("4", { parent: "1", status: "canceled" })]
  expect(ids(doneParents(issues, subIssues(issues), facts()))).toEqual(["1"])
})

test("it leaves out a parent with a sub-issue open, in progress or review, with its agent or a reviewer on it, done, or no parent at all", () => {
  const kids = (p: string, status: Issue["status"] = "done") => issue(`${p}0`, { parent: p, status })
  const issues = [
    issue("1"),
    kids("1", "review"),
    issue("2", { status: "progress", agent: "claude" }),
    kids("2"),
    issue("3", { status: "review" }),
    kids("3"),
    issue("4"),
    kids("4"),
    issue("5"),
    kids("5"),
    issue("6", { status: "done" }),
    kids("6"),
    issue("7"),
  ]
  expect(ids(doneParents(issues, subIssues(issues), facts({ agents: ["4"], reviewing: ["5"] })))).toEqual([])
})

// ---- whether a filed part still holds

test("a part a rule filed no longer holds once its rule doesn't", () => {
  const w = (issues: Issue[], states: Record<string, TaskState> = {}) => ({ taskState: (id: string) => states[id] ?? "ready", kids: subIssues(issues), keyOf: (id: string) => `DEV-${id}` })
  const one = issue("1")
  expect(heldNoLonger({ act: "assign", issue: "1", value: "claude" }, one, w([one]))).toBeNull()
  const back = issue("1", { status: "backlog" })
  expect(heldNoLonger({ act: "assign", issue: "1", value: "claude" }, back, w([back]))).toBe("DEV-1 is no longer in Todo")
  const waits = issue("1", { needs: ["9"] })
  expect(heldNoLonger({ act: "assign", issue: "1", value: "claude" }, waits, w([waits]))).toBe("DEV-1 waits on DEV-9")
  const parent = [issue("1"), issue("2", { parent: "1" })]
  expect(heldNoLonger({ act: "assign", issue: "1", value: "claude" }, parent[0]!, w(parent))).toBe("DEV-1 has open sub-issues now")
  const taken = issue("1", { agent: "opus" })
  expect(heldNoLonger({ act: "assign", issue: "1", value: "claude" }, taken, w([taken]))).toBe("DEV-1 has opus on it now")
  const backlog = issue("1", { status: "backlog", needs: ["9"] })
  expect(heldNoLonger({ act: "needs", issue: "1", value: "-9" }, backlog, w([backlog]))).toBe("DEV-1 is in Backlog, where it can wait")
  const working = issue("1", { status: "progress" })
  expect(heldNoLonger({ act: "move", issue: "1", value: "done" }, working, w([working]))).toBe("DEV-1's own work is in flight")
  expect(heldNoLonger({ act: "move", issue: "1", value: "done" }, one, w([one]))).toBeNull()
})
