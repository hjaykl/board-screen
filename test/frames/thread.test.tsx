// A thread: its title, state line, messages, scrolling and links, and picking its agent with A. Its
// event lines are in events.test.tsx; what it lists of blockers and sub-issues, in theirs; the split, in
// split.test.tsx.
import {
  expect,
  test,
} from "bun:test"
import type { Config } from "../../src/config"
import { message } from "../fakes"
import {
  ago,
  config,
  filled,
  frame,
  HOUR,
  old,
  typed,
} from "./screen"

test("an issue's thread has its status line and the message field", async () => {
  const f = await frame(80, 18, ["b", "l", "return"])
  console.log(f)
  expect(f).toContain("your turn")
  expect(f).toContain("Message claude")
})

const four: Config = { ...config, profiles: { claude: { agent: "claude" }, opus: { agent: "claude", model: "opus" }, pi: { agent: "pi" }, reviewer: { agent: "claude", model: "opus" } } }

test("A in a thread shows every profile and the highlighted one, as on the board (DEV-1251)", async () => {
  // A full thread: its body and message field want all the room there is.
  const long = () => {
    const made = filled()
    made.store.put({ ...made.store.root("2"), text: `Write the README\n${Array.from({ length: 40 }, (_, k) => `- line ${k}`).join("\n")}` })
    return made
  }
  for (const [w, h] of [[60, 20], [80, 24], [100, 24], [120, 30]] as const) {
    for (const keys of [["b", "return"], ["b", "s", "tab"], ["b", "s"], ["b"]]) {
      const f = await frame(w, h, [...keys, "A"], long(), four)
      if (w === 80) console.log(f)
      const lines = f.trimEnd().split("\n")
      const at = lines.findIndex((l) => l.includes("Assign to which agent?"))
      expect(at).toBeGreaterThan(0)
      expect(lines[at + 1]).toMatch(/▌ claude .*\(default\)/)
      expect(lines[at + 2]).toMatch(/^ +opus /)
      expect(lines[at + 3]).toMatch(/^ +pi /)
      expect(lines[at + 4]).toMatch(/^ +reviewer /)
      expect(lines).toHaveLength(at + 6) // then the bottom line, still there
      expect(lines[at + 5]).toMatch(/\S/)
      expect(lines[0]).toMatch(/DEV-2|All issues/) // and the top one
    }
  }
}, 30000)

test("a thread's title is cut with an ellipsis to the room the top line's right side leaves", async () => {
  const made = filled()
  made.store.put(old("7", "Waits for you after the reviewer approves and the landing has to wait for a turn", { project: "screen", status: "todo" }))
  const g = await typed(80, 16, ["/", { type: "7" }, "return", "return"], made)
  console.log(g)
  const top = g.split("\n")[0]!
  expect(top).toMatch(/^ DEV-7 {2}Waits for you after the.*…  ● 2 need you/)
  expect(Bun.stringWidth(top.trimEnd())).toBeLessThanOrEqual(79)
})

test("a folded preview is cut to the room left of the scrollbar, so it never wraps", async () => {
  const made = filled()
  const long = "Approved and merged: issue-1107 rebased onto main, the tests passed, and main moved forward to the new tip of the branch"
  for (let k = 0; k < 8; k++) made.store.put(message(String(50 + k), "4", `${long} ${k}`, { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }))
  const f = await frame(80, 20, ["j", "return"], made)
  console.log(f)
  const lines = f.split("\n")
  for (const [k, l] of lines.entries()) if (l.includes("▸ summary")) expect(lines[k + 1]!.replace(/[█▄▀]/g, "").trim(), l).toBe("")
})

test("gg and G go to a long thread's top and bottom", async () => {
  const made = filled()
  for (let k = 0; k < 40; k++) made.store.put(message(String(100 + k), "3", `reply number ${k}`, { author: "claude" }, { createdAt: ago(HOUR) }))
  const bottom = await frame(80, 20, ["return"], made)
  expect(bottom).toContain("reply number 39")
  expect(bottom).not.toContain("Message field keeps history\n")
  const top = await frame(80, 20, ["return", "g", "g"], made)
  console.log(top)
  expect(top).toMatch(/jacob {2}1h[ █]*\n\s*Message field keeps history/)
  expect(top).not.toContain("reply number 39")
  expect(await frame(80, 20, ["return", "g", "g", "G"], made)).toContain("reply number 39")
})

test("gx opens the newest link, then the next of that message; with none it says so", async () => {
  const made = filled()
  made.store.put(message("60", "3", "See [the docs](https://example.com/docs/page) and https://example.com/two.", { author: "claude" }, { createdAt: ago(HOUR) }))
  const opened: string[] = []
  const openUrl = (u: string) => (opened.push(u), true)
  const f = await typed(100, 20, ["return", "g", "x", "g", "x"], made, { openUrl })
  console.log(f)
  expect(opened).toEqual(["https://example.com/docs/page", "https://example.com/two"])
  expect(f).toContain("› opened https://example.com/two (2 of 2: gx for the next)")
  expect(await typed(100, 20, ["j", "return", "g", "x"], filled(), { openUrl })).toContain("› no message here has a link")
})

test("a failing runner's error is cut before a thread's title", async () => {
  const made = filled()
  made.watcher.runner = "failing"
  made.watcher.runnerFailing = "couldn't read the board at http://localhost:4000: the connection was refused after three tries"
  for (const width of [60, 80, 100]) {
    const top = (await frame(width, 16, ["return"], made)).split("\n")[0]!
    console.log(top)
    expect(top).toMatch(/^ DEV-3 {2}Message fi/)
    expect(top).toContain("◌ runner")
    if (width >= 100) expect(top).toMatch(/◌ runner failing: couldn.t re… · gr restarts/)
  }
})

test("an agent's question in the state line wraps to a second line rather than being cut", async () => {
  const made = filled()
  made.store.relabel("3", { "rex.block": "block:w" })
  made.watcher["rows"] = new Map([["block:w", { block_id: "block:w", session_id: "s", agent: "claude", state: "blocked", msg: "May I run `npm run migrate -- --target production --dry-run`?" }]])
  const f = await frame(80, 20, ["b", "l", "return"], made)
  console.log(f)
  expect(f).toMatch(/⚠ claude waits in its tab: May I run[\s\S]*--dry-run`\? · gt to answer/)
})

test("the state line drops the diff's size, then the project, before the state or a standing approval", async () => {
  const made = filled()
  made.store.relabel("4", { review: "agent", approved: "jacob", "approved.at": new Date().toISOString(), project: "board-screen" })
  made.watcher.diffSize = () => "12 files +345 −167"
  made.watcher.reviewing = (i) => (i.id === "4" ? { state: "working", since: Date.now() - 3 * 60e3, steps: [] } as never : null)
  for (const width of [80, 60]) {
    const f = await typed(width, 20, ["/", { type: "4" }, "return", "return"], made)
    console.log(f)
    expect(f).toMatch(/\w+ reviewing \(review\s+2\)\s+· 3m[\s\S]*✓ your approval stands \(\d\d:\d\d\)/)
  }
  const mine = filled()
  mine.store.relabel("4", { project: "board-screen" })
  mine.watcher.diffSize = () => "12 files +345 −167"
  expect(await frame(40, 16, ["j", "return"], mine)).toContain("In Review · ● your review")
})
