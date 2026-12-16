// Linear's project milestones as the board's (DEV-16779, src/linear-milestones.ts): the pure rules
// (where one goes, what a move means), then over the fake board and a fake Linear an import that makes
// or finds its milestone, `issue milestone linear`, and the look following a move.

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
import {
  jacob,
  type JacobCommand,
} from "../src/issue-cmd"
import type { LinearMilestone } from "../src/linear"
import {
  doneWhenOf,
  milestoneMove,
  type Moving,
  placeOf,
} from "../src/linear-milestones"
import {
  inOrder,
  type Milestone,
} from "../src/model"
import { Runner } from "../src/runner"
import { LINEAR_EVERY } from "../src/runner/linear"
import { Watcher } from "../src/watch"
import {
  at,
  fakeIssue,
  FakeLinearApi,
  uuid,
} from "./fake-linear"
import {
  DEV,
  FakeStore,
  message,
  project,
  task,
} from "./fakes"

// ---- the pure rules

const lm = (id: string, sortOrder: number, more: Partial<LinearMilestone> = {}): LinearMilestone => ({ id, name: id.toUpperCase(), description: "", sortOrder, targetDate: null, ...more })
const bm = (slug: string, order: number, linear: string | null = null): Milestone => ({ id: `r-${slug}`, project: "shop", slug, name: slug, doneWhen: "", order, target: null, createdAt: at(order), linear })

test("a Linear milestone goes after the nearest before it in Linear that's here, else before the nearest after it, else last", () => {
  const list = [lm("a", 1), lm("b", 2), lm("c", 3)]
  // Nothing of Linear's here: last.
  expect(placeOf(list, [bm("mine", 1)], "b")).toBeUndefined()
  // a here: b goes after it, hand-made ones after a or not.
  expect(placeOf(list, [bm("x", 1, "a"), bm("mine", 2)], "b")).toBe("x")
  // Only c here: b goes before it, after what is before c here; first when c is first.
  expect(placeOf(list, [bm("mine", 1), bm("z", 2, "c")], "b")).toBe("mine")
  expect(placeOf(list, [bm("z", 1, "c"), bm("mine", 2)], "a")).toBeNull()
  // Not in the list at all: last.
  expect(placeOf(list, [bm("x", 1, "a")], "q")).toBeUndefined()
})

const moving = (o: Partial<Moving> = {}): Moving => ({ id: "31", key: "DEV-31", linear: "ENG-1", linearAt: at(0), had: "a", away: null, own: "alpha", inherited: null, project: "shop", board: [bm("alpha", 1, "a"), bm("beta", 2, "b"), bm("mine", 3)], ours: true, ...o })

