// Every overlay, opened, each of its keys pressed, and closed: at 80×24, and over what gives it its lines,
// longer than the screen: Home, or the board for the filter and the search (DEV-15412). What an overlay
// does on the board is in its feature's file.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import {
  chmodSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import type { Config } from "../../src/config"
import { App } from "../../src/ui/app"
import {
  fakeIssue,
  FakeLinearApi,
} from "../fake-linear"
import {
  message,
  project,
} from "../fakes"
import {
  ago,
  config,
  filled,
  HOUR,
  LAB,
  old,
} from "./screen"

/** Two agents to pick from, and Linear set up. */
const conf: Config = {
  ...config,
  linear: { teams: { ENG: { team: "DEV", project: "screen" } }, projects: {} },
  profiles: { claude: { agent: "claude" }, pi: { agent: "pi" } },
}

/** filled(), with two milestones, two to-dos and an issue of another repo. `long`: and thirty issues more
 *  that need Jacob, so Home is longer than 24 rows. */
function board(long = false) {
  const made = filled()
  const todo = { kind: "todo", assignee: "jacob" }
  made.store.put(
    LAB(),
    old("9", "Renew the domain", todo),
    old("10", "Book the dentist", todo),
    message("50", "1", "Setup\nDone when: it runs", { kind: "milestone", milestone: "setup", order: "1" }, { createdAt: ago(3 * HOUR) }),
    message("51", "1", "Release", { kind: "milestone", milestone: "release", order: "2" }, { createdAt: ago(3 * HOUR) }),
    ...(long ? Array.from({ length: 30 }, (_, k) => old(String(100 + k), `Waiting ${k}`, { project: "screen", status: "progress", agent: "claude", waiting: "you" })) : []),
  )
  return made
}

/** The App over `made`, at 80×24 unless told another height. `press` gives the frame after its last key; `{ type }` is typed. */
async function screen(made = board(), height = 24) {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(482, { title: "Fix checkout" }))
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={conf} linear={() => api.linear()} />, { width: 80, height })
  // The test's renderer has no terminal to leave for $EDITOR.
  s.renderer.suspend = async () => {}
  s.renderer.resume = async () => {}
  const press = async (...keys: (string | { type: string })[]) => {
    for (const k of keys) {
      await act(async () => {
        if (typeof k !== "string") await s.mockInput.typeText(k.type)
        else if (k === "return") s.mockInput.pressEnter()
        else if (k === "settle") await new Promise((r) => setTimeout(r, 30)) // the board answers in the background
        else if (k === "shift+return") s.mockInput.pressKey("j", { ctrl: true }) // ctrl+j: shift+enter where the terminal can't say it
        else if (k === "tab") s.mockInput.pressTab()
        else if (k === "up" || k === "down" || k === "left" || k === "right") s.mockInput.pressArrow(k)
        else if (k.startsWith("ctrl+")) s.mockInput.pressKey(k.slice(5), { ctrl: true })
        else if (k === "escape") s.mockInput.pressEscape()
        else s.mockInput.pressKey(k)
        await new Promise((r) => setTimeout(r, k === "escape" ? 50 : 10)) // a lone escape is told from a sequence after a wait
      })
      await s.renderOnce()
    }
    return s.captureCharFrame()
  }
  return { ...made, press, end: () => s.renderer.destroy() }
}

/** A frame's lines from the first that has `first`, without the spaces they end in. */
const from = (f: string, first: string) => {
  const lines = f.split("\n").map((l) => l.trimEnd())
  const at = lines.findIndex((l) => l.includes(first))
  if (at < 0) throw new Error(`no "${first}" in\n${f}`)
  return lines.slice(at).join("\n").trimEnd()
}

/** An overlay over the long Home: it is whole at the foot, the row it was opened on is in sight, and
 *  Home gives it its lines, its own last one (how many more rows there are) still drawn just above.
 *  `to` goes to the row, `open` is the key; closed, Home is as it was before. */
async function overLongHome(to: string[], open: string, first: string, lines: number) {
  const s = await screen(board(true))
  const before = await s.press(...to)
  const f = await s.press(open)
  console.log(f)
  expect(from(f, first).split("\n")).toHaveLength(lines + 1) // the overlay's, and the hints'
  const row = (x: string) => x.split("\n").find((l) => l.startsWith(" ▌"))
  expect(row(f)).toBe(row(before)!)
  const all = f.split("\n")
  const top = all.findIndex((l) => l.includes(first))
  expect(all[top - 1]).toMatch(/^ +↓ \d+ more +$/)
  expect(await s.press("escape")).toBe(before)
  s.end()
}

/** The same over a backlog longer than the screen: the issue he is on, its last row in sight, is still
 *  the one just above the overlay. */
