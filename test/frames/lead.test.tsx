// The lead's view (DEV-16997): `L` from anywhere and esc back, the focus note and its age, the lead's
// answers, `u` asking it, its run at work or failed, and `e` writing the note. Writing to it with `i`
// (DEV-149) is test/frames/lead-write.test.tsx's.
import {
  expect,
  test,
} from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { t } from "../../src/ui/theme"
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
  typed,
} from "./screen"

const DAY = 24 * HOUR

/** The board with the lead's thread (#20): its focus note (none when null), its root's labels, and its
 *  answers ([id, text, how old]). */
function withLead(o: { focus?: string | null; labels?: Labels; answers?: [string, string, number][] } = {}) {
  const made = filled()
  const focus = o.focus === undefined ? "board screen this week; lab only if something breaks" : o.focus
  made.store.put(
    { ...project("20", "x"), text: focus ?? "(no focus note yet)", labels: { kind: "lead", ...(focus ? { "focus.at": ago(3 * DAY) } : {}), ...o.labels } },
    ...(o.answers ?? []).map(([id, text, age]) => message(id, "20", text, { author: "lead" }, { createdAt: ago(age) })),
  )
  made.store.open("20")
  return made
}

const ANSWERS: [string, string, number][] = [
  ["21", "Start the machines work: it is the only thing your focus names that nobody is on.", 2 * DAY],
  ["22", "Nothing to add.", 5 * HOUR],
  ["23", "v1's dress rehearsal can't begin until you review **DEV-4**. See https://example.com/v1", HOUR],
]

/** The App over `made`, keys pressed, and what it would do recorded; `edit` stands in for $EDITOR. */
async function lead(made = withLead(), o: { width?: number; height?: number; edit?: (text: string) => string | null } = {}) {
  const edited: string[] = []
  const copied: string[] = []
  const opened: string[] = []
  const editor = async (text: string) => (edited.push(text), o.edit ? o.edit(text) : text)
  const s = await testRender(
    <App
      actions={made.actions}
      clipboard={(x) => copied.push(x) > 0}
      config={config}
      editor={editor}
      openUrl={(u) => opened.push(u) > 0}
      store={made.store}
      watcher={made.watcher}
    />,
    { width: o.width ?? 80, height: o.height ?? 24 },
  )
  const settle = async () => {
    await act(async () => new Promise((r) => setTimeout(r, 20)))
    await s.renderOnce()
    return s.captureCharFrame()
  }
  const press = async (...keys: (string | { type: string })[]) => {
    for (const k of keys) {
      await act(async () => {
        if (typeof k !== "string") await s.mockInput.typeText(k.type)
        else if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50))
        } else if (k === "return") s.mockInput.pressEnter()
        else if (k === "tab") s.mockInput.pressTab()
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    return settle()
  }
  return { press, edited, copied, opened, spans: () => s.captureSpans(), end: () => s.renderer.destroy() }
}

test("L opens the lead's view: no focus note and no answers yet, at 80×24 and 120", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 24, ["L"])
    console.log(f)
    const lines = f.split("\n")
    expect(lines[0]).toMatch(/^ Lead /)
    expect(lines[1]).toBe(" Focus  No focus note yet · e writes one".padEnd(width))
    expect(f).toContain("No answers yet · u asks the lead what's next · i writes to it")
    expect(f).toContain("i write · u what's next · e focus · { } messages · y copy · esc back · ? keys")
  }
})

test("a focus note, with its age; the answers newest last, drawn as a thread's messages", async () => {
  for (const width of [80, 120]) {
    const f = await frame(width, 24, ["L"], withLead({ answers: ANSWERS }))
    console.log(f)
    const lines = f.split("\n")
    expect(lines[1]).toMatch(/^ Focus {2}board screen this week; lab only if something breaks +3d · e $/)
    expect(lines[1]!.length).toBe(width)
    expect(f).not.toContain("No answers yet")
    const at = (s: string) => lines.findIndex((l) => l.includes(s))
    expect(at("Start the machines work")).toBeGreaterThan(0)
    expect(at("Start the machines work")).toBeLessThan(at("Nothing to add."))
    expect(at("Nothing to add.")).toBeLessThan(at("dress rehearsal"))
    expect(f).toMatch(/lead {2}2d/)
    expect(f).toMatch(/lead {2}1h/)
    expect(f).not.toContain("**DEV-4**") // Markdown, as in a thread
  }
})

