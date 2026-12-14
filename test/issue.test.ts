// DEV-1280: an agent reads its issue's thread (`issue thread`) and files issues (`issue new`),
// through the runner, with no board secret.

import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseNew, parseThread } from "../src/issue-args"
import type { Reply, Team } from "../src/model"
import { takeAnswer, writeAnswer } from "../src/requests"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { threadMarkdown } from "../src/thread"

const CONFIG = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }
const team: Team = { channel: "dev", key: "DEV", name: "Dev" }

// ---- what the CLI is given

test("issue new reads a title, a body, a status and what it needs; Backlog by default", async () => {
  expect(await parseNew(["Fix", "the", "thing"])).toEqual({ title: "Fix the thing", status: "backlog", needs: [] })
  expect(await parseNew(["Fix it", "--body", "Because.", "--status", "Todo", "--needs", "DEV-3,DEV-4", "--needs=#5"])).toEqual({ title: "Fix it", body: "Because.", status: "todo", needs: ["DEV-3", "DEV-4", "#5"] })
  expect(await parseNew(["Fix it", "--body", "-"], async () => "From stdin\n")).toMatchObject({ body: "From stdin" })
  expect(await parseNew([])).toBe("new needs a title")
  expect(await parseNew(["x", "--status", "progress"])).toContain("backlog or todo")
  expect(await parseNew(["x", "--needs", "the other one"])).toContain("issue keys")
  expect(await parseNew(["x", "--body"])).toContain("needs a value")
  expect(await parseNew(["x", "--label", "y"])).toContain("no option --label")
})

test("issue thread takes only --since", () => {
  expect(parseThread([])).toEqual({})
  expect(parseThread(["--since", "#42"])).toEqual({ since: "42" })
  expect(parseThread(["--since=42"])).toEqual({ since: "42" })
  expect(typeof parseThread(["all"])).toBe("string")
})

// ---- the thread as Markdown

const reply = (id: string, who: string, text: string, more: Partial<Reply> = {}): Reply => ({ id, who, agent: who !== "jacob", kind: null, text, at: "2026-12-14T10:0" + id.slice(-1) + ":00.000Z", version: 1, ...more })
const replies = [
  reply("11", "jacob", "Please also file two follow-ups."),
  reply("12", "claude", "Done.", { kind: "summary", summary: true }),
  reply("13", "reviewer", "**Approved** (review 1)\n\nA nit worth a ticket.", { kind: "review", verdict: "approve" }),
]

test("the thread is Markdown, each message under who wrote it, its ID, and what it is", () => {
  const md = threadMarkdown({ key: "DEV-7", title: "Do it", body: "The details.", status: "review" }, replies)
  expect(md).toStartWith("# DEV-7: Do it\n\nStatus: review\n\nThe details.")
  expect(md).toContain("## jacob · 2026-12-14 10:01 UTC · #11\n\nPlease also file two follow-ups.")
  expect(md).toContain("## claude (hand-off) · ")
  expect(md).toContain("## reviewer (review: approve) · 2026-12-14 10:03 UTC · #13\n\n**Approved**")
})

test("--since shows only what came after that message", () => {
  const issue = { key: "DEV-7", title: "Do it", body: "", status: "review" as const }
  const md = threadMarkdown(issue, replies, "12")
  expect(md).not.toContain("# DEV-7")
  expect(md).not.toContain("#12")
  expect(md).toContain("#13")
  expect(threadMarkdown(issue, replies, "13")).toBe("(nothing in DEV-7's thread after #13)")
})

// ---- the runner's answers

test("an answer is taken once, and one left unread for long is cleared", () => {
  const dir = mkdtempSync(join(tmpdir(), "answers-"))
  writeAnswer("a1", { ok: true, text: "hi" }, dir)
  expect(takeAnswer("a1", dir)).toEqual({ ok: true, text: "hi" })
  expect(takeAnswer("a1", dir)).toBeNull()
  writeAnswer("old", { ok: false, error: "x" }, dir)
  writeAnswer("new", { ok: true, text: "y" }, dir, Date.now() + 11 * 60_000)
  expect(readdirSync(join(dir, "answers"))).toEqual(["new.json"])
})

type Labels = Record<string, string>
type FakeIssue = { id: string; status: string; labels: Labels; title?: string }
function fakeStore(issues: FakeIssue[], projects: Record<string, Labels> = {}) {
  const made: { title: string; labels: Labels; o: { needs?: string[]; key?: string } }[] = []
  const posted: { id: string; text: string; labels?: Labels; key: string }[] = []
  const keys = new Set<string>()
  const view = (i: FakeIssue) => ({ id: i.id, key: `DEV-${i.id}`, team, title: i.title ?? `Issue ${i.id}`, body: "", status: i.status, agent: i.labels.agent ?? null, project: i.labels.project ?? null, parent: i.labels.parent ?? null })
  const store = {
    error: null as string | null,
    issues: () => issues.map(view),
    labelOf: (id: string, k: string) => issues.find((i) => i.id === id)?.labels[k] ?? null,
    projectLabel: (slug: string | null, k: string) => (slug ? (projects[slug]?.[k] ?? null) : null),
    thread: async (id: string) => replies.map((r) => ({ ...r, text: `${r.text} (on #${id})` })),
    async createIssue(_t: Team, title: string, labels: Labels, o: { needs?: string[]; key?: string } = {}) {
      const again = made.find((m) => m.o.key === o.key)
      if (!again) made.push({ title, labels, o })
      const id = String(100 + made.findIndex((m) => m.o.key === o.key))
      return { ...view({ id, status: labels.status!, labels }), key: `DEV-${id}` }
    },
    async reply(id: string, text: string, labels: Labels | undefined, key: string) {
      if (!keys.has(key)) posted.push({ id, text, labels, key })
      keys.add(key)
      return { id: "m" }
    },
    async label() {},
  }
  return { store: store as unknown as Store, made, posted }
}

