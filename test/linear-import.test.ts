// Importing one Linear issue (DEV-13111): the pure rules (src/linear-import.ts, branchName's
// linear.branch), and `issue linear` / `issue edit --linear` over the fake board and a fake Linear
// (test/fake-linear.ts), through the same Actions the screen's key calls: an import's text, labels and
// place, the same import twice, a stop between the issue and its comments, a follow-up of a closed
// import, sub-issues, needs.
import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  Actions,
  type Eyes,
} from "../src/actions"
import type { LinearConfig } from "../src/config"
import { toItem } from "../src/events"
import {
  jacob,
  type JacobCommand,
} from "../src/issue-cmd"
import type { LinearIssue } from "../src/linear"
import {
  beforeText,
  importPlace,
  importText,
  linearAt,
  linearKeyOf,
  linearLabels,
} from "../src/linear-import"
import {
  branchName,
  isBranchName,
  type Team,
} from "../src/model"
import { unsent } from "../src/resurrect"
import { threadMarkdown } from "../src/thread"
import { reviewBrief } from "../src/review"
import { workerBrief } from "../src/starting"
import { Watcher } from "../src/watch"
import {
  at,
  CANCELED,
  fakeIssue,
  FakeLinearApi,
  SAM,
  uuid,
} from "./fake-linear"
import {
  DEV,
  FakeStore,
  issue as make,
  project,
  reply,
  task,
} from "./fakes"

const WEB: Team = { channel: "web", key: "WEB", name: "Web" }

const linearIssue = (more: Partial<LinearIssue> = {}): LinearIssue => ({
  id: uuid(482),
  identifier: "ENG-482",
  title: "Fix checkout",
  description: "It breaks.",
  url: "https://linear.app/acme/issue/ENG-482/fix-checkout",
  branchName: "jacob/eng-482-fix-checkout",
  state: { id: "s", name: "Todo", type: "unstarted" },
  assignee: null,
  parent: null,
  children: [],
  team: { id: "t", key: "ENG", name: "Engineering" },
  project: null,
  milestone: null,
  updatedAt: at(10),
  comments: [],
  blockedBy: [],
  blocks: [],
  ...more,
})

// ---- the pure rules

test("its text: the title, the description, then the From Linear line; too long, the description is cut with … before it", () => {
  expect(importText(linearIssue())).toBe("Fix checkout\n\nIt breaks.\n\nFrom Linear: ENG-482 · https://linear.app/acme/issue/ENG-482/fix-checkout")
  expect(importText(linearIssue({ description: "" }), "A sub-issue of ENG-480 in Linear: Checkout")).toBe("Fix checkout\n\nA sub-issue of ENG-480 in Linear: Checkout\n\nFrom Linear: ENG-482 · https://linear.app/acme/issue/ENG-482/fix-checkout")
  const long = importText(linearIssue({ description: "word ".repeat(5000) }))
  expect(long.length).toBeLessThanOrEqual(10_000)
  expect(long).toMatch(/word…\n\nFrom Linear: ENG-482 · https:\/\/linear\.app\/acme\/issue\/ENG-482\/fix-checkout$/)
})

test("its labels: the identifier, the UUID, and Linear's branch name when git and the board take it", () => {
  expect(linearLabels(linearIssue())).toEqual({ linear: "ENG-482", "linear.id": uuid(482), "linear.branch": "jacob/eng-482-fix-checkout" })
  expect(linearLabels(linearIssue({ branchName: "bad branch..name" }))).toEqual({ linear: "ENG-482", "linear.id": uuid(482) })
  expect(linearLabels(linearIssue({ branchName: "" }))).not.toHaveProperty("linear.branch")
})

test("where it lands: --team and --project, else the config's map (a Linear project's over its team's), else the first team and none", () => {
  const linear: LinearConfig = { teams: { ENG: { team: "WEB", project: "checkout" } }, projects: { "Payments v2": "payments" } }
  const config = { teams: [DEV, WEB], linear }
  expect(importPlace(linearIssue(), config)).toEqual({ team: WEB, project: "checkout" })
  expect(importPlace(linearIssue({ project: { id: "p", name: "Payments v2" } }), config)).toEqual({ team: WEB, project: "payments" })
  expect(importPlace(linearIssue(), config, { team: "dev", project: "screen" })).toEqual({ team: DEV, project: "screen" })
  expect(importPlace(linearIssue({ team: { id: "o", key: "OPS", name: "Ops" } }), config)).toEqual({ team: DEV, project: null })
  expect(importPlace(linearIssue(), { teams: [DEV] })).toEqual({ team: DEV, project: null })
  expect(importPlace(linearIssue(), config, { team: "NOPE" })).toContain("no team NOPE")
})

