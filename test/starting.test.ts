// When an issue's agent may start, what the status line says about it, and the brief (src/starting.ts,
// pure, tested directly); then the runner starting one, or refusing to, over the fake board.

import {
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import {
  homedir,
  tmpdir,
} from "node:os"
import { join } from "node:path"
import { repoProblem } from "../src/config"
import type { Issue } from "../src/model"
import { Runner } from "../src/runner"
import {
  blockersText,
  issueCommand,
  landedCommits,
  maxAgents,
  reviewRoom,
  reviewWaitNote,
  type StartFacts,
  startNote,
  taken,
  toReview,
  toStart,
  wentFirst,
  workerBrief,
} from "../src/starting"
import {
  type Milestone,
  milestoneRank,
} from "../src/model"
import { commits } from "../src/worktrees"
import { landedText } from "../src/notes"
import {
  FakeStore,
  issue as make,
  message,
  task,
} from "./fakes"

// Assigned, in Todo, each made a second after the one before.
let n = 0
// A second apart for good: the seconds alone wrapped past 60 once the file had enough issues, and an
// issue made later came out older (DEV-13974).
const issue = (id: string, o: Partial<Issue> = {}): Issue => make(id, { project: "board", agent: "claude", createdAt: new Date(Date.parse("2026-12-14T10:00:00.000Z") + 1000 * n++).toISOString(), ...o })
const at = "2026-12-15T10:00:00.000Z"

// A world for the rule: which issues have an agent, what each waits on, which starts failed.
function facts(o: {
  agents?: string[]
  failed?: string[]
  max?: number
  needs?: Record<string, string[]>
  reviewing?: string[]
  started?: string[]
} = {}): StartFacts {
  return {
    hasAgent: (i) => (o.agents ?? []).includes(i.id),
    started: (i) => (o.started ?? o.agents ?? []).includes(i.id),
    openNeeds: (i) => o.needs?.[i.id] ?? [],
    failed: (i) => (o.failed ?? []).includes(i.id),
    group: (i) => i.project ?? i.team.key.toLowerCase(),
    max: () => o.max ?? 3,
    reviewing: (i) => (o.reviewing ?? []).includes(i.id),
  }
}
const ids = (xs: Issue[]) => xs.map((i) => i.id)

test("an assigned issue in Todo with nothing open starts", () => {
  expect(ids(toStart([issue("1")], facts()))).toEqual(["1"])
})

test("nothing in Backlog starts, nor anything past Todo, even assigned and unblocked", () => {
  const issues = ["backlog", "progress", "review", "done", "canceled"].map((s, k) => issue(String(k + 1), { status: s as Issue["status"] }))
  expect(toStart(issues, facts())).toEqual([])
})

test("an issue with no assignee waits for one", () => {
  expect(toStart([issue("1", { agent: null })], facts())).toEqual([])
})

test("an issue that already has an agent doesn't get another", () => {
  expect(toStart([issue("1")], facts({ agents: ["1"] }))).toEqual([])
})

test("open needs hold it, canceled ones included; once they complete it starts", () => {
  expect(toStart([issue("2", { needs: ["1"] })], facts({ needs: { "2": ["1"] } }))).toEqual([])
  // all it waits on completed: openNeeds is empty
  expect(ids(toStart([issue("2", { needs: ["1"] })], facts()))).toEqual(["2"])
})

test("a start that failed isn't tried again by itself", () => {
  expect(toStart([issue("1")], facts({ failed: ["1"] }))).toEqual([])
})

test("at most N agents per project at work; the rest wait, oldest first", () => {
  const working = [issue("1", { status: "progress" }), issue("2", { status: "progress" })]
  const waiting = [issue("5"), issue("3"), issue("4")]
  waiting[0]!.createdAt = "2026-12-14T09:00:00.000Z" // the oldest, whatever its number
  const f = facts({ agents: ["1", "2"] })
  expect(ids(toStart([...working, ...waiting], f))).toEqual(["5"])
  expect(ids(toStart([...working, ...waiting], { ...f, max: () => 4 }))).toEqual(["5", "3"])
  // an agent in review has finished its part: it doesn't count
  const reviewing = [issue("1", { status: "review" }), issue("2", { status: "review" })]
  expect(ids(toStart([...reviewing, ...waiting], f))).toEqual(["5", "3", "4"])
})

test("the current milestone's issues start first, then the next milestone's, then the loose ones, each oldest first (DEV-13974)", () => {
  const m = (id: string, slug: string, order: number): Milestone => ({ id, project: "board", slug, name: slug === "laptop" ? "Work laptop" : slug, doneWhen: "", order, target: null, createdAt: at })
  const milestones = [m("90", "setup", 1), m("91", "laptop", 2), m("92", "release", 3)]
  const working = [issue("1", { status: "progress" })]
  const finished = issue("2", { milestone: "setup", status: "done" })
  // Oldest first, as they were made: a loose fix, one in a finished milestone, release, laptop, laptop.
  const loose = issue("3")
  const late = issue("4", { milestone: "setup" }) // setup is reopened by it, so it ranks first
  const release = issue("5", { milestone: "release" })
  const laptop = [issue("6", { milestone: "laptop" }), issue("7", { milestone: "laptop" })]
  const all = [...working, finished, loose, release, ...laptop]
  const f = { ...facts({ agents: ["1"] }), rank: milestoneRank(milestones, all) }
  // Two places free: the laptop's two, oldest first, though the loose fix and release are older.
  expect(ids(toStart(all, f))).toEqual(["6", "7"])
  expect(ids(toStart(all, { ...f, max: () => 5 }))).toEqual(["6", "7", "5", "3"])
  // The note says why when an older one waits; not when all of them start.
  const starting = new Set(["6", "7"])
  expect(wentFirst(laptop[0]!, all, f, "Work laptop", starting)).toBe("; it goes before older DEV-3 and DEV-5, since it's in the current milestone, Work laptop")
  expect(wentFirst(laptop[0]!, all, { ...f, max: () => 5 }, "Work laptop", new Set(["6", "7", "5", "3"]))).toBe("")
  // A new issue in setup makes it unfinished: it's the current milestone again, and goes first.
  const reopened = [...all, late]
  expect(ids(toStart(reopened, { ...f, rank: milestoneRank(milestones, reopened) }))).toEqual(["4", "6"])
  // The limit is the project's, as before: another project's issues don't wait on these.
  const other = issue("8", { project: "other" })
  expect(ids(toStart([...all, other], f))).toEqual(["6", "7", "8"])
  // With no milestones, oldest first as before.
  expect(ids(toStart(all, { ...facts({ agents: ["1"] }), rank: milestoneRank([], all) }))).toEqual(["3", "5"])
})

test("agents still starting count against the limit, look after look", () => {
  const issues = ["1", "2", "3", "4", "5"].map((id) => issue(id))
  const starting: string[] = []
  // each look starts what it may; those stay in Todo while they start (minutes, for a fresh worktree)
  for (let look = 0; look < 3; look++) starting.push(...ids(toStart(issues, facts({ agents: starting }))))
  expect(starting).toEqual(["1", "2", "3"])
  // one starts and hands off: the next waiting one starts
  issues[0]!.status = "review"
  expect(ids(toStart(issues, facts({ agents: starting })))).toEqual(["4"])
})

test("an agent whose pane Rex doesn't list yet still counts, until it's judged gone (DEV-10532)", () => {
  // Six just started: In Progress with a pane on the board, which Rex lists only once it sees the
  // agent in it (and a runner that has just taken over has seen none of them).
  const opened = ["1", "2", "3", "4", "5", "6"].map((id) => issue(id, { status: "progress" }))
  const waiting = ["7", "8", "9", "10"].map((id) => issue(id))
  const f = facts({ agents: [], started: ids(opened), max: 6 })
  expect(toStart([...opened, ...waiting], f)).toEqual([])
  // one's pane went missing long enough to be gone: its place frees up
  opened[0]!.stuck = { kind: "gone", at, msg: null }
  expect(ids(toStart([...opened, ...waiting], f))).toEqual(["7"])
  // stuck some other way (working long, at a question) it is still at work
  opened[0]!.stuck = { kind: "blocked", at, msg: null }
  expect(toStart([...opened, ...waiting], f)).toEqual([])
})

test("reviewers count against the limit with the workers (DEV-13287)", () => {
  // two workers and a reviewer in a project of 3: nothing more starts
  const issues = [issue("1", { status: "progress" }), issue("2", { status: "progress" }), issue("3", { status: "review", review: "agent" }), issue("4")]
  expect(toStart(issues, facts({ agents: ["1", "2"], reviewing: ["3"] }))).toEqual([])
  expect(taken(issues, facts({ agents: ["1", "2"], reviewing: ["3"] })).get("project:board")).toBe(3)
  // its reviewer finished: the start goes ahead
  expect(ids(toStart(issues, facts({ agents: ["1", "2"] })))).toEqual(["4"])
  // a reviewer on an In Progress issue (Jacob's R) counts beside its worker
  const asked = [issue("1", { status: "progress" }), issue("2")]
  expect(toStart(asked, facts({ agents: ["1"], reviewing: ["1"], max: 2 }))).toEqual([])
  // a finished issue's leftover reviewer label doesn't
  expect(ids(toStart([issue("1", { status: "done" }), issue("2")], facts({ reviewing: ["1"], max: 1 })))).toEqual(["2"])
})

test("a review waiting for room goes before any start, longest waiting first (DEV-13287)", () => {
  const waiting = (id: string, due: string) => issue(id, { status: "review", review: "agent", reviewDue: due })
  const issues = [issue("1", { status: "progress" }), waiting("2", "2026-12-15T10:00:02.000Z"), waiting("3", "2026-12-15T10:00:01.000Z"), issue("4")]
  const f = facts({ agents: ["1"], max: 2 })
  // one slot free: the review that waited longest takes it, and no worker starts
  expect(ids(toReview(issues, f))).toEqual(["3"])
  expect(toStart(issues, f)).toEqual([])
  // with room for all, both reviews and then the start
  expect(ids(toReview(issues, { ...f, max: () => 4 }))).toEqual(["3", "2"])
  expect(ids(toStart(issues, { ...f, max: () => 4 }))).toEqual(["4"])
  // a review whose reviewer is starting no longer waits: it counts as at work
  expect(ids(toReview(issues, facts({ agents: ["1"], reviewing: ["3"], max: 3 })))).toEqual(["2"])
  // a new review asks after those already waiting
  const fresh = issue("5", { status: "review" })
  expect(reviewRoom([...issues, fresh], fresh, { ...f, max: () => 3 })).toBe(false)
  expect(reviewRoom([...issues, fresh], fresh, { ...f, max: () => 4 })).toBe(true)
  // the one waiting longest has room before those after it
  expect(reviewRoom(issues, issues[2]!, f)).toBe(true)
  expect(reviewRoom(issues, issues[1]!, f)).toBe(false)
})

test("a waiting review that's stalled (couldn't start nor be handed over) holds no room", () => {
  const issues = [issue("1", { status: "review", review: "agent", reviewDue: at }), issue("2")]
  expect(toStart(issues, facts({ max: 1 }))).toEqual([])
  expect(ids(toStart(issues, { ...facts({ max: 1 }), stalled: (i) => i.id === "1" }))).toEqual(["2"])
  expect(toReview(issues, { ...facts({ max: 1 }), stalled: (i) => i.id === "1" })).toEqual([])
})

test("a review waiting for room says when its reviewer starts", () => {
  expect(reviewWaitNote({ key: "project:board-screen", kind: "project", name: "board-screen", max: 6 })).toContain("reviewer starts when one of board-screen's 6 agents finishes")
  // the repo's cap, across its projects (DEV-16777)
  expect(reviewWaitNote({ key: "repo:/x/app", kind: "repo", name: "app", max: 2 })).toBe(
    "**The review waits for room**: the app repo has its 2 agents running, workers and reviewers together, across its projects. Its reviewer starts when one of the app repo's 2 agents finishes, ahead of any new start.",
  )
})

test("a Todo issue with an old pane on the board but none open is still ready", () => {
  // moved back to Todo after its tab closed: the old rex.block doesn't hold its start
  expect(ids(toStart([issue("1")], facts({ started: ["1"] })))).toEqual(["1"])
})

test("each project has its own limit", () => {
  const issues = [issue("1", { status: "progress" }), issue("2"), issue("3", { project: "other" }), issue("4", { project: null })]
  expect(ids(toStart(issues, facts({ agents: ["1"], max: 1 })))).toEqual(["3", "4"])
})

test("a project's agents setting: a positive whole number, else 3", () => {
  expect(maxAgents(null)).toBe(3)
  expect(maxAgents("5")).toBe(5)
  expect(maxAgents(" 1 ")).toBe(1)
  expect(maxAgents("0")).toBe(3)
  expect(maxAgents("lots")).toBe(3)
})

// ---- what the status line says

const none = { blockers: [], hasAgent: false, full: null }

test("moving or assigning says when work starts", () => {
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, none, true)).toBe("→ Todo: claude starts now")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, none)).toBe("claude starts now")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, { ...none, blockers: [{ key: "DEV-106", canceled: false }] }, true)).toBe("→ Todo: ⊘ waits for DEV-106; then claude starts")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, { ...none, full: { key: "project:board", kind: "project", name: "board", max: 3 } }, true)).toBe("→ Todo: claude starts when one of board's 3 agents finishes")
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, { ...none, full: { key: "repo:/x/app", kind: "repo", name: "app", max: 2 } })).toBe("claude starts when one of the app repo's 2 agents finishes")
  expect(startNote({ key: "DEV-1", status: "todo", agent: null }, none, true)).toBe("→ Todo: DEV-1 starts once it's assigned (A)")
  expect(startNote({ key: "DEV-1", status: "backlog", agent: "pi" }, none)).toBe("pi is assigned; it starts once DEV-1 is in Todo")
})

