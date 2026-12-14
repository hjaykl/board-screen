// The runner (src/runner.ts), on its own: bin/board-screen src/runner-main.ts. It runs in a background
// Rex tab labelled `runner` of the session `board`, started by Rex's config when the Rex server starts
// (`issue runner start --wait`) and by the screen when it finds none; starting a second one is
// harmless, it sees the lock and exits. When its tab is closed (SIGHUP) it hands over to a detached
// `issue runner start --wait`, and when it notices its pane is gone it starts its replacement itself,
// so it is up whenever Rex is; `issue runner restart` (gr on the screen) restarts it.
import { loadConfig } from "./config"
import { ensureRunner, holdLock, runnerPid, stateDir, unlock } from "./requests"
import { Runner } from "./runner"
import { Store } from "./store"

// The lock, and what each signal does: a closed tab (HUP) hands over to a new runner (DEV-620).
if (!holdLock()) {
  console.log(`board-runner: one is already running (process ${runnerPid()}); nothing to do`)
  process.exit(0)
}

const config = loadConfig()
const store = new Store(config.teams)
try {
  await store.load()
} catch (err) {
  console.error(`board-runner: couldn't read the board at ${process.env.BOARD_URL}: ${(err as Error).message}`)
  process.exit(1)
}
console.log(`board-runner: running (process ${process.pid}, state in ${stateDir()})`)
// Its own pane: when that closes, it stops (DEV-449) and starts a new one (below).
const runner = new Runner(store, config, undefined, undefined, { pane: process.env.REX_BLOCK || null })
await runner.run()
if (runner.orphaned) {
  // Nobody can see a runner whose pane is gone, so it hands over to one in a new tab (DEV-620): the
  // lock goes first, so the new one can take it.
  unlock()
  const how = await ensureRunner().catch((err: Error) => `not started: ${err.message}`)
  console.log(`board-runner: its pane is gone, so it stopped; its replacement: ${how}`)
}
process.exit(0)