test("the time read: the issue's updatedAt or its newest comment's createdAt", () => {
  const c = (n: number) => ({ id: `c${n}`, issueId: uuid(482), body: `b${n}`, createdAt: at(n), by: { id: "u", name: "sam" } })
  expect(linearAt(linearIssue())).toBe(at(10))
  expect(linearAt(linearIssue({ comments: [c(5), c(30), c(20)] }))).toBe(at(30))
})

test("the comments so far: one event, `N comments in Linear before import`, oldest first, cut with … and the link; none with none", () => {
  const c = (n: number, body = `said ${n}`) => ({ id: `c${n}`, issueId: uuid(482), body, createdAt: at(n), by: { id: "u", name: "sam" } })
  expect(beforeText(linearIssue())).toBeNull()
  expect(beforeText(linearIssue({ comments: [c(1)] }))).toBe("1 comment in Linear before import\n\n**sam** · 2026-12-01 09:01 UTC\n\nsaid 1")
  const long = beforeText(linearIssue({ comments: [c(1, "x".repeat(6000)), c(2, "y".repeat(6000))] }))!
  expect(long.length).toBeLessThanOrEqual(10_000)
  expect(long.startsWith("2 comments in Linear before import\n\n**sam**")).toBe(true)
  expect(long.endsWith("…\n\nThe rest is in Linear: https://linear.app/acme/issue/ENG-482/fix-checkout")).toBe(true)
  // The thread shows it as an event, its comments folded under the line.
  const item = toItem(reply("9", beforeText(linearIssue({ comments: [c(1)] }))!, { kind: "linear" }))
  expect(item).toMatchObject({ type: "event", icon: "◇", line: "1 comment in Linear before import", fold: { label: "in Linear" } })
})

test("what Jacob types: a key, link or UUID as it is; a branch name as the key in it", () => {
  expect(linearKeyOf("ENG-482")).toBe("ENG-482")
  expect(linearKeyOf(" https://linear.app/acme/issue/ENG-482/x ")).toBe("https://linear.app/acme/issue/ENG-482/x")
  expect(linearKeyOf(uuid(1))).toBe(uuid(1))
  expect(linearKeyOf("jacob/eng-482-fix-checkout")).toBe("ENG-482")
  expect(linearKeyOf("eng-482/fix-checkout")).toBe("ENG-482")
  expect(linearKeyOf("jacob-eng-482-fix")).toBe("ENG-482")
  expect(linearKeyOf("feature/web2-17-x")).toBe("WEB2-17")
  expect(linearKeyOf("eng-482")).toBe("eng-482")
  expect(linearKeyOf("nothing")).toBe("nothing")
})

test("branch naming takes linear.branch ahead of eng-482-<slug>, as it is (no prefix), -2 when taken; issue-<n> with pull requests off", () => {
  const o = { id: "31", title: "Fix checkout", prs: true, linear: "ENG-482", prefix: "me/" }
  expect(branchName(o)).toBe("me/eng-482-fix-checkout")
  expect(branchName({ ...o, linearBranch: "jacob/eng-482-fix-checkout" })).toBe("jacob/eng-482-fix-checkout")
  expect(branchName({ ...o, linearBranch: "jacob/eng-482-fix-checkout" }, (n) => n === "jacob/eng-482-fix-checkout")).toBe("jacob/eng-482-fix-checkout-2")
  expect(branchName({ ...o, linearBranch: "not a branch" })).toBe("me/eng-482-fix-checkout")
  expect(branchName({ ...o, prs: false, linearBranch: "jacob/eng-482-fix-checkout" })).toBe("issue-31")
  for (const ok of ["jacob/eng-482-x", "a", "a.b/c"]) expect(isBranchName(ok)).toBe(true)
  for (const bad of ["", "@", "-x", "x/", "x.", "a b", "a..b", "a@{b", "a//b", "a/.b", "a.lock", "a~1", "a:b", "a\\b"]) expect(isBranchName(bad)).toBe(false)
})