test("a canceled blocker is said, with how to remove it", () => {
  const f = { ...none, blockers: [{ key: "DEV-106", canceled: true }, { key: "DEV-107", canceled: false }] }
  expect(startNote({ key: "DEV-1", status: "todo", agent: "claude" }, f)).toBe("⊘ waits for DEV-106 and DEV-107 (DEV-106 canceled: B removes it); then claude starts")
})

// ---- the brief carries what the blockers did

test("a landing's note gives the commits it put on main", () => {
  const r = { base: "main", to: "abc1234def", commits: 2, already: false, pushed: false, test: null }
  expect(landedCommits(landedText("issue-12", r as never))).toEqual({ to: "abc1234", commits: 2 })
  expect(landedCommits(landedText("issue-12", { ...r, commits: 1 } as never))).toEqual({ to: "abc1234", commits: 1 })
  expect(landedCommits(landedText("issue-12", { ...r, already: true } as never))).toBeNull()
})

test("the brief carries each finished blocker's summary and commits", () => {
  const brief = workerBrief({
    issue: { key: "DEV-15", title: "Use the field", body: "Body." },
    replies: [{ who: "jacob", text: "Go." }],
    blockers: [{ key: "DEV-12", title: "Message field", summary: "Added the field in src/field.ts.", commits: ["abc1234 DEV-12: the field", "def5678 DEV-12: tests"] }],
    worktree: { branch: "issue-15", base: null },
    cli: "/x/bin/issue",
  })
  expect(brief).toContain("This issue waited on DEV-12, now finished")
  expect(brief).toContain("### DEV-12: Message field")
  expect(brief).toContain("Added the field in src/field.ts.")
  expect(brief).toContain("- abc1234 DEV-12: the field\n- def5678 DEV-12: tests")
  // in order: the issue, its thread, its blockers, then where and how it works
  expect(brief.indexOf("jacob: Go.")).toBeLessThan(brief.indexOf("DEV-12"))
  expect(brief.indexOf("DEV-12")).toBeLessThan(brief.indexOf("your own git worktree"))
  expect(blockersText([])).toBe("")
  expect(blockersText([{ key: "DEV-1", title: "x", summary: null, commits: [] }])).toContain("(it left no summary)")
})

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "starting-repo-"))
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).toString().trim()
  git("init", "-q", "-b", "main")
  const commit = (f: string, m: string) => (writeFileSync(join(dir, f), m), git("add", f), git("commit", "-qm", m))
  commit("a", "first")
  git("checkout", "-qb", "issue-12")
  commit("b", "DEV-12: the field")
  commit("c", "DEV-12: tests")
  git("checkout", "-q", "main")
  return dir
}

