// A lighter review after a rebase (DEV-14231): which review a hand-off after a failed rebase gets
// (src/rebase.ts), git's facts for it in throwaway repos (src/land.ts rebaseFacts), and how the
// thread shows it. The runner's paths are in test/approval.test.ts.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { lighterAfter, RETRIES } from "../src/approval"
import { toItem } from "../src/events"
import { rebaseFacts } from "../src/land"
import { changesOf, checkText, classify, type Commit, type RebaseFacts } from "../src/rebase"
import { verdictText } from "../src/review"
import { ensure } from "../src/worktrees"
import { reply } from "./fakes"

const c = (sha: string, patch: string, changes: Record<string, string[]>, o: Partial<Commit> = {}): Commit => ({ sha: sha.padEnd(40, "0"), subject: `commit ${sha.slice(1)}`, merge: false, patch, changes, ...o })
const facts = (approved: Commit[], now: Commit[], mainFiles: string[] = [], dirty = false): RebaseFacts => ({ approved, now, mainFiles, dirty })

test("the same patches are a rebase that needs no review", () => {
  const was = [c("a1", "p1", { "x.ts": ["+one"] }), c("a2", "p2", { "y.ts": ["+two"] })]
  const now = [c("b1", "p1", { "x.ts": ["+one"] }), c("b2", "p2", { "y.ts": ["+two"] })]
  expect(classify(facts(was, now, ["x.ts"]))).toEqual({ scope: "identical", why: "rebase only, identical patches", files: [] })
})

test("lines changed only in files main changed too are a rebase review, naming those files", () => {
  const was = [c("a1", "p1", { "x.ts": ["+import a"], "z.ts": ["+z"] })]
  const now = [c("b1", "q1", { "x.ts": ["+import a", "-import b", "+import b"], "z.ts": ["+z"] })]
  expect(classify(facts(was, now, ["x.ts"]))).toEqual({ scope: "rebase", why: "rebase only: the same commits, changed only in a file main changed too (x.ts)", files: ["x.ts"] })
})

test("the same lines in new context, where main changed the file, are a rebase review: a duplicate row hides there", () => {
  const was = [c("a1", "p1", { "table.md": ["+| row |"] })]
  const now = [c("b1", "q1", { "table.md": ["+| row |"] })]
  expect(classify(facts(was, now, ["table.md"])).scope).toBe("rebase")
})

test("anything else is a full review, and says why", () => {
  const was = [c("a1", "p1", { "x.ts": ["+one"] })]
  const why = (f: RebaseFacts) => [classify(f).scope, classify(f).why]
  expect(why(facts(was, [c("b1", "p1", { "x.ts": ["+one"] }), c("b2", "p2", { "y.ts": ["+new"] }, { subject: "More" })]))).toEqual(["full", "a commit was added since the approval, b200000 More"])
  expect(why(facts([...was, c("a2", "p2", { "y.ts": ["+two"] }, { subject: "Two" })], [c("b1", "p1", { "x.ts": ["+one"] })]))).toEqual(["full", "an approved commit was dropped, a200000 Two"])
  expect(why(facts(was, [c("b1", "q1", { "x.ts": ["+one"], "w.ts": ["+sneaked"] })], ["x.ts"]))).toEqual(["full", "b100000 commit 1 changes other files than the approved commit did"])
  expect(why(facts(was, [c("b1", "q1", { "x.ts": ["+one", "+more"] })], ["y.ts"]))).toEqual(["full", "b100000 commit 1 changes x.ts differently, and main didn't change that file"])
  expect(why(facts(was, [c("b1", "p1", { "x.ts": ["+one"] }, { merge: true })]))).toEqual(["full", "it has a merge, b100000 commit 1"])
  expect(why(facts(was, [c("b1", "p1", { "x.ts": ["+one"] })], [], true))).toEqual(["full", "it has uncommitted changes"])
  expect(why(facts([], []))).toEqual(["full", "it has no commits of its own"])
})

test("a patch's lines are read per file, without context or headers", () => {
  const patch = [
    "diff --git a/x.ts b/x.ts",
    "index 1..2 100644",
    "--- a/x.ts",
    "+++ b/x.ts",
    "@@ -1,3 +1,3 @@",
    " keep",
    "--- a removed line that looks like a header",
    "+++ an added one",
    "diff --git a/gone.ts b/gone.ts",
    "deleted file mode 100644",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "diff --git a/img.png b/img.png",
    "Binary files a/img.png and b/img.png differ",
  ].join("\n")
  expect(changesOf(patch)).toEqual({ "x.ts": ["--- a removed line that looks like a header", "+++ an added one"], "gone.ts": ["-bye"], "img.png": [] })
})

test("a lighter review follows only a failed rebase, of an approval that stands or the reviewer's, until landing fails too often", () => {
  const at = (o: Partial<Parameters<typeof lighterAfter>[0]>) => lighterAfter({ step: "rebase", then: "stands", reviewer: false, fails: 1, ...o })
  expect(at({})).toBe(true)
  expect(at({ step: "tests" })).toBe(false)
  expect(at({ then: "none" })).toBe(false)
  expect(at({ then: "none", reviewer: true })).toBe(true)
  expect(at({ then: "none", reviewer: true, fails: 2 + RETRIES })).toBe(false)
  expect(at({ then: "too-often" })).toBe(false)
})

