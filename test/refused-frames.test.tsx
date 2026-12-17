// What Jacob typed stays when the board refuses it (DEV-10164): the new-issue form keeps its title, the
// message field its message, with why under it, and a /command with no agent to take it stays too.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import type { TextareaRenderable } from "@opentui/core"
import {
  existsSync,
  mkdtempSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import { App } from "../src/ui/app"
import { Actions } from "../src/actions"
import { Watcher } from "../src/watch"
import { History } from "../src/field"
import type { Config } from "../src/config"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

const config: Config = {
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

/** A screen over a board that refuses new issues and replies, until told to take them. DEV-3 is in
 *  progress with an agent (its pane listed when `running`), DEV-4 in Jacob's review. */
async function screen(o: { running?: boolean; width?: number } = {}) {
  const state = mkdtempSync(join(tmpdir(), "refused-state-"))
  const had = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = state
  const root = (id: string, text: string, labels: Labels) => task(id, labels, { text, createdAt: new Date(Date.now() - 3600e3).toISOString() })
  const store = new FakeStore([
    root("3", "Message field", { status: "progress", agent: "claude", "rex.block": "b3", waiting: "you" }),
    root("4", "Empty states", { status: "review", agent: "claude", "rex.block": "b4", review: "you" }),
  ])
  store.open("3", "4")
  const refuse = (why: string | null) => (store.board.refuse("create", why), store.board.refuse("reply", why))
  refuse("no answer")
  const watcher = new Watcher(store)
  if (o.running) watcher.see(["b3", "b4"].map((b) => ({ block_id: b, session_id: "s", agent: "claude", state: "idle" })))
  const history = new History(null)
  const s = await testRender(<App store={store} watcher={watcher} actions={new Actions(store, watcher)} config={config} history={history} />, { width: o.width ?? 120, height: 20 })
  const settle = async () => {
    await act(async () => new Promise((r) => setTimeout(r, 5)))
    await s.renderOnce()
  }
  return {
    store,
    history,
    /** The board takes what it's sent from here on. */
    takes: () => refuse(null),
    /** Holds the board's answer to the next replies until the function returned is called. */
    holdReplies: () => {
      const answer = Promise.withResolvers<void>()
      const reply = store.board.reply.bind(store.board)
      store.board.reply = async (...a) => (await answer.promise, reply(...a))
      return answer.resolve
    },
    queued: () => existsSync(join(state, "queue")),
    frame: () => s.captureCharFrame(),
    settle,
    press: async (...keys: (string | { type: string })[]) => {
      for (const k of keys) {
        await act(async () => {
          if (typeof k !== "string") await s.mockInput.typeText(k.type)
          else if (k === "return") s.mockInput.pressEnter()
          else if (k === "escape") (s.mockInput.pressEscape(), await new Promise((r) => setTimeout(r, 50)))
          else s.mockInput.pressKey(k)
        })
        await s.renderOnce()
      }
    },
    fill: async (text: string) => {
      await act(async () => (s.renderer.currentFocusedRenderable as TextareaRenderable).setText(text))
      await settle()
    },
    // Until the frame says it, or fails saying what it showed.
    until: async (text: string) => {
      for (let k = 0; k < 400 && !s.captureCharFrame().includes(text); k++) await settle()
      expect(s.captureCharFrame()).toContain(text)
    },
    close: () => {
      s.renderer.destroy()
      if (had === undefined) delete process.env.BOARD_SCREEN_STATE
      else process.env.BOARD_SCREEN_STATE = had
    },
  }
}

const THREAD3 = ["b", "return"] // the board's first card
const THREAD4 = ["b", "l", "return"]

test("a new issue the board refuses keeps its form open, with the title and why; enter tries again", async () => {
  const s = await screen()
  try {
    await s.press("b", "c", { type: "Nightly backups" }, "return")
    await s.until("✕ not created: ")
    console.log(s.frame())
    expect(s.frame()).toContain("New issue in DEV")
    expect(s.frame()).toContain("Nightly backups")
    expect(s.frame()).not.toContain("couldn't create the issue")
    s.takes()
    await s.press("return")
    await s.settle()
    expect(s.store.created.map((c) => c.text)).toEqual(["Nightly backups"])
    expect(s.frame()).not.toContain("New issue in DEV")
    expect(s.frame()).not.toContain("not created")
  } finally {
    s.close()
  }
})

test("a sub-issue the board refuses keeps its form, still under its parent", async () => {
  const s = await screen()
  try {
    await s.press("b", "C", { type: "Its tests" }, "return")
    await s.until("✕ not created: ")
    expect(s.frame()).toContain("New sub-issue of DEV-3")
    expect(s.frame()).toContain("Its tests")
  } finally {
    s.close()
  }
})

test("a message the board refuses stays in the field, and nothing else happens", async () => {
  for (const running of [true, false]) {
    const s = await screen({ running })
    try {
      await s.press(...THREAD3, "i", { type: "use the old flag" }, "return")
      await s.until("✕ not sent to DEV-3: ")
      console.log(s.frame())
      expect(s.frame()).toContain("▌use the old flag")
      expect(s.frame()).not.toContain("is on the board") // the stopped agent's question
      expect(s.store.labels("3").waiting).toBe("you")
      expect(s.queued()).toBe(false)
      expect(s.history.entries).toEqual(["use the old flag"])
    } finally {
      s.close()
    }
  }
})

test("changes the board refuses leave the issue in review and the field asking for them", async () => {
  const s = await screen({ running: true })
  try {
    await s.press(...THREAD4, "x", { type: "keep the flag" }, "return")
    await s.until("✕ not sent to DEV-4: ")
    expect(s.frame()).toContain("▌keep the flag")
    expect(s.store.labels("4").status).toBe("review")
    expect(s.queued()).toBe(false)
    // Sent again, it is still a request for changes.
    s.takes()
    await s.press("return")
    await s.until("asked for changes on DEV-4")
    expect(s.store.posted.map((p) => [p.text, p.labels?.kind])).toEqual([["keep the flag", "changes"]])
    expect(s.frame()).not.toContain("▌keep the flag")
  } finally {
    s.close()
  }
})

test("leaving the thread before the refusal: ↑ brings the message back", async () => {
  const s = await screen({ running: true })
  try {
    const answer = s.holdReplies()
    await s.press(...THREAD3, "i", { type: "are you there?" }, "return", "escape", "escape")
    answer()
    await s.until("✕ not sent to DEV-3: no answer · ↑ in the field brings it back")
    expect(s.history.entries).toEqual(["are you there?"])
  } finally {
    s.close()
  }
})

test("while the board hasn't answered, a second enter sends nothing more, and what's typed on stays", async () => {
  const s = await screen({ running: true })
  try {
    s.takes()
    const answer = s.holdReplies()
    await s.press(...THREAD3, "i", { type: "first" }, "return", "return", { type: "next" })
    expect(s.frame()).toContain("› sending")
    await act(async () => answer())
    await s.until("▌next")
    expect(s.store.posted.map((p) => p.text)).toEqual(["first"])
  } finally {
    s.close()
  }
})

test("a message over the limit isn't sent: the field counts it, and enter says why", async () => {
  for (const width of [80, 120]) {
    const s = await screen({ running: true, width })
    try {
      await s.press(...THREAD3, "i")
      await s.fill("x".repeat(9500))
      expect(s.frame()).toContain("9,500 of 10,000 characters")
      await s.fill("x".repeat(12431))
      expect(s.frame()).toContain("✕ 12,431 of 10,000 characters: 2,431 too many to send")
      await s.press("return")
      console.log(s.frame())
      expect(s.frame()).toContain("✕ not sent: a message is at most 10,000 characters; this one is 12,431")
      expect(s.frame()).toContain("▌xxx")
      expect(s.queued()).toBe(false)
    } finally {
      s.close()
    }
  }
})

test("a /command with no running agent stays in the field; /tmp is full… is posted as a message", async () => {
  const s = await screen()
  try {
    s.takes()
    await s.press(...THREAD3, "i", { type: "/model opus" }, "return")
    await s.until("✕ DEV-3 has no running agent for /model")
    expect(s.frame()).toContain("▌/model opus")
    await s.fill("/tmp is full, please clean it")
    await s.press("return")
    await s.until("your message is on the board")
    expect(s.store.posted.map((p) => p.text)).toEqual(["/tmp is full, please clean it"])
  } finally {
    s.close()
  }
})

test("a refusal stays on the bottom line while he types on: only a command's own note goes with the next key (DEV-10450)", async () => {
  const s = await screen({ running: true })
  try {
    await s.press(...THREAD3, "i", { type: "are you there?" }, "return")
    await s.until("✕ not sent to DEV-3: no answer")
    await s.press({ type: " still" })
    expect(s.frame()).toContain("✕ not sent to DEV-3: no answer")
    expect(s.frame()).toContain("▌are you there? still")
  } finally {
    s.close()
  }
})

test("a /command its agent took leaves typing, so the next key is the issue's (DEV-10450)", async () => {
  const s = await screen({ running: true })
  try {
    await s.press(...THREAD3, "i", { type: "/model opus" }, "return")
    await s.until("› sent /model to claude")
    await s.press("a")
    await s.until("DEV-3 isn't in review") // a is approve, not a letter
  } finally {
    s.close()
  }
})

test("an approval the board refuses isn't shown as approved, nor landed (DEV-10484)", async () => {
  const s = await screen({ running: true })
  try {
    await s.press(...THREAD4, "a")
    await s.until("✕ DEV-4 isn't approved: no answer")
    expect(s.frame()).not.toContain("approved DEV-4: merging")
    expect(s.queued()).toBe(false)
    s.takes()
    await s.press("a")
    await s.until("approved DEV-4: merging")
    expect(s.queued()).toBe(true)
  } finally {
    s.close()
  }
})
