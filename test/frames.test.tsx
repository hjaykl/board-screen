// The screen's frames at fixed sizes, with a board filled by hand (no network, no Rex).
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../src/ui/app"
import { Actions } from "../src/actions"
import { Watcher } from "../src/watch"
import type { Config } from "../src/config"
import type { TaskState } from "../src/model"
import {
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"
import {
  at,
  fakeIssue,
  FakeLinearApi,
  SAM,
  uuid,
} from "./fake-linear"
import { t } from "../src/ui/theme"
import { RGBA } from "@opentui/core"

const config: Config = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", reviewer: "claude", keeper: "claude", repos: {}, cwd: "/tmp", log: { channel: "log", export: null }, testSlots: 3 }

const HOUR = 3600e3
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
/** An issue's root, an hour old. */
const old = (id: string, text: string, labels: Labels, o: Parameters<typeof task>[2] = {}) => task(id, labels, { text, createdAt: ago(HOUR), ...o })

// The next issue made here is DEV-8.
function filled() {
  const store = new FakeStore(
    [
      project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
      old("2", "Write the README", { project: "screen", status: "todo" }),
      old("3", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
      old("4", "Empty states", { project: "screen", status: "review" }),
      old("5", "Board loads", { project: "screen", status: "done" }),
      old("6", "Backlog view", { project: "screen", status: "backlog" }),
      // DEV-4 is in Jacob's review: the worker's summary and the reviewer's verdict.
      message("40", "4", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
      message("41", "4", "**Approved** (review 1)", { author: "pi", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
    ],
    { nextId: 8 },
  )
  store.open("3")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

async function frame(width: number, height: number, keys: string[] = [], made = filled(), conf = config) {
  const { store, watcher, actions } = made
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={conf} />, { width, height })
  for (const k of keys) {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      // pressKey types a string as its letters: "tab" was t, a, b, until t made a to-do (DEV-160).
      else if (k === "tab") s.mockInput.pressTab()
      else if (k === "escape") {
        // A lone escape is told from an escape sequence only after a short wait.
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

test("home at 60 columns: needs you, then projects", async () => {
  const f = await frame(60, 16)
  console.log(f)
  expect(f).toContain("Needs you")
  expect(f).toContain("DEV-3")
  expect(f).toContain("Board screen")
})

test("a review on home shows the reviewer's verdict and the worker's summary", async () => {
  const f = await frame(100, 16)
  console.log(f)
  expect(f).toMatch(/DEV-4\s+Empty states\s+review · ✓ pi approved/)
  expect(f).toContain("Empty states for every view")
})

test("an issue in Jacob's review says how to approve, request changes, diff or ask", async () => {
  const f = await frame(120, 16, ["j", "return"])
  console.log(f)
  // The state line says whose it is; the keys are on the bottom line, the review's first (DEV-10160).
  expect(f).toMatch(/In Review · screen · ● your review +\n/)
  expect(f).toContain(" a approve · x request changes · gd diff · i write · j/k scroll · ? keys")
})

test("x in Jacob's review opens the field for what to change", async () => {
  const f = await frame(120, 16, ["j", "return", "x"])
  console.log(f)
  expect(f).toMatch(/What should \S+ change\?/)
  expect(f).toContain("enter sends it (back to In Progress)")
})

test("the board at 120 columns is four columns; at 60 it is one grouped list", async () => {
  const wide = await frame(120, 16, ["b"])
  console.log(wide)
  expect(wide).toMatch(/Todo.*In Progress.*In Review.*Done/)
  const narrow = await frame(60, 20, ["b"])
  console.log(narrow)
  expect(narrow).not.toMatch(/Todo.*In Progress/)
  expect(narrow).toContain("● you")
})

test("a project opens on its own view: description and branch, its latest update, then its board (DEV-88)", async () => {
  const made = filled()
  made.store.relabel("1", { branch: "proj-screen" })
  made.store.put(message("9", "1", "## Field done\nDetails follow", {}, { createdAt: ago(2 * HOUR) }))
  // Home lists the two that need Jacob first, then the project.
  const f = await frame(120, 20, ["j", "j", "return"], made)
  console.log(f)
  expect(f).toContain("Projects › Board screen")
  expect(f).toMatch(/The TUI\s+⎇ proj-screen/)
  expect(f).toMatch(/Field done\s+2h/)
  expect(f).not.toContain("Details follow")
  expect(f).toMatch(/Todo.*In Progress.*In Review.*Done/)
  // All issues has no project head; a project with no update or branch says so plainly.
  expect(await frame(120, 20, ["b"])).not.toContain("⎇")
  const bare = await frame(60, 20, ["j", "j", "return"])
  console.log(bare)
  expect(bare).toContain("Board screen") // narrow, the header gives the name, not Projects ›
  expect(bare).toMatch(/The TUI\s+⎇ main/)
  expect(bare).toContain("No update yet.")
  expect(bare).toContain("Write the README")
})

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

// ? on a view: the top of the help, then its end once scrolled, in as many j as it takes.
for (const [name, keys] of [["the board", ["b"]], ["a thread", ["b", "return"]], ["home", []]] as const)
  for (const [w, h] of [[40, 12], [60, 20], [80, 24], [120, 30]] as const)
    test(`? on ${name} at ${w}×${h} shows every key, from the first to the last (DEV-1255)`, async () => {
      const top = await frame(w, h, [...keys, "?"])
      if (name === "a thread") console.log(top)
      expect(top).toMatch(/^ Keys/)
      expect(top).toMatch(/b\s+the board: all issues/)
      expect(top).toContain("j/k scroll · any other key closes")
      expect(top).not.toContain("need you") // nothing of the view shares the screen
      const end = await frame(w, h, [...keys, "?", ...Array(150).fill("j")])
      if (name === "a thread") console.log(end)
      expect(end).toMatch(/esc\s+close the suggestions/)
      expect(end).toContain("j/k scroll · any other key closes")
    })

test("a thread's bottom line fits 80 columns and ends in ? keys (DEV-10579)", async () => {
  // Which keys depends on the issue's state (DEV-10160): Todo's planning, then his review.
  const lines: [string[], RegExp][] = [
    [["b", "return"], /A assign · i write · B blockers · C sub-issue · < > move · \? keys\s*$/],
    [["b", "l", "l", "return"], /a approve · x request changes · gd diff · i write · j\/k scroll · \? keys\s*$/],
  ]
  for (const [keys, line] of lines) {
    const f = await frame(80, 24, keys)
    expect(f).toMatch(line)
    expect(f).not.toContain("…\n")
  }
})

test("Home's and the board's bottom lines fit 80 columns and end in ? keys (DEV-12017)", async () => {
  const lines: [string[], RegExp][] = [
    [[], /j\/k move · enter open · a approve · gd diff · b board · c new issue · \? keys\s*$/],
    [["b"], /h\/j\/k\/l move · enter open · s split · c new · A assign · < > move · \? keys\s*$/],
    [["b", "s"], /h\/j\/k\/l move · enter open · tab thread · s zoom · A assign · < > move · \? keys\s*$/],
    [["b", "]"], /j\/k move · enter open · s split · c new · A assign · > to todo · \? keys\s*$/],
    [["b", "]", "s"], /j\/k move · enter open · tab thread · s zoom · A assign · > to todo · \? keys\s*$/],
  ]
  for (const [keys, line] of lines) {
    const f = await frame(80, 24, keys)
    expect(f).toMatch(line)
    expect(f).not.toContain("…\n")
  }
})

// ? at 40 and 60 columns: the / row's commands were one sentence, and word wrap broke a name after
// its slash (`/review /` then `changes`). Each is a row of its own now, its name whole.
for (const w of [40, 60])
  test(`? at ${w} columns keeps every command's name whole (DEV-10827)`, async () => {
    const help = await frame(w, 200, ["?"])
    const lines = help.split("\n")
    expect(lines.filter((l) => / \/$/.test(l.trimEnd()))).toEqual([])
    for (const name of ["agent", "move", "edit", "review", "changes"]) expect(help).toMatch(new RegExp(`^ /${name} +\\S`, "m"))
    expect(help).toMatch(/^ \/… +the agent's own/m)
  })

test("closing ? gives the view back as it was: the thread's scroll and the board (DEV-1255)", async () => {
  const long = () => {
    const made = filled()
    made.store.put(...Array.from({ length: 30 }, (_, n) => message(`3${n}`, "3", `message ${n}`, { author: "claude" }, { createdAt: ago(HOUR) })))
    return made
  }
  const up = ["return", "i", ..."draft", "escape", ...Array(20).fill("k")]
  const before = await frame(80, 24, up, long())
  expect(before).toMatch(/message \d+/)
  expect(before).not.toContain("message 29") // scrolled off the end
  expect(before).toContain("draft") // typed, not sent
  expect(await frame(80, 24, [...up, "?", "j", "j", "escape"], long())).toBe(before)
  expect(await frame(80, 24, ["b", "?", "x"])).toBe(await frame(80, 24, ["b"]))
})

test("[ and ] switch the board's tabs: the backlog is a plain list of backlog issues", async () => {
  const board = await frame(120, 16, ["b"])
  expect(board).not.toContain("Backlog view")
  const backlog = await frame(120, 16, ["b", "]"])
  console.log(backlog)
  expect(backlog).toContain("▸ Backlog")
  expect(backlog).toContain("DEV-6")
  expect(backlog).toContain("Backlog view")
  expect(backlog).not.toContain("Write the README")
  const back = await frame(120, 16, ["b", "]", "["])
  expect(back).toContain("▸ Board")
  expect(back).not.toContain("Backlog view")
})

test("a thread opened from the backlog keeps the backlog under it", async () => {
  const f = await frame(80, 18, ["b", "]", "return", "escape"])
  expect(f).toContain("▸ Backlog")
  expect(f).toContain("Backlog view")
})

// It asserts colours, which NO_COLOR turns off; the rest of this file runs with NO_COLOR too.
test.skipIf(!!process.env.NO_COLOR)("a progress note on the bottom line is neutral; only a failure gets ✕ in red", async () => {
  const { store, watcher, actions } = filled()
  actions.approve = async () => true // no board, no runner
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} />, { width: 100, height: 16 })
  const bottom = async (keys: string[]) => {
    for (const k of keys) {
      await act(async () => (k === "return" ? s.mockInput.pressEnter() : k === "tab" ? s.mockInput.pressTab() : s.mockInput.pressKey(k)))
      await s.renderOnce()
    }
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await s.renderOnce()
    const line = s.captureSpans().lines.at(-1)!.spans.filter((x) => x.text.trim())
    return { text: line.map((x) => x.text).join("").trim(), fg: line[0]!.fg }
  }
  const note = await bottom(["j", "return", "a"]) // DEV-4, in Jacob's review
  expect(note.text).toBe("› approved DEV-4: merging")
  expect(note.fg).toEqual(RGBA.fromHex(t.text!))
  expect((await bottom(["j"])).text).not.toContain("approved") // a key clears it
  await act(async () => {
    store.readError = "the board is unreachable"
    store["changed"]()
  })
  const fail = await bottom([])
  expect(fail.text).toBe("✕ the board is unreachable")
  expect(fail.fg).toEqual(RGBA.fromHex(t.bad!))
  s.renderer.destroy()
})

test("a on an issue with nothing to land, after the reviewer asked for changes, asks before Done (DEV-10450)", async () => {
  const { store, watcher, actions } = filled()
  store.put(message("41", "4", "**Changes requested** (review 1)", { author: "pi", kind: "review", verdict: "changes" }, { createdAt: ago(HOUR) }))
  const approved: string[] = []
  actions.approve = async (i) => approved.push(i.key) > 0
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} />, { width: 80, height: 16 })
  const press = async (k: string) => {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
  }
  for (const k of ["j", "return", "a"]) await press(k) // DEV-4, with no branch
  expect(s.captureCharFrame()).toContain("? nothing to land, and the reviewer asked for changes: Done anyway? y yes")
  await press("n")
  expect(approved).toEqual([])
  for (const k of ["a", "y"]) await press(k)
  expect(approved).toEqual(["DEV-4"])
  s.renderer.destroy()
})

// DEV-2 waits on DEV-3 (in progress).
function blocked() {
  const made = filled()
  made.store.retask("2", { state: "waiting", needs: ["3"] })
  return made
}

test("a blocked card says what it waits on: ⊘ DEV-3", async () => {
  const f = await frame(120, 16, ["b"], blocked())
  console.log(f)
  expect(f).toMatch(/DEV-2\s+⊘ DEV-3/)
})

test("a thread says what blocks it and what it blocks; r and enter open one", async () => {
  const two = await frame(100, 18, ["b", "return"], blocked())
  console.log(two)
  expect(two).toMatch(/⊘ Blocked by\s+DEV-3\s+Message field keeps history · In Progress/)
  const three = await frame(100, 18, ["b", "l", "return"], blocked())
  expect(three).toMatch(/Blocks\s+DEV-2\s+Write the README · Todo/)
  const jumped = await frame(100, 18, ["b", "return", "r", "return"], blocked())
  expect(jumped).toContain("DEV-3  Message field keeps history")
  const back = await frame(100, 18, ["b", "return", "r", "return", "escape"], blocked())
  expect(back).toContain("DEV-2  Write the README")
})

test("B opens the blocker picker: its blockers first, then the rest; enter removes or adds one", async () => {
  const made = blocked()
  const set = () => made.store.board.wrote("needs")
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 24 })
  const press = async (k: string) => {
    await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  for (const k of ["b", "return", "B"]) await press(k)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  await s.renderOnce()
  let f = s.captureCharFrame()
  console.log(f)
  expect(f).toContain("What DEV-2 waits on")
  expect(f).toMatch(/⊘ DEV-3\s+Message field keeps history/)
  await press("return") // removes DEV-3
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(set()).toEqual([{ id: "2", needs: [] }])
  for (const k of "empty") await press(k)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  await s.renderOnce()
  f = s.captureCharFrame()
  console.log(f)
  expect(f).toMatch(/▌\s+DEV-4\s+Empty states/)
  expect(f).not.toMatch(/⊘ DEV-3/)
  await press("return") // adds DEV-4
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(set()).toEqual([{ id: "2", needs: [] }, { id: "2", needs: ["4"] }])
  s.renderer.destroy()
})

// DEV-3's agent tab was closed: its pane is on the board (rex.block), but Rex has no such agent.
function stopped(resume: boolean) {
  const made = filled()
  made.store.relabel("3", { "rex.block": "block:closed", waiting: undefined, ...(resume ? { resume: JSON.stringify(["claude", "--resume", "conv-3"]) } : {}) })
  return made
}

test("a stopped agent's thread says writing brings it back; r alone resurrects nothing (DEV-96)", async () => {
  const f = await frame(100, 18, ["b", "l", "return"], stopped(true))
  console.log(f)
  expect(f).toContain("✕ claude stopped · write to bring it back · A re-assign")
  const card = await frame(120, 16, ["b"], stopped(true))
  expect(card).toMatch(/DEV-3\s+✕ stopped/)
  const { existsSync, mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  try {
    // On a card and in the thread, r is never resurrect: nothing is asked of the runner.
    const thread = await frame(100, 18, ["b", "l", "return", "r"], stopped(true))
    expect(thread).not.toContain("resurrecting")
    await frame(120, 16, ["b", "l", "r"], stopped(true))
    expect(existsSync(join(dir, "queue"))).toBe(false)
  } finally {
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

test("a stopped agent with no conversation to resume offers only re-assign", async () => {
  const f = await frame(100, 18, ["b", "l", "return"], stopped(false))
  expect(f).toContain("✕ claude stopped · A re-assign (no conversation to resume)")
})

test("writing to a stopped agent asks r or A, even with its turn still open; r resurrects it (DEV-96)", async () => {
  const { mkdtempSync, readdirSync, readFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const made = stopped(true)
  // Its tab closed mid-turn: turn.at is still on the board, so its live state reads working.
  made.store.relabel("3", { "turn.at": new Date().toISOString() })
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 140, height: 18 })
  const press = async (k: string | { type: string }) => {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
  }
  try {
    for (const k of ["b", "l", "return", "i", { type: "are you there?" }, "return"]) await press(k)
    const asked = s.captureCharFrame()
    console.log(asked)
    expect(made.store.posted.map((p) => [p.id, p.text])).toEqual([["3", "are you there?"]])
    expect(asked).toContain("DEV-3's claude isn't running (its tab was closed); your message is on the board. r resurrect it · A re-assign")
    await press("r")
    expect(s.captureCharFrame()).toContain("resurrecting DEV-3's claude")
    const q = readdirSync(join(dir, "queue"))
    expect(q.map((f) => JSON.parse(readFileSync(join(dir, "queue", f), "utf8")))).toEqual([{ kind: "resurrect", issue: "3", repo: "/tmp" }])
  } finally {
    s.renderer.destroy()
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

// DEV-10740: an unlisted /command with words after it ("/review-pr 123"), sent from DEV-3's thread.
// `running`: its agent's pane is open. What the screen shows after `then`, what reached the board,
// what was queued for the runner, and what the field still holds.
async function slashed(then: string[], running = true) {
  const { mkdtempSync, readdirSync, readFileSync, existsSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const made = filled()
  if (running) made.watcher.see([{ block_id: "block:a", session_id: "s", agent: "claude", state: "idle" }])
  made.store.relabel("3", { "rex.block": "block:a", waiting: undefined })
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 140, height: 18 })
  const press = async (k: string | { type: string }) => {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
  }
  try {
    for (const k of ["b", "l", "return", "i", { type: "/review-pr 123" }, "return"]) await press(k)
    const asked = s.captureCharFrame()
    for (const k of then) await press(k)
    const queue = join(dir, "queue")
    const queued = existsSync(queue) ? readdirSync(queue).map((f) => JSON.parse(readFileSync(join(queue, f), "utf8"))) : []
    return { asked, after: s.captureCharFrame(), posted: made.store.posted.map((p) => p.text), queued }
  } finally {
    s.renderer.destroy()
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
}

test("an unlisted /command with words asks whether it goes to the running agent or the board (DEV-10740)", async () => {
  const c = await slashed(["c"])
  console.log(c.asked)
  expect(c.asked).toMatch(/\? Send \/review-pr … to claude as a command, or post it\?\s+c command · p post · any other key keeps it/)
  expect(c.posted).toEqual([])
  expect(c.queued).toEqual([{ kind: "command", issue: "3", text: "/review-pr 123" }])
  expect(c.after).toContain("sent /review-pr to claude")
  expect(c.after).not.toContain("/review-pr 123")

  const p = await slashed(["p"])
  expect(p.posted).toEqual(["/review-pr 123"])
  expect(p.queued.map((q) => [q.kind, q.text])).toEqual([["send", "Jacob writes:\n\n/review-pr 123"]])
})

test("any other key leaves the /command in the field, sent nowhere; with no running agent it is posted (DEV-10740)", async () => {
  const kept = await slashed(["x"])
  console.log(kept.after)
  expect(kept.posted).toEqual([])
  expect(kept.queued).toEqual([])
  expect(kept.after).toContain("/review-pr 123")
  expect(kept.after).not.toContain("? Send")
  expect(kept.after).toContain("enter send") // back to writing

  const none = await slashed([], false)
  expect(none.asked).not.toContain("? Send")
  expect(none.posted).toEqual(["/review-pr 123"])
})

// DEV-624: the runner judged DEV-3's agent stuck (labels stuck, stuck.at).
function stuck(labels: Labels, state: string | null = "idle") {
  const made = filled()
  if (state) made.watcher.see([{ block_id: "block:a", session_id: "s", agent: "claude", state }]) // its pane, as Rex lists it
  made.store.relabel("3", { "rex.block": "block:a", "stuck.at": ago(5 * 60e3), ...labels, waiting: undefined })
  return made
}

test("a stuck agent is a Needs-you row saying why, and the reason is its card's mark (DEV-624)", async () => {
  const working = stuck({ stuck: "working", "turn.at": new Date(Date.now() - 75 * 60e3).toISOString() }, "working")
  const home = await frame(100, 16, [], working)
  console.log(home)
  expect(home).toMatch(/DEV-3\s+Message field keeps history\s+working 75 min/)
  const card = await frame(120, 16, ["b"], working)
  expect(card).toMatch(/DEV-3\s+⚠ working 75m/)
  const blocked = await frame(100, 16, [], stuck({ stuck: "blocked", "stuck.msg": "trust this folder" }))
  expect(blocked).toContain("waits in its tab: trust this folder")
  const quiet = await frame(100, 16, [], stuck({ stuck: "stopped" }))
  expect(quiet).toContain("stopped without handing off")
  // enter opens its thread, which says so too
  const thread = await frame(100, 18, ["j", "return"], stuck({ stuck: "stopped" })) // under DEV-4, Jacob's older review
  expect(thread).toContain("claude stopped without handing off · write to it")
  const gone = await frame(120, 16, [], stuck({ stuck: "gone", resume: JSON.stringify(["claude", "--resume", "conv-3"]) }, null))
  expect(gone).toContain("tab gone · write to resurrect · A re-assign")
})

test("a board view has one filter row: team, project, repo", async () => {
  const f = await frame(100, 16, ["b"])
  console.log(f)
  expect(f).toMatch(/team all · project all · repo all/)
})

test("/ searches the board as it's typed; esc drops it", async () => {
  const f = await frame(100, 16, ["b", "/", "h", "i", "s", "t"])
  console.log(f)
  expect(f).toContain("DEV-3")
  expect(f).not.toContain("Write the README")
  expect(f).toMatch(/\/ hist\s+1 found/)
  const kept = await frame(100, 16, ["b", "/", "h", "i", "s", "t", "return"])
  expect(kept).toMatch(/\/ hist\s+1 found/)
  expect(kept).not.toContain("Write the README")
  const dropped = await frame(100, 16, ["b", "/", "h", "i", "s", "t", "return", "escape"])
  expect(dropped).toContain("Write the README")
  expect(dropped).toContain("All issues") // esc dropped the search, not the view
})

test("/ from Home searches the whole board, and a number finds by key", async () => {
  const f = await frame(100, 16, ["/", "5"])
  console.log(f)
  expect(f).toContain("Board loads")
  expect(f).not.toContain("Empty states")
})

test("the search says what it finds in the other tab", async () => {
  const f = await frame(100, 16, ["b", "/", "b", "a", "c", "k"])
  console.log(f)
  expect(f).toContain("Nothing here matches")
  expect(f).toMatch(/0 found · 1 in the backlog/)
})

const LAB = () => old("7", "Lab backups", { project: "lab", status: "todo", repo: "lab" })

test("f sets the project from the row's values, and j/k apply as they move", async () => {
  const made = filled()
  made.store.put(LAB())
  const f = await frame(100, 18, ["b", "f", "l", "j"], made)
  console.log(f)
  expect(f).toMatch(/project Board screen/)
  expect(f).toContain("Show which project?")
  expect(f).toContain("Write the README")
  expect(f).not.toContain("Lab backups")
  const repo = await frame(100, 18, ["b", "f", "l", "l", "j", "return"], made)
  console.log(repo)
  expect(repo).toMatch(/repo lab/)
  expect(repo).toContain("Lab backups")
  expect(repo).not.toContain("Write the README")
})

test("the repo values mark one the config doesn't have (DEV-11316)", async () => {
  const made = filled()
  made.store.put(LAB()) // repo=lab, and this config has no repos
  const f = await frame(100, 18, ["b", "f", "l", "l", "j"], made)
  console.log(f)
  expect(f).toContain("Show which repo?")
  expect(f).toContain("lab ✕ not in config")
  expect(f).toMatch(/repo lab ✕ not in config/)
})

// The board with an issue in another repo, to make issues on (c).
function creating() {
  const made = filled()
  made.store.put(LAB())
  return made
}
/** What was asked of the board's create. */
const asked = ({ store }: { store: FakeStore }) => store.created.map(({ text, labels }) => ({ text, labels }))

test("c on Home ignores the board's team and repo filter, which Home doesn't show", async () => {
  const made = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "g", "h", "c", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo" } }])
})

test("c on a board filtered by repo makes the issue in that repo", async () => {
  const made = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "c", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", repo: "lab" } }])
})

test("a new issue the kept search doesn't match drops the search, so it stays in sight", async () => {
  const made = creating()
  const f = await frame(100, 18, ["b", "/", "h", "i", "s", "t", "return", "c", "N", "e", "w", "return"], made)
  console.log(f)
  expect(f).toContain("DEV-8")
  expect(f).not.toContain("/ hist")
})

test("the runner's own trouble heads Needs you, and main ahead of the screen says reopen (DEV-1071)", async () => {
  const made = filled()
  made.watcher.alerts = [
    { text: "runner failing: TypeError: x is not a function · gr restarts", since: new Date(Date.now() - 5 * 60e3).toISOString() },
    { text: "the runner didn't move to 3d0a45f: it didn't take over within 60 s", since: new Date(Date.now() - 60e3).toISOString() },
  ]
  made.watcher.newVersion = true
  const f = await frame(140, 20, [], made)
  console.log(f)
  expect(f).toContain("new version: reopen to update")
  expect(f).toContain("● 4 need you") // the two issues and the two alerts
  expect(f).toMatch(/✕ runner failing: TypeError: x is not a function · gr restarts\s+5m/)
  expect(f).toContain("✕ the runner didn't move to 3d0a45f: it didn't take over within 60 s")
  const lines = f.split("\n")
  expect(lines.findIndex((l) => l.includes("runner failing"))).toBeLessThan(lines.findIndex((l) => l.includes("DEV-")))
  // They're not rows: enter still opens the first issue.
  expect(await frame(140, 20, ["return"], made)).toContain("DEV-")
})

// ---- DEV-608: events in the thread, the verdict on the card

/** DEV-4's thread replaced by `replies` ([id, text, labels]), and its labels by `labels`. */
type Said = [string, string, Labels]
function withThread(replies: Said[], labels: Labels = { project: "screen", status: "review", review: "you", waiting: "you" }) {
  const made = filled()
  made.store.board.replies.delete("4")
  made.store.put(old("4", "Empty states", labels), ...replies.map(([id, text, l], k) => message(id, "4", text, l, { createdAt: ago(HOUR - k * 60e3) })))
  made.store.open("4")
  return made
}

const HANDOFF: Said = ["40", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" }]
const CHANGES: Said = ["41", "**Changes requested** (review 1 of 2): sent to the worker\n\n- the backlog's empty state is missing (src/ui/app.tsx:900)", { author: "pi", kind: "review", verdict: "changes", round: "1", to: "worker" }]
const APPROVE: Said = ["43", "**Approved** (review 2)\n\nChecked the backlog and the tests.", { author: "pi", kind: "review", verdict: "approve", round: "2", to: "you" }]

// An event's time is `23:01` today and `14 Dec 23:01` before (src/events.ts clock), and these replies are
// an hour old: the patterns take both, or the tests fail in the hour after midnight.
test("the thread's events are lines in their own colour: hand-off, verdicts, approval and merge as one (DEV-608)", async () => {
  const made = withThread(
    [
      ["39", "Approved.", {}], // from before: no label, so it stays a message
      HANDOFF,
      CHANGES,
      ["42", "Added the backlog's empty state.", { author: "claude", kind: "summary" }],
      APPROVE,
      ["44", "Approved.", { kind: "approval", by: "jacob" }],
      ["45", "**Approved and merged**: issue-4 rebased onto main, the tests passed, and main fast-forwarded to abc1234 (3 commits).", { author: "runner", kind: "merged", by: "jacob", into: "main", commits: "3" }],
    ],
    { project: "screen", status: "done" },
  )
  const f = await frame(120, 40, ["j", "j", "j", "/", "4", "return", "return"], made)
  console.log(f)
  expect(f).toMatch(/jacob\s+1h\s*\n\s*Approved\./) // the old one, a message as before
  expect(f).toMatch(/◑ claude: ready for review · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ summary: Empty states for every view/)
  expect(f).toMatch(/✕ pi asked for changes \(review 1\) · sent to the worker · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ findings: the backlog's empty state is missing/)
  expect(f).toMatch(/✓ pi approved \(review 2\) · (?:\d+ \w+ )?\d\d:\d\d\s*\n\s+▸ findings: Checked the backlog/)
  expect(f).toMatch(/✓ you approved · merged into main \(3 commits\) · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f.match(/you approved/g)).toHaveLength(1) // the approval and its landing are one line
  expect(f).not.toContain("Changes requested") // the head is the line now, not a message
})

test("enter on a focused event opens what's folded under it, and folds it again (DEV-608)", async () => {
  const made = () => withThread([HANDOFF, CHANGES])
  const closed = await frame(120, 30, ["j", "return", "{"], made())
  console.log(closed)
  expect(closed).toMatch(/▸ findings: the backlog's empty state is missing.*enter opens/)
  const open = await frame(120, 30, ["j", "return", "{", "return"], made())
  console.log(open)
  expect(open).toMatch(/▾ findings\s+enter folds[^\n]*\n.*the backlog's empty state is missing \(src\/ui\/app\.tsx:900\)/)
  expect(open).not.toContain("▸ findings")
  const again = await frame(120, 30, ["j", "return", "{", "return", "return"], made())
  expect(again).toContain("▸ findings")
})

test("a long fold opened at the end of the thread shows from its event line down (DEV-10407)", async () => {
  const many = Array.from({ length: 14 }, (_, k) => `- finding ${k + 1}`).join("\n")
  const made = withThread([HANDOFF, [CHANGES[0], `**Changes requested** (review 1 of 2): sent to the worker\n\n${many}`, CHANGES[2]]])
  const open = await frame(120, 20, ["j", "return", "{", "return"], made)
  console.log(open)
  expect(open).toMatch(/✕ pi asked for changes \(review 1\)/)
  expect(open).toContain("▾ findings")
  expect(open).toMatch(/- finding 1 /)
  expect(open).not.toContain("finding 14")
})

test("a failed merge is an error line saying why; the approval before it stays its own line (DEV-608)", async () => {
  const made = withThread([
    HANDOFF,
    ["44", "Approved.", { kind: "approval", by: "jacob" }],
    ["45", "**Approved, but it didn't merge**: the rebase onto main conflicts. Nothing landed. It's back In Progress.", { author: "runner", kind: "merge-failed", why: "the rebase onto main conflicts" }],
    // From before the why label: taken from the text.
    ["46", "**Approved, but it didn't merge**: main moved while it was tested. Nothing landed. It stays in your review.", { author: "runner", kind: "merge-failed" }],
  ])
  const f = await frame(120, 30, ["j", "return"], made)
  console.log(f)
  expect(f).toMatch(/✓ you approved · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f).toMatch(/✕ didn't merge: the rebase onto main conflicts · (?:\d+ \w+ )?\d\d:\d\d/)
  expect(f).toMatch(/✕ didn't merge: main moved while it was tested · (?:\d+ \w+ )?\d\d:\d\d/)
})

test("an In Review card says ● you alone: the reviewer's verdict is on Home and in the thread (DEV-608, DEV-10158)", async () => {
  const approved = withThread([HANDOFF, APPROVE])
  const card = await frame(200, 16, ["b"], approved)
  console.log(card)
  expect(card).toMatch(/DEV-4\s+● you\s/)
  expect(card).not.toContain("✓ pi")
  expect(await frame(120, 24, [], withThread([HANDOFF, APPROVE]))).toContain("✓ pi approved")
  const last: Said = ["43", "**Changes requested** (review 2 of 2): no agreement after 2 reviews, so it's yours\n\n- still missing", { author: "pi", kind: "review", verdict: "changes", round: "2", to: "you" }]
  expect(await frame(200, 16, ["b"], withThread([HANDOFF, CHANGES, last]))).not.toContain("✕ pi")
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, CHANGES, last]))).toMatch(/Empty states\s+● you\s*$/m)
  // In review with nothing else to say, the verdict is the one mark.
  // Its round is out of the project's review.rounds (DEV-15154): 4 unless set.
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, last], { project: "screen", status: "review" }))).toMatch(/DEV-4\s+✕ pi 2\/4/)
  const two = withThread([HANDOFF, last], { project: "screen", status: "review" })
  two.store.relabel("1", { "review.rounds": "2" })
  expect(await frame(120, 16, ["b"], two)).toMatch(/DEV-4\s+✕ pi 2\/2/)
  // Handed off again since: the old verdict says nothing, so the card is there with no mark.
  const stale = await frame(120, 16, ["b"], withThread([HANDOFF, CHANGES, ["42", "Fixed.", { author: "claude", kind: "summary" }]], { project: "screen", status: "review" }))
  expect(stale).toMatch(/Empty states/)
  expect(stale).toMatch(/DEV-4 +DEV-5/) // nothing between its key and the next column
  expect(stale).not.toContain("✕ pi")
  // Nothing on a card that isn't in review: the card is there with its own mark, and no verdict.
  // (verdictOf in src/ui/app.tsx and oneMark in src/ui/board.tsx both hold this; it takes both gone to fail.)
  const working = await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], { project: "screen", status: "progress", agent: "claude" }))
  expect(working).toMatch(/DEV-4\s+◇ claude\s/)
  expect(working).not.toContain("✓ pi")
})

test("a review waiting for room says so on its card and in its thread (DEV-13287)", async () => {
  const labels = { project: "screen", status: "review", review: "agent", "review.due": "2026-12-15T10:00:00.000Z" }
  expect(await frame(120, 16, ["b"], withThread([HANDOFF], labels))).toMatch(/DEV-4\s+◌ reviewer waits\s/)
  expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF], labels))).toContain("◌ reviewer starts when one of screen's 3 agents finishes")
  // once its reviewer runs it's reviewing, not waiting
  expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF], { ...labels, "review.block": "block:rev", "review.at": new Date().toISOString() }))).not.toContain("reviewer starts when")
})

