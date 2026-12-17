// Every key of the screen, in one table (DEV-10482): where it applies, the key, what it does, its
// help text. The App's key handler dispatches from it, Help (help.tsx) and the bottom line's
// hints are drawn from it, and `npm run tidy` writes docs/keys.md from it (test/keys.test.ts checks
// that). They were three lists that had drifted apart; a key added here is in all of them. An
// overlay's rows and hints are in its own file, and join the table from overlays/list.ts (DEV-15412).

import { SCREEN_COMMANDS } from "../field"
import {
  type OverlayMode,
  overlayOf,
  OVERLAYS,
} from "./overlays/list"
import type {
  Mode,
  View,
} from "./view"

/** A key as the terminal reports it. */
export type KeyEvent = { name: string; ctrl?: boolean; shift?: boolean }

/** A key map. A view has its own (`home`, `board`, `prs`: the PRs tab's, `thread`), and so does each mode (`insert` and the
 *  overlays). `anywhere` is every view's; `boardview` a board's, whichever of the split's panes has
 *  the keys; `issue` an issue's keys wherever one is at hand (a card, a thread, a Needs-you row);
 *  `always` works in every mode. `lead` is the lead's view's (DEV-16997). */
export type MapName = "always" | "anywhere" | "home" | "boardview" | "board" | "prs" | "thread" | "lead" | "issue" | Exclude<Mode, "normal">

/** A thread's line of hints, by what the issue is at (DEV-10160): every key of a thread was ~200
 *  characters, cut at every width, and the keys a review needs fell off the end. `review`: in Jacob's
 *  review; `pr`: its pull request is a draft, his to mark ready (DEV-12700); `parked`: approved, its pull
 *  request opened when he says (DEV-17906); `working`: an agent has it; `planning`: Backlog or Todo with no agent; `done`; `relation`:
 *  r has highlighted a relation line; `other`: anything else. */
export type ThreadAt = "review" | "pr" | "feedback" | "parked" | "working" | "planning" | "done" | "relation" | "other"

/** A bottom line of hints: one per view, and one per mode. */
export type Line = "home" | "home.next" | "home.todo" | "board" | "backlog" | "prs" | `thread.${ThreadAt}` | "lead" | "lead.insert" | "changes" | Exclude<Mode, "normal" | "stopped">

