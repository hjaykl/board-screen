// DEV-16805: with the config's keepAwake on, the runner holds caffeinate while agents or reviewers are
// at work and lets go when the last one finishes (src/runner/awake.ts). caffeinate itself is a
// RunnerDeps entry: faked here.
import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRow } from "../src/agents"
import { Runner } from "../src/runner"
import {
  FakeStore,
  task,
} from "./fakes"

const row = (block: string, state: string): AgentRow => ({ block_id: block, session_id: "s", agent: "claude", state })

function runnerWith(store: FakeStore, o: { keepAwake?: boolean; stayAwake?: () => () => void } = {}) {
  const held: string[] = []
  const stayAwake =
    o.stayAwake ??
    (() => {
      held.push("hold")
      return () => void held.push("let go")
    })
  const r = new Runner(store, { profiles: {}, reviewer: "x", repos: {}, cwd: tmpdir(), keepAwake: o.keepAwake ?? true }, mkdtempSync(join(tmpdir(), "awake-state-")), undefined, { stayAwake, transcriptAt: () => null })
  return { r, held }
}

test("held while an agent or a reviewer works, once however many; let go when the last finishes", async () => {
  const store = new FakeStore([
    task("1", { status: "progress", "rex.block": "block:a" }),
    task("2", { status: "review", "rex.block": "block:b", "review.block": "block:r" }),
  ])
  const { r, held } = runnerWith(store)
  const idle = [row("block:a", "idle"), row("block:b", "idle"), row("block:r", "idle")]
  await r.look(idle)
  expect(held).toEqual([]) // nobody at work
  // DEV-1's agent is given a message (its turn opens) and DEV-2's reviewer works
  store.relabel("1", { "turn.at": new Date().toISOString() })
  await r.look([row("block:a", "idle"), row("block:b", "idle"), row("block:r", "working")])
  await r.look([row("block:a", "working"), row("block:b", "idle"), row("block:r", "working")])
  expect(held).toEqual(["hold"]) // one hold for both
  // DEV-1's turn's reply is posted: the reviewer alone
  store.relabel("1", { "turn.at": undefined })
  await r.look([row("block:a", "idle"), row("block:b", "idle"), row("block:r", "working")])
  expect(held).toEqual(["hold"])
  await r.look(idle)
  expect(held).toEqual(["hold", "let go"])
})

test("a worker's open turn counts while its pane is listed, whatever Rex says of it (pi reports no state while it works)", async () => {
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a", "turn.at": new Date().toISOString() })])
  const { r, held } = runnerWith(store)
  await r.look([{ block_id: "block:a", session_id: "s", agent: "pi" }])
  expect(held).toEqual(["hold"])
  await r.look([]) // its pane gone
  expect(held).toEqual(["hold", "let go"])
})

test("off unless the config says: never held", async () => {
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a", "turn.at": new Date().toISOString() })])
  const { r, held } = runnerWith(store, { keepAwake: false })
  await r.look([row("block:a", "working")])
  expect(held).toEqual([])
})

test("caffeinate that can't start is the runner's error, said once, and not tried again until the work is done", async () => {
  const store = new FakeStore([task("1", { status: "progress", "rex.block": "block:a" })])
  let tries = 0
  const { r } = runnerWith(store, {
    stayAwake: () => {
      tries++
      throw new Error("caffeinate is macOS's, and this isn't macOS")
    },
  })
  store.relabel("1", { "turn.at": new Date().toISOString() })
  await r.look([row("block:a", "working")])
  await r.look([row("block:a", "working")])
  expect(tries).toBe(1)
  expect(r.lastError).toBe("couldn't keep the Mac awake while agents work: caffeinate is macOS's, and this isn't macOS")
  store.relabel("1", { "turn.at": undefined }) // its turn's reply posted
  await r.look([row("block:a", "idle")])
  store.relabel("1", { "turn.at": new Date().toISOString() })
  await r.look([row("block:a", "working")])
  expect(tries).toBe(2)
})
