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
import { checkText, classify, keptOutside, type Commit, type Pair, type RebaseFacts } from "../src/rebase"
import { verdictText } from "../src/review"
import { ensure } from "../src/worktrees"
import { reply } from "./fakes"

const c = (sha: string, o: Partial<Commit> = {}): Commit => ({ sha: sha.padEnd(40, "0"), subject: `commit ${sha.slice(1)}`, merge: false, ...o })
const pair = (now: Commit, o: Partial<Pair> = {}): Pair => ({ now, conflicts: [], differs: [], kept: {}, ...o })
const facts = (approved: Commit[], now: Commit[], pairs: Pair[] = [], dirty = false): RebaseFacts => ({ approved, now, pairs, dirty })

test("each commit exactly as git replays the approved one is a rebase that needs no review", () => {
  const now = [c("b1"), c("b2")]
  expect(classify(facts([c("a1"), c("a2")], now, now.map((x) => pair(x))))).toEqual({ scope: "identical", why: "rebase only, identical patches", files: [] })
})

test("differences only inside the conflicts are a rebase review, naming the files", () => {
  const now = [c("b1")]
  const p = pair(now[0]!, { conflicts: ["x.ts", "y.ts"], differs: ["x.ts", "y.ts"], kept: { "x.ts": true, "y.ts": true } })
  expect(classify(facts([c("a1")], now, [p]))).toEqual({ scope: "rebase", why: "rebase only: the same commits, changed only in their conflicts (x.ts, y.ts)", files: ["x.ts", "y.ts"] })
})

test("anything else is a full review, and says why", () => {
  const was = [c("a1")]
  const why = (f: RebaseFacts) => [classify(f).scope, classify(f).why]
  const b1 = c("b1")
  expect(why(facts(was, [b1, c("b2", { subject: "More" })]))).toEqual(["full", "a commit was added since the approval, b200000 More"])
  expect(why(facts([...was, c("a2", { subject: "Two" })], [b1]))).toEqual(["full", "an approved commit was dropped, a200000 Two"])
  // a change in a file that didn't conflict (main may have changed it: it merged cleanly)
  expect(why(facts(was, [b1], [pair(b1, { conflicts: ["x.ts"], differs: ["x.ts", "big.ts"], kept: { "x.ts": true } })]))).toEqual(["full", "b100000 commit 1 changes big.ts, which didn't conflict, differently from the approved commit"])
  // a change in a conflicted file, but outside its conflicts
  expect(why(facts(was, [b1], [pair(b1, { conflicts: ["x.ts"], differs: ["x.ts"], kept: { "x.ts": false } })]))).toEqual(["full", "b100000 commit 1 changes x.ts outside its conflicts"])
  expect(why(facts(was, [b1], [pair(b1, { conflicts: ["x.ts"] })]))).toEqual(["full", "b100000 commit 1 keeps git's conflict markers"])
  expect(why(facts(was, [c("b1", { merge: true })]))).toEqual(["full", "it has a merge, b100000 commit 1"])
  expect(why(facts(was, [b1], [pair(b1)], true))).toEqual(["full", "it has uncommitted changes"])
  expect(why(facts([], []))).toEqual(["full", "it has no commits of its own"])
})

test("a resolution keeps every line git merged outside the conflicts, exactly, whitespace included", () => {
  const merged = ["a", "<<<<<<< ours", "M", "||||||| base", "b", "=======", "X", ">>>>>>> theirs", "c", "d", ""].join("\n")
  expect(keptOutside(merged, "a\nM\nX\nc\nd\n")).toBe(true)
  expect(keptOutside(merged, "a\nc\nd\n")).toBe(true) // the hunk resolved to nothing
  expect(keptOutside(merged, "a\nM\nX\nc\nd\nnew\n")).toBe(false) // a line added after the conflict
  expect(keptOutside(merged, "a\nM\nc\nnew\nd\n")).toBe(false)
  expect(keptOutside(merged, "a\nM\n  c\nd\n")).toBe(false) // re-indented outside it
  expect(keptOutside(merged, "a\nM\nc\n")).toBe(false) // a merged line lost
  expect(keptOutside("a\nb\n", "a\nb\n")).toBe(true)
  expect(keptOutside("a\nb\n", "a\n b\n")).toBe(false)
  const two = ["<<<<<<< o", "1", "=======", "2", ">>>>>>> t", "mid", "<<<<<<< o", "3", "=======", "4", ">>>>>>> t"].join("\n")
  expect(keptOutside(two, "1\n2\nmid\n3\n4")).toBe(true)
  expect(keptOutside(two, "1\nmid\nmid\n4")).toBe(true) // what a resolution holds is the reviewer's to judge
  expect(keptOutside(two, "1\n4")).toBe(false)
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
  expect(check("rebase", "rebase only: the same commits, changed only in their conflicts (a.ts)")).toBe("↻ a rebase review: the same commits, changed only in their conflicts (a.ts)")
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

// main and issue-1 both added a row at the end of `table`, so a rebase conflicts there; main also
// changed the first line of `big`, which merges cleanly. The approved branch: a row in `table`, a line
// in `other`, and the last line of `big`, in one commit.
const BIG = Array.from({ length: 40 }, (_, i) => `line ${i}`)
const big = (edit: (l: string[]) => void) => {
  const l = [...BIG]
  edit(l)
  return l.join("\n") + "\n"
}
beforeEach(async () => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "proj")
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  commit(repo, { table: "| a |\n", other: "1\n", big: big(() => {}) }, "first")
  wt = (await ensure(repo, "issue-1", null, join(dir, "wt")))!.path
  commit(wt, { table: "| a |\n| ours |\n", other: "1\n2\n", big: big((l) => (l[39] = "ours")) }, "Add our row")
  approved = { head: git(wt, "rev-parse", "HEAD"), base: git(repo, "rev-parse", "main") }
  commit(repo, { table: "| a |\n| theirs |\n", big: big((l) => (l[0] = "main's")) }, "Add their row")
})
const facts$ = () => rebaseFacts({ repo, branch: "issue-1", onto: "main", approved })
/** The worker's rebase onto main: `table` resolved as given, the rest as git merges it, unless given. */
const rebased = (table: string, more: Record<string, string> = {}) => {
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, { table, other: "1\n2\n", big: big((l) => ((l[0] = "main's"), (l[39] = "ours"))), ...more }, "Add our row")
}

