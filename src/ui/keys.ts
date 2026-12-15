// Every key of the screen, in one table (DEV-10482): where it applies, the key, what it does, its
// help text. The App's key handler dispatches from it, Help (overlays.tsx) and the bottom line's
// hints are drawn from it, and `npm run tidy` writes docs/keys.md from it (test/keys.test.ts checks
// that). They were three lists that had drifted apart; a key added here is in all of them.

import { SCREEN_COMMANDS } from "../field"
import type {
  Mode,
  View,
} from "./view"

/** A key as the terminal reports it. */
export type KeyEvent = { name: string; ctrl?: boolean; shift?: boolean }

/** A key map. A view has its own (`home`, `board`, `thread`), and so does each mode (`insert` and the
 *  overlays). `anywhere` is every view's; `boardview` a board's, whichever of the split's panes has
 *  the keys; `issue` an issue's keys wherever one is at hand (a card, a thread, a Needs-you row);
 *  `always` works in every mode. */
export type MapName = "always" | "anywhere" | "home" | "boardview" | "board" | "thread" | "issue" | Exclude<Mode, "normal">

/** A thread's line of hints, by what the issue is at (DEV-10160): every key of a thread was ~200
 *  characters, cut at every width, and the keys a review needs fell off the end. `review`: in Jacob's
 *  review; `working`: an agent has it; `planning`: Backlog or Todo with no agent; `done`; `relation`:
 *  r has highlighted a relation line; `other`: anything else. */
export type ThreadAt = "review" | "working" | "planning" | "done" | "relation" | "other"

/** A bottom line of hints: one per view, and one per mode. */
export type Line = "home" | "home.todo" | "board" | "backlog" | `thread.${ThreadAt}` | "changes" | Exclude<Mode, "normal" | "stopped">

type Row = {
  /** The key as Help and docs/keys.md show it. */
  label: string
  /** What it does, as Help and docs/keys.md say it. */
  does: string
  /** What the key handler dispatches: a key → an action. A key is its name (`j`, `return`, `escape`);
   *  in the view maps a shifted letter is its capital (`A`), and two keys are a sequence (`gg`, `zo`).
   *  `ctrl+d` and `shift+[` need the modifier; `*` is any other key. A row without keys is one the
   *  field or the terminal handles (enter sends, drag copies). */
  keys?: Record<string, string>
  /** The map its keys are in, when it isn't its section's. */
  on?: MapName
  /** Its name in a line of hints (`LINES`). */
  id?: string
  /** What it says in that line: short, the key first. Null leaves it out of that line. */
  hint?: string | ((c: { line: Line; split: boolean }) => string | null)
}
type Section = {
  map: MapName
  /** Its heading in Help and docs/keys.md; without one it is shown only in its own line of hints. */
  title?: string
  /** `name`: a key is its name as the terminal gives it, so shift+j is still `j` (the overlays have
   *  always matched that way). Otherwise a shifted letter is its capital. */
  by?: "name"
  /** A plain key doesn't match with ctrl held: ctrl+y isn't a yes. */
  ctrlExact?: boolean
  rows: readonly Row[]
}

/** The table. Its order is what Help and docs/keys.md show, not name order: a new key goes beside what
 *  it belongs with. */
