// Agent review: the verdict, where it sends the issue, and the runner's rounds (Rex, git and the
// board faked: no network, no panes).
import {
  expect,
  spyOn,
  test,
} from "bun:test"
import {
  mkdtempSync,
  realpathSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type Issue,
  needsYou,
} from "../src/model"
import {
  approvalNoteForWorker,
  askedNote,
  cantReview,
  DEFAULT_ROUNDS,
  findingsForWorker,
  leftReview,
  next,
  parseVerdict,
  reviewBrief,
  roundsFor,
  roundsOf,
  stageAfter,
  stagesOf,
  verdictText,
} from "../src/review"
import {
  FakeStore,
  issue as make,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

test("a verdict is its VERDICT line; the rest are its findings", () => {
  expect(parseVerdict("VERDICT: approve\nTests pass.")).toEqual({ verdict: "approve", findings: "Tests pass." })
  expect(parseVerdict("Looked at it.\n\n**VERDICT: changes**\n- src/a.ts:3 off by one")).toEqual({ verdict: "changes", findings: "Looked at it.\n\n- src/a.ts:3 off by one" })
  expect(parseVerdict("verdict: Changes requested\n- x").verdict).toBe("changes")
  expect(parseVerdict("Seems fine to me")).toEqual({ verdict: "unclear", findings: "Seems fine to me" })
  expect(parseVerdict("VERDICT: maybe\nhmm").verdict).toBe("unclear")
})

test("changes go to the worker until the project's last round, then to Jacob; approval goes to Jacob", () => {
  const changes = { verdict: "changes" as const, findings: "- x" }
  expect(next(changes, 1, 4, true)).toBe("worker")
  expect(next(changes, 3, 4, true)).toBe("worker")
  expect(next(changes, 4, 4, true)).toBe("you")
  expect(next(changes, 1, 2, true)).toBe("worker") // review.rounds=2: the old rule
  expect(next(changes, 2, 2, true)).toBe("you")
  expect(next(changes, 1, 1, true)).toBe("you") // one round: the first changes are Jacob's
  expect(next(changes, 1, 4, false)).toBe("you") // no worker to send them to
  expect(next({ verdict: "approve", findings: "" }, 1, 4, true)).toBe("you")
  expect(next({ verdict: "unclear", findings: "?" }, 1, 4, true)).toBe("you")
  expect(verdictText({ verdict: changes, round: 4, rounds: 4, to: "you" })).toContain("no agreement after 4 reviews")
  expect(verdictText({ verdict: changes, round: 2, rounds: 2, to: "you" })).toContain("no agreement after 2 reviews")
  expect(verdictText({ verdict: changes, round: 2, rounds: 4, to: "you" })).not.toContain("no agreement") // Jacob's because no worker ran
})

test("a project's review rounds (DEV-15154): a whole number of at least 1, else 4, the invalid said", () => {
  expect(DEFAULT_ROUNDS).toBe(4)
  expect(roundsOf(null)).toEqual({ rounds: 4, invalid: false })
  expect(roundsOf(" ")).toEqual({ rounds: 4, invalid: false })
  expect(roundsOf("2")).toEqual({ rounds: 2, invalid: false })
  expect(roundsOf(" 6 ")).toEqual({ rounds: 6, invalid: false })
  expect(roundsOf("1")).toEqual({ rounds: 1, invalid: false })
  for (const bad of ["0", "-1", "2.5", "lots", "on"]) expect(roundsOf(bad)).toEqual({ rounds: 4, invalid: true })
  expect(roundsFor((k) => (k === "review.rounds" ? "3" : null))).toBe(3)
})

test("a project's stages: agent and you on unless off, prs off unless on; off ones are skipped", () => {
  const s = (labels: Record<string, string>) => stagesOf((k) => labels[k] ?? null)
  expect(s({})).toEqual({ agent: true, you: true, prs: false })
  expect(s({ "review.agent": "off", "review.you": "false", prs: "on" })).toEqual({ agent: false, you: false, prs: true })
  expect(s({ prs: "off" }).prs).toBe(false)
  expect(s({ prs: "false" }).prs).toBe(false)
  expect(s({ prs: " " }).prs).toBe(false)
  expect(stageAfter(null, s({}))).toBe("agent")
  expect(stageAfter("agent", s({}))).toBe("you")
  expect(stageAfter("you", s({}))).toBe("land")
  expect(stageAfter(null, s({ "review.agent": "off" }))).toBe("you")
  expect(stageAfter("agent", s({ "review.you": "off", prs: "on" }))).toBe("land") // past the last stage: lands, to a PR by prs
  expect(stageAfter(null, s({ "review.agent": "off", "review.you": "off" }))).toBe("land") // all off: straight to Done
})

test("for one release review.team reads as prs (DEV-12608); prs, when set, wins", () => {
  const s = (labels: Record<string, string>) => stagesOf((k) => labels[k] ?? null)
  expect(s({ "review.team": "pr" }).prs).toBe(true)
  expect(s({ "review.team": "off" }).prs).toBe(false)
  expect(s({ "review.team": "pr", prs: "off" }).prs).toBe(false)
  expect(s({ "review.team": "off", prs: "on" }).prs).toBe(true)
})

const issue = (extra: Partial<Issue> = {}) => make("9", { title: "Do the thing", body: "Details", status: "progress", agent: "claude", ...extra })

test("the reviewer's brief has the issue and Jacob's words, not the worker's replies", () => {
  const replies = [reply("1", "Use the runner."), reply("2", "Done, it's great.", { author: "claude" })]
  const b = reviewBrief({ issue: issue(), replies, branch: "issue-9", base: "main", round: 1, rounds: 4 })
  expect(b).toContain("Details")
  expect(b).toContain("Use the runner.")
  expect(b).not.toContain("it's great")
  expect(b).toContain("git diff main...HEAD")
  expect(b).toContain("VERDICT: approve")
  const b2 = reviewBrief({ issue: issue(), replies, branch: "issue-9", base: "main", round: 2, rounds: 4, last: { findings: "- fix a", answer: "fixed a" } })
  expect(b2).toContain("review 2 of 4")
  expect(b2).toContain("fixed a")
})

test("with pull requests on, the reviewer is told the rule, and a break of it is a finding (DEV-12676)", () => {
  const b = reviewBrief({ issue: issue(), replies: [], branch: "issue-9", base: "main", round: 1, rounds: 4, private: { keys: ["DEV"], linear: "ENG-482" } })
  expect(b).toStartWith(`You're reviewing: ${issue().title} (Linear ENG-482)`)
  expect(b).not.toContain(issue().key)
  expect(b).toContain("Never write the board, its keys (DEV-…)")
  expect(b).toContain("A commit message (`git log main..HEAD`) or a line the diff adds that names the board, its keys, its name or its links is a finding")
  expect(reviewBrief({ issue: issue(), replies: [], branch: "issue-9", base: "main", round: 1, rounds: 4 })).not.toContain("Never write the board")
  // the findings ask for commits: the rule again
  expect(findingsForWorker({ reviewer: "pi", round: 1, rounds: 4, findings: "- x", cli: "/x/bin/issue", priv: { keys: ["DEV"], linear: null } })).toContain("Never write the board")
  expect(findingsForWorker({ reviewer: "pi", round: 1, rounds: 4, findings: "- x", cli: "/x/bin/issue" })).not.toContain("Never write the board")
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
// A real repo whose issue-9 worktree already exists (git is real here, as in worktrees.test.ts),
// with a remote of its own in a temp folder (origin), which pull requests compare with (DEV-12755).
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "review-repo-"))
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  git("init", "-q", "--bare", `${dir}-origin.git`)
  git("remote", "add", "origin", `${dir}-origin.git`)
  git("push", "-q", "origin", "main")
  const wt = join(dir, "..", `${dir.split("/").pop()}-issue-9`)
  git("worktree", "add", "-q", "-b", "issue-9", wt)
  return { dir, wt: realpathSync(wt) }
}

