// Jacob's approval stands through a fix (DEV-10841): the rules, then the runner from his `a` through
// a failed landing, the worker's fix and the reviewer's verdict (real git in throwaway repos; Rex and
// the board faked: no network, no panes).
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  afterFailure,
  approvedLabels,
  dropsOf,
  keepsApproval,
  RETRIES,
} from "../src/approval"
import { Undelivered } from "../src/deliver"
import { enqueue } from "../src/requests"
import { Runner } from "../src/runner"
import { ensure } from "../src/worktrees"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  task,
} from "./fakes"
import { APPROVED_LABELS } from "../src/labels"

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
/** main on a remote of its own in the temp folder, which pull requests compare with (DEV-12755). */
const withOrigin = () => {
  const origin = join(repo, "..", "origin.git")
  git(repo, "init", "-q", "--bare", origin)
  git(repo, "remote", "add", "origin", origin)
  git(repo, "push", "-q", "origin", "main")
}
/** What the worker does about the conflict: its branch onto main, its own line kept. */
const resolve = () => {
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, "a", "both\n")
}

const later = () => new Date(Date.now() + 1000).toISOString()
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(10)
  expect(ok()).toBe(true)
}

/** An issue in Jacob's review with its worker idle in block:w, in the project `p` (its root's labels:
 *  its settings), and a runner over it. */
function board(settings: Labels = {}, extra: Labels = {}, others: ReturnType<typeof task>[] = []) {
  const store = new FakeStore([
    project("1", "p", { test: "none", ...settings }),
    task("9", { project: "p", status: "review", review: "you", waiting: "you", agent: "claude", "rex.block": "block:w", branch: "issue-9", ...extra }),
    ...others,
  ])
  const sent: string[] = []
  const briefs: string[] = []
  let answers: Record<string, string> = {}
  let typed: string | null = null
  let failNext: Promise<boolean> | null = null
  let rows: any[] = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async (b) => answers[b] ?? "",
    spawn: async (o: any) => (briefs.push(o.brief), { block_id: `block:rev${briefs.length}`, session_id: "s" }),
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async (_row, text) => {
      sent.push(text)
      const late = failNext
      failNext = null
      if (late) throw new Undelivered("it was pasted, but never showed up in the agent's conversation", true, late)
    },
    // The worker's transcript: its latest message is the last one sent, unless a test types another.
    prompts: () => {
      const text = typed ?? sent.at(-1)
      return text ? [{ text, at: new Date().toISOString() }] : null
    },
  })
  const worker = (state: string, reply = "Handed off.") => {
    rows = [{ block_id: "block:w", session_id: "s", state, agent: "claude", ...(state === "done" ? { since: later() } : {}) }]
    answers["block:w"] = reply
  }
  let mark = 0
  return {
    store, sent, briefs, runner, worker,
    /** Words typed in the worker's tab (Jacob's, or the lead's): its transcript's latest message. */
    type: (text: string) => void (typed = text),
    /** The next delivery is called failed once pasted; `late` says whether its transcript shows it after all. */
    failNextWith: (late: Promise<boolean>) => void (failNext = late),
    /** DEV-9's labels as they stand. */
    get labels() {
      return store.labels("9")
    },
    /** The replies posted on it, in order. */
    get posted() {
      return store.posted
    },
    /** Changes to the project's settings, as Jacob makes them. */
    set: (change: Labels) => store.relabel("1", change),
    /** It waits on these tasks (none of them held here, so open). */
    need: (ids: string[]) => store.retask("9", { needs: ids, state: "waiting" }),
    approvals: () => APPROVED_LABELS.filter((k) => k in store.labels("9")),
    /** From now on, whether any label the runner writes makes it wait for Jacob. */
    watch: () => void (mark = store.labelled.length),
    waited: () => store.labelled.slice(mark).some((w) => w.id === "9" && "waiting" in w.set),
    /** Jacob's `a`, and the landing it starts. */
    async approve(drop: string[] = []) {
      await runner.tick() // it sees the worker's pane
      await runner.approve(store.issue("9"), repo, drop)
      await runner.landed()
    },
    /** The worker's turn (the one the merge error or the findings opened) ends with `issue ready`. */
    async handOff() {
      // At work until it hands off: left "done" from its last turn, the turn the merge error opened
      // would end at once and land again (DEV-14988), racing this hand-off.
      // (Only in a turn: starting work in Jacob's review would ask for changes.)
      if (store.labels("9")["turn.at"]) {
        worker("working")
        await runner.tick()
      }
      enqueue({ kind: "ready", issue: "", block: "block:w", text: "Fixed it.", id: `h${store.posted.length}` }, state)
      await runner.tick()
      worker("done")
      await runner.tick()
      await until(() => !store.labels("9")["turn.at"])
    },
    /** The reviewer's turn ends with this verdict, and what follows settles. */
    async verdict(text: string) {
      const block = store.labels("9")["review.block"]!
      answers[block] = text
      rows = [rows[0], { block_id: block, session_id: "s", state: "done", since: later(), agent: "pi" }]
      await runner.tick()
      await until(() => !store.labels("9")["review.block"] && runner.idle())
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
  b.watch()
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", approved: "jacob", "approved.at": at })
  // The fix only rebased the approved commit, so a rebase review (DEV-14231) reads what it changed.
  expect(b.briefs[0]).toContain("This is a rebase review. The work was approved as commit ")
  expect(b.briefs[0]).toContain("but it didn't merge: issue-9 doesn't rebase cleanly onto main: conflicts in a.")
  await b.verdict("VERDICT: approve")

  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:a")).toBe("both")
  expect(b.approvals()).toEqual([])
  expect(b.waited()).toBe(false)
  const merged = b.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels).toMatchObject({ by: "jacob", stands: at })
  expect(merged.text).toMatch(/^\*\*Your approval from \d+ \w+ \d\d:\d\d stands and the reviewer passed the fix: merged\*\*: issue-9 rebased onto main/)
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

test("an approval Jacob takes back while the landing waits lands nothing: it's in his review", async () => {
  const b = await passedWithNote()
  b.store.relabel("9", Object.fromEntries(APPROVED_LABELS.map((k) => [k, undefined]))) // what the screen does on his message (src/watch.ts)
  await answered(b)
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels["review.by"]).toBeUndefined()
  expect(git(repo, "show", "main:a")).toBe("main's")
}, GIT_TIMEOUT)