export const KEYS = [
  {
    map: "anywhere",
    title: "Anywhere",
    rows: [
      { id: "board", label: "b", does: "the board: all issues", hint: "b board", keys: { b: "allIssues", gb: "allIssues" } },
      { label: "gh", does: "Home", keys: { gh: "home" } },
      { id: "search", label: "/", does: "search issues (esc drops the search)", hint: "/ search", keys: { "/": "search" } },
      { id: "help", label: "?", does: "these keys", hint: "? keys", keys: { "?": "help" } },
      { id: "back", label: "esc", does: "back", hint: ({ line }) => (line === "thread.relation" ? "esc lets go" : "esc back"), keys: { escape: "escape" } },
      { id: "quit", label: "q", does: "back, or quit at Home", hint: "q quit", keys: { q: "q" } },
      { label: "ctrl+c", does: "quit", on: "always", keys: { "ctrl+c": "quit" } },
      { label: "gr", does: "restart the runner", keys: { gr: "restartRunner" } },
      { label: "n", does: "write in today's log: a note, a meeting, a decision (the project on screen goes with it)", keys: { n: "log" } },
      { id: "todo.new", label: "t", does: "a to-do for you (in a thread, it says it came from that issue)", hint: "t to-do", keys: { t: "newTodo" } },
      { label: "drag", does: "copy the text you drag over" },
    ],
  },
  {
    map: "home",
    title: "Home",
    rows: [
      { id: "home.move", label: "j k", does: "move", hint: "j/k move", keys: { j: "homeDown", down: "homeDown", k: "homeUp", up: "homeUp" } },
      { label: "gg G", does: "first, last row", keys: { gg: "homeFirst", G: "homeLast" } },
      { id: "home.open", label: "enter", does: "open the issue or project (on a to-do, the issue it waits for or came from; on a question about Linear, its yes/no)", hint: "enter open", keys: { return: "homeOpen" } },
      { id: "home.new", label: "c", does: "new issue", hint: "c new issue", keys: { c: "newIssue" } },
      { id: "todo.done", label: "x", does: "on a to-do: finish it, with a note if you like (an issue waiting on it is told)", hint: "x done", keys: { x: "finishTodo" } },
      { id: "todo.all", label: "T", does: "all your to-dos, or only the first 5", hint: "T all to-dos", keys: { T: "allTodos" } },
      { label: "u", does: "on a project: the keeper writes its update now (it's posted in the project's thread)", keys: { u: "keeper" } },
      { label: "a A B gd …", does: "on a Needs-you row: every key of an issue, below" },
    ],
  },
  {
    map: "board",
    title: "Board",
    rows: [
      {
        id: "board.move",
        label: "h j k l",
        does: "move",
        hint: ({ line }) => (line === "backlog" ? "j/k move" : "h/j/k/l move"),
        keys: { h: "boardLeft", left: "boardLeft", l: "boardRight", right: "boardRight", j: "boardDown", down: "boardDown", k: "boardUp", up: "boardUp" },
      },
      { label: "gg G", does: "first, last card of the column", keys: { gg: "boardFirst", G: "boardLast" } },
      { id: "board.open", label: "enter", does: "open the thread", hint: "enter open", keys: { return: "boardOpen" } },
      { id: "tabs", label: "[ ]", does: "switch tabs: Board, Backlog", hint: "[ ] tabs", keys: { "[": "tabBack", "]": "tabOn" } },
      { id: "filter", label: "f", does: "filter by team, project, repo, milestone", hint: "f filter", keys: { f: "filter" } },
      { id: "split", label: "s", does: "the stacked split: board above, thread below", on: "boardview", hint: ({ split }) => (split ? "s zoom" : "s split"), keys: { s: "split" } },
      { id: "panes", label: "tab", does: "switch between the split's panes", on: "boardview", hint: ({ split }) => (split ? "tab thread" : null), keys: { tab: "panes" } },
      { id: "board.new", label: "c", does: "new issue (in the Backlog tab, a backlog issue)", hint: ({ split }) => (split ? null : "c new"), keys: { c: "newIssue" } },
      { label: "I", does: "import a Linear issue from its key or link, into Backlog, and open its thread (one imported already opens)", keys: { I: "importLinear" } },
      { id: "fold", label: "zo zc za", does: "open, close, toggle a parent's sub-issues", hint: "za fold", keys: { zo: "foldOpen", zc: "foldClose", za: "foldToggle" } },
      { label: "zR zM", does: "open all, close all", keys: { zR: "foldAll", zM: "foldNone" } },
      { label: "u", does: "in a project's view: the keeper writes its update now", keys: { u: "keeper" } },
    ],
  },
  {
    map: "issue",
    title: "An issue",
    rows: [
      { label: "y", does: "copy its key and title (in a thread: a message)", keys: { y: "copyIssue" } },
      { id: "assign", label: "A", does: "assign an agent (it starts in Todo, once nothing blocks it)", hint: "A assign", keys: { A: "assign" } },
      { id: "review", label: "R", does: "ask the reviewer (In Progress or In Review, with commits)", hint: "R review", keys: { R: "review" } },
      { id: "blockers", label: "B", does: "what it waits on", hint: "B blockers", keys: { B: "blockers" } },
      { id: "milestone", label: "M", does: "its milestone: one of its project's goals, or none (the runner starts the current one's issues first)", hint: "M milestone", keys: { M: "milestone" } },
      { id: "sub", label: "C", does: "new sub-issue", hint: "C sub-issue", keys: { C: "subIssue" } },
      {
        id: "move",
        label: "< >",
        does: "move a column (never out of Done)",
        hint: ({ line }) => (line === "backlog" ? "> to todo" : "< > move"),
        keys: { "<": "moveBack", "shift+,": "moveBack", ">": "moveOn", "shift+.": "moveOn" },
      },
      { id: "approve", label: "a", does: "approve a review (merges)", hint: "a approve", keys: { a: "approve" } },
      { id: "diff", label: "gd", does: "its diff in Hunk", hint: "gd diff", keys: { gd: "diff" } },
      { id: "tab", label: "gt", does: "its agent's tab", hint: "gt agent's tab", keys: { gt: "agentTab" } },
    ],
  },
  {
    map: "thread",
    title: "Thread",
    rows: [
      { id: "write", label: "i", does: "write (in your review: a question, it stays there)", hint: "i write", keys: { i: "write" } },
      { id: "changes", label: "x", does: "request changes (back to In Progress)", hint: "x request changes", keys: { x: "requestChanges" } },
      { id: "scroll", label: "j k", does: "scroll", hint: "j/k scroll", keys: { j: "scrollDown", down: "scrollDown", k: "scrollUp", up: "scrollUp" } },
      { label: "ctrl+d/u", does: "scroll half a page down, up", keys: { "ctrl+d": "pageDown", "ctrl+u": "pageUp" } },
      { label: "gg G", does: "the top, the bottom", keys: { gg: "threadTop", G: "threadBottom" } },
      // [ ] are the board's tabs in the split, so the split's thread doesn't offer them.
      { id: "step", label: "[ ]", does: "previous, next issue", hint: ({ split }) => (split ? null : "[ ] prev/next"), keys: { "[": "prevIssue", "]": "nextIssue" } },
      { id: "messages", label: "{ }", does: "focus the previous, next message", hint: "{ } messages", keys: { "{": "prevMessage", "shift+[": "prevMessage", "}": "nextMessage", "shift+]": "nextMessage" } },
      { id: "copy", label: "y", does: "copy the focused message (else the newest)", hint: "y copy", keys: { y: "copyMessage" } },
      { id: "relations", label: "r", does: "walk its Part of, Sub-issues, Blocked by and Blocks lines", hint: ({ line }) => (line === "thread.relation" ? "r next" : "r relations"), keys: { r: "relation" } },
      { id: "thread.enter", label: "enter", does: "open the highlighted line's issue, or unfold the focused event; else write", hint: ({ line }) => (line === "thread.relation" ? "enter opens it" : null), keys: { return: "threadEnter" } },
      { label: "gx", does: "open the focused message's link (else the newest one's); again for its next", keys: { gx: "openLink" } },
    ],
  },
  {
    map: "insert",
    title: "Writing",
    rows: [
      { id: "send", label: "enter", does: "send", hint: ({ line }) => (line === "changes" ? "enter sends it (back to In Progress)" : "enter send") },
      { label: "shift+enter", does: "new line (also alt+enter, ctrl+j)" },
      { id: "editor", label: "ctrl+g", does: "write in $EDITOR", hint: "ctrl+g editor", keys: { "ctrl+g": "editor" } },
      { id: "history", label: "↑ ↓", does: "earlier, later messages", hint: "↑ earlier" },
      { id: "mention", label: "@", does: "mention an issue or agent", hint: "@ mention" },
      // A row per command (DEV-10827): in one sentence, word wrap broke a name after its slash.
      // For the same reason a slash is only ever in a label, never in the text beside it, which wraps.
      { id: "command", label: "/", does: "a command: the screen's, below, or the agent's own", hint: "/ command" },
      ...SCREEN_COMMANDS.map((c) => ({ label: `/${c.name}`, does: c.about })),
      { label: "/…", does: "the agent's own (model, compact…) and any other on its own go to the agent as typed; a known one with words it doesn't take is a message; an unknown one with words asks which you meant, or is posted when no agent runs" },
      { label: "tab", does: "take a suggestion (enter does too)" },
      { id: "stop", label: "esc", does: "close the suggestions, or stop typing", hint: ({ line }) => (line === "changes" ? "esc cancel" : "esc stop typing"), keys: { escape: "stopTyping" } },
    ],
  },
  // The overlays: each says its keys on the bottom line while it is open.
  {
    map: "new",
    rows: [
      { id: "new.create", label: "enter", does: "create", hint: "enter create" },
      { id: "new.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeNew" } },
    ],
  },
  {
    // n: an entry in today's log (DEV-133). Enter posts it, shift+enter is a new line.
    map: "log",
    rows: [
      { id: "log.post", label: "enter", does: "log it", hint: "enter logs it" },
      { id: "log.kind", label: "/meeting", does: "a first word /meeting, /decision or /done says its kind", hint: "/meeting /decision /done first" },
      { id: "log.editor", label: "ctrl+g", does: "write it in $EDITOR", hint: "ctrl+g editor", keys: { "ctrl+g": "logEditor" } },
      { id: "log.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeLog" } },
    ],
  },
  {
    map: "todo",
    rows: [
      { id: "todo.create", label: "enter", does: "make it", hint: "enter makes it" },
      { id: "todo.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeTodo" } },
    ],
  },
  {
    // I: a Linear issue's key or link (DEV-13114).
    map: "linear",
    rows: [
      { id: "linear.import", label: "enter", does: "import it", hint: "enter imports it" },
      { id: "linear.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeLinear" } },
    ],
  },
  {
    map: "finish",
    rows: [
      { id: "finish.done", label: "enter", does: "finish it", hint: "enter finishes it" },
      { id: "finish.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeFinish" } },
    ],
  },
  {
    map: "pick",
    by: "name",
    rows: [
      { id: "pick.choose", label: "j k", does: "choose", hint: "j/k choose", keys: { j: "pickDown", down: "pickDown", k: "pickUp", up: "pickUp" } },
      { id: "pick.assign", label: "enter", does: "assign", hint: "enter assigns (it starts in Todo, once nothing blocks it)", keys: { return: "pickAssign" } },
      { id: "pick.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closePick" } },
    ],
  },
  {
    map: "blockers",
    by: "name",
    rows: [
      { id: "blockers.choose", label: "↑ ↓", does: "choose", hint: "↑↓ choose", keys: { down: "blockerDown", "ctrl+n": "blockerDown", up: "blockerUp", "ctrl+p": "blockerUp" } },
      { id: "blockers.toggle", label: "enter", does: "add or remove", hint: "enter adds or removes" },
      { id: "blockers.done", label: "esc", does: "done", hint: "esc done", keys: { escape: "closeBlockers" } },
    ],
  },
  {
    // M: an issue's milestone (DEV-13974).
    map: "milestone",
    by: "name",
    rows: [
      { id: "milestone.choose", label: "j k", does: "choose", hint: "j/k choose", keys: { j: "milestoneDown", down: "milestoneDown", k: "milestoneUp", up: "milestoneUp" } },
      { id: "milestone.set", label: "enter", does: "put it there", hint: "enter puts it there", keys: { return: "milestoneSet" } },
      { id: "milestone.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeMilestone" } },
    ],
  },
  {
    map: "search",
    by: "name",
    rows: [
      { id: "search.keep", label: "enter", does: "keep the search", hint: "enter keeps it" },
      { id: "search.drop", label: "esc", does: "drop the search", hint: "esc drops it", keys: { escape: "dropSearch" } },
    ],
  },
  {
    map: "filter",
    by: "name",
    rows: [
      { id: "filter.choose", label: "j k", does: "choose a value", hint: "j/k choose", keys: { j: "filterDown", down: "filterDown", k: "filterUp", up: "filterUp" } },
      { id: "filter.field", label: "h l", does: "team, project, repo, milestone", hint: "h/l team, project, repo, milestone", keys: { h: "filterLeft", left: "filterLeft", l: "filterRight", right: "filterRight", tab: "filterRight" } },
      { id: "filter.all", label: "x", does: "all", hint: "x all", keys: { x: "filterAll" } },
      { id: "filter.done", label: "enter", does: "done", hint: "enter done", keys: { return: "closeFilter", escape: "closeFilter", f: "closeFilter" } },
    ],
  },
  {
    map: "help",
    by: "name",
    rows: [
      { id: "help.scroll", label: "j k", does: "scroll", hint: "j/k scroll", keys: { j: "helpDown", down: "helpDown", k: "helpUp", up: "helpUp", "ctrl+d": "helpPageDown", "ctrl+u": "helpPageUp" } },
      { id: "help.close", label: "any other key", does: "closes", hint: "any other key closes", keys: { "*": "closeHelp" } },
    ],
  },
  {
    map: "confirm",
    by: "name",
    ctrlExact: true,
    rows: [
      { id: "confirm.yes", label: "y", does: "yes", hint: "y yes", keys: { y: "yes" } },
      { id: "confirm.no", label: "any other key", does: "no", hint: "any other key no", keys: { "*": "no" } },
    ],
  },
  {
    // An unlisted /command with words after it, while the issue's agent runs (DEV-10740).
    map: "slash",
    by: "name",
    ctrlExact: true,
    rows: [
      { id: "slash.command", label: "c", does: "send it to the agent as a command", hint: "c command", keys: { c: "slashCommand" } },
      { id: "slash.post", label: "p", does: "post it as a message", hint: "p post", keys: { p: "slashPost" } },
      { id: "slash.keep", label: "any other key", does: "keep it in the field", hint: "any other key keeps it", keys: { "*": "slashKeep" } },
    ],
  },
  {
    // Its question says these itself (src/resurrect.ts).
    map: "stopped",
    rows: [
      { label: "r", does: "resurrect the same conversation", keys: { r: "resurrect" } },
      { label: "A", does: "assign an agent: a new conversation", keys: { A: "reassign" } },
      { label: "any other key", does: "leave it stopped", keys: { "*": "leaveStopped" } },
    ],
  },
] as const satisfies readonly Section[]

