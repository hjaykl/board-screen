// src/spend.ts and src/cost-cmd.ts: an issue's transcripts found by its worktree, its worker's and its
// reviewers' apart (Claude Code's with their subagents', pi's), a project's keeper's by its brief, and
// `issue cost`'s table (DEV-16807). Over transcripts in the tests' own folders (test/preload.ts).
import {
  beforeEach,
  expect,
  test,
} from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { costCommand } from "../src/cost-cmd"
import {
  boardSpend,
  claudeFolder,
  issueSpend,
  KEEPER_BRIEF,
  keeperParts,
  piFolder,
  placeOf,
  REVIEW_BRIEF,
  sessionsIn,
  whole,
} from "../src/spend"
import { forgetUsage } from "../src/usage"
import { ROOT } from "../src/worktrees"
import {
  FakeStore,
  project,
  task,
} from "./fakes"
import {
  claudeReply,
  claudeUser,
  piReply,
  piUser,
  temp,
  writeTranscript,
} from "./transcripts"

const M = 1_000_000
const claudeAt = (cwd: string, name: string) => join(process.env.BOARD_CLAUDE_PROJECTS!, claudeFolder(cwd), name)
const piAt = (cwd: string, name: string) => join(process.env.BOARD_PI_SESSIONS!, piFolder(cwd), name)

beforeEach(() => {
  process.env.BOARD_SCREEN_STATE = temp("spend")
  forgetUsage()
})

/** A board with DEV-5 (Done, claude, branch issue-5) and DEV-6 (Done, no branch), in project screen,
 *  its repo `app` in a folder of its own; the transcripts of DEV-5's worktree. */
function world() {
  const repo = temp("app")
  const config = { profiles: { claude: { agent: "claude" }, max: { agent: "claude", billing: "subscription" as const }, pi: { agent: "pi" } }, reviewer: "pi", keeper: "claude", repos: { app: repo }, cwd: temp("cwd") }
  const store = new FakeStore([project("1", "screen"), task("5", { project: "screen", status: "done", agent: "claude", branch: "issue-5", repo: "app" }, { text: "Cost in the thread" }), task("6", { project: "screen", status: "done", agent: "claude" }, { text: "Never started" })])
  const wt = join(ROOT, repo.split("/").pop()!, "issue-5")
  writeTranscript(claudeAt(wt, "w.jsonl"), [claudeUser("You're working on DEV-5: Cost in the thread"), claudeReply("m1", "claude-opus-5-5", { input: M })])
  writeTranscript(claudeAt(wt, "w/subagents/agent-1.jsonl"), [claudeUser("Find the files"), claudeReply("s1", "claude-haiku-4-5", { input: M })])
  writeTranscript(piAt(wt, "2026-12-15T10-00-00-000Z_r.jsonl"), [piUser("You're reviewing DEV-5: Cost in the thread"), piReply("github-copilot", "claude-opus-5.5", { input: M })])
  writeTranscript(claudeAt(repo, "k.jsonl"), [claudeUser("You're the project keeper for Screen (project screen). Your one job: …"), claudeReply("k1", "claude-sonnet-5-5", { output: M })])
  writeTranscript(claudeAt(repo, "mine.jsonl"), [claudeUser("Jacob's own session in the repo"), claudeReply("j1", "claude-opus-5-5", { output: M })])
  return { store, config, wt }
}

test("an issue's transcripts are its worktree's: Claude Code's with its subagents', and pi's", () => {
  const { wt } = world()
  expect(sessionsIn(wt).map((s) => s.map((f) => f.split("/").slice(-2).join("/")))).toEqual([[`${claudeFolder(wt)}/w.jsonl`, "subagents/agent-1.jsonl"], [`${piFolder(wt)}/2026-12-15T10-00-00-000Z_r.jsonl`]])
})

test("the worker's and the reviewer's apart, each by its profile's billing; Copilot in credits whatever it says", () => {
  const { store, config } = world()
  const byId = new Map(store.issues().map((i) => [i.id, i]))
  const place = placeOf(store, config, store.find("DEV-5")!, byId)
  const s = issueSpend(place)
  expect(s.worker).toMatchObject({ usd: 4 + 1, sessions: 1 })
  expect(s.reviewer).toMatchObject({ usd: 0, credits: 400, copilot: 1, prompts: 1, sessions: 1 })
  // A worker on Claude Max: its tokens, no price.
  store.relabel("5", { agent: "max" })
  expect(issueSpend(placeOf(store, config, store.find("DEV-5")!, byId)).worker).toMatchObject({ usd: 0, subscription: 2 * M })
  // An issue that never had a branch ran nowhere to look.
  expect(placeOf(store, config, store.find("DEV-6")!, byId).folder).toBeNull()
})

