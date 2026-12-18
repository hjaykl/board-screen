// The runner (src/runner.ts), on its own: bin/board-screen src/runner-main.ts. It runs in a background
// Rex tab labelled `runner` of the session `board`, under its supervisor (src/supervise.ts, which starts
// it again after a crash), from its own pinned checkout (src/checkout.ts). Rex's config starts it when
// the Rex server starts (`issue runner start --wait`) and the screen when it finds none; starting a
// second one is harmless, it sees the lock and exits. When its tab is closed (SIGHUP) it hands over to
// a detached `issue runner start --wait`, and when it notices its pane is gone it starts its
// replacement itself, so it is up whenever Rex is; `issue runner restart` (gr on the screen) restarts
// it. When main moves and the change touches it, it moves itself to the new code (src/update.ts).
//
// When the board can't be reached as it starts, it waits for it, for ever (DEV-18137, src/runner/outage.ts).
//
// BOARD_RUNNER_TAKEOVER=<pid>: it's a new version, started by the old runner <pid> to take over from
// it, which waits to see it run cleanly (src/update.ts); it takes the lock over from that one.
import { loadConfig } from "./config"
import {
  dropSupervisor,
  runnerPid,
  stateDir,
  unlock,
} from "./requests"
import {
  ensureRunner,
  holdLock,
} from "./start"
import { unreachable } from "./outage"
import { Runner } from "./runner"
import { Store } from "./store"
import {
  closeOldTab,
  ownCheckout,
  SelfUpdate,
} from "./update"

const takeover = Number(process.env.BOARD_RUNNER_TAKEOVER) || 0
const trial = process.env.BOARD_RUNNER_TRIAL || ""

// The lock, and what each signal does: a closed tab (HUP) hands over to a new runner (DEV-620).
if (!holdLock(undefined, undefined, takeover || undefined)) {
  console.log(`board-runner: one is already running (process ${runnerPid()}); nothing to do`)
  process.exit(takeover ? 1 : 0) // a new version that couldn't take over failed its trial
}

const config = loadConfig()
const store = new Store(config.teams, config)
// A board that can't be reached is waited for (DEV-18137), by the runner's looks below. Not on trial: the
// old runner is still there, and takes the lock back when this one ends.
let away: Error | null = null
try {
  await store.load()
} catch (err) {
  away = err as Error
}
if (away && (takeover || !unreachable(away))) {
  console.error(`board-runner: couldn't read the board at ${process.env.BOARD_URL}: ${away.message}`)
  process.exit(1)
}
const dir = stateDir()
const code = new URL("..", import.meta.url).pathname
console.log(`board-runner: running (process ${process.pid}, state in ${dir}, code in ${code})`)
// Its own pane: when that closes, it stops (DEV-449) and starts a new one (below).
const pane = process.env.REX_BLOCK || null
const runner = new Runner(store, config, undefined, undefined, { pane, ownsLock: () => runnerPid(dir) === process.pid })

if (away) runner.awaitBoard(away, () => store.load())

// Moving to new code after a merge: only from its own checkout, never one started by hand elsewhere.
const update = ownCheckout(dir, code) ? new SelfUpdate(runner, { code, dir, block: pane, log: (l) => console.log(`${new Date().toISOString()} ${l}`) }) : null
const timer = update ? setInterval(() => void update.check(), 30000) : null
if (takeover && trial) void closeOldTab(dir, trial, code)

await runner.run()
if (timer) clearInterval(timer)
if (update?.handedOver) {
  console.log("board-runner: handed over to the new version; this tab closes once it's gone")
  process.exit(0)
}
if (runner.orphaned) {
  // Nobody can see a runner whose pane is gone, so it hands over to one in a new tab (DEV-620): the
  // lock goes first, so the new one can take it, and its supervisor (which ends with it) stops
  // naming itself, or ensureRunner would wait on it (DEV-10109).
  unlock()
  dropSupervisor(process.ppid)
  const how = await ensureRunner().catch((err: Error) => `not started: ${err.message}`)
  console.log(`board-runner: its pane is gone, so it stopped; its replacement: ${how}`)
}
process.exit(0)