test("approved with pull requests on, the card says ◇ PR and the thread that it waits for one (DEV-12608)", async () => {
  // review=team is review=pr before DEV-12608, read as it for one release.
  for (const review of ["pr", "team"]) {
    const labels = { project: "screen", status: "review", review }
    expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], labels))).toMatch(/DEV-4\s+◇ PR\s/)
    expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], labels))).toMatch(/DEV-4 Empty states\s+◇ PR/)
    expect(await frame(80, 30, ["b", "l", "l", "return"], withThread([HANDOFF, APPROVE], labels))).toContain("◇ approved: waits for its pull request")
  }
})

test("an approval standing through a fix shows on the card and in the thread, until it's gone (DEV-10841)", async () => {
  const at = new Date().toISOString()
  const fixing = { project: "screen", status: "progress", agent: "claude", approved: "jacob", "approved.at": at }
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4\s+◇ claude ✓ you/)
  // Beside the reviewer's verdict, while the landing waits for the worker's turn to end.
  const passed = { ...fixing, status: "review", review: "handoff" }
  expect(await frame(160, 16, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4\s+◌ to merge ✓ you\s/)
  // The narrow list too.
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4 Empty states\s+◇ claude ✓ you/)
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4 Empty states\s+◌ to merge ✓ you\s*\n/)
  // The thread says it on its state line.
  for (const width of [80, 120]) {
    const thread = await frame(width, 30, ["j", "return"], withThread([HANDOFF, APPROVE], { ...fixing, waiting: "you" }))
    console.log(thread)
    expect(thread).toMatch(/● your turn · ✓ your approval stands \(\d\d:\d\d\)/)
  }
  const { approved: _, "approved.at": __, ...without } = fixing
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], without))).not.toContain("✓ you")
})

