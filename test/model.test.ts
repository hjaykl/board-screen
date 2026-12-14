import { expect, test } from "bun:test"
import type { MessageView } from "@vercel/board"
import { branchOf, cantMove, needsCompleting, needsYou, unblocked, newest, nextStatus, projectRows, sessionName, splitText, toIssue, toProject, type Team } from "../src/model"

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

test("an issue in Done needs its task completed until it's completed (or canceled)", () => {
  expect(needsCompleting("done", "ready")).toBe(true)
  expect(needsCompleting("done", "waiting")).toBe(true)
  expect(needsCompleting("done", "completed")).toBe(false)
  expect(needsCompleting("done", "canceled")).toBe(false)
  expect(needsCompleting("review", "ready")).toBe(false)
  expect(needsCompleting("done", null)).toBe(false)
})

test("a task is free once none of what it needs is open", () => {
  const completed = new Set(["1", "2"])
  expect(unblocked(["1", "2"], (n) => completed.has(n))).toBe(true)
  expect(unblocked(["1", "3"], (n) => completed.has(n))).toBe(false)
  expect(unblocked([], () => false)).toBe(true)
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
