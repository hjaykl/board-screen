// `issue suggest` and the keeper's pane, as bin/issue runs them (DEV-147): a process of its own, known
// only by its pane ($REX_BLOCK). The keeper's suggestion goes through the queue to a runner over the fake
// board; Jacob's writing commands from its pane are refused against a real board (src/server/board.ts).

import {
  afterEach,
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  lock,
  unlock,
} from "../src/requests"
import { Runner } from "../src/runner"
import { serveBoard } from "../src/server/board"
import { Store } from "../src/store"
import {
  FakeStore,
  project,
  task,
} from "./fakes"
import { freePort } from "./ports"

const CLI = join(import.meta.dir, "../bin/issue")
const temp = (name: string) => mkdtempSync(join(tmpdir(), `${name}-`))

async function issue(dir: string, args: string[], o: { block?: string; env?: Record<string, string> } = {}) {
  const p = Bun.spawn([CLI, ...args], { cwd: dir, env: { ...process.env, BOARD_SCREEN_STATE: dir, REX_BLOCK: o.block ?? "", ...o.env }, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { out: out.trim(), err: err.trim(), code }
}

const closing: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closing.splice(0)) await close()
})

test("the keeper suggests from its pane through the runner; from any other pane it is refused", async () => {
  const dir = temp("suggest-cli")
  // Its keeper at work, as the runner started it a moment ago.
  const now = new Date().toISOString()
  const store = new FakeStore([project("100", "screen", { "keeper.block": "block:keep", "keeper.at": now, "keeper.opened": now }), task("1", { status: "backlog", project: "screen" }, { text: "One" })], { nextId: 1000 })
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" } }, defaultProfile: "claude", reviewer: "claude", repos: {}, cwd: dir }, dir, temp("suggest-cli-worktrees"), { listAgents: async () => [{ block_id: "block:keep", session_id: "s", state: "working", agent: "claude" }] })
  expect(lock(dir)).toBe(true)
  let open = true
  const looking = (async () => {
    while (open) {
      await runner.tick()
      await Bun.sleep(20)
    }
  })()
  closing.push(async () => {
    open = false
    await looking
    unlock(dir)
  })
  const filed = await issue(dir, ["suggest", "move", "DEV-1", "todo", "--why", "It's next, and nothing is in Todo."], { block: "block:keep" })
  expect(filed).toEqual({ code: 0, err: "", out: "filed DEV-1000: Move DEV-1 to Todo for claude" })
  expect(store.suggestion("1000")).toMatchObject({ by: "keeper", project: "screen", why: "It's next, and nothing is in Todo." })
  const other = await issue(dir, ["suggest", "move", "DEV-1", "todo", "--why", "x"], { block: "block:worker" })
  expect(other).toMatchObject({ code: 1, err: "issue: only a project's keeper, or the lead, files a suggestion, from its own pane, and this pane is neither" })
  expect(await issue(dir, ["suggest", "move", "DEV-1", "todo"], { block: "block:keep" })).toMatchObject({ code: 2, err: expect.stringContaining("a suggestion needs --why") })
}, 30000)

test("from a keeper's pane, or the lead's, Jacob's writing commands are refused and reading ones run", async () => {
  const dir = temp("suggest-cli")
  const port = freePort()
  const url = `http://127.0.0.1:${port}/api/board`
  const secret = "j".repeat(43)
  const server = await serveBoard({ dir: temp("suggest-cli-board"), url, callers: new Map([["jacob", secret]]), owner: "jacob", port })
  const was = { BOARD_URL: process.env.BOARD_URL!, BOARD_TOKEN: process.env.BOARD_TOKEN! }
  const team = { channel: "dev", key: "DEV", name: "Dev" }
  const config = join(dir, "config.json")
  writeFileSync(config, JSON.stringify({ teams: [team] }))
  try {
    Object.assign(process.env, { BOARD_URL: url, BOARD_TOKEN: secret })
    const store = new Store([team])
    await store["team"].post(team.channel, { text: "screen", labels: { kind: "project", project: "screen", "keeper.block": "block:keep" } })
    const made = await store.createIssue(team, "Add a retry", { status: "backlog", project: "screen" })
    store.stop()
    const env = { BOARD_URL: url, BOARD_TOKEN: secret, BOARD_SCREEN_CONFIG: config }
    const keeper = { block: "block:keep", env }
    const move = await issue(dir, ["move", made.key, "todo"], keeper)
    expect(move.code).toBe(1)
    expect(move.err).toStartWith("issue: you're screen's keeper: `issue move` is Jacob's, and from here only reading runs")
    expect((await issue(dir, ["new", "Something"], keeper)).err).toContain("`issue new` is Jacob's")
    expect(await issue(dir, ["list"], keeper)).toMatchObject({ code: 0, out: expect.stringContaining("Add a retry") })
    expect((await issue(dir, ["milestone", "list"], keeper)).code).toBe(0)
    expect((await issue(dir, ["cancel", made.key], keeper)).err).toContain("`issue cancel` is Jacob's")
    // The lead's pane likewise, and no agent's writes the focus note (DEV-135).
    await store["team"].post(team.channel, { text: "The work laptop", labels: { kind: "lead", "lead.block": "block:lead" } })
    const lead = { block: "block:lead", env }
    expect((await issue(dir, ["focus", "theirs"], lead)).err).toStartWith("issue: you're the lead: `issue focus` is Jacob's")
    for (const pane of [lead, keeper]) expect((await issue(dir, ["focus", "--ship the laptop"], pane)).err).toContain("`issue focus` is Jacob's") // review 1
    expect((await issue(dir, ["move", made.key, "todo"], lead)).err).toStartWith("issue: you're the lead: `issue move` is Jacob's")
    expect((await issue(dir, ["lead"], lead)).err).toContain("`issue lead` is Jacob's")
    expect(await issue(dir, ["focus"], lead)).toMatchObject({ code: 0, out: "The work laptop" })
    expect((await issue(dir, ["lead", "--brief"], lead)).out).toContain("> The work laptop")
    expect((await issue(dir, ["focus", "theirs"], keeper)).err).toContain("`issue focus` is Jacob's")
    expect((await issue(dir, ["focus", "Release v1"], { env })).code).toBe(0)
    expect((await issue(dir, ["focus"], { env })).out).toStartWith("Release v1\n(set ")
    // Anywhere else it is Jacob's, as before.
    expect(await issue(dir, ["cancel", made.key], { env })).toMatchObject({ code: 0, out: `canceled ${made.key}` })
  } finally {
    Object.assign(process.env, was)
    await server.stop()
  }
}, 30000)