// DEV-10 has three sub-issues (one done) and a canceled one; DEV-30 is in the backlog with one in Todo.
function withSubs(extra: Record<string, Labels> = {}) {
  const made = filled()
  const add = (id: string, text: string, labels: Labels, state: TaskState = "ready") => made.store.put(old(id, text, { ...labels, ...extra[id] }, { task: { state } }))
  add("10", "Sub-issues and folds", { project: "screen", status: "progress" })
  add("11", "Parent label", { parent: "10", status: "done" }, "completed")
  add("12", "Fold keys", { parent: "DEV-10", status: "progress", agent: "claude" })
  add("13", "Count the children", { parent: "10", status: "todo" })
  add("14", "Dropped idea", { parent: "10", status: "todo" }, "canceled")
  add("30", "Later epic", { project: "screen", status: "backlog" })
  add("31", "Its first step", { parent: "30", status: "todo" })
  return made
}
// On the board: DEV-2 is selected first; l then j is DEV-10 (In Progress: DEV-3, DEV-10).
const ON_PARENT = ["b", "l", "j"]

test("a parent is one folded card whose mark counts its sub-issues (DEV-90)", async () => {
  const f = await frame(120, 20, ["b"], withSubs())
  console.log(f)
  expect(f).toMatch(/▸ Sub-issues and folds/)
  expect(f).toMatch(/DEV-10\s+1\/3/) // the canceled one doesn't count
  for (const k of ["DEV-11", "DEV-12", "DEV-13", "DEV-14"]) expect(f).not.toContain(k)
  expect(f).toMatch(/In Progress\s+2/)
  // Its parent is in the backlog, out of this tab: a sub-issue is then a card of its own.
  expect(f).toContain("DEV-31")
  expect(f).toMatch(/Todo\s+2/)
})

test("a parent whose sub-issue waits for Jacob says ● you", async () => {
  const f = await frame(120, 20, ["b"], withSubs({ "13": { waiting: "you" } }))
  expect(f).toMatch(/DEV-10\s+● you/)
})

// DEV-10063: DEV-50 sits in Todo; its sub-issue DEV-51's agent is mid-turn (its pane working).
function workingKid(kid: Labels = { status: "progress", agent: "claude" }, made = filled()) {
  made.store.put(old("50", "Parent in todo", { project: "screen", status: "todo" }))
  made.store.put(old("51", "Kid at work", { parent: "50", "rex.block": "block:k", ...kid }))
  made.watcher.see([{ block_id: "block:k", session_id: "s", agent: "claude", state: "working" }])
  return made
}

test("a parent follows its sub-issues: In Progress while one is, a spinner before its count (DEV-10063)", async () => {
  const f = await frame(120, 20, ["b"], workingKid())
  console.log(f)
  expect(f).toMatch(/In Progress\s+2/) // DEV-3 and the parent
  expect(f).toMatch(/Todo\s+1/) // DEV-2 only
  expect(f).toMatch(/DEV-50\s+[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] 0\/1/) // whichever frame the spinner is on
  expect(f).not.toContain("DEV-51")
  // Its thread says the column it is in.
  const thread = await frame(120, 20, ["b", "l", "j", "return"], workingKid())
  expect(thread).toContain("In Progress · screen")
})

test("a parent whose sub-issues are all done is in Done; one with an open sub-issue isn't (DEV-10063)", async () => {
  const done = await frame(120, 20, ["b"], workingKid({ status: "done", "rex.block": "block:gone" }))
  expect(done).toMatch(/DEV-50\s+1\/1/)
  expect(done).toMatch(/Done\s+2/)
  const made = filled()
  made.store.put(old("60", "Done parent", { project: "screen", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("61", "Open kid", { parent: "60", status: "todo", agent: "claude" }))
  const open = await frame(120, 20, ["b"], made)
  console.log(open)
  expect(open).toMatch(/Todo\s+2/)
  expect(open).toMatch(/Done\s+1/)
})

test("a parent with work of its own stays in its own column: its agent mid-turn, its review (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("50", "Parent at work", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:p" }))
  made.store.put(old("51", "Kid not started", { parent: "50", status: "todo" }))
  made.watcher.see([{ block_id: "block:p", session_id: "s", agent: "claude", state: "working" }])
  const f = await frame(120, 20, ["b"], made)
  console.log(f)
  expect(f).toMatch(/In Progress\s+2/)
  expect(f).toMatch(/Todo\s+1/)
  // In Jacob's review with its one sub-issue done: In Review, and its project stays on Home.
  const quiet = new FakeStore([project("1", "screen", {}, { text: "Board screen\nThe TUI" })], { nextId: 8 })
  quiet.put(old("50", "Parent in review", { project: "screen", status: "review", review: "you" }))
  quiet.put(old("51", "Kid done", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  const w = new Watcher(quiet)
  const mk = () => ({ store: quiet, watcher: w, actions: new Actions(quiet, w) })
  const board = await frame(120, 16, ["b"], mk())
  console.log(board)
  expect(board).toMatch(/In Review\s+1/)
  expect(board).toMatch(/Done\s+0/)
  const home = await frame(120, 16, [], mk())
  console.log(home)
  expect(home).toMatch(/Board screen\s+0\/1\s+● 1 you/)
})

test("< > move a parent visibly, refuse a move that wouldn't show, and Done while a sub-issue is open (DEV-10063)", async () => {
  const both = () => {
    const made = filled()
    made.store.relabel("2", { status: "backlog" }) // DEV-50 is Todo's first card
    made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
    made.store.put(old("51", "Kid", { parent: "50", status: "todo" }))
    return made
  }
  let made = both()
  const one = await frame(120, 20, ["b", ">"], made)
  console.log(one)
  expect(made.store.find("50")!.status).toBe("progress")
  expect(one).toMatch(/Todo\s+0/)
  made = both()
  made.store.relabel("50", { status: "progress" }) // In Progress: DEV-3, DEV-50
  await frame(120, 20, ["b", "j", ">"], made) // Todo is empty: DEV-3 is selected first
  expect(made.store.find("50")!.status).toBe("review")
  made.store.relabel("4", { status: "progress" }) // In Review: DEV-50 alone
  const done = await frame(120, 20, ["b", "l", ">"], made)
  console.log(done)
  expect(made.store.find("50")!.status).toBe("review")
  expect(done).toContain("DEV-50 has open sub-issues: it's done when they are")
  // Its sub-issue started, it shows In Progress: < back to Todo would show nothing.
  made = both()
  made.store.relabel("51", { status: "progress" })
  const back = await frame(120, 20, ["b", "j", "<"], made)
  console.log(back)
  expect(made.store.find("50")!.status).toBe("todo")
  expect(back).toContain("DEV-50 follows its sub-issues")
})

