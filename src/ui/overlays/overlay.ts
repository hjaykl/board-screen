// What an overlay is (DEV-15412): what opens above the bottom line while Jacob picks or types something.
// Each is one object in a file of its own here, and a line of `OVERLAYS` (list.ts), which the key table,
// the hints and the App go through. It was wired in eight places, so two new ones always collided.
//
// keys.ts loads these files, so none of them may import it except for its types.

import type { TextareaRenderable } from "@opentui/core"
import type { Config } from "../../config"
import type {
  Issue,
  Project,
} from "../../model"
import type {
  ActionsOf,
  Hints,
  KeyEvent,
  Row,
} from "../keys"
import type { useFilter } from "../use-filter"
import type { useLinearImport } from "../use-linear"
import type { useLog } from "../use-log"
import type { useMilestonePick } from "../use-milestone"
import type { useTodos } from "../use-todos"

/** What the App gives every overlay: where Jacob is, and the state each one's hook (src/ui/use-*.ts)
 *  holds, as of this render. One a line, in name order. */
export type Given = {
  /** B's picker: whose blockers, the issues its search matches, the highlighted one; `toggle` adds that
   *  one or removes it. */
  blocking: {
    at: number
    choices: Issue[]
    field: React.RefObject<TextareaRenderable | null>
    issue: Issue | null
    set: React.Dispatch<React.SetStateAction<{ id: string; query: string; at: number } | null>>
    toggle: () => Promise<void>
  }
  /** The project of the board on screen, or of the one a thread was opened from. */
  boardProject: string | null
  byId: Map<string, Issue>
  config: Config
  /** Writes what a field holds in $EDITOR and puts it back. */
  editField: (field: React.RefObject<TextareaRenderable | null>) => Promise<void>
  filt: ReturnType<typeof useFilter>
  importer: ReturnType<typeof useLinearImport>
  /** n's, which its hook reads. */
  logField: React.RefObject<TextareaRenderable | null>
  logger: ReturnType<typeof useLog>
  mpick: ReturnType<typeof useMilestonePick>
  /** c's and C's: `parent`, the issue it is a sub-issue of. */
  newIssue: { create: () => Promise<void>; field: React.RefObject<TextareaRenderable | null>; parent: Issue | null }
  /** A's picker: whose agent (`now`), the highlighted profile. */
  pick: {
    assign: (issue: Issue, profile: string) => void
    now: { id: string; at: number } | null
    profiles: string[]
    set: React.Dispatch<React.SetStateAction<{ id: string; at: number } | null>>
  }
  projects: Project[]
  searchField: React.RefObject<TextareaRenderable | null>
  /** The board's selected card. */
  selected: Issue | null
  setMode: (mode: "normal") => void
  todos: ReturnType<typeof useTodos>
  width: number
}

/** A row of an overlay's keys: they are all in its own map, and its hint is the same wherever it opens. */
export type OverlayRow = Omit<Row, "hint" | "on"> & { hint?: string }

/** `M` its mode, `R` its rows. Both are written out where an overlay is declared, rather than inferred
 *  from all of it: `Mode` and `Action` are made of them, and what it draws with is typed by those. */
export type Overlay<M extends string, R extends readonly OverlayRow[]> = {
  mode: M
  /** `name`: shift+j is still `j` (see `Section`, keys.ts). */
  by?: "name"
  rows: R
  /** Its line of hints, in the order it shows them: a row's `id`, or words that name no key. */
  hints: Hints
  /** The lines it takes from Home's list, so the row it acts on stays in sight. */
  homeLines?: (g: Given) => number
  /** The lines it takes from the board, which shrinks so that it stays whole while the overlay changes it. */
  boardLines?: (g: Given) => number
  /** What has the keyboard when it opens, if it has a field. */
  focus?: (g: Given) => void
  /** What each key does: one for every action its rows name, or it doesn't compile. Nor do rows that
   *  aren't `as const`: their actions would be any string, and then so would every `Action`. */
  act: (g: Given) => string extends ActionsOf<R[number]> ? never : Record<ActionsOf<R[number]>, (key: KeyEvent) => void>
  /** Null when what it is about has gone from the board. */
  draw: (g: Given) => React.ReactNode
}
