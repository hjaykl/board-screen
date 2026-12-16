// The project keeper (DEV-100): asking for a project's update (u), and the update on Home.
import {
  expect,
  test,
} from "bun:test"
import { message } from "../fakes"
import {
  ago,
  filled,
  frame,
  HOUR,
} from "./screen"

test("u on Home's project row, or in the project's view, asks the keeper for its update; elsewhere it says where", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { pending } = await import("../../src/requests")
  const dir = mkdtempSync(join(tmpdir(), "frames-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  try {
    // Home lists the two that need Jacob first, then the project.
    const home = await frame(120, 20, ["j", "j", "u"])
    console.log(home)
    expect(home).toContain("asked the keeper for Board screen's update")
    const view = await frame(120, 20, ["j", "j", "return", "u"])
    expect(view).toContain("asked the keeper for Board screen's update")
    expect(pending(dir).map((q) => q.req)).toEqual([
      { kind: "keeper", issue: "1", project: "screen" },
      { kind: "keeper", issue: "1", project: "screen" },
    ])
    // On a Needs-you row, and on the board of all issues, it asks nothing.
    expect(await frame(120, 20, ["u"])).toContain("u asks the keeper for a project's update: on a project's row")
    expect(await frame(120, 20, ["b", "u"])).toContain("in a project's view")
    expect(pending(dir)).toHaveLength(2)
    // While a keeper writes it, u says so and asks nothing more.
    const busy = filled()
    busy.store.relabel("1", { "keeper.block": "block:k" })
    busy.watcher.see([{ block_id: "block:k", session_id: "s", state: "working", agent: "claude" }])
    expect(await frame(120, 20, ["j", "j", "u"], busy)).toContain("the keeper is already writing Board screen's update")
    expect(pending(dir)).toHaveLength(2)
  } finally {
    if (had === undefined) delete process.env.BOARD_SCREEN_STATE
    else process.env.BOARD_SCREEN_STATE = had
  }
})

test("Home shows an update's first line and its age, and once it's a day old with issues landed since, dim and stale", async () => {
  const fresh = filled()
  fresh.store.put(message("9", "1", "Reviews are in; the keeper is next.\n\n**Built**\n- DEV-5", { author: "keeper", kind: "update" }, { createdAt: ago(2 * HOUR) }))
  fresh.store.relabel("5", { "done.at": ago(HOUR) })
  const f = await frame(120, 20, [], fresh)
  console.log(f)
  expect(f).toMatch(/Reviews are in; the keeper is next\.\s+2h/)
  expect(f).not.toContain("stale")
  expect(f).not.toContain("**Built**")

  const old = filled()
  old.store.put(message("9", "1", "Reviews are in; the keeper is next.", { author: "keeper", kind: "update" }, { createdAt: ago(30 * HOUR) }))
  old.store.relabel("5", { "done.at": ago(HOUR) })
  const s = await frame(120, 20, [], old)
  console.log(s)
  expect(s).toMatch(/Reviews are in; the keeper is next\.\s+1d · stale/)
  // A day old with nothing landed since isn't stale: there was nothing new to say.
  const quiet = filled()
  quiet.store.put(message("9", "1", "Reviews are in; the keeper is next.", { author: "keeper", kind: "update" }, { createdAt: ago(30 * HOUR) }))
  expect(await frame(120, 20, [], quiet)).not.toContain("stale")
})
