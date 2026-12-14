// The runner (src/runner.ts), on its own: bin/board-screen src/runner-main.ts. The screen starts it
// in a background Rex tab labelled `runner` when none is running; starting a second one is harmless,
// it sees the lock and exits.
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
await new Runner(store, config.profiles).run()