test("a blocker's commits: what its landing put on main, else what its branch has", async () => {
  const dir = repo()
  const tip = execFileSync("git", ["rev-parse", "--short", "issue-12"], { cwd: dir }).toString().trim()
  expect(await commits(dir, { branch: "issue-12" })).toEqual([expect.stringMatching(/ DEV-12: tests$/), expect.stringMatching(/ DEV-12: the field$/)])
  expect(await commits(dir, { to: tip, n: 1 })).toEqual([expect.stringMatching(/ DEV-12: tests$/)])
  expect(await commits(dir, { branch: "nope" })).toEqual([])
  expect(await commits(join(dir, "not-a-repo"), { branch: "issue-12" })).toEqual([])
})

test("the runner reads a finished blocker's summary and commits for the brief; an open one isn't in it, nor a finished to-do", async () => {
  const dir = repo()
  const tip = execFileSync("git", ["rev-parse", "issue-12"], { cwd: dir }).toString().trim()
  const landed = landedText("issue-12", { base: "main", to: tip, commits: 2, already: false, pushed: false, test: null } as never)
  const done = { state: "completed" } as const
  const store = new FakeStore([
    task("12", { status: "done" }, { text: "Message field", task: done }),
    message("20", "12", "Added the field.", { author: "claude" }),
    message("21", "12", "The field, with tests.", { author: "claude", kind: "summary" }),
    message("22", "12", landed, { author: "runner", kind: "merged" }),
    task("13", { status: "done", branch: "issue-13" }, { text: "Other", task: done }),
    message("23", "13", "Last words, no hand-off.", { author: "pi" }),
    task("14", { status: "progress" }),
    // A to-do of Jacob's (DEV-160): no summary or commits; his note is in DEV-15's own thread.
    task("16", { kind: "todo", assignee: "jacob" }, { text: "Ask Sam for the key", task: done }),
    task("15", {}, { task: { needs: ["12", "13", "14", "16"] } }),
  ])
  const work = await new Runner(store, { profiles: {}, reviewer: "r", repos: {}, cwd: dir }).blockerWork(store.issue("15"))
  expect(work).toEqual([
    { key: "DEV-12", title: "Message field", summary: "The field, with tests.", commits: [expect.stringMatching(/ DEV-12: tests$/), expect.stringMatching(/ DEV-12: the field$/)] },
    { key: "DEV-13", title: "Other", summary: "Last words, no hand-off.", commits: [] },
  ])
})

