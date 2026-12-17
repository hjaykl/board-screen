// The store itself: what it reads out of the board's messages, its writes, completing a task, the live
// feed, and the log's days and entries.
// Every test runs twice: on the board's own code, kept in memory (@vercel/board/backend-local), and on
// the fake the other tests use (test/fakes.ts), which is what keeps the fake true to the board.
import {
  afterEach,
  describe,
  expect,
  test,
} from "bun:test"
import {
  type Board,
  board,
} from "@vercel/board"
import { local } from "@vercel/board/backend-local"
import {
  inOrder,
  type Team,
} from "../src/model"
import { Store } from "../src/store"
import {
  forGood,
  usedKey,
} from "../src/writes"
import {
  DEV,
  FakeBoard,
  FakeStore,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

const HOME: Team = { channel: "home", key: "HOME", name: "Home" }

/** A store, and the board behind it as someone else writes to it (`team`). */
type World = { store: Store; team: Board; fake: FakeBoard | null }
const opened: (() => unknown)[] = []
afterEach(async () => {
  for (const close of opened.splice(0)) await close()
})

const boards: Record<string, () => World> = {
  "the board's own code": () => {
    const backend = local({ memory: true })
    const team = board({ backend })
    const store = new Store([DEV, HOME])
    store["team"] = team
    opened.push(() => (store.stop(), backend.close()))
    return { store, team, fake: null }
  },
  "the fake": () => {
    const store = new FakeStore([], { teams: [DEV, HOME], nextId: 1 })
    return { store, team: store["team"], fake: store.board }
  },
}

const make = async (w: World, title: string, labels: Labels = {}, needs: string[] = []) => (await w.store.createIssue(DEV, title, labels, { needs }))!.id
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(5)
  expect(ok()).toBe(true)
}

