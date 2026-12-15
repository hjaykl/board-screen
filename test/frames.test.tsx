// The screen's frames at fixed sizes, with a board filled by hand (no network, no Rex).
import { expect, test } from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import type { MessageView } from "@vercel/board"
import { App } from "../src/ui/app"
import { Store } from "../src/store"
import { Watcher } from "../src/watch"
import type { Config } from "../src/config"
import { t } from "../src/ui/theme"
import { RGBA } from "@opentui/core"

process.env.BOARD_URL ??= "http://127.0.0.1:9/api/board"
process.env.BOARD_TOKEN ??= "test"
const config: Config = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: "/tmp" }

function filled() {
  const store = new Store(config.teams)
  let v = 1
  const m = (id: string, text: string, labels: Record<string, string>, task = true) =>
    ({ id, channel: "dev", text, re: null, labels, deleted: false, createdAt: new Date(Date.now() - 3600e3).toISOString(), version: v++, author: null, by: { actor: "x" }, ...(task ? { task: { state: "ready" } } : {}) }) as unknown as MessageView
  const roots = (store as any).roots as Map<string, MessageView>
  for (const x of [
    m("1", "Board screen\nThe TUI", { kind: "project", project: "screen" }, false),
    m("2", "Write the README", { project: "screen", status: "todo" }),
    m("3", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
    m("4", "Empty states", { project: "screen", status: "review" }),
    m("5", "Board loads", { project: "screen", status: "done" }),
    m("6", "Backlog view", { project: "screen", status: "backlog" }),
  ])
    roots.set(x.id, x)
  ;(store as any).threads.set("3", new Map())
  // DEV-4 is in Jacob's review: the worker's summary and the reviewer's verdict.
  const reply = (id: string, text: string, labels: Record<string, string>) => ({ ...m(id, text, labels, false), re: "4" }) as MessageView
  ;(store as any).threads.set(
    "4",
    new Map([
      ["40", reply("40", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" })],
      ["41", reply("41", "**Approved** (review 1)", { author: "pi", kind: "review", verdict: "approve" })],
    ]),
  )
  return { store, watcher: new Watcher(store) }
}

async function frame(width: number, height: number, keys: string[] = [], made = filled(), conf = config) {
  const { store, watcher } = made
  const s = await testRender(<App store={store} watcher={watcher} config={conf} />, { width, height })
  for (const k of keys) {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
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
  expect(f).toContain("your review · a approve · x request changes · gd diff · write to ask")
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
  const roots = (made.store as any).roots as Map<string, MessageView>
  roots.set("1", { ...roots.get("1")!, labels: { kind: "project", project: "screen", branch: "proj-screen" }, version: 99 } as MessageView)
  ;(made.store as any).lastReply.set("1", { id: "9", re: "1", text: "## Field done\nDetails follow", deleted: false, createdAt: new Date(Date.now() - 2 * 3600e3).toISOString() })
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
    const roots = (made.store as any).roots as Map<string, MessageView>
    roots.set("2", { ...roots.get("2")!, text: `Write the README\n${Array.from({ length: 40 }, (_, k) => `- line ${k}`).join("\n")}` } as MessageView)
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
})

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
      const end = await frame(w, h, [...keys, "?", ...Array(100).fill("j")])
      if (name === "a thread") console.log(end)
      expect(end).toMatch(/esc\s+close the suggestions/)
      expect(end).toContain("j/k scroll · any other key closes")
    })

test("closing ? gives the view back as it was: the thread's scroll and the board (DEV-1255)", async () => {
  const long = () => {
    const made = filled()
    const threads = (made.store as any).threads as Map<string, Map<string, MessageView>>
    threads.set("3", new Map(Array.from({ length: 30 }, (_, n) => [`3${n}`, { id: `3${n}`, channel: "dev", text: `message ${n}`, re: "3", labels: { author: "claude" }, deleted: false, createdAt: new Date(Date.now() - 3600e3).toISOString(), version: 100 + n } as unknown as MessageView])))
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

test("a progress note on the bottom line is neutral; only a failure gets ✕ in red", async () => {
  const { store, watcher } = filled()
  watcher.approve = async () => {} // no board, no runner
  const s = await testRender(<App store={store} watcher={watcher} config={config} />, { width: 100, height: 16 })
  const bottom = async (keys: string[]) => {
    for (const k of keys) {
      await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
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
    store.error = "the board is unreachable"
    ;(store as any).changed()
  })
  const fail = await bottom([])
  expect(fail.text).toBe("✕ the board is unreachable")
  expect(fail.fg).toEqual(RGBA.fromHex(t.bad!))
  s.renderer.destroy()
})

test("a on an issue with nothing to land, after the reviewer asked for changes, asks before Done (DEV-10450)", async () => {
  const { store, watcher } = filled()
  const replies = (store as any).threads.get("4") as Map<string, MessageView>
  const verdict = replies.get("41")!
  replies.set("41", { ...verdict, labels: { ...verdict.labels, verdict: "changes" } } as MessageView)
  const approved: string[] = []
  watcher.approve = async (i) => void approved.push(i.key)
  const s = await testRender(<App store={store} watcher={watcher} config={config} />, { width: 80, height: 16 })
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
  const roots = (made.store as any).roots as Map<string, MessageView>
  const two = roots.get("2")!
  roots.set("2", { ...two, task: { state: "waiting", needs: ["3"] }, version: two.version + 100 } as unknown as MessageView)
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
  const set: string[][] = []
  made.store.setNeeds = async (id, needs) => {
    set.push(needs)
    const roots = (made.store as any).roots as Map<string, MessageView>
    const m = roots.get(id)!
    roots.set(id, { ...m, task: { state: needs.length ? "waiting" : "ready", needs }, version: m.version + 1 } as unknown as MessageView)
    ;(made.store as any).changed()
    return null
  }
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width: 100, height: 24 })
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
  expect(set).toEqual([[]])
  for (const k of "empty") await press(k)
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  await s.renderOnce()
  f = s.captureCharFrame()
  console.log(f)
  expect(f).toMatch(/▌\s+DEV-4\s+Empty states/)
  expect(f).not.toMatch(/⊘ DEV-3/)
  await press("return") // adds DEV-4
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  expect(set).toEqual([[], ["4"]])
  s.renderer.destroy()
})

// DEV-3's agent tab was closed: its pane is on the board (rex.block), but Rex has no such agent.
function stopped(resume: boolean) {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const three = roots.get("3")!
  const labels: Record<string, string> = { ...three.labels, "rex.block": "block:closed" }
  delete labels.waiting
  if (resume) labels.resume = JSON.stringify(["claude", "--resume", "conv-3"])
  roots.set("3", { ...three, labels } as MessageView)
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
  const roots = (made.store as any).roots as Map<string, MessageView>
  // Its tab closed mid-turn: turn.at is still on the board, so its live state reads working.
  const three = roots.get("3")!
  roots.set("3", { ...three, labels: { ...three.labels, "turn.at": new Date().toISOString() } } as MessageView)
  const posted: string[] = []
  made.store.reply = (async (_id: string, text: string) => (posted.push(text), { id: "99" })) as any
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width: 140, height: 18 })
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
    expect(posted).toEqual(["are you there?"])
    expect(asked).toContain("DEV-3's claude isn't running (its tab was closed); your message is on the board. r resurrect it · A re-assign")
    await press("r")
    expect(s.captureCharFrame()).toContain("resurrecting DEV-3's claude")
    const q = readdirSync(join(dir, "queue"))
    expect(q.map((f) => JSON.parse(readFileSync(join(dir, "queue", f), "utf8")))).toEqual([{ kind: "resurrect", issue: "3", cwd: "/tmp" }])
  } finally {
    s.renderer.destroy()
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

// DEV-624: the runner judged DEV-3's agent stuck (labels stuck, stuck.at).
function stuck(labels: Record<string, string>, state: string | null = "idle") {
  const made = filled()
  if (state) (made.watcher as any).rows = new Map([["block:a", { block_id: "block:a", session_id: "s", agent: "claude", state }]]) // its pane, as Rex lists it
  const roots = (made.store as any).roots as Map<string, MessageView>
  const three = roots.get("3")!
  const l: Record<string, string> = { ...three.labels, "rex.block": "block:a", "stuck.at": new Date(Date.now() - 5 * 60e3).toISOString(), ...labels }
  delete l.waiting
  roots.set("3", { ...three, labels: l } as MessageView)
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

test("f sets the project from the row's values, and j/k apply as they move", async () => {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  roots.set("7", { ...roots.get("2")!, id: "7", text: "Lab backups", labels: { project: "lab", status: "todo", repo: "lab" }, version: 99 } as MessageView)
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

// c with a stand-in for the board's create: records the labels and puts the issue on the board.
function creating() {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  roots.set("7", { ...roots.get("2")!, id: "7", text: "Lab backups", labels: { project: "lab", status: "todo", repo: "lab" }, version: 99 } as MessageView)
  const calls: { team: string; title: string; labels: Record<string, string> }[] = []
  ;(made.store as any).createIssue = async (team: { key: string }, title: string, labels: Record<string, string>) => {
    calls.push({ team: team.key, title, labels })
    roots.set("8", { ...roots.get("2")!, id: "8", text: title, labels: { status: "todo", ...labels }, version: 100 } as MessageView)
    ;(made.store as any).version++
    return made.store.issues().find((i) => i.id === "8") ?? null
  }
  return { made, calls }
}

test("c on Home ignores the board's team and repo filter, which Home doesn't show", async () => {
  const { made, calls } = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "g", "h", "c", "N", "e", "w", "return"], made)
  expect(calls).toEqual([{ team: "DEV", title: "New", labels: {} }])
})

test("c on a board filtered by repo makes the issue in that repo", async () => {
  const { made, calls } = creating()
  await frame(100, 18, ["b", "f", "l", "l", "j", "return", "c", "N", "e", "w", "return"], made)
  expect(calls).toEqual([{ team: "DEV", title: "New", labels: { repo: "lab" } }])
})

test("a new issue the kept search doesn't match drops the search, so it stays in sight", async () => {
  const { made } = creating()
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
function withThread(replies: [string, string, Record<string, string>][], labels: Record<string, string> = { project: "screen", status: "review", review: "you", waiting: "you" }) {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const four = roots.get("4")!
  roots.set("4", { ...four, labels, version: four.version + 100 } as MessageView)
  const at = (k: number) => new Date(Date.now() - 3600e3 + k * 60e3).toISOString()
  const view = ([id, text, l]: [string, string, Record<string, string>], k: number) =>
    ({ id, channel: "dev", text, re: "4", labels: l, deleted: false, createdAt: at(k), version: 1, author: { handle: "jacob" }, by: { actor: "x" } }) as unknown as MessageView
  ;(made.store as any).threads.set("4", new Map(replies.map((r, k) => [r[0], view(r, k)])))
  return made
}

const HANDOFF: [string, string, Record<string, string>] = ["40", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" }]
const CHANGES: [string, string, Record<string, string>] = ["41", "**Changes requested** (review 1 of 2): sent to the worker\n\n- the backlog's empty state is missing (src/ui/app.tsx:900)", { author: "pi", kind: "review", verdict: "changes", round: "1", to: "worker" }]
const APPROVE: [string, string, Record<string, string>] = ["43", "**Approved** (review 2)\n\nChecked the backlog and the tests.", { author: "pi", kind: "review", verdict: "approve", round: "2", to: "you" }]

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

test("an In Review card shows the reviewer's verdict beside ● you: ✓ pi, ✕ pi 2/2 (DEV-608)", async () => {
  const approved = await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE]))
  console.log(approved)
  expect(approved).toMatch(/DEV-4\s+● you ✓ pi/)
  const last: [string, string, Record<string, string>] = ["43", "**Changes requested** (review 2 of 2): no agreement after 2 reviews, so it's yours\n\n- still missing", { author: "pi", kind: "review", verdict: "changes", round: "2", to: "you" }]
  const changes = await frame(120, 16, ["b"], withThread([HANDOFF, CHANGES, last]))
  console.log(changes)
  expect(changes).toMatch(/DEV-4\s+● you ✕ pi 2\/2/)
  // Round 1 has no count; narrow, the list shows it the same way.
  const first = await frame(60, 20, ["b"], withThread([HANDOFF, { ...CHANGES }].map((r) => (r[0] === "41" ? (["41", r[1], { ...r[2], to: "you" }] as typeof CHANGES) : r))))
  console.log(first)
  expect(first).toMatch(/Empty states\s+● you ✕ pi\s*$/m)
  // Handed off again since: the old verdict says nothing, so no verdict mark.
  const stale = await frame(120, 16, ["b"], withThread([HANDOFF, CHANGES, ["42", "Fixed.", { author: "claude", kind: "summary" }]]))
  expect(stale).toMatch(/DEV-4\s+● you\s/)
  expect(stale).not.toContain("✕ pi")
  // Nothing on a card that isn't in review.
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], { project: "screen", status: "progress", agent: "claude" }))).not.toContain("✓ pi")
})