// A commit on issue-9: work to review.
function work(r: { wt: string }) {
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
}

// DEV-9, in progress with its worker in block:w, in the project `screen` (its root's
// labels: `settings`). dev9: its labels as they stand.
class Board extends FakeStore {
  constructor() {
    super([project("1", "screen"), task("9", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:w", branch: "issue-9" }, { text: "Do the thing\nDetails" })])
  }
  settings = (labels: Labels) => this.relabel("1", labels)
  get dev9() {
    return this.labels("9")
  }
}

function setup() {
  calls.spawn.length = calls.send.length = calls.closed.length = 0
  answers = {}
  const dir = mkdtempSync(join(tmpdir(), "review-"))
  const store = new Board()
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
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  expect(calls.spawn[0]).toMatchObject({ profile: { agent: "pi" }, label: "DEV-9 review" })
  expect(realpathSync(calls.spawn[0].cwd)).toBe(r.wt)
  expect(calls.spawn[0].brief).toContain("git diff main...HEAD")
  expect(store.dev9).toMatchObject({ review: "agent", "review.block": "block:rev1", "review.round": "1", status: "review", reviewer: "reviewer" })
})

// DEV-12755: with pull requests on, origin is fetched before a review, which diffs from origin/main,
// so a teammate's merged commit isn't read as the issue's; a fetch that fails is said once.
test("with pull requests on, R fetches first and the reviewer diffs from origin/main; a failed fetch is said once", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  store.settings({ prs: "on" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env }).stdout.toString().trim()
  const mate = `${r.dir}-mate`
  git(r.dir, "clone", "-q", `${r.dir}-origin.git`, mate)
  git(mate, "commit", "-q", "--allow-empty", "-m", "teammate's")
  git(mate, "push", "-q", "origin", "main")
  work(r)
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  expect(git(r.dir, "rev-parse", "origin/main")).toBe(git(mate, "rev-parse", "HEAD"))
  expect(calls.spawn[0].brief).toContain("git diff origin/main...HEAD")

  git(r.dir, "remote", "set-url", "origin", `${r.dir}-gone.git`)
  const said: string[] = []
  const was = console.error
  console.error = (line: string) => void said.push(line)
  try {
    for (const _ of [1, 2]) {
      enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
      await runner.tick()
    }
  } finally {
    console.error = was
  }
  expect(calls.spawn).toHaveLength(3) // the review goes ahead, against origin/main as last fetched
  expect(calls.spawn[2].brief).toContain("git diff origin/main...HEAD")
  expect(said.filter((l) => l.includes("couldn't fetch origin"))).toHaveLength(1)
})

test("with pull requests on, a sub-issue whose parent has no branch is fetched for too: its base is origin/main", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  store.settings({ prs: "on" })
  store.relabel("9", { parent: "8" }) // a parent that only groups sub-issues: no issue-8 branch
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env }).stdout.toString().trim()
  const mate = `${r.dir}-mate`
  git(r.dir, "clone", "-q", `${r.dir}-origin.git`, mate)
  git(mate, "commit", "-q", "--allow-empty", "-m", "teammate's")
  git(mate, "push", "-q", "origin", "main")
  work(r)
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  expect(git(r.dir, "rev-parse", "origin/main")).toBe(git(mate, "rev-parse", "HEAD"))
  expect(calls.spawn[0].brief).toContain("git diff origin/main...HEAD")
})