type RowOf<S> = S extends { rows: readonly (infer R)[] } ? R : never
type ActionsOf<R> = R extends { keys: infer K } ? K[keyof K] : never
/** Every action a key can be bound to: the App gives each one its code. */
export type Action = ActionsOf<RowOf<(typeof KEYS)[number]>>

const sections: readonly Section[] = KEYS
// How each map matches a key: its section's way; a map that only rows of other sections bind
// (`always`, `boardview`) the views' way.
const styleOf = new Map<MapName, Style>(sections.map((s) => [s.map, s]))
// Each map's keys, as the handler looks them up.
const bound = new Map<MapName, Map<string, Action>>()
for (const s of sections)
  for (const r of s.rows)
    for (const [key, action] of Object.entries(r.keys ?? {})) {
      const on = r.on ?? s.map
      const m = bound.get(on) ?? bound.set(on, new Map()).get(on)!
      if (m.has(key)) throw new Error(`keys: ${key} is bound twice in ${on}`)
      m.set(key, action as Action)
    }

/** The first key of a two-key sequence (gg, gd, zo…). After `z`, a letter that makes no sequence
 *  does nothing; after `g`, it is a key of its own. */
const PREFIXES = new Set(["g", "z"])
const dropsAlone = (pending: string) => pending === "z"

