// The board this machine uses, as ~/.config/vb/settings says (or $VB_SETTINGS): the file vb-as and
// bin/board-screen already read, `key=value` lines, `~` for the home folder. A machine that keeps its
// own board (the work laptop, DEV-12709) has one line more, `board_server=<folder>`: where its local
// board server (src/server/) keeps the board. Without it the board is elsewhere (the lab's) and
// nothing here starts a server.

import {
  existsSync,
  readFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { notUnderTest } from "../guard"

export type Settings = {
  /** The board's address, `http://127.0.0.1:<port>/api/board` for a local one. */
  url: string | null
  /** The caller the screen and the runner are (`jacob`): the board's owner. */
  me: string | null
  /** The caller vb-as gives a worker (`agent`); board-screen's agents need none (they ask `issue`). */
  worker: string | null
  /** The callers file: `name=secret` lines. */
  callers: string
  /** The local board's folder, or null when the board isn't kept on this machine. */
  server: string | null
}

const tilde = (p: string) => p.replace(/^~(?=\/|$)/, homedir())

/** The settings file's path; a test that reaches the default throws (src/guard.ts). */
export const settingsPath = () => process.env.VB_SETTINGS || notUnderTest(join(homedir(), ".config/vb/settings"), "VB_SETTINGS")

/** `key=value` lines, the last of a key winning (as bin/board-screen's `tail -1`); `#` lines skipped. */
export function parseSettings(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const m = line.match(/^([A-Za-z_][\w]*)=(.*)$/)
    if (m) out[m[1]!] = m[2]!
  }
  return out
}

/** The settings at `path`, or null when there's no such file. Without a `callers_file` line the
 *  callers file is ~/.config/vb/callers.env, wherever the settings are, as bin/board-screen has it:
 *  so settings that move (VB_SETTINGS) name theirs, as bin/board-setup's do. */
export function readSettings(path = settingsPath()): Settings | null {
  if (!existsSync(path)) return null
  const s = parseSettings(readFileSync(path, "utf8"))
  const get = (k: string) => (s[k] ? tilde(s[k]!) : null)
  return { url: get("board_url"), me: get("me"), worker: get("worker"), callers: get("callers_file") ?? notUnderTest(join(homedir(), ".config/vb/callers.env"), "VB_SETTINGS (a settings file with a callers_file line)"), server: get("board_server") }
}

/** The port and host of a local board's address; null when it isn't `http://127.0.0.1:<port>/…` or
 *  `http://localhost:<port>/…`, since the server listens on this machine only. */
export function localAddress(url: string): { port: number; path: string } | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname) || !u.port) return null
  return { port: Number(u.port), path: u.pathname.replace(/\/$/, "") || "/" }
}
