// Sub-issues flat across the board (DEV-17928): zi switches a board view between nested (folds, the
// default) and flat (every sub-issue a card in its own column), the parent's chip on each, the
// selected tree standing out, the parent's summary, P following one parent, and the choice kept per
// board view across restarts.
import {
  expect,
  test,
} from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { act } from "react"
import { testRender } from "@opentui/react/test-utils"
import { App } from "../../src/ui/app"
import { FilterRow } from "../../src/ui/overlays/filter"
import { ViewPrefs } from "../../src/ui/view-prefs"
import type {
  Filter,
  TaskState,
} from "../../src/model"
import {
  AT,
  type Labels,
} from "../fakes"
import {
  config,
  filled,
  old,
  typed,
} from "./screen"

// DEV-10 "The lead & keeper" has four sub-issues across the columns, one stuck and one in review;
// DEV-12 has one of its own, DEV-15. DEV-2..6 are the screen's usual issues, in no tree.
function family(extra: Record<string, Labels> = {}) {
  const made = filled()
  const add = (id: string, text: string, labels: Labels, state: TaskState = "ready") => made.store.put(old(id, text, { ...labels, ...extra[id] }, { task: { state } }))
  add("10", "The lead & keeper: one layer above the agents", { project: "screen", status: "progress" })
  add("11", "Read the board snapshot", { parent: "10", status: "done" }, "completed")
  add("12", "Morning brief", { parent: "10", status: "progress", agent: "claude" })
  add("13", "Suggestions accepted with y", { parent: "10", status: "review", review: "agent" })
  add("14", "Talk it through", { parent: "10", status: "progress", agent: "claude", stuck: "stopped", "stuck.at": AT })
  add("15", "Brief on Home", { parent: "12", status: "todo" })
  return made
}

/** The App over `made` after `keys`, with `views` keeping nested or flat (in memory unless given). */
async function frame(width: number, height: number, keys: string[], made = family(), views = new ViewPrefs(null)) {
  const { store, watcher, actions } = made
  const s = await testRender(<App store={store} watcher={watcher} actions={actions} config={config} views={views} />, { width, height })
  for (const k of keys) {
    await act(async () => {
      if (k === "return") s.mockInput.pressEnter()
      else if (k === "escape") {
        s.mockInput.pressEscape()
        await new Promise((r) => setTimeout(r, 50))
      } else s.mockInput.pressKey(k)
    })
    await s.renderOnce()
  }
  await s.renderOnce()
  const out = s.captureCharFrame()
  s.renderer.destroy()
  return out
}

// On the board DEV-2 is selected first. Flat, the columns are Todo (DEV-2, DEV-15), In Progress
// (DEV-3, DEV-10, DEV-12, DEV-14), In Review (DEV-4, DEV-13) and Done (DEV-11, DEV-5).
const FLAT = ["b", "z", "i"]
const ON_PARENT = [...FLAT, "l", "j"] // DEV-10
const ON_DONE_KID = [...FLAT, "l", "l", "l"] // DEV-11
const line = (f: string, has: string) => f.split("\n").find((l) => l.includes(has)) ?? ""
/** Whether the card with `key` is the selected one (its key after the selection's bar, and a nested
 *  sub-issue's status icon). */
const selectedBar = (f: string, key: string) => new RegExp(`▌(?:\\S )?${key}\\b`).test(f)

test("nested is the default: a parent is one folded card, and nothing says flat", async () => {
  const f = await frame(140, 30, ["b"])
  expect(f).toMatch(/▸ The lead & keeper/)
  for (const k of ["DEV-11", "DEV-12", "DEV-13", "DEV-14", "DEV-15"]) expect(f).not.toContain(k)
  expect(f).not.toContain("flat")
  expect(f).not.toContain("↳")
})

test("zi shows every sub-issue as a card in its own status's column, its nearest parent named on it", async () => {
  const f = await frame(140, 30, FLAT)
  expect(line(f, "Board")).toContain("· flat")
  expect(f).toContain("sub-issues flat") // the note says what happened
  expect(f).toMatch(/Todo\s+2/)
  expect(f).toMatch(/In Progress\s+4/)
  expect(f).toMatch(/In Review\s+2/)
  expect(f).toMatch(/Done\s+2/)
  // Each in the column its own status puts it in, with its parent's short title.
  expect(f).toMatch(/DEV-11 ↳ lead & keeper/)
  expect(f).toMatch(/DEV-13 ◇ reviewer ↳ lead & keep…/)
  // A sub-issue's sub-issue names its nearest parent; that parent is a sub-issue too.
  expect(f).toMatch(/DEV-15 ↳ morning brief/)
  expect(f).toMatch(/DEV-12 0\/1 ↳ lead & keeper/)
  // No folds in flat: no ▸ on a parent, and no status icon before a sub-issue's key.
  expect(f).not.toContain("▸ The lead")
  expect(f).not.toMatch(/[◐◑✓○] DEV-1[1-5]/)
  // A card in no tree has no chip.
  expect(f).not.toMatch(/DEV-[2-5]\s+↳/)
})

