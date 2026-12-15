// The callers file (~/.config/vb/callers.env, DEV-12709): one `name=secret` line per caller, the file
// bin/board-screen and vb-as read a secret from. On the lab's board the secrets were made by hand and
// kept in its repo; a local board's are made here, the first time, straight into the file (mode 600),
// and never printed: nothing here returns a secret to anyone but the server that checks them.

import { randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { dirname } from "node:path"

/** The callers in the file, by name, each with its secret; none when there's no file. */
export function readCallers(path: string): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(path)) return out
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Za-z][\w-]*)=(\S+)\s*$/)
    if (m) out.set(m[1]!, m[2]!)
  }
  return out
}

/** Gives each of `names` the file lacks a new secret, appended, so a caller already there keeps its own
 *  (another board's, the lab's, say: setup never replaces one). The file and its folder are made only
 *  for this user. Returns the names it added. */
export function ensureCallers(path: string, names: string[]): string[] {
  const have = readCallers(path)
  const add = [...new Set(names)].filter((n) => !have.has(n))
  if (!add.length) return []
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const before = existsSync(path) ? readFileSync(path, "utf8") : ""
  const lines = add.map((n) => `${n}=${randomBytes(32).toString("base64url")}`)
  writeFileSync(path, `${before}${before && !before.endsWith("\n") ? "\n" : ""}${lines.join("\n")}\n`, { mode: 0o600 })
  chmodSync(path, 0o600) // a file that was there keeps its mode otherwise
  return add
}

/** Who sends each secret: the lookup the server checks a request's bearer token against. A secret
 *  shorter than 32 characters, or two callers with one secret, is refused, as the lab's board does. */
export function secretsToNames(callers: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [name, secret] of callers) {
    if (secret.length < 32) throw new Error(`the caller ${name}'s secret is too short: 32 characters or more`)
    if (out.has(secret)) throw new Error(`the caller ${name} has the same secret as ${out.get(secret)}`)
    out.set(secret, name)
  }
  return out
}