export type Row = {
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
/** What a line of hints says, in order: a row's `id`, or words that name no key. */
export type Hints = readonly (string | { say: string })[]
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
      { label: "L", does: "the lead's view: your focus note and the lead's answers (esc goes back to where you were)", keys: { L: "lead" } },
      { label: "drag", does: "copy the text you drag over" },
    ],
  },
  {
    map: "home",
    title: "Home",
    rows: [
      { id: "home.move", label: "j k", does: "move", hint: "j/k move", keys: { j: "homeDown", down: "homeDown", k: "homeUp", up: "homeUp" } },
      { label: "gg G", does: "first, last row", keys: { gg: "homeFirst", G: "homeLast" } },
      { id: "home.open", label: "enter", does: "open the issue or project (on a to-do, the issue it waits for or came from; on a question about Linear or a merged PR, its yes/no; on a suggestion of several issues, a line a part, each opening its issue)", hint: "enter open", keys: { return: "homeOpen" } },
      { id: "home.new", label: "c", does: "new issue", hint: "c new issue", keys: { c: "newIssue" } },
      { id: "next.yes", label: "y", does: "on a suggestion (in Next, or in Needs you): do it, every change in it, as their own keys do (a move to Done asks first, as > does); elsewhere, an issue's y", hint: "y do it", keys: { y: "homeYes" } },
      {
        id: "todo.done",
        label: "x",
        does: "on a suggestion: drop it, every change in it, and it isn't suggested again; on a to-do: finish it, with a note if you like (an issue waiting on it is told)",
        hint: ({ line }) => (line === "home.next" ? "x drop" : "x done"),
        keys: { x: "finishTodo" },
      },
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
      { id: "tabs", label: "[ ]", does: "switch tabs: Board, Backlog, PRs (with pull requests on)", hint: "[ ] tabs", keys: { "[": "tabBack", "]": "tabOn" } },
      { id: "filter", label: "f", does: "filter by team, project, repo, milestone, parent, state (parked: approved work whose PR is opened later)", hint: "f filter", keys: { f: "filter" } },
      { id: "split", label: "s", does: "the stacked split: board above, thread below", on: "boardview", hint: ({ split }) => (split ? "s zoom" : "s split"), keys: { s: "split" } },
      { id: "panes", label: "tab", does: "switch between the split's panes", on: "boardview", hint: ({ split }) => (split ? "tab thread" : null), keys: { tab: "panes" } },
      { id: "board.new", label: "c", does: "new issue (in the Backlog tab, a backlog issue)", hint: ({ split }) => (split ? null : "c new"), keys: { c: "newIssue" } },
      { label: "I", does: "import a Linear issue from its key or link, into Backlog, and open its thread (one imported already opens)", keys: { I: "importLinear" } },
      { id: "fold", label: "zo zc za", does: "open, close, toggle a parent's sub-issues", hint: "za fold", keys: { zo: "foldOpen", zc: "foldClose", za: "foldToggle" } },
      { label: "zR zM", does: "open all, close all", keys: { zR: "foldAll", zM: "foldNone" } },
      { label: "zi", does: "sub-issues nested under their parent, or flat: each a card in its own status's column, its parent named on it (kept for this board view)", keys: { zi: "subIssuesMode" } },
      { label: "P", does: "follow a piece of work: filter to this parent and everything under it (on a sub-issue, its top parent); again to show all", keys: { P: "followParent" } },
      { label: "u", does: "in a project's view: the keeper writes its update now", keys: { u: "keeper" } },
    ],
  },
  {
    // The PRs tab (DEV-12729): the open pull requests, grouped by who has each. Its own map, so a
    // board's keys for issues (c, A, s…) do nothing here; [ ] f and / are as on the board.
    map: "prs",
    title: "PRs tab",
    rows: [
      { id: "prs.move", label: "j k", does: "move", hint: "j/k move", keys: { j: "prsDown", down: "prsDown", k: "prsUp", up: "prsUp" } },
      { label: "gg G", does: "first, last pull request", keys: { gg: "prsFirst", G: "prsLast" } },
      { id: "prs.open", label: "enter", does: "its issue's thread (the browser, for one not from the board)", hint: "enter thread", keys: { return: "prsOpen" } },
      { id: "prs.link", label: "gx", does: "the pull request in the browser", hint: "gx open", keys: { gx: "prsBrowse" } },
      { id: "prs.ready", label: "a", does: "mark a draft of yours ready for review", hint: "a ready", keys: { a: "prsReady" } },
      { id: "prs.rerun", label: "gc", does: "re-run its failed checks (a replay: it only fixes a flaky one)", hint: "gc re-run checks", keys: { gc: "prsRerun" } },
      { id: "prs.tabs", label: "[ ]", does: "switch tabs, as on the board", hint: "[ ] tabs", keys: { "[": "tabBack", "]": "tabOn" } },
      { label: "f", does: "filter, as on the board", keys: { f: "filter" } },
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
      {
        id: "approve",
        label: "a",
        does: "approve a review (merges); on a draft pull request, mark it ready for review; on PR feedback, no changes",
        hint: ({ line }) => (line === "thread.pr" ? "a ready for review" : line === "thread.feedback" ? "a no changes" : "a approve"),
        keys: { a: "approve" },
      },
      { id: "openPr", label: "P", does: "open a parked issue's pull request: its agent writes the description, then it's rebased onto the latest main, tested and checked first (pr.open=manual)", hint: "P open PR", keys: { P: "openPr" } },
      { id: "diff", label: "gd", does: "its diff in Hunk", hint: "gd diff", keys: { gd: "diff" } },
      { id: "tab", label: "gt", does: "its agent's tab", hint: "gt agent's tab", keys: { gt: "agentTab" } },
    ],
  },
  {
    map: "thread",
    title: "Thread",
    rows: [
      { id: "write", label: "i", does: "write (in your review: a question, it stays there)", hint: ({ line }) => (line === "thread.pr" || line === "thread.feedback" ? "i write to ask" : "i write"), keys: { i: "write" } },
      {
        id: "changes",
        label: "x",
        does: "request changes (back to In Progress); on PR feedback, your go",
        hint: ({ line }) => (line === "thread.feedback" ? "x make changes" : "x request changes"),
        keys: { x: "requestChanges" },
      },
      { id: "scroll", label: "j k", does: "scroll", hint: "j/k scroll", keys: { j: "scrollDown", down: "scrollDown", k: "scrollUp", up: "scrollUp" } },
      { label: "ctrl+d/u", does: "scroll half a page down, up", keys: { "ctrl+d": "pageDown", "ctrl+u": "pageUp" } },
      { label: "gg G", does: "the top, the bottom", keys: { gg: "threadTop", G: "threadBottom" } },
      // [ ] are the board's tabs in the split, so the split's thread doesn't offer them.
      { id: "step", label: "[ ]", does: "previous, next issue", hint: ({ split }) => (split ? null : "[ ] prev/next"), keys: { "[": "prevIssue", "]": "nextIssue" } },
      { id: "messages", label: "{ }", does: "focus the previous, next message", hint: "{ } messages", keys: { "{": "prevMessage", "shift+[": "prevMessage", "}": "nextMessage", "shift+]": "nextMessage" } },
      { id: "copy", label: "y", does: "copy the focused message (else the newest)", hint: "y copy", keys: { y: "copyMessage" } },
      { id: "relations", label: "r", does: "walk its Part of, Blocked by, Sub-issues and Blocks lines (a folded group's +N more too)", hint: ({ line }) => (line === "thread.relation" ? "r next" : "r relations"), keys: { r: "relation" } },
      { label: "zo zc za", does: "show a long Sub-issues or Blocks group's every line, fold it to +N more, toggle", keys: { zo: "relationsOpen", zc: "relationsClose", za: "relationsToggle" } },
      { id: "thread.enter", label: "enter", does: "open the highlighted line's issue (on +N more, show the rest), or unfold the focused event; else write", hint: ({ line }) => (line === "thread.relation" ? "enter opens it" : null), keys: { return: "threadEnter" } },
      {
        id: "link",
        label: "gx",
        does: "open the focused message's link (else its pull request, or the newest message's link); again for its next",
        hint: ({ line }) => (line === "thread.pr" || line === "thread.feedback" ? "gx open PR" : "gx open link"),
        keys: { gx: "openLink" },
      },
    ],
  },
  {
    // The lead's view (DEV-16997): its messages scroll and copy as a thread's do, and i writes to it (DEV-149).
    map: "lead",
    title: "The lead",
    rows: [
      { id: "lead.write", label: "i", does: "write to the lead: it answers here, one run at a time", hint: "i write", keys: { i: "write" } },
      { id: "lead.ask", label: "u", does: "ask the lead what's next now (its answer comes here)", hint: "u what's next", keys: { u: "askLead" } },
      { id: "lead.focus", label: "e", does: "write your focus note in $EDITOR: what the lead weighs everything against", hint: "e focus", keys: { e: "editFocus" } },
      { id: "lead.scroll", label: "j k", does: "scroll", hint: "j/k scroll", keys: { j: "scrollDown", down: "scrollDown", k: "scrollUp", up: "scrollUp" } },
      { label: "ctrl+d/u", does: "scroll half a page down, up", keys: { "ctrl+d": "pageDown", "ctrl+u": "pageUp" } },
      { label: "gg G", does: "the top, the bottom", keys: { gg: "threadTop", G: "threadBottom" } },
      { id: "lead.messages", label: "{ }", does: "focus the previous, next message", hint: "{ } messages", keys: { "{": "prevMessage", "shift+[": "prevMessage", "}": "nextMessage", "shift+]": "nextMessage" } },
      { id: "lead.copy", label: "y", does: "copy the focused message (else the newest)", hint: "y copy", keys: { y: "copyMessage" } },
      { id: "lead.link", label: "gx", does: "open the focused message's link (else the newest one's); again for its next", hint: "gx open link", keys: { gx: "openLink" } },
    ],
  },
  {
    map: "insert",
    title: "Writing",
    rows: [
      { id: "send", label: "enter", does: "send", hint: ({ line }) => (line === "changes" ? "enter sends it back" : "enter send") },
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
  ...OVERLAYS.map(({ mode, by, rows }) => ({ map: mode, by, rows })),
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
/** The actions the keys of rows `R` are bound to. */
export type ActionsOf<R> = R extends { keys: infer K } ? K[keyof K] : never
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
// key. A line fits 80 columns, which leaves it 78 (DEV-13235: test/keys.test.ts measures each), ends in
// `? keys` where `?` works, since Help lists every key at any size, and a mode's ends in its esc
// (DEV-1255, DEV-10579, DEV-12017). Writing leaves ↑ earlier to Help, for esc's room.
const LINES: Record<Line, Hints> = {
  ...(Object.fromEntries(OVERLAYS.map((o) => [o.mode, o.hints])) as Record<OverlayMode, Hints>),
  home: ["home.move", "home.open", "approve", "diff", "board", "home.new", "help"],
  // On a suggestion's row (DEV-1095): y does it, x drops it.
  "home.next": ["home.move", "next.yes", "todo.done", "home.open", "help"],
  // On a to-do's row (DEV-160): it has no issue keys, and x finishes it.
  "home.todo": ["home.move", "todo.done", "home.open", "todo.new", "todo.all", "help", "quit"],
  // A thread's: the few keys its issue's state calls for, ? keys for the rest (DEV-10160).
  "thread.review": ["approve", "changes", "diff", "write", "scroll", "help"],
  // A draft pull request of his (DEV-12700): a marks it ready, x still asks for changes (in Help).
  "thread.pr": ["approve", "link", "diff", "write", "help"],
  // Teammates' feedback with its worker's view, waiting for his go (DEV-12718): x sends it, a is none.
  "thread.feedback": ["changes", "approve", "write", "link", "help"],
  // Approved and parked (DEV-17906): P opens its pull request; writing reaches its agent (it comes back).
  "thread.parked": ["openPr", "diff", "write", "move", "help"],
  "thread.working": ["write", "tab", "diff", "review", "step", "help"],
  "thread.planning": ["assign", "write", "blockers", "sub", "move", "help"],
  "thread.done": ["write", "copy", "scroll", "step", "help"],
  "thread.relation": ["relations", "thread.enter", "back"],
  "thread.other": ["write", "assign", "scroll", "relations", "step", "help"],
  // The lead's view's (DEV-16997): writing to it (DEV-149), asking it, the note, its messages.
  lead: ["lead.write", "lead.ask", "lead.focus", "lead.messages", "lead.copy", "back", "help"],
  // Writing to the lead (DEV-149): a thread's field, without the / commands, which are an issue's.
  "lead.insert": ["send", "mention", "editor", "history", "stop"],
  // A board's: moving, the split, and what a card is for; search, filter, tabs and folds are in Help
  // (DEV-12017). In the split, tab thread and s zoom take c new's room.
  board: ["board.move", "board.open", "panes", "split", "board.new", "assign", "move", "help"],
  backlog: ["board.move", "board.open", "panes", "split", "board.new", "assign", "move", "help"],
  // The PRs tab's (DEV-12729): what a pull request is for; moving is in Help.
  prs: ["prs.open", "prs.link", "prs.ready", "prs.rerun", "prs.tabs", "help"],
  insert: ["send", "mention", "command", "editor", "stop"],
  changes: [{ say: "write what to change" }, "send", "editor", "stop"],
  help: ["help.scroll", "help.close"],
  confirm: ["confirm.yes", "confirm.no"],
  slash: ["slash.command", "slash.post", "slash.keep"],
}

/** Every line of hints, for the test that measures them. */
export const LINE_NAMES = Object.keys(LINES) as Line[]

/** The maps whose keys a line may offer: the ones the handler dispatches from there. */
function linesMaps(line: Line, split: boolean): MapName[] {
  if (line === "home" || line === "home.next" || line === "home.todo") return ["anywhere", "home", "issue"]
  if (line === "board" || line === "backlog") return ["anywhere", "boardview", "board", "issue"]
  if (line === "prs") return ["anywhere", "prs"]
  if (line.startsWith("thread.")) return ["anywhere", ...(split ? (["boardview"] as const) : []), "thread", "issue"]
  if (line === "lead") return ["anywhere", "lead"]
  if (line === "changes" || line === "lead.insert") return ["insert"]
  return [line as Exclude<Line, `thread.${ThreadAt}` | "home" | "home.next" | "home.todo" | "board" | "backlog" | "prs" | "lead" | "lead.insert" | "changes">]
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

/** What hints() is told: a field a line, in name order. */
type HintsOptions = {
  /** What a thread's issue is at. Other unless it says. */
  at?: ThreadAt
  /** He is writing what to change (x): sending it asks for changes. No unless it says. */
  changes?: boolean
  /** The thread has the focus, in a split. */
  focusThread: boolean
  /** What he is doing. */
  mode: Mode
  /** The board is split, with a thread beside it. */
  split: boolean
  /** Home's selected row is a suggestion's (DEV-1095). No unless it says. */
  suggestion?: boolean
  /** Home's selected row is a to-do. No unless it says. */
  todo?: boolean
  /** Where he is. */
  view: View
}

/** The line for where Jacob is and what he is doing. */
export function hints({ at = "other", changes = false, focusThread, mode, split, suggestion = false, todo = false, view }: HintsOptions): string {
  if (mode === "insert") return hintLine(changes ? "changes" : view.kind === "lead" ? "lead.insert" : "insert")
  const overlay = overlayOf(mode)
  if (overlay) return hintLine(overlay.mode)
  if (view.kind === "home") return hintLine(suggestion ? "home.next" : todo ? "home.todo" : "home")
  if (view.kind === "lead") return hintLine("lead")
  if (view.kind === "board" && view.tab === "prs") return hintLine("prs")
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