test("an approval Jacob takes back while its landing waits behind another in the repo lands nothing: it's in his review", async () => {
  // DEV-10: Jacob's to approve, its branch clear of main, its landing held in its tests until `go` exists.
  const other = (await ensure(repo, "issue-10", null, root))!.path
  commit(other, "b", "10's\n")
  const go = join(state, "go")
  const b = board({}, {}, [task("10", { project: "p", status: "review", review: "you", waiting: "you", branch: "issue-10" })])
  await b.approve()
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve\nChecked the conflict in a.")
  b.set({ test: `while [ ! -e '${go}' ]; do sleep 0.02; done` })
  await b.runner.approve(b.store.issue("10"), repo)
  b.worker("done", "Noted.") // the answer to the note: DEV-9's landing queues behind DEV-10's
  await b.runner.tick()
  await until(() => b.labels.review !== "handoff")
  expect(b.labels).toMatchObject({ merge: "running", approved: "jacob" })
  b.store.relabel("9", Object.fromEntries(APPROVED_LABELS.map((k) => [k, undefined]))) // what the screen does on his message
  writeFileSync(go, "")
  await b.runner.landed()
  expect(b.store.labels("10").status).toBe("done")
  expect(git(repo, "show", "main:b")).toBe("10's")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.labels.merge).toBeUndefined()
  expect(git(repo, "show", "main:a")).toBe("main's")
  expect(b.posted.some((p) => p.labels?.kind === "merged" && p.text.includes("issue-9"))).toBe(false)
}, GIT_TIMEOUT)

test("changes the worker then fixes keep the approval; changes after the last round, or no verdict, end it", async () => {
  const b = board({ "review.rounds": "2" }) // the last round sooner than the default 4 (DEV-15154)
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
  // Numbered through the issue's life, though its rounds started again after the failed merge (DEV-10160).
  const reviews = b.posted.filter((p) => p.labels?.kind === "review")
  expect(reviews.map((p) => [p.labels!.number, p.labels!.round])).toEqual([["1", "1"], ["2", "2"], ["3", "1"], ["4", "2"]])
  // The fixes only rebased the approved commit, so each was a rebase review (DEV-14231), its rounds counted as before.
  expect(reviews.map((p) => p.labels!.scope)).toEqual(["rebase", "rebase", "rebase", "rebase"])
  expect(reviews.at(-1)!.text).toStartWith("**Approved** (rebase review 4): the rebase keeps both sides")
}, GIT_TIMEOUT)

