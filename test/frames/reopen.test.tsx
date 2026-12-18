// The screen reopens on the view it closed on (DEV-18135): one screen's keys, then a new screen over
// the same views.json, as cmd+j starts one. Home the first time, and when the view is gone.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import {
  dirname,
  join,
} from "node:path"
import { act } from "react"
import { testRender } from "@opentui/react/test-utils"
import { App } from "../../src/ui/app"
import { ViewPrefs } from "../../src/ui/view-prefs"
import {
  config,
  filled,
  old,
} from "./screen"

const file = () => join(mkdtempSync(join(tmpdir(), "reopen-")), "state", "views.json") // its folder not made yet

/** One screen from opening to closing: what it shows after `keys`. A new ViewPrefs, as a new process. */
async function screen(path: string, keys: string[] = [], made = filled()) {
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} views={new ViewPrefs(path)} />, { width: 120, height: 30 })
  await s.renderOnce()
  for (const k of keys) {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}
const top = (f: string) => f.split("\n")[0]!
const selected = (f: string, key: string) => new RegExp(`▌(?:\\S )?${key}\\b`).test(f)

test("the first time it opens at Home", async () => {
  expect(await screen(file())).toContain("Projects")
})

test("a board reopens with its card selected, and esc goes back to Home", async () => {
  const path = file()
  const closed = await screen(path, ["b", "l"])
  expect(selected(closed, "DEV-3")).toBe(true)
  const again = await screen(path)
  expect(again).toBe(closed)
  expect(await screen(path, ["escape"])).toContain("Projects")
})

test("a project's board reopens on its project and tab", async () => {
  const path = file()
  const closed = await screen(path, ["G", "return", "]"])
  expect(top(closed)).toContain("Board screen")
  expect(closed).toContain("DEV-6")
  expect(await screen(path)).toBe(closed)
})

test("a thread reopens, over the board it was opened from", async () => {
  const path = file()
  expect(top(await screen(path, ["b", "l", "return"]))).toContain("DEV-3")
  expect(top(await screen(path))).toContain("DEV-3")
  const back = await screen(path, ["escape"])
  expect(selected(back, "DEV-3")).toBe(true)
})

test("the search is kept", async () => {
  const path = file()
  await screen(path, ["b", "/", ..."empty", "return"])
  const again = await screen(path)
  expect(again).toContain("DEV-4")
  expect(again).not.toContain("DEV-2 ")
  expect(again).toContain("empty")
})

test("a selected sub-issue is still selected, its parent's fold open", async () => {
  const path = file()
  const made = () => {
    const m = filled()
    m.store.put(old("10", "A child of the README", { parent: "2", status: "todo" }))
    return m
  }
  expect(selected(await screen(path, ["b", "z", "o", "j"], made()), "DEV-10")).toBe(true)
  expect(selected(await screen(path, [], made()), "DEV-10")).toBe(true)
})

test("a view that no longer exists opens at Home; a filter value that is gone shows all", async () => {
  const path = file()
  mkdirSync(dirname(path))
  const filter = { milestone: null, parent: null, query: "", repo: "gone", state: null, team: "GONE" }
  const write = (stack: unknown) => writeFileSync(path, JSON.stringify({ flat: ["lab"], last: { card: "99", filter, home: "99", stack } }))
  for (const stack of [[{ kind: "home" }, { kind: "thread", id: "99" }], [{ kind: "board", project: "gone", tab: "board" }], [{ kind: "nonsense" }], "nonsense", []]) {
    write(stack)
    expect(await screen(path)).toContain("Projects")
  }
  write([{ kind: "home" }, { kind: "board", project: null, tab: "board" }])
  const board = await screen(path)
  expect(selected(board, "DEV-2")).toBe(true)
  expect(board).toContain("DEV-4")
  // Keeping the view leaves the flat choices in the file as they were, and zi leaves the view.
  expect(JSON.parse(readFileSync(path, "utf8")).flat).toEqual(["lab"])
  new ViewPrefs(path).set("screen", true)
  expect(new ViewPrefs(path).last?.stack).toHaveLength(2)
})