test("a project's keeper is found by its brief among the repo's sessions", () => {
  const { config } = world()
  const k = keeperParts(config)
  expect([...k.keys()]).toEqual(["screen"])
  expect(whole(k.get("screen")!)).toMatchObject({ usd: 10, sessions: 1 })
})

test("the board's: every issue's and every keeper's, on the days asked for", () => {
  const { store, config } = world()
  expect(boardSpend(store, config, (d) => d.startsWith("2026-12"))).toMatchObject({ usd: 15, credits: 400 })
  expect(boardSpend(store, config, (d) => d.startsWith("2026-11"))).toMatchObject({ usd: 0, credits: 0, sessions: 0 })
})

test("issue cost: a row an issue, its worker, its review and the whole; the keeper; the total; an estimate", () => {
  const { store, config } = world()
  const r = costCommand([], store, config, false)
  expect(r.code).toBe(0)
  const lines = r.out.split("\n")
  expect(lines[0]).toMatch(/^\s+worker\s+review\s+all$/)
  expect(lines[1]).toMatch(/^DEV-5\s+Cost in the thread\s+~\$5\.00\s+Copilot ~400 credits\s+~\$5\.00 · Copilot ~400 credits$/)
  expect(lines[2]).toMatch(/^keeper\s+screen\s+~\$10\.00$/)
  expect(lines[3]).toMatch(/^total\s+~\$15\.00 · Copilot ~400 credits$/)
  expect(r.out).toContain("An estimate")
  expect(costCommand(["--project", "other"], store, config, false).out).toBe("nothing spent")
  expect(costCommand(["--since", "2026-12-16"], store, config, false).out).toBe("nothing spent")
  const byDay = costCommand(["--by", "day"], store, config, false).out.split("\n")
  expect(byDay[0]).toMatch(/^2026-12-15\s+~\$15\.00 · Copilot ~400 credits$/)
  const json = JSON.parse(costCommand(["--json"], store, config, true).out)
  expect(json.issues[0]).toMatchObject({ key: "DEV-5", worker: { usd: 5 }, reviewer: { credits: 400 } })
  expect(costCommand(["--since", "yesterday"], store, config, false)).toMatchObject({ code: 2, usage: true })
  expect(costCommand(["--by", "week"], store, config, false)).toMatchObject({ code: 2, usage: true })
})

test("the briefs still start as a review and a keeper are told by", () => {
  const src = (f: string) => readFileSync(join(import.meta.dir, "../src", f), "utf8")
  expect(src("review.ts")).toContain(`\`${REVIEW_BRIEF}: `)
  expect(src("review.ts")).toContain(`\`${REVIEW_BRIEF} \${o.issue.key}`)
  expect(src("keeper.ts")).toContain(`\`${KEEPER_BRIEF}\${p.name} (project \${p.slug})`)
})

test("Claude Code's folder for a working folder: every character but a letter or digit is `-`, `_` too (review 1)", () => {
  // As Claude Code 2.1.350 named it for …/my_app/jacob-x_1.
  expect(claudeFolder("/Users/jacob/Dev/.worktrees/my_app/jacob-x_1")).toBe("-Users-jacob-Dev--worktrees-my-app-jacob-x-1")
  expect(piFolder("/Users/jacob/Dev/.worktrees/my_app/jacob-x_1")).toBe("--Users-jacob-Dev-.worktrees-my_app-jacob-x_1--")
})

test("a session whose replies recorded no usage stays, as unknown, under a date filter (review 1)", () => {
  const { store, config, wt } = world()
  writeTranscript(join(process.env.BOARD_PI_SESSIONS!, piFolder(wt), "2026-12-15T11-00-00-000Z_b.jsonl"), [piUser("You're working on DEV-5: again"), piReply("lmstudio", "qwen", null)])
  const byId = new Map(store.issues().map((i) => [i.id, i]))
  const s = issueSpend(placeOf(store, config, store.find("DEV-5")!, byId), (d) => d.startsWith("2026-12"))
  expect(s.worker).toMatchObject({ usd: 5, bare: 1, sessions: 2 })
})
