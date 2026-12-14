import { expect, test } from "bun:test"
import type { MessageView } from "@vercel/board"
import { toIssue, type Team } from "../src/model"
import type { Store } from "../src/store"
import { Watcher } from "../src/watch"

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