test("no clear verdict on the fix is Jacob's, and his approval no longer stands", async () => {
  const b = board()
  await b.approve()
  resolve()
  await b.handOff()
  await b.verdict("Looks fine, I think")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

test("agent review turned off during the fix ends the approval at the hand-off", async () => {
  const b = board()
  await b.approve()
  expect(b.labels.approved).toBe("jacob")
  b.set({ "review.agent": "off" })
  resolve()
  await b.handOff()
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

test("a review Jacob asks for (R) takes the approval back, so its verdict is his", async () => {
  const b = board()
  await b.approve()
  resolve()
  enqueue({ kind: "review", issue: "9", repo: repo }, state)
  await b.runner.tick()
  expect(b.labels["review.asked"]).toBe("1")
  expect(b.approvals()).toEqual([])
  expect(b.briefs[0]).not.toContain("Jacob already approved")
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

test("the needs he said to drop when he approved go when the fix lands", async () => {
  const b = board()
  b.need(["12"])
  await b.approve(["12"])
  expect(b.store.board.wrote("needs")).toEqual([]) // nothing landed
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
  expect(b.store.board.wrote("needs")).toEqual([{ id: "9", needs: [] }])
  expect(b.store.openNeeds("9")).toEqual([])
}, GIT_TIMEOUT)

test("with pull requests turned on meanwhile, the passed fix goes to its pull request, not back to Jacob", async () => {
  withOrigin()
  const b = board()
  await b.approve()
  b.set({ prs: "on" })
  resolve()
  await b.handOff()
  await b.verdict("VERDICT: approve")
  // Its worker writes the PR's description (DEV-12682), his approval standing until it's opened.
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "review.by": "jacob" })
  expect(b.labels["pr.text"]).toBeDefined()
  expect(b.labels.waiting).toBeUndefined()
  expect(b.approvals()).toEqual(["approved", "approved.at", "approved.base", "approved.fails", "approved.head"])
  expect(b.sent.at(-1)).toContain("write the pull request's description")
}, GIT_TIMEOUT)

// ---- DEV-10407: a second hand-off of reviewed work, and the answer to an approval note

/** An issue its worker hands off for the first time, from In Progress, its branch already on main
 *  (a hand-off that conflicts with main is refused: DEV-15260). */
function working() {
  resolve()
  const b = board()
  b.labels.status = "progress"
  for (const k of ["review", "waiting"] as const) delete b.labels[k]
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
}, GIT_TIMEOUT)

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
}, GIT_TIMEOUT)

// ---- DEV-14231: a lighter review after a rebase

test("a rebase with identical patches lands without a review, the approval standing, and says so", async () => {
  const b = board()
  await b.approve()
  expect(b.labels["approved.head"]).toBe(git(repo, "rev-parse", "issue-9"))
  expect(b.labels["approved.base"]).toBe(git(repo, "rev-parse", "main~1"))
  expect(b.sent.at(-1)).toContain("Hand off only the rebase, with no new work")
  expect(b.sent.at(-1)).toContain("change beyond them only what main's changes make necessary (a name, a call, a test expectation), in the commit it belongs to, saying each in your hand-off")
  expect(b.sent.at(-1)).toContain("over 50 lines or 6 files beyond the conflicts")
  commit(repo, "a", "1\n") // main takes its change back, so the approved commit rebases as it was
  git(wt, "rebase", "-q", "main")
  await b.handOff()
  await b.runner.landed()
  expect(b.briefs).toEqual([]) // no reviewer
  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:a")).toBe("theirs")
  const check = b.posted.find((p) => p.labels?.kind === "rebase-check")!
  expect(check.labels).toMatchObject({ scope: "identical", why: "rebase only, identical patches" })
  const merged = b.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels).toMatchObject({ by: "jacob", scope: "identical" })
  expect(merged.text).toMatch(/^\*\*Your approval from .* stands, and the fix only rebased the approved commits \(identical patches\), so there was no review: merged\*\*/)
  expect(b.approvals()).toEqual([])
}, GIT_TIMEOUT)