test("flat, the parent stays one card and sums its sub-issues up; they don't repeat it", async () => {
  const wide = await frame(200, 30, FLAT)
  expect(wide).toMatch(/DEV-10 1\/4 · 1 in review · 1 stuck/)
  // The stuck one says so itself: the parent doesn't cover it with ● you.
  expect(wide).toMatch(/DEV-14 ⚠ no hand-off/)
  expect(wide.match(/in review/g)?.length).toBe(1)
  // Narrower, its short form; nested, the count alone and ● you for the stuck one under it.
  expect(await frame(140, 30, FLAT)).toMatch(/DEV-10 1\/4 ◑1 ⚠1/)
  expect(await frame(200, 30, ["b"])).toMatch(/DEV-10 ● you/)
})

test("flat, selecting a parent marks its whole tree in every column with │, and nothing else", async () => {
  const f = await frame(140, 30, ON_PARENT)
  expect(selectedBar(f, "DEV-10")).toBe(true)
  for (const k of ["DEV-11", "DEV-12", "DEV-13", "DEV-14", "DEV-15"]) expect(line(f, `${k} `)).toMatch(new RegExp(`│${k} `))
  for (const k of ["DEV-2", "DEV-3", "DEV-4", "DEV-5"]) expect(f).not.toMatch(new RegExp(`[│▌]${k} `))
  // A sub-issue's sub-issue selected marks the tree from the top parent down, not only its siblings.
  const deep = await frame(140, 30, [...FLAT, "j"]) // DEV-15
  expect(selectedBar(deep, "DEV-15")).toBe(true)
  for (const k of ["DEV-10", "DEV-11", "DEV-13"]) expect(line(deep, `${k} `)).toContain(`│${k} `)
  // A card in no tree marks nothing.
  expect(await frame(140, 30, FLAT)).not.toContain("│DEV")
})

test("nested, nothing is marked: the tree is under its parent already", async () => {
  expect(await frame(140, 30, ["b", "l", "j", "z", "o"])).not.toContain("│DEV")
})

test("at 80×24 a flat card drops the chip before its title, key or mark", async () => {
  const f = await frame(80, 24, ON_PARENT)
  expect(f).toContain("Talk it through")
  expect(line(f, "DEV-14")).toMatch(/DEV-14 ⚠ idle\s*$/) // the mark's short form, no chip
  expect(f).toMatch(/│DEV-13 ◇ reviewer\s+DEV-5/)
  expect(f).toContain("│DEV-12 0/1")
  expect(f).toContain("│DEV-11 ↳ lead &…") // a card with room left still names it, cut
})

test("at 60 columns, the one list: a chip only where the title leaves room for it", async () => {
  const f = await frame(60, 24, [...FLAT, "j"]) // DEV-15: j walks the list
  expect(f).toContain("▌DEV-15 Brief on Home ↳ morning brief")
  expect(line(f, "DEV-14")).toMatch(/│DEV-14 Talk it through ↳ lead & keeper\s+⚠ no hand-off/)
  expect(line(f, "DEV-10")).toMatch(/│DEV-10 The lead & keeper: one layer a…\s+1\/4 ◑1 ⚠1/) // its title is cut: no room for a chip
  expect(line(f, "DEV-2 ")).not.toContain("│")
})

test("flat, h and l land on the selected tree's nearest card in the next column", async () => {
  const done = await frame(140, 30, ON_DONE_KID)
  expect(selectedBar(done, "DEV-11")).toBe(true)
  // In Review's first card is DEV-4, in no tree; DEV-13 is the tree's.
  const left = await frame(140, 30, [...ON_DONE_KID, "h"])
  expect(selectedBar(left, "DEV-13")).toBe(true)
  const again = await frame(140, 30, [...ON_DONE_KID, "h", "h"])
  expect(selectedBar(again, "DEV-10")).toBe(true)
  // From a card in no tree, the same row as before.
  expect(selectedBar(await frame(140, 30, [...FLAT, "l"]), "DEV-3")).toBe(true)
})

test("switching modes keeps the selection: a parent, and a sub-issue whose parent opens to show it", async () => {
  const parent = await frame(140, 30, [...ON_PARENT, "z", "i"])
  expect(line(parent, "Board")).not.toContain("flat")
  expect(selectedBar(parent, "DEV-10")).toBe(true)
  const kid = await frame(140, 30, [...ON_DONE_KID, "h", "z", "i"]) // DEV-13, then nested
  expect(kid).toMatch(/▾ The lead & keeper/)
  expect(selectedBar(kid, "DEV-13")).toBe(true)
  expect(kid).toMatch(/◑ DEV-13/) // under its parent, its status beside its key
  // And back to flat, the parent first.
  const back = await frame(140, 30, [...ON_PARENT, "z", "i", "z", "i"])
  expect(selectedBar(back, "DEV-10")).toBe(true)
})

