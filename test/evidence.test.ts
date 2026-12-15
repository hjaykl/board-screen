// Test results as evidence (DEV-14206): the code's fingerprint, the records and their expiry,
// bin/test-slot --evidence, a landing that skips its tests on code that passed (and one that doesn't),
// and the runner's side: the labels at hand-off and review start, the reviewer's brief, the merged event.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evidenceIn, fingerprint, forget, lookup, MAX_AGE, record, repoKey, type Evidence } from "../src/evidence"
import { dated, toItem } from "../src/events"
import { land } from "../src/land"
import { landedText } from "../src/notes"
import { enqueue } from "../src/requests"
import { reviewBrief, testsPart } from "../src/review"
import { Runner } from "../src/runner"
import { ensure } from "../src/worktrees"
import { FakeStore, GIT_TIMEOUT, issue, project, reply, task } from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", file)
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-evidence-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, wt: string, state: string

// A repo with main checked out and a worktree on issue-9 with one commit of work, ahead of main.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  root = join(dir, "wt")
  state = join(dir, "state")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  git(repo, "init", "-q", "-b", "main")
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n")
  commit(repo, "a", "1\n")
  wt = (await ensure(repo, "issue-9", null, root))!.path
  commit(wt, "b", "work\n")
})

/** A pass of the code in `dir` as it is now, recorded as bin/test-slot would. */
async function passed(dir: string, at = new Date().toISOString()): Promise<Evidence> {
  const e: Evidence = { tree: await fingerprint(dir), command: "npm test", env: { NO_COLOR: null }, at, by: "test-slot" }
  record(state, await repoKey(dir), e)
  return e
}

// ---- the fingerprint

test("the fingerprint is the committed tree when nothing is uncommitted", async () => {
  expect(await fingerprint(wt)).toBe(git(wt, "rev-parse", "HEAD^{tree}"))
})

test("an untracked file changes the fingerprint, an ignored one doesn't, and the real index is untouched", async () => {
  const clean = await fingerprint(wt)
  const index = git(wt, "rev-parse", "--path-format=absolute", "--git-path", "index")
  const before = { bytes: readFileSync(index), mtime: statSync(index).mtimeMs }
  writeFileSync(join(wt, "ignored.txt"), "build output\n")
  expect(await fingerprint(wt)).toBe(clean)
  writeFileSync(join(wt, "new.ts"), "export {}\n")
  const untracked = await fingerprint(wt)
  expect(untracked).not.toBe(clean)
  writeFileSync(join(wt, "b"), "edited\n") // a tracked file's change, not staged
  expect(await fingerprint(wt)).not.toBe(untracked)
  // The worktree's own index is as it was: nothing staged, the new file still untracked.
  expect(readFileSync(index).equals(before.bytes)).toBe(true)
  expect(statSync(index).mtimeMs).toBe(before.mtime)
  expect(git(wt, "diff", "--cached", "--name-only")).toBe("")
  expect(git(wt, "status", "--porcelain")).toBe("M b\n?? new.ts") // " M b", trimmed
})

test("every worktree of a repo shares one set of records", async () => {
  expect(await repoKey(wt)).toBe(await repoKey(repo))
  const other = join(tmp, `other-${n}`)
  mkdirSync(other)
  git(other, "init", "-q", "-b", "main")
  expect(await repoKey(other)).not.toBe(await repoKey(repo))
})

// ---- the records

test("a pass is found by its code, and only while it is younger than a day", async () => {
  const at = Date.parse("2026-12-15T10:00:00Z")
  const e = await passed(wt, new Date(at).toISOString())
  const key = await repoKey(wt)
  expect(lookup(state, key, e.tree, at + 60000)).toEqual(e)
  expect(lookup(state, key, "0".repeat(40), at)).toBeNull() // other code
  expect(lookup(state, key, e.tree, at + MAX_AGE + 1)).toBeNull()
  expect(lookup(state, key, e.tree, at)).toBeNull() // the expired one was deleted
})

test("a record drops the repo's expired ones", async () => {
  const key = await repoKey(wt)
  const old: Evidence = { tree: "a".repeat(40), command: "npm test", env: { NO_COLOR: null }, at: "2026-12-01T10:00:00Z", by: "landing" }
  record(state, key, old, Date.parse("2026-12-01T10:00:00Z"))
  const path = join(state, "evidence", key, `${old.tree}.json`)
  expect(existsSync(path)).toBe(true)
  await passed(wt)
  expect(existsSync(path)).toBe(false)
})

