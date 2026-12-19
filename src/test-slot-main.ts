// bin/test-slot <cmd…> (DEV-13285): waits for one of the machine's test slots (src/slots.ts), then
// runs the command, its output and exit code passed through. package.json's `test` and `check` go
// through it, so every agent's and reviewer's run queues without being told; `bun test <file>` alone
// doesn't. While it waits it says so once, on stderr:
//   waiting for a test slot (3 in use: issue-12333, issue-12676, landing)
//
//   --label <name>   who it is in that line for others (default: the folder's branch, else its name)
//   --evidence       the command is the project's tests: a pass is recorded by the code's fingerprint
//                    (src/evidence.ts, DEV-14206), as `npm test`, so the reviewer isn't told to run them
//                    again and a landing on the same code skips them; a failure forgets any pass of
//                    that code. Recorded only when npm runs it as package.json's test script, or one
//                    that script names (projectTests). The fingerprint is taken before and after the
//                    run, and only a pass of code that didn't change while it ran is recorded. A run
//                    that is stopped records nothing.
//
// A run inside one that holds a slot (TEST_SLOT_HELD, set for the command: a landing's tests that the
// landing took a slot for, a `check` from a test) runs at once, or it would wait for a second slot.
// A landing's tests that queue themselves (src/land.ts, queuesItself, DEV-14324) are run with
// TEST_SLOT_LANDING, the slots' folder, and TEST_SLOTS, how many: the run waits in that queue as
// `landing`, ahead of everyone waiting, as the landing would have. Behind bin/cached, a replay from the
// cache never gets here, so it waits for no slot. It says in TEST_SLOT_MARK that it waits, then when it
// took the slot (markLanding), so the landing's timeout counts from then (review 1).

import {
  spawn,
  spawnSync,
} from "node:child_process"
import { constants } from "node:os"
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { testSlots } from "./config"
import {
  fingerprint,
  forget,
  record,
  repoKey,
} from "./evidence"
import { stateDir } from "./requests"
import {
  enter,
  markLanding,
  release as giveBack,
  slotsDir,
  tryTake,
  waitingLine,
} from "./slots"

const args = process.argv.slice(2)
let label: string | null = null
let evidence = false
for (;;) {
  if (args[0] === "--label") {
    label = args[1] ?? null
    args.splice(0, 2)
  } else if (args[0] === "--evidence") {
    evidence = true
    args.shift()
  } else break
}
if (!args.length) {
  console.error("usage: test-slot [--label name] [--evidence] <command…>")
  process.exit(2)
}

function branch(): string {
  const r = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" })
  const b = r.status === 0 ? r.stdout.trim() : ""
  return b && b !== "HEAD" ? b : basename(process.cwd())
}

/** Passes a signal to the command's whole process group (DEV-13679): the command is usually the `sh
 *  -c` of a package.json script, and signalling only that left `bun test` under it running, uncounted,
 *  once the slot was given back. */
function signalGroup(pid: number, sig: NodeJS.Signals) {
  try {
    process.kill(-pid, sig)
  } catch {} // already gone: its exit is on its way
}

let release = () => {}
process.on("exit", () => release())
let child: ReturnType<typeof spawn> | null = null
let stopped = false
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    stopped = true
    if (child?.pid) return void signalGroup(child.pid, sig) // its exit ends this one, with the slot given back
    release()
    process.exit(128 + constants.signals[sig])
  })
}

// In line first, so a run stopped while it waits leaves the line as well.
if (!process.env.TEST_SLOT_HELD) {
  const landing = process.env.TEST_SLOT_LANDING || null
  const dir = landing ?? slotsDir(stateDir())
  const n = (landing && Number(process.env.TEST_SLOTS)) || testSlots()
  const mark = (landing && process.env.TEST_SLOT_MARK) || null
  if (mark) markLanding(mark, null)
  const id = enter(dir, landing ? "landing" : (label ?? branch()), !!landing)
  release = () => giveBack(dir, id)
  for (let told = false; ; told = true) {
    const r = tryTake(dir, id, n)
    if (r.taken) {
      if (mark) markLanding(mark, Date.now())
      break
    }
    if (!told) console.error(waitingLine(r.holders))
    await Bun.sleep(500)
  }
}

/** The code's fingerprint and repo, or null when git can't say (not a worktree): then nothing is
 *  recorded, and the run goes ahead as it would have. */
const where = async () => {
  try {
    return { tree: await fingerprint(process.cwd()), repo: await repoKey(process.cwd()) }
  } catch {
    return null
  }
}
const before = evidence ? await where() : null

/** Whether this run is the project's tests: package.json's test script, or a script it runs by name
 *  (board-screen's `test` is `bin/cached test:run`), as npm started it, with the script as the file
 *  has it. Only such a run is recorded, as `npm test` (DEV-14206 review 1): `bin/test-slot --evidence
 *  bun test one.test.ts` by hand would otherwise stand for the whole suite at review and landing. */
function projectTests(): boolean {
  const event = process.env.npm_lifecycle_event
  const script = process.env.npm_lifecycle_script
  if (!event || !script) return false
  let scripts: Record<string, string> = {}
  try {
    scripts = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts?: Record<string, string> }).scripts ?? {}
  } catch {
    return false
  }
  if (scripts[event] !== script) return false
  const named = (text: string) => text.split(/[\s'"]+/).includes(event)
  return event === "test" || named(scripts.test ?? "")
}
const ours = evidence && projectTests()
if (evidence && !ours) console.error("test-slot: --evidence records only the project's tests (package.json's test script, as `npm test` runs it): this run's pass isn't recorded")

/** A pass of the project's tests, on code that didn't change while they ran, is recorded as `npm
 *  test`; a failure forgets that code's pass. */
async function remember(code: number) {
  if (!before || stopped) return
  try {
    if (code !== 0) return forget(stateDir(), before.repo, before.tree)
    const after = await where()
    if (after?.tree !== before.tree) return
    if (!ours) return
    record(stateDir(), before.repo, { tree: before.tree, command: "npm test", env: { NO_COLOR: process.env.NO_COLOR ?? null }, at: new Date().toISOString(), by: "test-slot" })
  } catch (err) {
    console.error(`test-slot: couldn't record the result as evidence: ${(err as Error).message}`)
  }
}

// Its own process group, so that a stop reaches everything under it (signalGroup). Ctrl-C in the
// terminal then reaches this process alone, which passes it on.
// NODE_ENV is the caller's again (bin/test-slot put it aside). Not the landing's queue: a run inside this one is in its slot (TEST_SLOT_HELD).
const { TEST_SLOT_LANDING: _queue, TEST_SLOT_MARK: _mark, TEST_SLOT_NODE_ENV: nodeEnv, TEST_SLOTS: _n, ...env } = process.env
child = spawn(args[0]!, args.slice(1), { stdio: "inherit", detached: true, env: { ...env, ...(nodeEnv !== undefined ? { NODE_ENV: nodeEnv } : {}), TEST_SLOT_HELD: "1" } })
child.on("error", (err) => {
  console.error(`test-slot: couldn't run ${args[0]}: ${err.message}`)
  process.exit(127)
})
child.on("exit", async (code, signal) => {
  const status = code ?? 128 + (signal ? constants.signals[signal] : 0)
  if (signal) stopped = true
  await remember(status)
  process.exit(status)
})