type Style = Pick<Section, "by" | "ctrlExact">

// A key as the view maps name it: a shifted letter as its capital.
const asKey = (key: KeyEvent) => (key.shift && key.name.length === 1 ? key.name.toUpperCase() : key.name)

/** The action of the first map in `maps` that binds `key`, or null. `pending` is the first key of a
 *  sequence: the two together come first, then a modified key (ctrl+d), then the key alone, then
 *  `*`, each tried in every map before the next. After `z` only the sequence is tried. */
export function lookup(maps: readonly MapName[], key: KeyEvent, pending = ""): Action | null {
  const seq = (s: Style) => (pending ? pending + (s.by === "name" ? key.name : asKey(key)) : null)
  const tries: ((s: Style) => string | null)[] = [
    seq,
    () => (key.ctrl ? `ctrl+${key.name}` : null),
    () => (key.shift ? `shift+${key.name}` : null),
    (s) => (key.ctrl && s.ctrlExact ? null : s.by === "name" ? key.name : asKey(key)),
    () => "*",
  ]
  for (const name of pending && dropsAlone(pending) && asKey(key).length === 1 ? [seq] : tries)
    for (const m of maps) {
      const n = name(styleOf.get(m) ?? {})
      const a = n === null ? undefined : bound.get(m)?.get(n)
      if (a) return a
    }
  return null
}