// ---- `issue linear` over the fake board and a fake Linear

const MAP: LinearConfig = { teams: { ENG: { team: "DEV", project: "screen" } }, projects: {} }

/** A board with project "screen" and DEV-10 (Todo); Linear with ENG-482 (two comments, newest at
 *  minute 30, updated at 20). `linear`: the config's map (null: none). */
function world(o: { linear?: LinearConfig | null; key?: string | null } = {}) {
  process.env.BOARD_SCREEN_STATE = mkdtempSync(join(tmpdir(), "linear-import-"))
  const store = new FakeStore([project("1", "screen"), task("10", { status: "todo", project: "screen" }, { text: "First" })], { nextId: 100, teams: [DEV, WEB] })
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(482, { title: "Fix checkout", description: "It breaks.", updatedAt: at(20) }))
  api.comments.push({ id: "c1", issueId: uuid(482), body: "Seen on mobile", createdAt: at(5), user: SAM }, { id: "c2", issueId: uuid(482), body: "And desktop", createdAt: at(30), user: SAM })
  const linear = api.linear(o.key === undefined ? {} : { key: o.key })
  const watcher = new Watcher(store)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const config = { teams: [DEV, WEB], profiles: { claude: { agent: "claude" as const } }, defaultProfile: "claude", repos: {}, cwd: "/nowhere", ...(o.linear === null ? {} : { linear: o.linear ?? MAP }) }
  const run = (cmd: JacobCommand, args: string[] = [], json = false) => jacob(cmd, args, { store, actions: new Actions(store, eyes), eyes, config, said, noPanes: null, json, stdin: async () => "", linear: () => linear })
  /** The board issue labelled linear.id=<uuid n>, the newest. */
  const imported = (n = 482) => store.issues().filter((i) => store.labels(i.id)["linear.id"] === uuid(n)).at(-1)
  return { store, api, run, imported }
}

test("an import: Backlog, the config's team and project, Linear's title and text, its labels, one keyed createIssue; then the comments as one event; then linear.at", async () => {
  const w = world()
  const r = await w.run("linear", ["ENG-482"])
  expect(r.code).toBe(0)
  const made = w.imported()!
  expect(r.out).toBe(`made ${made.key} from ENG-482: Fix checkout (Backlog, project screen)\n2 comments from Linear in its thread`)
  expect(made.status).toBe("backlog")
  expect(made.project).toBe("screen")
  expect(made.body).toBe("It breaks.\n\nFrom Linear: ENG-482 · https://linear.app/acme/issue/ENG-482/x")
  expect(w.store.created).toHaveLength(1)
  expect(w.store.created[0]!.key).toBe(`linear:${uuid(482)}`)
  expect(w.store.labels(made.id)).toMatchObject({ linear: "ENG-482", "linear.id": uuid(482), "linear.branch": "jacob/eng-482-issue-482", "linear.at": at(30) })
  const [event] = w.store.posted
  expect(event).toMatchObject({ id: made.id, key: `linear:${made.id}:${uuid(482)}:before`, labels: { kind: "linear" } })
  expect(event!.text).toStartWith("2 comments in Linear before import\n\n**sam** · 2026-12-01 09:05 UTC\n\nSeen on mobile")
  // linear.at is written last: after the event.
  const order = w.store.board.writes.map((x) => (x.kind === "label" && "linear.at" in x.set ? "at" : x.kind))
  expect(order).toEqual(["create", "reply", "at"])
})

test("twice: the open issue it made is shown, not made again", async () => {
  const w = world()
  await w.run("linear", ["https://linear.app/acme/issue/ENG-482/fix-checkout"])
  const made = w.imported()!
  const writes = w.store.board.writes.length
  const r = await w.run("linear", ["jacob/eng-482-issue-482"], true)
  expect(JSON.parse(r.out)).toMatchObject({ ok: true, made: false, issue: { key: made.key }, text: `ENG-482 is ${made.key} already: Fix checkout (Backlog)` })
  expect(w.store.board.writes.length).toBe(writes)
})

