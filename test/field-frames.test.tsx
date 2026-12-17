// The message field on screen: the @ and / suggestion lists, and up for an earlier message.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../src/ui/app"
import { Actions } from "../src/actions"
import { Watcher } from "../src/watch"
import { History } from "../src/field"
import type { Config } from "../src/config"
import {
  FakeStore,
  task,
} from "./fakes"

const config: Config = {
  cwd: "/tmp",
  defaultProfile: "claude",
  keeper: "claude",
  lead: "claude",
  log: { channel: "log", export: null },
  profiles: { claude: { agent: "claude" }, pi: { agent: "pi" } },
  repos: {},
  reviewer: "claude",
  teams: [{ channel: "dev", key: "DEV", name: "Dev" }],
  testSlots: 3,
}

function filled() {
  const store = new FakeStore([
    task("3", { status: "todo", agent: "claude" }, { text: "Message field keeps history" }),
    task("12", { status: "todo" }, { text: "Backlog view" }),
    task("14", { status: "done" }, { text: "Board loads" }),
  ])
  store.open("3")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

// Opens DEV-3's thread from the board and starts writing, then runs the steps.
async function writing(steps: (string | { type: string })[], history = new History(null)) {
  const { store, watcher, actions } = filled()
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} history={history} />, { width: 90, height: 20 })
  const press = async (k: string | { type: string }) => {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else if (k === "refused") while (!watcher.error) await new Promise((r) => setTimeout(r, 5)) // git answers in the background
      else if (k === "tab") s.mockInput.pressTab()
      else if (k === "up" || k === "down") s.mockInput.pressArrow(k)
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  for (const k of ["b", "return", "i", ...steps]) await press(k)
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

test("@ opens a list of issues and agents above the field; tab takes one", async () => {
  const open = await writing([{ type: "ask @ba" }])
  console.log(open)
  expect(open).toContain("@DEV-12")
  expect(open).toContain("Backlog view")
  const taken = await writing([{ type: "ask @ba" }, "tab"])
  expect(taken).toContain("ask @DEV-12")
  expect(taken).not.toContain("Board loads")
})

test("/ lists the screen's commands and the agent's; esc closes the list but not the field", async () => {
  const open = await writing([{ type: "/" }])
  console.log(open)
  expect(open).toContain("/move <status>")
  expect(open).toContain("/model <model>")
  const closed = await writing([{ type: "/" }, "escape"])
  expect(closed).not.toContain("/move <status>")
  expect(closed).toContain("esc stop typing") // still writing
})

test("up brings back the last message sent, down the draft", async () => {
  const h = new History(null)
  h.add("an earlier message")
  const up = await writing([{ type: "draft" }, "up"], h)
  expect(up).toContain("an earlier message")
  expect(up).not.toContain("draft")
  const h2 = new History(null)
  h2.add("an earlier message")
  const down = await writing([{ type: "draft" }, "up", "down"], h2)
  expect(down).toContain("draft")
  expect(down).not.toContain("an earlier message")
})

test("enter on a suggestion takes it instead of sending", async () => {
  const f = await writing([{ type: "/mo" }, "down", "return"])
  expect(f).toContain("/model")
})

// DEV-10450: a command isn't a message, so the next key is the issue's, not a letter in the field.
test("a /command leaves typing: /review that's refused says why, and the keys are the thread's again", async () => {
  const f = await writing([{ type: "/review " }, "return", "refused"])
  expect(f).toContain("✕ DEV-3's folder isn't a git repo, so there's no diff to review")
  const after = await writing([{ type: "/review " }, "return", "refused", "j"])
  expect(after).toContain("A assign · i write") // not "enter send": the keys are the thread's
})

test("a command that can't be read stays to be fixed, and the next key clears its note", async () => {
  const bad = await writing([{ type: "/move nonsense" }, "return"])
  expect(bad).toContain("✕ move to what?")
  expect(bad).toContain("/move nonsense")
  const fixing = await writing([{ type: "/move nonsense" }, "return", { type: "x" }])
  expect(fixing).not.toContain("move to what?")
  expect(fixing).toContain("/move nonsensex")
  expect(fixing).toContain("esc stop typing")
})

test("/review typed in full runs on the first enter; /move still takes its suggestion first (DEV-10160)", async () => {
  const f = await writing([{ type: "/review" }, "return", "refused"])
  expect(f).toContain("✕ DEV-3")
  const move = await writing([{ type: "/move" }, "return"])
  expect(move).toContain("/move ")
  expect(move).not.toContain("✕ move to what?")
})
