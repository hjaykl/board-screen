// Done and its clear-up, the runner end to end over the fake board and fake Rex (`RunnerDeps`). DEV-828:
// writing in a Done issue's thread brings its agent back, and work that needs another landing goes on a
// follow-up issue. The pure parts are in test/resurrect.test.ts.

import {
  afterAll,
  beforeAll,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { takeAnswer } from "../src/requests"
import {
  Runner,
  type RunnerDeps,
} from "../src/runner"
import {
  FakeStore,
  type Labels,
  message,
  task,
} from "./fakes"

// A throwaway repo ("proj") whose issue-620 branch landed on main (fast-forward, the branch kept).
let tmp: string, repo: string, root: string
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim()

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-done-")))
  repo = join(tmp, "proj")
  root = join(tmp, "worktrees")
  mkdirSync(repo)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "t@example.com")
  git(repo, "config", "user.name", "t")
  writeFileSync(join(repo, "a"), "1")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "first")
  git(repo, "branch", "issue-620")
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const config = () => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd: repo }) // the issue's repo

// DEV-620, Done and cleared up (no rex.block, no worktree), its conversation kept; Jacob wrote once
// after the agent's last reply it was sent (sent.upto 2). The next issue made is DEV-901.
const world = (labels: Labels = {}) =>
  new FakeStore(
    [
      task("620", { status: "done", agent: "claude", project: "screen", branch: "issue-620", resume: JSON.stringify(["claude", "--resume", "conv-620"]), "sent.upto": "2", ...labels }, { text: "Install X" }),
      message("1", "620", "go"),
      message("2", "620", "approve it"),
      message("3", "620", "merged", { author: "claude" }),
      message("4", "620", "merged now do the follow up dotfiles steps"),
    ],
    { nextId: 901 },
  )

function runner(store: FakeStore, dir: string, calls: { resume: { cwd: string; line: string; label: string }[] }) {
  return new Runner(store, config(), dir, root, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
  })
}

const firstMessage = (line: string) => readFileSync(line.match(/cat (\S+) &&/)![1]!, "utf8")

test("writing to a Done issue resurrects its agent on its branch, its worktree made again, told it's Done and merged", async () => {
  const store = world()
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, calls)
  await r.handle({ kind: "resurrect", issue: "620", repo: repo })
  await r.started()
  expect(r.lastError).toBeNull()
  const wt = join(root, "proj", "issue-620")
  expect(existsSync(wt)).toBe(true)
  expect(calls.resume.length).toBe(1)
  expect(calls.resume[0]!.cwd).toBe(wt)
  expect(calls.resume[0]!.line).toStartWith("claude --resume conv-620 ")
  const text = firstMessage(calls.resume[0]!.line)
  expect(text).toStartWith(`DEV-620 is Done and merged. Its worktree was cleared up at Done; you're back in one on issue-620, at ${wt}.\n\nJacob wrote this in its thread after that:\n\nmerged now do the follow up dotfiles steps\n\n`)
  expect(text).toContain("follow-up \"what's left\"")
  // It stays Done, with the agent's pane and an open turn.
  expect(store.issue("620").status).toBe("done")
  expect(store.labels("620")["rex.block"]).toBe("block:new")
  expect(store.labels("620")["turn.at"]).toBeString()
  expect(store.labels("620")["sent.upto"]).toBe("4")
  expect(store.labels("620").back).toBe("yes") // what it answers comes to Home
  git(repo, "worktree", "remove", wt)
})

test("its branch merged and gone, it comes back in the repo's main checkout", async () => {
  const store = world({ branch: "issue-621" }) // never existed here: as good as deleted
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  const r = runner(store, mkdtempSync(join(tmpdir(), "runner-state-")), calls)
  await r.handle({ kind: "resurrect", issue: "620", repo: repo })
  await r.started()
  expect(calls.resume[0]!.cwd).toBe(repo)
  expect(firstMessage(calls.resume[0]!.line)).toStartWith(`DEV-620 is Done and merged. Its branch issue-621 is gone, so you're in the repo's main checkout, ${repo}: don't commit there.`)
  expect(existsSync(join(root, "proj", "issue-621"))).toBe(false)
  expect(store.issue("620").status).toBe("done")
})