test("a conflict resolved in a rebase gets a rebase review with the range-diff, its round counted as before", async () => {
  const b = board()
  await b.approve()
  resolve()
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", "review.rebase": "1", approved: "jacob" })
  expect(b.posted.find((p) => p.labels?.kind === "rebase-check")!.labels).toMatchObject({ scope: "rebase" })
  const brief = b.briefs[0]!
  expect(brief).toContain("This is a rebase review.")
  expect(brief).toContain("Don't review the original change again")
  expect(brief).toContain("The conflicted files the worker resolved: a.")
  expect(brief).toMatch(/`git range-diff --creation-factor=100 [0-9a-f]{12}\.\.[0-9a-f]{12} [0-9a-f]{12}\.\.HEAD`:\n\n```\n1: +[0-9a-f]+ ! 1: +[0-9a-f]+ a\n[^`]*\+\+both\n```/)
  expect(brief).not.toContain("Check it against the issue")
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
  const verdict = b.posted.find((p) => p.labels?.kind === "review")!
  expect(verdict.labels).toMatchObject({ scope: "rebase", round: "1", verdict: "approve" })
  expect(verdict.text).toStartWith("**Approved** (rebase review 1): the rebase keeps both sides")
  expect(b.posted.find((p) => p.labels?.kind === "merged")!.labels).toMatchObject({ by: "jacob" })
}, GIT_TIMEOUT)

test("a rebase that also fits a line to main gets a rebase review naming that edit, not a full one (DEV-15075)", async () => {
  const b = board()
  await b.approve()
  git(wt, "reset", "-q", "--hard", "main")
  writeFileSync(join(wt, "b"), "fits main\n") // beyond the conflict, in the same commit
  commit(wt, "a", "both\n")
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", "review.rebase": "1", approved: "jacob" })
  const check = b.posted.find((p) => p.labels?.kind === "rebase-check")!
  expect(check.labels).toMatchObject({ scope: "rebase", why: "the same commits, changed in their conflicts (a) and beyond them, 1 line in b" })
  expect(check.text).toContain("- `b`: 1 line in a file that didn't conflict (")
  const brief = b.briefs[0]!
  expect(brief).toContain("This is a rebase review.")
  expect(brief).toContain("- `b`: 1 line in a file that didn't conflict (")
  expect(brief).toContain("say for each whether it changes what the branch does")
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done") // the landing's own tests still ran on the rebased tree
  expect(git(repo, "show", "main:b")).toBe("fits main")
}, GIT_TIMEOUT)

test("a commit added during the fix gets a full review, saying why", async () => {
  const b = board()
  await b.approve()
  resolve()
  commit(wt, "c", "more work\n")
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", approved: "jacob" })
  expect(b.labels["review.rebase"]).toBeUndefined()
  expect(b.labels["approved.head"]).toBeUndefined() // reviewed as any work from here
  const check = b.posted.find((p) => p.labels?.kind === "rebase-check")!
  expect(check.labels).toMatchObject({ scope: "full" })
  expect(check.labels!.why).toMatch(/^a commit was added since the approval, [0-9a-f]{7} c$/)
  expect(b.briefs[0]).not.toContain("rebase review")
  expect(b.briefs[0]).toContain("Jacob already approved this work, but it didn't merge: ")
}, GIT_TIMEOUT)

test("the reviewer's approval, with Jacob's review off, also gets a rebase review after a conflict", async () => {
  const b = board({ "review.you": "off" })
  b.store.relabel("9", { status: "progress", review: undefined, waiting: undefined }) // its worker at work
  await b.runner.tick()
  // main's change lands while the reviewer reads: at hand-off it would have been caught (DEV-15260).
  git(repo, "reset", "-q", "--hard", "HEAD~1")
  await b.handOff()
  commit(repo, "a", "main's\n")
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1" })
  await b.verdict("VERDICT: approve") // its landing conflicts
  expect(b.labels).toMatchObject({ status: "progress", "approved.fails": "1" })
  expect(b.labels.approved).toBeUndefined() // not Jacob's
  expect(b.labels["approved.head"]).toBeTruthy()
  resolve()
  await b.handOff()
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", "review.rebase": "1" })
  expect(b.briefs[1]).toContain("This is a rebase review.")
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:a")).toBe("both")
}, GIT_TIMEOUT)

test("a landing that fails at the tests keeps no approved head: its fix is reviewed in full", async () => {
  const b = board({ test: "exit 1" }, { "approved.head": "abc", "approved.base": "def" })
  resolve() // no conflict now
  await b.approve()
  expect(b.labels).toMatchObject({ status: "progress", approved: "jacob" })
  expect(b.labels["approved.head"]).toBeUndefined()
  expect(b.labels["approved.base"]).toBeUndefined()
}, GIT_TIMEOUT)

test("a review asked for after a skip clears it: the landing says it was reviewed", async () => {
  const b = board()
  await b.approve()
  commit(repo, "a", "1\n")
  git(wt, "rebase", "-q", "main")
  // The identical hand-off, cleared to land once the worker's turn ends.
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Rebased.", id: "skip1" }, state)
  await b.runner.tick()
  expect(b.labels).toMatchObject({ review: "handoff", "review.skip": git(repo, "rev-parse", "issue-9") })
  enqueue({ kind: "review", issue: "9", repo: repo }, state) // Jacob's R
  await b.runner.tick()
  expect(b.labels["review.skip"]).toBeUndefined()
  expect(b.labels["review.asked"]).toBe("1")
  b.worker("done", "Rebased.")
  await b.verdict("VERDICT: approve")
  expect(b.labels).toMatchObject({ status: "review", review: "you" })
  await b.approve()
  expect(b.labels.status).toBe("done")
  const merged = b.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels!.scope).toBeUndefined()
  expect(merged.text).not.toContain("no review")
}, GIT_TIMEOUT)

// ---- DEV-14604: an identical hand-off is checked again before it lands

/** Approved, its landing's rebase failed, and the worker's rebase of it handed off with identical
 *  patches mid-turn: cleared to land once that turn ends (review=handoff). */
async function skipped() {
  const b = board()
  await b.approve()
  commit(repo, "a", "1\n") // main takes its change back, so the approved commit rebases as it was
  git(wt, "rebase", "-q", "main")
  enqueue({ kind: "ready", issue: "", block: "block:w", text: "Rebased.", id: "skip1" }, state)
  await b.runner.tick()
  const head = git(repo, "rev-parse", "issue-9")
  expect(b.labels).toMatchObject({ review: "handoff", "review.skip": head })
  return { b, head }
}
/** The worker's turn ends, and what follows settles. */
async function turnEnds(b: ReturnType<typeof board>) {
  b.worker("done", "Rebased.")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"] && b.runner.idle())
  await b.runner.landed()
}

test("an identical hand-off whose branch is still at the commit it compared lands when the turn ends", async () => {
  const { b } = await skipped()
  await turnEnds(b)
  expect(b.labels.status).toBe("done")
  expect(b.posted.filter((p) => p.labels?.kind === "rebase-check")).toHaveLength(1) // not checked again
  expect(b.briefs).toEqual([])
}, GIT_TIMEOUT)

test("a commit made after an identical hand-off, in the same turn, gets a full review, not landed unread", async () => {
  const { b, head } = await skipped()
  commit(wt, "c", "after ready\n")
  const now = git(repo, "rev-parse", "issue-9")
  await turnEnds(b)
  expect(git(repo, "show", "main:a")).toBe("1") // nothing landed
  expect(b.labels).toMatchObject({ status: "review", review: "agent", approved: "jacob" })
  expect(b.labels["review.due"]).toBeTruthy()
  for (const k of ["review.skip", "review.by", "turn.at", "approved.head", "review.rebase"] as const) expect(b.labels[k]).toBeUndefined()
  await b.runner.tick() // the look starts the review that's due
  await until(() => !!b.labels["review.block"] && b.runner.idle())
  const check = b.posted.filter((p) => p.labels?.kind === "rebase-check").at(-1)!
  expect(check.labels).toMatchObject({ scope: "full" })
  expect(check.labels!.why).toMatch(/^the branch moved after the check: a commit was added since the approval, [0-9a-f]{7} c$/)
  expect(check.text).toStartWith(`**Its branch moved after the hand-off's check** (from ${head.slice(0, 7)} to ${now.slice(0, 7)}), so it was checked again before landing. **A full review**`)
  expect(b.labels).toMatchObject({ review: "agent", "review.round": "1", approved: "jacob" })
  expect(b.labels["review.due"]).toBeUndefined()
  expect(b.briefs).toHaveLength(1)
  expect(b.briefs[0]).not.toContain("rebase review")
  await b.verdict("VERDICT: approve")
  expect(b.labels.status).toBe("done")
  expect(git(repo, "show", "main:c")).toBe("after ready")
  const merged = b.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels!.scope).toBeUndefined()
  expect(merged.text).not.toContain("no review")
}, GIT_TIMEOUT)

