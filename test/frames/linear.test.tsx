// Linear: importing an issue (I, DEV-13114), and a question about an imported one (DEV-13125).
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import type { Config } from "../../src/config"
import {
  at,
  fakeIssue,
  FakeLinearApi,
  SAM,
  uuid,
} from "../fake-linear"
import {
  acting,
  ago,
  config,
  filled,
  HOUR,
  old,
} from "./screen"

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
  const reader = o.slow ? { issue: (ref: string) => new Promise<void>((r) => waiting.push(r)).then(() => real.issue(ref)), milestones: (id: string) => real.milestones(id), projects: (name: string) => real.projects(name) } : real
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