test("the runner starts an assigned Todo issue whose blockers completed, and marks a failed start", async () => {
  const store = new FakeStore([task("12", { status: "done" }, { task: { state: "completed" } }), task("15", { agent: "ghost" }, { task: { state: "ready", needs: ["12"] } })])
  const r = new Runner(store, { profiles: {}, reviewer: "r", repos: {}, cwd: tmpdir() }, mkdtempSync(join(tmpdir(), "starting-state-")), undefined, { listAgents: async () => [] })
  await r.tick()
  // no profile named ghost: it can't start, so it's marked, with why, and left alone
  expect(store.labelled).toEqual([{ id: "15", set: { start: "failed", "start.at": expect.any(String), "start.why": "no agent profile named ghost" }, unset: [] }])
})

test("the brief teaches issue thread, issue new and issue log next to issue ready (DEV-1280, DEV-12640)", () => {
  const brief = workerBrief({ issue: { key: "DEV-1", title: "T", body: "" }, replies: [], blockers: [], worktree: null, cli: "/x/bin/issue" })
  expect(brief).toContain("`/x/bin/issue thread`")
  expect(brief).toContain('`/x/bin/issue new "title" --body "what and why"`')
  expect(brief).toContain("Backlog")
  expect(brief.indexOf("ready")).toBeLessThan(brief.indexOf("issue thread"))
  expect(brief).toContain('`/x/bin/issue log "…"`')
  expect(brief).toContain("(`--decision`)")
})