test("a failure forgets the pass of that code", async () => {
  const e = await passed(wt)
  forget(state, await repoKey(wt), e.tree)
  expect(await evidenceIn(state, wt)).toBeNull()
})

test("evidenceIn reads the worktree as it is now: a change since the pass means none", async () => {
  const e = await passed(wt)
  expect((await evidenceIn(state, wt))?.tree).toBe(e.tree)
  writeFileSync(join(wt, "c"), "more\n")
  expect(await evidenceIn(state, wt)).toBeNull()
  expect(await evidenceIn(state, join(tmp, "not-a-repo"))).toBeNull()
})

// ---- bin/test-slot --evidence

const script = join(import.meta.dir, "../bin/test-slot")
async function slotRun(cmd: string[], cwd = wt) {
  const p = Bun.spawn([script, "--label", "issue-9", "--evidence", ...cmd], { cwd, env: { ...env, BOARD_SCREEN_STATE: state, TEST_SLOT_HELD: "1" }, stdout: "pipe", stderr: "pipe" })
  const code = await p.exited
  return { code, err: await new Response(p.stderr).text() }
}

test("bin/test-slot --evidence records a pass by the code's fingerprint, with its command", async () => {
  const r = await slotRun(["sh", "-c", "exit 0"])
  expect(r).toEqual({ code: 0, err: "" })
  const e = await evidenceIn(state, wt)
  expect(e).toMatchObject({ tree: await fingerprint(wt), command: "sh -c exit 0", by: "test-slot", env: { NO_COLOR: null } })
})

test("bin/test-slot --evidence: a failure forgets the pass, and code that changed while it ran isn't recorded", async () => {
  await passed(wt)
  expect((await slotRun(["sh", "-c", "exit 3"])).code).toBe(3)
  expect(await evidenceIn(state, wt)).toBeNull()
  // The run itself adds a file the fingerprint counts: what passed isn't the code that's there now.
  expect((await slotRun(["sh", "-c", "echo x > made.txt"])).code).toBe(0)
  expect(await evidenceIn(state, wt)).toBeNull()
  rmSync(join(wt, "made.txt"))
  expect(await evidenceIn(state, wt)).toBeNull()
})

test("bin/test-slot without --evidence records nothing", async () => {
  const p = Bun.spawn([script, "sh", "-c", "exit 0"], { cwd: wt, env: { ...env, BOARD_SCREEN_STATE: state, TEST_SLOT_HELD: "1" } })
  expect(await p.exited).toBe(0)
  expect(existsSync(join(state, "evidence"))).toBe(false)
})

// ---- the landing

test("a landing on code that passed (main didn't move) doesn't run the tests again", async () => {
  const e = await passed(wt)
  // Tests that would fail if they ran: the landing lands, so they didn't.
  const r = await land({ repo, branch: "issue-9", push: false, test: "exit 1", root, evidence: state })
  expect(r.passed).toBe(e.at)
  expect(git(repo, "rev-parse", "main")).toBe(git(wt, "rev-parse", "HEAD"))
  const text = landedText("issue-9", r)
  expect(text).toContain(`the tests had passed on exactly this code at ${dated(e.at)} (run by the board), so they weren't run again`)
  expect(text).toContain("fast-forwarded to") // still a format starting.ts reads
}, GIT_TIMEOUT)

test("a landing whose rebase changed the code (main moved) runs the tests, and a failure forgets", async () => {
  await passed(wt)
  commit(repo, "m", "main moved\n")
  await expect(land({ repo, branch: "issue-9", push: false, test: "exit 1", root, evidence: state })).rejects.toThrow("the tests failed")
  expect(await evidenceIn(state, wt)).toBeNull() // the rebased code's: it failed
}, GIT_TIMEOUT)

test("a landing's own pass is recorded for the rebased code", async () => {
  commit(repo, "m", "main moved\n")
  const r = await land({ repo, branch: "issue-9", push: false, test: "exit 0", root, evidence: state })
  expect(r.passed).toBeNull()
  expect(await evidenceIn(state, wt)).toMatchObject({ tree: git(wt, "rev-parse", "HEAD^{tree}"), command: "exit 0", by: "landing" })
}, GIT_TIMEOUT)

test("without a state folder for evidence, a landing runs its tests as before", async () => {
  await passed(wt)
  await expect(land({ repo, branch: "issue-9", push: false, test: "exit 1", root })).rejects.toThrow("the tests failed")
}, GIT_TIMEOUT)

