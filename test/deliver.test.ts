// DEV-832: Jacob's message is checked to have reached the agent. On DEV-620 (2026-12-14) the paste
// landed in Claude Code's prompt but its Enter didn't, and nothing looked.
import {
  expect,
  test,
} from "bun:test"
import {
  appendFileSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import {
  arrived,
  deliver,
  type Pane,
  Undelivered,
} from "../src/deliver"

const MSG = "what do you need from me? an approval?"
const row: AgentRow = { block_id: "block:a", session_id: "s", state: "done", agent: "claude" }
const user = (content: unknown) => JSON.stringify({ type: "user", message: { role: "user", content } })

test("a message counts as arrived as a person's message, sent or queued, and not as anything else", () => {
  expect(arrived([user(MSG)], MSG)).toBe(true)
  expect(arrived([user([{ type: "text", text: MSG }])], MSG)).toBe(true)
  // Claude Code queues what it is sent while the agent is busy (as it did on DEV-620 at 21:21)
  expect(arrived([JSON.stringify({ type: "queue-operation", operation: "enqueue", content: MSG })], MSG)).toBe(true)
  // a long paste comes wrapped, after blank lines
  const long = "Jacob approved your work on DEV-620, but it didn't merge:\nconflicts in README.md.\n\nRebase it."
  expect(arrived([user(`\n\n<pasted_content id="f6a5">\n${long}\n</pasted_content id="f6a5">\n`)], long)).toBe(true)
  expect(arrived([user([{ type: "tool_result", content: MSG }])], MSG)).toBe(false)
  expect(arrived([JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: MSG }] } })], MSG)).toBe(false)
  expect(arrived([JSON.stringify({ type: "queue-operation", operation: "remove", content: MSG })], MSG)).toBe(false)
  expect(arrived([user("what")], MSG)).toBe(false)
  expect(arrived(["not json"], MSG)).toBe(false)
})

// A Claude Code pane, scripted: whether each paste's Enter submits it (writing it to the transcript),
// and what is typed in its prompt meanwhile.
function claude(o: { submits: boolean; typed?: string; draftFor?: number }) {
  const file = join(mkdtempSync(join(tmpdir(), "deliver-")), "conv.jsonl")
  writeFileSync(file, user("an earlier message") + "\n")
  let box = o.typed ?? ""
  const pane: Pane = {
    paste: async (_row, text) => {
      if (o.draftFor) throw new Error(`The agent's prompt still has a draft after ${o.draftFor}s`)
      if (o.submits) appendFileSync(file, user(text) + "\n")
      else box += text
    },
    draft: async () => box.replace(/\s/g, ""),
    sleep: async () => {},
  }
  return { file, pane, box: () => box }
}

test("a message that shows up in the transcript is delivered", async () => {
  const c = claude({ submits: true })
  await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 })
})

test("a message that never shows up fails, and what is left in the prompt is not touched (DEV-832)", async () => {
  // It may be Jacob's own typing: nothing presses Enter on it or clears it.
  const c = claude({ submits: false, typed: "what" })
  const err = await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 }).catch((e) => e)
  expect(err).toBeInstanceOf(Undelivered)
  expect(err.message).toContain("still holds text")
  expect(c.box()).toBe("what" + MSG)
})

test("a message kept out by a draft that never went away fails, saying so", async () => {
  const c = claude({ submits: true, draftFor: 600 })
  const err = await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 }).catch((e) => e)
  expect(err).toBeInstanceOf(Undelivered)
  expect(err.message).toBe("something stayed typed in the agent's prompt for 10 minutes, so it was never pasted")
})

test("an earlier copy of the message in the transcript doesn't count", async () => {
  const c = claude({ submits: false })
  appendFileSync(c.file, user(MSG) + "\n") // sent last week
  await expect(deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 })).rejects.toBeInstanceOf(Undelivered)
})

test("a /command is pasted, not looked for", async () => {
  const c = claude({ submits: false })
  await deliver(row, "/compact", { pane: c.pane, transcript: c.file, look: 1000, check: false })
})

test("without a transcript, an emptied prompt box is the evidence", async () => {
  const c = claude({ submits: true })
  await deliver({ ...row, agent: "pi" }, MSG, { pane: c.pane, transcript: null, look: 1000 })
  const stuck = claude({ submits: false })
  await expect(deliver({ ...row, agent: "pi" }, MSG, { pane: stuck.pane, transcript: null, look: 1000 })).rejects.toBeInstanceOf(Undelivered)
})

// ---- DEV-13936: on DEV-12676 (load around 30) the findings reached the transcript just after the look

test("the look lasts 30 s, longer on a loaded machine, up to 2 minutes", async () => {
  const { lookFor } = await import("../src/deliver")
  expect(lookFor(0.5)).toBe(30_000)
  expect(lookFor(45)).toBe(45_000)
  expect(lookFor(400)).toBe(120_000)
})

test("a message that shows up after the look is undelivered, then late: pasted once", async () => {
  const c = claude({ submits: false })
  let pastes = 0
  let sleeps = 0
  const pane: Pane = {
    ...c.pane,
    paste: async (r, t) => (pastes++, c.pane.paste(r, t)),
    // it reaches the transcript a while after the look gave up
    sleep: async () => void (++sleeps === 10 && appendFileSync(c.file, user(MSG) + "\n")),
  }
  const err = await deliver(row, MSG, { pane, transcript: c.file, look: 1000, late: 60_000 }).catch((e) => e)
  expect(err).toBeInstanceOf(Undelivered)
  expect(err.pasted).toBe(true)
  expect(await err.late).toBe(true)
  expect(pastes).toBe(1)
})

test("one that never shows up isn't late; one never pasted, or with no transcript, isn't watched", async () => {
  const c = claude({ submits: false })
  const err = await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000, late: 20_000 }).catch((e) => e)
  expect(await err.late).toBe(false)
  const typed = await deliver(row, MSG, { pane: claude({ submits: true, draftFor: 600 }).pane, transcript: c.file, look: 1000 }).catch((e) => e)
  expect(typed.pasted).toBe(false)
  expect(await typed.late).toBe(false)
  const pi = await deliver({ ...row, agent: "pi" }, MSG, { pane: claude({ submits: false }).pane, transcript: null, look: 1000 }).catch((e) => e)
  expect(pi.pasted).toBe(true)
  expect(await pi.late).toBe(false)
})
