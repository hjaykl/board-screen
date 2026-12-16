// When an agent's transcript last had something written to it (DEV-15691): the `timestamp` of its
// last entry that has one, read from the end of the file. Not the file's time: something touches an
// open Claude session's file about once an hour without writing to it (seen on idle sessions, the
// size unchanged), and a hung agent's stuck mark cleared by itself each time. Claude's entries and
// pi's both carry an ISO `timestamp`; a few of Claude's trailing ones (`mode`, `last-prompt`,
// `data-flow-records`) have none and are passed over.

import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
} from "node:fs"

const FIRST = 64 << 10
/** One entry (a tool's output) can be large; past this much of the end, it says nothing. */
const MOST = 8 << 20

/** The time (ms) of the last entry with a `timestamp` in `text`, a run of JSON lines; `whole` says
 *  whether `text` starts at an entry's start, else its first line is a piece and is skipped. */
export function lastStamp(text: string, whole: boolean): number | null {
  const lines = text.split("\n")
  for (let i = lines.length - 1; i >= (whole ? 0 : 1); i--) {
    const line = lines[i]!.trim()
    if (!line) continue
    let e: unknown
    try {
      e = JSON.parse(line)
    } catch {
      continue // cut short while it was written
    }
    const at = typeof e === "object" && e !== null ? (e as { timestamp?: unknown }).timestamp : undefined
    const t = typeof at === "string" ? Date.parse(at) : NaN
    if (!Number.isNaN(t)) return t
  }
  return null
}

/** The time (ms) of the file's last entry with a `timestamp`, null when there is none or it can't be
 *  read. Reads only the end, more of it while it finds none. */
export function lastEntryAt(file: string): number | null {
  let fd: number
  try {
    fd = openSync(file, "r")
  } catch {
    return null
  }
  try {
    const size = fstatSync(fd).size
    for (let n = FIRST; ; n *= 2) {
      const len = Math.min(n, size, MOST)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, size - len)
      const t = lastStamp(buf.toString("utf8"), len === size)
      if (t !== null || len === size || len === MOST) return t
    }
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}