for (const [name, world] of Object.entries(boards))
  describe(`on ${name}`, () => {
    test("a new issue is in Todo unless its labels say otherwise, held at once, and made once per key", async () => {
      const w = world()
      const a = (await w.store.createIssue(DEV, "First\n\nIts text", { project: "screen" }, { key: "k1" }))!
      expect(a).toMatchObject({ key: `DEV-${a.id}`, title: "First", body: "Its text", status: "todo", project: "screen", team: DEV })
      const b = (await w.store.createIssue(HOME, "Second", { status: "backlog" }))!
      expect(b).toMatchObject({ key: `HOME-${b.id}`, status: "backlog" })
      expect((await w.store.createIssue(DEV, "First\n\nIts text", { project: "screen" }, { key: "k1" }))!.id).toBe(a.id)
      expect(w.store.issues().map((i) => i.id)).toEqual([a.id, b.id]) // oldest first
      expect(w.store.keyOf(b.id)).toBe(b.key)
      expect(w.store.keyOf("404")).toBe("#404")
    })

    test("a keyed issue: its key in another channel is refused as used; a deleted one's key makes it afresh (DEV-13111)", async () => {
      const w = world()
      const a = await w.store.createIssue(DEV, "First", {}, { key: "imp" })
      const refused = await w.store.createIssue(HOME, "First", {}, { key: "imp" }).catch((e) => e)
      expect(usedKey(refused)).toBe(true)
      if (w.fake) w.fake.roots.set(a.id, { ...w.fake.roots.get(a.id)!, deleted: true, labels: {}, text: "" })
      else await w.team.delete(a.id)
      const b = await w.store.createIssue(DEV, "First", {}, { key: "imp" })
      expect(b.id).not.toBe(a.id)
      expect((await w.store.createIssue(DEV, "First", {}, { key: `imp-after-${a.id}` })).id).toBe(b.id)
    })

    test("what an issue waits on, both ways round, until it completes", async () => {
      const w = world()
      const a = await make(w, "a")
      const b = await make(w, "b")
      const c = await make(w, "c", {}, [a, b])
      const d = await make(w, "d", {}, [a])
      expect(w.store.taskState(c)).toBe("waiting")
      expect(w.store.openNeeds(c)).toEqual([a, b])
      expect(w.store.issues().find((i) => i.id === c)).toMatchObject({ needs: [a, b], blockedBy: [a, b] })
      expect(w.store.dependents(a)).toEqual([c, d])
      expect(w.store.dependents(b)).toEqual([c])
      await w.store.completeTask(a)
      expect(w.store.openNeeds(c)).toEqual([b])
      expect(w.store.issues().find((i) => i.id === c)).toMatchObject({ needs: [a, b], blockedBy: [b] })
      expect(w.store.dependents(a)).toEqual([]) // done: it blocks nothing
      expect(w.store.openNeeds("404")).toEqual([])
      expect(w.store.taskState("404")).toBeNull()
    })

    test("setting what it waits on says why the board refuses: a cycle, a held task, a finished one", async () => {
      const w = world()
      const a = await make(w, "a")
      const b = await make(w, "b")
      expect(await w.store.setNeeds(b, [a])).toBeNull()
      expect(w.store.openNeeds(b)).toEqual([a])
      expect(await w.store.setNeeds(a, [b])).toBe("that would make it wait on itself (a cycle)")
      expect(w.store.openNeeds(a)).toEqual([]) // nothing changed
      await w.team.tasks.claim(a, { lease: 60 })
      expect(await w.store.setNeeds(a, [])).toBe("its task is held: blockers change only while no one holds it")
      await w.store.dropNeeds(b)
      expect(w.store.taskState(b)).toBe("ready")
      await w.store.completeTask(b)
      expect(await w.store.setNeeds(b, [])).toBe("its task is finished")
      expect(await w.store.setNeeds("404", [])).toContain("not found")
    })

    test("canceling a task: canceled at once, what waits on it keeps waiting, and a finished one is refused (DEV-334)", async () => {
      const w = world()
      const a = await make(w, "a")
      const b = await make(w, "b", {}, [a])
      await w.store.cancel(a, "not needed")
      expect(w.store.find(a)?.status).toBe("canceled")
      expect(w.store.taskState(b)).toBe("waiting")
      expect(w.store.openNeeds(b)).toEqual([a])
      const again = await w.store.cancel(a, "twice").catch((e) => e)
      expect(again.message).toStartWith(`couldn't cancel #${a}: `)
    })

    test("editing an issue's text changes its title and description here and on the board (DEV-334)", async () => {
      const w = world()
      const a = await make(w, "Old\n\nOld text", { status: "todo" })
      await w.store.edit(a, "New\n\nNew text")
      expect(w.store.find(a)).toMatchObject({ title: "New", body: "New text", status: "todo" })
      expect((await w.team.thread(a)).message.text).toBe("New\n\nNew text")
      expect((await w.store.edit("404", "x").catch((e) => e)).message).toStartWith("couldn't edit #404: ")
    })

    test("a label shows at once, before the board answers, and is on the board after", async () => {
      const w = world()
      const a = await make(w, "a", { waiting: "you", agent: "claude" })
      let told = 0
      const stop = w.store.subscribe(() => told++)
      const job = w.store.label(a, { status: "progress" }, ["waiting"])
      expect(w.store.labelOf(a, "status")).toBe("progress")
      expect(w.store.labelOf(a, "waiting")).toBeNull()
      expect(w.store.labelOf(a, "agent")).toBe("claude")
      expect(told).toBe(1)
      await job
      const on = (await w.team.thread(a)).message.labels
      expect(on).toMatchObject({ status: "progress", agent: "claude" })
      expect(on.waiting).toBeUndefined()
      stop()
      w.store.clearReadError()
      expect(told).toBe(1) // no longer listening
    })

    test("a write the board refuses throws its own reason, for good, and a label goes back to what it was (DEV-10152)", async () => {
      const w = world()
      const reply = await w.store.reply("404", "hello?").catch((e) => e)
      expect(reply.message).toStartWith("couldn't reply on #404: ")
      expect(forGood(reply)).toBe(true)
      const a = await make(w, "a", { waiting: "you" })
      w.store["team"] = { ...w.team, label: () => w.team.label("404", {}) } as Board // refused as the board does
      const job = w.store.label(a, { status: "done" }, ["waiting"])
      expect(w.store.find(a)).toMatchObject({ status: "done", waitingYou: false }) // shown at once
      await expect(job).rejects.toThrow(`couldn't label #${a}: `)
      expect(w.store.find(a)).toMatchObject({ status: "todo", waitingYou: true })
      expect(w.store.issues()).toBe(w.store.issues()) // one list until something changes
    })

    test("replies come oldest first, read the first time they're asked for, and a key posts once", async () => {
      const w = world()
      const a = await make(w, "a")
      await w.team.reply(a, { text: "one", labels: { author: "claude", kind: "summary" } })
      await w.team.reply(a, { text: "two" })
      expect(w.store.replies(a)).toBeNull() // asked for: not here yet
      await until(() => w.store.replies(a)!.length === 2)
      await w.store.reply(a, "three", { author: "pi" }, "k1")
      await w.store.reply(a, "three", { author: "pi" }, "k1")
      const r = w.store.replies(a)!
      expect(r.map((x) => x.text)).toEqual(["one", "two", "three"])
      expect(r[0]).toMatchObject({ who: "claude", agent: true, handOff: true })
      expect(r[1]!.agent).toBe(false)
      expect((await w.store.thread(a)).map((x) => x.text)).toEqual(["one", "two", "three"])
    })

    test("thread() reads a thread not held yet; one that can't be read throws, or is the error when only shown", async () => {
      const w = world()
      const a = await make(w, "a")
      expect(await w.store.thread(a)).toEqual([])
      await w.team.reply(a, { text: "one" })
      expect((await w.store.thread(a)).map((x) => x.text)).toEqual(["one"]) // an empty one is read again
      await expect(w.store.thread("404")).rejects.toThrow("not found")
      expect(w.store.readError).toBeNull()
      expect(w.store.replies("405")).toBeNull()
      await until(() => w.store.readError !== null)
      expect(w.store.readError).toStartWith("couldn't read #405: ")
    })

    // ---- completeTask: the board completes only a task someone holds, so it clears the way first

    const onBoard = async (w: World, id: string) => (await w.team.thread(id)).message.task!

    test("completing a ready task claims it and completes it; completing it again does nothing", async () => {
      const w = world()
      const a = await make(w, "a")
      await w.store.completeTask(a)
      expect(await onBoard(w, a)).toMatchObject({ state: "completed", result: "moved to Done", claim: null })
      expect(w.store.taskState(a)).toBe("completed") // held at once, with no feed
      expect(w.store.issues()[0]!.status).toBe("done")
      await w.store.completeTask(a)
      expect((await onBoard(w, a)).epoch).toBe(1) // claimed once
    })

    test("a failed task is reopened, a blocked one unblocked, one kept for a profile given back, then completed", async () => {
      const w = world()
      const ids = { failed: await make(w, "failed"), blocked: await make(w, "blocked"), kept: await make(w, "kept"), both: await make(w, "both") }
      if (w.fake) {
        const put = (id: string, o: object) => w.fake!.roots.set(id, { ...w.fake!.roots.get(id)!, task: { ...w.fake!.roots.get(id)!.task!, ...o } })
        put(ids.failed, { state: "failed", reason: "it broke" })
        put(ids.blocked, { state: "blocked", blocked: { kind: null, reason: "ask Jacob" } })
        put(ids.kept, { for: "lab:user:jacob+fixer" })
        put(ids.both, { state: "blocked", blocked: { kind: null, reason: "ask Jacob" }, for: "lab:user:jacob+fixer" })
      } else {
        const { tasks } = w.team
        await (await tasks.claim(ids.failed, { lease: 60 })).fail("it broke")
        await tasks.block(ids.blocked, "ask Jacob")
        await tasks.assign(ids.kept, "board:client+fixer")
        await tasks.assign(ids.both, "board:client+fixer")
        await tasks.block(ids.both, "ask Jacob")
      }
      expect((await onBoard(w, ids.failed)).state).toBe("failed")
      expect((await onBoard(w, ids.both)).for).toEndWith("+fixer")
      for (const id of Object.values(ids)) {
        await w.store.completeTask(id)
        expect(await onBoard(w, id)).toMatchObject({ state: "completed", blocked: null, for: null })
      }
      if (w.fake) {
        // Only the steps each one needs, in the order the board takes them.
        const steps = (id: string) => w.fake!.writes.filter((x) => x.id === id && x.kind !== "create").map((x) => x.kind)
        expect(steps(ids.failed)).toEqual(["reopen", "claim", "complete"])
        expect(steps(ids.blocked)).toEqual(["unblock", "claim", "complete"])
        expect(steps(ids.kept)).toEqual(["assign", "claim", "complete"])
        expect(steps(ids.both)).toEqual(["unblock", "assign", "claim", "complete"])
      }
    })

    test("a task that waits, is canceled, is held by an agent or isn't a task can't be completed, and says why", async () => {
      const w = world()
      const a = await make(w, "a")
      const b = await make(w, "b")
      const c = await make(w, "c", {}, [a, b])
      await expect(w.store.completeTask(c)).rejects.toThrow(`it still waits on DEV-${a} and DEV-${b}`)
      expect((await onBoard(w, c)).needs).toEqual([a, b]) // no need is dropped for it
      await w.team.tasks.claim(a, { lease: 60 })
      await expect(w.store.completeTask(a)).rejects.toThrow("is claimed until")
      if (w.fake) w.fake.roots.set(b, { ...w.fake.roots.get(b)!, task: { ...w.fake.roots.get(b)!.task!, state: "canceled" } })
      else await w.team.tasks.cancel(b, "not needed")
      await expect(w.store.completeTask(b)).rejects.toThrow("its task was canceled")
      const r = await w.team.reply(a, "only a message")
      await expect(w.store.completeTask(w.fake ? "404" : r.id)).rejects.toThrow()
    })

    test("the log: a day's first entry starts its thread, the rest go in it, and each day is its own (DEV-133)", async () => {
      const w = world()
      expect(await w.store.logDay("log", "2026-12-15")).toBeNull()
      expect(await w.store.logEntries("log", "2026-12-15")).toBeNull()
      await w.store.logEntry("log", "2026-12-15", "first", { entry: "note" })
      await w.store.logEntry("log", "2026-12-15", "we drop X", { entry: "decision", project: "screen" }, "k1")
      await w.store.logEntry("log", "2026-12-15", "we drop X", { entry: "decision", project: "screen" }, "k1") // a retry: once
      await w.store.logEntry("log", "2026-12-16", "next day", { entry: "note" })
      const day = (await w.store.logDay("log", "2026-12-15"))!
      expect(day).toMatchObject({ channel: "log", re: null, labels: { kind: "log", day: "2026-12-15" }, text: "Log · Tuesday 15 December 2026" })
      expect((await w.store.logEntries("log", "2026-12-15"))!.map((m) => [m.text, m.labels])).toEqual([
        ["first", { entry: "note" }],
        ["we drop X", { entry: "decision", project: "screen" }],
      ])
      expect((await w.store.logEntries("log", "2026-12-16"))!.map((m) => m.text)).toEqual(["next day"])
      expect(await w.store.logDay("other", "2026-12-15")).toBeNull() // another channel's isn't it
      expect(w.store.issues()).toEqual([]) // nor an issue
    })

    test("the log: a deleted day's thread is started again, once for two writers, and its later entries are seen (DEV-12668)", async () => {
      const w = world()
      const other = w.fake ? w.store : Object.assign(new Store([DEV, HOME]), { team: w.team }) // a second writer, as `log` beside the screen
      const del = async (id: string) => {
        if (w.fake) w.fake.roots.set(id, { ...w.fake.roots.get(id)!, deleted: true, labels: {}, text: "" })
        else await w.team.delete(id)
      }
      await w.store.logEntry("log", "2026-12-15", "lost", { entry: "note" })
      const first = (await w.store.logDay("log", "2026-12-15"))!
      await del(first.id)
      expect(await w.store.logDay("log", "2026-12-15")).toBeNull()
      await w.store.logEntry("log", "2026-12-15", "after", { entry: "note" })
      await other.logEntry("log", "2026-12-15", "and more", { entry: "note" })
      const second = (await w.store.logDay("log", "2026-12-15"))!
      expect(second.id).not.toBe(first.id)
      expect(second).toMatchObject({ labels: { kind: "log", day: "2026-12-15" }, text: "Log · Tuesday 15 December 2026" })
      expect((await w.store.logEntries("log", "2026-12-15"))!.map((m) => m.text)).toEqual(["after", "and more"])
      await del(second.id) // and again
      await w.store.logEntry("log", "2026-12-15", "third time", { entry: "note" })
      expect((await w.store.logEntries("log", "2026-12-15"))!.map((m) => m.text)).toEqual(["third time"])
    })

    test("the lead's thread: none until it's needed, then one in the first team's channel, whoever makes it; never a project or an issue (DEV-135)", async () => {
      const w = world()
      const other = w.fake ? w.store : Object.assign(new Store([DEV, HOME]), { team: w.team }) // a second writer, as a shell beside the runner
      expect(w.store.lead()).toBeNull()
      const [a, b] = await Promise.all([w.store.leadThread(), other.leadThread()])
      expect(b).toEqual(a)
      expect(a).toMatchObject({ focus: null, focusAt: null })
      const roots = async (channel: string) => (await w.team.threads({ channel, label: { kind: "lead" }, limit: 10 })).threads.map((t) => t.message.id)
      expect([await roots("dev"), await roots("home")]).toEqual([[a.id], []])
      await w.store.edit(a.id, "The work laptop")
      await w.store.label(a.id, { "focus.at": "2026-12-17T09:00:00.000Z" })
      expect(w.store.lead()).toEqual({ id: a.id, focus: "The work laptop", focusAt: "2026-12-17T09:00:00.000Z" })
      expect((await other.leadThread()).id).toBe(a.id)
      expect([w.store.projects(), w.store.issues()]).toEqual([[], []])
      // Read again from the board by a store that starts now.
      const fresh = w.fake ? w.store : Object.assign(new Store([DEV, HOME]), { team: w.team })
      await fresh.load()
      expect(fresh.lead()).toEqual({ id: a.id, focus: "The work laptop", focusAt: "2026-12-17T09:00:00.000Z" })
      fresh.stop()
    })

    test("the lead's thread, deleted, is started again (DEV-135)", async () => {
      const w = world()
      const first = await w.store.leadThread()
      if (w.fake) w.fake.roots.set(first.id, { ...w.fake.roots.get(first.id)!, deleted: true, labels: {}, text: "" })
      else await w.team.delete(first.id)
      const fresh = new Store([DEV, HOME]) // it never saw the first
      fresh["team"] = w.team
      const again = await fresh.leadThread()
      expect(again.id).not.toBe(first.id)
      expect((await fresh.leadThread()).id).toBe(again.id)
    })

    test("a project's milestones: replies in its thread, read when it loads, changed in place, never its update (DEV-13974)", async () => {
      const w = world()
      const p = await w.team.post("dev", { text: "Board", labels: { kind: "project", project: "board" } })
      await w.team.reply(p.id, { text: "Work laptop\nDone when: the PR flow runs there", labels: { kind: "milestone", milestone: "work-laptop", order: "1" } })
      await w.team.reply(p.id, "an update")
      await w.team.reply(p.id, { text: "Release", labels: { kind: "milestone", milestone: "release", order: "2" } })
      await w.store.load()
      const ms = () => inOrder(w.store.milestones(), "board").map((m) => [m.slug, m.name, m.doneWhen, m.order, m.target])
      expect(ms()).toEqual([
        ["work-laptop", "Work laptop", "the PR flow runs there", 1, null],
        ["release", "Release", "", 2, null],
      ])
      expect(w.store.projects()[0]!.update).toBe("an update") // the latest reply that isn't a milestone
      // One made through the store is held at once, once per key; still not the update.
      await w.store.reply(p.id, "Later", { kind: "milestone", milestone: "later", order: "3" }, "milestone-board-later")
      await w.store.reply(p.id, "Later", { kind: "milestone", milestone: "later", order: "3" }, "milestone-board-later")
      expect(ms().map((m) => m[0])).toEqual(["work-laptop", "release", "later"])
      expect(w.store.projects()[0]!.update).toBe("an update")
      // Its text and labels change in place (the board labels a reply as it does a root).
      const release = inOrder(w.store.milestones(), "board").find((m) => m.slug === "release")!
      await w.store.changeMilestone(release, "Release 1\nDone when: shipped", { order: "0", target: "2026-12-20" })
      expect(ms()[0]).toEqual(["release", "Release 1", "shipped", 0, "2026-12-20"])
      await w.store.changeMilestone(inOrder(w.store.milestones(), "board")[0]!, null, {}, ["target"])
      expect(ms()[0]![4]).toBeNull()
      expect(w.store.readError).toBeNull()
    })

    test("a deleted reply never blanks a project's update on load, a deleted milestone included (DEV-13974 review 1)", async () => {
      const w = world()
      const del = async (re: string, id: string) => {
        if (w.fake) w.fake.replies.set(re, w.fake.replies.get(re)!.map((r) => (r.id === id ? { ...r, deleted: true, labels: {}, text: "" } : r)))
        else await w.team.delete(id)
      }
      const p = await w.team.post("dev", { text: "Board", labels: { kind: "project", project: "board" } })
      await w.team.reply(p.id, "the update")
      const ms = await w.team.reply(p.id, { text: "Gone", labels: { kind: "milestone", milestone: "gone", order: "1" } })
      const later = await w.team.reply(p.id, "a later note")
      await del(p.id, later.id)
      await del(p.id, ms.id)
      await w.store.load()
      expect(w.store.projects()[0]!.update).toBe("the update")
      expect(w.store.milestones()).toEqual([])
    })

    test("a milestone made again after its reply was deleted is made afresh, not reported made (DEV-13974 review 1)", async () => {
      const w = world()
      const p = await w.team.post("dev", { text: "Board", labels: { kind: "project", project: "board" } })
      await w.store.load()
      const first = await w.store.postMilestone(p.id, "First", { kind: "milestone", milestone: "first", order: "1" }, "milestone-board-first")
      if (w.fake) w.fake.replies.set(p.id, w.fake.replies.get(p.id)!.map((r) => (r.id === first.id ? { ...r, deleted: true, labels: {}, text: "" } : r)))
      else await w.team.delete(first.id)
      const again = await w.store.postMilestone(p.id, "First", { kind: "milestone", milestone: "first", order: "1" }, "milestone-board-first")
      expect(again.id).not.toBe(first.id)
      expect(again.deleted).toBe(false)
      const fresh = w.fake ? w.store : Object.assign(new Store([DEV, HOME]), { team: w.team })
      if (!w.fake) await fresh.load()
      expect(inOrder(fresh.milestones(), "board").map((m) => m.name)).toEqual(["First"])
    })

    test("the log: a day's entries are read past one page", async () => {
      const w = world()
      for (let n = 0; n < 205; n++) await w.store.logEntry("log", "2026-12-15", `entry ${n}`, { entry: "note" })
      const all = (await w.store.logEntries("log", "2026-12-15"))!
      expect(all.length).toBe(205)
      expect(all.at(0)!.text).toBe("entry 0")
      expect(all.at(-1)!.text).toBe("entry 204")
    })
  })

