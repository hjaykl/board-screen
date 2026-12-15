// bin/test-slot <cmd…> (DEV-13285): waits for one of the machine's test slots (src/slots.ts), then
// runs the command, its output and exit code passed through. package.json's `test` and `check` go
// through it, so every agent's and reviewer's run queues without being told; `bun test <file>` alone
// doesn't. While it waits it says so once, on stderr:
//   waiting for a test slot (3 in use: issue-12333, issue-12676, landing)
//
//   --label <name>   who it is in that line for others (default: the folder's branch, else its name)
//
// A run inside one that holds a slot (TEST_SLOT_HELD, set for the command: the landing's `npm test`
// in board-screen, a `check` from a test) runs at once, or it would wait for a second slot.

import { spawn, spawnSync } from "node:child_process"
import { constants } from "node:os"
import { basename } from "node:path"
import { testSlots } from "./config"
import { stateDir } from "./requests"
import { enter, release as giveBack, slotsDir, tryTake, waitingLine } from "./slots"

const args = process.argv.slice(2)
let label: string | null = null
if (args[0] === "--label") {
  label = args[1] ?? null
  args.splice(0, 2)
}
if (!args.length) {
  console.error("usage: test-slot [--label name] <command…>")
  process.exit(2)
}

function branch(): string {
  const r = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" })
  const b = r.status === 0 ? r.stdout.trim() : ""
  return b && b !== "HEAD" ? b : basename(process.cwd())
}

let release = () => {}
process.on("exit", () => release())
let child: ReturnType<typeof spawn> | null = null
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    if (child) return void child.kill(sig) // its exit ends this one, with the slot given back
    release()
    process.exit(128 + constants.signals[sig])
  })
}

// In line first, so a run stopped while it waits leaves the line as well.
if (!process.env.TEST_SLOT_HELD) {
  const dir = slotsDir(stateDir())
  const n = testSlots()
  const id = enter(dir, label ?? branch(), false)
  release = () => giveBack(dir, id)
  for (let told = false; ; told = true) {
    const r = tryTake(dir, id, n)
    if (r.taken) break
    if (!told) console.error(waitingLine(r.holders))
    await Bun.sleep(500)
  }
}
child = spawn(args[0]!, args.slice(1), { stdio: "inherit", env: { ...process.env, TEST_SLOT_HELD: "1" } })
child.on("error", (err) => {
  console.error(`test-slot: couldn't run ${args[0]}: ${err.message}`)
  process.exit(127)
})
child.on("exit", (code, signal) => process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0)))