// DEV-10450: R on an issue nobody worked on moved it to In Review, and on a Done one back into review.
test("R with nothing to review, or on an issue that isn't being worked on, starts and moves nothing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue, readStatus } = await import("../src/requests")
  const ask = async (status: string, o: { commit?: boolean; branch?: string } = {}) => {
    const { dir, store, r, config } = setup()
    if (o.commit) work(r)
    store.relabel("9", { status, branch: o.branch, agent: undefined, "rex.block": undefined }) // nobody's
    const before = store.dev9
    const runner = new Runner(store, config, dir, undefined, rex)
    rows = []
    enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
    await runner.tick()
    expect(calls.spawn).toHaveLength(0)
    // A Done one's task completes, labelled with when (done.at, DEV-100): nothing else is written.
    expect(store.dev9).toEqual(status === "done" ? { ...before, "done.at": expect.any(String) } : before)
    expect([store.labelled.filter((w) => !("done.at" in w.set)), store.posted]).toEqual([[], []])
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

test("left review while the reviewer's tab opened: a status that is neither the one the start saw nor In Review", () => {
  expect(leftReview("review", "review")).toBe(false)
  expect(leftReview("review", "progress")).toBe(true) // x, or moved by hand
  expect(leftReview("review", "done")).toBe(true)
  expect(leftReview("progress", "progress")).toBe(false) // R from In Progress
  expect(leftReview("progress", "review")).toBe(false) // handed off meanwhile
  expect(leftReview("progress", "todo")).toBe(true)
  expect(leftReview("progress", "canceled")).toBe(true)
})

test("a hand-off starts the review; changes go to the worker; its next hand-off is review 2; with review.rounds=2, then it's Jacob's", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.settings({ "review.rounds": "2" }) // the old rule, before DEV-15154 made it the project's
  const runner = new Runner(store, config, dir, undefined, rex)
  store.relabel("9", { "turn.at": new Date().toISOString() })

  // The worker hands off during its turn: summary posted, review 1 starts.
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did the thing.", id: "h1" }, dir)
  await runner.tick()
  expect(store.posted.at(-1)).toMatchObject({ text: "Did the thing.", labels: { kind: "summary" } })
  expect(calls.spawn).toHaveLength(1)
  expect(calls.spawn[0].brief).not.toContain("Did the thing.") // a fresh context: not the worker's word
  expect(store.dev9).toMatchObject({ review: "agent", "review.round": "1", status: "review" })

  // Its turn ends while the reviewer has it: not Jacob's move.
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }, { block_id: "block:rev1", session_id: "s", state: "working", agent: "pi" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => !store.dev9["turn.at"])
  expect(store.dev9.waiting).toBeUndefined()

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
  expect(calls.send.at(-1).text).toMatch(/BOARD_SCREEN_STATE=\S+ (\w+=\S+ )*\/\S+\/bin\/issue ready/) // the runner's own folder and overrides, which the agent's pane lacks (DEV-1258)
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(store.dev9["review.block"]).toBeUndefined()

  // A turn that ends without a hand-off is only a turn: no review.
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Should I also rename it?"
  await Bun.sleep(5)
  await runner.tick()
  await until(() => store.dev9.waiting === "you")
  expect(calls.spawn).toHaveLength(1)
  expect(store.dev9["review.fix"]).toBe("1")

  // It hands off again: review 2, told the findings and the worker's summary.
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed src/a.ts.", id: "h2" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(2)
  expect(calls.spawn[1].brief).toContain("Fixed src/a.ts.")
  expect(calls.spawn[1].brief).toContain("src/a.ts:1 wrong")
  expect(calls.spawn[1].brief).toContain("This is review 2 of 2.")
  expect(store.dev9).toMatchObject({ review: "agent", "review.round": "2", status: "review" })
  expect(store.dev9["review.fix"]).toBeUndefined()
  expect(store.dev9.waiting).toBeUndefined()

  // Still changes after two reviews: Jacob's, and nothing more to the worker.
  const sends = calls.send.length
  rows = [rows[0]!, { block_id: "block:rev2", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev2"] = "VERDICT: changes\n- still wrong"
  await runner.tick()
  await until(() => store.dev9.review === "you")
  expect(calls.send).toHaveLength(sends)
  expect(store.dev9).toMatchObject({ review: "you", status: "review", waiting: "you" })
  expect(store.posted.at(-1)!.text).toContain("no agreement after 2 reviews")
})

// DEV-15154: the project's review.rounds, 4 unless set; an invalid value is said and the 4 holds.
async function throughRounds(settings: Labels, rounds: number) {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.settings(settings)
  const runner = new Runner(store, config, dir, undefined, rex)
  store.relabel("9", { "turn.at": new Date().toISOString() })
  const worker = { block_id: "block:w", session_id: "s", state: "working", agent: "claude" }
  for (let k = 1; k <= rounds; k++) {
    rows = [worker]
    enqueue({ kind: "ready", issue: "", block: "block:w", text: `Hand-off ${k}.`, id: `h${k}` }, dir)
    await runner.tick()
    expect(calls.spawn).toHaveLength(k)
    expect(store.dev9).toMatchObject({ review: "agent", "review.round": String(k), status: "review" })
    if (k > 1) expect(calls.spawn[k - 1].brief).toContain(`This is review ${k} of ${rounds}.`)
    const sends = calls.send.length
    rows = [worker, { block_id: `block:rev${k}`, session_id: "s", state: "done", since: later(), agent: "pi" }]
    answers[`block:rev${k}`] = `VERDICT: changes\n- wrong ${k}`
    await runner.tick()
    if (k < rounds) {
      await until(() => calls.send.length > sends)
      expect(store.posted.at(-1)!.text).toContain("sent to the worker")
      expect(calls.send.at(-1).text).toContain(`review ${k} of ${rounds}`)
      expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
    } else {
      await until(() => store.dev9.review === "you")
      expect(calls.send).toHaveLength(sends)
      expect(store.dev9).toMatchObject({ review: "you", status: "review", waiting: "you" })
      expect(store.posted.at(-1)!.text).toContain(`no agreement after ${rounds} reviews, so it's yours`)
    }
  }
}

test("with review.rounds unset, changes go back to the worker for 4 reviews before they're Jacob's (DEV-15154)", async () => {
  await throughRounds({}, 4)
}, 20_000)

test("a review.rounds that isn't a whole number of at least 1 is said in the runner's tab and 4 holds (DEV-15154)", async () => {
  const log = spyOn(console, "log")
  try {
    await throughRounds({ "review.rounds": "0" }, 4)
    const said = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("review.rounds"))
    expect(said).toHaveLength(1) // once, not at every look
    expect(said[0]).toContain(`screen's review.rounds "0" isn't a whole number of at least 1: 4 reviews instead`)
  } finally {
    log.mockRestore()
  }
}, 20_000)

// ---- per-project stages (DEV-180)

test("with agent review off, a hand-off is Jacob's review straight away", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.settings({ "review.agent": "off" })
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("a hand-off whose repo has gone since its agent started: no reviewer, it's Jacob's, and the thread says why (DEV-11154)", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const gone = join(mkdtempSync(join(tmpdir(), "review-gone-")), "ghost")
  store.relabel("9", { repo: "ghost", "review.fix": "1", "review.round": "1" })
  const runner = new Runner(store, { ...config, repos: { ghost: gone } }, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed it.", id: "g1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9).toMatchObject({ status: "review", waiting: "you" })
  expect(store.dev9["review.fix"]).toBeUndefined()
  const missing = store.posted.filter((p) => p.labels?.kind === "repo-missing")
  expect(missing).toHaveLength(1)
  expect(missing[0]!.labels).toMatchObject({ author: "runner" })
  expect(missing[0]!.text).toContain("**The reviewer didn't start**, so it's yours")
  expect(missing[0]!.text).toContain(`repo \`ghost\` is \`${gone}\` in the config, and that folder doesn't exist`)
})

test("a reviewer that doesn't start for another reason is Jacob's, with no repo-missing reply", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const runner = new Runner(store, { ...config, reviewer: "nobody" }, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "n1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9).toMatchObject({ status: "review", waiting: "you" })
  expect(store.posted.filter((p) => p.labels?.kind === "repo-missing")).toEqual([])
})

test("with your review off and pull requests on, the reviewer's approval goes to its pull request", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.settings({ "review.you": "off", prs: "on" })
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s2" }, dir)
  await runner.tick()
  expect(store.dev9.review).toBe("agent")
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nLooks right."
  await runner.tick()
  // The approval's note opened a turn: the worker is asked for its PR's description once it ends.
  await until(() => store.dev9.review === "handoff")
  expect(store.dev9).toMatchObject({ status: "review", review: "handoff", "review.by": "agent" })
  expect(store.dev9.waiting).toBeUndefined()
  expect(store.dev9["review.block"]).toBeUndefined()
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Noted."
  await runner.tick()
  await until(() => store.dev9["pr.text"] !== undefined)
  expect(store.dev9).toMatchObject({ status: "review", review: "pr", "review.by": "agent" })
  expect(store.dev9["pr.text"]).toBe(store.dev9["turn.at"]!)
  expect(store.dev9.waiting).toBeUndefined()
  expect(calls.send.at(-1).text).toContain("write the pull request's description")
})

test("a review Jacob asked for (R) is his, even with his review off; so is no agreement", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  work(r)
  store.settings({ "review.you": "off" })
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  expect(store.dev9["review.asked"]).toBe("1")
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nFine."
  await runner.tick()
  await until(() => store.dev9.review === "you")
  expect(store.dev9).toMatchObject({ review: "you", waiting: "you" })
  expect(store.dev9["review.asked"]).toBeUndefined()
})

test("with every stage off, a hand-off lands it and it goes to Done", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  store.settings({ "review.agent": "off", "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store, config, dir, undefined, rex)
  // Handed off mid-turn: it waits for the turn to end (landing closes the worker's tab at Done).
  store.relabel("9", { "turn.at": new Date().toISOString() })
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s3" }, dir)
  await runner.tick()
  await runner.landed()
  expect(store.dev9).toMatchObject({ status: "review", review: "handoff" })
  expect(needsYou([issue({ status: "review", review: "handoff" })])).toEqual([])
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => store.dev9.merge === "running" || store.dev9.status === "done")
  await runner.landed()
  expect(store.posted.some((p) => p.text === "Handed off.")).toBe(true)
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9.status).toBe("done")
  expect(store.posted.at(-1)!.text).toContain("**Not reviewed (review is off for this project) and merged**")
  const head = (ref: string) => Bun.spawnSync(["git", "rev-parse", ref], { cwd: r.dir }).stdout.toString().trim()
  expect(head("main")).toBe(head("issue-9"))
})

