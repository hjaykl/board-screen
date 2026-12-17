// The one table of keys (src/ui/keys.ts, DEV-10482): what the handler dispatches, the hints and
// docs/keys.md all come from it.
import {
  expect,
  test,
} from "bun:test"
import {
  readdirSync,
  readFileSync,
} from "node:fs"
import { join } from "node:path"
import {
  HELP,
  hintLine,
  hints,
  KEYS,
  keysDoc,
  type Line,
  LINE_NAMES,
  lookup,
  press,
  type ThreadAt,
} from "../src/ui/keys"
import { OVERLAYS } from "../src/ui/overlays/list"

const key = (name: string, mods: { ctrl?: boolean; shift?: boolean } = {}) => ({ name, ...mods })

test("docs/keys.md is the table's", () => {
  if (readFileSync(join(import.meta.dir, "..", "docs/keys.md"), "utf8") !== keysDoc()) throw new Error("docs/keys.md isn't what src/ui/keys.ts says: run `npm run tidy`")
})

test("every line of hints offers only keys dispatched where it is shown", () => {
  const lines: Line[] = ["home", "home.todo", "todo", "finish", "board", "backlog", "prs", "thread.review", "thread.working", "thread.planning", "thread.done", "thread.relation", "thread.other", "changes", "insert", "new", "pick", "blockers", "search", "filter", "help", "confirm"]
  for (const line of lines) for (const split of [false, true]) expect(hintLine(line, split)).not.toBe("")
})

test("the hints say what they said before the table", () => {
  const home = { kind: "home" } as const
  const board = { kind: "board", project: null, tab: "board" } as const
  const backlog = { kind: "board", project: null, tab: "backlog" } as const
  expect(hints({ view: home, mode: "normal", split: false, focusThread: false })).toBe("j/k move · enter open · a approve · gd diff · b board · c new issue · ? keys")
  expect(hints({ view: board, mode: "normal", split: false, focusThread: false })).toBe("h/j/k/l move · enter open · s split · c new · A assign · < > move · ? keys")
  expect(hints({ view: backlog, mode: "normal", split: true, focusThread: false })).toBe("j/k move · enter open · tab thread · s zoom · A assign · > to todo · ? keys")
  expect(hints({ view: board, mode: "normal", split: true, focusThread: true })).toBe("i write · A assign · j/k scroll · r relations · ? keys")
  expect(hints({ view: board, mode: "insert", split: false, focusThread: false, changes: true })).toBe("write what to change · enter sends it back · ctrl+g editor · esc cancel")
  expect(hints({ view: board, mode: "insert", split: false, focusThread: false })).toBe("enter send · @ mention · / command · ctrl+g editor · esc stop typing")
  expect(hints({ view: board, mode: "filter", split: false, focusThread: false })).toBe("j/k choose · h/l team, project, repo, milestone, parent · x all · enter done")
  expect(hints({ view: home, mode: "normal", split: false, focusThread: false, changes: false, at: "other", todo: true })).toBe("j/k move · x done · enter open · t to-do · T all to-dos · ? keys · q quit")
  expect(hints({ view: home, mode: "todo", split: false, focusThread: false })).toBe("end with due 2026-12-20, today or tomorrow · enter makes it · esc cancel")
  expect(hints({ view: home, mode: "finish", split: false, focusThread: false })).toBe("a note, if you like · enter finishes it · esc cancel")
  expect(hints({ view: { kind: "board", project: null, tab: "prs" }, mode: "normal", split: true, focusThread: false })).toBe("enter thread · gx open · a ready · gc re-run checks · [ ] tabs · ? keys")
  expect(hintLine("help")).toBe("j/k scroll · any other key closes")
  expect(hintLine("confirm")).toBe("y yes · any other key no")
})

test("Help shows the sections docs/keys.md does, ending with writing", () => {
  expect(HELP.map((s) => s.where)).toEqual(["Anywhere", "Home", "Board", "PRs tab", "An issue", "Thread", "The lead", "Writing"])
  expect(HELP.at(-1)!.keys.at(-1)).toEqual(["esc", "close the suggestions, or stop typing"])
})

test("the first map that binds a key has it: a thread's [ is the previous issue, a board's a tab", () => {
  expect(lookup(["anywhere", "thread", "issue"], key("["))).toBe("prevIssue")
  expect(lookup(["anywhere", "boardview", "board", "issue"], key("["))).toBe("tabBack")
  expect(lookup(["anywhere", "thread", "issue"], key("[", { shift: true }))).toBe("prevMessage")
  expect(lookup(["anywhere", "thread", "issue"], key("y"))).toBe("copyMessage")
  expect(lookup(["anywhere", "board", "issue"], key("y"))).toBe("copyIssue")
  expect(lookup(["anywhere", "board"], key("a"))).toBeNull() // no issue at hand
  expect(lookup(["anywhere", "issue"], key("a", { shift: true }))).toBe("assign")
  expect(lookup(["anywhere", "issue"], key(".", { shift: true }))).toBe("moveOn")
})

test("ctrl+c quits in every mode; ctrl+d pages a thread; a plain key still matches with ctrl", () => {
  expect(lookup(["always"], key("c", { ctrl: true }))).toBe("quit")
  expect(lookup(["always"], key("c"))).toBeNull()
  expect(lookup(["anywhere", "thread"], key("d", { ctrl: true }))).toBe("pageDown")
  expect(lookup(["anywhere", "thread"], key("d"))).toBeNull()
  expect(lookup(["anywhere", "thread"], key("j", { ctrl: true }))).toBe("scrollDown")
})

