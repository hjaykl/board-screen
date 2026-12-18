// A start that fails is tried once more, then says why (DEV-18131): the rule's words with plain values,
// then the runner over FakeStore, its Rex faked, and a real worktree setup in a temporary repo.

import {
  expect,
  test,
} from "bun:test"
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { needsYou } from "../src/model"
import { Runner } from "../src/runner"
import {
  triedAgain,
  whyNotStarted,
} from "../src/starting"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  type Labels,
  task,
} from "./fakes"

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "start-again-")))

/** A runner over DEV-7, assigned to claude in Todo; `spawn` is called for each tab, given which try it is. */
function world(spawn: (n: number, store: FakeStore) => void = () => {}, o: { hooks?: Record<string, { worktreeSetup: string }>; cwd?: string; labels?: Labels } = {}) {
  const store = new FakeStore([task("7", { status: "todo", agent: "claude", ...o.labels }, { text: "Do it" })])
  const tries = { n: 0 }
  const rex = {
    listAgents: async () => [],
    spawn: async () => {
      spawn(++tries.n, store)
      return { block_id: `block:${tries.n}`, session_id: "s" }
    },
    closeTab: async () => true,
    waits: [],
  }
  const cwd = o.cwd ?? temp()
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" } }, reviewer: "claude", repos: {}, cwd, ...(o.hooks ? { hooks: o.hooks } : {}) }, temp(), temp(), rex as any)
  const look = async () => {
    await runner.tick()
    await runner.started()
  }
  return { actions: new Actions(store, new Watcher(store)), cwd, look, runner, store, tries }
}

/** A git repo whose worktrees are set up by `command`. */
function repoWith(command: string) {
  const dir = temp()
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  return { cwd: dir, hooks: { [dir]: { worktreeSetup: command } } }
}

const boom = () => {
  throw new Error("Rex has no sessions open")
}

test("why a start failed: the setup log's last line that says something, else the error", () => {
  expect(whyNotStarted("its worktree's setup failed", { output: "added 3\n\u001b[31mnpm error\u001b[0m no lockfile  \n\n", code: 1 })).toBe("npm error no lockfile")
  expect(whyNotStarted("its worktree's setup failed", { output: " \n", code: 4 })).toBe("its setup failed (exit 4), and its log is empty")
  expect(whyNotStarted("Rex has no sessions open")).toBe("Rex has no sessions open")
  expect(whyNotStarted("Command failed: rex do -s x agent_spawn")).toContain("Rex didn't answer")
  expect(triedAgain("Command failed: rex do -s x agent_spawn")).toBe(false)
  expect(triedAgain("Rex has no sessions open")).toBe(true)
})

test("a start that fails once and works the second time just starts", async () => {
  const w = world((n) => void (n === 1 && boom()))
  await w.look()
  expect(w.tries.n).toBe(2)
  expect(w.store.labels("7")).toMatchObject({ "rex.block": "block:2", status: "progress" })
  expect(w.store.labels("7").start).toBeUndefined()
  expect(w.store.posted).toEqual([])
})

test("a setup that passes the second time leaves nothing in the thread", async () => {
  const w = world(undefined, repoWith('[ -e "$BOARD_REPO/once" ] || { touch "$BOARD_REPO/once"; echo "registry timed out"; exit 1; }'))
  await w.look()
  expect(w.tries.n).toBe(1)
  expect(w.store.posted).toEqual([])
  expect(w.store.labels("7").waiting).toBeUndefined()
  expect(w.store.labels("7")["rex.block"]).toBe("block:1")
})

