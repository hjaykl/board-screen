// A short run (DEV-16994): the rules (src/short-run.ts), and the runner's part (src/runner/short-run.ts)
// with a made-up run, not the keeper's: what it is given (root, labels, words, how it posts) is all it
// uses. The keeper's own runs are tested in test/keeper.test.ts.

import {
  expect,
  test,
} from "bun:test"
import { tmpdir } from "node:os"
import type { Label } from "../src/labels"
import {
  Ctx,
  defaultDeps,
} from "../src/runner/context"
import {
  askedRun,
  followRun,
  type Run,
  startRun,
  type Tab,
} from "../src/runner/short-run"
import {
  runsFailed,
  runWrites,
} from "../src/short-run"
import { TURN_ENDS_AFTER_GONE } from "../src/turns"
import {
  FakeStore,
  project,
} from "./fakes"

const MIN = 60_000

// ---- the rules

test("a run writes while its pane is listed, or for Rex's grace after its tab opened", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z")
  const iso = (ms: number) => new Date(ms).toISOString()
  expect(runWrites(null, iso(now), () => true, now)).toBe(false)
  expect(runWrites("block:a", iso(now - MIN), (b) => b === "block:a", now)).toBe(true)
  expect(runWrites("block:a", iso(now - 5000), () => false, now)).toBe(true)
  expect(runWrites("block:a", iso(now - TURN_ENDS_AFTER_GONE - 1), () => false, now)).toBe(false)
  expect(runWrites("block:a", null, () => false, now)).toBe(false)
})

test("the failed label counts runs, and a missing or broken one is none", () => {
  expect([runsFailed(null), runsFailed(""), runsFailed("x"), runsFailed("-2"), runsFailed("2")]).toEqual([0, 0, 0, 0, 2])
})

// ---- the runner's part, with a made-up run

const L = (name: string) => name as Label
/** The project root's labels, the made-up run's among them. */
const trial = (store: FakeStore) => store.labels("200") as Record<string, string | undefined>
function setup() {
  const spawned: any[] = []
  const closed: string[] = []
  const answers: Record<string, string> = {}
  const posts: { text: string; at: string }[] = []
  const store = new FakeStore([project("200", "q")])
  const c = new Ctx(
    store,
    { profiles: { small: { agent: "pi" } }, reviewer: "small", repos: {}, cwd: tmpdir() } as any,
    defaultDeps({
      answer: async (b: string) => answers[b] ?? "",
      spawn: async (o: any) => (spawned.push(o), { block_id: `block:t${spawned.length}`, session_id: "s" }),
      closeTab: async (b: string) => (closed.push(b), true),
      waits: [],
    }),
    undefined,
  )
  const starts = new Map<string, Promise<void>>()
  const run: Run = {
    root: "200",
    labels: { at: L("trial.at"), block: L("trial.block"), failed: L("trial.failed"), opened: L("trial.opened"), posted: L("trial.posted") },
    limit: 10 * MIN,
    tries: 2,
    starts,
    key: "q",
    post: async (text, at) => {
      posts.push({ text, at })
    },
    words: {
      reply: "the trial's answer",
      one: "an answer",
      who: "the trial",
      tab: "the trial's tab",
      justOpened: "the trial's tab just opened",
      doing: "trying q",
      job: "try things",
      busy: "the trial is already at it",
      again: "when you ask",
    },
  }
  const tab: Tab = { profile: "small", label: "q trial", session: "q", folder: () => "/made/up", brief: async () => "Say hello." }
  return { c, store, run, tab, spawned, closed, answers, posts, starts }
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5)
}

test("a run opens its tab with what it's given, labels its root, and posts its last reply once, keyed by its start", async () => {
  const { c, store, run, tab, spawned, closed, answers, posts, starts } = setup()
  const started = startRun(c, run, tab)
  expect(starts.has("q")).toBe(true) // in flight on the context, for idle()
  await started
  expect(starts.size).toBe(0)
  expect(spawned).toEqual([{ profile: { agent: "pi" }, cwd: "/made/up", label: "q trial", brief: "Say hello.", session: "q" }])
  const l = trial(store)
  expect(l["trial.block"]).toBe("block:t1")
  expect(l["trial.opened"]! >= l["trial.at"]!).toBe(true)
  await expect(askedRun(c, run, tab)).rejects.toThrow("the trial is already at it") // opened just now

  answers["block:t1"] = "  Hello.  "
  c.rows.set("block:t1", { block_id: "block:t1", session_id: "s", state: "done", since: new Date(Date.parse(l["trial.at"]!) + 1000).toISOString(), agent: "pi" } as any)
  followRun(c, run, Date.now())
  followRun(c, run, Date.now()) // being posted: not twice
  await until(() => c.posting.size === 0) // posted or not, labelled and closed
  expect(posts).toEqual([{ text: "Hello.", at: l["trial.at"]! }])
  expect(closed).toEqual(["block:t1"])
  expect(trial(store)).toMatchObject({ "trial.at": l["trial.at"], "trial.posted": l["trial.at"] })
  expect(trial(store)["trial.opened"]).toBeUndefined()
  expect(c.posting.size).toBe(0)
})

test("a run that ends with nothing to post says so in its own words, counts it, and says when it runs again at its tries", async () => {
  const { c, store, run, closed, posts } = setup()
  const at = new Date(Date.now() - 5 * MIN).toISOString()
  for (let k = 1; k <= 2; k++) {
    store.relabel("200", { "trial.block": `block:e${k}`, "trial.at": at, "trial.opened": at })
    c.rows.set(`block:e${k}`, { block_id: `block:e${k}`, session_id: "s", state: "error", since: new Date(Date.now() - MIN).toISOString(), agent: "pi" } as any)
    followRun(c, run, Date.now())
    await until(() => c.posting.size === 0)
    expect(trial(store)["trial.failed"]).toBe(String(k))
  }
  expect(posts).toEqual([])
  expect(closed).toEqual(["block:e1", "block:e2"])
  expect(c.error).toBe("the trial ended without an answer (it stopped with an error); it has posted nothing 2 runs in a row, so it runs again when you ask")
})

test("a run past its limit is closed with nothing posted, and a tab that failed to label is closed again", async () => {
  const { c, store, run, tab, closed, posts } = setup()
  store.relabel("200", { "trial.block": "block:o", "trial.at": new Date(Date.now() - 11 * MIN).toISOString() })
  c.rows.set("block:o", { block_id: "block:o", session_id: "s", state: "working", agent: "pi" } as any)
  followRun(c, run, Date.now())
  await until(() => c.posting.size === 0)
  expect(posts).toEqual([])
  expect(closed).toEqual(["block:o"])
  expect(c.error).toBe("the trial ran past 10 minutes without an answer, so its tab was closed")

  // Its pane's label refused for good (after its start was written): nobody would follow it, so its tab goes.
  const refusing: Tab = { ...tab, brief: async () => (store.board.refuse("label", "no", 403), "Say hello.") }
  await expect(startRun(c, run, refusing)).rejects.toThrow()
  store.board.refuse("label", null)
  expect(closed).toEqual(["block:o", "block:t1"])
  expect(trial(store)["trial.block"]).toBeUndefined()
  await expect(startRun(c, run, { ...tab, profile: "nobody" })).rejects.toThrow("no agent profile named nobody to try things")
})