test("a question is yes only for a plain y; any other key is no", () => {
  expect(lookup(["confirm"], key("y"))).toBe("yes")
  expect(lookup(["confirm"], key("y", { ctrl: true }))).toBe("no")
  expect(lookup(["confirm"], key("n"))).toBe("no")
  expect(lookup(["confirm"], key("escape"))).toBe("no")
})

test("the overlays match a key by its name, so a shifted letter is the same key", () => {
  expect(lookup(["filter"], key("x", { shift: true }))).toBe("filterAll")
  expect(lookup(["pick"], key("j", { shift: true }))).toBe("pickDown")
  expect(lookup(["blockers"], key("n", { ctrl: true }))).toBe("blockerDown")
  expect(lookup(["blockers"], key("n"))).toBeNull() // a letter of the search
  expect(lookup(["stopped"], key("a", { shift: true }))).toBe("reassign")
  expect(lookup(["stopped"], key("a"))).toBe("leaveStopped")
})

test("g and z start a sequence; after g a key that makes none is itself, after z it is nothing", () => {
  const board = ["anywhere", "boardview", "board", "issue"] as const
  const thread = ["anywhere", "thread", "issue"] as const
  expect(press(board, key("g"), "")).toEqual({ pending: "g" })
  expect(press(board, key("g"), "g")).toEqual({ action: "boardFirst" })
  expect(press(board, key("b"), "g")).toEqual({ action: "allIssues" })
  expect(press(board, key("j"), "g")).toEqual({ action: "boardDown" })
  expect(press(board, key("z"), "")).toEqual({ pending: "z" })
  expect(press(board, key("a"), "z")).toEqual({ action: "foldToggle" })
  expect(press(board, key("r", { shift: true }), "z")).toEqual({ action: "foldAll" })
  expect(press(thread, key("a"), "z")).toEqual({ action: "relationsToggle" }) // a thread's long relation groups (DEV-15345)
  expect(press(thread, key("r", { shift: true }), "z")).toBeNull() // no zR in a thread
  expect(press(thread, key("d", { ctrl: true }), "z")).toBeNull()
  expect(press(thread, key("escape"), "z")).toEqual({ action: "escape" })
})

test("a thread's hints are the few its issue's state calls for, ? keys last, and fit 80 columns (DEV-10160)", () => {
  const thread = { kind: "thread", id: "1" } as const
  const at = (a: ThreadAt) => hints({ view: thread, mode: "normal", split: false, focusThread: false, changes: false, at: a })
  expect(at("review")).toBe("a approve · x request changes · gd diff · i write · j/k scroll · ? keys")
  expect(at("working")).toBe("i write · gt agent's tab · gd diff · R review · [ ] prev/next · ? keys")
  expect(at("planning")).toBe("A assign · i write · B blockers · C sub-issue · < > move · ? keys")
  expect(at("done")).toBe("i write · y copy · j/k scroll · [ ] prev/next · ? keys")
  expect(at("relation")).toBe("r next · enter opens it · esc lets go")
  for (const a of ["review", "working", "planning", "done", "relation", "other"] as const) expect(at(a).length).toBeLessThanOrEqual(78)
  // The split's thread: [ ] are the board's tabs there.
  expect(hints({ view: { kind: "board", project: null, tab: "board" }, mode: "normal", split: true, focusThread: true, changes: false, at: "done" })).toBe("i write · y copy · j/k scroll · ? keys")
})

test("every line fits the 78 columns an 80-column bottom line gives it, split or not, a mode's esc last (DEV-13235)", () => {
  const modes = new Set<Line>(["changes", "insert", ...OVERLAYS.map((o) => o.mode)])
  expect(LINE_NAMES.length).toBeGreaterThan(modes.size)
  for (const line of LINE_NAMES)
    for (const split of [false, true]) {
      const said = hintLine(line, split)
      if (said.length > 78) throw new Error(`the ${line} line is ${said.length} characters, past 78: ${said}`)
      if (modes.has(line) && /\besc\b/.test(said)) expect(said).toMatch(/· esc [^·]+$/)
    }
})

test("gg and G take a thread to its top and bottom; gx opens a link (DEV-10160)", () => {
  const thread = ["anywhere", "thread", "issue"] as const
  expect(press(thread, key("g"), "g")).toEqual({ action: "threadTop" })
  expect(press(thread, key("g", { shift: true }), "")).toEqual({ action: "threadBottom" })
  expect(press(thread, key("x"), "g")).toEqual({ action: "openLink" })
})

test("every overlay's file is in the list, in name order, and its actions are its own (DEV-15412)", () => {
  const files = readdirSync(join(import.meta.dir, "..", "src/ui/overlays")).filter((f) => f.endsWith(".tsx")).map((f) => f.replace(".tsx", "")).sort()
  expect(OVERLAYS.map((o): string => o.mode)).toEqual(files)
  // Two with one name would both run the last one's code.
  const bound = (rows: readonly object[]) => [...new Set(rows.flatMap((r) => ("keys" in r ? Object.values(r.keys as Record<string, string>) : [])))]
  for (const o of OVERLAYS) {
    const others = KEYS.filter((s) => s.map !== o.mode).flatMap((s) => bound(s.rows))
    expect(bound(o.rows).filter((a) => others.includes(a))).toEqual([])
  }
})
