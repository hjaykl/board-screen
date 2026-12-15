// Agent review: the verdict, where it sends the issue, and the runner's rounds (Rex, git and the
// board faked: no network, no panes).
import { expect, test } from "bun:test"
import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Issue, Reply } from "../src/model"
import { needsYou } from "../src/model"
import { askedNote, cantReview, next, parseVerdict, reviewBrief, stageAfter, stagesOf, verdictText } from "../src/review"

test("a verdict is its VERDICT line; the rest are its findings", () => {
  expect(parseVerdict("VERDICT: approve\nTests pass.")).toEqual({ verdict: "approve", findings: "Tests pass." })
  expect(parseVerdict("Looked at it.\n\n**VERDICT: changes**\n- src/a.ts:3 off by one")).toEqual({ verdict: "changes", findings: "Looked at it.\n\n- src/a.ts:3 off by one" })
  expect(parseVerdict("verdict: Changes requested\n- x").verdict).toBe("changes")
  expect(parseVerdict("Seems fine to me")).toEqual({ verdict: "unclear", findings: "Seems fine to me" })
  expect(parseVerdict("VERDICT: maybe\nhmm").verdict).toBe("unclear")
})

test("changes go to the worker for one more round, then to Jacob; approval goes to Jacob", () => {
  const changes = { verdict: "changes" as const, findings: "- x" }
  expect(next(changes, 1, true)).toBe("worker")
  expect(next(changes, 2, true)).toBe("you")
  expect(next(changes, 1, false)).toBe("you") // no worker to send them to
  expect(next({ verdict: "approve", findings: "" }, 1, true)).toBe("you")
  expect(next({ verdict: "unclear", findings: "?" }, 1, true)).toBe("you")
  expect(verdictText(changes, 2, "you")).toContain("no agreement after 2 reviews")
})

test("a project's stages: agent and you on unless off, team off unless on; off ones are skipped", () => {
  const s = (labels: Record<string, string>) => stagesOf((k) => labels[k] ?? null)
  expect(s({})).toEqual({ agent: true, you: true, team: false })
  expect(s({ "review.agent": "off", "review.you": "false", "review.team": "pr" })).toEqual({ agent: false, you: false, team: true })
  expect(stageAfter(null, s({}))).toBe("agent")
  expect(stageAfter("agent", s({}))).toBe("you")
  expect(stageAfter("you", s({}))).toBe("land")
  expect(stageAfter(null, s({ "review.agent": "off" }))).toBe("you")
  expect(stageAfter("agent", s({ "review.you": "off", "review.team": "on" }))).toBe("team")
  expect(stageAfter(null, s({ "review.agent": "off", "review.you": "off" }))).toBe("land") // all off: straight to Done
})

const issue = (extra: Partial<Issue> = {}): Issue =>
  ({ id: "9", key: "DEV-9", title: "Do the thing", body: "Details", status: "progress", project: null, agent: "claude", parent: null, waitingYou: false, waitingSince: null, review: null, createdAt: "2026-12-14T10:00:00Z", version: 1, team: { channel: "dev", key: "DEV", name: "Dev" }, ...extra }) as Issue

test("the reviewer's brief has the issue and Jacob's words, not the worker's replies", () => {
  const replies: Reply[] = [
    { id: "1", who: "jacob", agent: false, kind: null, text: "Use the runner.", at: "", version: 1 },
    { id: "2", who: "claude", agent: true, kind: null, text: "Done, it's great.", at: "", version: 1 },
  ]
  const b = reviewBrief({ issue: issue(), replies, branch: "issue-9", base: "main", round: 1 })
  expect(b).toContain("Details")
  expect(b).toContain("Use the runner.")
  expect(b).not.toContain("it's great")
  expect(b).toContain("git diff main...HEAD")
  expect(b).toContain("VERDICT: approve")
  const b2 = reviewBrief({ issue: issue(), replies, branch: "issue-9", base: "main", round: 2, last: { findings: "- fix a", answer: "fixed a" } })
  expect(b2).toContain("review 2 of 2")
  expect(b2).toContain("fixed a")
})