test("a long focus note keeps its line breaks and a few lines; the rest is cut", async () => {
  const note = "The work laptop by Monday\n" + "then the lead's morning, ".repeat(20)
  const f = await frame(80, 24, ["L"], withLead({ focus: note }))
  console.log(f)
  const lines = f.split("\n")
  expect(lines[1]).toMatch(/^ Focus {2}The work laptop by Monday +3d · e $/)
  expect(lines[2]).toMatch(/^ {8}then the lead's morning/)
  // 5 lines in all at 24 rows, the last cut, then the blank line before the answers.
  expect(lines.slice(2, 6).every((l) => /^ {8}\S/.test(l))).toBe(true)
  expect(lines[5]).toMatch(/…\s*$/)
  expect(lines[6]!.trim()).toBe("")
})

test("a focus note over a week old has its age in Jacob's colour; a newer one's is dim", async () => {
  const ageFg = async (days: number) => {
    const l = await lead(withLead({ labels: { "focus.at": ago(days * DAY) } }))
    const f = await l.press("L")
    const line = l.spans().lines[1]!.spans
    l.end()
    expect(f).toContain(`${days}d · e`)
    return line.find((x) => x.text.includes(`${days}d`))!.fg
  }
  const old = await ageFg(9)
  const fresh = await ageFg(3)
  if (t.you) {
    expect(old).toEqual(RGBA.fromHex(t.you))
    expect(fresh).toEqual(RGBA.fromHex(t.dim!))
  }
})

test("u asks the lead, as `issue lead` does; while it is at it, u says so", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { pending } = await import("../../src/requests")
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  try {
    expect(await frame(80, 24, ["L", "u"])).toContain("asked the lead what's next")
    expect(pending(dir).map((q) => q.req)).toEqual([{ kind: "lead" }])
    const busy = withLead({ labels: { "lead.at": ago(60e3), "lead.block": "block:L", "lead.opened": ago(55e3) } })
    busy.watcher.see([{ block_id: "block:L", session_id: "s", state: "working", agent: "claude" }])
    expect(await frame(80, 24, ["L", "u"], busy)).toContain("the lead is already at it")
    expect(pending(dir)).toHaveLength(1)
  } finally {
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

test("while the lead works: the working line and its live steps under the answers, as in a thread", async () => {
  const made = withLead({ answers: ANSWERS.slice(0, 1), labels: { "lead.at": ago(2 * 60e3), "lead.block": "block:L", "lead.opened": ago(110e3) } })
  made.watcher.see([{ block_id: "block:L", session_id: "s", state: "working", agent: "claude" }])
  const thinking = await frame(80, 24, ["L"], made)
  console.log(thinking)
  expect(thinking).toContain("Thinking…")
  expect(thinking).toMatch(/⠋ the lead is working · 2m/)
  expect(thinking).not.toContain("No answers yet")
  made.watcher["stepsOf"].set("block:L", [{ done: true, text: "issue show DEV-12732" }])
  const f = await frame(120, 24, ["L"], made)
  console.log(f)
  const lines = f.split("\n")
  const at = (s: string) => lines.findIndex((l) => l.includes(s))
  expect(at("✓ issue show DEV-12732")).toBeGreaterThan(at("Start the machines work"))
  expect(at("the lead is working")).toBe(at("✓ issue show DEV-12732") + 1)
  // Stopped at a question in its tab: that, in place of the spinner.
  made.watcher.see([{ block_id: "block:L", session_id: "s", state: "blocked", agent: "claude", msg: "Allow issue show?" }])
  expect(await frame(80, 24, ["L"], made)).toContain("⚠ the lead waits in its tab: Allow issue show?")
})

test("a run that failed says so under the answers, and that u asks again", async () => {
  const one = await frame(80, 24, ["L"], withLead({ answers: ANSWERS.slice(0, 1), labels: { "lead.at": ago(HOUR), "lead.failed": "1" } }))
  console.log(one)
  expect(one).toContain("✕ its last run ended without an answer · u asks again")
  const three = await frame(120, 24, ["L"], withLead({ labels: { "lead.at": ago(HOUR), "lead.failed": "3" } }))
  console.log(three)
  expect(three).toContain("✕ its last 3 runs ended without an answer, so it runs again only when you ask · u asks again")
  expect(three).toContain("No answers yet")
})

test("{ } focus an answer, y copies it (else the newest), gx opens its link", async () => {
  const l = await lead(withLead({ answers: ANSWERS }), { width: 120 })
  await l.press("L", "y")
  expect(l.copied).toEqual([ANSWERS[2]![1]])
  const f = await l.press("{", "{", "y")
  expect(l.copied[1]).toBe(ANSWERS[1]![1])
  expect(f).toMatch(/▌lead {2}5h/)
  expect(await l.press("g", "x")).toContain("this answer has no link · { } focuses another")
  await l.press("}", "g", "x")
  expect(l.opened).toEqual(["https://example.com/v1"])
  // esc lets go of the answer first, then goes back.
  expect(await l.press("escape")).not.toContain("▌lead")
  expect(await l.press("escape")).toMatch(/^ Home/)
  l.end()
})

test("L from Home, a board, a thread and the split, and esc back to where he was", async () => {
  const back = async (keys: string[], where: RegExp) => {
    const l = await lead()
    const before = await l.press(...keys)
    expect(before).toMatch(where)
    expect(await l.press("L")).toMatch(/^ Lead /)
    const after = await l.press("escape")
    l.end()
    expect(after).toMatch(where)
    expect(after.split("\n")[0]).toBe(before.split("\n")[0])
  }
  await back([], /^ Home/)
  await back(["b"], /^ All issues/)
  await back(["return"], /^ DEV-3 {2}Message field/)
  await back(["b", "s"], /tab thread · s zoom/)
  // The split with the thread's pane focused: one esc gives it back as it was, the keys on the thread
  // (review 1), and q does the same.
  for (const leave of ["escape", "q"]) {
    const l = await lead(withLead(), { width: 100, height: 30 })
    const before = await l.press("b", "s", "tab")
    expect(await l.press("L")).toMatch(/^ Lead /)
    expect(await l.press(leave)).toBe(before)
    l.end()
  }
  // L in the lead's view stays there: esc still goes back once.
  const l = await lead()
  await l.press("b", "L", "L")
  expect(await l.press("escape")).toMatch(/^ All issues/)
  l.end()
})

test("e writes the focus note in $EDITOR and sets it as `issue focus` does; refused, the next e opens what he wrote", async () => {
  const none = await lead(withLead({ focus: null }), { edit: () => "the machines work, then v1" })
  const f = await none.press("L", "e")
  expect(none.edited).toEqual([""])
  expect(f).toContain("your focus note is set")
  expect(f).toMatch(/Focus {2}the machines work, then v1 +\d+s · e/)
  none.end()

  // Saved as it was: nothing is written.
  const same = withLead()
  const kept = await lead(same)
  expect(await kept.press("L", "e")).toContain("your focus note is as it was")
  expect(same.store.board.wrote("edit")).toHaveLength(0)
  kept.end()

  // Too long: refused, and the next e starts from what he wrote.
  const long = "x".repeat(501)
  const over = await lead(withLead(), { edit: (text) => (text.startsWith("x") ? "shorter now" : long) })
  expect((await over.press("L", "e")).replace(/\s+/g, " ")).toContain("✕ a focus note is at most 500 characters, and this is 501 · e opens what you wrote")
  expect(await over.press("e")).toContain("your focus note is set")
  expect(over.edited).toEqual(["board screen this week; lab only if something breaks", long])
  over.end()
})

test("L over a thread keeps what its field holds: back in it after esc, zoomed or in the split (review 1)", async () => {
  const zoomed = await typed(80, 24, ["return", "i", { type: "half a message" }, "escape", "L", "escape"], withLead())
  console.log(zoomed)
  expect(zoomed).toMatch(/^ DEV-3 {2}Message field/)
  expect(zoomed).toContain("half a message")
  const split = await typed(100, 30, ["b", "s", "tab", "i", { type: "half a message" }, "escape", "L", "escape"], withLead())
  expect(split).toContain("half a message")
  // Left for somewhere else, the draft goes, as leaving a thread with esc drops it.
  expect(await typed(80, 24, ["return", "i", { type: "half a message" }, "escape", "L", "g", "h", "return"], withLead())).not.toContain("half a message")
})

test("L starts a fresh look: an answer focused last time isn't, so y copies the newest", async () => {
  const l = await lead(withLead({ answers: ANSWERS }), { width: 120 })
  await l.press("L", "{", "{", "q", "L", "y")
  expect(l.copied).toEqual([ANSWERS[2]![1]])
  l.end()
})

test("a message on its way when L opens doesn't come back into the field once the board takes it; refused, it does (review 2)", async () => {
  for (const answer of ["sent", { refused: "the board is unreachable" }] as const) {
    const made = withLead()
    const sent: string[] = []
    let take = () => {}
    made.actions.message = (_i, text) => (sent.push(text), new Promise((r) => (take = () => r(answer))))
    const l = await lead(made, { width: 100, height: 30 })
    await l.press("return", "i", { type: "ship it please" }, "return", "escape", "L")
    await act(async () => take())
    const f = await l.press("escape")
    l.end()
    expect(f).toMatch(/^ DEV-3 {2}Message field/)
    expect(sent).toEqual(["ship it please"])
    if (answer === "sent") expect(f).not.toContain("ship it please")
    else expect(f).toContain("ship it please")
  }
})

test("a draft put back after L has its cursor at its end: what he types next goes after it (review 3)", async () => {
  const sent: string[] = []
  const made = withLead()
  made.actions.message = async (_i, text) => (sent.push(text), "sent")
  const l = await lead(made, { width: 100, height: 30 })
  await l.press("return", "i", { type: "half a message" }, "escape", "L", "escape", "i", { type: ", the rest" }, "return")
  l.end()
  expect(sent).toEqual(["half a message, the rest"])
})