async function overLongBacklog(open: string[], first: string, lines: number, close: string) {
  const made = board()
  made.store.put(
    ...Array.from({ length: 30 }, (_, k) => old(String(100 + k), `Later ${k}`, { project: "screen", status: "backlog" })),
    ...Array.from({ length: 10 }, (_, k) => project(String(200 + k), `p${k}`, {}, { text: `Spare project ${k}` })),
  )
  const s = await screen(made)
  const before = await s.press("b", "]", ...Array.from({ length: 25 }, () => "j"))
  const f = await s.press(...open)
  console.log(f)
  expect(from(f, first).split("\n")).toHaveLength(lines + 1) // the overlay's, and the hints'
  const row = (x: string) => x.split("\n").findIndex((l) => l.startsWith(" ▌DEV"))
  const all = f.split("\n")
  expect(row(f)).toBe(all.findIndex((l) => l.includes(first)) - 1)
  expect(all[row(f)]).toBe(before.split("\n")[row(before)]!)
  expect(await s.press(close)).toBe(before)
  s.end()
}

/** Down Home to a row in the middle of the thirty; and to the first to-do, under them. */
const MIDDLE = Array.from({ length: 16 }, () => "j")
const TODO_ROW = ["G", "k", "k"]

/** $EDITOR replaced by a script that writes `text` in the file it's given, while `run` runs. */
async function withEditor(text: string, run: () => Promise<void>) {
  const editor = join(mkdtempSync(join(tmpdir(), "board-screen-editor-")), "editor")
  writeFileSync(editor, `#!/bin/sh\nprintf '%s\\n' '${text}' > "$1"\n`)
  chmodSync(editor, 0o755)
  const had = process.env.VISUAL
  process.env.VISUAL = editor
  try {
    await run()
  } finally {
    if (had === undefined) delete process.env.VISUAL
    else process.env.VISUAL = had
  }
}

test("blockers (B): ↑↓ and ctrl+n/p choose, typing searches, enter adds or removes, esc is done", async () => {
  const s = await screen()
  const f = await s.press("B")
  console.log(f)
  expect(from(f, "What DEV-3 waits on")).toBe(
    [
      " What DEV-3 waits on: search by number or title · enter adds or removes · ↑↓ c…",
      " › DEV-12, or words of a title",
      " ▌  DEV-7 Lab backups                                          Todo",
      "    DEV-6 Backlog view                                         Backlog",
      "    DEV-4 Empty states                                         In Review",
      "    DEV-2 Write the README                                     Todo",
      " type to search · ↑↓ choose · enter adds or removes · esc done",
    ].join("\n"),
  )
  const at = (x: string) => /▌ +(DEV-\d+)/.exec(from(x, "What DEV-3 waits on"))?.[1]
  expect(at(await s.press("down"))).toBe("DEV-6")
  expect(at(await s.press("ctrl+n", "ctrl+n", "ctrl+n"))).toBe("DEV-2") // it stops at the last
  expect(at(await s.press("up"))).toBe("DEV-4")
  expect(at(await s.press("ctrl+p", "ctrl+p", "ctrl+p"))).toBe("DEV-7")
  const none = await s.press({ type: "zzz" })
  expect(from(none, "What DEV-3 waits on")).toContain("› zzz\n   No issue matches.\n")
  const added = await s.press("ctrl+u", { type: "empty" }, "return")
  expect(added).toMatch(/› DEV-12, or words of a title +\n ▌⊘ DEV-4/) // the search is empty again, its blockers first
  await s.press("return")
  expect(s.store.board.wrote("needs")).toEqual([{ id: "3", needs: ["4"] }, { id: "3", needs: [] }])
  const closed = await s.press("escape")
  expect(closed).not.toContain("What DEV-3 waits on")
  s.end()
})

test("blockers over a Home longer than the screen", () => overLongHome(MIDDLE, "B", " waits on: search", 10))

test("filter (f): j/k choose, h/l and tab the field, x all, enter, esc and f are done", async () => {
  const s = await screen()
  const f = await s.press("b", "f")
  console.log(f)
  expect(from(f, "Show which")).toBe([" Show which team?", " ▌ all", "   Dev", " j/k choose · h/l team, project, repo, milestone, parent · x all · enter done"].join("\n"))
  const field = async (...keys: string[]) => /Show which (\w+)\?/.exec(await s.press(...keys))?.[1]
  expect(await field("l")).toBe("project")
  expect(await field("right")).toBe("repo")
  expect(await field("tab")).toBe("milestone")
  expect(await field("l")).toBe("parent")
  // The state (parked, DEV-17906) is in the row only while f is on it, or it is set.
  const onState = await s.press("l")
  expect(onState).toContain("parent all · state all")
  expect(/Show which (\w+)\?/.exec(onState)?.[1]).toBe("state")
  expect(from(onState, "Show which")).toBe([" Show which state?", " ▌ all", "   parked", " j/k choose · h/l team, project, repo, milestone, parent · x all · enter done"].join("\n"))
  expect(await field("l")).toBe("team")
  expect(await s.press("h")).toContain("state all")
  expect(await field("h")).toBe("parent")
  expect(await field("left", "left", "left")).toBe("project")
  expect(await s.press("j", "k")).not.toContain("state all")
  expect(await s.press("j")).toContain("project Board screen")
  expect(await s.press("k")).toContain("project all")
  expect(await s.press("down")).toContain("project Board screen")
  expect(await s.press("up")).toContain("project all")
  expect(await s.press("j", "x")).toContain("project all")
  for (const key of ["return", "escape", "f"]) {
    expect(await s.press(key)).not.toContain("Show which")
    expect(await s.press("f")).toContain("Show which project?")
  }
  s.end()
})