test("an issue a reviewer has isn't Jacob's review yet", () => {
  expect(needsYou([issue({ status: "review", review: "agent" })])).toEqual([])
  expect(needsYou([issue({ status: "review", review: "you", waitingYou: true, waitingSince: "x" })]).map((n) => n.kind)).toEqual(["review"])
})

// ---- the runner, end to end with fakes

const calls: { spawn: any[]; send: any[]; closed: string[] } = { spawn: [], send: [], closed: [] }
let rows: any[] = []
let answers: Record<string, string> = {}
// What the runner asks Rex, faked (its RunnerDeps): passed to each Runner, so nothing is mocked for
// the other test files.
const rex = {
  listAgents: async () => rows,
  answer: async (b: string) => answers[b] ?? "",
  spawn: async (o: any) => (calls.spawn.push(o), { block_id: `block:rev${calls.spawn.length}`, session_id: "s" }),
  closeTab: async (b: string) => (calls.closed.push(b), true),
  paneExists: async () => true,
  deliver: async (row: { block_id: string }, text: string) => void calls.send.push({ b: row.block_id, text }),
}
// A real repo whose issue-9 worktree already exists (git is real here, as in worktrees.test.ts).
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "review-repo-"))
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  const wt = join(dir, "..", `${dir.split("/").pop()}-issue-9`)
  git("worktree", "add", "-q", "-b", "issue-9", wt)
  return { dir, wt: realpathSync(wt) }
}

// A commit on issue-9: work to review.
function work(r: { wt: string }) {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
}

class FakeStore {
  labels: Record<string, string> = { status: "progress", agent: "claude", "rex.block": "block:w", branch: "issue-9" }
  posted: { text: string; labels?: Record<string, string> }[] = []
  error: string | null = null
  issues = () => [issue({ status: this.labels.status as any, review: this.labels.review ?? null })]
  project: Record<string, string> = {} // the project root's labels: its settings
  labelOf = (_id: string, k: string) => this.labels[k] ?? null
  projectLabel = (_slug: string | null, k: string) => this.project[k] ?? null
  taskState = () => "ready"
  openNeeds = () => []
  label = async (_id: string, set: Record<string, string>, unset: string[] = []) => {
    Object.assign(this.labels, set)
    for (const k of unset) delete this.labels[k]
  }
  reply = async (_id: string, text: string, labels?: Record<string, string>) => (this.posted.push({ text, labels }), { id: "r" })
  thread = async (): Promise<Reply[]> => this.posted.map((p, i) => ({ id: String(i), who: p.labels?.author ?? "jacob", agent: !!p.labels?.author, kind: p.labels?.kind ?? null, text: p.text, at: "", version: 1 }))
}

function setup() {
  calls.spawn.length = calls.send.length = calls.closed.length = 0
  answers = {}
  const dir = mkdtempSync(join(tmpdir(), "review-"))
  const store = new FakeStore()
  const r = repo()
  return { dir, store, r, config: { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: r.dir } }
}
const later = () => new Date(Date.now() + 1000).toISOString()
// The runner acts on a turn's end in the background: wait until it has.
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(10)
}

test("R asks the reviewer now, in the issue's worktree", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  work(r)
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", cwd: r.dir }, dir)
  await runner.tick()
  expect(calls.spawn[0]).toMatchObject({ profile: { agent: "pi" }, label: "DEV-9 review" })
  expect(realpathSync(calls.spawn[0].cwd)).toBe(r.wt)
  expect(calls.spawn[0].brief).toContain("git diff main...HEAD")
  expect(store.labels).toMatchObject({ review: "agent", "review.block": "block:rev1", "review.round": "1", status: "review", reviewer: "reviewer" })
})