// ---- what only one of them can show

test("a load has every team's issues, and the projects by name with their latest reply and settings", async () => {
  const w = boards["the board's own code"]!()
  const p = await w.team.post("dev", { text: "Zebra\nStripes", labels: { kind: "project", project: "zebra", prs: "on" } })
  await w.team.post("home", { text: "Aardvark", labels: { kind: "project", project: "aardvark" } })
  await w.team.reply(p.id, "started")
  await w.team.reply(p.id, "halfway")
  const a = (await w.team.tasks.create("dev", { text: "a", labels: { project: "zebra" } })).task.id
  const b = (await w.team.tasks.create("home", "b")).task.id
  await w.team.tasks.create("elsewhere", "not a team's")
  await w.store.load()
  expect(w.store.issues().map((i) => i.key)).toEqual([`DEV-${a}`, `HOME-${b}`])
  expect(w.store.projects().map((x) => [x.name, x.about, x.update])).toEqual([["Aardvark", "", null], ["Zebra", "Stripes", "halfway"]])
  expect(w.store.projectLabel("zebra", "prs")).toBe("on")

  // Then the feed keeps it: an issue, a project's update, a reply in an open thread.
  await until(() => w.store.feed === "live")
  const c = (await w.team.tasks.create("dev", "c")).task.id
  await w.team.reply(p.id, "done")
  await until(() => w.store.issues().some((i) => i.id === c) && w.store.projects()[1]!.update === "done")
  await w.store.thread(a)
  await w.team.reply(a, "hello")
  await until(() => w.store.replies(a)!.length === 1)
  await w.team.tasks.cancel(c, "not needed")
  await until(() => w.store.issues().find((i) => i.id === c)!.status === "canceled")
  expect(w.store.readError).toBeNull()
})