test("an import stopped between createIssue and the comments' event is finished by the next: the event, then linear.at, and no second issue", async () => {
  const w = world()
  w.store.board.refuse("reply", "the board is down")
  const r = await w.run("linear", ["ENG-482"])
  expect(r.code).toBe(1)
  const made = w.imported()!
  expect(r.out).toContain(`ENG-482 is ${made.key}, but its comments from Linear didn't go in its thread`)
  expect(w.store.labels(made.id)["linear.at"]).toBeUndefined()
  w.store.board.refuse("reply", null)
  const again = await w.run("linear", ["ENG-482"])
  expect(again.out).toBe(`ENG-482 is ${made.key} already: Fix checkout (Backlog)\n2 comments from Linear in its thread`)
  expect(w.store.created).toHaveLength(1)
  expect(w.store.posted.map((p) => p.key)).toEqual([`linear:${made.id}:${uuid(482)}:before`])
  expect(w.store.labels(made.id)["linear.at"]).toBe(at(30))
})

test("an event posted before a stop, with comments added since: linear.at is that event's time, so the look brings what came after", async () => {
  const w = world()
  w.store.board.refuse("label", "the board is down")
  await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  const event = w.store.board.replies.get(made.id)![0]!
  w.store.board.refuse("label", null)
  const later = new Date(Date.parse(event.createdAt) + 60_000).toISOString() // made in Linear after the event was posted
  w.api.comments.push({ id: "c3", issueId: uuid(482), body: "Later", createdAt: later, user: SAM })
  await w.run("linear", ["ENG-482"])
  expect(w.store.posted).toHaveLength(1)
  // Finished as of when its issue was made: what came after (c3) is the look's to bring.
  expect(w.store.labels(made.id)["linear.at"]).toBe(made.createdAt)
  expect(event.createdAt >= made.createdAt).toBe(true)
})

test("a follow-up of a closed import: asked first; yes makes one labelled follows=<it>, keyed linear:<uuid>:after:<its ID>, its event keyed by the new issue", async () => {
  const w = world()
  await w.run("linear", ["ENG-482"])
  const old = w.imported()!
  w.store.relabel(old.id, { status: "done" })
  w.store.retask(old.id, { state: "completed" })
  const asked = await w.run("linear", ["ENG-482"])
  expect(asked).toEqual({ code: 1, out: `ENG-482 was imported as ${old.key}, which is done: make a follow-up of it? (--yes makes it)` })
  const r = await w.run("linear", ["ENG-482", "--yes"])
  expect(r.code).toBe(0)
  const next = w.imported()!
  expect(next.id).not.toBe(old.id)
  expect(r.out).toStartWith(`made ${next.key} from ENG-482: Fix checkout (Backlog, project screen, a follow-up of ${old.key})`)
  expect(w.store.created.at(-1)!.key).toBe(`linear:${uuid(482)}:after:${old.id}`)
  expect(w.store.labels(next.id)).toMatchObject({ follows: old.id, "linear.id": uuid(482), "linear.at": at(30) })
  expect(w.store.posted.at(-1)!.key).toBe(`linear:${next.id}:${uuid(482)}:before`)
  expect(w.store.board.replies.get(next.id)).toHaveLength(1)
  // A canceled one asks the same.
  w.store.retask(next.id, { state: "canceled" })
  expect((await w.run("linear", ["ENG-482"])).out).toContain(`imported as ${next.key}, which is canceled`)
})

test("a Linear sub-issue whose parent is on the board becomes its sub-issue; one whose parent isn't names it in its text", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(483, { title: "The button", parent: uuid(482) }))
  const alone = await w.run("linear", ["ENG-483"])
  const first = w.imported(483)!
  expect(first.parent).toBeNull()
  expect(first.body).toBe("About 483\n\nA sub-issue of ENG-482 in Linear: Fix checkout\n\nFrom Linear: ENG-483 · https://linear.app/acme/issue/ENG-483/x")
  expect(alone.out).toContain("(Backlog, project screen)")
  // Its parent comes on, the first is canceled, and it's imported again (a follow-up): now under it.
  await w.run("linear", ["ENG-482"])
  const parent = w.imported()!
  w.store.retask(first.id, { state: "canceled" })
  const r = await w.run("linear", ["ENG-483", "--yes"])
  const sub = w.imported(483)!
  expect(sub.parent).toBe(parent.id)
  expect(sub.body).toBe("About 483\n\nFrom Linear: ENG-483 · https://linear.app/acme/issue/ENG-483/x")
  expect(w.store.labels(sub.id).project).toBeUndefined()
  expect(r.out).toContain(`a sub-issue of ${parent.key}`)
})

