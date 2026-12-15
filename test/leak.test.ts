// The board stays private with pull requests on (DEV-12676): the leak check's rules, plain values.
import {
  expect,
  test,
} from "bun:test"
import {
  commitLeaks,
  diffLeaks,
  leakList,
  leakRules,
  leaksIn,
  leakSummary,
  privateRule,
  prLeaks,
  shownLeaks,
} from "../src/leak"

const rules = leakRules(["DEV", "OPS"], "https://board.example.dev:8443/api/board")

test("the rules: the teams' keys, the board's names, and its host with its port", () => {
  expect(rules).toEqual({ keys: ["DEV", "OPS"], names: ["Vercel Board", "board-screen"], addresses: ["board.example.dev:8443"] })
  expect(leakRules(["DEV", "DEV", ""], "https://board.example.dev/x").addresses).toEqual(["board.example.dev"])
  // a loopback address without a port says nothing about the board; with one it does
  expect(leakRules(["DEV"], "http://localhost/api").addresses).toEqual([])
  // and by any of its names: localhost:4123 is the same board as 127.0.0.1:4123
  expect(leakRules(["DEV"], "http://127.0.0.1:4123/api").addresses).toEqual(["127.0.0.1:4123", "localhost:4123", "[::1]:4123"])
  expect(leaksIn("served at http://LOCALHOST:4123/api and [::1]:4123", leakRules(["DEV"], "http://[::1]:4123"))).toEqual(["LOCALHOST:4123", "[::1]:4123"])
  expect(leaksIn("localhost:41234", leakRules(["DEV"], "http://127.0.0.1:4123"))).toEqual([])
  expect(leakRules(["DEV"], null).addresses).toEqual([])
  expect(leakRules(["DEV"], "not a url").addresses).toEqual([])
})

test("a key, the board's name or its address is found", () => {
  expect(leaksIn("DEV-31: retry the fetch", rules)).toEqual(["DEV-31"])
  expect(leaksIn("fixes OPS-7 (and DEV-31, DEV-31)", rules)).toEqual(["OPS-7", "DEV-31"])
  expect(leaksIn("see [DEV-2](x) and fix/DEV-9-retry", rules)).toEqual(["DEV-2", "DEV-9"])
  expect(leaksIn("// planned on the Vercel board", rules)).toEqual(["Vercel board"])
  expect(leaksIn("cd ~/.local/state/board-screen/runner-checkout", rules)).toEqual(["board-screen"])
  expect(leaksIn("https://board.example.dev:8443/t/31", rules)).toEqual(["board.example.dev:8443"])
  expect(leaksIn("BOARD.EXAMPLE.DEV:8443", rules)).toEqual(["BOARD.EXAMPLE.DEV:8443"])
})

test("near misses aren't leaks", () => {
  for (const s of ["DEVELOP-2", "dev-31", "ADEV-3", "DEV_3", "DEV-", "DEVOPS-4", "the board", "a dev board", "screen", "board.example.dev:84430", "sub.board.example.dev:8443x", "boardscreen"]) expect([s, leaksIn(s, rules)]).toEqual([s, []])
  expect(leaksIn("DEV-31", leakRules([], null))).toEqual([])
})

test("commits: each that names the board, by its short hash and subject", () => {
  const leaks = commitLeaks(
    [
      { sha: "a".repeat(40), message: "Retry the fetch\n\nAsked in DEV-31." },
      { sha: "b".repeat(40), message: "ENG-482 Retry the fetch" },
    ],
    rules,
  )
  expect(leaks).toEqual([{ where: "the message of commit aaaaaaa", found: "DEV-31", text: "Retry the fetch" }])
})

