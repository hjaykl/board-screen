import { expect, test } from "bun:test"
import type { MessageView } from "@vercel/board"
import { toIssue, type Team } from "../src/model"
import type { Store } from "../src/store"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { changesForWorker, questionForWorker, Watcher } from "../src/watch"

const team: Team = { channel: "dev", key: "DEV", name: "Dev" }
const issue = toIssue({ id: "15", channel: "dev", text: "x", re: null, labels: { status: "review" }, deleted: false, createdAt: "", version: 1, task: { state: "waiting", needs: ["12"] } } as unknown as MessageView, [team])!

function fake() {
  const did: string[] = []
  const store = {
    openNeeds: () => ["12"],
    keyOf: (id: string) => `DEV-${id}`,
    labelOf: () => null,
    dropNeeds: async () => void did.push("drop"),
    reply: async (_id: string, text: string) => void did.push(`reply: ${text}`),
    label: async (_id: string, set: Record<string, string>) => void did.push(`label: ${set.status}`),
  } as unknown as Store
  return { watcher: new Watcher(store), did }
}

test("Done asks first while the issue still waits on others", async () => {
  const { watcher } = fake()
  expect(await watcher.beforeDone(issue, "/nowhere")).toEqual({ question: "DEV-15 still waits on DEV-12: Done anyway?", drop: ["12"] })
})

test("a yes drops the needs, says which in the thread, then moves it", async () => {
  const { watcher, did } = fake()
  await watcher.move(issue, "done", "/nowhere", ["12"])
  expect(did).toEqual(["drop", "reply: Moved to Done while it still waited on DEV-12: that need was dropped, so its task completes.", "label: done"])
})

// DEV-830: writing during Jacob's review is a question; asking for changes is explicit.
function talking() {
  const state = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  process.env.BOARD_SCREEN_STATE = state
  const did: string[] = []
  const store = {
    labelOf: (_id: string, k: string) => (k === "rex.block" ? "b1" : null),
    reply: async (_id: string, text: string, labels?: Record<string, string>) => (did.push(`reply${labels?.kind ? ` (${labels.kind})` : ""}: ${text}`), { id: "m1" }),
    label: async (_id: string, set: Record<string, string>, unset: string[] = []) => void did.push(`label: ${JSON.stringify(set)} -${unset.join(",")}`),
  } as unknown as Store
  const watcher = new Watcher(store)
  ;(watcher as unknown as { rows: Map<string, unknown> }).rows.set("b1", { block_id: "b1" })
  const sent = () => {
    const q = join(state, "queue")
    return readdirSync(q).sort().map((f) => JSON.parse(readFileSync(join(q, f), "utf8")).text as string)
  }
  return { watcher, did, sent }
}
const inReview = { ...issue, review: "you", waitingYou: true }

test("a question during Jacob's review reaches the worker and leaves the issue in review", async () => {
  const { watcher, did, sent } = talking()
  expect(await watcher.message(inReview, "what needs to happen in dotfiles?")).toBe("sent")
  expect(did).toEqual(["reply: what needs to happen in dotfiles?", "label: {} -waiting,waiting.at"])
  expect(did.join()).not.toContain("progress")
  expect(sent()).toEqual([questionForWorker("what needs to happen in dotfiles?")])
  expect(sent()[0]).toContain("not a request for changes")
})

test("asking for changes during Jacob's review sends it back to In Progress, to the same agent", async () => {
  const { watcher, did, sent } = talking()
  expect(await watcher.requestChanges(inReview, "keep the old flag too")).toBe("sent")
  expect(did).toEqual(['reply (changes): keep the old flag too', 'label: {"status":"progress"} -review,review.fix,waiting,waiting.at'])
  expect(sent()).toEqual([changesForWorker("keep the old flag too")])
})

test("outside Jacob's review, writing and asking for changes are both plain messages", async () => {
  const { watcher, did, sent } = talking()
  const working = { ...issue, status: "progress" as const, waitingYou: false }
  await watcher.message(working, "how's it going?")
  await watcher.requestChanges({ ...issue, review: "agent" }, "also this")
  expect(did).toEqual(["reply: how's it going?", "reply: also this"])
  expect(sent()).toEqual(["how's it going?", "also this"])
})