test("a load reads every page of a team's tasks", async () => {
  const w = boards["the board's own code"]!()
  for (let k = 0; k < 3; k++) await w.team.tasks.createMany("dev", Array.from({ length: 70 }, (_, n) => ({ text: `${k}-${n}` })))
  await w.store.load()
  expect(w.store.issues()).toHaveLength(210)
})

test("a feed that stops for good is the store's error", async () => {
  const store = new FakeStore()
  store.board.events = async function* () {
    throw new Error("the board said no")
  }
  await store.load()
  await until(() => store.readError !== null)
  expect(store.readError).toBe("the board's feed stopped: the board said no")
})

test("a project's setting is found by its slug: none for no project, an unknown or deleted one, or an issue in it", () => {
  const store = new FakeStore([project("1", "screen", { push: "true" }), project("2", "gone", { push: "true" }, { deleted: true }), task("3", { project: "lab", push: "true" })])
  expect(store.projectLabel("screen", "push")).toBe("true")
  expect(store.projectLabel("screen", "test")).toBeNull()
  for (const slug of [null, "gone", "lab", "nowhere"]) expect(store.projectLabel(slug, "push")).toBeNull()
})

test("replies written at the same moment keep their IDs' order, as numbers; deleted ones aren't shown", () => {
  const store = new FakeStore([task("1"), message("10", "1", "ten"), message("9", "1", "nine"), message("8", "1", "eight", {}, { deleted: true }), message("11", "1", "before", {}, { createdAt: "2026-12-14T09:00:00.000Z" })])
  expect(store.replies("1")!.map((r) => r.text)).toEqual(["before", "nine", "ten"])
})

