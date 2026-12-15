// A stand-in for a new version's runner, for test/update.test.ts: takes the lock over from the old
// runner (BOARD_RUNNER_TAKEOVER) as runner-main does, then writes a heartbeat as the runner does,
// behaving as `mode` says: clean, error (its looks fail), crash (it dies), never (never takes the lock),
// lacking (the real Runner over a fake board, whose dotfiles check finds something missing, DEV-10490).
import { join } from "node:path"
import {
  runnerPid,
  writeStatus,
} from "../../src/requests"
import { Runner } from "../../src/runner"
import { holdLock } from "../../src/start"
import { FakeStore } from "../fakes"

const [dir, mode] = process.argv.slice(2) as [string, string]
if (mode === "never") setInterval(() => {}, 1000)
else if (mode === "lacking") {
  if (!holdLock(dir, undefined, Number(process.env.BOARD_RUNNER_TAKEOVER) || undefined)) process.exit(1)
  const dotfiles = () => Bun.sleep(300).then(() => ["hunk-open on the PATH"]) // once the old one has seen the lock move
  const runner = new Runner(new FakeStore([]), { profiles: {}, reviewer: "reviewer", repos: {}, cwd: dir }, dir, join(dir, "wt"), { listAgents: async () => [], waits: [], dotfiles, ownsLock: () => runnerPid(dir) === process.pid })
  await runner.run()
  process.exit(0)
} else {
  const from = Number(process.env.BOARD_RUNNER_TAKEOVER) || undefined
  if (!holdLock(dir, undefined, from)) process.exit(1)
  const since = Date.now()
  setInterval(() => {
    if (runnerPid(dir) !== process.pid) process.exit(0) // lost the lock: as Runner.tick
    const now = Date.now()
    const bad = mode === "error" && now - since > 200
    writeStatus({ pid: process.pid, beat: now, error: bad ? "couldn't list agents: boom" : null, errorAt: bad ? now : null, since, okAt: bad ? since : now, block: null }, dir)
    if (mode === "crash" && now - since > 200) {
      console.error("TypeError: undefined is not a function")
      process.exit(1)
    }
  }, 50)
}