test("the thread tells a rebase review from a full one, and says why a review was skipped", () => {
  const verdict = (v: "approve" | "changes" | "unclear", labels = {}) => toItem(reply("1", verdictText({ verdict: v, findings: "" }, 1, "worker", 3, true), { author: "pi", kind: "review", verdict: v, round: "1", number: "3", to: "worker", scope: "rebase", ...labels }))
  const line = (i: ReturnType<typeof toItem>) => (i.type === "event" ? `${i.icon} ${i.line}` : "message")
  expect(line(verdict("approve"))).toBe("✓ pi: the rebase keeps both sides (rebase review 3)")
  expect(line(verdict("changes"))).toBe("✕ pi asked for changes to the rebase (rebase review 3) · sent to the worker")
  expect(line(verdict("unclear"))).toBe("? pi gave no clear verdict on the rebase (review 3)")
  expect(line(toItem(reply("1", "**Approved** (review 3)", { author: "pi", kind: "review", verdict: "approve", number: "3" })))).toBe("✓ pi approved (review 3)")
  const check = (scope: string, why: string) => line(toItem(reply("1", checkText({ scope: scope as "full", why, files: [] }), { author: "runner", kind: "rebase-check", scope, why })))
  expect(check("identical", "rebase only, identical patches")).toBe("↻ rebase only, identical patches: no review")
  expect(check("rebase", "rebase only: the same commits, changed only in a file main changed too (a.ts)")).toBe("↻ a rebase review: the same commits, changed only in a file main changed too (a.ts)")
  expect(check("full", "a commit was added since the approval, 1a2b3c4 More")).toBe("↻ a full review: a commit was added since the approval, 1a2b3c4 More")
  const merged = toItem(reply("1", "x", { author: "runner", kind: "merged", by: "jacob", stands: "2026-12-15T10:02:00Z", into: "main", commits: "2", scope: "identical" }))
  expect(line(merged)).toBe("✓ rebase only, identical patches: landed without review · merged into main (2 commits)")
  expect(checkText({ scope: "identical", why: "", files: [] })).toBe("**Rebase only, identical patches**: the same commits as approved, so it lands without another review.")
})

// ---- git's facts, in throwaway repos

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const commit = (cwd: string, files: Record<string, string>, msg: string) => {
  for (const [f, text] of Object.entries(files)) writeFileSync(join(cwd, f), text)
  git(cwd, "add", ".")
  git(cwd, "commit", "-qm", msg)
}
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-rebase-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, wt: string, approved: { head: string; base: string }

// main and issue-1 both added a row at the end of `table`, so a rebase conflicts there. The approved
// branch: a row in `table` and a line in `other`, in one commit.
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  commit(repo, { table: "| a |\n", other: "1\n" }, "first")
  wt = (await ensure(repo, "issue-1", null, join(dir, "wt")))!.path
  commit(wt, { table: "| a |\n| ours |\n", other: "1\n2\n" }, "Add our row")
  approved = { head: git(wt, "rev-parse", "HEAD"), base: git(repo, "rev-parse", "main") }
  commit(repo, { table: "| a |\n| theirs |\n" }, "Add their row")
})
const facts$ = () => rebaseFacts({ repo, branch: "issue-1", onto: "main", approved })
/** The worker's rebase onto main, `table` resolved as given and `other` as approved, unless given. */
const rebased = (table: string, more: Record<string, string> = {}) => {
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, { table, other: "1\n2\n", ...more }, "Add our row")
}

test("a conflict resolved keeping both rows is a rebase review, with the range-diff", async () => {
  rebased("| a |\n| theirs |\n| ours |\n")
  const f = await facts$()
  expect(f.base).toBe(git(repo, "rev-parse", "main"))
  expect(f.mainFiles).toEqual(["table"])
  expect(classify(f)).toMatchObject({ scope: "rebase", files: ["table"] })
  expect(f.range).toContain("1:  ")
  expect(f.range).toContain("Add our row")
})

test("work slipped into a file main didn't touch is a full review", async () => {
  rebased("| a |\n| theirs |\n| ours |\n", { other: "1\n2\n3\n" })
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining("changes other differently, and main didn't change that file") })
})

test("the approved commit rebased as it was, main having taken its change back, is identical", async () => {
  commit(repo, { table: "| a |\n" }, "Revert their row")
  git(wt, "rebase", "-q", "main")
  const f = await facts$()
  expect(classify(f).scope).toBe("identical")
  expect(f.now.map((x) => x.subject)).toEqual(["Add our row"])
})

test("uncommitted changes in the worktree are a full review", async () => {
  rebased("| a |\n| theirs |\n| ours |\n")
  writeFileSync(join(wt, "loose"), "x\n")
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: "it has uncommitted changes" })
})

test("an approved commit git no longer has can't be compared: it throws, for a full review", async () => {
  await expect(rebaseFacts({ repo, branch: "issue-1", onto: "main", approved: { head: "0".repeat(40), base: approved.base } })).rejects.toThrow()
})
