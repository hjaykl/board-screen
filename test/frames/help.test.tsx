// The bottom line (the keys it offers in each view, and its notes) and ?, the help over every view.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { message } from "../fakes"
import { t } from "../../src/ui/theme"
import { RGBA } from "@opentui/core"
import {
  ago,
  config,
  filled,
  frame,
  HOUR,
} from "./screen"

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
      const end = await frame(w, h, [...keys, "?", ...Array(250).fill("j")]) // past Help's end at 40×12, which grows with every key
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
    const help = await frame(w, 260, ["?"]) // tall enough for Writing, the last section, at 40 columns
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

test("r's highlight shows its own keys on the bottom line", async () => {
  const made = filled()
  made.store.relabel("4", { parent: "2" })
  const f = await frame(100, 20, ["j", "return", "r"], made)
  expect(f).toContain("r next · enter opens it · esc lets go")
})

test("an assigned issue still in Todo offers its planning keys, not an agent's", async () => {
  const made = filled()
  made.store.relabel("2", { agent: "claude" })
  const f = await frame(100, 16, ["b", "return"], made)
  expect(f).toContain("A assign · i write · B blockers · C sub-issue · < > move · ? keys")
})