test("an issue with sub-issues lists them; --with-subs imports them as its board sub-issues", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(483, { title: "The button", parent: uuid(482) }), fakeIssue(484, { title: "The form", parent: uuid(482) }))
  const listed = await w.run("linear", ["ENG-482"])
  expect(listed.out).toContain("ENG-482 has 2 sub-issues in Linear: ENG-484 The form; ENG-483 The button; --with-subs imports them as its sub-issues")
  expect(w.imported(483)).toBeUndefined()
  const r = await w.run("linear", ["ENG-482", "--with-subs"])
  const parent = w.imported()!
  for (const n of [483, 484]) expect(w.imported(n)!.parent).toBe(parent.id)
  expect(r.out).toContain(`made ${w.imported(483)!.key} from ENG-483: The button (Backlog, a sub-issue of ${parent.key})`)
  expect((await w.run("linear", ["ENG-482"])).out).toContain(`ENG-484 The form (${w.imported(484)!.key}); ENG-483 The button (${w.imported(483)!.key})`)
})

test("blocked-by between issues both on the board becomes needs, both ways, at import", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(490, { title: "Blocker", blocks: [uuid(482)] }), fakeIssue(491, { title: "Blocked" }))
  w.api.issues.find((i) => i.id === uuid(482))!.blocks = [uuid(491)]
  await w.run("linear", ["ENG-490"])
  await w.run("linear", ["ENG-491"])
  const r = await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  expect(made.needs).toEqual([w.imported(490)!.id])
  expect(w.store.issue(w.imported(491)!.id).needs).toEqual([made.id])
  expect(r.out).toContain(`waits on ${w.imported(490)!.key}`)
  expect(r.out).toContain(`${w.imported(491)!.key} waits on it, as in Linear`)
})

test("nothing is made when Linear can't be read, or the config has no linear", async () => {
  const w = world()
  const r = await w.run("linear", ["ENG-999"])
  expect(r).toEqual({ code: 1, out: "Linear has no ENG-999, or its key can't see that team" })
  expect((await w.run("linear", ["not-a-key"])).out).toBe("not-a-key isn't a Linear issue's key, link or ID")
  expect(w.store.board.writes).toEqual([])
  const off = world({ linear: null })
  expect((await off.run("linear", ["ENG-482"])).out).toContain("Linear isn't set up here")
  expect(off.api.calls).toEqual([])
})

test("--team, --project, --parent and --status over the config's map", async () => {
  const w = world()
  const r = await w.run("linear", ["ENG-482", "--status", "todo", "--parent", "DEV-10"])
  const made = w.imported()!
  expect(made.parent).toBe("10")
  expect(made.status).toBe("todo")
  expect(r.out).toContain("a sub-issue of DEV-10")
  expect((await w.run("linear", ["ENG-482", "--team", "NOPE"])).out).toContain("no team NOPE")
  expect((await w.run("linear", ["ENG-482", "--project", "nope"])).out).toContain("no project nope")
  expect((await w.run("linear", ["ENG-482", "--status", "review"])).code).toBe(2)
})

test("issue edit --linear ties an issue by hand: the labels, linear.gone off, the comments so far; not one another open issue has", async () => {
  const w = world()
  w.store.relabel("10", { "linear.gone": "yes" })
  const r = await w.run("edit", ["DEV-10", "--linear", "ENG-482"])
  expect(r).toEqual({ code: 0, out: "DEV-10 is ENG-482 in Linear; 2 comments from Linear in its thread" })
  expect(w.store.labels("10")).toMatchObject({ linear: "ENG-482", "linear.id": uuid(482), "linear.branch": "jacob/eng-482-issue-482", "linear.at": at(30) })
  expect(w.store.labels("10")["linear.gone"]).toBeUndefined()
  expect(w.store.posted.map((p) => p.key)).toEqual([`linear:10:${uuid(482)}:before`])
  // Importing it now shows DEV-10.
  expect((await w.run("linear", ["ENG-482"])).out).toBe("ENG-482 is DEV-10 already: First (Todo)")
  w.store.put(task("11", { status: "todo" }, { text: "Other" }))
  expect((await w.run("edit", ["DEV-11", "--linear", "ENG-482"])).out).toBe("ENG-482 is DEV-10's already")
  // With other changes, both are said.
  const both = await w.run("edit", ["DEV-10", "--title", "Renamed", "--linear", "ENG-482"])
  expect(both.out).toBe('DEV-10: titled "Renamed"\nDEV-10 is ENG-482 in Linear')
  expect((await w.run("edit", ["DEV-10", "--linear", ""])).out).toContain("--linear needs")
})

