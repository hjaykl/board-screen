// The screen's frames at fixed sizes, with a board filled by hand (no network, no Rex).
import { expect, test } from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import type { MessageView } from "@vercel/board"
import { App } from "../src/ui/app"
import { Store } from "../src/store"
import { Watcher } from "../src/watch"
import type { Config } from "../src/config"

process.env.BOARD_URL ??= "http://127.0.0.1:9/api/board"
process.env.BOARD_TOKEN ??= "test"
const config: Config = { teams: [{ channel: "dev", key: "DEV", name: "Dev" }], profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", repos: {}, cwd: "/tmp" }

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
  ])
    roots.set(x.id, x)
  ;(store as any).threads.set("3", new Map())
  return { store, watcher: new Watcher(store, config.profiles) }
}

async function frame(width: number, height: number, keys: string[] = []) {
  const { store, watcher } = filled()
  const s = await testRender(<App store={store} watcher={watcher} config={config} />, { width, height })
  for (const k of keys) {
    await act(async () => (k === "return" ? s.mockInput.pressEnter() : s.mockInput.pressKey(k)))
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

test("the board at 120 columns is four columns; at 60 it is one grouped list", async () => {
  const wide = await frame(120, 16, ["b"])
  console.log(wide)
  expect(wide).toMatch(/Todo.*In Progress.*In Review.*Done/)
  const narrow = await frame(60, 20, ["b"])
  console.log(narrow)
  expect(narrow).not.toMatch(/Todo.*In Progress/)
  expect(narrow).toContain("● you")
})

test("an issue's thread has its status line and the message field", async () => {
  const f = await frame(80, 18, ["b", "l", "return"])
  console.log(f)
  expect(f).toContain("your turn")
  expect(f).toContain("Message claude")
})