test("with both stages off and pull requests on, a turn that handed off ends with its pull request, not Jacob", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  store.settings({ "review.agent": "off", "review.you": "off", prs: "on" })
  const runner = new Runner(store, config, dir, undefined, rex)
  store.relabel("9", { "turn.at": new Date().toISOString() })
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "s4" }, dir)
  await runner.tick()
  // It waits for the turn it handed off in, then writes its PR's description in a turn of its own
  // (DEV-12682), never waiting for Jacob meanwhile.
  expect(store.dev9).toMatchObject({ status: "review", review: "handoff", "review.by": "none" })
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => store.dev9["pr.text"] !== undefined)
  expect(store.posted.some((p) => p.text === "Handed off.")).toBe(true)
  expect(store.dev9).toMatchObject({ status: "review", review: "pr" })
  expect(store.dev9.waiting).toBeUndefined() // the card shows ◇ PR, not ● you
  expect(calls.spawn).toHaveLength(0)
})

test("an R review that asks for changes stays Jacob's through its fix round, even with every stage off", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  work(r)
  store.settings({ "review.agent": "off", "review.you": "off", test: "none" })
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: changes\n- wrong"
  await runner.tick()
  await until(() => calls.send.length > 0)
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1", "review.asked": "1" })

  // The fix hand-off goes back to the reviewer (review 2), still asked by Jacob.
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed.", id: "f1" }, dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(2)
  expect(store.dev9).toMatchObject({ review: "agent", "review.round": "2", "review.asked": "1" })

  // Its approval is his, not a landing.
  rows = [rows[0]!, { block_id: "block:rev2", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev2"] = "VERDICT: approve\nFixed."
  await runner.tick()
  await until(() => store.dev9.review === "you")
  await runner.landed()
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.dev9.merge).toBeUndefined()
})

test("the reviewer's approval waits for the worker's turn to end before landing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  store.settings({ "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store, config, dir, undefined, rex)
  store.relabel("9", { "turn.at": new Date().toISOString() })
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "w1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nGood."
  await runner.tick()
  await until(() => store.dev9.review === "handoff")
  await runner.landed()
  expect(store.dev9).toMatchObject({ status: "review", review: "handoff", "review.by": "agent" })
  expect(store.dev9.merge).toBeUndefined()
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Handed off."
  await runner.tick()
  await until(() => store.dev9.merge === "running" || store.dev9.status === "done")
  await runner.landed()
  expect(store.dev9.status).toBe("done")
  expect(store.posted.at(-1)!.text).toContain("**Approved by the reviewer (your review is off) and merged**")
})

// DEV-11777: a pi reviewer at an overloaded or rate-limited reply says error, then working for its
// retry. Its review goes on, its tab stays open, and its verdict is the retry's.
test("a pi reviewer that retries after an error keeps its review and its tab", async () => {
  const { Runner } = await import("../src/runner")
  const { dir, store, config } = setup()
  const runner = new Runner(store, config, dir, undefined, rex)
  const now = () => new Date().toISOString()
  store.relabel("9", { status: "review", review: "agent", reviewer: "reviewer", "review.block": "block:rev1", "review.at": new Date(Date.now() - 5000).toISOString(), "review.round": "1" })
  const worker = { block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }
  rows = [worker, { block_id: "block:rev1", session_id: "s", state: "error", since: now(), agent: "pi" }]
  await runner.tick()
  await Bun.sleep(5)
  expect(calls.closed).toEqual([])
  expect(store.posted).toEqual([])
  expect(store.dev9["review.block"]).toBe("block:rev1")
  rows = [worker, { block_id: "block:rev1", session_id: "s", state: "working", since: now(), agent: "pi" }]
  await runner.tick()
  rows = [worker, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: changes\n- src/a.ts:1 wrong"
  await runner.tick()
  await until(() => calls.send.length > 0)
  expect(store.posted.map((p) => p.labels?.verdict)).toEqual(["changes"])
  expect(calls.closed).toEqual(["block:rev1"])
})

test("a hand-off waiting to land still lands when the worker's tab closes mid-turn", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, r, config } = setup()
  store.settings({ "review.agent": "off", "review.you": "off", test: "none" })
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "the work"], { cwd: r.wt, env })
  const runner = new Runner(store, config, dir, undefined, rex)
  store.relabel("9", { "turn.at": new Date(Date.now() - 20000).toISOString() }) // a gone pane ends a turn after 15s
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "g1" }, dir)
  await runner.tick()
  expect(store.dev9.review).toBe("handoff")
  rows = [] // its tab is gone, with no reply to read
  await runner.tick()
  await until(() => store.dev9.merge === "running" || store.dev9.status === "done")
  await runner.landed()
  expect(store.dev9.status).toBe("done")
  expect(store.dev9.review).toBeUndefined()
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
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "n1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nTests pass.\n- src/a.ts:9 could be a follow-up."
  await runner.tick()
  await until(() => store.dev9.review === "you")
  expect(calls.send).toHaveLength(1)
  expect(calls.send[0]).toMatchObject({ b: "block:w" })
  expect(calls.send[0].text).toContain("approved your work on this issue (review 1), with a note:")
  expect(calls.send[0].text).toContain("src/a.ts:9 could be a follow-up.")
  expect(calls.send[0].text).toContain("no action is needed")
  expect(calls.send[0].text).toContain("bin/issue new")
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.dev9["turn.at"]).toBeDefined() // its answer is a turn the runner opened

  // The worker answers: still in Jacob's review, its reply on the thread.
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  await runner.tick()
  expect(store.dev9).toMatchObject({ status: "review", review: "you" })
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Noted; filed DEV-12 for it."
  await runner.tick()
  await until(() => !store.dev9["turn.at"])
  expect(store.posted.at(-1)).toMatchObject({ text: "Noted; filed DEV-12 for it.", labels: { author: "claude" } })
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("an approval with nothing to say, or with no worker running, sends nothing", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const runner = new Runner(store, config, dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "q1" }, dir)
  await runner.tick()
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve"
  await runner.tick()
  await until(() => store.dev9.review === "you")
  expect(calls.send).toHaveLength(0)
  expect(store.dev9["turn.at"]).toBeUndefined()
})

test("an approval note says no action is needed, not to file remarks marked not blocking, and lists what agents filed (DEV-10407)", () => {
  const note = approvalNoteForWorker("pi", 1, "Not blocking: only add is tested.", "bin/issue", [{ key: "QAA-10040", title: "Add a test for sub in math.js" }])
  expect(note).toContain("no action is needed")
  expect(note).toContain("Don't file issues for remarks the reviewer marks as not blocking")
  expect(note).toContain("Open issues agents already filed in this project:\n\n- QAA-10040 Add a test for sub in math.js")
  expect(note.endsWith("Then reply in a line.")).toBe(true)
  expect(approvalNoteForWorker("pi", 1, "x", "bin/issue")).not.toContain("already filed")
})

// ---- DEV-11059: a reviewer's verdict while the worker's turn closes

// The worker hands off mid-turn, and its turn ends while review 1 runs; reading its reply waits
// until the reviewer's verdict (`verdict`) has opened the worker's next turn.
async function verdictWhileClosing(verdict: string) {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const { dir, store, config } = setup()
  const read = Promise.withResolvers<void>()
  const answer = async (b: string) => (b === "block:w" ? (await read.promise, "Handed off.") : (answers[b] ?? ""))
  const runner = new Runner(store, config, dir, undefined, { ...rex, answer })
  store.relabel("9", { "turn.at": new Date().toISOString() })
  rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did the thing.", id: "h1" }, dir)
  await runner.tick()
  const ended = store.dev9["turn.at"]
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }, { block_id: "block:rev1", session_id: "s", state: "working", agent: "pi" }]
  await runner.tick() // the worker's turn starts closing, its reply not read yet
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = verdict
  await runner.tick()
  await until(() => calls.send.length > 0)
  const opened = store.dev9["turn.at"]
  expect(opened).toBeDefined()
  expect(opened).not.toBe(ended)
  read.resolve()
  await until(() => store.posted.some((p) => p.text === "Handed off."))
  await Bun.sleep(10)
  return { store, opened }
}