// ---- review 1

test("Linear's comments are never Jacob's words to an agent: left out of a catch-up, said as Linear's in a brief", () => {
  const thread = [reply("2", "Do it this way", {}), reply("3", "1 comment in Linear before import\n\n**sam** · …\n\nUse the old API", { kind: "linear" })]
  expect(unsent(thread, "1").map((r) => r.id)).toEqual(["2"])
  const review = reviewBrief({ issue: make("5", { title: "T", body: "" }), replies: thread, branch: "b", base: "main", round: 1, rounds: 4 })
  expect(review).toContain("What Jacob said about it in its thread:\n\nDo it this way\n\nFrom Linear, where the team discusses it")
  expect(review.split("What Jacob said")[1]!.split("From Linear")[0]).not.toContain("Use the old API")
  const work = workerBrief({ issue: { key: "DEV-5", title: "T", body: "" }, replies: thread, blockers: [], worktree: null, cli: "/x/bin/issue" })
  expect(work).toContain("From Linear (the team's words, not Jacob's): 1 comment in Linear before import")
})

test("tied to another Linear issue by hand: that one's comments come in under their own key; importing the first again makes a new issue", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(500, { title: "Other", updatedAt: at(50) }))
  w.api.comments.push({ id: "c9", issueId: uuid(500), body: "On 500", createdAt: at(60), user: SAM })
  await w.run("linear", ["ENG-482"])
  const first = w.imported()!
  const r = await w.run("edit", [first.key, "--linear", "ENG-500"])
  expect(r.out).toBe(`${first.key} is ENG-500 in Linear; 1 comment from Linear in its thread`)
  expect(w.store.posted.map((p) => p.key)).toEqual([`linear:${first.id}:${uuid(482)}:before`, `linear:${first.id}:${uuid(500)}:before`])
  expect(w.store.posted[1]!.text).toContain("On 500")
  expect(w.store.labels(first.id)["linear.at"]).toBe(at(60))
  // ENG-482's key hands back the first issue, which is ENG-500's now: a new issue, keyed after it.
  const again = await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  expect(made.id).not.toBe(first.id)
  expect(again.out).toStartWith(`made ${made.key} from ENG-482`)
  expect(w.store.created.at(-1)!.key).toBe(`linear:${uuid(482)}:after:${first.id}`)
  expect(w.store.labels(first.id)["linear.id"]).toBe(uuid(500))
})

test("an import whose issue was deleted makes a fresh one, not a crash", async () => {
  const w = world()
  await w.run("linear", ["ENG-482"])
  const old = w.imported()!
  w.store.put({ ...w.store.root(old.id), deleted: true })
  const r = await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  expect(made.id).not.toBe(old.id)
  expect(r.out).toStartWith(`made ${made.key} from ENG-482`)
  expect(w.store.created.at(-1)!.key).toBe(`linear:${uuid(482)}-after-${old.id}`)
})

test("an import stopped before what it blocks waits on it: the next import does it while linear.at is missing", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(491, { title: "Blocked" }))
  w.api.issues.find((i) => i.id === uuid(482))!.blocks = [uuid(491)]
  await w.run("linear", ["ENG-491"])
  const blocked = w.imported(491)!
  w.store.retask(blocked.id, { state: "claimed", claim: { actor: "x", until: "2099-01-01T00:00:00.000Z" } })
  w.store.board.refuse("reply", "the board is down")
  const r = await w.run("linear", ["ENG-482"])
  expect(r.code).toBe(1)
  expect(w.store.issue(blocked.id).needs).toEqual([])
  w.store.retask(blocked.id, { state: "ready", claim: null })
  w.store.board.refuse("reply", null)
  const again = await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  expect(again.out).toContain(`${blocked.key} waits on it, as in Linear`)
  expect(w.store.issue(blocked.id).needs).toEqual([made.id])
})