// DEV-10 has three sub-issues (one done) and a canceled one; DEV-30 is in the backlog with one in Todo.
test("an approval standing through a fix shows on the card and in the thread, until it's gone (DEV-10841)", async () => {
  const at = new Date().toISOString()
  const fixing = { project: "screen", status: "progress", agent: "claude", approved: "jacob", "approved.at": at }
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4\s+◇ claude ✓ you/)
  // Beside the reviewer's verdict, while the landing waits for the worker's turn to end.
  const passed = { ...fixing, status: "review", review: "handoff" }
  expect(await frame(160, 16, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4\s+◌ to merge ✓ pi 2\/2 ✓ you/)
  // The narrow list has room for the mark alone; the verdict leaves none, and nothing is squeezed.
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], fixing))).toMatch(/DEV-4 Empty states\s+◇ claude ✓ you/)
  expect(await frame(60, 20, ["b"], withThread([HANDOFF, APPROVE], passed))).toMatch(/DEV-4 Empty states\s+◌ to merge ✓ pi 2\S*\s*\n/)
  // The thread says it on its state line.
  for (const width of [80, 120]) {
    const thread = await frame(width, 30, ["j", "return"], withThread([HANDOFF, APPROVE], { ...fixing, waiting: "you" }))
    console.log(thread)
    expect(thread).toMatch(/● your turn · ✓ your approval stands \(\d\d:\d\d\)/)
  }
  const { approved: _, "approved.at": __, ...without } = fixing
  expect(await frame(120, 16, ["b"], withThread([HANDOFF, APPROVE], without))).not.toContain("✓ you")
})

