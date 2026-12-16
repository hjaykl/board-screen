// DEV-15691: when an agent's transcript last had an entry written, from the entries' own times
// (src/last-entry.ts), since the file's time moves without a write.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  lastEntryAt,
  lastStamp,
} from "../src/last-entry"

const file = (text: string) => {
  const f = join(mkdtempSync(join(tmpdir(), "last-entry-")), "s.jsonl")
  writeFileSync(f, text)
  return f
}
const line = (o: object) => JSON.stringify(o) + "\n"
const old = "2026-12-13T09:00:00.000Z"

test("a file touched just now whose last entry is old says the entry's time, not the file's", () => {
  const f = file(line({ type: "user", timestamp: "2026-12-13T08:00:00.000Z" }) + line({ type: "assistant", timestamp: old }))
  utimesSync(f, new Date(), new Date())
  expect(lastEntryAt(f)).toBe(Date.parse(old))
})

test("trailing entries with no time (Claude's mode, last-prompt, data-flow-records) are passed over", () => {
  const f = file(line({ type: "assistant", timestamp: old }) + line({ type: "mode" }) + line({ type: "last-prompt" }) + line({ type: "data-flow-records" }))
  expect(lastEntryAt(f)).toBe(Date.parse(old))
})

test("pi's entries carry a timestamp the same way", () => {
  const f = file(line({ type: "session", timestamp: "2026-12-15T09:28:24.945Z" }) + line({ type: "message", timestamp: "2026-12-15T09:28:33.851Z" }))
  expect(lastEntryAt(f)).toBe(Date.parse("2026-12-15T09:28:33.851Z"))
})

test("a last entry larger than the first read of the end is still found", () => {
  const big = "x".repeat(300 << 10)
  const f = file(line({ type: "user", timestamp: "2026-12-13T08:00:00.000Z" }) + line({ type: "user", timestamp: old, content: big }) + line({ type: "mode" }))
  expect(lastEntryAt(f)).toBe(Date.parse(old))
})

test("a line cut short while written, a piece at the start, a timestamp inside an entry's content: none count", () => {
  expect(lastStamp(line({ timestamp: old }) + '{"type":"assistant","timestamp":"2026-12-16', true)).toBe(Date.parse(old))
  expect(lastStamp('"timestamp":"2026-12-16T00:00:00.000Z"}\n', false)).toBeNull()
  expect(lastStamp(line({ type: "user", content: { timestamp: "2026-12-16T00:00:00.000Z" } }), true)).toBeNull()
})

test("no file, or no entry with a time: none", () => {
  expect(lastEntryAt(join(tmpdir(), "no-such-transcript.jsonl"))).toBeNull()
  expect(lastEntryAt(file(line({ type: "mode" })))).toBeNull()
  expect(lastEntryAt(file(""))).toBeNull()
})
