// bin/tidy, `npm run tidy` (DEV-15391): writes what a script keeps in order, so nobody sorts it by hand.
// It writes only the files that change, names each one, and names what it left alone.
//
// Only for working on this repo: nothing the runner or `issue` loads may import it, or the parser it
// uses (TypeScript, a dev dependency).

import {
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
const read = (path: string) => readFileSync(join(root, path), "utf8")

/** What tidy keeps, each a list of files as they should be. Something new to keep is one more here. */
const KEPT: (() => Tidied[])[] = [
  () => [...new Bun.Glob(SOURCES).scanSync(root)].sort().map((path) => tidyImports(path, read(path))),
]

let changed = 0
for (const files of KEPT) {
  for (const { path, text, left } of files()) {
    for (const l of left) console.log(`left alone: ${l}`)
    if (text === read(path)) continue
    writeFileSync(join(root, path), text)
    console.log(`tidied ${path}`)
    changed++
  }
}
if (!changed) console.log("already tidy")
