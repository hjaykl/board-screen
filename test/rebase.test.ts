// A lighter review after a rebase (DEV-14231): which review a hand-off after a failed rebase gets
// (src/rebase.ts), git's facts for it in throwaway repos (src/land.ts rebaseFacts), and how the
// thread shows it. The runner's paths are in test/approval.test.ts.
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  lighterAfter,
  RETRIES,
} from "../src/approval"
import { toItem } from "../src/events"
import { rebaseFacts } from "../src/land"
import {
  checkText,
  classify,
  type Commit,
  type Edit,
  EDIT_FILES,
  EDIT_LINES,
  keptOutside,
  movedText,
  outsideConflicts,
  type Pair,
  rebaseBriefPart,
  type RebaseFacts,
} from "../src/rebase"
import { verdictText } from "../src/review"
import { ensure } from "../src/worktrees"
import { reply } from "./fakes"

const c = (sha: string, o: Partial<Commit> = {}): Commit => ({ sha: sha.padEnd(40, "0"), subject: `commit ${sha.slice(1)}`, merge: false, ...o })
const pair = (now: Commit, o: Partial<Pair> = {}): Pair => ({ now, conflicts: [], differs: [], beyond: {}, ...o })
const facts = (approved: Commit[], now: Commit[], pairs: Pair[] = [], dirty = false): RebaseFacts => ({ approved, now, pairs, dirty })

test("each commit exactly as git replays the approved one is a rebase that needs no review", () => {
  const now = [c("b1"), c("b2")]
  expect(classify(facts([c("a1"), c("a2")], now, now.map((x) => pair(x))))).toEqual({ scope: "identical", why: "rebase only, identical patches", files: [], edits: [] })
})

test("differences only inside the conflicts are a rebase review, naming the files", () => {
  const now = [c("b1")]
  const p = pair(now[0]!, { conflicts: ["x.ts", "y.ts"], differs: ["x.ts", "y.ts"], beyond: { "x.ts": 0, "y.ts": 0 } })
  expect(classify(facts([c("a1")], now, [p]))).toEqual({ scope: "rebase", why: "rebase only: the same commits, changed only in their conflicts (x.ts, y.ts)", files: ["x.ts", "y.ts"], edits: [] })
})

test("small edits beyond the conflicts, in files that conflicted or not, are a rebase review that names each", () => {
  // DEV-12682 on 15 Dec: one line of pr.ts to fit main's rule, a test expectation, beside the resolutions.
  const now = [c("b1", { subject: "Open a PR" }), c("b2", { subject: "Review 1" })]
  const p1 = pair(now[0]!, { conflicts: ["land.ts"], differs: ["land.ts", "pr.ts", "pr.test.ts"], beyond: { "land.ts": 4, "pr.ts": 2, "pr.test.ts": 2 } })
  const p2 = pair(now[1]!, { differs: ["pr.ts"], beyond: { "pr.ts": 2 } })
  const was = [c("a1", { subject: "Open a PR" }), c("a2", { subject: "Review 1" })]
  const check = classify(facts(was, now, [p1, p2]))
  expect(check).toMatchObject({ scope: "rebase", why: "the same commits, changed in their conflicts (land.ts) and beyond them, 10 lines in land.ts, pr.test.ts, pr.ts", files: ["land.ts"] })
  expect(check.edits).toEqual([
    { sha: now[0]!.sha, subject: "Open a PR", file: "land.ts", lines: 4, conflicted: true },
    { sha: now[0]!.sha, subject: "Open a PR", file: "pr.ts", lines: 2, conflicted: false },
    { sha: now[0]!.sha, subject: "Open a PR", file: "pr.test.ts", lines: 2, conflicted: false },
    { sha: now[1]!.sha, subject: "Review 1", file: "pr.ts", lines: 2, conflicted: false },
  ])
  // An edit where nothing conflicted is still one: the rebase moved the commit onto a new main.
  const alone = classify(facts([was[0]!], [now[0]!], [pair(now[0]!, { differs: ["pr.ts"], beyond: { "pr.ts": 2 } })]))
  expect(alone).toMatchObject({ scope: "rebase", why: "the same commits, with 2 lines in pr.ts changed", files: [] })
  // A file that differs with no lines changed (its mode, an empty file) is still an edit: never identical.
  const mode = classify(facts([was[0]!], [now[0]!], [pair(now[0]!, { differs: ["s.sh"], beyond: { "s.sh": 0 } })]))
  expect(mode).toMatchObject({ scope: "rebase", edits: [{ file: "s.sh", lines: 0, conflicted: false }] })
  expect(checkText(mode)).toContain("- `s.sh`: no lines (its mode, or an empty file) in a file that didn't conflict (b100000)")
})