function withSubs(extra: Record<string, Record<string, string>> = {}) {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const add = (id: string, text: string, labels: Record<string, string>, state = "ready") =>
    roots.set(id, { ...roots.get("2")!, id, text, labels: { ...labels, ...extra[id] }, task: { state }, version: 200 + Number(id) } as MessageView)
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
  const roots = (made.store as any).roots as Map<string, MessageView>
  const calls: { team: string; title: string; labels: Record<string, string> }[] = []
  ;(made.store as any).createIssue = async (team: { key: string }, title: string, labels: Record<string, string>) => {
    calls.push({ team: team.key, title, labels })
    roots.set("8", { ...roots.get("2")!, id: "8", text: title, labels: { status: "todo", ...labels }, version: 900 } as MessageView)
    ;(made.store as any).version++
    return made.store.issues().find((i) => i.id === "8") ?? null
  }
  const f = await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  console.log(f)
  expect(calls).toEqual([{ team: "DEV", title: "New", labels: { parent: "10" } }]) // DEV-10 names no repo
  expect(f).toMatch(/▾ Sub-issues and folds/)
  expect(f).toMatch(/○ DEV-8/)
  expect(f).toContain("DEV-8 is a sub-issue of DEV-10")
  // A backlog parent's sub-issue waits in the backlog with it; a done one takes none.
  calls.length = 0
  await frame(120, 30, ["b", "]", "C", "N", "e", "w", "return"], made)
  expect(calls).toEqual([{ team: "DEV", title: "New", labels: { parent: "6", status: "backlog" } }])
  const done = await frame(120, 30, ["b", "l", "l", "l", "C"], made)
  expect(done).toContain("DEV-5 is done: more work is a follow-up issue, not a sub-issue")
})