/** What a key does in the views, where keys can be sequences: start one (the new `pending`), run an
 *  action, or nothing. */
export function press(maps: readonly MapName[], key: KeyEvent, pending: string): { pending: string } | { action: Action } | null {
  const seq = pending + asKey(key)
  if (PREFIXES.has(seq)) return { pending: seq }
  const action = lookup(maps, key, pending)
  return action ? { action } : null
}

// ---- the bottom line

// Each line's hints, in the order it shows them, not name order: a row's `id`, or words that name no
// key. A line fits 80 columns and ends in `? keys` where `?` works, since Help lists every key at any
// size (DEV-1255, DEV-10579, DEV-12017).
const LINES: Record<Line, readonly (string | { say: string })[]> = {
  home: ["home.move", "home.open", "approve", "diff", "board", "home.new", "help"],
  // On a to-do's row (DEV-160): it has no issue keys, and x finishes it.
  "home.todo": ["home.move", "todo.done", "home.open", "todo.new", "todo.all", "help", "quit"],
  // A thread's: the few keys its issue's state calls for, ? keys for the rest (DEV-10160).
  "thread.review": ["approve", "changes", "diff", "write", "scroll", "help"],
  "thread.working": ["write", "tab", "diff", "review", "step", "help"],
  "thread.planning": ["assign", "write", "blockers", "sub", "move", "help"],
  "thread.done": ["write", "copy", "scroll", "step", "help"],
  "thread.relation": ["relations", "thread.enter", "back"],
  "thread.other": ["write", "assign", "scroll", "relations", "step", "help"],
  // A board's: moving, the split, and what a card is for; search, filter, tabs and folds are in Help
  // (DEV-12017). In the split, tab thread and s zoom take c new's room.
  board: ["board.move", "board.open", "panes", "split", "board.new", "assign", "move", "help"],
  backlog: ["board.move", "board.open", "panes", "split", "board.new", "assign", "move", "help"],
  insert: ["send", "history", "mention", "command", "editor", "stop"],
  changes: [{ say: "write what to change" }, "send", "editor", "stop"],
  new: ["new.create", "new.cancel"],
  log: ["log.post", "log.kind", "log.editor", "log.cancel"],
  todo: [{ say: "end with due 2026-12-20, today or tomorrow for a date" }, "todo.create", "todo.cancel"],
  finish: [{ say: "a note, if you like" }, "finish.done", "finish.cancel"],
  linear: [{ say: "paste a link, or type ENG-482" }, "linear.import", "linear.cancel"],
  pick: ["pick.choose", "pick.assign", "pick.cancel"],
  blockers: [{ say: "type to search" }, "blockers.choose", "blockers.toggle", "blockers.done"],
  milestone: ["milestone.choose", "milestone.set", "milestone.cancel"],
  search: [{ say: "type to search by number or title" }, "search.keep", "search.drop"],
  filter: ["filter.choose", "filter.field", "filter.all", "filter.done"],
  help: ["help.scroll", "help.close"],
  confirm: ["confirm.yes", "confirm.no"],
  slash: ["slash.command", "slash.post", "slash.keep"],
}