// DEV-10450: R on an issue nobody worked on moved it to In Review, and on a Done one back into review.
test("R with nothing to review, or on an issue that isn't being worked on, starts and moves nothing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue, readStatus } = await import("../src/requests")
  const ask = async (status: string, o: { commit?: boolean; branch?: string } = {}) => {
    const { dir, store, r, config } = setup()
    if (o.commit) work(r)
    store.labels = { status, ...(o.branch ? { branch: o.branch } : {}) }
    const before = { ...store.labels }
    const runner = new Runner(store as any, config, dir, undefined, rex)
    rows = []
    enqueue({ kind: "review", issue: "9", cwd: r.dir }, dir)
    await runner.tick()
    expect(calls.spawn).toHaveLength(0)
    expect(store.labels).toEqual(before)
    return readStatus(dir)?.error
  }
  expect(await ask("progress", { branch: "issue-9" })).toContain("DEV-9 has nothing to review yet (no commits on issue-9 that aren't on main)")
  expect(await ask("backlog", { branch: "issue-1" })).toContain("DEV-9 has nothing to review yet (no commits on issue-1)")
  expect(await ask("backlog", { commit: true })).toContain("DEV-9 is in Backlog")
  expect(await ask("done", { branch: "issue-9" })).toContain("DEV-9 is Done: its work is on main")
})

test("what can be reviewed: work In Progress or In Review", () => {
  const w = (commits: number, exists = true) => ({ branch: "issue-9", base: "main", exists, commits })
  const on = (status: Issue["status"], work: Parameters<typeof cantReview>[1]) => cantReview(issue({ status }), work)
  expect(on("progress", w(2))).toBeNull()
  expect(on("review", w(1))).toBeNull()
  expect(on("backlog", w(0, false))).toBe("DEV-9 has nothing to review yet (no commits on issue-9)")
  expect(on("review", w(0))).toBe("DEV-9 has nothing to review yet (no commits on issue-9 that aren't on main)")
  expect(on("todo", w(1))).toBe("DEV-9 is in Todo: a review is for work In Progress or In Review")
  expect(on("done", w(0))).toBe("DEV-9 is Done: its work is on main")
  expect(on("done", w(3))).toBe("DEV-9 is Done: more work is a follow-up issue, reviewed there") // its branch was never landed
  expect(on("canceled", w(1))).toContain("canceled")
  expect(on("progress", null)).toContain("isn't a git repo")
})

test("a hand-off starts the review; changes go to the worker; its next hand-off is review 2; then it's Jacob's", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const runner = new Runner(store as any, config, dir, undefined, rex)
  store.labels["turn.at"] = new Date().toISOString()

  // The worker hands off during its turn: summary posted, review 1 starts.
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did the thing.", id: "h1" }, dir)
  await runner.tick()
  expect(store.posted.at(-1)).toMatchObject({ text: "Did the thing.", labels: { kind: "summary" } })
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).not.toContain("Did the thing.") // a fresh context: not the worker's word
  expect(store.labels).toMatchObject({ review: "agent", "review.round": "1", status: "review" })

  // Its turn ends while the reviewer has it: not Jacob's move.
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }, { block_id: "block:rev1", session_id: "s", state: "working", agent: "pi" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => !store.labels["turn.at"])
  expect(store.labels.waiting).toBeUndefined()

  // The reviewer finishes: changes, to the worker.
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: changes\n- src/a.ts:1 wrong"
  await runner.tick()
  await until(() => calls.send.length > 0)
  expect(store.posted.at(-1)!.labels).toMatchObject({ author: "reviewer", kind: "review", verdict: "changes", round: "1" })
  expect(calls.closed).toContain("block:rev1")
  expect(calls.send.at(-1)).toMatchObject({ b: "block:w" })
  expect(calls.send.at(-1).text).toContain("src/a.ts:1 wrong")
  expect(calls.send.at(-1).text).toContain("bin/issue ready")
  expect(store.labels).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(store.labels["review.block"]).toBeUndefined()

  // A turn that ends without a hand-off is only a turn: no review.
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Should I also rename it?"
  await Bun.sleep(5)
  await runner.tick()
  await until(() => store.labels.waiting === "you")
  expect(calls.spawn).toHaveLength(1)
  expect(store.labels["review.fix"]).toBe("1")

  // It hands off again: review 2, told the findings and the worker's summary.
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed src/a.ts.", id: "h2" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(2)
  expect(calls.spawn[1].brief).toContain("Fixed src/a.ts.")
  expect(calls.spawn[1].brief).toContain("src/a.ts:1 wrong")
  expect(store.labels).toMatchObject({ review: "agent", "review.round": "2", status: "review" })
  expect(store.labels["review.fix"]).toBeUndefined()
  expect(store.labels.waiting).toBeUndefined()

  // Still changes after two reviews: Jacob's, and nothing more to the worker.
  const sends = calls.send.length
  rows = [rows[0]!, { block_id: "block:rev2", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev2"] = "VERDICT: changes\n- still wrong"
  await runner.tick()
  await until(() => store.labels.review === "you")
  expect(calls.send).toHaveLength(sends)
  expect(store.labels).toMatchObject({ review: "you", status: "review", waiting: "you" })
  expect(store.posted.at(-1)!.text).toContain("no agreement after 2 reviews")
})