test("C copies the parent's repo, so the sub-issue's agent works where the parent's branch is", async () => {
  const made = withSubs({ "10": { repo: "lab" } })
  const calls: Record<string, string>[] = []
  ;(made.store as any).createIssue = async (_t: unknown, _title: string, labels: Record<string, string>) => (calls.push(labels), null)
  await frame(120, 30, [...ON_PARENT, "C", "N", "e", "w", "return"], made)
  expect(calls).toEqual([{ parent: "10", repo: "lab" }])
})

test("C on a Home Needs-you row makes a sub-issue of its issue", async () => {
  const made = withSubs()
  const calls: Record<string, string>[] = []
  ;(made.store as any).createIssue = async (_t: unknown, _title: string, labels: Record<string, string>) => (calls.push(labels), null)
  const f = await frame(120, 30, ["C"], made)
  expect(f).toContain("New sub-issue of DEV-3 Message field keeps history")
  await frame(120, 30, ["C", "N", "e", "w", "return"], made)
  expect(calls).toEqual([{ parent: "3" }])
})

// ---- the issue keys on a Home Needs-you row (DEV-1249). Home's rows: DEV-3, DEV-4 (in review), then
// the project.

/** The App over `made`, with what it would do recorded instead of done. */
async function acting(made = filled(), width = 100, height = 24) {
  const did: string[] = []
  made.watcher.approve = async (i) => void did.push(`approve ${i.key}`)
  made.watcher.assign = async (i, profile) => (did.push(`assign ${profile} ${i.key}`), `starting ${profile} on ${i.key}`)
  made.watcher.review = async (i) => (did.push(`review ${i.key}`), true)
  made.watcher.openDiff = async (i) => void did.push(`diff ${i.key}`)
  made.store.setNeeds = async (id, needs) => (did.push(`needs ${id}: ${needs}`), null)
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width, height })
  const settle = async () => {
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await s.renderOnce()
    return s.captureCharFrame()
  }
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
      await s.renderOnce()
    }
    return settle()
  }
  /** Changes a message's labels as the live feed would. */
  const relabel = async (id: string, labels: Record<string, string>) => {
    const roots = (made.store as any).roots as Map<string, MessageView>
    const m = roots.get(id)!
    await act(async () => {
      roots.set(id, { ...m, labels: { ...m.labels, ...labels }, version: m.version + 100 } as MessageView)
      ;(made.store as any).changed()
    })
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
  const roots = (made.store as any).roots as Map<string, MessageView>
  const four = roots.get("4")!
  roots.set("4", { ...four, task: { state: "waiting", needs: ["3"] } } as unknown as MessageView)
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
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const two = roots.get("2")!
  const add = (id: string, text: string, labels: Record<string, string>, task: object = { state: "ready" }) =>
    roots.set(id, { ...two, id, text, labels: { project: "screen", ...labels }, task, version: 300 + Number(id) } as unknown as MessageView)
  for (const id of ["2", "3", "4", "5", "6"]) roots.delete(id)
  add("1103", "Message field keeps history", { status: "progress", agent: "claude", waiting: "you" })
  add("10219", "Add a sq function", { status: "review", review: "you" })
  add("10221", "Document sq in the README", { status: "todo" }, { state: "waiting", needs: ["1103"] })
  const reply = (id: string, text: string, labels: Record<string, string>) => [id, { ...two, id, text, labels, task: undefined, re: "10219", version: 400 + Number(id) }] as unknown as [string, MessageView]
  ;(made.store as any).threads.set("1103", new Map())
  ;(made.store as any).threads.set("10219", new Map([reply("40", "sq squares a number", { author: "claude", kind: "summary" }), reply("41", "**Approved** (review 1)", { author: "claude", kind: "review", verdict: "approve" })]))
  return made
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

test("a card's key keeps a space before its mark, and a tight mark still shows the verdict (DEV-1253)", async () => {
  const f = await frame(80, 24, ["b"], longKeys())
  console.log(f)
  expect(f).toMatch(/DEV-1103 ● you/)
  expect(f).toMatch(/DEV-10219 ● you ✓/)
  expect(f).toMatch(/DEV-10221 ⊘/)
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
  const store = new Store(config.teams)
  const roots = (store as any).roots as Map<string, MessageView>
  let n = 0
  const add = (id: string, text: string, labels: Record<string, string>, task = true) =>
    roots.set(id, { id, channel: "dev", text, re: null, labels, deleted: false, createdAt: new Date(Date.now() - 86400e3 + n * 60e3).toISOString(), version: ++n, author: null, by: { actor: "x" }, ...(task ? { task: { state: "ready" } } : {}) } as unknown as MessageView)
  for (let k = 0; k < reviews; k++) {
    add(`${100 + k}`, `Review R${k}.`, { status: "review", review: "you" })
    ;(store as any).threads.set(`${100 + k}`, new Map()) // read already, so nothing asks the board
  }
  for (let k = 0; k < turns; k++) add(`${200 + k}`, `Turn T${k}.`, { status: "progress", waiting: "you" })
  for (let k = 0; k < projects; k++) {
    add(`${300 + k}`, `Project P${k}.\nAbout A${k}.`, { kind: "project", project: `p${k}` }, false)
    add(`${400 + k}`, `Work ${k}`, { status: "todo", project: `p${k}` })
  }
  return { store, watcher: new Watcher(store) }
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
})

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

test("Home's selection stays on a row when rows go away (DEV-2384)", async () => {
  const made = busy(0, 3, 1)
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width: 80, height: 14 })
  await act(async () => void s.mockInput.pressKey("G"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  // Two are answered elsewhere: the list is one row and the project.
  const roots = (made.store as any).roots as Map<string, MessageView>
  await act(async () => {
    for (const id of ["201", "202"]) roots.delete(id)
    ;(made.store as any).changed()
  })
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("P0")
  await act(async () => void s.mockInput.pressKey("k"))
  await s.renderOnce()
  expect(homeRows(s.captureCharFrame()).on).toBe("T0")
  s.renderer.destroy()
})

// DEV-10120: a Done issue's brought-back agent answered; DEV-8's clear-up was refused.
function answeredDone() {
  const made = filled()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const done = (id: string, text: string, labels: Record<string, string>) => roots.set(id, { ...roots.get("5")!, id, text, labels: { project: "screen", status: "done", agent: "claude", ...labels }, version: 90 } as MessageView)
  done("7", "Add a .gitignore", { back: "yes", waiting: "you", "waiting.at": "2026-12-14T10:00:00Z" })
  done("8", "Combining marks", { leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T11:00:00Z" })
  ;(made.store as any).threads.set("7", new Map([["70", { ...roots.get("5")!, id: "70", re: "7", task: undefined, text: "One line in .gitignore.", labels: { author: "claude" } }]]))
  ;(made.store as any).threads.set("8", new Map())
  const wrote: { id: string; set: Record<string, string>; unset: string[] }[] = []
  const label = made.store.label.bind(made.store)
  ;(made.store as any).team = { label: async () => {} }
  made.store.label = async (id, set, unset = []) => (wrote.push({ id, set, unset }), label(id, set, unset))
  return { ...made, wrote }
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
  expect(made.wrote).toEqual([{ id: "7", set: { "seen.at": expect.any(String) }, unset: ["waiting", "waiting.at"] }])
  const home = await frame(100, 18, ["return", "escape"], made)
  expect(home).not.toContain("DEV-7")
  expect(home).toContain("DEV-8")
})

test("an answer that comes while its thread is open is seen at the next key, not before", async () => {
  const made = answeredDone()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const root = roots.get("7")!
  roots.set("7", { ...root, labels: { project: "screen", status: "done", agent: "claude", back: "yes", "turn.at": new Date().toISOString() } } as MessageView)
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width: 100, height: 18 })
  const press = (k: string) => act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
  for (const k of ["b", "l", "l", "l", "j", "return"]) (await press(k), await s.renderOnce())
  expect(s.captureCharFrame()).toContain("One line in .gitignore.")
  await act(async () => {
    roots.set("7", { ...root, version: 91 })
    ;(made.store as any).changed()
  })
  await s.renderOnce()
  expect(s.captureCharFrame()).toContain("claude answered")
  expect(made.wrote).toEqual([])
  await press("j")
  expect(made.wrote.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("an answer that comes while help covers its thread is seen once help closes, not at a key that scrolls it", async () => {
  const made = answeredDone()
  const roots = (made.store as any).roots as Map<string, MessageView>
  const root = roots.get("7")!
  const s = await testRender(<App store={made.store} watcher={made.watcher} config={config} />, { width: 100, height: 18 })
  const press = async (k: string) => {
    await act(async () => void (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
    await s.renderOnce()
  }
  await press("return") // the answer there now is read
  await press("?")
  made.wrote.length = 0
  await act(async () => {
    roots.set("7", { ...root, version: 99 })
    ;(made.store as any).changed()
  })
  await press("j")
  expect(made.wrote).toEqual([])
  await press("q")
  expect(made.wrote.map((w) => w.id)).toEqual(["7"])
  s.renderer.destroy()
})

test("the thread and the card of a Done issue that isn't cleared up say so", async () => {
  const f = await frame(80, 18, ["j", "return"], answeredDone())
  console.log(f)
  expect(f).toContain("not cleared up: its worktree has uncommitted changes")
  expect(await frame(120, 18, ["b"], answeredDone())).toContain("⚠ not cleared up")
})