const ISSUES = (): FakeIssue[] => [
  { id: "7", status: "progress", labels: { agent: "claude", "rex.block": "block:a", project: "board", repo: "board-screen" } },
  { id: "8", status: "review", labels: { agent: "pi", "rex.block": "block:b", "review.block": "block:rev", reviewer: "opus" } },
  { id: "9", status: "done", labels: { agent: "pi" } },
  { id: "10", status: "progress", labels: { parent: "7" } }, // a sub-issue: its parent's project
]

test("issue thread: the issue is worked out from the agent's pane, its reviewer's, else its branch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "thread-"))
  const { store } = fakeStore(ISSUES())
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "thread", issue: "", block: "block:a", id: "t1" })
  expect(takeAnswer("t1", dir)).toMatchObject({ ok: true, text: expect.stringContaining("(on #7)") })
  await r.handle({ kind: "thread", issue: "", block: "block:rev", id: "t2", since: "12" })
  const a = takeAnswer("t2", dir) as { ok: true; text: string }
  expect(a.text).toContain("(on #8)")
  expect(a.text).not.toContain("#12")
  // Not in an agent's pane (the pane is someone else's): its branch, issue-9.
  await r.handle({ kind: "thread", issue: "9", block: "block:elsewhere", id: "t3" })
  expect(takeAnswer("t3", dir)).toMatchObject({ ok: true, text: expect.stringContaining("# DEV-9: Issue 9") })
  await r.handle({ kind: "thread", issue: "", block: "block:elsewhere", id: "t4" })
  expect(takeAnswer("t4", dir)).toEqual({ ok: false, error: "no issue has the agent in block:elsewhere" })
})

test("issue new files in the issue's team and project, labelled from=, waiting on what it needs, noted in its thread, once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const { store, made, posted } = fakeStore(ISSUES())
  const r = new Runner(store, CONFIG, dir)
  const req = { kind: "file" as const, issue: "", block: "block:a", id: "n1", title: "Follow  up\non it", body: " Why. ", status: "backlog" as const, needs: ["dev-8", "#10"] }
  await r.handle(req)
  await r.handle(req) // tried again: made once, noted once
  expect(made).toEqual([{ title: "Follow up on it\n\nWhy.", labels: { status: "backlog", from: "DEV-7", project: "board", repo: "board-screen" }, o: { needs: ["8", "10"], key: "file:n1" } }])
  expect(posted).toEqual([{ id: "7", text: "filed DEV-100: Follow up on it", labels: { author: "claude", kind: "filed", filed: "100" }, key: "filed:n1" }])
  expect(takeAnswer("n1", dir)).toEqual({ ok: true, text: "filed DEV-100: Follow up on it (Backlog, project board)" })
})

test("issue new from a sub-issue takes its parent's project; from the reviewer's pane it's the reviewer's note", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const { store, made, posted } = fakeStore(ISSUES())
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "10", id: "n2", title: "Sub", status: "todo" })
  expect(made[0]!.labels).toEqual({ status: "todo", from: "DEV-10", project: "board" })
  await r.handle({ kind: "file", issue: "", block: "block:rev", id: "n3", title: "A nit", status: "backlog" })
  expect(made[1]!.labels).toEqual({ status: "backlog", from: "DEV-8" })
  expect(posted.at(-1)).toMatchObject({ id: "8", labels: { author: "opus", kind: "filed" } })
})

test("issue new is refused for a done issue, an unknown need, and no title", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const { store, made } = fakeStore(ISSUES())
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "9", id: "d1", title: "Late", status: "backlog" })
  expect(takeAnswer("d1", dir)).toEqual({ ok: false, error: "DEV-9 is done, so nothing is filed from it" })
  await r.handle({ kind: "file", issue: "7", id: "d2", title: "X", status: "backlog", needs: ["DEV-404"] })
  expect(takeAnswer("d2", dir)).toEqual({ ok: false, error: "no issue DEV-404 on the board" })
  await r.handle({ kind: "file", issue: "7", id: "d3", title: "  ", status: "backlog" })
  expect(takeAnswer("d3", dir)).toMatchObject({ ok: false })
  expect(made).toEqual([])
  expect(existsSync(join(dir, "answers", "d1.json"))).toBe(false)
})

test("issue new says why when the board refuses it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const { store } = fakeStore(ISSUES())
  ;(store as any).createIssue = async () => (((store as any).error = "couldn't create the issue: forbidden"), null)
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "7", id: "e1", title: "X", status: "backlog" })
  expect(takeAnswer("e1", dir)).toEqual({ ok: false, error: "couldn't create the issue: forbidden" })
  expect(store.error).toBeNull()
})
