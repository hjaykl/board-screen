// Which board views Jacob set to show sub-issues flat (DEV-17928), kept across restarts in the state
// folder's views.json (or $BOARD_SCREEN_VIEWS). A choice of the screen's alone, like the message
// field's history: nothing about an issue, and deleting it only puts every view back to nested.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import {
  dirname,
  join,
} from "node:path"
import { stateDir } from "../requests"

/** In the state folder, so a second screen with its own ($BOARD_SCREEN_STATE) keeps its own. */
export function viewsPath(): string {
  return process.env.BOARD_SCREEN_VIEWS || join(stateDir(), "views.json")
}

/** The views (viewKey, src/sub-issues.ts) shown flat; every other is nested, the default. `path`
 *  null keeps them in memory only (the frame tests). A file that can't be read or written is as if
 *  empty: the choice is a convenience, never worth an error. */
export class ViewPrefs {
  private flats: Set<string>

  constructor(private path: string | null = viewsPath()) {
    this.flats = new Set(path ? load(path) : [])
  }

  flat(key: string): boolean {
    return this.flats.has(key)
  }

  /** Changes one view's choice. The file is read again first, so a second screen's choices, made
   *  since this one started, are kept rather than written over. */
  set(key: string, flat: boolean) {
    if (this.path) this.flats = new Set(load(this.path))
    if (flat) this.flats.add(key)
    else this.flats.delete(key)
    if (!this.path) return
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, `${JSON.stringify({ flat: [...this.flats].sort() }, null, 2)}\n`)
    } catch {}
  }
}

function load(path: string): string[] {
  try {
    if (!existsSync(path)) return []
    const flat = (JSON.parse(readFileSync(path, "utf8")) as { flat?: unknown } | null)?.flat
    return Array.isArray(flat) ? flat.filter((x: unknown): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}
