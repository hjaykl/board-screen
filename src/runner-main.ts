// The runner (src/runner.ts), on its own: bin/board-screen src/runner-main.ts. The screen starts it
// in a background Rex tab labelled `runner` when none is running; starting a second one is harmless,
// it sees the lock and exits. It stops when its pane is gone, and `issue runner restart` (gr on the
// screen) stops it and starts a new one.
import { loadConfig } from "./config"
import { lock, runnerPid, stateDir, unlock } from "./requests"
import { Runner } from "./runner"
import { Store } from "./store"

if (!lock()) {
  console.log(`board-runner: one is already running (process ${runnerPid()}); nothing to do`)
  process.exit(0)
}
const release = () => unlock()
process.on("exit", release)
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => process.exit(0))

const config = loadConfig()
const store = new Store(config.teams)
try {
  await store.load()
} catch (err) {
  console.error(`board-runner: couldn't read the board at ${process.env.BOARD_URL}: ${(err as Error).message}`)
  process.exit(1)
}
console.log(`board-runner: running (process ${process.pid}, state in ${stateDir()})`)
// Its own pane: when that closes, it stops (DEV-449), and the screen starts a new one.
const runner = new Runner(store, config, undefined, undefined, { pane: process.env.REX_BLOCK || null })
await runner.run()
if (runner.orphaned) console.log("board-runner: its pane is gone, so it stopped")
process.exit(0)
