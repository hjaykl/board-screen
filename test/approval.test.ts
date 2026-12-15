// Jacob's approval stands through a fix (DEV-10841): the rules, then the runner from his `a` through
// a failed landing, the worker's fix and the reviewer's verdict (real git in throwaway repos; Rex and
// the board faked: no network, no panes).
import { afterAll, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterFailure, APPROVED, approvedLabels, dropsOf, keepsApproval, RETRIES } from "../src/approval"
import type { Issue, Reply } from "../src/model"
import { enqueue } from "../src/requests"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"
import { ensure } from "../src/worktrees"

test("an approval stands through a failed landing while a reviewer checks the fix, until it fails too often", () => {
  const at = (fails: number, o = {}) => afterFailure({ approved: true, agentReview: true, fails, ...o })
  expect(RETRIES).toBe(2)
  expect([1, 2, 3, 4].map((n) => at(n))).toEqual(["stands", "stands", "stands", "too-often"]) // failing again more than twice
  expect(at(1, { agentReview: false })).toBe("none")
  expect(at(1, { approved: false })).toBe("none")
})

test("approval=each-time turns it off; anything else leaves it on", () => {
  expect([null, "", "stands", "each-time", " Each-Time "].map(keepsApproval)).toEqual([true, true, true, false, false])
})

test("the needs he said to drop are dropped later only when nothing new is waited on", () => {
  const saved = approvedLabels("x", ["12", "13"])["approved.drop"]!
  expect(dropsOf(saved, ["12"])).toEqual(["12"]) // 13 completed meanwhile
  expect(dropsOf(saved, ["12", "14"])).toEqual([]) // 14 he wasn't asked about
  expect(dropsOf(null, ["12"])).toEqual([])
  expect(dropsOf("not json", ["12"])).toEqual([])
})

// ---- the runner

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", file)
}
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-approval-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string

// main and issue-9 both changed the same line of `a` since they parted, so landing conflicts.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  state = join(dir, "state")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  git(repo, "init", "-q", "-b", "main")
  commit(repo, "a", "1\n")
  wt = (await ensure(repo, "issue-9", null, root))!.path
  commit(wt, "a", "theirs\n")
  commit(repo, "a", "main's\n")
})
/** What the worker does about the conflict: its branch onto main, its own line kept. */
const resolve = () => {
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, "a", "both\n")
}

type Labels = Record<string, string>
const later = () => new Date(Date.now() + 1000).toISOString()
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(10)
  expect(ok()).toBe(true)
}

/** An issue in Jacob's review with its worker idle in block:w, and a runner over it. */
function board(project: Labels = {}, extra: Labels = {}) {
  const labels: Labels = { status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "issue-9", ...extra }
  const settings: Labels = { test: "none", ...project }
  const posted: { text: string; labels?: Labels }[] = []
  const sent: string[] = []
  const briefs: string[] = []
  const dropped: string[] = []
  const waited: boolean[] = [] // whether it waited for Jacob, after each write
  let needs: string[] = []
  let answers: Labels = {}
  let rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const toIssue = () =>
    ({ id: "9", key: "DEV-9", team: { channel: "dev", key: "DEV", name: "Dev" }, title: "x", body: "", status: labels.status, project: "p", agent: "claude", parent: null, waitingYou: !!labels.waiting, waitingSince: null, review: labels.review ?? null, merging: !!labels.merge, needs: [], createdAt: "", version: 1 }) as unknown as Issue
  const store = {
    readError: null,
    find: (id: string) => (id === "9" || id === "DEV-9" ? toIssue() : null),
    issues: () => [toIssue()],
    labelOf: (_id: string, k: string) => labels[k] ?? null,
    projectLabel: (_slug: string | null, k: string) => settings[k] ?? null,
    taskState: () => "ready",
    openNeeds: () => needs,
    keyOf: (id: string) => `DEV-${id}`,
    completeTask: async () => {},
    dropNeeds: async () => void (dropped.push(...needs), (needs = [])),
    reply: async (_id: string, text: string, l?: Labels) => (posted.push({ text, labels: l }), { id: String(posted.length) }),
    label: async (_id: string, set: Labels, unset: string[] = []) => {
      Object.assign(labels, set)
      for (const k of unset) delete labels[k]
      waited.push(!!labels.waiting)
    },
    thread: async (): Promise<Reply[]> => posted.map((p, i) => ({ id: String(i), who: p.labels?.author ?? "jacob", agent: !!p.labels?.author, kind: p.labels?.kind ?? null, text: p.text, at: "", version: 1, labels: p.labels ?? {} })),
  } as unknown as Store
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async (b) => answers[b] ?? "",
    spawn: async (o: any) => (briefs.push(o.brief), { block_id: `block:rev${briefs.length}`, session_id: "s" }),
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async (_row, text) => void sent.push(text),
  })
  const worker = (state: string, reply = "Handed off.") => {
    rows = [{ block_id: "block:w", session_id: "s", state, agent: "claude", ...(state === "done" ? { since: later() } : {}) }]
    answers["block:w"] = reply
  }
  return {
    labels, settings, posted, sent, briefs, dropped, waited, runner, worker,
    need: (ids: string[]) => void (needs = ids),
    approvals: () => APPROVED.filter((k) => k in labels),
    /** Jacob's `a`, and the landing it starts. */
    async approve(drop: string[] = []) {
      await runner.tick() // it sees the worker's pane
      await runner.approve(toIssue(), repo, drop)
      await runner.landed()
    },
    /** The worker's turn (the one the merge error or the findings opened) ends with `issue ready`. */
    async handOff() {
      enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed it.", id: `h${posted.length}` }, state)
      await runner.tick()
      worker("done")
      await runner.tick()
      await until(() => !labels["turn.at"])
    },
    /** The reviewer's turn ends with this verdict, and what follows settles. */
    async verdict(text: string) {
      const block = labels["review.block"]!
      answers[block] = text
      rows = [rows[0], { block_id: block, session_id: "s", state: "done", since: later(), agent: "pi" }]
      await runner.tick()
      await until(() => !labels["review.block"] && runner.idle())
      await runner.landed()
      rows = [rows[0]]
    },
  }
}

