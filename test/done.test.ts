// DEV-828: writing in a Done issue's thread brings its agent back (the runner's side), and work that
// needs another landing goes on a follow-up issue. The pure parts are in test/resurrect.test.ts.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { takeAnswer } from "../src/requests"
import { Runner } from "../src/runner"
import type { Store } from "../src/store"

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

type Labels = Record<string, string>
const config = () => ({ profiles: {}, reviewer: "reviewer", repos: {}, cwd: repo }) // the issue's repo
const TEAM = { channel: "c", key: "DEV", name: "Dev" }

// DEV-620, Done and cleared up (no rex.block, no worktree), its conversation kept; Jacob wrote once
// after the agent's last reply it was sent (sent.upto 2).
function world(labels: Labels = {}) {
  const issues: { id: string; status: string; title: string; labels: Labels }[] = [
    { id: "620", status: "done", title: "Install X", labels: { agent: "claude", project: "screen", branch: "issue-620", resume: JSON.stringify(["claude", "--resume", "conv-620"]), "sent.upto": "2", ...labels } },
  ]
  const posted: { id: string; text: string; labels?: Labels; key: string }[] = []
  const created: { title: string; labels: Labels; key?: string }[] = []
  const reply = (id: string, text: string, agent = false) => ({ id, who: agent ? "claude" : "jacob", agent, kind: null, text, at: "", version: 1 })
  const thread = [reply("1", "go"), reply("2", "approve it"), reply("3", "merged", true), reply("4", "merged now do the follow up dotfiles steps")]
  const asIssue = (i: (typeof issues)[number]) => ({ id: i.id, key: `DEV-${i.id}`, team: TEAM, title: i.title, status: i.status, agent: i.labels.agent ?? null, parent: i.labels.parent ?? null, project: i.labels.project ?? null })
  const store = {
    error: null as string | null,
    issues: () => issues.map(asIssue),
    labelOf: (id: string, k: string) => issues.find((i) => i.id === id)?.labels[k] ?? null,
    keyOf: (id: string) => `DEV-${id}`,
    projectLabel: () => null,
    thread: async () => [...thread],
    async label(id: string, set: Labels, unset: string[] = []) {
      const i = issues.find((x) => x.id === id)!
      Object.assign(i.labels, set)
      for (const k of unset) delete i.labels[k]
      if (set.status) i.status = set.status
    },
    async reply(id: string, text: string, labels: Labels | undefined, key: string) {
      if (!posted.some((p) => p.key === key)) posted.push({ id, text, labels, key })
      return { id: "m" }
    },
    async createIssue(_team: unknown, text: string, labels: Labels, o: { key?: string } = {}) {
      created.push({ title: text, labels, key: o.key })
      const i = { id: String(900 + created.length), status: labels.status ?? "todo", title: text.split("\n")[0]!, labels: { ...labels } }
      issues.push(i)
      return asIssue(i)
    },
  }
  return { issues, store, posted, created, thread, reply }
}

function runner(store: unknown, dir: string, calls: { resume: { cwd: string; line: string; label: string }[] }) {
  return new Runner(store as Store, config(), dir, root, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
  })
}

const firstMessage = (line: string) => readFileSync(line.match(/cat (\S+) &&/)![1]!, "utf8")

test("writing to a Done issue resurrects its agent on its branch, its worktree made again, told it's Done and merged", async () => {
  const { issues, store } = world()
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, calls)
  await r.handle({ kind: "resurrect", issue: "620", cwd: repo })
  await r.started()
  expect((r as unknown as { error: string | null }).error).toBeNull()
  const wt = join(root, "proj", "issue-620")
  expect(existsSync(wt)).toBe(true)
  expect(calls.resume.length).toBe(1)
  expect(calls.resume[0]!.cwd).toBe(wt)
  expect(calls.resume[0]!.line).toStartWith("claude --resume conv-620 ")
  const text = firstMessage(calls.resume[0]!.line)
  expect(text).toStartWith(`DEV-620 is Done and merged. Its worktree was cleared up at Done; you're back in one on issue-620, at ${wt}.\n\nJacob wrote this in its thread after that:\n\nmerged now do the follow up dotfiles steps\n\n`)
  expect(text).toContain("follow-up \"what's left\"")
  // It stays Done, with the agent's pane and an open turn.
  expect(issues[0]!.status).toBe("done")
  expect(issues[0]!.labels["rex.block"]).toBe("block:new")
  expect(issues[0]!.labels["turn.at"]).toBeString()
  expect(issues[0]!.labels["sent.upto"]).toBe("4")
  expect(issues[0]!.labels.back).toBe("yes") // what it answers comes to Home
  git(repo, "worktree", "remove", wt)
})