test("a move in Linear: followed when the milestone here is still the old one's; kept, and said, when it was set here", () => {
  // Followed.
  expect(milestoneMove(moving(), lm("b", 2))).toEqual({
    events: [{ key: `linear:31:milestone:b:${at(0)}`, text: "ENG-1 moved to the milestone B in Linear\n\nDEV-31 is in beta here too." }],
    set: { "linear.milestone": "b", milestone: "beta" },
    unset: [],
  })
  // Set here to another: it stays, linear.milestone still moves.
  expect(milestoneMove(moving({ own: "mine" }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b" }, unset: [], events: [{ text: "ENG-1 moved to the milestone B in Linear\n\nDEV-31 stays in mine here, as it was set here." }] })
  // Out of every milestone in Linear: it leaves its own here.
  expect(milestoneMove(moving(), null)).toMatchObject({ set: {}, unset: ["linear.milestone", "milestone"], events: [{ key: `linear:31:milestone:none:${at(0)}`, text: "ENG-1 is in no milestone in Linear any more\n\nDEV-31 leaves alpha here too." }] })
  // Nothing moved: nothing.
  expect(milestoneMove(moving(), lm("a", 1))).toBeNull()
  // Never read before (imported before milestones came) and in none here: it takes Linear's.
  expect(milestoneMove(moving({ had: null, own: null }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b", milestone: "beta" }, events: [{ text: "ENG-1 is in the milestone B in Linear\n\nDEV-31 is in beta here too." }] })
  // Here already: no milestone write.
  expect(milestoneMove(moving({ had: null, own: "beta" }), lm("b", 2))).toEqual({ events: [expect.objectContaining({ text: "ENG-1 is in the milestone B in Linear\n\nDEV-31 is in beta here too." })], set: { "linear.milestone": "b" }, unset: [] })
  // A sub-issue whose parent is in it takes it from its parent: its own label goes.
  expect(milestoneMove(moving({ inherited: "beta" }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b" }, unset: ["milestone"] })
  // No project here: no milestone, said.
  // No project here: said once, and linear.milestone stays the one its milestone here came from.
  expect(milestoneMove(moving({ project: null, own: null, board: [] }), lm("b", 2))).toEqual({ set: { "linear.milestone.away": "b" }, unset: [], events: [expect.objectContaining({ text: "ENG-1 moved to the milestone B in Linear\n\nDEV-31 has no project here, so it stays in no milestone." })] })
  expect(milestoneMove(moving({ project: null, own: null, board: [], away: "b" }), lm("b", 2))).toBeNull()
})

// ---- over the fake board and a fake Linear

const SHOP = { id: "proj-shop", name: "Checkout Revamp" }
const MAP: LinearConfig = { teams: { ENG: { team: "DEV" } }, projects: { [SHOP.name]: "shop" } }
const BETA = { id: "ms-b", name: "Beta", description: "Staff can\ncheck out", sortOrder: 2, targetDate: "2027-01-15", project: SHOP.id }
const ALPHA = { id: "ms-a", name: "Alpha", sortOrder: 1, project: SHOP.id }
const LAUNCH = { id: "ms-c", name: "Launch", sortOrder: 3, project: SHOP.id }

/** A board with project "shop" (hand-made milestone "Later", order 1); Linear's Checkout Revamp with
 *  Alpha, Beta, Launch, and ENG-1 in Beta, ENG-2 in Alpha, ENG-3 in none. */
function world(o: { views?: ReturnType<typeof task>[] } = {}) {
  process.env.BOARD_SCREEN_STATE = mkdtempSync(join(tmpdir(), "linear-milestones-"))
  const store = new FakeStore([project("1", "shop"), message("2", "1", "Later", { kind: "milestone", milestone: "later", order: "1" }), ...(o.views ?? [])], { nextId: 100, teams: [DEV] })
  const api = new FakeLinearApi()
  api.projects.push(SHOP)
  api.milestones.push(BETA, ALPHA, LAUNCH)
  api.issues.push(fakeIssue(1, { project: SHOP, milestone: BETA.id }), fakeIssue(2, { project: SHOP, milestone: ALPHA.id }), fakeIssue(3, { project: SHOP }))
  const linear = api.linear()
  const watcher = new Watcher(store)
  const said: string[] = []
  const eyes: Eyes = { say: (w) => void said.push(w), listed: watcher.listed, running: watcher.running, agentRow: watcher.agentRow, choice: watcher.choice, startNote: (i, m) => watcher.startNote(i, m), fullFor: (i) => watcher.fullFor(i), blocked: () => watcher.blocked() }
  const config = { teams: [DEV], profiles: { claude: { agent: "claude" as const } }, defaultProfile: "claude", repos: {}, cwd: "/nowhere", linear: MAP }
  const run = (cmd: JacobCommand, args: string[] = []) => jacob(cmd, args, { store, actions: new Actions(store, eyes), eyes, config, said, noPanes: null, json: false, stdin: async () => "", linear: () => linear })
  const imported = (n: number) => store.issues().find((i) => store.labels(i.id)["linear.id"] === uuid(n))!
  const milestones = () => inOrder(store.milestones(), "shop").map((m) => [m.slug, m.name, m.order, m.linear ?? null])
  return { store, api, run, imported, milestones, linear, config }
}

test("an import in a Linear milestone makes the board one from Linear's, in Linear's order, and labels the issue; the next import finds it by its ID", async () => {
  const w = world()
  const r = await w.run("linear", ["ENG-1"])
  expect(r.code).toBe(0)
  expect(r.out).toContain("made the milestone Beta (beta) in shop, from Linear's")
  expect(r.out).toMatch(/^made DEV-\d+ from ENG-1: .* \(Backlog, project shop, milestone beta\)/)
  const beta = w.store.milestones().find((m) => m.slug === "beta")!
  expect(beta).toMatchObject({ name: "Beta", doneWhen: "Staff can check out", target: "2027-01-15", linear: BETA.id })
  expect(w.store.labels(w.imported(1).id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id, project: "shop" })
  // Alpha goes before Beta, as in Linear; the hand-made Later stays first.
  await w.run("linear", ["ENG-2"])
  expect(w.milestones()).toEqual([
    ["later", "Later", 1, null],
    ["alpha", "Alpha", 2, ALPHA.id],
    ["beta", "Beta", 3, BETA.id],
  ])
  // Renamed in Linear: an issue in it finds the same board milestone, not a second.
  BETA.name = "Beta (staff)"
  w.api.issues.push(fakeIssue(4, { project: SHOP, milestone: BETA.id }))
  const again = await w.run("linear", ["ENG-4"])
  expect(again.out).not.toContain("made the milestone")
  expect(w.store.labels(w.imported(4).id)).toMatchObject({ milestone: "beta" })
  expect(w.milestones().length).toBe(3)
  BETA.name = "Beta"
  // No milestone in Linear: none here, and no linear.milestone.
  await w.run("linear", ["ENG-3"])
  expect(w.store.labels(w.imported(3).id)).not.toHaveProperty("milestone")
  expect(w.store.labels(w.imported(3).id)).not.toHaveProperty("linear.milestone")
})

test("a hand-made milestone of the same name is taken as Linear's, not doubled; with no project here, the import says so", async () => {
  const w = world({ views: [message("3", "1", "Beta", { kind: "milestone", milestone: "beta-mine", order: "2" })] })
  const r = await w.run("linear", ["ENG-1"])
  expect(r.out).toContain("Beta in shop is Linear's Beta now")
  expect(w.milestones()).toEqual([
    ["later", "Later", 1, null],
    ["beta-mine", "Beta", 2, BETA.id],
  ])
  expect(w.store.labels(w.imported(1).id)).toMatchObject({ milestone: "beta-mine" })
  // A Linear project the config doesn't map, and a team with no project: no project here.
  const other = { id: "proj-x", name: "Elsewhere" }
  w.api.projects.push(other)
  w.api.milestones.push({ id: "ms-x", name: "X1", sortOrder: 1, project: other.id })
  w.api.issues.push(fakeIssue(9, { project: other, milestone: "ms-x" }))
  const none = await w.run("linear", ["ENG-9"])
  expect(none.out).toContain("ENG-9 is in the milestone X1 in Linear, but has no project here, so no milestone")
  // Nothing recorded, so a project given later is followed (review 1).
  expect(w.store.labels(w.imported(9).id)).not.toHaveProperty("linear.milestone")
  expect(w.store.labels(w.imported(9).id)).not.toHaveProperty("milestone")
})

test("a sub-issue in its parent's milestone takes it from its parent, so progress counts it once", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(5, { project: SHOP, milestone: BETA.id, parent: uuid(1) }))
  await w.run("linear", ["ENG-1", "--with-subs"])
  const kid = w.imported(5)
  expect(kid.parent).toBe(w.imported(1).id)
  expect(w.store.labels(kid.id)).toMatchObject({ "linear.milestone": BETA.id })
  expect(w.store.labels(kid.id)).not.toHaveProperty("milestone")
})

test("issue milestone linear brings a Linear project's milestones without its issues; again, it takes Linear's names, dates and order", async () => {
  const w = world()
  const r = await w.run("milestone", ["linear", "shop"])
  expect(r).toEqual({ code: 0, out: ["Checkout Revamp: 3 milestones in Linear", "  made Alpha (alpha)", "  made Beta (beta), aiming for 2027-01-15", "  made Launch (launch)"].join("\n") })
  expect(w.milestones()).toEqual([
    ["later", "Later", 1, null],
    ["alpha", "Alpha", 2, ALPHA.id],
    ["beta", "Beta", 3, BETA.id],
    ["launch", "Launch", 4, LAUNCH.id],
  ])
  expect(w.store.issues().filter((i) => w.store.labels(i.id)["linear.id"])).toEqual([])
  expect((await w.run("milestone", ["linear", "shop"])).out).toBe("Checkout Revamp: 3 milestones in Linear, all here already")
  // Changed in Linear: renamed, no date, Launch before Alpha.
  BETA.name = "Beta (staff)"
  BETA.targetDate = null as unknown as string
  LAUNCH.sortOrder = 0.5
  const again = await w.run("milestone", ["linear", "shop"])
  expect(again.out).toBe(["Checkout Revamp: 3 milestones in Linear", "  Beta (beta): named Beta (staff), no target", "  Alpha moved after Launch, as in Linear", "  Beta (staff) moved after Alpha, as in Linear"].join("\n"))
  expect(w.milestones().map(([slug]) => slug)).toEqual(["later", "launch", "alpha", "beta"])
  expect(w.store.milestones().find((m) => m.slug === "beta")).toMatchObject({ name: "Beta (staff)", target: null })
  // An import into it finds it.
  await w.run("linear", ["ENG-1"])
  expect(w.store.labels(w.imported(1).id)).toMatchObject({ milestone: "beta" })
  expect(w.milestones().length).toBe(4)
  Object.assign(BETA, { name: "Beta", targetDate: "2027-01-15" })
  LAUNCH.sortOrder = 3
})

test("issue milestone linear: refused for a project no Linear project maps to, or one not on the board; a name Linear hasn't got is said", async () => {
  const w = world()
  expect(await w.run("milestone", ["linear", "nope"])).toMatchObject({ code: 1, out: expect.stringContaining("no project nope on the board") })
  w.config.linear = { teams: MAP.teams, projects: {} }
  expect(await w.run("milestone", ["linear", "shop"])).toMatchObject({ code: 1, out: expect.stringContaining('no Linear project goes to shop: add "projects"') })
  w.config.linear = { teams: MAP.teams, projects: { "Not There": "shop" } }
  expect(await w.run("milestone", ["linear", "shop"])).toEqual({ code: 0, out: "Linear has no project named Not There, or its key can't see it" })
  expect((await w.run("milestone", ["linear"])).code).toBe(2)
})

test("the look follows a move between Linear milestones, making the new one; one set here stays", async () => {
  const T = Date.now()
  const w = world()
  await w.run("linear", ["ENG-1"])
  await w.run("linear", ["ENG-2"])
  const one = w.imported(1)
  const two = w.imported(2)
  // ENG-1 moves to Launch, not on the board yet; ENG-2 was moved here by hand, then moves in Linear.
  await w.run("milestone", ["set", two.key, "later"])
  w.api.issues.find((i) => i.id === uuid(1))!.milestone = LAUNCH.id
  w.api.issues.find((i) => i.id === uuid(2))!.milestone = BETA.id
  const r = new Runner(w.store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), linear: MAP }, process.env.BOARD_SCREEN_STATE!, join(process.env.BOARD_SCREEN_STATE!, "wt"), { listAgents: async () => [], waits: [], dotfiles: async () => [], linear: w.linear })
  await r.look([], T)
  await r.linearLooked()
  const events = (id: string) => w.store.posted.filter((p) => p.id === id && p.labels?.kind === "linear" && p.key?.includes(":milestone:")).map((p) => p.text)
  expect(events(one.id)).toEqual([`ENG-1 moved to the milestone Launch in Linear\n\n${one.key} is in Launch here too.`])
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "launch", "linear.milestone": LAUNCH.id })
  expect(w.milestones().map(([slug]) => slug)).toEqual(["later", "alpha", "beta", "launch"])
  expect(events(two.id)).toEqual([`ENG-2 moved to the milestone Beta in Linear\n\n${two.key} stays in Later here, as it was set here.`])
  expect(w.store.labels(two.id)).toMatchObject({ milestone: "later", "linear.milestone": BETA.id })
  // The next look: nothing more.
  await r.look([], T + LINEAR_EVERY)
  await r.linearLooked()
  expect(events(one.id).length + events(two.id).length).toBe(2)
})

test("a board milestone the look can't make is said, and the move waits for the next look", async () => {
  const T = Date.now()
  const w = world()
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  w.api.issues.find((i) => i.id === uuid(1))!.milestone = LAUNCH.id
  const r = new Runner(w.store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), linear: MAP }, process.env.BOARD_SCREEN_STATE!, join(process.env.BOARD_SCREEN_STATE!, "wt"), { listAgents: async () => [], waits: [], dotfiles: async () => [], linear: w.linear })
  w.store.board.refuse("reply", "no answer", 502)
  await r.look([], T)
  await r.linearLooked()
  expect(r.lastError).toMatch(/DEV-\d+ moved to the milestone Launch in Linear, but the milestone Launch wasn't made/)
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id })
  w.store.board.refuse("reply", null)
  await r.look([], T + LINEAR_EVERY)
  await r.linearLooked()
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "launch", "linear.milestone": LAUNCH.id })
  expect(w.store.posted.filter((p) => p.id === one.id && p.key?.includes(":milestone:")).length).toBe(1)
})