test("a conflict fix the reviewer passes merges on Jacob's first approval, without waiting for him", async () => {
  const b = board()
  await b.approve()
  const at = b.labels["approved.at"]!
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1" })
  expect(b.labels.review).toBeUndefined()
  expect(b.labels.waiting).toBeUndefined()
  expect(b.posted.at(-1)!.labels).toMatchObject({ kind: "merge-failed" })
  expect(b.posted.at(-1)!.text).toContain("Your approval stands: once the reviewer passes the fix, it merges")
  expect(b.sent.at(-1)).toContain("when it passes it merges (Jacob's approval stands)")

  resolve()
  b.waited.length = 0
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", approved: "jacob", "approved.at": at })
  expect(b.briefs[0]).toContain("Jacob already approved this work, but it didn't merge: ")
  await b.verdict("VERDICT: approve")

  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:a")).toBe("both")
  expect(b.approvals()).toEqual([])
  expect(b.waited).not.toContain(true)
  const merged = b.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels).toMatchObject({ by: "jacob", stands: at })
  expect(merged.text).toMatch(/^\*\*Your approval from \d+ \w+ \d\d:\d\d stands and the reviewer passed the fix: merged\*\*: issue-9 rebased onto main/)
})

/** Approved, conflicted, fixed, and passed with a note, whose answer the landing waits for. */
async function passedWithNote() {
  const b = board()
  await b.approve()
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve\nChecked the conflict in a.")
  expect(b.labels).toMatchObject({ status: "review", review: "handoff", "review.by": "jacob", approved: "jacob" })
  return b
}
async function answered(b: Awaited<ReturnType<typeof passedWithNote>>) {
  b.worker("done", "Noted.")
  await b.runner.tick()
  await until(() => b.labels.review !== "handoff" && b.runner.idle())
  await b.runner.landed()
}

test("the landing waits for the worker's answer to the reviewer's note", async () => {
  const b = await passedWithNote()
  await answered(b)
  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:a")).toBe("both")
})

test("an approval Jacob takes back while the landing waits lands nothing: it's in his review", async () => {
  const b = await passedWithNote()
  for (const k of APPROVED) delete b.labels[k] // what the screen does on his message (src/watch.ts)
  await answered(b)
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["review.by"]).toBeUndefined()
  expect(git(repo, "show", "main:a")).toBe("main's")
})

test("changes the worker then fixes keep the approval; changes after the last round, or no verdict, end it", async () => {
  const b = board()
  await b.approve()
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: changes\n- main's line was lost")
  expect(b.labels).toMatchObject({ status: "progress", "review.fix": "1", approved: "jacob" })
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "2", approved: "jacob" })
  const main = git(repo, "rev-parse", "main")
  await b.verdict("VERDICT: changes\n- still lost")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
  expect(git(repo, "rev-parse", "main")).toBe(main)

  // The same from his next `a` on, with a conflict again: passed at review 2, it merges.
  commit(repo, "a", "main's again\n")
  await b.approve()
  expect(b.labels).toMatchObject({ status: "progress", "approved.fails": "1" })
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: changes\n- one thing")
  await b.handOff()
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
})

test("no clear verdict on the fix is Jacob's, and his approval no longer stands", async () => {
  const b = board()
  await b.approve()
  resolve()
  await b.handOff()
  await b.verdict("Looks fine, I think")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
})

