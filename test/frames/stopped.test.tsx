// An agent that stopped or is stuck: what its row, card and thread say, and bringing it back.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import {
  config,
  filled,
  frame,
  stuck,
} from "./screen"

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

test("an agent whose process has gone is in Needs you as soon as its card says stopped, not at work (DEV-18131)", async () => {
  const made = stopped(false)
  // Before the first look nothing is listed, so nobody is called dead.
  expect(made.watcher.dead().size).toBe(0)
  made.watcher.see([])
  const home = await frame(120, 24, [], made)
  expect(home).toMatch(/DEV-3\s+Message field keeps history\s+tab gone · A re-assign/)
  expect(home).not.toContain("nothing needs you")
  expect(home).not.toContain("agent at work")
  expect(await frame(120, 16, ["b"], made)).toMatch(/DEV-3\s+✕ stopped/)
  // Its turn still open, as when its tab has just opened and Rex hasn't listed it yet: not dead.
  made.store.relabel("3", { "turn.at": new Date().toISOString() })
  expect(made.watcher.dead().size).toBe(0)
  // Listed again: it's back.
  made.store.relabel("3", { "turn.at": undefined })
  expect(made.watcher.dead().size).toBe(1)
  made.watcher.see([{ block_id: "block:closed", session_id: "s", agent: "claude", state: "idle" }])
  expect(made.watcher.dead().size).toBe(0)
})

test("an agent that didn't start says why on Home, its card and its thread (DEV-18131)", async () => {
  const made = filled()
  made.store.relabel("2", { agent: "claude", start: "failed", "start.at": new Date().toISOString(), "start.why": "npm error no lockfile" })
  expect(await frame(120, 24, [], made)).toMatch(/DEV-2\s+Write the README\s+✕ no start: npm error no lockfile/)
  expect(await frame(160, 16, ["b"], made)).toMatch(/DEV-2\s+✕ npm error no lockfile/)
  // Where the reason doesn't fit whole, the card says what is wrong and Home starts the reason.
  expect(await frame(80, 16, ["b"], made)).toMatch(/DEV-2\s+✕ no start/)
  expect(await frame(80, 24, [], made)).toContain("✕ no start: npm error")
  expect(await frame(120, 18, ["b", "return"], made)).toContain("✕ claude didn't start: npm error no lockfile · A tries again")
})