// ---- review 1

test("a sub-issue leaving its milestone in Linear while its parent stays: said as staying, through its parent; a milestone of another board project's isn't taken", () => {
  expect(milestoneMove(moving({ own: null, inherited: "beta", had: "b" }), null)).toMatchObject({ set: {}, unset: ["linear.milestone"], events: [{ text: "ENG-1 is in no milestone in Linear any more\n\nDEV-31 stays in beta here, through its parent." }] })
  // Moved to a milestone this board project doesn't take: said, its milestone here kept.
  expect(milestoneMove(moving({ ours: false }), lm("x", 1))).toMatchObject({ set: { "linear.milestone.away": "x" }, unset: [], events: [{ text: expect.stringContaining("so DEV-31 stays in alpha.") }] })
  // Never had one from Linear, and can't now: nothing at all, so a project given later is followed.
  expect(milestoneMove(moving({ had: null, own: null, ours: false }), lm("x", 1))).toBeNull()
  expect(milestoneMove(moving({ had: null, own: null, project: null, board: [] }), lm("b", 2))).toBeNull()
})

test("a long Linear name or description is cut to fit the board", () => {
  const long = lm("a", 1, { name: "N".repeat(500), description: "word ".repeat(5_000) })
  expect(doneWhenOf(long).length).toBe(2_000)
  expect(doneWhenOf(long).endsWith("…")).toBe(true)
  expect(doneWhenOf(lm("a", 1, { description: "Staff\n\ncan  check out" }))).toBe("Staff can check out")
})