/** The maps whose keys a line may offer: the ones the handler dispatches from there. */
function linesMaps(line: Line, split: boolean): MapName[] {
  if (line === "home" || line === "home.todo") return ["anywhere", "home", "issue"]
  if (line === "board" || line === "backlog") return ["anywhere", "boardview", "board", "issue"]
  if (line.startsWith("thread.")) return ["anywhere", ...(split ? (["boardview"] as const) : []), "thread", "issue"]
  if (line === "changes") return ["insert"]
  return [line as Exclude<Line, `thread.${ThreadAt}` | "home" | "home.todo" | "board" | "backlog" | "changes">]
}

const rowsById = new Map(sections.flatMap((s) => s.rows.filter((r) => r.id).map((r) => [r.id!, { row: r, map: r.on ?? s.map }] as const)))

/** One line of hints. A row it names that isn't in a map dispatched there throws: a hint for a key
 *  that does nothing (test/keys.test.ts draws every line). */
export function hintLine(line: Line, split = false): string {
  const maps = linesMaps(line, split)
  const said = LINES[line].map((item) => {
    if (typeof item !== "string") return item.say
    const it = rowsById.get(item)
    if (!it) throw new Error(`keys: no row ${item}`)
    if (!maps.includes(it.map)) throw new Error(`keys: the ${line} line offers ${item}, which isn't dispatched there`)
    const h = it.row.hint
    return typeof h === "function" ? h({ line, split }) : (h ?? null)
  })
  return said.filter((s) => s !== null).join(" · ")
}