test("with agent review off nobody checks the fix: it waits in Jacob's review", async () => {
  const b = board({ "review.agent": "off" })
  await b.approve()
  expect(b.labels.status).toBe("progress")
  expect(b.approvals()).toEqual([])
  expect(b.posted.at(-1)!.text).not.toContain("approval stands")
  expect(b.sent.at(-1)).toContain("goes through review again")
  resolve()
  await b.handOff()
  expect(b.briefs).toEqual([])
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("agent review turned off during the fix ends the approval at the hand-off", async () => {
  const b = board()
  await b.approve()
  expect(b.labels.approved).toBe("jacob")
  b.settings["review.agent"] = "off"
  resolve()
  await b.handOff()
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
})

test("approval=each-time: every landing needs his approval again", async () => {
  const b = board({ approval: "each-time" })
  await b.approve()
  expect(b.labels.status).toBe("progress")
  expect(b.approvals()).toEqual([])
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.posted.some((p) => p.labels?.kind === "merged")).toBe(false)
})

test("landing that fails again more than twice ends the approval: it waits in Jacob's review", async () => {
  const b = board({ test: "echo broken; exit 1" })
  resolve()
  await b.approve()
  for (const fails of ["1", "2", "3"]) {
    expect(b.labels).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": fails })
    const sent = b.sent.length
    await b.handOff()
    await b.verdict("VERDICT: approve")
    expect(b.sent.length).toBe(fails === "3" ? sent : sent + 1) // the last failure goes to Jacob, not the worker
  }
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels.merge).toBeUndefined()
  expect(b.approvals()).toEqual([])
  expect(b.posted.at(-1)!.text).toContain("It has failed 4 times since you approved it")
  expect(b.posted.at(-1)!.text).toContain("**Your approval from ")

  // His next `a` starts the count again.
  await b.approve()
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob", "approved.fails": "1" })
})

test("a review Jacob asks for (R) takes the approval back, so its verdict is his", async () => {
  const b = board()
  await b.approve()
  resolve()
  enqueue({ kind: "review", issue: "9", cwd: repo }, state)
  await b.runner.tick()
  expect(b.labels["review.asked"]).toBe("1")
  expect(b.approvals()).toEqual([])
  expect(b.briefs[0]).not.toContain("Jacob already approved")
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
})

test("a landing that isn't the worker's to fix, or that a restart cut off, ends the approval", async () => {
  const b = board()
  resolve()
  writeFileSync(join(repo, "a"), "in the way\n") // main's checkout has changes to a file that lands
  await b.approve()
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])

  const c = board({}, { merge: "running", "merge.at": "x", approved: "jacob", "approved.at": "x" })
  await c.runner.tick()
  await until(() => !c.labels.merge)
  expect(c.labels.waiting).toBe("you")
  expect(c.approvals()).toEqual([])
})

test("the needs he said to drop when he approved go when the fix lands", async () => {
  const b = board()
  b.need(["12"])
  await b.approve(["12"])
  expect(b.dropped).toEqual([]) // nothing landed
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
  expect(b.dropped).toEqual(["12"])
})

test("with the team stage turned on meanwhile, the passed fix goes to the team, not back to Jacob", async () => {
  const b = board()
  await b.approve()
  b.settings["review.team"] = "pr"
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "team" })
  expect(b.labels.waiting).toBeUndefined()
  expect(b.approvals()).toEqual([])
})

// ---- DEV-10407: a second hand-off of reviewed work, and the answer to an approval note

/** An issue its worker hands off for the first time, from In Progress. */
function working() {
  const b = board()
  b.labels.status = "progress"
  for (const k of ["review", "waiting"]) delete b.labels[k]
  return b
}

test("handed off again in Jacob's review with nothing new since the review, it only posts the summary and stays his", async () => {
  const b = working()
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.head": git(repo, "rev-parse", "issue-9") })
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  await b.handOff()
  expect(b.briefs.length).toBe(1) // no second reviewer
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.posted.filter((p) => p.labels?.kind === "summary").length).toBe(2)
  // Something changed since (uncommitted, here): it's reviewed again.
  writeFileSync(join(wt, "b"), "more\n")
  await b.handOff()
  expect(b.briefs.length).toBe(2)
  expect(b.labels).toMatchObject({ review: "agent", "review.head": `${git(repo, "rev-parse", "issue-9")}+dirty` })
})

test("the worker's answer to an approval note goes in the thread but doesn't wait for Jacob afresh", async () => {
  const b = working()
  await b.handOff()
  await b.verdict("VERDICT: approve\nNot blocking: the Makefile's test covers only add.")
  expect(b.sent.at(-1)).toContain("no action is needed")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you", "turn.note": b.labels["turn.at"]! })
  const since = b.labels["waiting.at"]
  b.worker("done", "Noted, nothing to file.")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"])
  expect(b.posted.at(-1)!.text).toBe("Noted, nothing to file.")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you", "waiting.at": since! })
  expect(b.labels.asked).toBeUndefined()
  expect(b.labels["turn.note"]).toBeUndefined()
})
