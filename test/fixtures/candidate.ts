// A stand-in for a new version's runner, for test/update.test.ts: takes the lock over from the old
// runner (BOARD_RUNNER_TAKEOVER) as runner-main does, then writes a heartbeat as the runner does,
// behaving as `mode` says: clean, error (its looks fail), crash (it dies), never (never takes the lock).
import { runnerPid, writeStatus } from "../../src/requests"
import { holdLock } from "../../src/start"

const [dir, mode] = process.argv.slice(2) as [string, string]
if (mode === "never") setInterval(() => {}, 1000)
else {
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
