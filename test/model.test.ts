import { describe, expect, test } from "bun:test"
import type { MessageView } from "@vercel/board"
import { ancestorIs, andList, blockedMark, family, foldRows, parentId, repoOf, subIssues, blockerChoices, branchOf, cantMove, filterValues, matchesQuery, needsCompleting, needsYou, newest, nextStatus, passes, projectRows, sessionName, splitText, toIssue, toProject, type Issue, type Team } from "../src/model"

const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
let v = 1
const msg = (o: Partial<MessageView> & { id: string }): MessageView =>
  ({ channel: "dev", text: "Title\nbody", re: null, labels: {}, deleted: false, createdAt: "2026-12-14T10:00:00Z", version: v++, author: null, by: { actor: "lab:user:jacob" }, ...o }) as unknown as MessageView
const task = (id: string, labels: Record<string, string> = {}, state = "ready") => msg({ id, labels, task: { state } as any })

test("a task root in a team's channel is an issue; others are not", () => {
  expect(toIssue(task("1", { status: "progress", project: "screen" }), [team])).toMatchObject({ key: "DEV-1", title: "Title", body: "body", status: "progress", project: "screen" })
  expect(toIssue(msg({ id: "2" }), [team])).toBeNull() // not a task
  expect(toIssue({ ...task("3"), channel: "work" } as MessageView, [team])).toBeNull() // not a team
  expect(toIssue({ ...task("4"), re: "1" } as MessageView, [team])).toBeNull() // a reply
})

test("status: unknown labels fall back to todo; a canceled task is canceled", () => {
  expect(toIssue(task("1", { status: "weird" }), [team])!.status).toBe("todo")
  expect(toIssue(task("1", { status: "progress" }, "canceled"), [team])!.status).toBe("canceled")
  expect(toIssue(task("1", { status: "review" }, "completed"), [team])!.status).toBe("done")
})

test("done is final: a done issue moves back nowhere, In Review is the last column out", () => {
  expect(nextStatus("done", -1)).toBe("done")
  expect(nextStatus("review", -1)).toBe("progress")
  expect(cantMove("done", "review")).toContain("follow-up issue")
  expect(cantMove("review", "progress")).toBeNull()
  expect(cantMove("todo", "done")).toBeNull()
})

test("andList: A, B and C", () => {
  expect([andList([]), andList(["A"]), andList(["A", "B"]), andList(["A", "B", "C"])]).toEqual(["", "A", "A and B", "A, B and C"])
})

test("an issue in Done needs its task completed until it's completed (or canceled)", () => {
  expect(needsCompleting("done", "ready")).toBe(true)
  expect(needsCompleting("done", "waiting")).toBe(true)
  expect(needsCompleting("done", "completed")).toBe(false)
  expect(needsCompleting("done", "canceled")).toBe(false)
  expect(needsCompleting("review", "ready")).toBe(false)
  expect(needsCompleting("done", null)).toBe(false)
})

test("the newer view of a message wins, whatever order they arrive in", () => {
  const known = new Map<string, MessageView>()
  const a = { ...task("1", { status: "todo" }), version: 5 } as MessageView
  const b = { ...task("1", { status: "done" }), version: 9 } as MessageView
  newest(known, [b])
  expect(newest(known, [a])).toBe(false)
  expect(known.get("1")!.labels.status).toBe("done")
})

test("needs you: turns that ended and reviews, oldest first, never done work", () => {
  const issues = [
    toIssue({ ...task("1", { waiting: "you" }), createdAt: "2026-12-14T12:00:00Z" } as MessageView, [team])!,
    toIssue({ ...task("2", { status: "review" }), createdAt: "2026-12-14T09:00:00Z" } as MessageView, [team])!,
    toIssue(task("3", { status: "done", waiting: "you" }), [team])!,
    toIssue(task("4"), [team])!,
  ]
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind])).toEqual([["2", "review"], ["1", "reply"]])
})