/** A runner over `w`'s board and Linear, and one look of it at `at`. */
function runner(w: ReturnType<typeof world>) {
  const r = new Runner(w.store, { profiles: {}, reviewer: "reviewer", repos: {}, cwd: tmpdir(), linear: w.config.linear }, process.env.BOARD_SCREEN_STATE!, join(process.env.BOARD_SCREEN_STATE!, "wt"), { listAgents: async () => [], waits: [], dotfiles: async () => [], linear: w.linear })
  const T = Date.now()
  let n = 0
  return async () => {
    await r.look([], T + n++ * LINEAR_EVERY)
    await r.linearLooked()
    return r
  }
}
const moves = (w: ReturnType<typeof world>, id: string) => w.store.posted.filter((p) => p.id === id && p.labels?.kind === "linear" && p.key?.includes(":milestone:")).map((p) => p.text)

test("a parent moved in Linear leaves its sub-issue, still in the old milestone there, where it is", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(5, { project: SHOP, milestone: BETA.id, parent: uuid(1) }))
  await w.run("linear", ["ENG-1", "--with-subs"])
  const one = w.imported(1)
  const kid = w.imported(5)
  w.api.issues.find((i) => i.id === uuid(1))!.milestone = LAUNCH.id
  const look = runner(w)
  await look()
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "launch" })
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id })
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone Launch in Linear\n\n${one.key} is in Launch here too.\n\n${kid.key} stays there, as in Linear.`])
  expect(moves(w, kid.id)).toEqual([])
  await look()
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "beta" })
})

test("an issue moved to another Linear project's milestone doesn't bring it into its board project", async () => {
  const w = world()
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  const other = { id: "proj-x", name: "Elsewhere" }
  w.api.projects.push(other)
  w.api.milestones.push({ id: "ms-x", name: "X1", sortOrder: 1, project: other.id })
  Object.assign(w.api.issues.find((i) => i.id === uuid(1))!, { project: other, milestone: "ms-x" })
  await runner(w)()
  expect(w.milestones().map(([slug]) => slug)).toEqual(["later", "beta"])
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id, "linear.milestone.away": "ms-x" })
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone X1 in Linear\n\nThat milestone isn't shop's here (its Linear project goes elsewhere, or nowhere), so ${one.key} stays in Beta.`])
})