test("a reviewer's findings sent while the worker's last turn closes leave the turn they opened open", async () => {
  const { store, opened } = await verdictWhileClosing("VERDICT: changes\n- src/a.ts:1 wrong")
  expect(store.dev9["turn.at"]).toBe(opened)
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(store.dev9.waiting).toBeUndefined()
})

test("a reviewer's approval note sent while the worker's last turn closes leaves the note's turn open", async () => {
  const { store, opened } = await verdictWhileClosing("VERDICT: approve\nTests pass.\n- src/a.ts:9 could be a follow-up.")
  expect(store.dev9["turn.at"]).toBe(opened)
  expect(store.dev9["turn.note"]).toBe(opened)
  expect(store.dev9).toMatchObject({ status: "review", review: "you" })
})

// ---- the agents limit counts reviewers (DEV-13287)

// The project `screen` with room for two agents, both taken: DEV-10's worker and DEV-12's reviewer,
// each running. DEV-11 waits in Todo to start. DEV-9's worker is running too.
function full(s: ReturnType<typeof setup>) {
  s.store.settings({ agents: "2" })
  s.store.put(
    task("10", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:x" }),
    task("11", { project: "screen", status: "todo", agent: "claude" }),
    task("12", { project: "screen", status: "review", agent: "claude", review: "agent", "review.block": "block:y", "review.at": new Date().toISOString() }),
  )
  rows = [
    { block_id: "block:w", session_id: "s", state: "idle", agent: "claude" },
    { block_id: "block:x", session_id: "s", state: "idle", agent: "claude" },
    { block_id: "block:y", session_id: "s", state: "working", agent: "pi" },
  ]
}

test("a hand-off with the project's agents all running waits for room, then takes it before a start", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const s = setup()
  const { dir, store, config } = s
  full(s)
  const runner = new Runner(store, config, dir, undefined, rex)

  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "q1" }, dir)
  await runner.tick()
  await runner.started()
  expect(calls.spawn).toHaveLength(0) // neither DEV-9's reviewer nor DEV-11's worker
  expect(store.dev9).toMatchObject({ status: "review", review: "agent" })
  expect(store.dev9["review.due"]).toBeString()
  expect(store.dev9["review.block"]).toBeUndefined()
  expect(store.issue("9").reviewDue).toBe(store.dev9["review.due"]!)
  const note = store.posted.filter((p) => p.text.startsWith("**The review waits for room**"))
  expect(note).toHaveLength(1)
  expect(note[0]!.text).toContain("reviewer starts when one of screen's 2 agents finishes")
  expect(note[0]!.labels).toMatchObject({ author: "runner" })

  // Another look while full: nothing starts, nothing more is said.
  await runner.tick()
  await runner.started()
  expect(calls.spawn).toHaveLength(0)
  expect(store.posted.filter((p) => p.text.startsWith("**The review waits for room**"))).toHaveLength(1)

  // DEV-10 hands off by hand (no review for it): one slot frees, and DEV-9's review takes it, not DEV-11's start.
  store.relabel("10", { status: "review", review: "you" })
  await runner.tick()
  await runner.started()
  expect(calls.spawn.map((o) => o.label)).toEqual(["DEV-9 review"])
  expect(store.dev9).toMatchObject({ status: "review", review: "agent", "review.block": "block:rev1", "review.round": "1" })
  expect(store.dev9["review.due"]).toBeUndefined()
  expect(store.labels("11").status).toBe("todo")

  // DEV-12's reviewer is done with (moved to Done by hand): now DEV-11 starts.
  store.relabel("12", { status: "done", "review.block": undefined })
  rows = [...rows, { block_id: "block:rev1", session_id: "s", state: "working", agent: "pi" }]
  await runner.tick()
  await runner.started()
  expect(calls.spawn.map((o) => o.label)).toEqual(["DEV-9 review", "DEV-11"])
})

test("findings go to a running worker with no room; its next hand-off waits, then review 2 starts with them", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const s = setup()
  const { dir, store, config } = s
  full(s)
  // DEV-9 is in review 1 on top of the two: the limit was lowered meanwhile.
  store.relabel("9", { status: "review", review: "agent", "review.block": "block:r1", "review.at": new Date(Date.now() - 1000).toISOString(), "review.round": "1", reviewer: "reviewer" })
  rows = [...rows, { block_id: "block:r1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:r1"] = "VERDICT: changes\n- src/a.ts:1 wrong"
  const runner = new Runner(store, config, dir, undefined, rex)
  await runner.tick()
  await until(() => calls.send.length > 0)
  // The fix is a turn of the worker already running: no room needed.
  expect(calls.send.at(-1)).toMatchObject({ b: "block:w" })
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(calls.spawn).toHaveLength(0)

  // Its fix handed off: still no room (DEV-10 and DEV-12), so review 2 waits.
  rows = rows.filter((r) => r.block_id !== "block:r1")
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed src/a.ts.", id: "f1" }, dir)
  await runner.tick()
  await runner.started()
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9).toMatchObject({ status: "review", review: "agent", "review.fix": "1" })
  expect(store.dev9["review.due"]).toBeString()

  store.relabel("12", { status: "done", "review.block": undefined })
  await runner.tick()
  await runner.started()
  expect(calls.spawn.map((o) => o.label)).toEqual(["DEV-9 review"])
  expect(calls.spawn[0].brief).toContain("review 2 of 4")
  expect(calls.spawn[0].brief).toContain("src/a.ts:1 wrong")
  expect(calls.spawn[0].brief).toContain("Fixed src/a.ts.")
  expect(store.dev9).toMatchObject({ "review.round": "2", "review.block": "block:rev1" })
  expect(store.dev9["review.fix"]).toBeUndefined()
  expect(store.dev9["review.due"]).toBeUndefined()
})

test("R with no room waits as Jacob's review, then starts as one", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const s = setup()
  const { dir, store, r, config } = s
  work(r)
  full(s)
  store.relabel("10", { status: "review", review: "you", "rex.block": undefined }) // DEV-9's worker is the second
  const runner = new Runner(store, config, dir, undefined, rex)
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  await runner.tick()
  await runner.started()
  expect(calls.spawn).toHaveLength(0)
  expect(store.dev9).toMatchObject({ status: "review", review: "agent", "review.asked": "1" })
  // In review, DEV-9's worker no longer counts: its reviewer has room on the next look.
  await runner.tick()
  await runner.started()
  expect(calls.spawn.map((o) => o.label)).toEqual(["DEV-9 review"])
  expect(store.dev9).toMatchObject({ "review.asked": "1", "review.round": "1" })
})

// DEV-9 waits for room (a hand-off's first review), and DEV-10's worker hands off by hand, so
// there's room for it on the next look. `gate`: the reviewer's tab opens only once it resolves.
function waitingWithRoom(s: ReturnType<typeof setup>, gate: Promise<void> = Promise.resolve()) {
  full(s)
  s.store.relabel("9", { status: "review", review: "agent", "review.due": new Date(Date.now() - 1000).toISOString() })
  s.store.relabel("10", { status: "review", review: "you" })
  const deps = { ...rex, spawn: async (o: any) => (calls.spawn.push(o), await gate, { block_id: `block:rev${calls.spawn.length}`, session_id: "s" }) }
  return deps
}

