// DEV-1280: an agent reads its issue's thread (`issue thread`) and files issues (`issue new`),
// through the runner, with no board secret: the runner end to end over the fake board and fake Rex.

import {
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  fromBranch,
  parseNew,
  parseThread,
} from "../src/issue-args"
import {
  takeAnswer,
  writeAnswer,
} from "../src/requests"
import { Runner } from "../src/runner"
import { threadMarkdown } from "../src/thread"
import {
  FakeStore,
  type Labels,
  message,
  reply,
  task,
} from "./fakes"

const CONFIG = { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir() }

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

test("the branch names its issue when it's issue-<n>, and is sent by name otherwise", () => {
  expect(fromBranch("issue-12")).toEqual({ issue: "12" })
  expect(fromBranch("eng-482-add-a-retry")).toEqual({ issue: "", branch: "eng-482-add-a-retry" })
  expect(fromBranch("jacob/add-a-retry")).toEqual({ issue: "", branch: "jacob/add-a-retry" })
  expect(fromBranch("HEAD")).toEqual({ issue: "" }) // detached
  expect(fromBranch("")).toEqual({ issue: "" })
})

// ---- the thread as Markdown

const THREAD: { id: string; text: string; labels: Labels; at: string }[] = [
  { id: "11", text: "Please also file two follow-ups.", labels: {}, at: "2026-12-14T10:01:00.000Z" },
  { id: "12", text: "Done.", labels: { author: "claude", kind: "summary" }, at: "2026-12-14T10:02:00.000Z" },
  { id: "13", text: "**Approved** (review 1)\n\nA nit worth a ticket.", labels: { author: "reviewer", kind: "review", verdict: "approve" }, at: "2026-12-14T10:03:00.000Z" },
]
const replies = THREAD.map((r) => reply(r.id, r.text, r.labels, { at: r.at }))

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

// The board the runner answers from; the next message on it is #100. The threads hold the same three
// replies, each saying which issue it's on.
const world = () =>
  new FakeStore(
    [
      task("7", { status: "progress", agent: "claude", "rex.block": "block:a", project: "board", repo: "board-screen" }),
      task("8", { status: "review", agent: "pi", "rex.block": "block:b", "review.block": "block:rev", reviewer: "opus" }),
      task("9", { status: "done", agent: "pi" }, { text: "Issue 9" }),
      task("10", { status: "progress", parent: "7" }), // a sub-issue: its parent's project
      ...["7", "8", "9"].flatMap((id) => THREAD.map((r) => message(r.id, id, `${r.text} (on #${id})`, r.labels, { createdAt: r.at }))),
    ],
    { nextId: 100 },
  )

test("issue thread: the issue is worked out from the agent's pane, its reviewer's, else its branch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "thread-"))
  const store = world()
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

test("a branch with another name than issue-<n> finds the issue whose branch label it is (DEV-13335)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "thread-"))
  const store = new FakeStore([
    task("20", { status: "progress", agent: "claude", "rex.block": "block:a", branch: "add-a-retry" }, { text: "Add a retry" }),
    // A Done issue whose follow-up carries on on its branch: the follow-up's.
    task("21", { status: "done", branch: "fix-the-poll", followed: "22" }, { text: "Fix the poll" }),
    task("22", { status: "progress", branch: "fix-the-poll" }, { text: "Fix the poll, again" }),
    // A Done issue and an open one on the same name: the open one.
    task("23", { status: "done", branch: "tidy" }, { text: "Tidy once" }),
    task("24", { status: "progress", branch: "tidy" }, { text: "Tidy twice" }),
    task("25", { status: "progress", branch: "both" }),
    task("26", { status: "review", branch: "both" }),
  ])
  const r = new Runner(store, CONFIG, dir)
  const thread = async (id: string, branch: string, block?: string) => {
    await r.handle({ kind: "thread", issue: "", ...(block ? { block } : {}), branch, id })
    return takeAnswer(id, dir)
  }
  expect(await thread("b1", "add-a-retry")).toMatchObject({ ok: true, text: expect.stringContaining("# DEV-20: Add a retry") })
  // Out of its pane, in someone else's: still its branch.
  expect(await thread("b2", "add-a-retry", "block:elsewhere")).toMatchObject({ ok: true, text: expect.stringContaining("# DEV-20") })
  expect(await thread("b3", "fix-the-poll")).toMatchObject({ ok: true, text: expect.stringContaining("# DEV-22") })
  expect(await thread("b4", "tidy")).toMatchObject({ ok: true, text: expect.stringContaining("# DEV-24") })
  expect(await thread("b5", "both")).toEqual({ ok: false, error: "DEV-25, DEV-26 are all on branch both: run `issue` from your agent's pane" })
  expect(await thread("b6", "jacob/mine")).toEqual({ ok: false, error: "no issue is on branch jacob/mine" })
  expect(await thread("b7", "jacob/mine", "block:elsewhere")).toEqual({ ok: false, error: "no issue has the agent in block:elsewhere, and none is on branch jacob/mine" })
  // A hand-off by branch moves that issue on.
  await r.handle({ kind: "ready", issue: "", branch: "add-a-retry", text: "Done.", id: "b8" })
  expect(takeAnswer("b8", dir)).toMatchObject({ ok: true })
  expect(store.find("20")?.status).toBe("review")
})

