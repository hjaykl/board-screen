// Copying: what a mouse selection gives as text, and putting text on the clipboard.
//
// OpenTUI tracks the drag and highlights it; the text is built here, from the selected
// renderables in the order they sit in the tree (so a board's columns come one after another, not
// row by row across the screen). Chrome (gutters, marks, the state line, the bottom line) is
// drawn with selectable={false}, so it is never part of a selection. A thread message is a box
// with the id `msg:<id>`; when the selection covers all of its body, its Markdown source is copied
// in place of the rendered text. Likewise a text cut to fit (a card's title) has the id
// `title:<issue id>`, and selecting all of it copies the whole title (the top line's key and title,
// `title:head:<issue id>`, both).

import type {
  Renderable,
  Selection,
} from "@opentui/core"
import { spawnSync } from "node:child_process"

export const MSG = "msg:"
export const MSG_HEAD = "msghead:"
export const TITLE = "title:"
/** A thread's key and title on the top line, cut to fit: selecting all of it copies both whole. */
export const HEAD = "title:head:"

type Chunk = {
  bottom: number
  left: number
  msg?: Renderable
  prose: boolean
  text: string
  top: number
}

/** The text a selection copies: no padding, no trailing spaces, wrapped lines as their own lines,
 *  whole thread messages as their source, whole cut titles in full. `source` gives the text behind
 *  a renderable's id (`msg:<id>`, `title:<id>`), or null. */
export function selectionText(sel: Selection, source: (id: string) => string | null): string {
  const picked = sel.selectedRenderables.filter((r) => !r.isDestroyed && r.getSelectedText())
  if (!picked.length) return ""
  const order = new Map(picked.map((r) => [r, path(r)]))
  picked.sort((a, b) => compare(order.get(a)!, order.get(b)!))

  // The selection's start and end, in reading order.
  const [from, to] = [sel.anchor, sel.focus].sort((a, b) => a.y - b.y || a.x - b.x) as [{ x: number; y: number }, { x: number; y: number }]
  const rows = (r: Renderable) => ({ top: Math.max(r.y, from.y), bottom: Math.min(r.y + r.height - 1, to.y) })

  const chunks: Chunk[] = []
  const whole = new Map<Renderable, boolean>() // a message box → is all of its body selected
  for (const r of picked) {
    const msg = ancestor(r, MSG)
    if (msg) {
      if (!whole.has(msg)) whole.set(msg, bodyCovered(msg))
      if (whole.get(msg) && !ancestor(r, MSG_HEAD)) {
        // The first body piece stands for the whole body: the message's source, once.
        if (chunks.some((c) => c.msg === msg)) continue
        const text = source(msg.id)
        if (text !== null) {
          chunks.push({ text, top: Math.max(r.y, from.y), bottom: lastRow(msg), left: r.x, prose: true, msg })
          continue
        }
      }
    }
    const full = r.id?.startsWith(TITLE) && covered(r) ? source(r.id) : null
    chunks.push({ text: full ?? r.getSelectedText(), ...rows(r), left: r.x, prose: !!msg })
  }

  let out = ""
  let prev: Chunk | null = null
  for (const c of chunks) {
    const text = c.prose ? c.text : c.text.replace(/(\S) {3,}/g, "$1  ") // a field's padding between columns
    if (prev) {
      const sameRow = c.top === prev.bottom && c.left > prev.left // the next field on a row: one space
      if (sameRow) out = out.replace(/ +$/, "")
      out += c.top > prev.bottom + 1 ? "\n\n" : sameRow ? " " : "\n"
    }
    out += text
    prev = c
  }
  return tidy(out)
}

/** Trailing spaces off every line, blank lines at either end off, no more than one blank line in
 *  a row. */
export function tidy(s: string): string {
  return s
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "")
}

/** "copied 3 lines", "copied 12 characters" for a part of one line. */
export function copiedNote(text: string): string {
  const lines = text.split("\n").length
  if (lines > 1) return `copied ${lines} lines`
  return `copied ${text.length === 1 ? "1 character" : `${[...text].length} characters`}`
}

/** Puts text on the clipboard: OSC 52 to the terminal (it reaches the clipboard over ssh too), and
 *  pbcopy on macOS, since Rex doesn't pass OSC 52 on to it. True if either took it. */
export function copyText(text: string, osc52: ((text: string) => boolean) | null): boolean {
  let ok = false
  try {
    ok = osc52?.(text) ?? false
  } catch {}
  // Never from tests (bun test sets NODE_ENV=test): they would overwrite the real clipboard.
  if (process.platform === "darwin" && process.env.NODE_ENV !== "test") {
    const r = spawnSync("pbcopy", { input: text, timeout: 2000 })
    ok = ok || r.status === 0
  }
  return ok
}

// ---- the tree

function ancestor(r: Renderable, prefix: string): Renderable | null {
  for (let p: Renderable | null = r; p; p = p.parent) if (p.id?.startsWith(prefix)) return p
  return null
}

/** Is every selectable piece of a message's body (all but its header, the box `msghead:<id>`)
 *  wholly selected? */
function bodyCovered(msg: Renderable): boolean {
  const pieces: Renderable[] = []
  const walk = (r: Renderable) => {
    if (r.id?.startsWith(MSG_HEAD)) return
    if (r.selectable) pieces.push(r)
    for (const c of r.getChildren()) walk(c)
  }
  for (const c of msg.getChildren()) walk(c)
  return pieces.every(covered)
}

/** Is all of a renderable's text selected (an empty one counts)? */
function covered(r: Renderable): boolean {
  const all = ((r as { plainText?: string }).plainText ?? "").trim()
  return !all || r.getSelectedText().trim() === all
}

/** The last screen row a renderable's selectable pieces reach (a box's padding below isn't one). */
function lastRow(r: Renderable): number {
  let row = r.y
  const walk = (c: Renderable) => {
    if (c.selectable) row = Math.max(row, c.y + c.height - 1)
    for (const d of c.getChildren()) walk(d)
  }
  walk(r)
  return row
}

/** Where a renderable sits in the tree: its index under each ancestor, from the root down. */
function path(r: Renderable): number[] {
  const out: number[] = []
  for (let c: Renderable = r; c.parent; c = c.parent) out.unshift(c.parent.getChildren().indexOf(c))
  return out
}

function compare(a: number[], b: number[]): number {
  for (let k = 0; k < Math.min(a.length, b.length); k++) if (a[k] !== b[k]) return a[k]! - b[k]!
  return a.length - b.length
}