test("needs you: a Done issue's brought-back agent's answer (DEV-828), though it stays Done", () => {
  const issues = [
    toIssue({ ...task("5", { status: "done", back: "yes", waiting: "you", "waiting.at": "2026-12-14T13:00:00Z" }) } as MessageView, [team])!,
    toIssue(task("6", { status: "done", back: "yes" }), [team])!, // still working, or he answered
  ]
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind, n.since])).toEqual([["5", "answer", "2026-12-14T13:00:00Z"]])
})

test("needs you: a Done issue whose clear-up was refused, until it goes; not while its agent is at it (DEV-10120)", () => {
  const left = { status: "done", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T14:00:00Z" }
  const rows = (labels: Record<string, string>) => needsYou([toIssue(task("7", labels), [team])!]).map((n) => [n.kind, n.since])
  expect(rows(left)).toEqual([["leftover", "2026-12-14T14:00:00Z"]])
  expect(rows({ ...left, "turn.at": "2026-12-14T15:00:00Z" })).toEqual([])
  expect(rows({ ...left, back: "yes", waiting: "you", "waiting.at": "2026-12-14T16:00:00Z" })).toEqual([["answer", "2026-12-14T16:00:00Z"]])
  expect(rows({ ...left, status: "progress" })).toEqual([])
})

test("projects: counted from their top-level issues; finished ones drop out", () => {
  const p1 = toProject(msg({ id: "10", text: "Board screen\nA TUI", labels: { kind: "project", project: "screen" } }), msg({ id: "11", re: "10", text: "Going well" }))!
  const p2 = toProject(msg({ id: "20", text: "Old", labels: { kind: "project", project: "old" } }), null)!
  expect(p1).toMatchObject({ name: "Board screen", about: "A TUI", update: "Going well" })
  const issues = [
    toIssue(task("1", { project: "screen", status: "done" }), [team])!,
    toIssue(task("2", { project: "screen", waiting: "you" }), [team])!,
    toIssue(task("3", { project: "screen", parent: "2" }), [team])!, // a sub-issue: not counted
    toIssue(task("4", { project: "old", status: "done" }), [team])!,
  ]
  const rows = projectRows([p1, p2], issues, new Set(["2"]))
  expect(rows.map((r) => [r.project.slug, r.done, r.total, r.youCount, r.working])).toEqual([["screen", 1, 2, 1, 1]])
})

test("moving between columns stops at the ends", () => {
  expect(nextStatus("todo", 1)).toBe("progress")
  expect(nextStatus("done", 1)).toBe("done")
  expect(nextStatus("backlog", -1)).toBe("backlog")
  expect(splitText("  One\n\nTwo  ")).toEqual({ title: "One", body: "Two" })
})

test("an issue's agent works in its project's Rex session, else its parent's project's, else its team's", () => {
  const issue = (labels: Record<string, string>) => toIssue(task("7", labels), [team])!
  expect(sessionName(issue({ project: "board-screen" }))).toBe("board-screen")
  expect(sessionName(issue({ parent: "3" }), issue({ project: "board-screen" }))).toBe("board-screen")
  expect(sessionName(issue({}))).toBe("dev")
})

test("an issue's branch is issue-<n>, from an id or a key", () => {
  expect(branchOf("94")).toBe("issue-94")
  expect(branchOf("DEV-94")).toBe("issue-94")
})

test("blocked: ⊘ and the one issue it waits on, or how many; nothing once done", () => {
  const wait = (id: string, needs: string[], labels: Record<string, string> = {}) => toIssue(msg({ id, labels, task: { state: "waiting", needs } as any }), [team])!
  const key = (id: string) => `DEV-${id}`
  expect(blockedMark(wait("5", ["2"]), key)).toBe("⊘ DEV-2")
  expect(blockedMark(wait("5", ["2", "3"]), key)).toBe("⊘ 2")
  expect(blockedMark(wait("5", ["2"], { status: "done" }), key)).toBeNull()
  // A ready task's needs have all completed: it waits on nothing, though it keeps the list.
  const ready = toIssue(msg({ id: "6", task: { state: "ready", needs: ["2"] } as any }), [team])!
  expect([ready.needs, ready.blockedBy, blockedMark(ready, key)]).toEqual([["2"], [], null])
})

test("the B picker offers its blockers first, then matches by number or title; never itself or canceled", () => {
  const i = (id: string, text: string, state = "ready", labels: Record<string, string> = {}, needs: string[] = []) => toIssue(msg({ id, text, labels, task: { state, needs } as any }), [team])!
  const issues = [
    i("12", "Message field"),
    i("13", "Board loads", "completed"),
    i("14", "Message history", "canceled"),
    i("15", "Blockers mark", "waiting", {}, ["12"]),
    i("120", "Thread lines"),
  ]
  const self = issues[3]!
  expect(blockerChoices(issues, self, "").map((x) => x.id)).toEqual(["12", "120"]) // its blocker, then the rest newest first; not done 13, canceled 14 or itself
  expect(blockerChoices(issues, self, "12").map((x) => x.id)).toEqual(["12", "120"])
  expect(blockerChoices(issues, self, "DEV-120").map((x) => x.id)).toEqual(["120"])
  expect(blockerChoices(issues, self, "thread").map((x) => x.id)).toEqual(["120"])
  expect(blockerChoices(issues, self, "message").map((x) => x.id)).toEqual(["12"])
})

describe("the filter row", () => {
  const teams = [{ channel: "dev", key: "DEV", name: "Dev" }, { channel: "home", key: "HOME", name: "Home" }]
  const issue = (id: string, title: string, o: Partial<Issue> = {}): Issue => ({ id, key: `DEV-${id}`, team: teams[0]!, title, body: "", status: "todo", project: null, repo: null, agent: null, parent: null, waitingYou: false, waitingSince: null, back: false, leftover: null, review: null, merging: false, approved: null, stuck: null, turnAt: null, needs: [], blockedBy: [], createdAt: "2026-12-14T10:00:00.000Z", version: 1, ...o })
  const none = { team: null, project: null, repo: null, query: "" }

  test("a search matches a number from the start, a key, or every word of the title", () => {
    const i = issue("92", "Search and the filter row")
    for (const q of ["", "92", "9", "#92", "DEV-92", "dev-92", "filter search", "ROW"]) expect(matchesQuery(i, q)).toBe(true)
    for (const q of ["2", "93", "filter sort"]) expect(matchesQuery(i, q)).toBe(false)
  })

  test("team, project and repo each narrow it; a sub-issue takes its parent's project and repo", () => {
    const parent = issue("1", "Parent", { project: "screen", repo: "board-screen" })
    const child = issue("2", "Child", { parent: "1" })
    const other = issue("3", "Other", { team: teams[1]!, project: "lab" })
    expect(passes(parent, { ...none, project: "screen", repo: "board-screen" })).toBe(true)
    expect(passes(child, { ...none, project: "screen" }, parent)).toBe(true)
    expect(passes(child, { ...none, repo: "board-screen" })).toBe(false)
    expect(passes(other, { ...none, team: "DEV" })).toBe(false)
    expect(passes(other, { ...none, team: "HOME", project: "lab" })).toBe(true)
  })

  test("its values: teams, projects by name then loose slugs, repos from the config and issues", () => {
    const projects = [{ slug: "screen", id: "9", name: "Board screen", about: "", branch: null, update: null, updateAt: null }]
    const issues = [issue("1", "a", { project: "lab", repo: "lab" }), issue("2", "b", { project: "screen" })]
    expect(filterValues("team", issues, projects, teams, []).map((v) => v.name)).toEqual(["Dev", "Home"])
    expect(filterValues("project", issues, projects, teams, [])).toEqual([{ value: "screen", name: "Board screen" }, { value: "lab", name: "lab" }])
    expect(filterValues("repo", issues, projects, teams, ["dotfiles", "lab"]).map((v) => v.value)).toEqual(["dotfiles", "lab"])
  })
})

describe("sub-issues and folds", () => {
  const issue = (id: string, o: Partial<Issue> = {}): Issue => ({ id, key: `DEV-${id}`, team, title: `Issue ${id}`, body: "", status: "todo", project: null, repo: null, agent: null, parent: null, waitingYou: false, waitingSince: null, back: false, leftover: null, review: null, merging: false, approved: null, stuck: null, turnAt: null, needs: [], blockedBy: [], createdAt: "2026-12-14T10:00:00.000Z", version: 1, ...o })
  const parent = issue("10", { status: "progress" })
  const kids = [issue("13", { parent: "10" }), issue("11", { parent: "10", status: "done" }), issue("12", { parent: "10", status: "progress" }), issue("14", { parent: "10", status: "canceled" })]
  const all = [parent, ...kids, issue("20")]

  test("a parent label is the parent's id, given as an id or a key", () => {
    expect(parentId("10")).toBe("10")
    expect(parentId("DEV-10")).toBe("10")
    expect(parentId(undefined)).toBe(null)
    expect(toIssue(task("11", { parent: "DEV-10" }), [team])!.parent).toBe("10")
  })

  test("a parent's sub-issues, oldest first, canceled ones aside", () => {
    const m = subIssues(all)
    expect(m.get("10")!.map((i) => i.id)).toEqual(["11", "12", "13"])
    expect(m.has("20")).toBe(false)
  })

  test("a parent counts its sub-issues done, and says when it or any of them waits for Jacob", () => {
    const m = subIssues(all)
    expect(family(parent, m, new Set())).toEqual({ done: 1, total: 3, you: false })
    expect(family(parent, m, new Set(["13"]))!.you).toBe(true)
    expect(family(parent, m, new Set(["10"]))!.you).toBe(true)
    expect(family(issue("20"), m, new Set())).toBe(null)
  })

  test("a fold opens in place: an open parent's sub-issues under it, one level deeper, whatever their status", () => {
    const m = subIssues([...all, issue("15", { parent: "12" })])
    expect(foldRows([parent, issue("20")], m, new Set()).map((r) => r.issue.id)).toEqual(["10", "20"])
    expect(foldRows([parent, issue("20")], m, new Set(["10"])).map((r) => `${r.issue.id}:${r.depth}`)).toEqual(["10:0", "11:1", "12:1", "13:1", "20:0"])
    expect(foldRows([parent], m, new Set(["10", "12"])).map((r) => `${r.issue.id}:${r.depth}`)).toEqual(["10:0", "11:1", "12:1", "15:2", "13:1"])
  })

  test("a sub-issue works in its own repo, else its parent's, else its grandparent's", () => {
    const byId = new Map([issue("1", { repo: "lab" }), issue("2", { parent: "1" }), issue("3", { parent: "2" }), issue("4", { parent: "1", repo: "other" })].map((i) => [i.id, i]))
    expect(repoOf(byId.get("3")!, byId)).toBe("lab")
    expect(repoOf(byId.get("4")!, byId)).toBe("other")
    expect(repoOf(issue("9"), byId)).toBe(null)
  })

  test("an issue's ancestors are walked up, and a parent label that loops stops", () => {
    const byId = new Map([...all, issue("15", { parent: "12" })].map((i) => [i.id, i]))
    expect(ancestorIs(byId.get("15")!, byId, (p) => p.id === "10")).toBe(true)
    expect(ancestorIs(byId.get("10")!, byId, () => true)).toBe(false)
    const loop = new Map([issue("1", { parent: "2" }), issue("2", { parent: "1" })].map((i) => [i.id, i]))
    expect(ancestorIs(loop.get("1")!, loop, (p) => p.id === "3")).toBe(false)
  })
})