test("a conflict resolved keeping both rows is a rebase review, with the range-diff", async () => {
  rebased("| a |\n| theirs |\n| ours |\n")
  const f = await facts$()
  expect(f.base).toBe(git(repo, "rev-parse", "main"))
  expect(f.pairs[0]).toMatchObject({ conflicts: ["table"], differs: ["table"], kept: { table: true } })
  expect(classify(f)).toMatchObject({ scope: "rebase", files: ["table"] })
  expect(f.range).toContain("1:  ")
  expect(f.range).toContain("Add our row")
})

test("work slipped into a file main didn't touch is a full review", async () => {
  rebased("| a |\n| theirs |\n| ours |\n", { other: "1\n2\n3\n" })
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining("changes other, which didn't conflict") })
})

test("work slipped into a file main changed too, where it didn't conflict, is a full review", async () => {
  rebased("| a |\n| theirs |\n| ours |\n", { big: big((l) => ((l[0] = "main's"), (l[10] = "new work"), (l[39] = "ours"))) })
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining("changes big, which didn't conflict") })
})

test("a line added to a conflicted file outside its conflict is a full review", async () => {
  rebased("new work\n| a |\n| theirs |\n| ours |\n")
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining("changes table outside its conflicts") })
})

test("the approved commit rebased as it was, main having taken its change back, is identical", async () => {
  commit(repo, { table: "| a |\n" }, "Revert their row")
  git(wt, "rebase", "-q", "main")
  const f = await facts$()
  expect(classify(f).scope).toBe("identical")
  expect(f.now.map((x) => x.subject)).toEqual(["Add our row"])
})

test("a conflict resolved with other whitespace is a rebase review, never identical", async () => {
  // main re-indents the block; the approved commit added a line inside it; the worker puts that
  // line one level out, so it always runs. patch-id --stable would call the patches the same.
  const dir = join(tmp, String(n++))
  const r = join(dir, "py")
  mkdirSync(r, { recursive: true })
  git(r, "init", "-q", "-b", "main")
  commit(r, { "u.py": "def f(u):\n  if u.old:\n    log(u)\n" }, "first")
  const w = (await ensure(r, "issue-2", null, join(dir, "wt")))!.path
  commit(w, { "u.py": "def f(u):\n  if u.old:\n    log(u)\n    delete(u)\n" }, "Delete old ones")
  const ok = { head: git(w, "rev-parse", "HEAD"), base: git(r, "rev-parse", "main") }
  commit(r, { "u.py": "def f(u):\n    if u.old:\n        log(u)\n" }, "Indent by four")
  git(w, "reset", "-q", "--hard", "main")
  commit(w, { "u.py": "def f(u):\n    if u.old:\n        log(u)\n    delete(u)\n" }, "Delete old ones")
  const f = await rebaseFacts({ repo: r, branch: "issue-2", onto: "main", approved: ok })
  expect(classify(f).scope).not.toBe("identical")
})

test("uncommitted changes in the worktree are a full review", async () => {
  rebased("| a |\n| theirs |\n| ours |\n")
  writeFileSync(join(wt, "loose"), "x\n")
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: "it has uncommitted changes" })
})

test("an approved commit git no longer has can't be compared: it throws, for a full review", async () => {
  await expect(rebaseFacts({ repo, branch: "issue-1", onto: "main", approved: { head: "0".repeat(40), base: approved.base } })).rejects.toThrow()
})