/** The line for where Jacob is and what he is doing; `at`, what a thread's issue is at; `todo`, Home's
 *  selected row is a to-do. */
export function hints(view: View, mode: Mode, split: boolean, focusThread: boolean, changes = false, at: ThreadAt = "other", todo = false): string {
  if (mode === "insert") return hintLine(changes ? "changes" : "insert")
  if (mode === "new" || mode === "log" || mode === "pick" || mode === "blockers" || mode === "milestone" || mode === "search" || mode === "filter" || mode === "todo" || mode === "finish" || mode === "linear") return hintLine(mode)
  if (view.kind === "home") return hintLine(todo ? "home.todo" : "home")
  if (view.kind === "thread" || (split && focusThread)) return hintLine(`thread.${at}`, split && view.kind === "board")
  return hintLine(view.tab === "backlog" ? "backlog" : "board", split)
}

// ---- Help and docs/keys.md

/** The sections Help and docs/keys.md show, with their rows. */
export const HELP: { where: string; keys: [key: string, does: string][] }[] = sections.filter((s) => s.title).map((s) => ({ where: s.title!, keys: s.rows.map((r) => [r.label, r.does]) }))

/** docs/keys.md, as `npm run tidy` writes it (src/tidy-main.ts): a heading a view, a line a key, so two
 *  features that each add a key to one view change two lines, not the same one (DEV-15396). */
export function keysDoc(): string {
  const views = HELP.map(({ where, keys }) => `## ${where}\n\n${keys.map(([k, does]) => `- \`${k}\` ${does}\n`).join("")}`)
  return ["# Keys\n", "Written from the table in `src/ui/keys.ts` by `npm run tidy`: change a key there, never here.\n", ...views].join("\n")
}
