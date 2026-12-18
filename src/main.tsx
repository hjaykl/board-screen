// The board screen. Start it with bin/board-screen, which finds the board and its caller's secret.
import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { loadConfig } from "./config"
import { Store } from "./store"
import { App } from "./ui/app"
import { ViewPrefs } from "./ui/view-prefs"
import { Actions } from "./actions"
import { Watcher } from "./watch"
import { Linear } from "./linear"

const config = loadConfig()
const store = new Store(config.teams, config)
const watcher = new Watcher(store)
try {
  await store.load()
} catch (err) {
  console.error(`board-screen: couldn't read the board at ${process.env.BOARD_URL}: ${(err as Error).message}`)
  process.exit(1)
}
watcher.start()
const renderer = await createCliRenderer({ exitOnCtrlC: false })
// Linear is read (its key from the keychain) only when I first imports (DEV-13114).
let linear: Linear | null = null
createRoot(renderer).render(<App store={store} watcher={watcher} actions={new Actions(store, watcher)} config={config} linear={() => (linear ??= new Linear())} views={new ViewPrefs()} />)
