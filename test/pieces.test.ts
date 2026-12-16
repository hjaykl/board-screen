// docs/architecture.md's "The pieces" keeps up with the code (DEV-15537): every file at the top of
// src/ and in bin/ is in a block's code list, and every path a list names is there. Its lists had
// fallen behind by twenty files, some of them described in the block's own text.
import {
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const doc = readFileSync(join(root, "docs/architecture.md"), "utf8")
const pieces = doc.slice(doc.indexOf("## The pieces"), doc.indexOf("## A request's path"))
/** The code lists' entries: a line `- \`path\``. */
const listed = [...pieces.matchAll(/^- `([^`]+)`$/gm)].map((m) => m[1]!)

test("every file at the top of src/ and in bin/ is in a block's code list", () => {
  const files = [
    ...readdirSync(join(root, "src"), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => `src/${e.name}`),
    ...readdirSync(join(root, "bin")).map((name) => `bin/${name}`),
  ]
  expect(files.filter((f) => !listed.includes(f))).toEqual([])
})

test("every path a code list names is there", () => {
  const paths = listed.filter((p) => /^(\.board|bin|rex|src)\//.test(p) && !p.includes("*"))
  expect(paths.length).toBeGreaterThan(50)
  expect(paths.filter((p) => !existsSync(join(root, p)))).toEqual([])
})