// ---- per-project stages (DEV-180)

test("with agent review off, a hand-off is Jacob's review straight away", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.project["review.agent"] = "off"
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(0)
  expect(store.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("with your review off, the reviewer's approval goes on to the team stage", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  Object.assign(store.project, { "review.you": "off", "review.team": "pr" })
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s2" }, dir)
  await runner.tick()
  expect(store.labels.review).toBe("agent")
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nLooks right."
  await runner.tick()
  await until(() => store.labels.review === "team")
  expect(store.labels).toMatchObject({ status: "review", review: "team" })
  expect(store.labels.waiting).toBeUndefined()
  expect(store.labels["review.block"]).toBeUndefined()
  expect(store.posted.at(-1)!.text).toContain("your review is off")
})

test("a review Jacob asked for (R) is his, even with his review off; so is no agreement", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  work(r)
  store.project["review.you"] = "off"
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", cwd: r.dir }, dir)
  await runner.tick()
  expect(store.labels["review.asked"]).toBe("1")
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nFine."
  await runner.tick()
  await until(() => store.labels.review === "you")
  expect(store.labels).toMatchObject({ review: "you", waiting: "you" })
  expect(store.labels["review.asked"]).toBeUndefined()
})

test("with every stage off, a hand-off lands it and it goes to Done", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  Object.assign(store.project, { "review.agent": "off", "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store as any, config, dir, undefined, rex)
  // Handed off mid-turn: it waits for the turn to end (landing closes the worker's tab at Done).
  store.labels["turn.at"] = new Date().toISOString()
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s3" }, dir)
  await runner.tick()
  await runner.landed()
  expect(store.labels).toMatchObject({ status: "review", review: "handoff" })
  expect(needsYou([issue({ status: "review", review: "handoff" })])).toEqual([])
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => store.labels.merge === "running" || store.labels.status === "done")
  await runner.landed()
  expect(store.posted.some((p) => p.text === "Handed off.")).toBe(true)
  expect(calls.spawn).toHaveLength(0)
  expect(store.labels.status).toBe("done")
  expect(store.posted.at(-1)!.text).toContain("**Not reviewed (review is off for this project) and merged**")
  const head = (ref: string) => Bun.spawnSync(["git", "rev-parse", ref], { cwd: r.dir }).stdout.toString().trim()
  expect(head("main")).toBe(head("issue-9"))
})

test("an R review that asks for changes stays Jacob's through its fix round, even with every stage off", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  work(r)
  Object.assign(store.project, { "review.agent": "off", "review.you": "off", test: "none" })
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", cwd: r.dir }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: changes\n- wrong"
  await runner.tick()
  await until(() => calls.send.length > 0)
  expect(store.labels).toMatchObject({ status: "progress", "review.fix": "1", "review.asked": "1" })

  // The fix hand-off goes back to the reviewer (review 2), still asked by Jacob.
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed.", id: "f1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(2)
  expect(store.labels).toMatchObject({ review: "agent", "review.round": "2", "review.asked": "1" })

  // Its approval is his, not a landing.
  rows = [rows[0]!, { block_id: "block:rev2", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev2"] = "VERDICT: approve\nFixed."
  await runner.tick()
  await until(() => store.labels.review === "you")
  await runner.landed()
  expect(store.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.labels.merge).toBeUndefined()
})

test("the reviewer's approval waits for the worker's turn to end before landing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  Object.assign(store.project, { "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store as any, config, dir, undefined, rex)
  store.labels["turn.at"] = new Date().toISOString()
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "w1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nGood."
  await runner.tick()
  await until(() => store.labels.review === "handoff")
  await runner.landed()
  expect(store.labels).toMatchObject({ status: "review", review: "handoff", "review.by": "agent" })
  expect(store.labels.merge).toBeUndefined()
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => store.labels.merge === "running" || store.labels.status === "done")
  await runner.landed()
  expect(store.labels.status).toBe("done")
  expect(store.posted.at(-1)!.text).toContain("**Approved by the reviewer (your review is off) and merged**")
})

