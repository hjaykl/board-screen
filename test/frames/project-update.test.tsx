// A project's update on Home: its thread's latest reply, its age, and when it is stale (DEV-100).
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

test("Home shows an update's first line and its age, and once it's a day old with issues landed since, dim and stale", async () => {
  const fresh = filled()
  fresh.store.put(message("9", "1", "Reviews are in; landing is next.\n\n**Built**\n- DEV-5", {}, { createdAt: ago(2 * HOUR) }))
  fresh.store.relabel("5", { "done.at": ago(HOUR) })
  const f = await frame(120, 20, [], fresh)
  console.log(f)
  expect(f).toMatch(/Reviews are in; landing is next\.\s+2h/)
  expect(f).not.toContain("stale")
  expect(f).not.toContain("**Built**")

  const old = filled()
  old.store.put(message("9", "1", "Reviews are in; landing is next.", {}, { createdAt: ago(30 * HOUR) }))
  old.store.relabel("5", { "done.at": ago(HOUR) })
  const s = await frame(120, 20, [], old)
  console.log(s)
  expect(s).toMatch(/Reviews are in; landing is next\.\s+1d · stale/)
  // A day old with nothing landed since isn't stale: there was nothing new to say.
  const quiet = filled()
  quiet.store.put(message("9", "1", "Reviews are in; landing is next.", {}, { createdAt: ago(30 * HOUR) }))
  expect(await frame(120, 20, [], quiet)).not.toContain("stale")
})