test("the brief says a waiting test run is queued, and not to pass --timeout by hand (DEV-13285)", () => {
  const brief = workerBrief({ issue: { key: "DEV-1", title: "T", body: "" }, replies: [], blockers: [], worktree: null, cli: "/x/bin/issue" })
  expect(brief).toContain("`waiting for a test slot (…)` is queued")
  expect(brief).toContain("don't pass `--timeout` by hand")
})

// ---- DEV-12676: with pull requests on, the board stays private

test("with pull requests on, the brief gives the title and Linear key, not the board's, and the rule", () => {
  const p = { issue: { key: "DEV-15", title: "Retry the fetch", body: "Body." }, replies: [], blockers: [], worktree: { branch: "issue-15", base: null }, cli: "/x/bin/issue" }
  const brief = workerBrief({ ...p, private: { keys: ["DEV", "OPS"], linear: "ENG-482" } })
  expect(brief).toStartWith("You're working on: Retry the fetch (Linear ENG-482)\n\n")
  expect(brief).not.toContain("DEV-15")
  expect(brief).toContain("Never write the board, its keys (DEV-…, OPS-…), its name or its links in commits, code, comments, branch names or anything pushed")
  expect(brief).toContain("use the Linear key, ENG-482, or nothing")
  expect(brief).toContain("`/x/bin/issue ready") // the issue command stays: it talks to the board, not the repo
  const none = workerBrief({ ...p, private: { keys: ["DEV"], linear: null } })
  expect(none).toStartWith("You're working on: Retry the fetch\n\n")
  expect(none).toContain("write nothing: this issue has no Linear key")
  // off: as before
  expect(workerBrief(p)).toStartWith("You're working on DEV-15: Retry the fetch")
  expect(workerBrief(p)).not.toContain("Never write the board")
})

