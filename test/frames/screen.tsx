// What the tests in this folder share: a board filled by hand, the issues and threads several of them
// put on it, and the App drawn over it at a fixed size, its keys pressed (no network, no Rex). What
// only one file uses stays in that file.
import { testRender } from "@opentui/react/test-utils"
import { act } from "react"
import { App } from "../../src/ui/app"
import { Actions } from "../../src/actions"
import { Watcher } from "../../src/watch"
import type { Config } from "../../src/config"
import {
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "../fakes"

export const config: Config = {
  cwd: "/tmp",
  defaultProfile: "claude",
  keeper: "claude",
  lead: "claude",
  log: { channel: "log", export: null },
  profiles: { claude: { agent: "claude" } },
  repos: {},
  reviewer: "claude",
  teams: [{ channel: "dev", key: "DEV", name: "Dev" }],
  testSlots: 3,
}

export const HOUR = 3600e3
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
/** An issue's root, an hour old. */
export const old = (id: string, text: string, labels: Labels, o: Parameters<typeof task>[2] = {}) => task(id, labels, { text, createdAt: ago(HOUR), ...o })

// The next issue made here is DEV-8.
export function filled() {
  const store = new FakeStore(
    [
      project("1", "screen", {}, { text: "Board screen\nThe TUI" }),
      old("2", "Write the README", { project: "screen", status: "todo" }),
      old("3", "Message field keeps history", { project: "screen", status: "progress", agent: "claude", waiting: "you" }),
      old("4", "Empty states", { project: "screen", status: "review" }),
      old("5", "Board loads", { project: "screen", status: "done" }),
      old("6", "Backlog view", { project: "screen", status: "backlog" }),
      // DEV-4 is in Jacob's review: the worker's summary and the reviewer's verdict.
      message("40", "4", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" }, { createdAt: ago(HOUR) }),
      message("41", "4", "**Approved** (review 1)", { author: "pi", kind: "review", verdict: "approve" }, { createdAt: ago(HOUR) }),
    ],
    { nextId: 8 },
  )
  store.open("3")
  const watcher = new Watcher(store)
  return { store, watcher, actions: new Actions(store, watcher) }
}

// DEV-624: the runner judged DEV-3's agent stuck (labels stuck, stuck.at).
export function stuck(labels: Labels, state: string | null = "idle") {
  const made = filled()
  if (state) made.watcher.see([{ block_id: "block:a", session_id: "s", agent: "claude", state }]) // its pane, as Rex lists it
  made.store.relabel("3", { "rex.block": "block:a", "stuck.at": ago(5 * 60e3), ...labels, waiting: undefined })
  return made
}

export const LAB = () => old("7", "Lab backups", { project: "lab", status: "todo", repo: "lab" })

/** What was asked of the board's create. */
export const asked = ({ store }: { store: FakeStore }) => store.created.map(({ text, labels }) => ({ text, labels }))

/** DEV-4's thread replaced by `replies` ([id, text, labels]), and its labels by `labels`. */
export type Said = [string, string, Labels]
export function withThread(replies: Said[], labels: Labels = { project: "screen", status: "review", review: "you", waiting: "you" }) {
  const made = filled()
  made.store.board.replies.delete("4")
  made.store.put(old("4", "Empty states", labels), ...replies.map(([id, text, l], k) => message(id, "4", text, l, { createdAt: ago(HOUR - k * 60e3) })))
  made.store.open("4")
  return made
}

export const HANDOFF: Said = ["40", "Empty states for every view\n\nChecked at 60 and 120 columns.", { author: "claude", kind: "summary" }]
export const CHANGES: Said = ["41", "**Changes requested** (review 1 of 2): sent to the worker\n\n- the backlog's empty state is missing (src/ui/app.tsx:900)", { author: "pi", kind: "review", verdict: "changes", round: "1", to: "worker" }]
export const APPROVE: Said = ["43", "**Approved** (review 2)\n\nChecked the backlog and the tests.", { author: "pi", kind: "review", verdict: "approve", round: "2", to: "you" }]

export async function frame(width: number, height: number, keys: string[] = [], made = filled(), conf = config) {
  const { store, watcher, actions } = made
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={conf} />, { width, height })
  for (const k of keys) {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      // pressKey types a string as its letters: "tab" was t, a, b, until t made a to-do (DEV-160).
      else if (k === "tab") s.mockInput.pressTab()
      else if (k === "escape") {
        // A lone escape is told from an escape sequence only after a short wait.
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

/** `frame` with typed text ({ type }) among the keys, and the App's other props (openUrl). */
export async function typed(width: number, height: number, steps: (string | { type: string })[], made = filled(), props: { openUrl?: (url: string) => boolean } = {}, conf = config) {
  const { store, watcher, actions } = made
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={conf} {...props} />, { width, height })
  for (const k of steps) {
    await act(async () => {
      if (typeof k !== "string") await s.mockInput.typeText(k.type)
      else if (k === "return") s.mockInput.pressEnter()
      else if (k === "settle") await new Promise((r) => setTimeout(r, 30)) // the board answers in the background
      else if (k === "tab") s.mockInput.pressTab() // as frame's: pressKey types "tab" as its letters
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

/** The App over `made`, with what it would do recorded instead of done. */
export async function acting(made = filled(), width = 100, height = 24) {
  const did: string[] = []
  made.actions.approve = async (i) => did.push(`approve ${i.key}`) > 0
  made.actions.assign = async (i, profile) => (did.push(`assign ${profile} ${i.key}`), `starting ${profile} on ${i.key}`)
  made.actions.review = async (i) => (did.push(`review ${i.key}`), true)
  made.actions.openDiff = async (i) => void did.push(`diff ${i.key}`)
  made.store.setNeeds = async (id, needs) => (did.push(`needs ${id}: ${needs}`), null)
  const s = await testRender(<App store={made.store} watcher={made.watcher} actions={made.actions} config={config} />, { width, height })
  const settle = async () => {
    await act(async () => new Promise((r) => setTimeout(r, 10)))
    await s.renderOnce()
    return s.captureCharFrame()
  }
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      await act(async () => {
        if (k === "escape") {
          s.mockInput.pressEscape()
          await new Promise((r) => setTimeout(r, 50)) // a lone escape is told from a sequence after a wait
        } else if (k === "return") s.mockInput.pressEnter()
        else if (k === "tab") s.mockInput.pressTab()
        else s.mockInput.pressKey(k)
      })
      await s.renderOnce()
    }
    return settle()
  }
  /** Changes a message's labels as the live feed would. */
  const relabel = async (id: string, labels: Labels) => {
    await act(async () => made.store.relabel(id, labels))
    return settle()
  }
  return { did, press, relabel, end: () => s.renderer.destroy() }
}