test("< > on a parent shown in Done by its sub-issues: > completes it, < steps it back; a Done parent says it can't reopen (DEV-10063)", async () => {
  const allDone = () => {
    const made = filled()
    made.store.relabel("5", { status: "review" }) // Done: DEV-50 alone
    made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
    made.store.put(old("51", "Kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
    return made
  }
  let made = allDone()
  const before = await frame(120, 20, ["b"], made)
  console.log(before)
  expect(before).toMatch(/Done\s+1/)
  await frame(120, 20, ["b", "l", "l", "l", ">"], made)
  expect(made.store.find("50")!.status).toBe("done")
  made = allDone()
  await frame(120, 20, ["b", "l", "l", "l", "<"], made)
  expect(made.store.find("50")!.status).toBe("review")
  // A Done parent its open sub-issue shows in Todo: the keys say it can't reopen.
  made = filled()
  made.store.relabel("2", { status: "backlog" }) // Todo: DEV-60 alone
  made.store.put(old("60", "Done parent", { project: "screen", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("61", "Open kid", { parent: "60", status: "todo" }))
  for (const k of [">", "<"]) {
    const f = await frame(120, 20, ["b", k], made)
    console.log(f)
    expect(f).toContain("DEV-60 is done and can't reopen")
    expect(made.store.find("60")!.status).toBe("done")
  }
})

test("a thread names no parent for an issue whose parent label loops (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("110", "Loop one", { project: "screen", status: "todo", parent: "111" }))
  made.store.put(old("111", "Loop two", { project: "screen", status: "todo", parent: "110" }))
  const f = await frame(120, 20, ["/", "1", "1", "0", "return", "return"], made)
  console.log(f)
  expect(f).toContain("Todo · screen") // its thread is open
  expect(f).not.toContain("Part of")
})

test("a sub-issue's thread says the column its parent is shown in (DEV-10063)", async () => {
  const made = filled()
  made.store.put(old("50", "Parent", { project: "screen", status: "todo" }))
  made.store.put(old("51", "Kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  made.store.put(old("52", "Other kid", { parent: "50", status: "done" }, { task: { state: "completed" } }))
  const f = await frame(120, 20, ["/", "5", "1", "return", "return"], made)
  console.log(f)
  expect(f).toMatch(/Part of\s+DEV-50\s+Parent · Done/)
})

test("two issues that name each other as parent are both cards, in both the board and the search (DEV-10063)", async () => {
  const loop = () => {
    const made = filled()
    made.store.put(old("110", "Loop one", { project: "screen", status: "todo", parent: "111" }))
    made.store.put(old("111", "Loop two", { project: "screen", status: "todo", parent: "110" }))
    return made
  }
  const f = await frame(120, 20, ["b"], loop())
  console.log(f)
  expect(f).toContain("Loop one")
  expect(f).toContain("Loop two")
  expect(f).toMatch(/Todo\s+3/)
  const found = await frame(120, 20, ["b", "/", "l", "o", "o", "p", "return"], loop())
  console.log(found)
  expect(found).toContain("Loop one")
  expect(found).toContain("Loop two")
})

test("home: a sub-issue that waits for Jacob or has an agent at work marks its parent's project (DEV-10063)", async () => {
  // Only the sub-issue has anything to say; it has no project label of its own (made with C).
  const quiet = () => {
    const store = new FakeStore([project("1", "screen", {}, { text: "Board screen\nThe TUI" }), old("2", "Write the README", { project: "screen", status: "todo" })], { nextId: 8 })
    const watcher = new Watcher(store)
    return { store, watcher, actions: new Actions(store, watcher) }
  }
  const working = await frame(120, 16, [], workingKid(undefined, quiet()))
  console.log(working)
  expect(working).toMatch(/Board screen\s+0\/2\s+⠋ 1/)
  const you = await frame(120, 16, [], workingKid({ status: "review", review: "you" }, quiet()))
  console.log(you)
  expect(you).toMatch(/DEV-51 Kid at work/)
  expect(you).toMatch(/Board screen\s+0\/2\s+● 1 you/)
})

test("zo opens a parent in place: its sub-issues under it, each with its own column's icon; zc closes it", async () => {
  const opened = await frame(120, 24, [...ON_PARENT, "z", "o"], withSubs())
  console.log(opened)
  expect(opened).toMatch(/▾ Sub-issues and folds/)
  expect(opened).toMatch(/✓ DEV-11/)
  expect(opened).toMatch(/◐ DEV-12\s+⠋? ?◇ claude|◐ DEV-12/)
  expect(opened).toMatch(/○ DEV-13/)
  expect(opened).not.toContain("DEV-14")
  expect(opened).toMatch(/In Progress\s+2/) // the column's own cards, not its open folds
  // zc on a sub-issue closes its parent's fold and puts the selection back on the parent.
  const closed = await frame(120, 24, [...ON_PARENT, "z", "o", "j", "j", "z", "c", "j"], withSubs())
  console.log(closed)
  expect(closed).toMatch(/▸ Sub-issues and folds/)
  expect(closed).not.toContain("DEV-12")
  // za toggles; zR opens every parent and zM closes them all.
  expect(await frame(120, 24, [...ON_PARENT, "z", "a", "z", "a"], withSubs())).not.toContain("DEV-12")
  const all = await frame(120, 24, ["b", "z", "R"], withSubs())
  expect(all).toContain("DEV-12")
  expect(await frame(120, 24, ["b", "z", "R", "z", "M"], withSubs())).not.toContain("DEV-12")
})

test("zo on an issue with no sub-issues says so; z keys don't approve or review", async () => {
  const f = await frame(120, 20, ["b", "z", "o"], withSubs())
  expect(f).toContain("DEV-2 has no sub-issues · C makes one")
})

test("folds work in the narrow list too", async () => {
  const f = await frame(60, 24, ["b", "j", "j", "j", "z", "o"], withSubs()) // one list: DEV-2, DEV-31, DEV-3, DEV-10
  console.log(f)
  expect(f).toMatch(/◐ In Progress 2/)
  expect(f).toMatch(/▾ Sub-issues and folds/)
  expect(f).toMatch(/◐ DEV-12/)
})

test("a parent's thread lists its sub-issues, a sub-issue's names its parent; enter opens one", async () => {
  const parent = await frame(100, 20, [...ON_PARENT, "return"], withSubs())
  console.log(parent)
  expect(parent).toMatch(/Sub-issues\s+DEV-11\s+Parent label · Done/)
  expect(parent).toMatch(/DEV-13\s+Count the children · Todo/)
  expect(parent).not.toContain("DEV-14")
  const child = await frame(100, 20, [...ON_PARENT, "return", "r", "r", "return"], withSubs())
  console.log(child)
  expect(child).toContain("DEV-12  Fold keys")
  expect(child).toMatch(/Part of\s+DEV-10\s+Sub-issues and folds · In Progress/)
  expect(child).toContain("In Progress · screen") // its project is its parent's
})

test("C makes a sub-issue: in its parent's team, labelled parent=, shown under its opened parent", async () => {
  const made = withSubs()
  const f = await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  console.log(f)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "10" } }]) // DEV-10 names no repo
  expect(f).toMatch(/▾ Sub-issues and folds/)
  expect(f).toMatch(/○ DEV-8/)
  expect(f).toContain("DEV-8 is a sub-issue of DEV-10")
  // A backlog parent's sub-issue waits in the backlog with it; a done one takes none.
  await frame(120, 30, ["b", "]", "C", "N", "e", "w", "return"], made)
  expect(asked(made)[1]).toEqual({ text: "New", labels: { parent: "6", status: "backlog" } })
  const done = await frame(120, 30, ["b", "l", "l", "l", "C"], made)
  expect(done).toContain("DEV-5 is done: more work is a follow-up issue, not a sub-issue")
})

test("C copies the parent's repo, so the sub-issue's agent works where the parent's branch is", async () => {
  const made = withSubs({ "10": { repo: "lab" } })
  await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "10", repo: "lab" } }])
})

test("C on a Home Needs-you row makes a sub-issue of its issue", async () => {
  const made = withSubs()
  const f = await frame(120, 30, ["C"], made)
  expect(f).toContain("New sub-issue of DEV-3 Message field keeps history")
  await frame(120, 30, ["C", "N", "e", "w", "return"], made)
  expect(asked(made)).toEqual([{ text: "New", labels: { status: "todo", parent: "3" } }])
})

// ---- the issue keys on a Home Needs-you row (DEV-1249). Home's rows: DEV-3, DEV-4 (in review), then
// the project.

/** The App over `made`, with what it would do recorded instead of done. */
async function acting(made = filled(), width = 100, height = 24) {
  const did: string[] = []
  made.actions.approve = async (i) => did.push(`approve ${i.key}`) > 0
  made.actions.assign = async (i, profile) => (did.push(`assign ${profile} ${i.key}`), `starting ${profile} on ${i.key}`)
  made.actions.review = async (i) => (did.push(`review ${i.key}`), true)
  made.actions.openDiff = async (i) => void did.push(`diff ${i.key}`)
  made.store.setNeeds = async (id, needs) => (did.push(`needs ${id}: ${needs}`), null)
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width, height })
  const settle = async () => {
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await s.renderOnce()
    return s.captureCharFrame()
  }
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      await act(async () => {
        if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50)) // a lone escape is told from a sequence after a wait
        } else if (k === "return") s.mockInput.pressEnter()
        else if (k === "tab") s.mockInput.pressTab()
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    return settle()
  }
  /** Changes a message's labels as the live feed would. */
  const relabel = async (id: string, labels: Labels) => {
    await act(async () => made.store.relabel(id, labels))
    return settle()
  }
  return { did, press, relabel, end: () => s.renderer.destroy() }
}

test("a on a Home review row approves it; on one not in review it says so", async () => {
  const s = await acting()
  expect(await s.press("a")).toContain("› DEV-3 isn't in review")
  expect(s.did).toEqual([])
  expect(await s.press("j", "a")).toContain("› approved DEV-4: merging")
  expect(s.did).toEqual(["approve DEV-4"])
  await s.press("j", "a") // the project's row has no issue
  expect(s.did).toEqual(["approve DEV-4"])
  s.end()
})

test("a on a Home review row that still waits on others asks first", async () => {
  const made = filled()
  made.store.retask("4", { state: "waiting", needs: ["3"] })
  const s = await acting(made)
  expect(await s.press("j", "a")).toContain("? DEV-4 still waits on DEV-3")
  expect(s.did).toEqual([])
  expect(await s.press("y")).toContain("› approved DEV-4: merging")
  s.end()
})

test("A on a Home row picks an agent for that row's issue, not the board's selection", async () => {
  const s = await acting(stuck({ stuck: "gone" }, null))
  const picker = await s.press("j", "A") // under DEV-4, the older row; the board's selection is DEV-2
  console.log(picker)
  expect(picker).toContain("Assign to which agent?")
  expect(await s.press("return")).toContain("› starting claude on DEV-3")
  expect(s.did).toEqual(["assign claude DEV-3"])
  s.end()
})

test("A on an issue naming a repo the config hasn't says it won't start, and why (DEV-9967)", async () => {
  const s = await acting(stuck({ stuck: "gone", repo: "nope" }, null), 120)
  await s.press("j", "A")
  expect(await s.press("return")).toContain(" ✕ DEV-3 won't start: the config has no repo `nope`: it names none")
  expect(s.did).toEqual(["assign claude DEV-3"])
  s.end()
})

test("R, a and gd on an issue naming a repo the config hasn't say why, and nothing is asked of the runner (DEV-9967)", async () => {
  const made = filled()
  made.store.relabel("4", { repo: "nope" })
  const s = await acting(made, 120)
  const why = "the config has no repo `nope`: it names none"
  expect(await s.press("j", "R")).toContain(`✕ DEV-4 can't be reviewed: ${why}`)
  expect(await s.press("a")).toContain(`✕ DEV-4 can't merge: ${why}`)
  expect(await s.press("g", "d")).toContain(`✕ DEV-4 can't show a diff: ${why}`)
  expect(s.did).toEqual([])
  s.end()
})

test("B and R on a Home row: its blockers, its review", async () => {
  const s = await acting()
  await s.press("j", "R")
  expect(s.did).toEqual(["review DEV-4"])
  const picker = await s.press("B")
  console.log(picker)
  expect(picker).toContain("What DEV-4 waits on")
  await s.press("3", "return")
  expect(s.did).toEqual(["review DEV-4", "needs 4: 3"])
  s.end()
})

test("the Home keys work after gh from a split's thread pane", async () => {
  const s = await acting()
  const home = await s.press("b", "s", "tab", "g", "h", "j", "a")
  expect(home).toContain("Needs you")
  expect(s.did).toEqual(["approve DEV-4"])
  s.end()
})

test("Home's selection stays on its issue when a row above it goes; an approved row's place goes to the next", async () => {
  const s = await acting()
  await s.press("j") // DEV-4
  expect(await s.relabel("3", { waiting: "" })).toMatch(/▌● DEV-4/)
  await s.press("a")
  expect(s.did).toEqual(["approve DEV-4"])
  expect(await s.relabel("4", { merge: "true" })).toMatch(/▌Board screen/)
  s.end()
})