test("a milestone Jacob sets while the look reads Linear stays", async () => {
  const w = world()
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  w.api.issues.find((i) => i.id === uuid(1))!.milestone = LAUNCH.id
  // Launch isn't on the board, so the look reads Linear's milestones: Jacob sets Later meanwhile.
  const read = w.linear.milestones.bind(w.linear)
  w.linear.milestones = async (id: string) => {
    await w.run("milestone", ["set", one.key, "later"])
    return read(id)
  }
  await runner(w)()
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "later", "linear.milestone": LAUNCH.id })
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone Launch in Linear\n\n${one.key} stays in Later here, as it was set here.`])
})

test("an issue imported with no project gets Linear's milestone once it's given the project", async () => {
  const w = world()
  w.config.linear = { teams: MAP.teams, projects: {} }
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  expect(w.store.labels(one.id)).not.toHaveProperty("linear.milestone")
  w.config.linear = MAP
  await w.run("edit", [one.key, "--project", "shop"])
  await runner(w)()
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id })
  expect(moves(w, one.id)).toEqual([`ENG-1 is in the milestone Beta in Linear\n\n${one.key} is in Beta here too.`])
})

// ---- review 2

test("set here is the issue's own label: one taken from its parent set nothing; a label its project doesn't define is a stray", () => {
  // A sub-issue in no milestone in Linear, in its parent's here, put in b: it follows.
  expect(milestoneMove(moving({ had: null, own: null, inherited: "alpha" }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b", milestone: "beta" }, events: [{ text: "ENG-1 is in the milestone B in Linear\n\nDEV-31 is in beta here too." }] })
  // A milestone taken off here, on an issue with no parent: set here, kept.
  expect(milestoneMove(moving({ own: null }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b" }, unset: [], events: [{ text: expect.stringContaining("stays in no milestone here, as it was set here") }] })
  // A label from another project, after a move: followed.
  expect(milestoneMove(moving({ own: "old", had: "z" }), lm("b", 2))).toMatchObject({ set: { "linear.milestone": "b", milestone: "beta" } })
  // Back to the milestone it came from after one elsewhere: the away label goes, nothing said.
  expect(milestoneMove(moving({ away: "x" }), lm("a", 1))).toEqual({ events: [], set: {}, unset: ["linear.milestone.away"] })
})

test("a sub-issue taking its parent's milestone follows its own move in Linear, also once a project comes later", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(5, { project: SHOP, parent: uuid(1) }))
  await w.run("linear", ["ENG-1", "--with-subs"])
  const kid = w.imported(5)
  w.api.issues.find((i) => i.id === uuid(5))!.milestone = LAUNCH.id
  await runner(w)()
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "launch", "linear.milestone": LAUNCH.id })
  expect(moves(w, kid.id)).toEqual([`ENG-5 is in the milestone Launch in Linear\n\n${kid.key} is in Launch here too.`])

  // Imported with no project, the parent in Beta and the sub-issue in Launch; the project given later.
  const v = world()
  v.config.linear = { teams: MAP.teams, projects: {} }
  v.api.issues.push(fakeIssue(5, { project: SHOP, parent: uuid(1), milestone: LAUNCH.id }))
  await v.run("linear", ["ENG-1", "--with-subs"])
  v.config.linear = MAP
  await v.run("edit", [v.imported(1).key, "--project", "shop"])
  await runner(v)()
  expect(v.store.labels(v.imported(1).id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id })
  expect(v.store.labels(v.imported(5).id)).toMatchObject({ milestone: "launch", "linear.milestone": LAUNCH.id })
})

test("after a move to another Linear project's milestone, a project given to follow it, or a move back, is followed", async () => {
  const w = world({ views: [project("3", "other")] })
  const other = { id: "proj-x", name: "Elsewhere" }
  w.config.linear = { teams: MAP.teams, projects: { ...MAP.projects, [other.name]: "other" } }
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  w.api.projects.push(other)
  w.api.milestones.push({ id: "ms-x", name: "X1", sortOrder: 1, project: other.id })
  const eng1 = w.api.issues.find((i) => i.id === uuid(1))!
  Object.assign(eng1, { project: other, milestone: "ms-x" })
  const look = runner(w)
  await look()
  await look()
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone X1 in Linear\n\nThat milestone isn't shop's here (its Linear project goes elsewhere, or nowhere), so ${one.key} stays in Beta.`])
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "beta", "linear.milestone": BETA.id, "linear.milestone.away": "ms-x" })
  // Jacob follows it: the next look makes X1 in other and puts it there.
  await w.run("edit", [one.key, "--project", "other"])
  await look()
  expect(inOrder(w.store.milestones(), "other").map((m) => m.slug)).toEqual(["x1"])
  expect(w.store.labels(one.id)).toMatchObject({ project: "other", milestone: "x1", "linear.milestone": "ms-x" })
  expect(w.store.labels(one.id)).not.toHaveProperty("linear.milestone.away")

  // The other way: it moves back to Checkout Revamp, into Launch.
  const v = world()
  await v.run("linear", ["ENG-1"])
  const back = v.api.issues.find((i) => i.id === uuid(1))!
  v.api.projects.push(other)
  v.api.milestones.push({ id: "ms-x", name: "X1", sortOrder: 1, project: other.id })
  Object.assign(back, { project: other, milestone: "ms-x" })
  const again = runner(v)
  await again()
  Object.assign(back, { project: SHOP, milestone: LAUNCH.id })
  await again()
  expect(v.store.labels(v.imported(1).id)).toMatchObject({ milestone: "launch", "linear.milestone": LAUNCH.id })
  expect(v.store.labels(v.imported(1).id)).not.toHaveProperty("linear.milestone.away")
  expect(moves(v, v.imported(1).id).at(-1)).toBe(`ENG-1 moved to the milestone Launch in Linear\n\n${v.imported(1).key} is in Launch here too.`)
})