// ---- a repo it names that isn't there (DEV-9967)

test("repoProblem: none named is fine; a name the config hasn't, or a folder that's gone, says why", () => {
  const config = { repos: { beta: "/x/beta", alpha: "/x/alpha" } }
  const there = (p: string) => p === "/x/alpha"
  expect(repoProblem(config, null, there)).toBeNull()
  expect(repoProblem(config, "alpha", there)).toBeNull()
  expect(repoProblem(config, "nope", there)).toBe("the config has no repo `nope`: it has alpha and beta")
  expect(repoProblem({ repos: {} }, "nope", there)).toBe("the config has no repo `nope`: it names none")
  expect(repoProblem(config, "beta", there)).toBe("repo `beta` is `/x/beta` in the config, and that folder doesn't exist")
  expect(repoProblem({ repos: { home: join(homedir(), "Dev/gone") } }, "home", () => false)).toContain("`~/Dev/gone`")
})

// A runner over one Todo issue labelled repo=<repo>, assigned to claude: the store (what it posted
// and labelled) and what it spawned.
async function startWith(repo: string, repos: Record<string, string>, cwd = tmpdir()) {
  const store = new FakeStore([task("40", { status: "todo", agent: "claude", project: "board", repo })])
  const spawned: { cwd: string }[] = []
  const rex = { listAgents: async () => [], spawn: async (o: { cwd: string }) => (spawned.push(o), { block_id: "block:1", session_id: "s" }) }
  const r = new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos, cwd }, mkdtempSync(join(tmpdir(), "starting-state-")), mkdtempSync(join(tmpdir(), "starting-wt-")), rex as any)
  await r.tick()
  await r.started()
  return { labels: store.labels("40"), posted: store.posted, spawned }
}

