// bin/tidy, `npm run tidy` (DEV-15391): writes what a script keeps in order, so nobody sorts it by hand.
// It writes only the files that change, names each one, and names what it left alone.
//
// Only for working on this repo: nothing the runner or `issue` loads may import it, or the parser it
// uses (TypeScript, a dev dependency).

import {
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import {
  SOURCES,
  type Tidied,
  tidyImports,
} from "./tidy"

const root = join(import.meta.dir, "..")
/** A file as it is; one that isn't there yet is empty. */
const read = (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "")

/** docs/keys.md, from the table of keys. Loaded here and not at the top: after a conflict the table, or
 *  what it imports, may not load until its imports are tidied, or at all. */
async function keys(): Promise<Tidied> {
  const path = "docs/keys.md"
  try {
    const { keysDoc } = await import("./ui/keys")
    return { path, text: keysDoc(), left: [] }
  } catch (e) {
    return { path, text: read(path), left: [`${path}: can't load src/ui/keys.ts: ${e instanceof Error ? e.message : e}`] }
  }
}

/** What tidy keeps, each a list of files as they should be, in this order: the imports first, since the
 *  keys load some of them. Something new to keep is one more here. */
const KEPT: (() => Tidied[] | Promise<Tidied[]>)[] = [
  () => [...new Bun.Glob(SOURCES).scanSync(root)].sort().map((path) => tidyImports(path, read(path))),
  async () => [await keys()],
]

let changed = 0
for (const files of KEPT) {
  for (const { path, text, left } of await files()) {
    for (const l of left) console.log(`left alone: ${l}`)
    if (text === read(path)) continue
    writeFileSync(join(root, path), text)
    console.log(`tidied ${path}`)
    changed++
  }
}
if (!changed) console.log("already tidy")