test("a waiting review whose reviewer didn't start, and the board won't take that either, isn't tried again each look", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  const runner = new Runner(s.store, s.config, s.dir, undefined, waitingWithRoom(s))
  s.store.relabel("11", { status: "backlog" }) // no start to fail beside it (that a stalled review holds no room is test/starting.test.ts's)
  s.store.board.refuse("label", "no labels for you")
  for (let i = 0; i < 5; i++) {
    await runner.tick()
    await runner.started()
  }
  const reviewers = () => calls.spawn.filter((o) => o.label === "DEV-9 review")
  expect(reviewers()).toHaveLength(1) // one tab, closed when its labels weren't taken
  expect(calls.closed).toEqual(["block:rev1"])
  expect(s.store.dev9["review.due"]).toBeString()
  expect(runner.lastError).toContain("DEV-9's reviewer didn't start, and it couldn't be given to you")
  // once something about the issue changes, it's tried again
  s.store.board.refuse("label", null)
  s.store.relabel("9", { title: "touched" })
  await runner.tick()
  await runner.started()
  expect(reviewers()).toHaveLength(2)
  expect(s.store.dev9["review.block"]).toBeString()
})

test("an approval while a waiting review's reviewer starts waits for it, so the landing's Done stands", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  work(s.r)
  s.store.settings({ test: "none" })
  const gate = Promise.withResolvers<void>()
  const runner = new Runner(s.store, s.config, s.dir, undefined, waitingWithRoom(s, gate.promise))
  await runner.tick()
  await until(() => calls.spawn.length > 0)
  const approved = runner.approve(s.store.issue("9"), s.r.dir)
  // Time for a landing to finish, were it not waiting: the reviewer's tab opens only after.
  await until(() => s.store.dev9.status === "done")
  expect(s.store.dev9.status).toBe("review") // not landed under the starting reviewer
  gate.resolve()
  await approved
  await runner.started()
  await runner.landed()
  expect(s.store.dev9.status).toBe("done")
  expect(s.store.dev9["review.due"]).toBeUndefined()
})

test("an issue moved to Done while its waiting reviewer starts: the tab closes, and it stays Done", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  const gate = Promise.withResolvers<void>()
  const runner = new Runner(s.store, s.config, s.dir, undefined, waitingWithRoom(s, gate.promise))
  await runner.tick()
  await until(() => calls.spawn.length > 0)
  s.store.relabel("9", { status: "done" })
  gate.resolve()
  await runner.started()
  expect(calls.closed).toEqual(["block:rev1"])
  expect(s.store.dev9.status).toBe("done")
  expect(s.store.dev9["review.block"]).toBeUndefined()
})

// DEV-13867: x or a move to In Progress while the reviewer's tab opens takes the issue out of review;
// the start mustn't put it back In Review under its worker, mid-turn on his changes.
test("an issue sent back to In Progress while its waiting reviewer starts: the tab closes, and it stays In Progress", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  const gate = Promise.withResolvers<void>()
  const runner = new Runner(s.store, s.config, s.dir, undefined, waitingWithRoom(s, gate.promise))
  await runner.tick()
  await until(() => calls.spawn.length > 0)
  s.store.relabel("9", { status: "progress", "review.fix": "1" })
  gate.resolve()
  await runner.started()
  expect(calls.closed).toEqual(["block:rev1"])
  expect(s.store.dev9.status).toBe("progress")
  expect(s.store.dev9["review.block"]).toBeUndefined()
  expect(s.store.dev9.reviewer).toBeUndefined()
})

// R may start from In Progress: staying there isn't leaving review, and a hand-off meanwhile (which
// leaves the review to the starting reviewer) is still its review; a move to Todo is out of it.
test("R from In Progress: the reviewer attaches when it stays there or is handed off meanwhile, not when it moves to Todo", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  for (const [to, attached] of [[null, true], ["review", true], ["todo", false]] as const) {
    const { dir, store, r, config } = setup()
    work(r)
    const gate = Promise.withResolvers<void>()
    const deps = { ...rex, spawn: async (o: any) => (calls.spawn.push(o), await gate.promise, { block_id: `block:rev${calls.spawn.length}`, session_id: "s" }) }
    const runner = new Runner(store, config, dir, undefined, deps)
    rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
    enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
    const ticked = runner.tick()
    await until(() => calls.spawn.length > 0)
    if (to) store.relabel("9", { status: to })
    gate.resolve()
    await ticked
    await runner.started()
    if (attached) {
      expect(calls.closed).toEqual([])
      expect(store.dev9).toMatchObject({ "review.block": "block:rev1", status: "review" })
    } else {
      expect(calls.closed).toEqual(["block:rev1"])
      expect(store.dev9).toMatchObject({ status: "todo" })
      expect(store.dev9["review.block"]).toBeUndefined()
    }
  }
})

test("a second hand-off while the waiting reviewer starts leaves it starting: not Jacob's, no wait note", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  const gate = Promise.withResolvers<void>()
  s.store.relabel("9", { "review.fix": "1", "review.round": "1" })
  const runner = new Runner(s.store, s.config, s.dir, undefined, waitingWithRoom(s, gate.promise))
  await runner.tick()
  await until(() => calls.spawn.length > 0)
  await runner.handle({ kind: "ready", issue: "", block: "block:w", text: "Did it again.", id: "again" })
  expect(s.store.dev9.waiting).toBeUndefined()
  expect(s.store.dev9["review.fix"]).toBe("1")
  expect(s.store.posted.filter((p) => p.text.startsWith("**The review waits for room**"))).toEqual([])
  gate.resolve()
  await runner.started()
  expect(calls.spawn).toHaveLength(1)
  expect(s.store.dev9).toMatchObject({ "review.block": "block:rev1", "review.round": "2" })
})

test("a review that waited and left review another way doesn't keep its place, nor hold the worker's turns", async () => {
  const { Runner } = await import("../src/runner")
  const { Watcher } = await import("../src/watch")
  const { Actions } = await import("../src/actions")
  const { hisReview } = await import("../src/model")
  const s = setup()
  s.store.relabel("9", { status: "review", review: "agent", "review.asked": "1", "review.due": "2026-12-01T10:00:00.000Z", "turn.at": new Date(Date.now() - 2000).toISOString() })
  const watcher = new Watcher(s.store)
  const actions = new Actions(s.store, watcher)
  await actions.move(s.store.issue("9"), "progress", s.r.dir)
  for (const k of ["review.due", "review", "review.asked"] as const) expect(s.store.dev9[k]).toBeUndefined()
  // its worker's next turn ends with a question: Jacob's move
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Which database should I use?"
  const runner = new Runner(s.store, s.config, s.dir, undefined, rex)
  await runner.tick()
  await until(() => s.store.dev9.waiting === "you")
  expect(s.store.dev9.waiting).toBe("you")
  // back in review it's his review, not a reviewer's that never comes
  await actions.move(s.store.issue("9"), "review", s.r.dir)
  expect(hisReview(s.store.issue("9"))).toBe(true)
})