test("a look while the write that makes the new review due is on its way starts the review once, Jacob's approval kept", async () => {
  const { b } = await skipped()
  commit(wt, "c", "after ready\n")
  // The board takes its time over the write that closes the turn: the labels show here at once.
  const board = b.store.board
  const label = board.label.bind(board)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let seen = false
  board.label = async (id, o) => {
    if (o.set?.["review.due"] && !seen) {
      seen = true
      await held
    }
    return label(id, o)
  }
  b.worker("done", "Rebased.")
  await b.runner.tick()
  await until(() => seen)
  await b.runner.tick() // a look meanwhile: it sees the review due, and starts it
  await until(() => b.briefs.length === 1)
  release()
  await until(() => !!b.labels["review.block"] && b.runner.idle())
  await b.runner.tick()
  expect(b.briefs).toHaveLength(1)
  expect(b.labels).toMatchObject({ status: "review", review: "agent", approved: "jacob" })
  expect(b.labels["approved.at"]).toBeTruthy()
  expect(b.posted.some((p) => /didn't start/.test(p.text))).toBe(false)
}, GIT_TIMEOUT)

for (const by of ["jacob", "agent"]) {
  test(`Jacob's x while the skip moves to a new commit with the same patches is left alone: nothing landed (cleared by ${by})`, async () => {
    const { b } = await skipped()
    b.store.relabel("9", { "review.by": by })
    git(wt, "commit", "-q", "--amend", "--no-edit", "--date=2000-01-01T00:00:00") // a new commit, the same patch
    const now = git(repo, "rev-parse", "issue-9")
    const board = b.store.board
    const label = board.label.bind(board)
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    let seen = false
    board.label = async (id, o) => {
      if (o.set?.["review.skip"] === now && !seen) {
        seen = true
        await held
      }
      return label(id, o)
    }
    b.worker("done", "Rebased.")
    await b.runner.tick()
    await until(() => seen)
    // What his x writes: a new turn, In Progress, the review and his approval off, review.by left.
    const turn = later()
    b.store.relabel("9", { "turn.at": turn, status: "progress", review: undefined, approved: undefined, "approved.at": undefined })
    release()
    await until(() => b.runner.idle())
    await b.runner.landed()
    expect(git(repo, "show", "main:a")).toBe("1")
    expect(b.labels).toMatchObject({ "turn.at": turn, status: "progress" })
    expect(b.labels.review).toBeUndefined()
  }, GIT_TIMEOUT)
}

test("a review a look started while its due write was on its way isn't said to wait for room", async () => {
  const { b } = await skipped()
  b.set({ agents: "1" }) // room for the reviewer only (the worker's turn is over)
  commit(wt, "c", "after ready\n")
  const board = b.store.board
  const label = board.label.bind(board)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let seen = false
  board.label = async (id, o) => {
    if (o.set?.["review.due"] && !seen) {
      seen = true
      await held
    }
    return label(id, o)
  }
  b.worker("done", "Rebased.")
  await b.runner.tick()
  await until(() => seen)
  await b.runner.tick() // the look starts it
  await until(() => b.briefs.length === 1 && !!b.labels["review.block"])
  release()
  await until(() => b.runner.idle())
  expect(b.posted.some((p) => p.labels?.kind === "review-wait" || /waits for room/.test(p.text))).toBe(false)
  // Only the held write set review.due: waitForRoom didn't write it again beside the reviewer's labels.
  // (The held write itself reaches this board after the reviewer's, which a board answering in order wouldn't.)
  expect(b.store.labelled.filter((w) => w.id === "9" && "review.due" in w.set)).toHaveLength(1)
  expect(b.labels["review.block"]).toBeTruthy()
}, GIT_TIMEOUT)

test("a turn that opens while the moved branch is checked again is left alone: no review, nothing landed", async () => {
  const { b } = await skipped()
  commit(wt, "c", "after ready\n")
  // Jacob writes to it while the re-check's note is on its way: a new turn, his approval taken back.
  const board = b.store.board
  const reply = board.reply.bind(board)
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let seen = false
  board.reply = async (id, input) => {
    if (typeof input === "object" && input.labels?.kind === "rebase-check" && /moved/.test(input.text) && !seen) {
      seen = true
      await held
    }
    return reply(id, input)
  }
  b.worker("done", "Rebased.")
  await b.runner.tick()
  await until(() => seen)
  const turn = later()
  b.store.relabel("9", { "turn.at": turn, status: "progress", review: undefined, "review.by": undefined, approved: undefined, "approved.at": undefined })
  release()
  await until(() => b.runner.idle())
  expect(b.labels).toMatchObject({ "turn.at": turn, status: "progress" })
  expect(b.labels.review).toBeUndefined()
  expect(b.labels["review.due"]).toBeUndefined()
  expect(b.briefs).toEqual([])
  expect(git(repo, "show", "main:a")).toBe("1")
}, GIT_TIMEOUT)

test("a branch that moved after an identical hand-off but is still the same patches lands, saying it was checked again", async () => {
  const { b, head } = await skipped()
  git(wt, "commit", "-q", "--amend", "--no-edit", "--date=2000-01-01T00:00:00") // a new commit, the same patch
  const now = git(repo, "rev-parse", "issue-9")
  expect(now).not.toBe(head)
  await turnEnds(b)
  expect(b.briefs).toEqual([])
  expect(b.labels.status).toBe("done")
  const check = b.posted.filter((p) => p.labels?.kind === "rebase-check").at(-1)!
  expect(check.labels).toMatchObject({ scope: "identical" })
  expect(check.text).toContain("Still the same commits as approved")
  expect(b.posted.find((p) => p.labels?.kind === "merged")!.labels).toMatchObject({ scope: "identical" })
}, GIT_TIMEOUT)

test("uncommitted work left after an identical hand-off gets a review too", async () => {
  const { b } = await skipped()
  writeFileSync(join(wt, "a"), "half done\n")
  await turnEnds(b)
  expect(git(repo, "show", "main:a")).toBe("1")
  expect(b.labels).toMatchObject({ status: "review", review: "agent" })
  expect(b.labels["review.due"]).toBeTruthy()
  expect(b.posted.filter((p) => p.labels?.kind === "rebase-check").at(-1)!.text).toContain("with uncommitted changes")
}, GIT_TIMEOUT)

test("with agent review turned off meanwhile, a moved branch is Jacob's to review, its approval gone", async () => {
  const { b } = await skipped()
  commit(wt, "c", "after ready\n")
  b.set({ "review.agent": "off" })
  await turnEnds(b)
  expect(git(repo, "show", "main:a")).toBe("1")
  expect(b.labels).toMatchObject({ status: "review", review: "you", waiting: "you" })
  expect(b.approvals()).toEqual([])
  expect(b.labels["review.skip"]).toBeUndefined()
  expect(b.briefs).toEqual([])
}, GIT_TIMEOUT)

// ---- DEV-14988: a landing whose tests failed for a reason outside the code

test("tests that failed outside the code land again by themselves when the worker's turn ends with the branch unchanged", async () => {
  const flag = join(tmp, `ok-${n}`)
  const b = board({ test: `[ -e '${flag}' ] || { echo 'fork: Resource temporarily unavailable'; exit 1; }` })
  resolve()
  await b.approve()
  const head = git(repo, "rev-parse", "issue-9")
  expect(b.labels).toMatchObject({ status: "progress", "merge.head": head, "merge.by": "jacob" })
  expect(b.sent.at(-1)).toContain("the runner lands it again by itself")
  // The worker reruns them, they pass, and it changes nothing: its turn ends without a hand-off.
  writeFileSync(flag, "")
  b.worker("done", "Reran the tests: all pass. The failure was the machine's process limit; nothing to change.")
  await b.runner.tick()
  await until(() => b.labels.status === "done")
  const again = b.posted.find((p) => p.labels?.kind === "land-again")!
  expect(again.text).toContain("landing it again")
  expect(b.posted.at(-1)!.labels).toMatchObject({ kind: "merged" })
  expect(git(repo, "rev-parse", "main")).toBe(head)
  expect(b.labels["merge.head"]).toBeUndefined()
}, GIT_TIMEOUT)

test("a landing again that fails isn't tried a third time, though main moved and the commit with it: the worker's next turn waits for Jacob", async () => {
  const b = board({ test: "echo 'fork: Resource temporarily unavailable'; exit 1" })
  resolve()
  await b.approve()
  expect(b.labels["merge.head"]).toBeString()
  commit(repo, "c", "main moved\n") // the next landing rebases onto it: a new commit
  b.worker("done", "Nothing to change.")
  await b.runner.tick()
  await until(() => b.posted.filter((p) => p.labels?.kind === "merge-failed").length === 2)
  await b.runner.landed()
  expect(b.labels).toMatchObject({ status: "progress", "merge.again": "1" })
  expect(b.labels["merge.head"]).toBeUndefined() // once between hand-offs
  expect(b.sent.at(-1)).not.toContain("lands it again by itself")
  commit(repo, "d", "main moved again\n")
  b.worker("done", "Still nothing to change.")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"])
  expect(b.labels.waiting).toBe("you")
  expect(b.posted.filter((p) => p.labels?.kind === "land-again")).toHaveLength(1)
}, GIT_TIMEOUT)

test("a branch changed after its landing's tests failed isn't landed again: it's handed off as usual", async () => {
  const b = board({ test: "exit 1" })
  resolve()
  await b.approve()
  expect(b.labels["merge.head"]).toBeString()
  commit(wt, "b", "a fix\n")
  b.worker("done", "Fixed the test, but I haven't handed off yet.")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"])
  expect(b.labels).toMatchObject({ status: "progress", waiting: "you" })
  expect(b.labels.merge).toBeUndefined()
  expect(b.posted.some((p) => p.labels?.kind === "land-again")).toBe(false)
}, GIT_TIMEOUT)

test("only the turn the merge error opened lands it again: a later turn, typed in its tab, doesn't (review 1)", async () => {
  const b = board({ test: "exit 1" })
  resolve()
  await b.approve()
  expect(b.labels["merge.head"]).toBeString()
  // The worker asks Jacob, so that turn doesn't land it, and the chance is gone.
  b.worker("done", "The tests fail on the machine's process limit. Should I wait for it to calm down?")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"])
  expect(b.labels).toMatchObject({ status: "progress", waiting: "you" })
  expect(b.labels["merge.head"]).toBeUndefined()
  // Jacob answers in its tab; its next turn ends with the branch untouched.
  b.worker("working")
  await b.runner.tick()
  await until(() => !!b.labels["turn.at"])
  b.worker("done", "OK, I won't land it. Leaving the branch alone until you've decided.")
  await b.runner.tick()
  await until(() => !b.labels["turn.at"])
  await b.runner.landed()
  expect(b.labels.status).toBe("progress")
  expect(b.posted.some((p) => p.labels?.kind === "land-again" || p.labels?.kind === "merged")).toBe(false)
}, GIT_TIMEOUT)

for (const words of ["Don't land this yet, I want to look at it first.", "[lead] Hold off, don't land it."])
  test(`words typed in the tab during the merge error's own turn stop it landing again: ${words} (review 2)`, async () => {
    const b = board({ test: "exit 1" })
    resolve()
    await b.approve()
    expect(b.labels["merge.head"]).toBeString()
    b.type(words)
    b.worker("done", "OK, I won't land it. Leaving the branch alone until you've decided.")
    await b.runner.tick()
    await until(() => !b.labels["turn.at"])
    await b.runner.landed()
    expect(b.labels.status).toBe("progress")
    expect(b.labels["merge.head"]).toBeUndefined()
    expect(b.posted.some((p) => p.labels?.kind === "land-again" || p.labels?.kind === "merged")).toBe(false)
  }, GIT_TIMEOUT)

for (const first of ["the agent starting on it", "its transcript showing it"] as const)
  test(`a merge error that arrives late still lands again when the turn it opens ends unchanged, ${first} first (review 3)`, async () => {
    const flag = join(tmp, `ok-late-${n}`)
    const b = board({ test: `[ -e '${flag}' ] || { echo 'fork: Resource temporarily unavailable'; exit 1; }` })
    resolve()
    const arrive = Promise.withResolvers<boolean>()
    b.failNextWith(arrive.promise)
    await b.approve()
    await until(() => !!b.labels.undelivered)
    expect(b.labels).toMatchObject({ status: "progress", waiting: "you" })
    expect(b.labels["merge.head"]).toBeString()
    if (first === "the agent starting on it") {
      b.worker("working")
      await b.runner.tick()
      await until(() => !!b.labels["turn.at"])
      expect(b.labels["merge.turn"]).toBe(b.labels["turn.at"])
    } else {
      arrive.resolve(true)
      await until(() => !!b.labels["turn.at"] && !b.labels.undelivered)
      expect(b.labels["merge.turn"]).toBe(b.labels["turn.at"])
    }
    writeFileSync(flag, "")
    b.worker("done", "Reran the tests: all pass, nothing to change.")
    await b.runner.tick()
    await until(() => b.labels.status === "done")
    expect(b.posted.some((p) => p.labels?.kind === "land-again")).toBe(true)
  }, GIT_TIMEOUT)