test("its branch merged and gone, it comes back in the repo's main checkout", async () => {
  const { issues, store } = world({ branch: "issue-621" }) // never existed here: as good as deleted
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  const r = runner(store, mkdtempSync(join(tmpdir(), "runner-state-")), calls)
  await r.handle({ kind: "resurrect", issue: "620", cwd: repo })
  await r.started()
  expect(calls.resume[0]!.cwd).toBe(repo)
  expect(firstMessage(calls.resume[0]!.line)).toStartWith(`DEV-620 is Done and merged. Its branch issue-621 is gone, so you're in the repo's main checkout, ${repo}: don't commit there.`)
  expect(existsSync(join(root, "proj", "issue-621"))).toBe(false)
  expect(issues[0]!.status).toBe("done")
})

test("a follow-up opens a linked issue on the Done one's branch and moves the agent onto it, once", async () => {
  const { issues, store, posted, created } = world({ "rex.block": "block:a", "turn.at": "2026-12-14T10:00:00.000Z" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, { resume: [] })
  const req = { kind: "followUp" as const, issue: "", block: "block:a", text: "Dotfiles steps\nRun the install.", id: "f1" }
  await r.handle(req)
  await r.handle(req) // tried again (the agent's pane is the follow-up's now): nothing new
  expect(takeAnswer("f1", dir)).toEqual({ ok: true, text: `opened DEV-901, a follow-up linked to DEV-620, and moved you onto it. Work on branch issue-620 in ${join(root, "proj", "issue-620")}, commit there, and hand off with \`issue ready "what changed"\`: it goes through review.` })
  expect(created.length).toBe(1)
  expect(created[0]!.title).toBe("Dotfiles steps\n\nFollows DEV-620, which is Done.\n\nRun the install.")
  expect(created[0]!.key).toBe("follow-up:f1")
  const [done, follow] = issues
  expect(done!.status).toBe("done")
  expect(follow!.status).toBe("progress")
  expect(follow!.labels).toMatchObject({ follows: "620", agent: "claude", project: "screen", branch: "issue-620", "rex.block": "block:a", "turn.at": "2026-12-14T10:00:00.000Z", resume: done!.labels.resume!, "sent.upto": "2" })
  expect(done!.labels["rex.block"]).toBeUndefined()
  expect(done!.labels["turn.at"]).toBeUndefined()
  expect(done!.labels.followed).toBe("901")
  expect(posted).toEqual([{ id: "620", text: "Follow-up: DEV-901, Dotfiles steps. claude carries on there.", labels: { author: "runner", kind: "follow-up" }, key: "follow-up-note:f1" }])
  // Its hand-off now goes to the follow-up, and ready on the Done one says how to go on.
  await r.handle({ kind: "ready", issue: "", block: "block:a", text: "Ran it.", id: "r1" })
  expect(follow!.status).toBe("review")
  done!.labels["rex.block"] = "block:b"
  expect(r.handle({ kind: "ready", issue: "", block: "block:b", text: "x", id: "r2" })).rejects.toThrow("issue follow-up")
  git(repo, "worktree", "remove", join(root, "proj", "issue-620"))
})

test("with its branch gone the follow-up gets its own branch and worktree; an issue that isn't Done gets none", async () => {
  const { issues, store } = world({ branch: "issue-621", "rex.block": "block:a" })
  const dir = mkdtempSync(join(tmpdir(), "runner-state-"))
  const r = runner(store, dir, { resume: [] })
  await r.handle({ kind: "followUp", issue: "", block: "block:a", text: "More", id: "f2" })
  expect(takeAnswer("f2", dir)).toMatchObject({ ok: true, text: expect.stringContaining(`Work on branch issue-901 in ${join(root, "proj", "issue-901")}`) })
  expect(git(join(root, "proj", "issue-901"), "symbolic-ref", "--short", "HEAD")).toBe("issue-901")
  expect(issues[1]!.labels.branch).toBe("issue-901")
  git(repo, "worktree", "remove", join(root, "proj", "issue-901"))

  const open = world({ "rex.block": "block:c" })
  open.issues[0]!.status = "progress"
  const r2 = runner(open.store, dir, { resume: [] })
  await r2.handle({ kind: "followUp", issue: "", block: "block:c", text: "More", id: "f3" })
  expect(takeAnswer("f3", dir)).toMatchObject({ ok: false, error: expect.stringContaining("isn't Done") })
  expect(open.created.length).toBe(0)
})

test("what Jacob writes while its agent is coming back reaches it once its pane is up, and opens no second tab", async () => {
  const { issues, store, thread, reply } = world({ branch: "issue-621" }) // the main checkout: nothing to set up
  const calls = { resume: [] as { cwd: string; line: string; label: string }[] }
  let open!: () => void
  const opening = new Promise<void>((resolve) => (open = resolve))
  const delivered: [string, string][] = []
  const r = new Runner(store as unknown as Store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    resume: async (o) => (calls.resume.push(o), await opening, { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    typeInto: async () => false,
    focusBlock: async () => true,
    deliver: async (row, text) => void delivered.push([row.block_id, text]),
  })
  await r.handle({ kind: "resurrect", issue: "620", cwd: repo })
  while (!calls.resume.length) await Bun.sleep(1) // its first message is made: up to reply 4
  thread.push(reply("5", "actually only the zsh part"))
  await r.handle({ kind: "resurrect", issue: "620", cwd: repo }) // his second write, while it comes back
  open()
  await r.started()
  await r.handle({ kind: "resurrect", issue: "620", cwd: repo }) // a third, before Rex lists its pane
  await r.started()
  expect(calls.resume.length).toBe(1)
  expect((r as unknown as { error: string | null }).error).toBeNull()
  expect(issues[0]!.labels["sent.upto"]).toBe("4")
  const rows = (r as unknown as { rows: Map<string, unknown> }).rows
  await r.catchUp() // its pane isn't listed yet: it waits
  expect(delivered).toEqual([])
  rows.set("block:new", { block_id: "block:new" })
  await r.catchUp()
  await r.delivered()
  expect(delivered).toEqual([["block:new", "actually only the zsh part"]])
  expect(issues[0]!.labels["sent.upto"]).toBe("5")
  expect(issues[0]!.labels["turn.at"]).toBeString()
  await r.catchUp() // sent once
  await r.delivered()
  expect(delivered.length).toBe(1)
})

// ---- DEV-10120: what a Done issue leaves behind goes: after its answer was seen, or once what kept
// the clear-up from removing it is gone.

const MIN = 60_000
function clearing(labels: Labels) {
  const w = world({ "rex.block": "block:a", ...labels })
  const closed: string[] = []
  const calls = { resume: [] as { cwd: string; line: string }[], fail: false }
  const r = new Runner(w.store as unknown as Store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    resume: async (o) => (calls.resume.push(o), { block_id: "block:new", session_id: "s" }),
    foreground: async () => null,
    closeTab: async (b) => {
      if (calls.fail) throw new Error("rex: timeout")
      closed.push(b)
      return true
    },
    deliver: async () => {},
  })
  const rows = (r as unknown as { rows: Map<string, unknown> }).rows
  rows.set("block:a", { block_id: "block:a", state: "done" })
  return { ...w, r, rows, closed, calls, l: w.issues[0]!.labels }
}
const addWorktree = () => {
  const wt = join(root, "proj", "issue-620")
  git(repo, "worktree", "add", wt, "issue-620")
  return wt
}

test("a brought-back agent's tab and worktree stay until its answer was seen and it's been quiet, then go", async () => {
  const wt = addWorktree()
  const { r, closed, l } = clearing({ back: "yes", waiting: "you", "waiting.at": "2026-12-14T10:00:00Z" })
  await r.clearLeftover()
  expect(closed).toEqual([]) // he hasn't read it
  delete l.waiting
  delete l["waiting.at"]
  l["seen.at"] = new Date().toISOString()
  await r.clearLeftover()
  expect(closed).toEqual([]) // he just did
  await r.clearLeftover(Date.now() + 11 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  expect(git(repo, "branch", "--list", "issue-620")).toContain("issue-620") // the branch stays
  for (const k of ["rex.block", "back", "seen.at", "waiting", "leftover"]) expect(l[k]).toBeUndefined()
  expect(l.resume).toBeString() // so writing brings it back again
  await r.clearLeftover(Date.now() + 30 * MIN)
  expect(closed.length).toBe(1)
})

test("a refused clear-up says why on the issue and once in its thread, and is tried again until the worktree is clean", async () => {
  const wt = addWorktree()
  writeFileSync(join(wt, "half-done"), "x")
  const { r, closed, posted, l } = clearing({})
  await r.handle({ kind: "clearUp", issue: "620", cwd: repo })
  expect(closed).toEqual([])
  expect(l.leftover).toBe("its worktree has uncommitted changes")
  const at = l["leftover.at"]
  expect(at).toBeString()
  expect((r as unknown as { error: string }).error).toBe("DEV-620 is done, but its worktree has uncommitted changes, so it isn't cleared up")
  expect(posted.map((p) => [p.labels, p.text])).toEqual([[{ author: "runner", kind: "leftover" }, expect.stringContaining(`${wt} has uncommitted changes. Commit or discard them, or ask claude to here`)]])
  // Not on every look, and no more said while nothing changed.
  rmSync(join(wt, "half-done"))
  await r.clearLeftover()
  expect(existsSync(wt)).toBe(true)
  writeFileSync(join(wt, "half-done"), "x")
  await r.clearLeftover(Date.now() + 2 * MIN)
  expect(l["leftover.at"]).toBe(at!)
  expect(posted.length).toBe(1)
  // Clean again: it goes, and the issue says nothing is left.
  rmSync(join(wt, "half-done"))
  await r.clearLeftover(Date.now() + 4 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  for (const k of ["rex.block", "leftover", "leftover.at"]) expect(l[k]).toBeUndefined()
})

test("a tab that wouldn't close keeps its labels, so a later look (or another runner) finishes it", async () => {
  const wt = addWorktree()
  const { r, closed, calls, l } = clearing({})
  calls.fail = true
  await r.clearLeftover()
  expect(l["rex.block"]).toBe("block:a")
  expect(l.leftover).toBe("its tab didn't close: rex: timeout")
  expect(existsSync(wt)).toBe(true)
  calls.fail = false
  await r.clearLeftover(Date.now() + 2 * MIN)
  expect(closed).toEqual(["block:a"])
  expect(existsSync(wt)).toBe(false)
  expect(l.leftover).toBeUndefined()
})

test("the runner's look does it by itself, for a Done issue nobody asked to clear up", async () => {
  const closed: string[] = []
  const { store, issues } = world({ "rex.block": "block:a", branch: "issue-621" })
  Object.assign(store, { taskState: () => "completed", openNeeds: () => [] })
  const r = new Runner(store as unknown as Store, config(), mkdtempSync(join(tmpdir(), "runner-state-")), root, {
    listAgents: async () => [{ block_id: "block:a", session_id: "s", state: "done" }] as never,
    closeTab: async (b) => (closed.push(b), true),
  })
  await r.tick()
  expect((r as unknown as { error: string | null }).error).toBeNull()
  expect(closed).toEqual(["block:a"])
  expect(issues[0]!.labels["rex.block"]).toBeUndefined()
})

test("nothing is cleared up under an open issue that shares its branch", async () => {
  const { r, closed, issues } = clearing({})
  issues.push({ id: "901", status: "progress", title: "Follow-up", labels: { branch: "issue-620" } })
  await r.clearLeftover()
  expect(closed).toEqual([])
  issues[1]!.status = "done"
  await r.clearLeftover()
  expect(closed).toEqual(["block:a"])
})

test("a message to a Done issue's running agent makes its answer his to read; one that finds it just cleared up brings it back", async () => {
  const { r, rows, calls, l } = clearing({ branch: "issue-621", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T10:00:00Z" })
  await r.handle({ kind: "send", issue: "620", text: "commit it", upto: "4" })
  await r.delivered()
  expect(l.back).toBe("yes")
  expect(l["turn.at"]).toBeString()
  expect(l.leftover).toBeUndefined() // judged afresh after its turn
  delete l["rex.block"]
  delete l["turn.at"]
  l["sent.upto"] = "2"
  rows.clear()
  await r.handle({ kind: "send", issue: "620", text: "merged now do the follow up dotfiles steps", upto: "4" })
  await r.started()
  expect(calls.resume.length).toBe(1)
  expect(firstMessage(calls.resume[0]!.line)).toContain("merged now do the follow up dotfiles steps")
  expect(l["rex.block"]).toBe("block:new")
  expect(l["seen.at"]).toBeString()
})