test("an R review's fix round that waited for room, moved out of review, is still his: its next review's approval comes to him (DEV-14082)", async () => {
  const { Runner } = await import("../src/runner")
  const { Watcher } = await import("../src/watch")
  const { Actions } = await import("../src/actions")
  const { enqueue } = await import("../src/requests")
  const s = setup()
  work(s.r)
  s.store.settings({ "review.agent": "off", "review.you": "off", test: "none" })
  // his R asked for changes; the fix's hand-off found no room, so review 2 waits
  s.store.relabel("9", { status: "review", review: "agent", "review.asked": "1", "review.fix": "1", "review.round": "1", "review.due": "2026-12-01T10:00:00.000Z" })
  const actions = new Actions(s.store, new Watcher(s.store))
  await actions.move(s.store.issue("9"), "progress", s.r.dir)
  expect(s.store.dev9).toMatchObject({ status: "progress", "review.asked": "1", "review.fix": "1" })
  for (const k of ["review.due", "review"] as const) expect(s.store.dev9[k]).toBeUndefined()

  // the worker hands off again, with room now: review 2 is still the one he asked for
  const runner = new Runner(s.store, s.config, s.dir, undefined, rex)
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed.", id: "f1" }, s.dir)
  await runner.tick()
  expect(calls.spawn).toHaveLength(1)
  expect(s.store.dev9).toMatchObject({ review: "agent", "review.round": "2", "review.asked": "1" })
  rows = [rows[0]!, { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" }]
  answers["block:rev1"] = "VERDICT: approve\nFixed."
  await runner.tick()
  await until(() => s.store.dev9.review === "you")
  await runner.landed()
  expect(s.store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(s.store.dev9.merge).toBeUndefined()
})

test("a waiting fix round moved to Done takes his R with it, as review.fix goes too (DEV-14082)", async () => {
  const { Watcher } = await import("../src/watch")
  const { Actions } = await import("../src/actions")
  const s = setup()
  s.store.relabel("9", { status: "review", review: "agent", "review.asked": "1", "review.fix": "1", "review.round": "1", "review.due": "2026-12-01T10:00:00.000Z" })
  await new Actions(s.store, new Watcher(s.store)).move(s.store.issue("9"), "done", s.r.dir)
  for (const k of ["review.due", "review", "review.asked", "review.fix"] as const) expect(s.store.dev9[k]).toBeUndefined()
})

test("a landing that fails for Jacob to sort out takes the old review.due off", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  work(s.r)
  s.store.settings({ test: "none", push: "on" })
  Bun.spawnSync(["git", "remote", "set-url", "origin", `${s.r.dir}-gone.git`], { cwd: s.r.dir })
  s.store.relabel("9", { status: "review", review: "you", "review.due": "2026-12-01T10:00:00.000Z" })
  rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(s.store, s.config, s.dir, undefined, rex)
  await runner.approve(s.store.issue("9"), s.r.dir)
  await runner.landed()
  expect(s.store.posted.some((p) => p.labels?.kind === "merge-failed")).toBe(true)
  expect(s.store.dev9).toMatchObject({ status: "review", review: "you" })
  expect(s.store.dev9["review.due"]).toBeUndefined()
})

test("a landing a restart cut off, approved while its review waited for room, is his review, and that review doesn't start (DEV-13870)", async () => {
  const { Runner } = await import("../src/runner")
  const { hisReview } = await import("../src/model")
  for (const due of [{ "review.due": "2026-12-01T10:00:00.000Z" }, {}]) {
    const s = setup()
    const deps = waitingWithRoom(s)
    s.store.relabel("11", { status: "backlog" })
    // as a runner stopped mid-landing leaves it: startLanding took review.due off, an older one didn't
    s.store.relabel("9", { "review.due": undefined, ...due, merge: "running", "merge.at": "2026-12-16T10:00:00.000Z", approved: "jacob", "approved.at": "2026-12-16T10:00:00.000Z" })
    const runner = new Runner(s.store, s.config, s.dir, undefined, deps)
    await runner.tick()
    await until(() => !s.store.dev9.merge)
    await runner.tick()
    await runner.started()
    expect(s.store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
    expect(s.store.dev9["review.due"]).toBeUndefined()
    expect(hisReview(s.store.issue("9"))).toBe(true)
    expect(calls.spawn.filter((o) => o.label === "DEV-9 review")).toEqual([])
  }
})

test("a landing a restart cut off, moved out of review meanwhile, keeps his status and loses only its leftover review (DEV-13870)", async () => {
  const { Runner } = await import("../src/runner")
  for (const status of ["canceled", "backlog", "progress"] as const) {
    const s = setup()
    s.store.relabel("9", { status, review: "agent", merge: "running", "merge.at": "2026-12-16T10:00:00.000Z" })
    rows = []
    const runner = new Runner(s.store, s.config, s.dir, undefined, rex)
    await runner.tick()
    await until(() => !s.store.dev9.merge)
    expect(s.store.dev9.status).toBe(status)
    expect(s.store.dev9.review).toBeUndefined()
    expect(s.store.dev9["review.due"]).toBeUndefined()
  }
})

test("a landing a restart cut off while its reviewer is at work leaves that review alone", async () => {
  const { Runner } = await import("../src/runner")
  const s = setup()
  s.store.relabel("9", { status: "review", review: "agent", "review.block": "block:rev", "review.at": new Date().toISOString(), merge: "running", "merge.at": "2026-12-16T10:00:00.000Z" })
  rows = [{ block_id: "block:rev", session_id: "s", state: "working", agent: "pi" }]
  const runner = new Runner(s.store, s.config, s.dir, undefined, rex)
  await runner.tick()
  await until(() => !s.store.dev9.merge)
  expect(s.store.dev9).toMatchObject({ status: "review", review: "agent", "review.block": "block:rev" })
})

test("a hand-off while R's review waits for room keeps that review, Jacob's, even with every stage off", async () => {
  const { Runner } = await import("../src/runner")
  const { enqueue } = await import("../src/requests")
  const s = setup()
  const { dir, store, r, config } = s
  work(r)
  full(s)
  store.settings({ agents: "2", "review.agent": "off", "review.you": "off", test: "none" })
  store.relabel("10", { status: "review", review: "you", "rex.block": undefined }) // DEV-9's worker is the second
  const runner = new Runner(store, config, dir, undefined, rex)
  enqueue({ kind: "review", issue: "9", repo: r.dir }, dir)
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Did it.", id: "w1" }, dir)
  await runner.tick()
  await runner.started()
  await runner.landed()
  expect(store.dev9).toMatchObject({ status: "review", review: "agent", "review.asked": "1" })
  expect(store.dev9["review.due"]).toBeString()
  expect(store.posted.some((p) => p.text.includes("merged"))).toBe(false)
  await runner.tick()
  await runner.started()
  expect(calls.spawn.map((o) => o.label)).toEqual(["DEV-9 review"])
  expect(store.dev9).toMatchObject({ "review.asked": "1", "review.block": "block:rev1" })
})

test("a waiting review whose reviewer doesn't start is wholly Jacob's review", async () => {
  const { Runner } = await import("../src/runner")
  const { hisReview } = await import("../src/model")
  const s = setup()
  const runner = new Runner(s.store, { ...s.config, reviewer: "nobody" }, s.dir, undefined, waitingWithRoom(s))
  await runner.tick()
  await runner.started()
  expect(calls.spawn).toHaveLength(0)
  expect(s.store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(s.store.dev9["review.due"]).toBeUndefined()
  expect(hisReview(s.store.issue("9"))).toBe(true)
})

// ---- DEV-13936: findings called undelivered that arrived after all (DEV-12676, load around 30)

// The reviewer asks for changes; the findings are pasted but not seen in time, so they're Jacob's.
// `arrive` settles whether they show up in the worker's transcript later.
async function findingsLate(extra: Labels = {}) {
  const { Runner } = await import("../src/runner")
  const { Undelivered } = await import("../src/deliver")
  const { dir, store, config } = setup()
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((r) => (arrive = r))
  const deliver = async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
  }
  const runner = new Runner(store, config, dir, undefined, { ...rex, deliver })
  store.relabel("9", { status: "review", review: "agent", reviewer: "reviewer", "review.round": "1", "review.block": "block:rev1", "review.at": new Date().toISOString(), ...extra })
  rows = [
    { block_id: "block:w", session_id: "s", state: "idle", agent: "claude" },
    { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" },
  ]
  answers["block:rev1"] = "VERDICT: changes\n- src/a.ts:1 wrong"
  await runner.tick()
  await until(() => store.dev9.review === "you")
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.dev9.undelivered).toStartWith("findings@")
  expect(store.dev9["turn.at"]).toBeUndefined()
  return { store, runner, arrive, posts: store.posted.length, opened: store.dev9.undelivered!.split("@")[1]! }
}

test("findings called undelivered that show up later go back to the worker's round, and nothing more is posted", async () => {
  const { store, arrive, posts } = await findingsLate()
  arrive(true)
  await until(() => store.dev9.status === "progress")
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(store.dev9["turn.at"]).toBeString()
  for (const l of ["waiting", "waiting.at", "review", "undelivered"] as const) expect(store.dev9[l]).toBeUndefined()
  expect(store.posted).toHaveLength(posts)
})

test("the worker starting on findings called undelivered takes the failure back: never Jacob's move with a turn open", async () => {
  const { store, runner, arrive } = await findingsLate()
  arrive(false) // not seen in the transcript (or the runner restarted): the agent working is the evidence
  rows = [{ block_id: "block:w", session_id: "s", state: "working", since: later(), agent: "claude" }]
  await runner.tick()
  await until(() => store.dev9["turn.at"] !== undefined)
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  for (const l of ["waiting", "waiting.at", "review", "undelivered"] as const) expect(store.dev9[l]).toBeUndefined()
})

test("findings seen late after the worker already finished on them: their turn is the delivery's, so it closes", async () => {
  const { store, runner, arrive, opened } = await findingsLate()
  // The worker took them and finished between the runner's looks, before the watch saw them.
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Fixed src/a.ts."
  await Bun.sleep(5)
  arrive(true)
  await until(() => store.dev9.status === "progress")
  expect(store.dev9["turn.at"]).toBe(opened) // when the findings' delivery opened it, not when they were seen
  await runner.tick()
  await until(() => store.posted.some((p) => p.text === "Fixed src/a.ts."))
  await until(() => store.dev9["turn.at"] === undefined)
  expect(store.dev9["turn.at"]).toBeUndefined()
  expect(store.dev9.waiting).toBe("you")
})

test("findings whose delivery waited behind a draft still count as theirs when the worker starts on them (review 3)", async () => {
  const { store, runner, arrive } = await findingsLate()
  arrive(false)
  // The send waited ten minutes behind text in the prompt before it was pasted, then the look: the
  // delivery's turn opened long before it was called failed.
  const at = new Date(Date.now() - 10 * 60_000 - 30_000).toISOString()
  store.relabel("9", { undelivered: `findings@${at}@${new Date().toISOString()}` })
  rows = [{ block_id: "block:w", session_id: "s", state: "working", since: later(), agent: "claude" }]
  await runner.tick()
  await until(() => store.dev9["turn.at"] !== undefined)
  expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1" })
  expect(store.dev9.undelivered).toBeUndefined()
})

test("findings taken back keep R's review.asked and Jacob's standing approval, as on time (review 5)", async () => {
  const approval = { approved: "jacob", "approved.at": "2026-12-15T10:00:00.000Z", "approved.fails": "1" }
  for (const path of ["watch", "start"] as const) {
    const { store, runner, arrive } = await findingsLate({ "review.asked": "1", ...approval })
    expect(store.dev9["review.asked"]).toBeUndefined() // his review meanwhile, as before
    expect(store.dev9.approved).toBeUndefined()
    if (path === "watch") arrive(true)
    else {
      arrive(false)
      rows = [{ block_id: "block:w", session_id: "s", state: "working", since: later(), agent: "claude" }]
      await runner.tick()
    }
    await until(() => store.dev9.status === "progress")
    expect(store.dev9).toMatchObject({ status: "progress", "review.fix": "1", "review.asked": "1", ...approval })
    expect(store.dev9["undelivered.kept"]).toBeUndefined()
  }
})

test("findings that show up after Jacob moved the issue on change nothing but drop the mark", async () => {
  const { store, arrive } = await findingsLate()
  store.relabel("9", { waiting: undefined, "waiting.at": undefined }) // he wrote in its thread
  arrive(true)
  await until(() => store.dev9.undelivered === undefined)
  expect(store.dev9).toMatchObject({ status: "review", review: "you" })
  expect(store.dev9["turn.at"]).toBeUndefined()
})

// ---- review 2: a late approval note leaves the issue in Jacob's review, by either path

// The reviewer approves with a note, the note is called undelivered: the issue is Jacob's review.
async function noteLate() {
  const { Runner } = await import("../src/runner")
  const { Undelivered } = await import("../src/deliver")
  const { dir, store, config } = setup()
  let arrive!: (ok: boolean) => void
  const late = new Promise<boolean>((r) => (arrive = r))
  const deliver = async () => {
    throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
  }
  const runner = new Runner(store, config, dir, undefined, { ...rex, deliver })
  store.relabel("9", { status: "review", review: "agent", reviewer: "reviewer", "review.round": "1", "review.block": "block:rev1", "review.at": new Date().toISOString() })
  rows = [
    { block_id: "block:w", session_id: "s", state: "idle", agent: "claude" },
    { block_id: "block:rev1", session_id: "s", state: "done", since: later(), agent: "pi" },
  ]
  answers["block:rev1"] = "VERDICT: approve\nTests pass.\n- src/a.ts:9 could be a follow-up."
  await runner.tick()
  await until(() => store.dev9.review === "you")
  await until(() => store.dev9.undelivered !== undefined)
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.dev9.undelivered).toStartWith("note@")
  expect(store.dev9["turn.at"]).toBeUndefined()
  return { store, runner, arrive }
}

// Its answer ends: still Jacob's review, waiting for him, as when the note arrived in time.
async function answered(store: Board, runner: { tick: () => Promise<void> }) {
  rows = [{ block_id: "block:w", session_id: "s", state: "done", since: later(), agent: "claude" }]
  answers["block:w"] = "Noted; filed DEV-12 for it."
  await Bun.sleep(5)
  await runner.tick()
  await until(() => !store.dev9["turn.at"])
  expect(store.posted.at(-1)).toMatchObject({ text: "Noted; filed DEV-12 for it." })
  expect(store.dev9).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(store.dev9.undelivered).toBeUndefined()
}

test("a late note the watch sees gets its note's turn back, and the issue stays Jacob's review", async () => {
  const { store, runner, arrive } = await noteLate()
  arrive(true)
  await until(() => store.dev9["turn.note"] !== undefined)
  expect(store.dev9).toMatchObject({ status: "review", review: "you" })
  await answered(store, runner)
})

test("a late note the worker starts on before the watch sees it is the note's turn, not a request for changes", async () => {
  const { store, runner, arrive } = await noteLate()
  arrive(false)
  rows = [{ block_id: "block:w", session_id: "s", state: "working", since: later(), agent: "claude" }]
  await runner.tick()
  await until(() => store.dev9["turn.at"] !== undefined)
  expect(store.dev9["turn.note"]).toBe(store.dev9["turn.at"])
  expect(store.dev9).toMatchObject({ status: "review", review: "you" })
  await answered(store, runner)
})
