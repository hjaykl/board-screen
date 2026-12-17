// Where Jacob is on the screen and what he is doing there: the types the App (src/ui/app.tsx) and
// its views share.

import type { OverlayMode } from "./overlays/list"

// A board view has tabs, [ and ] switch them: the kanban, the backlog as a plain list, and the open
// pull requests (DEV-12729), shown only while a project in view has pull requests on.
export type Tab = "board" | "backlog" | "prs"
export const TABS: { tab: Tab; name: string }[] = [
  { tab: "board", name: "Board" },
  { tab: "backlog", name: "Backlog" },
  { tab: "prs", name: "PRs" },
]

export type BoardView = { kind: "board"; project: string | null; tab: Tab }
// The lead's view (DEV-16997): `L` from anywhere.
export type View = { kind: "home" } | BoardView | { kind: "thread"; id: string } | { kind: "lead" }
/** What the keys mean right now: moving (normal, first), typing a message (insert), a question on the
 *  bottom line, Help, or one of the overlays, which are list.ts's. One a line, in name order. */
export type Mode =
  | "normal"
  | OverlayMode
  | "confirm"
  | "help"
  | "insert"
  | "slash"
  | "stopped"

// A line under a thread's header: the issue it is a sub-issue of (parent), one of its own sub-issues
// (sub), an issue it waits on (blocked by), or one that waits on it (blocks).
export type Relation = { kind: "parent" | "sub" | "by" | "blocks"; id: string }