test("flat, the fold keys say there's nothing to fold", async () => {
  expect(await frame(140, 30, [...ON_PARENT, "z", "o"])).toContain("Sub-issues are flat here")
})

test("P follows the selected tree's top parent across the board, and again shows all", async () => {
  const f = await frame(140, 30, [...FLAT, "j", "P"]) // on DEV-15, under DEV-12 under DEV-10
  expect(f).toContain("following DEV-10")
  expect(line(f, "team all")).toContain("parent DEV-10 The lead & keepe…")
  for (const k of ["DEV-10", "DEV-11", "DEV-12", "DEV-13", "DEV-14", "DEV-15"]) expect(f).toContain(k)
  for (const k of ["DEV-2 ", "DEV-3 ", "DEV-4 ", "DEV-5 "]) expect(f).not.toContain(k)
  const off = await frame(140, 30, [...FLAT, "j", "P", "P"])
  expect(off).toContain("DEV-2 ")
  expect(line(off, "team all")).toContain("parent all")
  // On an issue in no tree there's nothing to follow.
  expect(await frame(140, 30, [...FLAT, "P"])).toContain("DEV-2 has no sub-issues and no parent")
})

test("nested, P shows the parent alone, its sub-issues under its fold", async () => {
  const f = await frame(140, 30, ["b", "l", "j", "P"])
  expect(f).toMatch(/▸ The lead & keeper/)
  expect(f).not.toContain("DEV-3 ")
})

test("f's parent field lists the parents and narrows the board to one", async () => {
  const f = await frame(140, 30, [...FLAT, "f", "l", "l", "l", "l", "j", "j"]) // DEV-10, then DEV-12
  expect(f).toContain("Show which parent?")
  expect(f).toContain("DEV-10 The lead & keeper")
  expect(line(f, "team all")).toContain("parent DEV-12 Morning brief")
  expect(f).toContain("DEV-15")
  expect(f).not.toContain("DEV-13 ")
})

test("the choice is kept for the board view across a restart", async () => {
  const views = join(mkdtempSync(join(tmpdir(), "flat-")), "views.json")
  await frame(140, 30, FLAT, family(), new ViewPrefs(views))
  const after = await frame(140, 30, ["b"], family(), new ViewPrefs(views))
  expect(line(after, "Board")).toContain("· flat")
  expect(after).toContain("DEV-13")
  // Back to nested is kept too.
  await frame(140, 30, ["b", "z", "i"], family(), new ViewPrefs(views))
  expect(await frame(140, 30, ["b"], family(), new ViewPrefs(views))).not.toContain("DEV-13")
})

test("zi keeps the selection before any move, though each mode's first card differs", async () => {
  // f follows DEV-10 without moving: nested, its one card is selected; flat, DEV-15 would be first.
  const follow = ["b", "f", "l", "l", "l", "l", "j", "return"]
  expect(selectedBar(await frame(140, 30, follow), "DEV-10")).toBe(true)
  expect(selectedBar(await frame(140, 30, [...follow, "z", "i"]), "DEV-10")).toBe(true)
  // And flat to nested: the first card flat is DEV-2, which stays.
  expect(selectedBar(await frame(140, 30, [...FLAT, "z", "i"]), "DEV-2")).toBe(true)
})

test("the filter row says which parent is followed at 80×24 and at 60 columns, cut with …", async () => {
  const at80 = await frame(80, 24, [...ON_PARENT, "P"])
  expect(line(at80, "team all")).toMatch(/parent DEV-10 The lead & keepe…\s*$/)
  const at60 = await frame(60, 24, ["b", "j", "j", "P"]) // the list: DEV-2, DEV-3, DEV-10
  expect(at60).toContain("following DEV-10")
  expect(line(at60, "team all")).toMatch(/parent DEV-10 The lead & keepe…\s*$/)
  // Nothing set: the fields that don't fit go from the end, whole.
  expect(line(await frame(60, 24, ["b"]), "team all")).toMatch(/team all · project all · repo all · milestone all\s*$/)
  // Picking it with f, the field shows whatever else goes.
  expect(line(await frame(60, 24, ["b", "f", "l", "l", "l", "l"]), "team all")).toContain("parent all")
})

// DEV-51 (screen) sits under DEV-50 (lab); DEV-52 (screen) under DEV-51.
function acrossProjects(kid = true) {
  const made = filled()
  made.store.put(old("50", "Lab epic", { project: "lab", status: "progress" }))
  made.store.put(old("51", "Screen part", { parent: "50", project: "screen", status: "progress" }))
  if (kid) made.store.put(old("52", "Its step", { parent: "51", project: "screen", status: "todo" }))
  return made
}