const diff = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3,2 @@ export function a() {
-  // DEV-12: old, removed
+  // retries (DEV-31)
+++ DEV-40 a line that starts with two pluses
@@ -10,0 +12 @@
+const ok = "ENG-482"
diff --git a/docs/DEV-5.md b/docs/DEV-5.md
new file mode 100644
--- /dev/null
+++ b/docs/DEV-5.md
@@ -0,0 +1 @@
+notes
diff --git a/docs/OPS-1.md b/docs/OPS-1.md
index 3..4 100644
--- a/docs/OPS-1.md
+++ b/docs/OPS-1.md
@@ -1 +1 @@
-old
+new
diff --git a/empty-DEV-6 b/empty-DEV-6
new file mode 100644
index 0000000..e69de29
diff --git a/logo.png b/art/DEV-7.png
similarity index 100%
rename from logo.png
rename to art/DEV-7.png
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-// OPS-1
`

test("a patch: added lines by file and line, the names of files it adds or renames, never removed lines or names it only edits", () => {
  expect(diffLeaks(diff, rules)).toEqual([
    { where: "src/a.ts:3", found: "DEV-31", text: "// retries (DEV-31)" },
    { where: "src/a.ts:4", found: "DEV-40", text: "++ DEV-40 a line that starts with two pluses" },
    { where: "the file name docs/DEV-5.md", found: "DEV-5", text: "docs/DEV-5.md" },
    { where: "the file name empty-DEV-6", found: "DEV-6", text: "empty-DEV-6" },
    { where: "the file name art/DEV-7.png", found: "DEV-7", text: "art/DEV-7.png" },
  ])
  expect(diffLeaks("", rules)).toEqual([])
})

test("a file name with a space: git's tab after it isn't part of where", () => {
  const diff = `diff --git a/a b.txt b/a b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a b.txt\t\n@@ -0,0 +1 @@\n+DEV-31\n`
  expect(diffLeaks(diff, rules).map((l) => l.where)).toEqual(["a b.txt:1"])
})

test("one commit as git show prints it: the message up to the first NUL, then the patch", () => {
  const sha = "a".repeat(40)
  const shown = `Drop the note (DEV-31)\n\x00\ndiff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,0 +2,2 @@\n+// OPS-7 \x1e\x1d\n+\x00 DEV-2\n`
  expect(shownLeaks(sha, shown, rules)).toEqual([
    { where: "the message of commit aaaaaaa", found: "DEV-31", text: "Drop the note (DEV-31)" },
    { where: "a.ts:2 in commit aaaaaaa", found: "OPS-7", text: "// OPS-7 \x1e\x1d" },
    { where: "a.ts:3 in commit aaaaaaa", found: "DEV-2", text: "\x00 DEV-2" },
  ])
  expect(shownLeaks(sha, "Tidy\n\x00", rules)).toEqual([])
})

test("a PR's title and body", () => {
  expect(prLeaks({ title: "ENG-482 Retry the fetch", body: "What changed.\n\nCloses ENG-482" }, rules)).toEqual([])
  expect(prLeaks({ title: "DEV-31: Retry", body: "Fine.\nTracked on board.example.dev:8443/t/31" }, rules)).toEqual([
    { where: "the PR's title", found: "DEV-31", text: "DEV-31: Retry" },
    { where: "the PR's body, line 2", found: "board.example.dev:8443", text: "Tracked on board.example.dev:8443/t/31" },
  ])
})

test("the summary names the first and counts the rest; the list has each", () => {
  const leaks = diffLeaks(diff, rules)
  expect(leakSummary(leaks)).toBe("it names the board: DEV-31 in src/a.ts:3, and 4 more")
  expect(leakSummary(leaks.slice(0, 1))).toBe("it names the board: DEV-31 in src/a.ts:3")
  expect(leakList(leaks).split("\n")[0]).toBe("src/a.ts:3: DEV-31 (// retries (DEV-31))")
})

test("the rule as agents are told it: the keys, and the Linear key or nothing", () => {
  const r = privateRule(["DEV", "OPS"], "ENG-482")
  expect(r).toContain("never write the board, its keys (DEV-…, OPS-…), its name or its links in commits, code, comments, branch names or anything pushed".replace(/^n/, "N"))
  expect(r).toContain("use the Linear key, ENG-482, or nothing")
  expect(privateRule(["DEV"], null)).toContain("write nothing: this issue has no Linear key")
})