test("a commit in an approved one's place, with another subject and edits beyond its conflicts, is a full review", () => {
  // approved A, Fix the leak; handed off A, New feature: the fix gone, other work in its place.
  const was = [c("a1", { subject: "A" }), c("a2", { subject: "Fix the leak" })]
  const now = [c("b1", { subject: "A" }), c("b2", { subject: "New feature" })]
  const replaced = classify(facts(was, now, [pair(now[0]!), pair(now[1]!, { differs: ["a", "z"], beyond: { a: 2, z: 2 } })]))
  expect(replaced).toMatchObject({ scope: "full", why: "an approved commit was dropped or replaced, a200000 Fix the leak, where it has b200000 New feature" })
  // reworded, with only its conflicts resolved: the same commit
  const reworded = classify(facts(was, now, [pair(now[0]!), pair(now[1]!, { conflicts: ["a"], differs: ["a"], beyond: { a: 0 } })]))
  expect(reworded.scope).toBe("rebase")
})

test("edits beyond the conflicts past the limits, in lines or in files, are a full review", () => {
  const b1 = c("b1")
  const edits = (beyond: Record<string, number>) => classify(facts([c("a1")], [b1], [pair(b1, { conflicts: ["x.ts"], differs: ["x.ts", ...Object.keys(beyond)], beyond: { "x.ts": 0, ...beyond } })]))
  expect(edits({ "y.ts": EDIT_LINES }).scope).toBe("rebase")
  expect(edits({ "y.ts": EDIT_LINES + 1 })).toMatchObject({ scope: "full", why: `beyond its conflicts it changes ${EDIT_LINES + 1} lines in 1 file (y.ts), more than a rebase needs (at most ${EDIT_LINES} lines in ${EDIT_FILES} files)` })
  const files = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.ts`, 2]))
  expect(edits(files(EDIT_FILES)).scope).toBe("rebase")
  expect(edits(files(EDIT_FILES + 1))).toMatchObject({ scope: "full", why: expect.stringContaining(`in ${EDIT_FILES + 1} files (f0.ts, f1.ts, f2.ts, f3.ts, f4.ts, and ${EDIT_FILES - 4} more)`) })
  // lines outside a conflicted file's conflicts count too
  expect(classify(facts([c("a1")], [b1], [pair(b1, { conflicts: ["x.ts"], differs: ["x.ts"], beyond: { "x.ts": EDIT_LINES + 1 } })])).scope).toBe("full")
  expect(edits({ "logo.png": Infinity })).toMatchObject({ scope: "full", why: "b100000 commit 1 changes logo.png, a binary file, differently from the approved commit" })
})

test("anything else is a full review, and says why", () => {
  const was = [c("a1")]
  const why = (f: RebaseFacts) => [classify(f).scope, classify(f).why]
  const b1 = c("b1")
  expect(why(facts(was, [b1, c("b2", { subject: "More" })]))).toEqual(["full", "a commit was added since the approval, b200000 More"])
  expect(why(facts([...was, c("a2", { subject: "Two" })], [b1]))).toEqual(["full", "an approved commit was dropped, a200000 Two"])
  // a commit compared with another approved one's place: one dropped and one added, or moved (DEV-13111)
  const two = [c("a1", { subject: "One" }), c("a2", { subject: "Two" })]
  expect(why(facts(two, [c("b1", { subject: "Two" }), c("b2", { subject: "Three" })], [pair(b1), pair(c("b2"))]))).toEqual(["full", "an approved commit was dropped or moved, a100000 One"])
  expect(why(facts(two, [c("b1", { subject: "Two" }), c("b2", { subject: "One" })], [pair(b1), pair(c("b2"))]))).toEqual(["full", "an approved commit was dropped or moved, a100000 One"])
  // a reworded subject is the same commit
  expect(why(facts(two, [c("b1", { subject: "One, reworded" }), c("b2", { subject: "Two" })], [pair(b1), pair(c("b2"))]))[0]).toBe("identical")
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

test("lines changed outside the conflicts are counted from git's diff of the replay, the resolution not", () => {
  // merged: 1 a, 2 <<<, 3 M, 4 ===, 5 X, 6 >>>, 7 c, 8 d
  const merged = ["a", "<<<<<<< ours", "M", "=======", "X", ">>>>>>> theirs", "c", "d", ""].join("\n")
  expect(outsideConflicts(merged, "@@ -2,5 +2,2 @@\n-<<<<<<< ours\n M\n")).toBe(0) // the resolution alone
  expect(outsideConflicts(merged, "@@ -2,5 +2,2 @@\n@@ -8 +5 @@\n-d\n+D")).toBe(2) // and d changed
  expect(outsideConflicts(merged, "@@ -0,0 +1 @@\n+new")).toBe(1) // a line added above it all
  expect(outsideConflicts(merged, "@@ -3,0 +4,2 @@")).toBe(0) // added between the markers: the resolution
  expect(outsideConflicts(merged, "@@ -6,0 +7 @@")).toBe(1) // added just after the hunk's end
  expect(outsideConflicts(merged, "@@ -5,3 +5,4 @@")).toBe(3) // X, >>> and c into four lines: c's change, and the line added beyond the conflict's two
  expect(outsideConflicts(merged, "@@ -6,2 +6,200 @@")).toBe(200) // >>> and c into 200 lines: c replaced by 199 more, not counted as 2
  expect(outsideConflicts("a\nb\n", "@@ -1,2 +0,0 @@")).toBe(2) // two removed, where nothing conflicted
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
  const verdict = (v: "approve" | "changes" | "unclear", labels = {}) => toItem(reply("1", verdictText({ verdict: { verdict: v, findings: "" }, round: 1, rounds: 4, to: "worker", number: 3, rebase: true }), { author: "pi", kind: "review", verdict: v, round: "1", number: "3", to: "worker", scope: "rebase", ...labels }))
  const line = (i: ReturnType<typeof toItem>) => (i.type === "event" ? `${i.icon} ${i.line}` : "message")
  expect(line(verdict("approve"))).toBe("✓ pi: the rebase keeps both sides (rebase review 3)")
  expect(line(verdict("changes"))).toBe("✕ pi asked for changes to the rebase (rebase review 3) · sent to the worker")
  expect(line(verdict("unclear"))).toBe("? pi gave no clear verdict on the rebase (review 3)")
  expect(line(toItem(reply("1", "**Approved** (review 3)", { author: "pi", kind: "review", verdict: "approve", number: "3" })))).toBe("✓ pi approved (review 3)")
  const check = (scope: string, why: string) => line(toItem(reply("1", checkText({ scope: scope as "full", why, files: [], edits: [] }), { author: "runner", kind: "rebase-check", scope, why })))
  expect(check("identical", "rebase only, identical patches")).toBe("↻ rebase only, identical patches: no review")
  expect(check("rebase", "rebase only: the same commits, changed only in their conflicts (a.ts)")).toBe("↻ a rebase review: the same commits, changed only in their conflicts (a.ts)")
  expect(check("full", "a commit was added since the approval, 1a2b3c4 More")).toBe("↻ a full review: a commit was added since the approval, 1a2b3c4 More")
  const merged = toItem(reply("1", "x", { author: "runner", kind: "merged", by: "jacob", stands: "2026-12-15T10:02:00Z", into: "main", commits: "2", scope: "identical" }))
  expect(line(merged)).toBe("✓ rebase only, identical patches: landed without review · merged into main (2 commits)")
  expect(checkText({ scope: "identical", why: "", files: [], edits: [] })).toBe("**Rebase only, identical patches**: the same commits as approved, so it lands without another review.")
})

test("a branch that moved after its identical check says from where to where, and what checking it again found (DEV-14604)", () => {
  const a = "1a2b3c4d5e6f".padEnd(40, "0")
  const b = "9f8e7d6c5b4a".padEnd(40, "0")
  const moved = "**Its branch moved after the hand-off's check** (from 1a2b3c4 to 9f8e7d6), so it was checked again before landing."
  expect(movedText(a, b, { scope: "identical", why: "", files: [], edits: [] })).toBe(`${moved} Still the same commits as approved: it lands without another review.`)
  expect(movedText(a, b, { scope: "full", why: "a commit was added since the approval, 9f8e7d6 c", files: [], edits: [] })).toBe(`${moved} **A full review**: not only a rebase of what was approved: a commit was added since the approval, 9f8e7d6 c.`)
  expect(movedText(a, `${b}+dirty`, null)).toBe("**Its branch moved after the hand-off's check** (from 1a2b3c4 to 9f8e7d6 with uncommitted changes), so it was checked again before landing. **A full review**: there is nothing approved to compare it with any more.")
  // A skip from before DEV-14604 named no commit; a branch gone has none to read.
  expect(movedText("identical", null, null)).toStartWith("**Its branch moved after the hand-off's check** (to no commit it can read)")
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
  expect(f.pairs[0]).toMatchObject({ conflicts: ["table"], differs: ["table"], beyond: { table: 0 } })
  expect(classify(f)).toMatchObject({ scope: "rebase", files: ["table"], edits: [] })
  expect(f.range).toContain("1:  ")
  expect(f.range).toContain("Add our row")
})

test("a line changed in a file main didn't touch is an edit beyond the conflicts, counted as git counts it", async () => {
  rebased("| a |\n| theirs |\n| ours |\n", { other: "1\nII\n" })
  const f = await facts$()
  expect(f.pairs[0]!.beyond).toEqual({ table: 0, other: 2 }) // a line changed: one removed, one added
  expect(classify(f)).toMatchObject({ scope: "rebase", why: "the same commits, changed in their conflicts (table) and beyond them, 2 lines in other", edits: [{ file: "other", lines: 2, conflicted: false }] })
})

test("a line changed in a file main changed too, where it didn't conflict, is an edit beyond the conflicts", async () => {
  rebased("| a |\n| theirs |\n| ours |\n", { big: big((l) => ((l[0] = "main's"), (l[10] = "fits main"), (l[39] = "ours"))) })
  expect(classify(await facts$())).toMatchObject({ scope: "rebase", edits: [{ file: "big", lines: 2, conflicted: false }] })
})

test("a line added to a conflicted file outside its conflict is an edit beyond it; the resolution isn't counted", async () => {
  rebased("new work\n| a |\n| theirs |\n| ours |\n")
  expect(classify(await facts$())).toMatchObject({ scope: "rebase", files: ["table"], edits: [{ file: "table", lines: 1, conflicted: true }] })
})

test("more work than a rebase needs, slipped in beside the resolution, is a full review", async () => {
  const work = Array.from({ length: EDIT_LINES + 1 }, (_, i) => `step ${i}`).join("\n") + "\n"
  rebased("| a |\n| theirs |\n| ours |\n", { other: "1\n2\n" + work })
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining(`beyond its conflicts it changes ${EDIT_LINES + 1} lines in 1 file (other)`) })
})

test("a new commit during the rebase is a full review, however small", async () => {
  rebased("| a |\n| theirs |\n| ours |\n")
  commit(wt, { other: "1\n2\n3\n" }, "One more line")
  expect(classify(await facts$())).toMatchObject({ scope: "full", why: expect.stringContaining("a commit was added since the approval") })
})

test("a mode change or an empty file added beside the resolution is an edit, never identical", async () => {
  commit(wt, { "s.sh": "echo\n" }, "A script")
  approved = { head: git(wt, "rev-parse", "HEAD"), base: approved.base }
  git(wt, "reset", "-q", "--hard", "main")
  commit(wt, { table: "| a |\n| theirs |\n| ours |\n", other: "1\n2\n", big: big((l) => ((l[0] = "main's"), (l[39] = "ours"))) }, "Add our row")
  commit(wt, { "s.sh": "echo\n", "__init__.py": "" }, "A script")
  chmodSync(join(wt, "s.sh"), 0o755)
  git(wt, "commit", "-q", "-a", "--amend", "--no-edit")
  const f = await facts$()
  expect(f.pairs[1]!.beyond).toEqual({ "__init__.py": 0, "s.sh": 0 })
  const check = classify(f)
  expect(check.scope).toBe("rebase")
  expect(check.edits.map((e) => [e.file, e.lines])).toEqual([["__init__.py", 0], ["s.sh", 0]])
})

test("a conflicted binary file resolved to a third version is a full review", async () => {
  const dir = join(tmp, String(n++))
  const r = join(dir, "bin")
  mkdirSync(r, { recursive: true })
  git(r, "init", "-q", "-b", "main")
  const png = (b: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, b, 0])
  writeFileSync(join(r, "p.png"), png(1))
  git(r, "add", ".")
  git(r, "commit", "-qm", "first")
  const w = (await ensure(r, "issue-3", null, join(dir, "wt")))!.path
  writeFileSync(join(w, "p.png"), png(2))
  git(w, "commit", "-qam", "Ours")
  const ok = { head: git(w, "rev-parse", "HEAD"), base: git(r, "rev-parse", "main") }
  writeFileSync(join(r, "p.png"), png(3))
  git(r, "commit", "-qam", "Theirs")
  git(w, "reset", "-q", "--hard", "main")
  writeFileSync(join(w, "p.png"), png(4))
  git(w, "commit", "-qam", "Ours")
  const f = await rebaseFacts({ repo: r, branch: "issue-3", onto: "main", approved: ok })
  expect(f.pairs[0]).toMatchObject({ conflicts: ["p.png"], beyond: { "p.png": Infinity } })
  expect(classify(f)).toMatchObject({ scope: "full", why: expect.stringContaining("changes p.png, a binary file") })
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

// ---- the brief and the note for a rebase review with edits (DEV-15075)

const EDITS: Edit[] = [
  { sha: "c722ec8".padEnd(40, "0"), subject: "Open a PR", file: "src/runner/pr.ts", lines: 2, conflicted: false },
  { sha: "c722ec8".padEnd(40, "0"), subject: "Open a PR", file: "src/land.ts", lines: 4, conflicted: true },
  { sha: "aa9eb9b".padEnd(40, "0"), subject: "Review 3", file: "src/runner/pr.ts", lines: 2, conflicted: false },
]
const brief = (edits: Edit[]) => rebaseBriefPart({ approved: { head: "a".repeat(40), base: "b".repeat(40) }, base: "c".repeat(40), onto: "main", failed: "conflicts in src/land.ts", range: "1:  1111111 ! 1:  2222222 Open a PR", files: ["src/land.ts"], edits })

test("a rebase review's brief reads everything that differs from the approved commits, and names each edit beyond the conflicts", () => {
  const b = brief(EDITS)
  expect(b).toContain("Don't review the original change again: it was approved. Review everything that differs from the approved commits")
  expect(b).toContain("main's own changes, which the branch now sits on, are context for those differences, not something to review")
  expect(b).toContain("- each edit beyond the conflicts, listed below, only fits the approved change to main")
  expect(b).toContain("say for each whether it changes what the branch does, beyond what was approved and what main requires, and why")
  expect(b).toContain("The edits beyond the conflicts, each to look at (lines added and removed, and the commits they are in):\n\n- `src/land.ts`: 4 lines outside its conflicts (c722ec8)\n- `src/runner/pr.ts`: 4 lines in a file that didn't conflict (c722ec8, aa9eb9b)")
  expect(b).toContain("is neither a conflict's resolution nor fitting the approved change to main is new work, and a finding")
  expect(b).toContain("The conflicted files the worker resolved: src/land.ts.")
  expect(b).toContain("```\n1:  1111111 ! 1:  2222222 Open a PR\n```")
  // with no edits, as before: only the resolutions
  const plain = brief([])
  expect(plain).toContain("resolved that, with no new work")
  expect(plain).not.toContain("edit beyond the conflicts")
  expect(plain).toContain("isn't resolving a conflict with main is new work, and a finding")
})

test("the thread lists a rebase review's edits beyond the conflicts by file, folded under its event", () => {
  const check = { scope: "rebase" as const, why: "the same commits, changed in their conflicts (src/land.ts) and beyond them, 8 lines in src/land.ts, src/runner/pr.ts", files: ["src/land.ts"], edits: EDITS }
  const text = checkText(check)
  expect(text).toBe(
    "**A rebase review**: the same commits, changed in their conflicts (src/land.ts) and beyond them, 8 lines in src/land.ts, src/runner/pr.ts. The reviewer reads everything that differs from the approved commits, not the approved change again, and looks at each edit beyond the conflicts:\n\n- `src/land.ts`: 4 lines outside its conflicts (c722ec8)\n- `src/runner/pr.ts`: 4 lines in a file that didn't conflict (c722ec8, aa9eb9b)",
  )
  const item = toItem(reply("1", text, { author: "runner", kind: "rebase-check", scope: "rebase", why: check.why }))
  expect(item).toMatchObject({ type: "event", icon: "↻", line: `a rebase review: ${check.why}`, fold: { label: "edits", text } })
  const plain = toItem(reply("1", checkText({ ...check, edits: [] }), { author: "runner", kind: "rebase-check", scope: "rebase", why: "rebase only: x" }))
  expect(plain).toMatchObject({ type: "event", fold: null })
})