test("a Linear parent that blocks its sub-issue: no needs between them on the board, and said", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(483, { title: "The button", parent: uuid(482) }))
  w.api.issues.find((i) => i.id === uuid(482))!.blocks = [uuid(483)]
  const r = await w.run("linear", ["ENG-482", "--with-subs"])
  const sub = w.imported(483)!
  expect(sub.parent).toBe(w.imported()!.id)
  expect(sub.needs).toEqual([])
  expect(r.out).toContain(`is blocked by ${w.imported()!.key} in Linear, above it here: it doesn't wait on it`)
  // The other way: the sub-issue on the board first, under its parent by --parent, then the parent's import finishing.
  const v = world()
  v.api.issues.push(fakeIssue(483, { title: "The button", parent: uuid(482), blocks: [] }))
  v.api.issues.find((i) => i.id === uuid(482))!.blocks = [uuid(483)]
  v.store.board.refuse("reply", "down")
  await v.run("linear", ["ENG-482"])
  v.store.board.refuse("reply", null)
  await v.run("linear", ["ENG-483"])
  const out = await v.run("linear", ["ENG-482"])
  expect(v.imported(483)!.needs).toEqual([])
  expect(out.out).toContain(`${v.imported(483)!.key} is blocked by it in Linear, but is under it here`)
})

test("--with-subs leaves sub-issues done or canceled in Linear, and names them", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(483, { title: "Old", parent: uuid(482), state: CANCELED }), fakeIssue(484, { title: "New", parent: uuid(482) }))
  const r = await w.run("linear", ["ENG-482", "--with-subs"])
  expect(w.imported(483)).toBeUndefined()
  expect(w.imported(484)!.parent).toBe(w.imported()!.id)
  expect(r.out).toContain("ENG-483 isn't imported: it's canceled in Linear")
})

test("the action itself takes a branch name with the key anywhere in it (the screen's key passes what was pasted)", async () => {
  const w = world()
  expect((await w.run("linear", ["eng-482/fix-checkout"])).out).toStartWith("made ")
  expect((await w.run("linear", ["jacob-eng-482-fix"])).out).toStartWith("ENG-482 is ")
})

// ---- review 1 after the rebase

test("issue edit --linear without Linear (no config, no key, its rate limit): linear=<key> alone, and said; a key Linear hasn't is still refused", async () => {
  for (const w of [world({ linear: null }), world({ key: null })]) {
    const r = await w.run("edit", ["DEV-10", "--linear", "jacob/eng-482-fix-checkout"])
    expect(r.code).toBe(0)
    expect(r.out).toStartWith("DEV-10 is ENG-482 in Linear, by hand: ")
    expect(r.out).toContain("nothing else was read: no branch name or comments, and nothing watches it in Linear")
    expect(w.store.labels("10").linear).toBe("ENG-482")
    expect(w.store.labels("10")["linear.id"]).toBeUndefined()
    expect(w.store.posted).toEqual([])
    expect((await w.run("edit", ["DEV-10", "--linear", uuid(482)])).out).toContain("can be tied only by the issue's key")
  }
  const w = world()
  await w.run("edit", ["DEV-10", "--linear", "ENG-482"]) // read: linear.id, linear.branch, linear.at
  w.api.fail = () => new Response("", { status: 429, headers: { "retry-after": "60" } })
  const by = await w.run("edit", ["DEV-10", "--linear", "ENG-500"])
  expect(by.out).toContain("DEV-10 is ENG-500 in Linear, by hand: Linear's rate limit")
  expect(w.store.labels("10")).toMatchObject({ linear: "ENG-500" })
  for (const gone of ["linear.id", "linear.branch", "linear.at"] as const) expect(w.store.labels("10")[gone]).toBeUndefined()
  w.api.fail = () => undefined
  const real = world()
  expect((await real.run("edit", ["DEV-10", "--linear", "ENG-999"])).out).toBe("Linear has no ENG-999, or its key can't see that team")
  expect(real.store.labels("10").linear).toBeUndefined()
})