// DEV-1253: the board's numbers passed 999, then 9999. DEV-10221 waits on DEV-1103; DEV-10219 is in
// Jacob's review, approved by claude.
function longKeys() {
  const store = new FakeStore([
    project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
    old("1103", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
    old("10219", "Add a sq function", { project: "screen", status: "review", review: "you" }),
    old("10221", "Document sq in the README", { project: "screen", status: "todo" }, { task: { needs: ["1103"] } }),
    message("40", "10219", "sq squares a number", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
    message("41", "10219", "**Approved** (review 1)", { author: "claude", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
  ])
  store.open("1103")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("home's keys keep a space before the title at four and five digits, and the titles line up (DEV-1253)", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 24, [], longKeys())
    console.log(f)
    expect(f).toMatch(/● DEV-1103  Message/)
    expect(f).toMatch(/● DEV-10219 Add a sq/)
    // A review's summary starts under its title.
    const lines = f.split("\n")
    expect(lines.find((l) => l.includes("sq squares"))!.indexOf("sq squares")).toBe(lines.find((l) => l.includes("DEV-10219"))!.indexOf("Add a sq"))
  }
})

test("a card's key keeps a space before its mark (DEV-1253)", async () => {
  const f = await frame(80, 24, ["b"], longKeys())
  console.log(f)
  expect(f).toMatch(/DEV-1103 ● you/)
  expect(f).toMatch(/DEV-10219 ● you\s*$/m)
  expect(f).toMatch(/DEV-10221 ⊘ 1103/)
})

test("the grouped list, the relation lines and the blocker picker keep a space after a long key (DEV-1253)", async () => {
  const list = await frame(60, 24, ["b"], longKeys())
  console.log(list)
  expect(list).toMatch(/DEV-1103  Message/)
  expect(list).toMatch(/DEV-10221 Document/)
  const thread = await frame(80, 24, ["b", "l", "return"], longKeys())
  console.log(thread)
  expect(thread).toMatch(/Blocks\s+DEV-10221 Document sq in the README · Todo/)
  const picker = await frame(80, 24, ["b", "return", "B"], longKeys())
  console.log(picker)
  expect(picker).toMatch(/⊘ DEV-1103  Message/)
  expect(picker).toMatch(/DEV-10219 Add a sq/)
})

// ---- DEV-2384: Home longer than the screen

/** A board with `reviews` issues in Jacob's review, then `turns` waiting on him, then projects of one
 *  open issue each. Oldest first, so Home lists them R0, R1, … T0, T1, … */
function busy(reviews: number, turns: number, projects: number) {
  let n = 0
  const o = (text: string) => ({ text, createdAt: ago(24 * HOUR - n++ * 60e3) })
  const each = (count: number) => Array.from({ length: count }, (_, k) => k)
  const store = new FakeStore([
    ...each(reviews).map((k) => task(`${100 + k}`, { status: "review", review: "you" }, o(`Review R${k}.`))),
    ...each(turns).map((k) => task(`${200 + k}`, { status: "progress", waiting: "you" }, o(`Turn T${k}.`))),
    ...each(projects).flatMap((k) => [project(`${300 + k}`, `p${k}`, {}, o(`Project P${k}.\nAbout A${k}.`)), task(`${400 + k}`, { status: "todo", project: `p${k}` }, o(`Work ${k}`))]),
  ])
  store.open(...each(reviews).map((k) => `${100 + k}`)) // read already, with no summary
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

/** What a Home frame shows: its rows by name, the selected one, and how many it says are hidden. */
function homeRows(f: string) {
  const lines = f.split("\n")
  const name = (l: string) => l.match(/\b([RTP]\d+)\./)?.[1]
  const more = (arrow: string) => Number(f.match(new RegExp(`${arrow} (\\d+) more`))?.[1] ?? 0)
  return { shown: lines.map(name).filter(Boolean) as string[], on: lines.filter((l) => l.includes("▌")).map(name).find(Boolean), up: more("↑"), down: more("↓"), lines }
}

test("Home longer than the screen scrolls with the selection and says how many rows are out of sight (DEV-2384)", async () => {
  const all = [...Array.from({ length: 8 }, (_, k) => `R${k}`), ...Array.from({ length: 12 }, (_, k) => `T${k}`), "P0", "P1", "P2"]
  for (const [w, h] of [[80, 24], [120, 30], [60, 13]] as const) {
    for (let k = 0; k < all.length; k++) {
      const f = await frame(w, h, Array(k).fill("j"), busy(8, 12, 3))
      if (w === 80 && [0, 12, all.length - 1].includes(k)) console.log(f)
      const r = homeRows(f)
      expect(r.on).toBe(all[k]!)
      // The rows shown are a run of the list with none missing, and the counts are the rest of it.
      expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
      // Each review has its summary line, each project its about line, and the last line is whole.
      expect(r.lines.filter((l) => l.includes("(no summary")).length).toBe(r.shown.filter((x) => x[0] === "R").length)
      expect(r.lines.filter((l) => /About A\d/.test(l)).length).toBe(r.shown.filter((x) => x[0] === "P").length)
      expect(f).toContain(" j/k move · enter open")
      // The heading over the first row is that row's.
      expect(r.lines[2]).toContain(r.shown[0]![0] === "P" ? "Projects" : "Needs you")
    }
  }
}, 30000) // 69 renders: past bun's 5 s default on a loaded machine (DEV-10671)

test("a Home that fits has no more lines, down to the last line of the screen (DEV-2384)", async () => {
  // 2 reviews (4 lines), 3 turns, the Projects heading (2) and 2 projects (4) under 2 lines of heading.
  const r = homeRows(await frame(80, 17, [], busy(2, 3, 2)))
  expect(r.shown).toEqual(["R0", "R1", "T0", "T1", "T2", "P0", "P1"])
  expect([r.up, r.down]).toEqual([0, 0])
  expect(homeRows(await frame(80, 16, [], busy(2, 3, 2))).down).toBe(1)
})

test("what C, A and B open on a full Home leaves the selected row and the count in sight above it (DEV-2384)", async () => {
  for (const [key, opens] of [["C", "New sub-issue of DEV-207"], ["A", "Assign to which agent?"], ["B", "What DEV-207 waits on"]] as const) {
    const all = [...Array.from({ length: 8 }, (_, k) => `R${k}`), ...Array.from({ length: 12 }, (_, k) => `T${k}`), "P0", "P1", "P2"]
    const f = await frame(80, 24, [...Array(15).fill("j"), key], busy(8, 12, 3))
    console.log(f)
    const [home] = f.split(opens) as [string]
    expect(f).toContain(opens)
    const r = homeRows(home)
    expect(r.on).toBe("T7")
    expect(r.down).toBeGreaterThan(0)
    expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
  }
})

test("Home scrolled to start on the Projects heading fills the lines it frees before ↓ n more (DEV-10630)", async () => {
  // Two turns, then projects of two lines each: scrolled down to them, the window can start on the
  // heading, which the top line says already, and the two lines it took go to the next project.
  const all = ["T0", "T1", ...Array.from({ length: 8 }, (_, k) => `P${k}`)]
  let starts = 0
  for (const h of [12, 13, 14, 15, 16, 17]) {
    for (let k = 2; k < all.length; k++) {
      const f = await frame(80, h, Array(k).fill("j"), busy(0, 2, 8))
      const r = homeRows(f)
      expect(r.on).toBe(all[k]!)
      expect(r.shown).toEqual(all.slice(r.up, all.length - r.down))
      const down = r.lines.findIndex((l) => l.includes("↓"))
      if (r.up === 2 && r.down) {
        starts++
        if (starts === 1) console.log(f)
      }
      // Home ends on ↓, so what it leaves unused is blank under it, over the keys line. A project is
      // two lines: with one still out of sight, at most one line is left (and the gap over the keys).
      const keys = r.lines.findIndex((l) => l.includes("j/k move"))
      if (down >= 0) expect(keys - down - 1).toBeLessThanOrEqual(1)
    }
  }
  expect(starts).toBeGreaterThan(0) // the case this is about came up
}, 30000) // 48 renders, as above

test("Home's selection stays on a row when rows go away (DEV-2384)", async () => {
  const made = busy(0, 3, 1)
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 80, height: 14 })
  await act(async () => void s.mockInput.pressKey("G"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  // Two are answered elsewhere: the list is one row and the project.
  await act(async () => {
    for (const id of ["201", "202"]) made.store.relabel(id, { waiting: undefined })
  })
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  await act(async () => void s.mockInput.pressKey("k"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("T0")
  s.renderer.destroy()
})

// DEV-10120: a Done issue's resurrected agent answered; DEV-8's clear-up was refused.
const ANSWERED = { waiting: "you", "waiting.at": "2026-12-14T10:00:00Z" }
function answeredDone() {
  const made = filled()
  made.store.put(
    old("7", "Add a .gitignore", { project: "screen", status: "done", agent: "claude", back: "yes", ...ANSWERED }),
    old("8", "Combining marks", { project: "screen", status: "done", agent: "claude", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T11:00:00Z" }),
    message("70", "7", "One line in .gitignore.", { author: "claude" }, { createdAt: ago(HOUR) }),
  )
  made.store.open("8")
  return made
}

test("a Done issue's answer says answered, and one not cleared up says why; opening the answer takes its row away", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 18, [], answeredDone())
    console.log(f)
    expect(f).toMatch(/DEV-7\s+Add a .gitignore\s+answered/)
    expect(f).toMatch(/DEV-8\s+Combining marks\s+worktree has uncommitted/)
  }
  const made = answeredDone()
  const thread = await frame(100, 18, ["return"], made)
  expect(thread).toContain("One line in .gitignore.")
  expect(made.store.labelled).toEqual([{ id: "7", set: { "seen.at": expect.any(String) }, unset: ["waiting", "waiting.at"] }])
  const home = await frame(100, 18, ["return", "escape"], made)
  expect(home).not.toContain("DEV-7")
  expect(home).toContain("DEV-8")
})

// DEV-12691: a draft PR and one closed without merging are his, on old issues: the rows say so in
// full and are as old as the PR's move (pr.at), not the issue.
test("a draft or closed PR's row says so in full, as old as its PR's move", async () => {
  const made = filled()
  const PR = { project: "screen", status: "review", review: "pr", agent: "claude" }
  made.store.put(
    old("7", "Retry the fetch", { ...PR, pr: "14", "pr.state": "draft", "pr.at": ago(120e3) }, { createdAt: ago(12 * 24 * HOUR) }),
    old("8", "Parse dates", { ...PR, pr: "15", "pr.state": "closed", "pr.at": ago(300e3) }, { createdAt: ago(12 * 24 * HOUR) }),
  )
  for (const width of [80, 120]) {
    const f = await frame(width, 18, [], made)
    expect(f).toMatch(/DEV-7\s+Retry the fetch\s+● draft PR #14: mark it ready\s+2m/)
    expect(f).toMatch(/DEV-8\s+Parse dates\s+● PR #15 closed without merging\s+5m/)
    // Oldest first: DEV-3's reply has waited an hour, longer than either.
    const lines = f.split("\n")
    const row = (key: string) => lines.findIndex((l) => l.includes(key))
    expect(row("DEV-3")).toBeLessThan(row("DEV-8"))
    expect(row("DEV-8")).toBeLessThan(row("DEV-7"))
  }
})

test("an answer that comes while its thread is open is seen at the next key, not before", async () => {
  const made = answeredDone()
  made.store.relabel("7", { waiting: undefined, "waiting.at": undefined, "turn.at": new Date().toISOString() })
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 18 })
  const press = (k: string) => act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
  for (const k of ["b", "l", "l", "l", "j", "return"]) (await press(k), await s.renderOnce())
  expect(s.captureCharFrame()).toContain("One line in .gitignore.")
  await act(async () => made.store.relabel("7", { ...ANSWERED, "turn.at": undefined }))
  await s.renderOnce()
  expect(s.captureCharFrame()).toContain("claude answered")
  expect(made.store.labelled).toEqual([])
  await press("j")
  expect(made.store.labelled.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("an answer that comes while help covers its thread is seen once help closes, not at a key that scrolls it", async () => {
  const made = answeredDone()
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 18 })
  const press = async (k: string) => {
    await act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  await press("return") // the answer there now is read
  await press("?")
  made.store.board.writes.length = 0
  await act(async () => made.store.relabel("7", ANSWERED)) // it answered again
  await press("j")
  expect(made.store.labelled).toEqual([])
  await press("q")
  expect(made.store.labelled.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("the thread and the card of a Done issue that isn't cleared up say so", async () => {
  const f = await frame(80, 18, ["j", "return"], answeredDone())
  console.log(f)
  expect(f).toContain("not cleared up: its worktree has uncommitted changes")
  expect(await frame(120, 18, ["b"], answeredDone())).toContain("⚠ not cleared up")
})

// ---- DEV-10158: a mark that always fits and always reads

// One issue per kind of mark, with four-digit keys, one issue of another team's (OPS-1201) that
// DEV-1101 waits on, and a parent (DEV-1117) whose sub-issues have the longest short forms: with
// four- and five-digit keys (most of the real board's), and one level deeper.
const OPS = { channel: "ops", key: "OPS", name: "Ops" }
const twoTeams: Config = { ...config, teams: [...config.teams, OPS] }
function everyMark(msg = "Do you want to allow this very long command to run in this folder?") {
  const at = ago(5 * 60e3)
  const ids = ["1099", "1100", "1101", "1103", "1107", "1109", "1115", "1116", "1105", "1111", "1112", "1113", "1114", "1404", "1201", "1117", "1118", "1119", "1120", "11180", "11200", "1123", "1121", "1122", "12011", "12172", "21122"]
  const store = new FakeStore(
    [
      project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
      old("1099", "Blocked by two", { project: "screen", status: "todo" }, { task: { needs: ["1100", "1103"] } }),
      old("1100", "Blocked by one", { project: "screen", status: "todo" }, { task: { needs: ["1103"] } }),
      old("1101", "Blocked by ops", { project: "screen", status: "todo" }, { task: { needs: ["1201"] } }),
      old("1201", "Open the port", { status: "todo" }, { channel: "ops" }),
      old("1103", "Stuck at a prompt", { project: "screen", status: "progress", agent: "claude", stuck: "blocked", "stuck.at": at, "stuck.msg": msg }),
      old("1107", "No hand-off yet", { project: "screen", status: "progress", agent: "claude", stuck: "stopped", "stuck.at": at }),
      old("1109", "Its tab closed", { project: "screen", status: "progress", agent: "claude", "rex.block": "block:closed" }),
      old("1115", "Its tab is gone", { project: "screen", status: "progress", agent: "claude", stuck: "gone", "stuck.at": at }),
      old("1116", "Works too long", { project: "screen", status: "progress", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("1105", "Waits for your review", { project: "screen", status: "review", review: "you", waiting: "you" }),
      old("1111", "Merging now", { project: "screen", status: "review", review: "you", merge: "true" }),
      old("1112", "Reviewer has it", { project: "screen", status: "review", review: "agent" }),
      old("1113", "Waits to land", { project: "screen", status: "review", review: "handoff" }),
      old("1114", "Reviewer asks", { project: "screen", status: "review", review: "agent", "review.block": "block:rev", "review.at": at }),
      // A parent whose sub-issues carry the longest short forms: unfolded, each loses its indent and
      // status icon's cells (DEV-11729).
      old("1117", "Parent of three", { project: "screen", status: "progress" }),
      old("1118", "Sub blocked by ops", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["1201"] } }),
      old("1119", "Sub works long", { project: "screen", status: "progress", parent: "1117", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("1120", "Sub reviewer asks", { project: "screen", status: "review", parent: "1117", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("11180", "Five-digit blocked", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["1201"] } }),
      old("11200", "Five-digit reviewer", { project: "screen", status: "review", parent: "1117", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1123", "Middle step", { project: "screen", status: "progress", parent: "1117" }),
      old("1121", "Deeper works long", { project: "screen", status: "progress", parent: "1123", agent: "claude", stuck: "working", "stuck.at": at, "turn.at": ago(75 * 60e3) }),
      old("12011", "Open the other port", { status: "backlog" }, { channel: "ops" }), // off the Board tab: its key would widen a column
      old("12172", "Five-digit ops blocked", { project: "screen", status: "todo", parent: "1117" }, { task: { needs: ["12011"] } }),
      old("21122", "Deeper five-digit", { project: "screen", status: "review", parent: "1123", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1122", "Deeper reviewer", { project: "screen", status: "review", parent: "1123", review: "agent", "review.block": "block:rev", "review.at": at }),
      old("1404", "Left something behind", { project: "screen", status: "done", agent: "claude", leftover: "its worktree has uncommitted changes", "leftover.at": at }, { task: { state: "completed" } }),
      message("40", "1105", "Done", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
      message("41", "1105", "**Approved** (review 1)", { author: "pi", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
    ],
    { teams: twoTeams.teams },
  )
  store.open(...ids)
  const watcher = new Watcher(store)
  watcher.see([{ block_id: "block:rev", session_id: "s", agent: "claude", state: "blocked", msg }]) // the reviewer's pane, at a prompt
  return { store, watcher, actions: new Actions(store, watcher) }
}

test("at 80 columns every card's mark reads whole: its short form, one mark, the key's prefix cut before the mark (DEV-10158)", async () => {
  const f = await frame(80, 40, ["b"], everyMark(), twoTeams)
  console.log(f)
  expect(f).toMatch(/DEV-1099 ⊘ 2/)
  expect(f).toMatch(/DEV-1100 ⊘ 1103/)
  expect(f).toMatch(/ 1101 ⊘ OPS-1201/) // another team's key keeps its prefix, not ⊘ 1201 (DEV-11345)
  expect(f).toMatch(/ 1116 ⚠ working/) // the word, not a bare 75m (DEV-11345)
  expect(f).toMatch(/DEV-1115 ✕ gone/)
  expect(f).toMatch(/ 1114 ⚠ reviewer/)
  expect(f).toMatch(/DEV-1103 ⚠ prompt/)
  expect(f).toMatch(/DEV-1107 ⚠ idle/)
  expect(f).toMatch(/ 1109 ✕ stopped/) // no room for DEV-1109 and the mark: the prefix goes
  expect(f).toMatch(/DEV-1105 ● you\s/) // the reviewer's verdict is on Home and in the thread
  expect(f).toMatch(/DEV-1111 . merge\b/)
  expect(f).toMatch(/DEV-1112 ◇ review\b/)
  expect(f).toMatch(/DEV-1113 ◌ merge\b/)
  expect(f).toMatch(/ 1404 ⚠ cleanup/)
  // Titles may be cut, but no second line is.
  const lines = f.split("\n")
  for (const [k, l] of lines.entries()) if (/\d{4} /.test(l)) expect(l, lines[k - 1]).not.toContain("…")
  // An unfolded sub-issue's card is narrower by its indent and status icon: the icon goes before
  // its mark is cut, then the column hangs its sub-issues one cell a level, not two (DEV-11729).
  const subs = await frame(80, 60, ["b", "z", "R"], everyMark(), twoTeams)
  console.log(subs)
  expect(subs).toMatch(/ 1118 ⊘ OPS-1201/)
  expect(subs).toMatch(/ 1119 ⚠ working/)
  expect(subs).toMatch(/ 1120 ⚠ reviewer/)
  expect(subs).toMatch(/ 11180 ⊘ OPS-1201/)
  expect(subs).toMatch(/ 11200 ⚠ reviewer/)
  expect(subs).toMatch(/ 1121 ⚠ working/) // a sub-issue's sub-issue
  expect(subs).toMatch(/ 1122 ⚠ reviewer/)
  // Past that, the mark is its sign alone, whole: never ⊘ OPS-120… (DEV-11729 review).
  expect(subs).toMatch(/ 12172 ⊘ +\n/) // ⊘ OPS-12011 needs 17 cells: a sub-issue has 16
  expect(subs).toMatch(/ 21122 ⚠ +\n/)
  const at = (title: string) => subs.split("\n").find((l) => l.includes(title))!.search(/\S/)
  expect(at("Sub blocked")).toBe(at("Parent of") + 1) // one cell a level
  expect(at("Deeper works")).toBe(at("Parent of") + 2)
  // With room, two cells a level and the icons stay.
  const roomy = await frame(120, 60, ["b", "z", "R"], everyMark(), twoTeams)
  const atR = (title: string) => roomy.split("\n").find((l) => l.includes(title))!.search(/\S/)
  expect(atR("Sub blocked")).toBe(atR("Parent of") + 2)
  expect(atR("Deeper works")).toBe(atR("Parent of") + 4)
  expect(roomy).toMatch(/○ DEV-11180 ⊘ OPS-1201/)
  expect(roomy).toMatch(/○ DEV-12172 ⊘ OPS-12011/)
  expect(roomy).toMatch(/◑ DEV-21122 ⚠ reviewer/)
  expect(roomy).toMatch(/◑ DEV-1122 +⚠ reviewer/) // padded to the column's widest key
  const subLines = subs.split("\n")
  for (const [k, l] of subLines.entries()) if (/\d{4} /.test(l)) expect(l, subLines[k - 1]).not.toContain("…")
  // With room, a card says it all.
  const wide = await frame(200, 40, ["b"], everyMark("trust this folder"), twoTeams)
  console.log(wide)
  expect(wide).toMatch(/DEV-1100 ⊘ DEV-1103/)
  expect(wide).toMatch(/DEV-1101 ⊘ OPS-1201/)
  expect(wide).toMatch(/DEV-1116 ⚠ working 75m/)
  expect(wide).toMatch(/DEV-1115 ✕ tab gone/)
  expect(wide).toMatch(/DEV-1114 ⚠ reviewer: trust this folder/)
  expect(wide).toMatch(/DEV-1103 ⚠ trust this folder/)
  expect(wide).toMatch(/DEV-1105 ● you\s/)
  expect(wide).toMatch(/DEV-1113 ◌ to merge/)
  expect(wide).toMatch(/DEV-1404 ⚠ not cleared up/)
})

test("in the narrow list a long mark keeps to its share: the key and the title keep theirs (DEV-10158)", async () => {
  const f = await frame(60, 20, ["b"], everyMark(), twoTeams)
  console.log(f)
  const row = f.split("\n").find((l) => l.includes("Stuck at a prompt"))!
  expect(row).toMatch(/^\s+DEV-1103 Stuck at a prompt\s+⚠ prompt\s*$/)
  for (const l of f.split("\n")) expect(Bun.stringWidth(l.trimEnd())).toBeLessThanOrEqual(60)
})

// ---- DEV-10160: nits from driving the screen at 80×24 and at 40–120 columns

/** `frame` with typed text ({ type }) among the keys, and the App's other props (openUrl). */
async function typed(width: number, height: number, steps: (string | { type: string })[], made = filled(), props: { openUrl?: (url: string) => boolean } = {}) {
  const { store, watcher, actions } = made
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} {...props} />, { width, height })
  for (const k of steps) {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else if (k === "settle") await new Promise((r) => setTimeout(r, 30)) // the board answers in the background
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

test("the split needs 12 rows of body: below, s says so and the board stays whole; the thread's rule names its issue", async () => {
  const small = await frame(80, 12, ["b", "l", "s"])
  console.log(small)
  expect(small).toContain("✕ the split needs 12 rows for the board and the thread; this view has 9")
  expect(small).toContain("◐ In Progress")
  expect(small).not.toContain("Message claude…")
  const split = await frame(80, 16, ["b", "l", "s"])
  console.log(split)
  expect(split).toMatch(/─ DEV-3 {2}Message field keeps history ─+/)
  expect(split).toContain("◐ In Progress")
  expect(split).toMatch(/\n h\/j\/k\/l move · enter open/) // the hint line is its own
})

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

test("a Done card has no agent mark, and < > on it say why it doesn't move, on two lines when long", async () => {
  const made = filled()
  made.store.relabel("5", { agent: "haiku" })
  const board = await frame(120, 16, ["b"], made)
  expect(board).toMatch(/DEV-5 +\n/)
  expect(board).not.toContain("◇ haiku")
  const f = await frame(60, 20, ["b", "j", "j", "j", ">"], made)
  console.log(f)
  const end = f.trimEnd().split("\n").slice(-2)
  expect(end[0]).toMatch(/^ ✕ DEV-5 is done and can't reopen: write in its thread, or/)
  expect(end[1]).toMatch(/^ make a follow-up issue/)
})

test("Home at 40 columns keeps the titles and drops the state text", async () => {
  const f = await frame(40, 16)
  console.log(f)
  expect(f).toMatch(/DEV-3 Message field/)
  expect(f).toMatch(/DEV-4 Empty states/)
  expect(f).not.toContain("your turn")
})

test("r's highlight shows its own keys on the bottom line", async () => {
  const made = filled()
  made.store.relabel("4", { parent: "2" })
  const f = await frame(100, 20, ["j", "return", "r"], made)
  expect(f).toContain("r next · enter opens it · esc lets go")
})

test("/move todo on a Done issue says why it stays; /changes outside his review isn't posted, and isn't offered", async () => {
  const done = await typed(100, 20, ["b", "l", "l", "l", "return", "i", { type: "/move todo" }, "return", "settle"])
  console.log(done)
  expect(done).toContain("✕ DEV-5 is done, and a done issue can't reopen: make a follow-up issue")
  expect(done).not.toContain("→ Todo")
  const made = filled()
  const changes = await typed(100, 20, ["return", "i", { type: "/changes do it again" }, "return", "settle"], made)
  console.log(changes)
  expect(changes).toContain("✕ /changes: DEV-3 isn't in your review, so there are no changes to ask for")
  expect(made.store.posted).toEqual([])
  const menu = await typed(100, 20, ["return", "i", { type: "/" }])
  expect(menu).toContain("/move <status>")
  expect(menu).not.toContain("/changes")
})

test("a draft in the split's thread survives the terminal getting too short for both panes, and back", async () => {
  const { store, watcher, actions } = filled()
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} />, { width: 80, height: 20 })
  const step = async (f: () => unknown) => {
    await act(async () => void (await f()))
    await s.renderOnce()
  }
  for (const k of ["b", "l", "s", "tab", "i"]) await step(() => (k === "tab" ? s.mockInput.pressTab() : s.mockInput.pressKey(k)))
  await step(() => s.mockInput.typeText("my long draft"))
  await step(() => s.resize(80, 14))
  const small = s.captureCharFrame()
  console.log(small)
  expect(small).toContain("my long draft") // the thread has the keys, so it has the body
  await step(() => s.resize(80, 20))
  const back = s.captureCharFrame()
  s.renderer.destroy()
  expect(back).toContain("my long draft")
  expect(back).toContain("◐ In Progress")
})

test("the split counts the rows its body has: in a project, with search or the filter picker open, the board keeps its heads", async () => {
  // At 80×16 a project's head leaves 10 rows: too few, so s says so.
  expect(await frame(80, 16, ["j", "j", "return", "l", "s"])).toContain("✕ the split needs 12 rows for the board and the thread; this view has 10")
  for (const keys of [["/"], ["f"], []]) {
    const f = await frame(80, 20, ["j", "j", "return", "l", "s", ...keys])
    console.log(f)
    // Either both panes whole, or the board alone with the rule saying where the thread is.
    expect(f).toMatch(/○ Todo.*◐ In Progress.*◑ In Review.*✓ Done/)
    expect(f).toContain("─ DEV-3  Message field keeps history")
    if (!f.includes("tab shows its thread")) expect(f).toMatch(/In Progress · screen[\s\S]*Message claude…  \(i\)\s*\n ▌\s*\n ▌/)
  }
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

test("an assigned issue still in Todo offers its planning keys, not an agent's", async () => {
  const made = filled()
  made.store.relabel("2", { agent: "claude" })
  const f = await frame(100, 16, ["b", "return"], made)
  expect(f).toContain("A assign · i write · B blockers · C sub-issue · < > move · ? keys")
})

// ---- DEV-160: Jacob's to-dos on Home

/** filled(), with to-dos: DEV-2 waits on DEV-9 ("Ask Sam for the API key"); DEV-10 is overdue,
 *  DEV-11 has no date. Home's rows: DEV-3, DEV-4, the to-do DEV-2 waits on, DEV-10, DEV-11, then the project. */
function withTodos(more = 0) {
  const made = filled()
  const todo: Labels = { kind: "todo", assignee: "jacob" }
  made.store.put(
    old("9", "Ask Sam for the API key", todo),
    { ...made.store.root("2"), task: { ...made.store.root("2").task!, needs: ["9"], state: "waiting" } },
    old("10", "Renew the domain", { ...todo, due: "2026-01-01" }),
    old("11", "Book the dentist", todo),
    ...Array.from({ length: more }, (_, k) => old(String(20 + k), `Spare to-do ${k}`, todo)),
  )
  return made
}
const letters = (text: string) => [...text]

test("Home: a to-do an issue waits on is in Needs you, the rest under Your to-dos (DEV-160)", async () => {
  const f = await frame(100, 24, [], withTodos())
  console.log(f)
  expect(f).toContain("● 3 need you")
  expect(f).toMatch(/● DEV-2 +Ask Sam for the API key +waits on you · x done +1h/)
  expect(f).toMatch(/Your to-dos\s*\n.*○ Renew the domain +overdue \d+d +1h\s*\n.*○ Book the dentist +1h/)
  expect(f).toMatch(/Your to-dos[^]*Projects/)
  // The issue's card says what it waits on, by the to-do's key.
  expect(await frame(120, 16, ["b"], withTodos())).toContain("DEV-2 ⊘ DEV-9")
  // On a to-do's row the bottom line has the to-do's keys.
  expect(await frame(100, 24, ["j", "j"], withTodos())).toContain("j/k move · x done · enter open · t to-do · T all to-dos")
  // No to-dos, no heading.
  expect(await frame(100, 24)).not.toContain("Your to-dos")
})

test("Your to-dos shows 5 until T shows them all (DEV-160)", async () => {
  const f = await frame(100, 30, [], withTodos(4))
  console.log(f)
  expect(f).toContain("Your to-dos  5 of 6 · T all")
  expect(f).not.toContain("Spare to-do 3")
  const all = await frame(100, 30, ["T"], withTodos(4))
  console.log(all)
  expect(all).toContain("Spare to-do 3")
  expect(all).not.toContain("5 of 6")
})

test("t on Home makes a to-do in the first team, with its date (DEV-160)", async () => {
  const made = filled()
  const f = await frame(100, 24, ["t", ...letters("Call the bank due 2026-12-20"), "return"], made)
  console.log(f)
  expect(made.store.created).toEqual([{ id: "8", text: "Call the bank", labels: { kind: "todo", assignee: "jacob", due: "2026-12-20" }, needs: [] }])
  expect(f).toContain("› a to-do for you: Call the bank")
  expect(f).toMatch(/Your to-dos\s*\n.*○ Call the bank +due 20 Dec/)
  // A date that isn't one is said, and nothing is made.
  const bad = filled()
  expect(await frame(100, 24, ["t", ...letters("Call due someday"), "return"], bad)).toContain("✕ not made: due someday: a date is 2026-12-20, today or tomorrow")
  expect(bad.store.created).toEqual([])
})

test("t in a thread makes a to-do that came from its issue, in its project (DEV-160)", async () => {
  const made = filled()
  const f = await frame(100, 24, ["return", "t"], made)
  expect(f).toContain("New to-do for you in DEV · screen · from DEV-3: what to do")
  await frame(100, 24, ["return", "t", ...letters("Ask Sam"), "return"], made)
  expect(made.store.created).toEqual([{ id: "8", text: "Ask Sam", labels: { kind: "todo", assignee: "jacob", project: "screen", from: "DEV-3" }, needs: [] }])
})

test("x on the to-do an issue waits on finishes it with a note, and the issue is told (DEV-160)", async () => {
  const made = withTodos()
  const s = await acting(made)
  const asking = await s.press("j", "j", "x")
  expect(asking).toContain("Finish Ask Sam for the API key: a note, for DEV-2 and its agent (or just enter)")
  expect(asking).toContain("a note, if you like · enter finishes it · esc cancel")
  const f = await s.press(...letters("in 1Password"), "return")
  console.log(f)
  expect(made.store.posted.map((p) => [p.id, p.text])).toEqual([
    ["9", "in 1Password"],
    ["2", "Done: Ask Sam for the API key\n\nin 1Password"],
  ])
  expect(made.store.completed).toEqual(["9"])
  expect(f).toContain("› done: Ask Sam for the API key · DEV-2 was told")
  expect(f).not.toContain("waits on you")
  expect(f).toContain("● 2 need you")
  s.end()
})

test("x on a plain to-do finishes it with no note; on an issue's row it says what x is for (DEV-160)", async () => {
  const made = withTodos()
  const s = await acting(made)
  expect(await s.press("x")).toContain("› x finishes a to-do: this row isn't one")
  const f = await s.press("j", "j", "j", "x", "return")
  console.log(f)
  expect(made.store.posted).toEqual([])
  expect(made.store.completed).toEqual(["10"])
  expect(f).not.toContain("○ Renew the domain")
  s.end()
})

test("an issue's thread names the to-do it waits on; enter on it says how to finish it (DEV-160)", async () => {
  const f = await frame(100, 24, ["j", "j", "return"], withTodos())
  console.log(f)
  expect(f).toMatch(/⊘ Blocked by +DEV-9 Ask Sam for the API key · your to-do/)
  expect(await frame(100, 24, ["j", "j", "return", "r", "return"], withTodos())).toContain("› DEV-9 is a to-do of yours: x on its Home row finishes it")
})

test("enter on a to-do opens the issue it came from (DEV-160)", async () => {
  const made = withTodos()
  made.store.relabel("11", { from: "DEV-4" })
  expect(await frame(100, 24, ["j", "j", "j", "j", "return"], made)).toContain("DEV-4  Empty states")
  expect(await frame(100, 24, ["j", "j", "return"], withTodos())).toContain("DEV-2  Write the README")
  expect(await frame(100, 24, ["j", "j", "j", "return"], withTodos())).toContain("› Renew the domain: x when it's done")
})

test("x that fails says why on the bottom line, and keeps the note (DEV-160 review 1)", async () => {
  const made = withTodos()
  made.store.board.refuse("claim", "the board is read-only today")
  const s = await acting(made)
  const f = await s.press("j", "j", "x", ...letters("the key"), "return")
  console.log(f)
  expect(f).toContain("✕ DEV-9 isn't finished: the board is read-only today")
  expect(f).not.toContain("finishing")
  expect(f).toContain("the key") // still in the field, to try again
  s.end()
})

test("a to-do the board makes slowly doesn't close what was opened meanwhile (DEV-160 review 1)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.store.createTodo.bind(made.store)
  made.store.createTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  await s.press("t", ...letters("Slow"), "return", "escape", "c", ...letters("New"))
  await act(async () => answer())
  const f = await s.press()
  console.log(f)
  expect(f).toContain("New issue in DEV")
  expect(f).toMatch(/\n New +\n/)
  s.end()
})

test("t in the split's focused thread says the to-do came from its issue (DEV-160 review 1)", async () => {
  const f = await frame(100, 24, ["b", "l", "s", "tab", "t"])
  console.log(f)
  expect(f).toContain("New to-do for you in DEV · screen · from DEV-3: what to do")
})

test("a slow answer to t leaves a second t's form open with what it holds (DEV-160 review 2)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.store.createTodo.bind(made.store)
  made.store.createTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  await s.press("t", ...letters("Slow"), "return", "escape", "t", ...letters("Second"))
  await act(async () => answer())
  // A key that would act if the form had closed (not q: quitting would end the test run).
  const f = await s.press("x")
  console.log(f)
  expect(f).toContain("New to-do for you in DEV")
  expect(f).toMatch(/\n Secondx +\n/)
  s.end()
})

test("a slow answer to x leaves a second x's form open with its note (DEV-160 review 2)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.actions.finishTodo.bind(made.actions)
  made.actions.finishTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  // The to-do DEV-2 waits on, then Renew the domain.
  await s.press("j", "j", "x", "return", "escape", "j", "x", ...letters("paid"))
  await act(async () => answer())
  const f = await s.press("a")
  console.log(f)
  expect(f).toContain("Finish Renew the domain")
  expect(f).toMatch(/\n paida +\n/)
  s.end()
})

test("the split's thread keeps a message and its field whatever its relation lines: a window around r's, then +N more (DEV-12262)", async () => {
  const subs = (n: number) => {
    const made = filled()
    for (let k = 0; k < n; k++) made.store.put(old(String(60 + k), `Step ${k + 1}`, { parent: "3", status: "todo" }))
    made.store.put(message("70", "3", "a reply from the agent", { author: "claude" }, { createdAt: ago(HOUR) }))
    return made
  }
  // The board gives way down to its own rows first: at 80×24, 7 still fit.
  for (const n of [4, 7, 10]) {
    const f = await frame(80, 24, ["b", "l", "s"], subs(n))
    console.log(f)
    expect(f).toContain("─ DEV-3  Message field keeps history")
    expect(f).toContain("a reply from the agent")
    expect(f).toMatch(/Message claude…  \(i\)\s*\n ▌\s*\n ▌\s*\n ▌/) // the field's 4 lines
    expect(f).toMatch(/Sub-issues\s+DEV-60 /)
    if (n === 10) expect(f).toMatch(/DEV-67 Step 8 · Todo\s*\n {16}\+2 more · r goes through them/)
    else expect(f).not.toContain("more · r goes")
  }
  // With the keys in the thread the board is one line; at 80×20 that leaves 7 for 10 relations, and
  // r walks past the window: the highlighted line is always shown.
  const far = await frame(80, 20, ["b", "l", "s", "tab", ...Array(10).fill("r")], subs(10))
  console.log(far)
  expect(far).toMatch(/▌\s+DEV-69\s+Step 10/)
  expect(far).not.toMatch(/Sub-issues\s+DEV-60/)
  expect(far).toContain("a reply from the agent")
})

test("at the split's fewest rows the board keeps its column heads and a card (DEV-12262)", async () => {
  const f = await frame(80, 15, ["b", "l", "s"]) // 12 rows of body: the board has 3
  console.log(f)
  expect(f).toMatch(/○ Todo.*◐ In Progress.*◑ In Review.*✓ Done[^\n]*\n\s+Write the README/)
  expect(f).toContain("Message claude…  (i)")
})

test("the split's board keeps a long column's head, its ↑ and ↓ and its cards in line, however many rows the thread's relations take (DEV-12262 review 1)", async () => {
  const long = (n: number) => {
    const made = filled()
    for (let k = 0; k < 4; k++) made.store.put(old(String(80 + k), `Todo ${k + 1}`, { project: "screen", status: "todo" }))
    for (let k = 0; k < n; k++) made.store.put(old(String(60 + k), `Step ${k + 1}`, { parent: "81", status: "todo" }))
    return made
  }
  // The selection is Todo 2, the second of 5: 1 above it, 2 or 3 below.
  for (const [n, up, cards, down] of [[4, "↑ 1 more", "Todo 1", "↓ 2 more"], [7, "↑ 2 more", "Todo 2", "↓ 2 more"], [8, "↑ 2 ↓ 2 more", "Todo 2", null]] as const) {
    const f = await frame(80, 24, ["b", "j", "j", "s"], long(n))
    console.log(n, f)
    const lines = f.split("\n")
    expect(lines[2]).toMatch(/○ Todo {2}5 +◐ In Progress {2}1 +◑ In Review {2}1 +✓ Done {2}1/)
    expect(lines[3]!.trim()).toBe(up)
    expect(lines[4]).toMatch(new RegExp(`${cards} +Message field k… +Empty states +Board loads`)) // the cards in line
    if (down) expect(f).toMatch(new RegExp(`DEV-81 0/${n}[^\\n]*\\n {3}${down}`))
    expect(f).toContain("─ DEV-81  Todo 2")
    expect(f).toMatch(/Message claude…  \(i\)|Write in the thread…  \(i\)/)
  }
})

// ---- the project keeper (DEV-100)

test("u on Home's project row, or in the project's view, asks the keeper for its update; elsewhere it says where", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { pending } = await import("../src/requests")
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  try {
    // Home lists the two that need Jacob first, then the project.
    const home = await frame(120, 20, ["j", "j", "u"])
    console.log(home)
    expect(home).toContain("asked the keeper for Board screen's update")
    const view = await frame(120, 20, ["j", "j", "return", "u"])
    expect(view).toContain("asked the keeper for Board screen's update")
    expect(pending(dir).map((q) => q.req)).toEqual([
      { kind: "keeper", issue: "1", project: "screen" },
      { kind: "keeper", issue: "1", project: "screen" },
    ])
    // On a Needs-you row, and on the board of all issues, it asks nothing.
    expect(await frame(120, 20, ["u"])).toContain("u asks the keeper for a project's update: on a project's row")
    expect(await frame(120, 20, ["b", "u"])).toContain("in a project's view")
    expect(pending(dir)).toHaveLength(2)
    // While a keeper writes it, u says so and asks nothing more.
    const busy = filled()
    busy.store.relabel("1", { "keeper.block": "block:k" })
    busy.watcher.see([{ block_id: "block:k", session_id: "s", state: "working", agent: "claude" }])
    expect(await frame(120, 20, ["j", "j", "u"], busy)).toContain("the keeper is already writing Board screen's update")
    expect(pending(dir)).toHaveLength(2)
  } finally {
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

test("Home shows an update's first line and its age, and once it's a day old with issues landed since, dim and stale", async () => {
  const fresh = filled()
  fresh.store.put(message("9", "1", "Reviews are in; the keeper is next.\n\n**Built**\n- DEV-5", { author: "keeper", kind: "update" }, { createdAt: ago(2 * HOUR) }))
  fresh.store.relabel("5", { "done.at": ago(HOUR) })
  const f = await frame(120, 20, [], fresh)
  console.log(f)
  expect(f).toMatch(/Reviews are in; the keeper is next\.\s+2h/)
  expect(f).not.toContain("stale")
  expect(f).not.toContain("**Built**")

  const old = filled()
  old.store.put(message("9", "1", "Reviews are in; the keeper is next.", { author: "keeper", kind: "update" }, { createdAt: ago(30 * HOUR) }))
  old.store.relabel("5", { "done.at": ago(HOUR) })
  const s = await frame(120, 20, [], old)
  console.log(s)
  expect(s).toMatch(/Reviews are in; the keeper is next\.\s+1d · stale/)
  // A day old with nothing landed since isn't stale: there was nothing new to say.
  const quiet = filled()
  quiet.store.put(message("9", "1", "Reviews are in; the keeper is next.", { author: "keeper", kind: "update" }, { createdAt: ago(30 * HOUR) }))
  expect(await frame(120, 20, [], quiet)).not.toContain("stale")
})

// ---- milestones (DEV-13974)

/** filled(), with three milestones in Board screen's thread: Setup (DEV-5, done: finished), Work
 *  laptop (DEV-2 and DEV-3: current), Release (none yet); DEV-6 names one the project doesn't define. */
function withMilestones() {
  const made = filled()
  made.store.put(
    message("50", "1", "Setup\nDone when: it runs", { kind: "milestone", milestone: "setup", order: "1" }, { createdAt: ago(3 * HOUR) }),
    message("51", "1", "Work laptop\nDone when: the PR flow runs on the work laptop", { kind: "milestone", milestone: "work-laptop", order: "2" }, { createdAt: ago(3 * HOUR) }),
    message("52", "1", "Release", { kind: "milestone", milestone: "release", order: "3" }, { createdAt: ago(3 * HOUR) }),
  )
  made.store.relabel("5", { milestone: "setup" })
  made.store.relabel("2", { milestone: "work-laptop" })
  made.store.relabel("3", { milestone: "work-laptop" })
  made.store.relabel("6", { milestone: "typo" })
  return made
}

test("Home's project line shows its current milestone and its progress, at 80 and 120 columns", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 20, [], withMilestones())
    console.log(f)
    expect(f).toMatch(/Board screen\s+1\/5\s+● 2 you\s+◆ Work laptop · 0\/2/)
    expect(f).not.toContain("Setup") // finished: not the current one
  }
  // A project with no milestones shows none, as before.
  expect(await frame(80, 20)).not.toContain("◆")
})

test("a project's view lists its milestones in order with their progress, the current one marked, an unknown one shown", async () => {
  const wide = await frame(120, 20, ["j", "j", "return"], withMilestones())
  console.log(wide)
  expect(wide).toContain("✓ Setup · 1/1   ◆ Work laptop · 0/2   ◇ Release · 0/0   ✕ typo (unknown) · 0/1")
  // The milestones aren't the project's update: that's still none.
  expect(wide).toContain("No update yet.")
  expect(wide).toMatch(/Todo.*In Progress.*In Review.*Done/)
  const narrow = await frame(80, 20, ["j", "j", "return"], withMilestones())
  console.log(narrow)
  expect(narrow).toContain("✓ Setup · 1/1   ◆ Work laptop · 0/2   ◇ Release · 0/0")
  expect(narrow).toMatch(/Todo.*In Progress/)
})

test("a thread's header shows its issue's milestone; an unknown one says so", async () => {
  const f = await frame(120, 18, ["b", "return"], withMilestones())
  console.log(f)
  expect(f).toMatch(/Todo · screen · ◆ Work laptop · /)
  const narrow = await frame(80, 18, ["b", "return"], withMilestones())
  console.log(narrow)
  expect(narrow).toContain("◆ Work laptop")
  const backlog = await frame(120, 18, ["b", "]", "return"], withMilestones())
  console.log(backlog)
  expect(backlog).toContain("✕ typo (unknown)")
})

test("M picks the issue's milestone from its project's, in order with their progress; enter puts it there", async () => {
  const made = withMilestones()
  const f = await frame(100, 24, ["b", "M"], made)
  console.log(f)
  expect(f).toContain("Which of Board screen's milestones is DEV-2 for?")
  expect(f).toMatch(/▌● ◆ Work laptop · 0\/2/) // on the one it's in
  expect(f).toContain("✓ Setup · 1/1")
  expect(f).toContain("no milestone")
  expect(f).toContain("j/k choose · enter puts it there · esc cancel")
  await frame(100, 24, ["b", "M", "j", "return"], made)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(made.store.labels("2").milestone).toBe("release")
  await frame(100, 24, ["b", "M", "j", "j", "j", "return"], made)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(made.store.labels("2").milestone).toBeUndefined()
  // An issue with no project, or a project with no milestones: a note, no picker.
  const none = await frame(100, 24, ["b", "M"])
  console.log(none)
  expect(none).toContain('screen has no milestones yet: issue milestone new screen "name" makes one')
})

test("the filter row narrows by milestone: the project's in order, then no milestone", async () => {
  // f, then l three times: team, project, repo, milestone; j: the first, Setup; j: Work laptop.
  const f = await frame(120, 24, ["j", "j", "return", "f", "l", "l", "l", "j", "j", "return"], withMilestones())
  console.log(f)
  expect(f).toContain("milestone Work laptop")
  expect(f).toContain("Write the README")
  expect(f).toContain("Message field keeps")
  expect(f).not.toContain("Empty states")
  const picker = await frame(80, 24, ["j", "j", "return", "f", "l", "l", "l"], withMilestones())
  console.log(picker)
  expect(picker).toContain("Show which milestone?")
  expect(picker).toMatch(/Setup[\s\S]*Work laptop[\s\S]*Release[\s\S]*typo ✕ unknown[\s\S]*no milestone/)
})

test("a long milestone name is cut, never its progress, on Home, the project's line and the picker (DEV-13974 review 1)", async () => {
  const long = () => {
    const made = withMilestones()
    made.store.put(message("51", "1", "PR flow on the work laptop, end to end\nDone when: it runs", { kind: "milestone", milestone: "work-laptop", order: "2" }, { createdAt: ago(3 * HOUR) }))
    return made
  }
  const home = await frame(80, 20, [], long())
  console.log(home)
  expect(home).toMatch(/◆ PR flow on the[^·\n]*… · 0\/2/)
  const view = await frame(80, 20, ["j", "j", "return"], long())
  console.log(view)
  expect(view).toMatch(/✓ Setup · 1\/1 {3}◆ PR flow on the work laptop, end to end · 0\/2/)
  const narrow = await frame(60, 20, ["j", "j", "return"], long())
  console.log(narrow)
  expect(narrow).toMatch(/◆ PR flow[^·\n]*… · 0\/2/)
  expect(narrow).not.toContain("Release") // what comes after a cut one goes
  const picker = await frame(40, 24, ["b", "M"], long())
  console.log(picker)
  expect(picker).toMatch(/◆ PR flow[^·\n]*… · 0\/2/)
})

test("at 80 columns, a milestone filter and a search keep the search's count whole (DEV-13974 review 1)", async () => {
  // All issues, milestone Work laptop (f, l three times, j j), then / e.
  const f = await frame(80, 24, ["b", "f", "l", "l", "l", "j", "j", "return", "/", "e", "return"], withMilestones())
  console.log(f)
  expect(f).toMatch(/milestone Work laptop \(Board…?[^\n]*\/ e {2}2 found/)
  expect(f).toContain("Write the README")
  expect(f).not.toContain("Empty states")
  // In a project too, where the project is set as well.
  const p = await frame(80, 24, ["j", "j", "return", "f", "l", "l", "l", "j", "j", "return", "/", "e", "return"], withMilestones())
  console.log(p)
  expect(p).toMatch(/project Board screen · milestone Work laptop[^\n]*\/ e {2}2 found/)
})

// ---- I: import a Linear issue (DEV-13114)

/** The filled board, a Linear with ENG-482 (one comment), and the screen with I's Linear; `linear`:
 *  the config's map (null: none). The next issue made is DEV-8. */
async function importing(o: { linear?: boolean; reader?: boolean; slow?: boolean } = {}) {
  const made = filled()
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(482, { title: "Fix checkout", description: "It breaks.", updatedAt: at(20) }))
  api.comments.push({ id: "c1", issueId: uuid(482), body: "Seen on mobile", createdAt: at(5), user: SAM })
  const real = api.linear()
  // slow: each read waits for `answer()`, as a Linear that takes its time.
  let waiting: (() => void)[] = []
  const reader = o.slow ? { issue: (ref: string) => new Promise<void>((r) => waiting.push(r)).then(() => real.issue(ref)) } : real
  const conf: Config = { ...config, ...(o.linear === false ? {} : { linear: { teams: { ENG: { team: "DEV", project: "screen" } }, projects: {} } }) }
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={conf} {...(o.reader === false ? {} : { linear: () => reader })} />, { width: 100, height: 24 })
  const settle = async () => {
    for (let n = 0; n < 5; n++) await act(async () => new Promise((r) => setTimeout(r, 10)))
    await s.renderOnce()
    return s.captureCharFrame()
  }
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      await act(async () => {
        if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50))
        } else if (k === "return") s.mockInput.pressEnter()
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    return settle()
  }
  const paste = async (text: string) => {
    await act(async () => s.mockInput.pasteBracketedText(text))
    return settle()
  }
  const answer = async () => {
    const go = waiting
    waiting = []
    await act(async () => go.forEach((r) => r()))
    return settle()
  }
  return { ...made, api, press, paste, answer, end: () => s.renderer.destroy() }
}

test("I on the board opens a field for a Linear key or link; a paste and enter import it into Backlog and open its thread (DEV-13114)", async () => {
  const s = await importing()
  const field = await s.press("b", "I")
  console.log(field)
  expect(field).toContain("Import from Linear into Backlog: the issue's key or link")
  expect(field).toContain("paste a link, or type ENG-482 · enter imports it · esc cancel")
  await s.paste("https://linear.app/acme/issue/ENG-482/fix-checkout")
  const f = await s.press("return")
  console.log(f)
  expect(f).toMatch(/DEV-8 +Fix checkout/) // its thread, on the top line
  expect(f).toContain("1 comment in Linear before import")
  expect(f).toContain("made DEV-8 from ENG-482: Fix checkout (Backlog, project screen)")
  expect(f).not.toContain("Import from Linear")
  const i = s.store.find("8")!
  expect(i.status).toBe("backlog")
  expect(s.store.labelOf("8", "linear")).toBe("ENG-482")
  // Back is the board it was opened from.
  expect(await s.press("escape")).toMatch(/Todo.*In Progress.*In Review.*Done/)
  s.end()
})

test("I with an issue imported already opens that one's thread, and makes none (DEV-13114)", async () => {
  const s = await importing()
  await s.press("b", "]", "I", ..."ENG-482", "return") // from the Backlog tab, typed
  await s.press("escape", "I", ..."eng-482-fix-checkout", "return") // a branch name has the key in it
  const f = await s.press()
  console.log(f)
  expect(f).toMatch(/DEV-8 +Fix checkout/)
  expect(f).toContain("ENG-482 is DEV-8 already: Fix checkout (Backlog)")
  expect(s.store.issues().filter((i) => s.store.labelOf(i.id, "linear") === "ENG-482")).toHaveLength(1)
  s.end()
})

test("I that Linear refuses says why and keeps what was typed; esc cancels (DEV-13114)", async () => {
  const s = await importing()
  const f = await s.press("b", "I", ..."ENG-999", "return")
  console.log(f)
  expect(f).toMatch(/✕ not imported: .*ENG-999/)
  expect(f).toContain("Import from Linear into Backlog")
  expect(f).toMatch(/\n ENG-999 +\n/) // still in the field, to fix
  const gone = await s.press("escape")
  expect(gone).not.toContain("Import from Linear")
  expect(s.store.issues().some((i) => s.store.labelOf(i.id, "linear"))).toBe(false)
  s.end()
})

test("I with Linear not set up says so, and opens no field (DEV-13114)", async () => {
  const s = await importing({ linear: false })
  const f = await s.press("b", "I")
  console.log(f)
  expect(f).toContain("✕ Linear isn't set up here")
  expect(f).not.toContain("Import from Linear")
  s.end()
  const t = await importing({ reader: false })
  expect(await t.press("b", "I")).toContain("✕ Linear can't be read from here")
  t.end()
})

test("I on an issue whose import is done asks, and y makes a follow-up of it and opens it (DEV-13114)", async () => {
  const s = await importing()
  await s.press("b", "I", ..."ENG-482", "return")
  await act(async () => s.store.relabel("8", { status: "done" }))
  const q = await s.press("escape", "I", ..."ENG-482", "return")
  console.log(q)
  expect(q).toContain("? ENG-482 was imported as DEV-8, which is done: make a follow-up of it?")
  const f = await s.press("y")
  console.log(f)
  const next = s.store.issues().find((i) => s.store.labelOf(i.id, "follows") === "8")!
  expect(f).toMatch(new RegExp(`${next.key} +Fix checkout`))
  expect(f).toContain(`made ${next.key} from ENG-482: Fix checkout (Backlog, project screen, a follow-up of DEV-8)`)
  s.end()
})

test("a slow import, after esc: Jacob writes and sends elsewhere meanwhile, and its answer is a note that leaves him there (DEV-13114 review 1)", async () => {
  const s = await importing({ slow: true })
  await s.press("b", "I", ..."ENG-482", "return")
  expect(await s.press()).toContain("reading ENG-482 from Linear")
  // esc, DEV-2's thread, a message sent while Linear is still read: the import doesn't hold enter.
  await s.press("escape", "return", "i", ..."hello two", "return")
  expect(s.store.replies("2")?.some((r) => r.text === "hello two")).toBe(true)
  await s.press(..."draft") // the field stays open after a send
  const f = await s.answer()
  console.log(f)
  expect(f).toMatch(/DEV-2 +Write the README/)
  expect(f).toMatch(/made DEV-\d+ from ENG-482: Fix checkout/)
  expect(f).toMatch(/▌draft +\n/) // still in his field
  s.end()
})

test("a second I while one is read says so, and imports nothing more (DEV-13114 review 1)", async () => {
  const s = await importing({ slow: true })
  await s.press("b", "I", ..."ENG-482", "return", "escape", "I", ..."ENG-482")
  const f = await s.press("return")
  console.log(f)
  expect(f).toContain("still reading ENG-482 from Linear: enter again once it answers")
  await s.answer()
  expect(s.store.issues().filter((i) => s.store.labelOf(i.id, "linear") === "ENG-482")).toHaveLength(1)
  s.end()
})

test("y to a follow-up, then Jacob moves on while Linear is read: the answer is a note, and his message goes where he wrote it (DEV-13114 review 1)", async () => {
  const s = await importing({ slow: true })
  await s.press("b", "I", ..."ENG-482", "return")
  await s.answer()
  await act(async () => s.store.relabel("8", { status: "done" }))
  await s.press("escape", "I", ..."ENG-482", "return")
  expect(await s.answer()).toContain("make a follow-up of it?")
  // y, then DEV-2's thread and a draft while the follow-up is read.
  await s.press("y", "return", "i", ..."hello two")
  const f = await s.answer()
  console.log(f)
  expect(f).toMatch(/DEV-2 +Write the README/)
  expect(f).toMatch(/made DEV-\d+ from ENG-482: .*a follow-up of DEV-8/)
  await s.press(..." more", "return")
  expect(s.store.replies("2")?.some((r) => r.text === "hello two more")).toBe(true)
  s.end()
})

test("y to a follow-up, staying put while Linear is read: its thread opens (DEV-13114 review 1)", async () => {
  const s = await importing({ slow: true })
  await s.press("b", "I", ..."ENG-482", "return")
  await s.answer()
  await act(async () => s.store.relabel("8", { status: "done" }))
  await s.press("escape", "I", ..."ENG-482", "return")
  await s.answer()
  await s.press("y")
  const f = await s.answer()
  const next = s.store.issues().find((i) => s.store.labelOf(i.id, "follows") === "8")!
  expect(f).toMatch(new RegExp(`${next.key} +Fix checkout`))
  s.end()
})

test("a question about Linear is a Needs-you row from Backlog, and enter on it is its yes/no (DEV-13125)", async () => {
  const made = filled()
  made.store.put(old("9", "Imported from Linear", { project: "screen", status: "backlog", linear: "ENG-1", "linear.ask": "canceled", "linear.ask.at": ago(2 * HOUR) }))
  const answered: string[] = []
  made.actions.answerLinear = async (i, yes) => (answered.push(`${i.key} ${yes}`), { text: yes ? `canceled ${i.key}` : `${i.key} stays as it is` })
  const s = await acting(made)
  const home = await s.press()
  expect(home).toMatch(/DEV-9 +Imported from Linear +◇ canceled in Linear · enter/)
  expect(await s.press("return")).toContain("? ENG-1 was canceled in Linear: cancel DEV-9?")
  expect(await s.press("n")).toContain("› DEV-9 stays as it is")
  expect(await s.press("return", "y")).toContain("› canceled DEV-9")
  expect(answered).toEqual(["DEV-9 false", "DEV-9 true"])
  s.end()
})

test("an issue whose agent waits on another issue is out of Needs you, its card and thread saying what it waits on (DEV-14988)", async () => {
  const made = filled()
  made.store.relabel("3", { waiting: "needs" })
  made.store.retask("3", { needs: ["2"], state: "waiting" })
  const home = await frame(120, 20, [], made)
  expect(home).not.toMatch(/DEV-3 Message field.*your turn/)
  expect(await frame(120, 16, ["b"], made)).toMatch(/DEV-3\s+⊘ DEV-2/)
  for (const width of [80, 120]) {
    const thread = await frame(width, 30, ["b", "l", "return"], made)
    console.log(thread)
    expect(thread).toContain("⊘ waits on DEV-2 · claude is told when it lands")
  }
})