test("issue new files in the issue's team and project, labelled from=, waiting on what it needs, noted in its thread, once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const store = world()
  const r = new Runner(store, CONFIG, dir)
  const req = { kind: "file" as const, issue: "", block: "block:a", id: "n1", title: "Follow  up\non it", body: " Why. ", status: "backlog" as const, needs: ["dev-8", "#10"] }
  await r.handle(req)
  await r.handle(req) // tried again: made once, noted once
  expect(store.created).toEqual([{ id: "100", text: "Follow up on it\n\nWhy.", labels: { status: "backlog", from: "DEV-7", project: "board", repo: "board-screen" }, needs: ["8", "10"], key: "file:n1" }])
  expect(store.posted).toEqual([{ id: "7", text: "filed DEV-100: Follow up on it", labels: { author: "claude", kind: "filed", filed: "100" }, key: "filed:n1" }])
  expect(takeAnswer("n1", dir)).toEqual({ ok: true, text: "filed DEV-100: Follow up on it (Backlog, project board)" })
})

test("issue new from a sub-issue takes its parent's project; from the reviewer's pane it's the reviewer's note", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const store = world()
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "10", id: "n2", title: "Sub", status: "todo" })
  expect(store.created[0]!.labels).toEqual({ status: "todo", from: "DEV-10", project: "board" })
  await r.handle({ kind: "file", issue: "", block: "block:rev", id: "n3", title: "A nit", status: "backlog" })
  expect(store.created[1]!.labels).toEqual({ status: "backlog", from: "DEV-8" })
  expect(store.posted.at(-1)).toMatchObject({ id: "8", labels: { author: "opus", kind: "filed" } })
})

test("issue new is refused for a done issue, an unknown need, and no title", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const store = world()
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "9", id: "d1", title: "Late", status: "backlog" })
  expect(takeAnswer("d1", dir)).toEqual({ ok: false, error: "DEV-9 is done, so nothing is filed from it" })
  await r.handle({ kind: "file", issue: "7", id: "d2", title: "X", status: "backlog", needs: ["DEV-404"] })
  expect(takeAnswer("d2", dir)).toEqual({ ok: false, error: "no issue DEV-404 on the board" })
  await r.handle({ kind: "file", issue: "7", id: "d3", title: "  ", status: "backlog" })
  expect(takeAnswer("d3", dir)).toMatchObject({ ok: false })
  expect(store.created).toEqual([])
  expect(existsSync(join(dir, "answers", "d1.json"))).toBe(false)
})

test("issue new says why when the board refuses it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "file-"))
  const store = world()
  store.board.refuse("create", "forbidden")
  const r = new Runner(store, CONFIG, dir)
  await r.handle({ kind: "file", issue: "7", id: "e1", title: "X", status: "backlog" })
  expect(takeAnswer("e1", dir)).toEqual({ ok: false, error: "couldn't create the issue: forbidden" })
})