test("--with-subs again finishes a sub-issue whose import stopped, and names one on the board under another parent", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(483, { title: "The button", parent: uuid(482) }), fakeIssue(484, { title: "The form", parent: uuid(482) }))
  w.api.comments.push({ id: "c5", issueId: uuid(483), body: "On the button", createdAt: at(6), user: SAM })
  await w.run("linear", ["ENG-484", "--parent", "DEV-10"]) // on the board, under DEV-10
  await w.run("linear", ["ENG-482"])
  const parent = w.imported()!
  // The sub-issue's comments event fails: its import stops.
  w.store.board.refuse("reply", "the board is down")
  const stopped = await w.run("linear", ["ENG-482", "--with-subs"])
  expect(stopped.out).toContain("importing it again finishes it")
  const sub = w.imported(483)!
  expect(w.store.labels(sub.id)["linear.at"]).toBeUndefined()
  w.store.board.refuse("reply", null)
  const again = await w.run("linear", ["ENG-482", "--with-subs"])
  expect(again.out).toContain(`ENG-483 is ${sub.key} already: The button (Backlog)\n1 comment from Linear in its thread`)
  expect(again.out).toContain(`ENG-484 is ${w.imported(484)!.key} already, not a sub-issue of ${parent.key} here`)
  expect(w.store.labels(sub.id)["linear.at"]).toBe(at(483)) // its updatedAt, newer than its comment
  expect(w.store.posted.map((p) => p.key)).toContain(`linear:${sub.id}:${uuid(483)}:before`)
})

test("a stopped import is finished as of when its issue was made: an edit and a comment since are left for the look", async () => {
  const w = world()
  w.store.board.refuse("reply", "the board is down")
  await w.run("linear", ["ENG-482"])
  const made = w.imported()!
  const after = (s: number) => new Date(Date.parse(made.createdAt) + s * 1000).toISOString()
  Object.assign(w.api.issues.find((i) => i.id === uuid(482))!, { title: "Renamed in Linear", updatedAt: after(60) })
  w.api.comments.push({ id: "c3", issueId: uuid(482), body: "After it was made", createdAt: after(30), user: SAM })
  w.store.board.refuse("reply", null)
  const r = await w.run("linear", ["ENG-482"])
  expect(r.out).toContain("2 comments from Linear in its thread")
  expect(w.store.posted[0]!.text).not.toContain("After it was made")
  expect(w.store.labels(made.id)["linear.at"]).toBe(made.createdAt)
})

test("an import deleted, then brought into another team: a key of that team's, not the board's refusal", async () => {
  const w = world()
  await w.run("linear", ["ENG-482"])
  const old = w.imported()!
  w.store.put({ ...w.store.root(old.id), deleted: true })
  const r = await w.run("linear", ["ENG-482", "--team", "WEB"])
  expect(r.code).toBe(0)
  const made = w.imported()!
  expect(made.team.key).toBe("WEB")
  expect(w.store.created.at(-1)!.key).toBe(`linear:${uuid(482)}:in:web`)
})

test("issue thread heads the Linear event as Linear's, not by who posted it", () => {
  const md = threadMarkdown({ key: "DEV-5", title: "T", body: "", status: "backlog" }, [{ ...reply("9", "1 comment in Linear before import", { kind: "linear" }), who: "jacob" }])
  expect(md).toContain("## Linear (the team's words, not Jacob's) (linear) · ")
  expect(md).not.toContain("## jacob")
})

// ---- DEV-14985

test("tied to another Linear issue, read or by hand: the questions about the first one's changes go with it", async () => {
  const ask = { "linear.ask": "canceled", "linear.ask.at": at(40), "linear.ask.key": "abc", "linear.ask.next": `reassigned@def@${at(41)}` }
  const gone = ["linear.ask", "linear.ask.at", "linear.ask.key", "linear.ask.next"] as const
  const w = world()
  w.api.issues.push(fakeIssue(500, { title: "Other", updatedAt: at(50) }))
  await w.run("linear", ["ENG-482"])
  const first = w.imported()!
  await w.store.label(first.id, ask)
  await w.run("edit", [first.key, "--linear", "ENG-482"]) // the same one again: its question stays
  expect(w.store.labels(first.id)).toMatchObject(ask)
  await w.run("edit", [first.key, "--linear", "ENG-500"])
  for (const l of gone) expect(w.store.labels(first.id)[l]).toBeUndefined()
  expect(w.store.issue(first.id).linearAsk).toBeNull()

  // By hand (Linear unread): the same.
  await w.store.label(first.id, ask)
  w.api.fail = () => new Response("", { status: 429, headers: { "retry-after": "60" } })
  await w.run("edit", [first.key, "--linear", "ENG-500"]) // the same key: stays
  expect(w.store.labels(first.id)).toMatchObject(ask)
  expect((await w.run("edit", [first.key, "--linear", "ENG-600"])).out).toContain("by hand")
  for (const l of gone) expect(w.store.labels(first.id)[l]).toBeUndefined()
})
