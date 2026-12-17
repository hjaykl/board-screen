// n: an entry in today's log from the screen (DEV-133), as text frames over the fake board.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { Actions } from "../src/actions"
import type { Config } from "../src/config"
import { App } from "../src/ui/app"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  project,
  task,
} from "./fakes"

const config: Config = {
  cwd: "/tmp",
  defaultProfile: "claude",
  keeper: "claude",
  lead: "claude",
  log: { channel: "log", export: null },
  profiles: { claude: { agent: "claude" } },
  repos: {},
  reviewer: "claude",
  teams: [{ channel: "dev", key: "DEV", name: "Dev" }],
  testSlots: 3,
}

function filled() {
  const store = new FakeStore([project("1", "screen", {}, { text: "Board screen\nThe TUI" }), task("2", { project: "screen", status: "todo" }, { text: "Write the README" }), task("3", { parent: "2", status: "todo" }, { text: "A sub-issue" })], { nextId: 10 })
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

type Key = string | { type: string }

/** The screen after `keys`, and each frame along the way. */
async function screen(keys: Key[], made = filled()) {
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width: 100, height: 20 })
  const frames: string[] = []
  for (const k of keys) {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
      await new Promise((r) => setTimeout(r, 10))
    })
    await s.renderOnce()
    frames.push(s.captureCharFrame())
  }
  s.renderer.destroy()
  return { frames, last: frames.at(-1)!, store: made.store }
}

/** What was logged: each entry's text and labels. */
const logged = (store: FakeStore) => store.board.wrote("reply").map((r) => [r.text, r.labels])

test("n on Home opens the log's field (in the selected project's row's project); enter logs it in today's thread, and the field closes", async () => {
  const { frames, last, store } = await screen(["n", { type: "/decision drop the peek line" }, "return"])
  console.log(frames[0])
  expect(frames[0]).toContain("In today's log · screen: a note, a meeting, a decision")
  expect(frames[0]).toContain("enter logs it · /meeting /decision /done first · ctrl+g editor · esc cancel")
  console.log(last)
  expect(logged(store)).toEqual([["drop the peek line", { entry: "decision", project: "screen" }]])
  expect(store.board.wrote("post")).toEqual([expect.objectContaining({ channel: "log", labels: { kind: "log", day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) } })])
  expect(last).toContain("decision logged in today's log · screen")
  expect(last).not.toContain("In today's log:")
})

test("n in an issue's thread, or its sub-issue's, logs it in the issue's project", async () => {
  const sub = await screen(["b", "z", "o", "j", "return", "n", { type: "picked the layout" }, "return"])
  console.log(sub.frames.at(-3))
  expect(sub.frames.at(-3)).toContain("In today's log · screen:")
  expect(logged(sub.store)).toEqual([["picked the layout", { entry: "note", project: "screen" }]])
  expect(sub.last).toContain("noted in today's log · screen")
})

test("n on a project's view logs it in the project; on all issues, in none", async () => {
  const proj = await screen(["j", "return", "n", { type: "x" }, "return"])
  expect(logged(proj.store)).toEqual([["x", { entry: "note", project: "screen" }]])
  const all = await screen(["b", "n", { type: "y" }, "return"])
  expect(all.frames[1]).toContain("In today's log: a note")
  expect(logged(all.store)).toEqual([["y", { entry: "note" }]])
})

test("esc, or enter on an empty field, logs nothing", async () => {
  const esc = await screen(["n", { type: "never mind" }, "escape"])
  expect(esc.store.board.writes).toEqual([])
  expect(esc.last).not.toContain("In today's log")
  const empty = await screen(["n", "return"])
  expect(empty.store.board.writes).toEqual([])
  expect(empty.last).not.toContain("In today's log")
})

test("an entry the board refuses stays in the field, saying why", async () => {
  const made = filled()
  made.store.board.refuse("post", "no access to log")
  const { last, store } = await screen(["n", { type: "kept" }, "return"], made)
  console.log(last)
  expect(store.board.writes).toEqual([])
  expect(last).toContain("not logged:")
  expect(last).toContain("no access to log")
  expect(last).toContain("kept") // still in the field
  expect(last).toContain("In today's log")
})

test("n on Home with to-dos: a project's row logs in that project, a to-do's row in the to-do's (DEV-160)", async () => {
  // Two projects and a to-do of beta's: Home's rows are the to-do, Alpha, Beta.
  const made = () => {
    const store = new FakeStore(
      [project("1", "alpha", {}, { text: "Alpha" }), project("2", "beta", {}, { text: "Beta" }), task("3", { project: "alpha", status: "todo" }), task("4", { project: "beta", status: "todo" }), task("5", { kind: "todo", assignee: "jacob", project: "beta" }, { text: "Ask Sam" })],
      { nextId: 10 },
    )
    const watcher = new Watcher(store)
    return { store, watcher, actions: new Actions(store, watcher) }
  }
  const projectOf = async (keys: Key[]) => logged((await screen([...keys, "n", { type: "a note" }, "return"], made())).store)[0]![1]
  expect(await projectOf([])).toEqual({ entry: "note", project: "beta" }) // the to-do's own
  expect(await projectOf(["j"])).toEqual({ entry: "note", project: "alpha" })
  expect(await projectOf(["j", "j"])).toEqual({ entry: "note", project: "beta" })
})