test("a setup that fails twice says why, once, and waits; A on the same profile starts it", async () => {
  const w = world(undefined, repoWith('echo run >> "$BOARD_REPO/runs"; [ -e "$BOARD_REPO/ok" ] || { echo "npm error no lockfile"; exit 1; }'))
  const runs = async () => (await Bun.file(join(w.cwd, "runs")).text()).trim().split("\n").length
  await w.look()
  await w.look() // left alone now
  expect(await runs()).toBe(2)
  expect(w.store.labels("7")).toMatchObject({ start: "failed", "start.why": "npm error no lockfile" })
  expect(w.store.posted.map((p) => p.labels!.kind)).toEqual(["setup-failed"])
  expect(needsYou(w.store.issues()).map((n) => [n.kind, n.msg])).toEqual([["start", "npm error no lockfile"]])

  writeFileSync(join(w.cwd, "ok"), "")
  expect(await w.actions.assign(w.store.issue("7"), "claude", w.cwd)).toBe("claude starts now")
  expect(needsYou(w.store.issues())).toEqual([]) // not his while it starts
  await w.look()
  expect(await runs()).toBe(3)
  expect(w.store.labels("7")).toMatchObject({ "rex.block": "block:1", status: "progress" })
  expect(w.store.labels("7")["start.why"]).toBeUndefined()
})

test("a move to Todo clears a failed start and its reason; in Backlog it isn't a row", async () => {
  const w = world(boom)
  await w.look()
  expect(w.tries.n).toBe(2)
  await w.actions.move(w.store.issue("7"), "backlog", w.cwd)
  expect(needsYou(w.store.issues())).toEqual([])
  await w.actions.move(w.store.issue("7"), "todo", w.cwd)
  expect(w.store.labels("7").start).toBeUndefined()
  expect(w.store.labels("7")["start.why"]).toBeUndefined()
  await w.look()
  expect(w.tries.n).toBe(4)
})

test("Rex giving no answer isn't tried again: its tab may have opened", async () => {
  const w = world(() => {
    throw new Error("Command failed: rex do -s s agent_spawn")
  })
  await w.look()
  expect(w.tries.n).toBe(1)
  expect(w.store.labels("7")["start.why"]).toContain("its tab may be open")
})

test("an issue Jacob moved while its start failed isn't tried again, nor marked", async () => {
  const w = world((_, store) => {
    store.relabel("7", { status: "backlog" })
    boom()
  })
  await w.look()
  expect(w.tries.n).toBe(1)
  expect(w.store.labels("7").start).toBeUndefined()
})

test("A on an In Progress issue whose agent is gone is tried twice too, and says why", async () => {
  const w = world(boom, { labels: { status: "progress", "rex.block": "block:old", start: "failed", "start.why": "an older reason" } })
  await w.look() // only A starts one in progress
  expect(w.tries.n).toBe(0)
  await w.runner.handle({ kind: "assign", issue: "7", profile: "claude", repo: w.cwd })
  await w.runner.started()
  expect(w.tries.n).toBe(2)
  expect(needsYou(w.store.issues()).map((n) => [n.kind, n.msg])).toEqual([["start", "Rex has no sessions open"]])
})

test("a mark the board didn't take is written later, not the agent started on every look", async () => {
  const w = world((n, store) => {
    if (n === 2) store.board.refuse("label", "the board is down", 503)
    boom()
  })
  await w.look()
  await w.look()
  expect(w.tries.n).toBe(2)
  expect(w.store.labels("7").start).toBeUndefined()
  w.store.board.refuse("label", null)
  await w.look()
  await Bun.sleep(0)
  expect(w.tries.n).toBe(2)
  expect(w.store.labels("7")).toMatchObject({ start: "failed", "start.why": "Rex has no sessions open" })
})

test("an agent whose pane is gone is a row; a reply of its own comes first, and not in other columns", () => {
  const store = new FakeStore([task("1", { status: "progress", agent: "claude" }), task("2", { status: "progress", agent: "claude", waiting: "you" }), task("3", { status: "todo", agent: "claude" })])
  const since = "2026-12-18T10:00:00.000Z"
  const dead = new Map(["1", "2", "3"].map((id) => [id, since]))
  expect(needsYou(store.issues(), new Map(), dead).filter((n) => n.kind === "stuck").map((n) => [n.issue.id, n.issue.stuck?.kind, n.since])).toEqual([["1", "gone", since]])
  expect(needsYou(store.issues(), new Map(), dead).find((n) => n.issue.id === "2")!.kind).toBe("reply")
  expect(needsYou(store.issues())).toHaveLength(1)
})
