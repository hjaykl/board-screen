// Writing to the lead (DEV-149): `i` in the lead's view opens the message field every thread has (↑
// history, @ issues, ctrl+g), enter posts what he wrote in the lead's thread, and the view draws it with
// what comes of it: the answer, the run coming, or the run that ended without one.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { History } from "../../src/field"
import { App } from "../../src/ui/app"
import {
  type Labels,
  message,
  project,
} from "../fakes"
import {
  ago,
  config,
  filled,
  frame,
  HOUR,
} from "./screen"

const MIN = 60e3

/** The board with the lead's thread (#20), its focus note, its root's labels, and its replies ([id, text,
 *  labels, how old]): the lead's have author=lead, his none. */
function withLead(o: { labels?: Labels; replies?: [string, string, Labels, number][] } = {}) {
  const made = filled()
  made.store.put(
    { ...project("20", "x"), text: "board screen this week", labels: { kind: "lead", "focus.at": ago(3 * 24 * HOUR), ...o.labels } },
    ...(o.replies ?? []).map(([id, text, labels, age]) => message(id, "20", text, labels, { createdAt: ago(age) })),
  )
  made.store.open("20")
  return made
}

/** The App over `made`, keys pressed ({ type } types text); `edit` stands in for $EDITOR. */
async function view(made = withLead(), o: { width?: number; height?: number; edit?: (text: string) => string } = {}) {
  const history = new History()
  const s = await testRender(
    <App actions={made.actions} config={config} editor={async (text) => (o.edit ? o.edit(text) : text)} history={history} store={made.store} watcher={made.watcher} />,
    { width: o.width ?? 80, height: o.height ?? 24 },
  )
  const press = async (...keys: (string | { type: string })[]) => {
    for (const k of keys) {
      await act(async () => {
        if (typeof k !== "string") await s.mockInput.typeText(k.type)
        else if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50))
        } else if (k === "return") s.mockInput.pressEnter()
        else if (k === "up") s.mockInput.pressArrow("up")
        else if (k === "ctrl+g") s.mockInput.pressKey("g", { ctrl: true })
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    await act(async () => new Promise((r) => setTimeout(r, 30))) // the board answers in the background
    await s.renderOnce()
    return s.captureCharFrame()
  }
  return { press, history, end: () => s.renderer.destroy() }
}

test("the lead's view has the message field at its bottom; i opens it, with a writing line of its own", async () => {
  for (const width of [80, 120]) {
    const shut = await frame(width, 24, ["L"], withLead())
    console.log(shut)
    expect(shut).toContain("Write to the lead…  (i)")
    expect(shut.split("\n").at(-2)).toContain("i write · u what's next")
    const v = await view(withLead(), { width })
    const f = await v.press("L", "i")
    v.end()
    console.log(f)
    // A thread's line without its / commands, which are an issue's.
    expect(f.split("\n").at(-2)!.trim()).toBe("enter send · @ mention · ctrl+g editor · ↑ earlier · esc stop typing")
  }
})

test("enter posts what he wrote in the lead's thread, as his; it shows there, with the run it starts coming", async () => {
  const made = withLead({ replies: [["21", "Start the machines work.", { author: "lead" }, 2 * HOUR]] })
  const v = await view(made)
  const f = await v.press("L", "i", { type: "why not the to-dos first?" }, "return")
  const next = await v.press({ type: "and" })
  v.end()
  console.log(f)
  expect(made.store.posted.map((p) => [p.id, p.text, p.labels ?? {}])).toEqual([["20", "why not the to-dos first?", {}]])
  const lines = f.split("\n")
  const at = (s: string) => lines.findIndex((l) => l.includes(s))
  expect(at("why not the to-dos first?")).toBeGreaterThan(at("Start the machines work."))
  expect(at("◌ the lead answers once the runner starts it")).toBeGreaterThan(at("why not the to-dos first?"))
  expect(f).toContain("posted: the lead answers it in its thread")
  // The field is empty again, and still open for the next.
  expect(f).not.toMatch(/▌ *why not the to-dos first\?/)
  expect(next).toMatch(/▌and +\n/)
})