// ---- the brief and the merged event

test("the reviewer's brief with a pass doesn't ask for the full suite; without one it is as before", () => {
  const at = "2026-12-15T16:42:00"
  const base = { issue: issue("9"), replies: [reply("r1", "Do it.")], branch: "issue-9", base: "main", round: 1 }
  const without = reviewBrief(base)
  expect(without).toContain("Run the project's tests and checks (its README or package scripts say how)")
  expect(without).not.toContain("run by the board")
  const brief = reviewBrief({ ...base, tests: { at } })
  expect(brief).toContain(`The project's tests passed on exactly this code at ${dated(at)} (run by the board). Don't run the full suite again unless you change something or have a reason to doubt it; run the tests that bear on your findings.`)
  expect(brief).not.toContain("Run the project's tests and checks")
  expect(brief).toContain("Its checks (types, lint) aren't covered by that")
  expect(testsPart(null)).toBe(testsPart(undefined))
})

test("the merged event says the tests passed on this code, and when", () => {
  const item = toItem(reply("runner", "…", { kind: "merged", by: "jacob", into: "main", commits: "2", "tests.at": "2026-12-01T16:42:00" }))
  expect(item.type === "event" && item.line).toBe("you approved · merged into main (2 commits) · tests: passed on this code at 1 Dec 16:42")
  const plain = toItem(reply("runner", "…", { kind: "merged", by: "jacob", into: "main", commits: "2" }))
  expect(plain.type === "event" && plain.line).toBe("you approved · merged into main (2 commits)")
})

// ---- the runner

/** DEV-9 In Progress with its worker in block:w, in a project with agent review and Jacob's review on,
 *  whose tests would fail if they ran, and a runner over it. */
function board() {
  const store = new FakeStore([project("1", "p", { test: "exit 1" }), task("9", { project: "p", status: "progress", agent: "claude", "rex.block": "block:w", branch: "issue-9", "turn.at": "2026-12-15T09:00:00Z" })])
  const briefs: string[] = []
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => [{ block_id: "block:w", session_id: "s", state: "busy", agent: "claude" }],
    answer: async () => "",
    spawn: async (o: any) => (briefs.push(o.brief), { block_id: `block:rev${briefs.length}`, session_id: "s" }),
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async () => {},
  })
  return {
    store,
    briefs,
    runner,
    async handOff() {
      await runner.tick()
      enqueue({ kind: "ready", issue: "", block: "block:w", text: "Done.", id: `h${briefs.length}` }, state)
      await runner.tick()
      for (let i = 0; i < 500 && !store.labels("9")["review.block"]; i++) await Bun.sleep(10)
    },
  }
}

test("a hand-off on code that passed labels the issue, and the reviewer isn't told to run the suite", async () => {
  const e = await passed(wt)
  const b = board()
  await b.handOff()
  expect(b.store.labels("9")).toMatchObject({ status: "review", review: "agent", "tests.passed": e.tree, "tests.at": e.at })
  expect(b.briefs[0]).toContain(`The project's tests passed on exactly this code at ${dated(e.at)} (run by the board).`)
}, GIT_TIMEOUT)

test("a hand-off with no pass on its code, or one since changed, has no such label and the brief as before", async () => {
  await passed(wt)
  writeFileSync(join(wt, "b"), "changed after the run\n")
  const b = board()
  b.store.relabel("9", { "tests.passed": "f".repeat(40), "tests.at": "2026-12-14T10:00:00Z" }) // from an earlier hand-off
  await b.handOff()
  expect(b.store.labels("9")["review.block"]).toBeTruthy()
  expect(b.store.labels("9")["tests.passed"]).toBeUndefined()
  expect(b.store.labels("9")["tests.at"]).toBeUndefined()
  expect(b.briefs[0]).toContain("Run the project's tests and checks")
}, GIT_TIMEOUT)

test("Jacob's approval of code that passed lands without running its tests, and the merged reply says so", async () => {
  const e = await passed(wt)
  const b = board()
  b.store.relabel("9", { status: "review", review: "you", "turn.at": undefined })
  await b.runner.tick()
  await b.runner.approve(b.store.issue("9"), repo)
  await b.runner.landed()
  expect(b.store.labels("9").status).toBe("done")
  const merged = b.store.posted.find((p) => p.labels?.kind === "merged")!
  expect(merged.labels!["tests.at"]).toBe(e.at)
  expect(merged.text).toContain("so they weren't run again")
}, GIT_TIMEOUT)