test("an issue naming a repo the config hasn't doesn't start in the config's cwd: it's refused, and the thread says why", async () => {
  const w = await startWith("nope", { alpha: "/x/alpha", beta: "/x/beta" })
  expect(w.spawned).toEqual([])
  expect(w.labels).toMatchObject({ start: "failed", waiting: "you" })
  expect(w.posted).toHaveLength(1)
  expect(w.posted[0]!.labels).toMatchObject({ author: "runner", kind: "repo-missing" })
  expect(w.posted[0]!.text).toContain("The agent didn't start")
  expect(w.posted[0]!.text).toContain("the config has no repo `nope`: it has alpha and beta")
})

test("an issue whose repo's folder is gone doesn't start (Rex would open it in the home folder): refused, and the thread says why", async () => {
  const gone = join(mkdtempSync(join(tmpdir(), "starting-gone-")), "ghost")
  const w = await startWith("ghost", { ghost: gone })
  expect(w.spawned).toEqual([])
  expect(w.labels).toMatchObject({ start: "failed", waiting: "you" })
  expect(w.posted[0]!.text).toContain(`repo \`ghost\` is \`${gone}\` in the config, and that folder doesn't exist`)
})

test("an issue whose repo is there still starts in it", async () => {
  const there = mkdtempSync(join(tmpdir(), "starting-there-")) // not a git checkout: no worktree, the folder itself
  const w = await startWith("there", { there })
  expect(w.posted).toEqual([])
  expect(w.spawned).toMatchObject([{ cwd: there }])
  expect(w.labels.start).toBeUndefined()
})

test("R and a on an issue naming a repo that isn't there are refused with the reason, not run elsewhere; a's in the thread too", async () => {
  const store = new FakeStore([task("41", { status: "review", repo: "nope", resume: JSON.stringify(["claude", "--resume", "x"]) })])
  const r = new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: { alpha: "/x/alpha" }, cwd: tmpdir() }, mkdtempSync(join(tmpdir(), "starting-state-")), mkdtempSync(join(tmpdir(), "starting-wt-")), { listAgents: async () => [] } as any)
  const why = "the config has no repo `nope`: it has alpha"
  await expect(r.handle({ kind: "review", issue: "41", repo: tmpdir() })).rejects.toThrow(why)
  expect(store.posted).toEqual([])
  await expect(r.handle({ kind: "approve", issue: "41", repo: tmpdir() })).rejects.toThrow(why)
  expect(store.posted).toHaveLength(1)
  expect(store.posted[0]!.labels).toMatchObject({ author: "runner", kind: "repo-missing" })
  expect(store.posted[0]!.text).toContain(`**It didn't merge**: ${why}`)
  expect(store.labelled.map((l) => l.set)).toMatchObject([{ review: "you", waiting: "you" }])
  expect(store.labels("41").merge).toBeUndefined()
})

test("the command agents are told gives the runner's overrides when it has a state folder of its own, quoted for a shell (DEV-1258)", () => {
  expect(issueCommand("/x/bin/issue")).toBe("/x/bin/issue")
  expect(issueCommand("/x/bin/issue", { BOARD_RUNNER_SESSION: "qa" })).toBe("/x/bin/issue") // a state folder of its own is what needs them
  expect(issueCommand("/x/bin/issue", { BOARD_SCREEN_CONFIG: "/qa/config.json", BOARD_SCREEN_STATE: "/qa/state", VB_SETTINGS: "/qa/settings" })).toBe(
    "BOARD_SCREEN_CONFIG=/qa/config.json BOARD_SCREEN_STATE=/qa/state VB_SETTINGS=/qa/settings /x/bin/issue",
  ) // all of them: `issue runner start` with the state folder alone started a runner on the default board in it
  expect(issueCommand("/x/bin/issue", { BOARD_SCREEN_STATE: "/Users/j/Application Support/it's" })).toBe("BOARD_SCREEN_STATE='/Users/j/Application Support/it'\\''s' /x/bin/issue")
})