test("filter takes its lines from the board, at most eight values and the question", async () => {
  await overLongBacklog(["f", "l"], "Show which project?", 9, "escape")
})

test("finish (x on a to-do): enter finishes it with the note, esc cancels", async () => {
  const s = await screen()
  const f = await s.press("j", "j", "x")
  console.log(f)
  expect(from(f, "Finish ")).toBe([" Finish Renew the domain: a note (or just enter)", "", " a note, if you like · enter finishes it · esc cancel"].join("\n"))
  expect(await s.press({ type: "no" }, "escape")).not.toContain("Finish ")
  expect(s.store.completed).toEqual([])
  expect(from(await s.press("x"), "Finish ")).toContain("just enter)\n\n") // a new one, not the note he dropped
  const done = await s.press({ type: "paid" }, "return")
  expect(done).toContain("› done: Renew the domain")
  expect(done).not.toContain("Finish ")
  expect(s.store.completed).toEqual(["9"])
  expect(s.store.posted.map((p) => p.text)).toEqual(["paid"])
  s.end()
})

test("finish over a Home longer than the screen", () => overLongHome(TODO_ROW, "x", "Finish Renew the domain", 2))

test("linear (I): enter imports it, esc cancels", async () => {
  const s = await screen()
  const f = await s.press("b", "I")
  console.log(f)
  expect(from(f, "Import from Linear")).toBe([" Import from Linear into Backlog: the issue's key or link", "", " paste a link, or type ENG-482 · enter imports it · esc cancel"].join("\n"))
  expect(await s.press({ type: "ENG-482" }, "escape")).not.toContain("Import from Linear")
  expect(await s.press("I", "return")).not.toContain("Import from Linear") // nothing typed: it just closes
  const done = await s.press("I", { type: "ENG-482" }, "return", "settle")
  expect(done).toMatch(/DEV-8 +Fix checkout/)
  expect(done).not.toContain("Import from Linear")
  s.end()
})

test("log (n): shift+enter is a new line, ctrl+g the editor, enter logs it, esc cancels", async () => {
  const s = await screen()
  const f = await s.press("G", "n") // on the project's row
  console.log(f)
  expect(from(f, "In today's log")).toBe([" In today's log · screen: a note, a meeting, a decision", "", "", "", " enter logs it · /meeting /decision /done first · ctrl+g editor · esc cancel"].join("\n"))
  expect(from(await s.press({ type: "one" }, "shift+return", { type: "two" }), "In today's log")).toContain("decision\n one\n two\n")
  expect(await s.press("escape")).not.toContain("In today's log")
  await withEditor("from the editor", async () => {
    expect(from(await s.press("n", "ctrl+g"), "In today's log")).toContain("decision\n from the editor\n")
  })
  const done = await s.press("ctrl+e", { type: "!" }, "return")
  expect(done).toContain("noted in today's log · screen")
  expect(s.store.board.wrote("reply").map((r) => r.text)).toEqual(["from the editor!"])
  s.end()
})

test("log over a Home longer than the screen", () => overLongHome(MIDDLE, "n", "In today's log", 4))

test("milestone (M): j/k choose, enter puts it there, esc cancels", async () => {
  const s = await screen()
  const f = await s.press("M")
  console.log(f)
  expect(from(f, "Which of")).toBe([" Which of Board screen's milestones is DEV-3 for?", " ▌  ◆ Setup · 0/0", "    ◇ Release · 0/0", "  ● no milestone", " j/k choose · enter puts it there · esc cancel"].join("\n"))
  const at = (x: string) => /▌ *(.*)/.exec(from(x, "Which of"))?.[1]
  expect(at(await s.press("j"))).toBe("◇ Release · 0/0")
  expect(at(await s.press("down", "down"))).toBe("● no milestone")
  expect(at(await s.press("k"))).toBe("◇ Release · 0/0")
  expect(at(await s.press("up", "up"))).toBe("◆ Setup · 0/0")
  expect(await s.press("escape")).not.toContain("Which of")
  expect(s.store.labels("3").milestone).toBeUndefined()
  const set = await s.press("M", "j", "return")
  expect(set).not.toContain("Which of")
  expect(s.store.labels("3").milestone).toBe("release")
  s.end()
})