test("on a project's board P follows the highest parent of that project, or says there's none", async () => {
  const board = ["j", "j", "return"] // Home: DEV-3, DEV-4, then the screen project's row
  const onKid = [...board, "z", "i", "l", "j"] // flat, In Progress: DEV-3, then DEV-51
  const f = await frame(140, 30, [...onKid, "P"], acrossProjects())
  expect(f).toContain("following DEV-51")
  expect(line(f, "team all")).toContain("parent DEV-51 Screen part")
  expect(f).not.toContain("DEV-2 ")
  // With nothing of its own under it, there's nothing of this board's to follow: said, and nothing set.
  const alone = await frame(140, 30, [...onKid, "P"], acrossProjects(false))
  expect(alone).toContain("DEV-51's parent is in another project: nothing to follow on this board")
  expect(line(alone, "team all")).toContain("parent all")
  // On all issues, the top parent whatever its project.
  expect(await frame(140, 30, ["b", "z", "i", "l", "j", "j", "P"], acrossProjects())).toContain("following DEV-50")
})

test("c while following a parent makes an issue of its own and lets go of the parent, so it shows", async () => {
  // Nested: typed's App keeps its views in the tests' shared file, which zi would write.
  const f = await typed(140, 30, ["b", "l", "j", "P", "c", { type: "Loose end" }, "return", "settle"], family())
  expect(f).toContain("has no parent, so the board follows none now")
  expect(line(f, "team all")).toContain("parent all")
  expect(f).toMatch(/▌Loose end/)
})

// DEV-60 (screen) > DEV-61 > DEV-62, labelled as C makes them: only the top has a project.
function deepInProject() {
  const made = filled()
  made.store.put(old("60", "Deep epic", { project: "screen", status: "progress" }))
  made.store.put(old("61", "Middle part", { parent: "60", status: "progress" }))
  made.store.put(old("62", "Bottom step", { parent: "61", status: "todo" }))
  return made
}

test("on a project's board, flat shows a sub-issue's sub-issue, whose project is its top parent's", async () => {
  const board = ["j", "j", "return"] // Home: DEV-3, DEV-4, then the screen project's row
  const f = await frame(140, 30, [...board, "z", "i"], deepInProject())
  expect(f).toMatch(/Todo\s+2/) // DEV-2 and DEV-62
  expect(f).toContain("DEV-62 ↳ middle part")
  // And P from the bottom follows the whole tree on this board.
  const followed = await frame(140, 30, [...board, "z", "i", "j", "P"], deepInProject())
  expect(followed).toContain("following DEV-60")
  for (const k of ["DEV-60", "DEV-61", "DEV-62"]) expect(followed).toContain(k)
  expect(followed).not.toContain("DEV-2 ")
})

/** The filter row alone, `filter` set and each field's value named as `names` says. */
async function row(width: number, filter: Partial<Filter>, query = "") {
  const names: Record<string, string> = { team: "Dev", project: "Board screen", repo: "board-screen", milestone: "Work laptop", parent: "DEV-10 The lead & keeper: one layer above the agents" }
  const set = { team: null, project: null, repo: null, query, ...filter } as Filter
  const s = await testRender(
    <FilterRow canceled={0} elsewhere={0} filter={set} focus={null} found={3} names={(f) => (set[f] ? names[f]! : "all")} searching={false} tab="board" width={width} />,
    { width, height: 1 },
  )
  await s.renderOnce()
  const out = s.captureCharFrame().split("\n")[0]!.trimEnd()
  s.renderer.destroy()
  return out
}

test("the filter row fits with several fields set, the parent always keeping its key", async () => {
  const four = { team: "DEV", project: "screen", repo: "board-screen", parent: "10" }
  const at60 = await row(60, four)
  expect(Bun.stringWidth(at60)).toBeLessThanOrEqual(60)
  expect(at60).toMatch(/parent DEV-10[^\s]*…$/)
  const five = { ...four, milestone: "screen/laptop" }
  const at80 = await row(80, five)
  expect(Bun.stringWidth(at80)).toBeLessThanOrEqual(80)
  expect(at80).toMatch(/parent DEV-10[^ ]*…$/)
  // Every field set at 60: the first ones fold into a count, the parent stays.
  const tight = await row(60, five)
  expect(Bun.stringWidth(tight)).toBeLessThanOrEqual(60)
  expect(tight).toMatch(/^\+\d set · .*parent DEV-10[^ ]*…$/)
  // A long search is cut before the parent loses its number.
  const searching = await row(80, five, "a long search for something in the titles")
  expect(searching).toContain("parent DEV-10")
  expect(searching).toMatch(/3 found$/)
})