test("refused, what he wrote stays in the field and the line says why", async () => {
  const made = withLead()
  made.actions.writeLead = async () => ({ refused: "not posted: the board is unreachable" })
  const v = await view(made)
  const f = await v.press("L", "i", { type: "why not the to-dos first?" }, "return")
  v.end()
  console.log(f)
  expect(f).toContain("✕ not sent to the lead: not posted: the board is unreachable")
  expect(f).toContain("why not the to-dos first?")
})

test("the field is a thread's: ↑ brings back what he sent, @ suggests issues, ctrl+g writes in $EDITOR, esc stops typing", async () => {
  const made = withLead()
  const v = await view(made, { edit: (text) => `${text}, and why` })
  await v.press("L", "i", { type: "first" }, "return")
  expect(v.history.older("")).toBe("first")
  const up = await v.press("up")
  expect(up).toMatch(/▌first/)
  await v.press("escape", "i") // a fresh field: esc keeps what it holds
  const at = await v.press({ type: " @DEV-" })
  console.log(at)
  expect(at).toContain("@DEV-2")
  expect(at).toContain("Write the README")
  const slash = await v.press("escape", { type: " /" })
  expect(slash).not.toContain("/move") // no screen commands here
  const edited = await v.press("ctrl+g")
  v.end()
  expect(edited).toContain(", and why")
})

test("his messages and the lead's answers, drawn as a thread's; nothing under them once he is answered", async () => {
  const made = withLead({
    labels: { "lead.asked": "22", "lead.at": ago(30 * MIN), "lead.posted": ago(30 * MIN) },
    replies: [
      ["21", "Start the machines work.", { author: "lead" }, 2 * HOUR],
      ["22", "why not the to-dos first?", {}, HOUR],
      ["23", "They wait on DEV-3, which the machines work frees.", { author: "lead", answers: "22" }, 30 * MIN],
    ],
  })
  for (const width of [80, 120]) {
    const f = await frame(width, 24, ["L"], made)
    console.log(f)
    const lines = f.split("\n")
    const at = (s: string) => lines.findIndex((l) => l.includes(s))
    expect(at("Start the machines work.")).toBeLessThan(at("why not the to-dos first?"))
    expect(at("why not the to-dos first?")).toBeLessThan(at("They wait on DEV-3"))
    expect(f).toMatch(/lead {2}30m/)
    expect(f).not.toContain("◌ the lead answers")
    expect(f).not.toContain("✕")
  }
})

test("while the lead answers him: its working line, not the coming one", async () => {
  const made = withLead({
    labels: { "lead.asked": "22", "lead.at": ago(MIN), "lead.block": "block:L", "lead.opened": ago(MIN) },
    replies: [["22", "why not the to-dos first?", {}, 2 * MIN]],
  })
  made.watcher.see([{ block_id: "block:L", session_id: "s", state: "working", agent: "claude" }])
  const f = await frame(80, 24, ["L"], made)
  console.log(f)
  expect(f).toMatch(/the lead is working · 1m/)
  expect(f).not.toContain("◌ the lead answers")
})

test("a run that ended without answering him: he is told under what he wrote, and that u asks again with it", async () => {
  const made = withLead({
    labels: { "lead.asked": "22", "lead.at": ago(10 * MIN), "lead.failed": "1" },
    replies: [["22", "why not the to-dos first?", {}, 11 * MIN]],
  })
  for (const width of [80, 120]) {
    const f = await frame(width, 24, ["L"], made)
    console.log(f)
    const lines = f.split("\n")
    const at = (s: string) => lines.findIndex((l) => l.includes(s))
    expect(at("✕ the lead didn't answer you")).toBeGreaterThan(at("why not the to-dos first?"))
    expect(f).toContain("u asks again, with what you wrote")
    expect(f).not.toContain("✕ its last run ended") // the line about him, not the run's own
  }
})

test("while its run is starting (its start on the board, its tab not open yet): still coming, not failed (review 1)", async () => {
  const made = withLead({
    labels: { "lead.at": ago(5e3), "lead.facts": "abc" },
    replies: [["22", "why not the to-dos first?", {}, 10e3]],
  })
  const f = await frame(80, 24, ["L"], made)
  console.log(f)
  expect(f).toContain("◌ the lead answers once the runner starts it")
  expect(f).not.toContain("✕")
})