test("milestone over a Home longer than the screen", () => overLongHome(MIDDLE, "M", "Which of", 4))

test("new issue (c): enter creates it, or closes an empty form; esc cancels", async () => {
  const s = await screen()
  const f = await s.press("c")
  console.log(f)
  expect(from(f, "New issue")).toBe([" New issue in DEV: its title (the description can follow in the thread)", "", " enter create · esc cancel"].join("\n"))
  expect(await s.press({ type: "never" }, "escape")).not.toContain("New issue")
  expect(await s.press("c", "return")).not.toContain("New issue")
  expect(s.store.created).toEqual([])
  expect(from(await s.press("C"), "New sub-issue")).toStartWith(" New sub-issue of DEV-3 Message field keeps history: its title\n")
  expect(await s.press("escape", "c", { type: "A new one" }, "return")).not.toContain("New issue")
  expect(s.store.created.map((c) => [c.text, c.labels])).toEqual([["A new one", { status: "todo" }]])
  s.end()
})

test("new issue over a Home longer than the screen", () => overLongHome(MIDDLE, "c", "New issue", 2))

test("pick (A): j/k choose, enter assigns, esc cancels", async () => {
  const s = await screen()
  const did: string[] = []
  s.actions.assign = async (i, profile) => (did.push(`${profile} ${i.key}`), "assigned")
  const f = await s.press("A")
  console.log(f)
  expect(from(f, "Assign to")).toBe([" Assign to which agent?", " ▌ claude      claude  (default)", "   pi          pi", " j/k choose · enter assigns (starts in Todo, once unblocked) · esc cancel"].join("\n"))
  const at = (x: string) => /▌ (\w+)/.exec(from(x, "Assign to"))?.[1]
  expect(at(await s.press("j"))).toBe("pi")
  expect(at(await s.press("k"))).toBe("claude")
  expect(at(await s.press("down", "down"))).toBe("pi")
  expect(at(await s.press("up", "up"))).toBe("claude")
  expect(await s.press("escape")).not.toContain("Assign to")
  expect(did).toEqual([])
  expect(await s.press("A", "j", "return")).not.toContain("Assign to")
  expect(did).toEqual(["pi DEV-3"])
  s.end()
})

test("pick over a Home longer than the screen", () => overLongHome(MIDDLE, "A", "Assign to", 3))

test("search (/): it filters as it's typed, enter keeps it, esc drops it, and / again has what was kept", async () => {
  const s = await screen()
  const f = await s.press("b", "/")
  console.log(f)
  expect(from(f, " / DEV-12")).toBe([" / DEV-12, or words of a title", " type to search by number or title · enter keeps it · esc drops it"].join("\n"))
  expect(await s.press({ type: "hist" })).toMatch(/\/ hist {2}1 found/)
  const kept = await s.press("return")
  expect(kept).toMatch(/\/ hist {2}1 found/)
  expect(kept).not.toContain("enter keeps it")
  expect((await s.press("/")).split("\n").slice(-3).map((l) => l.trimEnd()).join("\n")).toBe([" / hist", " type to search by number or title · enter keeps it · esc drops it", ""].join("\n"))
  expect(await s.press({ type: "o" })).toMatch(/\/ histo {2}1 found/) // the cursor is at its end
  const dropped = await s.press("escape")
  expect(dropped).not.toContain("found")
  expect(dropped).toContain("Write the README")
  s.end()
})

test("search takes its line from the board, and from a Home longer than the screen opens there", async () => {
  const s = await screen(board(true))
  expect(await s.press("/")).toContain("All issues")
  s.end()
  await overLongBacklog(["/"], " / DEV-12, or words", 1, "return")
})

test("to-do (t): enter makes it, or closes an empty form; esc cancels", async () => {
  const s = await screen()
  const f = await s.press("t")
  console.log(f)
  expect(from(f, "New to-do")).toBe([" New to-do for you in DEV: what to do", "", " end with due 2026-12-20, today or tomorrow · enter makes it · esc cancel"].join("\n"))
  expect(await s.press({ type: "never" }, "escape")).not.toContain("New to-do")
  expect(await s.press("t", "return")).not.toContain("New to-do")
  expect(s.store.created).toEqual([])
  const made = await s.press("t", { type: "Call the bank" }, "return")
  expect(made).toContain("○ Call the bank")
  expect(made).not.toContain("New to-do")
  s.end()
})

test("to-do over a Home longer than the screen", () => overLongHome(MIDDLE, "t", "New to-do", 2))