test("a follow-up opens a linked issue on the Done one's branch and moves the agent onto it, once", async () => {
  const store = world({ "rex.block": "block:a", "turn.at": "2026-12-14T10:00:00.000Z" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, { resume: [] })
  const req = { kind: "followUp" as const, issue: "", block: "block:a", text: "Dotfiles steps.\nRun the install.", id: "f1" }
  await r.handle(req)
  await r.handle(req) // tried again (the agent's pane is the follow-up's now): nothing new
  expect(takeAnswer("f1", dir)).toEqual({ ok: true, text: `opened DEV-901, a follow-up linked to DEV-620, and moved you onto it. Work on branch issue-620 in ${join(root, "proj", "issue-620")}, commit there, and hand off with \`issue ready "what changed"\`: it goes through review.` })
  expect(store.created.length).toBe(1)
  expect(store.created[0]!.text).toBe("Dotfiles steps.\n\nFollows DEV-620, which is Done.\n\nRun the install.")
  expect(store.created[0]!.key).toBe("follow-up:f1")
  expect(store.issue("620").status).toBe("done")
  expect(store.issue("901").status).toBe("progress")
  expect(store.labels("901")).toMatchObject({ follows: "620", agent: "claude", project: "screen", branch: "issue-620", "rex.block": "block:a", "turn.at": "2026-12-14T10:00:00.000Z", resume: store.labels("620").resume!, "sent.upto": "2" })
  expect(store.labels("620")["rex.block"]).toBeUndefined()
  expect(store.labels("620")["turn.at"]).toBeUndefined()
  expect(store.labels("620").followed).toBe("901")
  expect(store.posted).toEqual([{ id: "620", text: "Follow-up: DEV-901, Dotfiles steps. claude carries on there.", labels: { author: "runner", kind: "follow-up" }, key: "follow-up-note:f1" }])
  // Its hand-off now goes to the follow-up, and ready on the Done one says how to go on.
  await r.handle({ kind: "ready", issue: "", block: "block:a", text: "Ran it.", id: "r1" })
  expect(store.issue("901").status).toBe("review")
  store.relabel("620", { "rex.block": "block:b" })
  await r.handle({ kind: "ready", issue: "", block: "block:b", text: "x", id: "r2" })
  expect(takeAnswer("r2", dir)).toMatchObject({ ok: false, error: expect.stringContaining("issue follow-up") })
  git(repo, "worktree", "remove", join(root, "proj", "issue-620"))
})

test("with its branch gone the follow-up gets its own branch and worktree; an issue that isn't Done gets none", async () => {
  const store = world({ branch: "issue-621", "rex.block": "block:a" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, { resume: [] })
  await r.handle({ kind: "followUp", issue: "", block: "block:a", text: "More", id: "f2" })
  expect(takeAnswer("f2", dir)).toMatchObject({ ok: true, text: expect.stringContaining(`Work on branch issue-901 in ${join(root, "proj", "issue-901")}`) })
  expect(git(join(root, "proj", "issue-901"), "symbolic-ref", "--short", "HEAD")).toBe("issue-901")
  expect(store.labels("901").branch).toBe("issue-901")
  git(repo, "worktree", "remove", join(root, "proj", "issue-901"))

  const open = world({ "rex.block": "block:c" })
  open.relabel("620", { status: "progress" })
  const r2 = runner(open, dir, { resume: [] })
  await r2.handle({ kind: "followUp", issue: "", block: "block:c", text: "More", id: "f3" })
  expect(takeAnswer("f3", dir)).toMatchObject({ ok: false, error: expect.stringContaining("isn't Done") })
  expect(open.created.length).toBe(0)
})

test("asked by branch, with no pane it knows, a Done issue that has a follow-up gets no second one (DEV-10407)", async () => {
  const store = world({ branch: "issue-621", "rex.block": "block:a" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, { resume: [] })
  await r.handle({ kind: "followUp", issue: "620", text: "More", id: "f4" })
  expect(takeAnswer("f4", dir)).toMatchObject({ ok: true })
  await r.handle({ kind: "followUp", issue: "620", text: "More", id: "f4" }) // the same request again: its answer again
  expect(takeAnswer("f4", dir)).toMatchObject({ ok: true, text: expect.stringContaining("opened DEV-901") })
  await r.handle({ kind: "followUp", issue: "620", text: "Even more", id: "f5" })
  expect(takeAnswer("f5", dir)).toEqual({ ok: false, error: "DEV-620 already has a follow-up, DEV-901: carry on there, and hand off with `issue ready` from it" })
  expect(store.created.length).toBe(1)
  git(repo, "worktree", "remove", "--force", join(root, "proj", "issue-901"))
})

test("what Jacob writes while its agent is coming back reaches it once its pane is up, and opens no second tab", async () => {
  const store = world({ branch: "issue-621" }) // the main checkout: nothing to set up
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  let open!: () => void
  const opening = new Promise<void>((resolve) => (open = resolve))
  const delivered: [string, string][] = []
  const r = new Runner(store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    resume: async (o) => (calls.resume.push(o), await opening, { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
    deliver: async (row, text) => void delivered.push([row.block_id, text]),
  })
  await r.handle({ kind: "resurrect", issue: "620", repo: repo })
  while (!calls.resume.length) await Bun.sleep(1) // its first message is made: up to reply 4
  store.put(message("5", "620", "actually only the zsh part"))
  await r.handle({ kind: "resurrect", issue: "620", repo: repo }) // his second write, while it comes back
  open()
  await r.started()
  await r.handle({ kind: "resurrect", issue: "620", repo: repo }) // a third, before Rex lists its pane
  await r.started()
  expect(calls.resume.length).toBe(1)
  expect(r.lastError).toBeNull()
  expect(store.labels("620")["sent.upto"]).toBe("4")
  await r.catchUp() // its pane isn't listed yet: it waits
  expect(delivered).toEqual([])
  r.see([{ block_id: "block:new", session_id: "s", state: "idle", agent: "claude" }])
  await r.catchUp()
  await r.delivered()
  expect(delivered).toEqual([["block:new", "actually only the zsh part"]])
  expect(store.labels("620")["sent.upto"]).toBe("5")
  expect(store.labels("620")["turn.at"]).toBeString()
  await r.catchUp() // sent once
  await r.delivered()
  expect(delivered.length).toBe(1)
})

// ---- DEV-10120: what a Done issue leaves behind goes: after its answer was seen, or once what kept
// the clear-up from removing it is gone.

const MIN = 60_000
function clearing(labels: Labels, deps: Partial<RunnerDeps> = {}) {
  const store = world({ "rex.block": "block:a", ...labels })
  const closed: string[] = []
  const calls = { resume: [] as { cwd: string; line: string }[], fail: false }
  const r = new Runner(store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    closeTab: async (b) => {
      if (calls.fail) throw new Error("rex: timeout")
      closed.push(b)
      return true
    },
    deliver: async () => {},
    ...deps,
  })
  r.see([{ block_id: "block:a", session_id: "s", state: "done", agent: "claude" }])
  return { store, r, closed, calls, l: () => store.labels("620") }
}
const addWorktree = () => {
  const wt = join(root, "proj", "issue-620")
  git(repo, "worktree", "add", wt, "issue-620")
  return wt
}

test("a resurrected agent's tab and worktree stay until its answer was seen and it's been quiet, then go", async () => {
  const wt = addWorktree()
  const { store, r, closed, l } = clearing({ back: "yes", waiting: "you", "waiting.at": "2026-12-14T10:00:00Z" })
  await r.clearLeftover()
  expect(closed).toEqual([]) // he hasn't read it
  store.relabel("620", { waiting: undefined, "waiting.at": undefined, "seen.at": new Date().toISOString() })
  await r.clearLeftover()
  expect(closed).toEqual([]) // he just did
  await r.clearLeftover(Date.now() + 11 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  expect(git(repo, "branch", "--list", "issue-620")).toContain("issue-620") // the branch stays
  for (const k of ["rex.block", "back", "seen.at", "waiting", "leftover"] as const) expect(l()[k]).toBeUndefined()
  expect(l().resume).toBeString() // so writing brings it back again
  await r.clearLeftover(Date.now() + 30 * MIN)
  expect(closed.length).toBe(1)
})

test("a refused clear-up says why on the issue and once in its thread, and is tried again until the worktree is clean", async () => {
  const wt = addWorktree()
  writeFileSync(join(wt, "half-done"), "x")
  const { store, r, closed, l } = clearing({})
  await r.handle({ kind: "clearUp", issue: "620", repo: repo })
  expect(closed).toEqual([])
  expect(l().leftover).toBe("its worktree has uncommitted changes")
  const at = l()["leftover.at"]
  expect(at).toBeString()
  expect(r.lastError).toBe("DEV-620 is done, but its worktree has uncommitted changes, so it isn't cleared up")
  expect(store.posted.map((p) => [p.labels, p.text])).toEqual([[{ author: "runner", kind: "leftover" }, expect.stringContaining(`${wt} has uncommitted changes. Commit or discard them, or ask claude to here`)]])
  // Not on every look, and no more said while nothing changed.
  rmSync(join(wt, "half-done"))
  await r.clearLeftover()
  expect(existsSync(wt)).toBe(true)
  writeFileSync(join(wt, "half-done"), "x")
  await r.clearLeftover(Date.now() + 2 * MIN)
  expect(l()["leftover.at"]).toBe(at!)
  expect(store.posted.length).toBe(1)
  // Clean again: it goes, and the issue says nothing is left.
  rmSync(join(wt, "half-done"))
  await r.clearLeftover(Date.now() + 4 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  for (const k of ["rex.block", "leftover", "leftover.at"] as const) expect(l()[k]).toBeUndefined()
})

test("a tab that wouldn't close keeps its labels, so a later look (or another runner) finishes it", async () => {
  const wt = addWorktree()
  const { r, closed, calls, l } = clearing({})
  calls.fail = true
  await r.clearLeftover()
  expect(l()["rex.block"]).toBe("block:a")
  expect(l().leftover).toBe("its tab didn't close: rex: timeout")
  expect(existsSync(wt)).toBe(true)
  calls.fail = false
  await r.clearLeftover(Date.now() + 2 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  expect(l().leftover).toBeUndefined()
})

test("the runner's look does it by itself, for a Done issue nobody asked to clear up", async () => {
  const closed: string[] = []
  const store = world({ "rex.block": "block:a", branch: "issue-621" })
  store.retask("620", { state: "completed" })
  const r = new Runner(store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    listAgents: async () => [{ block_id: "block:a", session_id: "s", state: "done" }] as never,
    closeTab: async (b) => (closed.push(b), true),
  })
  await r.tick()
  expect(r.lastError).toBeNull()
  expect(closed).toEqual(["block:a"])
  expect(store.labels("620")["rex.block"]).toBeUndefined()
})

// ---- DEV-10407: canceling an issue stops its agent and clears up, as Done does, without completing anything.

test("a canceled issue's agent is stopped mid-work: its tab and its reviewer's close, a clean worktree goes, the live labels go", async () => {
  const wt = addWorktree()
  const { store, r, closed, l } = clearing({ "turn.at": "2026-12-15T08:00:00Z", waiting: "you", "waiting.at": "2026-12-15T08:00:00Z", "review.block": "block:rev", review: "agent" })
  store.relabel("620", { status: "canceled" })
  r.see([{ block_id: "block:a", session_id: "s", state: "working", agent: "claude" }])
  await r.clearLeftover()
  expect(closed).toEqual(["block:a", "block:rev"])
  expect(existsSync(wt)).toBe(false)
  expect(git(repo, "branch", "--list", "issue-620")).toContain("issue-620") // the branch stays
  for (const k of ["rex.block", "turn.at", "waiting", "waiting.at", "review.block", "review"] as const) expect(l()[k]).toBeUndefined()
  expect(store.issue("620").status).toBe("canceled")
  expect(l().resume).toBeString()
  await r.clearLeftover()
  expect(closed.length).toBe(2) // once
})

test("a canceled issue's dirty worktree stays, said once, but its agent is stopped all the same", async () => {
  const wt = addWorktree()
  writeFileSync(join(wt, "half-done"), "x")
  const { store, r, closed, l } = clearing({ "turn.at": "2026-12-15T08:00:00Z" })
  store.relabel("620", { status: "canceled" })
  await r.clearLeftover()
  expect(closed).toEqual(["block:a"])
  expect(l()["rex.block"]).toBeUndefined()
  expect(l().leftover).toBe("its worktree has uncommitted changes")
  expect(store.posted.map((p) => p.text)).toEqual([expect.stringContaining(`**DEV-620 is Canceled, but not cleared up**: ${wt} has uncommitted changes. Commit or discard them: the worktree goes`)])
  rmSync(join(wt, "half-done"))
  await r.clearLeftover(Date.now() + 2 * MIN)
  expect(existsSync(wt)).toBe(false)
  expect(l().leftover).toBeUndefined()
})

test("nothing is cleared up under a canceled issue the runner is starting an agent on", async () => {
  // Resurrecting its agent is a start in flight, held there: its pane never comes into view.
  const { store, r, closed } = clearing({}, { focusBlock: () => new Promise<boolean>(() => {}) })
  store.relabel("620", { status: "canceled" })
  await r.handle({ kind: "resurrect", issue: "620", repo: repo })
  await r.clearLeftover()
  expect(closed).toEqual([])
})

test("nothing is cleared up under an open issue that shares its branch", async () => {
  const { store, r, closed } = clearing({})
  store.put(task("901", { status: "progress", branch: "issue-620" }, { text: "Follow-up" }))
  await r.clearLeftover()
  expect(closed).toEqual([])
  store.relabel("901", { status: "done" })
  await r.clearLeftover()
  expect(closed).toEqual(["block:a"])
})

test("a message to a Done issue's running agent makes its answer his to read; one that finds it just cleared up brings it back", async () => {
  const { store, r, calls, l } = clearing({ branch: "issue-621", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T10:00:00Z" })
  await r.handle({ kind: "send", issue: "620", text: "commit it", upto: "4" })
  await r.delivered()
  expect(l().back).toBe("yes")
  expect(l()["turn.at"]).toBeString()
  expect(l().leftover).toBeUndefined() // judged afresh after its turn
  store.relabel("620", { "rex.block": undefined, "turn.at": undefined, "sent.upto": "2" })
  r.see([])
  await r.handle({ kind: "send", issue: "620", text: "merged now do the follow up dotfiles steps", upto: "4" })
  await r.started()
  expect(calls.resume.length).toBe(1)
  expect(firstMessage(calls.resume[0]!.line)).toContain("merged now do the follow up dotfiles steps")
  expect(l()["rex.block"]).toBe("block:new")
  expect(l()["seen.at"]).toBeString()
})
