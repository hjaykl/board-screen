// DEV-832: Jacob's message is checked to have reached the agent. On DEV-620 (2026-12-14) the paste
// landed in Claude Code's prompt but its Enter didn't, and nothing looked.
import { expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { arrived, deliver, Undelivered, type AgentRow, type Pane } from "../src/agents"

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

// A Claude Code pane, scripted: what each Enter does to the transcript and the prompt box.
function claude(o: { enters: boolean[] }) {
  const file = join(mkdtempSync(join(tmpdir(), "deliver-")), "conv.jsonl")
  writeFileSync(file, user("an earlier message") + "\n")
  let box = ""
  const keys: string[] = []
  const enter = () => {
    if (o.enters.shift()) {
      appendFileSync(file, user(box) + "\n")
      box = ""
    }
  }
  const pane: Pane = {
    paste: async (_row, text) => {
      box = text
      enter()
    },
    draft: async () => box.replace(/\s/g, ""),
    keys: async (_row, data) => {
      keys.push(data)
      if (data === "\r") enter()
      else if (/^\x7f+$/.test(data)) box = box.slice(0, Math.max(0, box.length - data.length))
    },
    sleep: async () => {},
  }
  return { file, pane, keys, box: () => box }
}

test("a message whose Enter is submitted is delivered", async () => {
  const c = claude({ enters: [true] })
  await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 })
  expect(c.keys).toEqual([])
})

test("a message whose Enter is lost gets one more Enter (DEV-832)", async () => {
  const c = claude({ enters: [false, true] })
  await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 })
  expect(c.keys).toEqual(["\r"])
})

test("a message still unsent after the second Enter is cleared from the prompt, and the send fails saying why", async () => {
  const c = claude({ enters: [false, false] })
  const err = await deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 }).catch((e) => e)
  expect(err).toBeInstanceOf(Undelivered)
  expect(err.message).toContain("wasn't submitted")
  expect(c.keys[0]).toBe("\r")
  expect(c.box()).toBe("")
})

test("an earlier copy of the message in the transcript doesn't count", async () => {
  const c = claude({ enters: [false, false] })
  appendFileSync(c.file, user(MSG) + "\n") // sent last week
  await expect(deliver(row, MSG, { pane: c.pane, transcript: c.file, look: 1000 })).rejects.toBeInstanceOf(Undelivered)
})

test("without a transcript, an emptied prompt box is the evidence", async () => {
  const c = claude({ enters: [true] })
  await deliver({ ...row, agent: "pi" }, MSG, { pane: c.pane, transcript: null, look: 1000 })
  const stuck = claude({ enters: [false, false] })
  await expect(deliver({ ...row, agent: "pi" }, MSG, { pane: stuck.pane, transcript: null, look: 1000 })).rejects.toBeInstanceOf(Undelivered)
})
