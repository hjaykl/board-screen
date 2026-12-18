// What the screen remembers of its views across restarts, in the state folder's views.json (or
// $BOARD_SCREEN_VIEWS): which board views Jacob set to show sub-issues flat (DEV-17928), and the view
// he was last on, where the next screen opens (DEV-18135). The screen's alone, like the message
// field's history: nothing about an issue, and deleting it only puts every view back to nested and
// the next screen at Home.

import {
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs"
import {
  dirname,
  join,
} from "node:path"
import {
  type Filter,
  type Issue,
  type Project,
} from "../model"
import {
  stateDir,
  writeAtomic,
} from "../requests"
import {
  TABS,
  type View,
} from "./view"

/** Where Jacob was: the views, the one on screen last; the board's selected card and Home's selected
 *  row (null: not moved yet); and the filter row with its search (its project is the board view's). */
export type LastView = { card: string | null; filter: Omit<Filter, "project">; home: string | null; stack: View[] }

/** In the state folder, so a second screen with its own ($BOARD_SCREEN_STATE) keeps its own. */
export function viewsPath(): string {
  return process.env.BOARD_SCREEN_VIEWS || join(stateDir(), "views.json")
}

/** The views (viewKey, src/sub-issues.ts) shown flat; every other is nested, the default. `path`
 *  null keeps them in memory only (the frame tests). A file that can't be read or written is as if
 *  empty: the choice is a convenience, never worth an error. */
export class ViewPrefs {
  private flats: Set<string>
  /** The view the screen was last on: the last screen's, until this one's first `keep`. */
  last: LastView | null
  private kept = ""

  constructor(private path: string | null = viewsPath()) {
    const { flat, last } = load(path)
    this.flats = new Set(flat)
    this.last = last
  }

  flat(key: string): boolean {
    return this.flats.has(key)
  }

  /** Changes one view's choice. The file is read again first, so a second screen's choices, made
   *  since this one started, are kept rather than written over. */
  set(key: string, flat: boolean) {
    if (this.path) this.flats = new Set(load(this.path).flat)
    if (flat) this.flats.add(key)
    else this.flats.delete(key)
    this.write([...this.flats], load(this.path).last)
  }

  /** Keeps where Jacob is now. Called on every render and written only when it changed: closing the
   *  popup ends the process without a word, so there is no moment of closing to save it at. */
  keep(last: LastView) {
    const now = JSON.stringify(last)
    if (now === this.kept) return
    this.kept = now
    this.last = last
    this.write(load(this.path).flat, last)
  }

  /** Whole or not at all: the process can be ended in the middle of it. */
  private write(flat: string[], last: LastView | null) {
    if (!this.path) return
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeAtomic(this.path, `${JSON.stringify({ flat: flat.sort(), ...(last && { last }) }, null, 2)}\n`)
    } catch {}
  }
}

/** The views to open with: those he was last on, less any under the top one that are gone; Home the
 *  first time, or when the one that was on screen no longer exists. */
export function openingViews(last: LastView | null, issues: Issue[], projects: Project[]): View[] {
  const there = (v: View) => {
    if (v.kind === "thread") return issues.some((i) => i.id === v.id)
    if (v.kind === "board") return v.project === null || projects.some((p) => p.slug === v.project) || issues.some((i) => i.project === v.project)
    return true
  }
  const top = last?.stack.at(-1)
  return top && there(top) ? last!.stack.filter(there) : [{ kind: "home" }]
}

function load(path: string | null): { flat: string[]; last: LastView | null } {
  try {
    if (!path || !existsSync(path)) return { flat: [], last: null }
    const { flat, last } = (JSON.parse(readFileSync(path, "utf8")) ?? {}) as { flat?: unknown; last?: unknown }
    return { flat: Array.isArray(flat) ? flat.filter((x: unknown): x is string => typeof x === "string") : [], last: lastView(last) }
  } catch {
    return { flat: [], last: null }
  }
}

/** The file's last view, or null when it isn't one (another version's, or edited by hand). */
function lastView(x: unknown): LastView | null {
  const l = x as Partial<LastView> | null | undefined
  if (!l || !Array.isArray(l.stack) || !l.stack.length || !l.stack.every(isView)) return null
  const text = (s: unknown) => (typeof s === "string" ? s : null)
  const f: Partial<LastView["filter"]> = l.filter ?? {}
  return {
    card: text(l.card),
    filter: { milestone: text(f.milestone), parent: text(f.parent), query: text(f.query) ?? "", repo: text(f.repo), state: text(f.state), team: text(f.team) },
    home: text(l.home),
    stack: l.stack,
  }
}

function isView(x: unknown): x is View {
  const v = x as { id?: unknown; kind?: unknown; project?: unknown; tab?: unknown } | null
  if (v?.kind === "thread") return typeof v.id === "string"
  if (v?.kind === "board") return (v.project === null || typeof v.project === "string") && TABS.some((t) => t.tab === v.tab)
  return v?.kind === "home" || v?.kind === "lead"
}