test("dependents leaves out finished tasks, and is oldest first by number", () => {
  const on = (id: string, state?: "completed" | "canceled") => task(id, {}, { task: { needs: ["1"], ...(state ? { state } : {}) } })
  const store = new FakeStore([on("10"), on("9"), on("8", "completed"), on("7", "canceled"), task("1")])
  expect(store.dependents("1")).toEqual(["9", "10"])
})

test("an older view of a message never replaces a newer one", () => {
  const store = new FakeStore([task("1", { status: "progress" })])
  const was = store.root("1")
  store.relabel("1", { status: "review" })
  store["take"](was) // a slow answer, after the feed's
  expect(store.issue("1").status).toBe("review")
})

test("the fake refuses the writes it's told to, records the ones it took, and no others", async () => {
  const store = new FakeStore([task("1")])
  store.board.refuse("create", "forbidden")
  await expect(store.createIssue(DEV, "x", {})).rejects.toThrow("couldn't create the issue: forbidden")
  store.board.refuse("create", null)
  await store.createIssue(DEV, "y", {}, { key: "k" })
  await store.reply("1", "hi", { author: "claude" }, "r")
  expect(store.created).toEqual([{ id: "1000", text: "y", labels: { status: "todo" }, needs: [], key: "k" }])
  expect(store.posted).toEqual([{ id: "1", text: "hi", labels: { author: "claude" }, key: "r" }])
})