test("a parent and its sub-issue moved together: the parent's event doesn't say the sub-issue stays", async () => {
  const w = world()
  w.api.issues.push(fakeIssue(5, { project: SHOP, milestone: BETA.id, parent: uuid(1) }))
  await w.run("linear", ["ENG-1", "--with-subs"])
  const one = w.imported(1)
  const kid = w.imported(5)
  for (const n of [1, 5]) w.api.issues.find((i) => i.id === uuid(n))!.milestone = LAUNCH.id
  await runner(w)()
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone Launch in Linear\n\n${one.key} is in Launch here too.`])
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "launch" })
  expect(w.store.labels(kid.id)).toMatchObject({ "linear.milestone": LAUNCH.id })
  expect(w.store.labels(kid.id)).not.toHaveProperty("milestone")
})

// ---- review 3

/** `w` with ENG-1 in Beta and its sub-issue ENG-5 in `kid`, both imported; `move(n, ms)` moves one in Linear. */
async function family(kid: string) {
  const w = world()
  w.api.issues.push(fakeIssue(5, { project: SHOP, milestone: kid, parent: uuid(1) }))
  await w.run("linear", ["ENG-1", "--with-subs"])
  const move = (n: number, ms: string | null) => void (w.api.issues.find((i) => i.id === uuid(n))!.milestone = ms)
  return { w, one: w.imported(1), kid: w.imported(5), move, look: runner(w) }
}

test("a sub-issue whose own label is its parent's milestone now still follows its move: the label is Linear's", async () => {
  const { w, kid, move, look } = await family(LAUNCH.id)
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "launch" })
  move(1, LAUNCH.id)
  await look()
  move(5, ALPHA.id)
  await look()
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "alpha", "linear.milestone": ALPHA.id })
  expect(moves(w, kid.id).at(-1)).toBe(`ENG-5 moved to the milestone Alpha in Linear\n\n${kid.key} is in Alpha here too.`)

  // Kept in Beta while its parent left, the parent back in Beta, then the sub-issue moves: followed.
  const f = await family(BETA.id)
  f.move(1, LAUNCH.id)
  await f.look()
  expect(f.w.store.labels(f.kid.id)).toMatchObject({ milestone: "beta" })
  f.move(1, BETA.id)
  await f.look()
  f.move(5, ALPHA.id)
  await f.look()
  expect(f.w.store.labels(f.kid.id)).toMatchObject({ milestone: "alpha", "linear.milestone": ALPHA.id })
})

test("a parent and its sub-issue leaving one milestone for different ones in one look: each follows its own", async () => {
  const { w, one, kid, move, look } = await family(BETA.id)
  move(1, LAUNCH.id)
  move(5, ALPHA.id)
  await look()
  expect(w.store.labels(one.id)).toMatchObject({ milestone: "launch" })
  expect(w.store.labels(kid.id)).toMatchObject({ milestone: "alpha", "linear.milestone": ALPHA.id })
  expect(moves(w, one.id)).toEqual([`ENG-1 moved to the milestone Launch in Linear\n\n${one.key} is in Launch here too.`])
  expect(moves(w, kid.id)).toEqual([`ENG-5 moved to the milestone Alpha in Linear\n\n${kid.key} is in Alpha here too.`])

  // The sub-issue out of every milestone instead: in its parent's, through its parent.
  const f = await family(BETA.id)
  f.move(1, LAUNCH.id)
  f.move(5, null)
  await f.look()
  expect(f.w.store.labels(f.kid.id)).not.toHaveProperty("milestone")
  expect(f.w.store.labels(f.kid.id)).not.toHaveProperty("linear.milestone")
  expect(moves(f.w, f.kid.id)).toEqual([`ENG-5 is in no milestone in Linear any more\n\n${f.kid.key} stays in Launch here, through its parent.`])
})

test("after a project change, a leftover label whose slug the new project also has is a stray, not a choice", async () => {
  const w = world({ views: [project("3", "other"), message("4", "3", "Beta", { kind: "milestone", milestone: "beta", order: "1" })] })
  const other = { id: "proj-x", name: "Elsewhere" }
  w.config.linear = { teams: MAP.teams, projects: { ...MAP.projects, [other.name]: "other" } }
  await w.run("linear", ["ENG-1"])
  const one = w.imported(1)
  w.api.projects.push(other)
  w.api.milestones.push({ id: "ms-x", name: "X1", sortOrder: 1, project: other.id })
  Object.assign(w.api.issues.find((i) => i.id === uuid(1))!, { project: other, milestone: "ms-x" })
  const look = runner(w)
  await look()
  await w.run("edit", [one.key, "--project", "other"])
  await look()
  expect(w.store.labels(one.id)).toMatchObject({ project: "other", milestone: "x1", "linear.milestone": "ms-x" })
  expect(inOrder(w.store.milestones(), "other").map((m) => m.slug)).toEqual(["beta", "x1"])
})