test("a hand-off waiting to land still lands when the worker's tab closes mid-turn", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  Object.assign(store.project, { "review.agent": "off", "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store as any, config, dir, undefined, rex)
  store.labels["turn.at"] = new Date(Date.now() - 20000).toISOString() // a gone pane ends a turn after 15s
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "g1" }, dir)
  await runner.tick()
  expect(store.labels.review).toBe("handoff")
  rows = [] // its tab is gone, with no reply to read
  await runner.tick()
  await until(() => store.labels.merge === "running" || store.labels.status === "done")
  await runner.landed()
  expect(store.labels.status).toBe("done")
  expect(store.labels.review).toBeUndefined()
})

test("R's note names what the reviewer runs, and says when it's the worker's own harness and model", () => {
  const reviewer = { name: "reviewer", profile: { agent: "claude", model: "opus" } }
  expect(askedNote("DEV-1", reviewer, { agent: "pi" })).toBe("asked reviewer (claude · opus) to review DEV-1")
  expect(askedNote("DEV-1", reviewer, { agent: "claude", model: "opus", effort: "high" })).toBe("asked reviewer (claude · opus) to review DEV-1: the same harness and model as its worker, so no second opinion")
  // A worker on its harness's default model: can't tell, so it doesn't say.
  expect(askedNote("DEV-1", reviewer, { agent: "claude" })).toBe("asked reviewer (claude · opus) to review DEV-1")
  // Neither names a model (no reviewer profile: it falls back to the worker's own): the same.
  expect(askedNote("DEV-1", { name: "claude", profile: { agent: "claude" } }, { agent: "claude" })).toBe("asked claude (claude) to review DEV-1: the same harness and model as its worker, so no second opinion")
  expect(askedNote("DEV-1", { name: "pi", profile: { agent: "pi" } }, { agent: "claude" })).toBe("asked pi (pi) to review DEV-1")
})

// ---- DEV-1280: an approval's note reaches the worker

test("the reviewer's approval note goes to the worker as information, and its answer isn't a request for changes", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "n1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nTests pass.\n- src/a.ts:9 could be a follow-up."
  await runner.tick()
  await until(() => store.labels.review === "you")
  expect(calls.send).toHaveLength(1)
  expect(calls.send[0]).toMatchObject({ b: "block:w" })
  expect(calls.send[0].text).toContain("approved your work on this issue (review 1), with a note:")
  expect(calls.send[0].text).toContain("src/a.ts:9 could be a follow-up.")
  expect(calls.send[0].text).toContain("not a request for changes")
  expect(calls.send[0].text).toContain("bin/issue new")
  expect(store.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.labels["turn.at"]).toBeDefined() // its answer is a turn the runner opened

  // The worker answers: still in Jacob's review, its reply on the thread.
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  await runner.tick()
  expect(store.labels).toMatchObject({ status: "review", review: "you" })
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Noted; filed DEV-12 for it."
  await runner.tick()
  await until(() => !store.labels["turn.at"])
  expect(store.posted.at(-1)).toMatchObject({ text: "Noted; filed DEV-12 for it.", labels: { author: "claude" } })
  expect(store.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("an approval with nothing to say, or with no worker running, sends nothing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const runner = new Runner(store as any, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "q1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve"
  await runner.tick()
  await until(() => store.labels.review === "you")
  expect(calls.send).toHaveLength(0)
  expect(store.labels["turn.at"]).toBeUndefined()
})
