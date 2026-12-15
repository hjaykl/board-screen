// Where Jacob is on the screen and what he is doing there: the types the App (src/ui/app.tsx) and
// its views share.

// A board view has tabs, [ and ] switch them: the kanban, and the backlog as a plain list.
export type Tab = "board" | "backlog"
export const TABS: { tab: Tab; name: string }[] = [
  { tab: "board", name: "Board" },
  { tab: "backlog", name: "Backlog" },
]

export type BoardView = { kind: "board"; project: string | null; tab: Tab }
export type View = { kind: "home" } | BoardView | { kind: "thread"; id: string }
/** What the keys mean right now: moving (normal), typing a message (insert), or one of the overlays. */
export type Mode = "normal" | "insert" | "new" | "log" | "pick" | "blockers" | "milestone" | "help" | "confirm" | "slash" | "stopped" | "search" | "filter" | "todo" | "finish" | "linear"

// A line under a thread's header: the issue it is a sub-issue of (parent), one of its own sub-issues
// (sub), an issue it waits on (blocked by), or one that waits on it (blocks).
export type Relation = { kind: "parent" | "sub" | "by" | "blocks"; id: string }
