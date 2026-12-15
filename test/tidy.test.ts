// `npm run tidy` (src/tidy.ts, bin/tidy, DEV-15391): the rule for imports, on plain strings; the
// command on a small repo of its own, docs/keys.md included (DEV-15396); and that this repo is tidy
// (its docs/keys.md is test/keys.test.ts's).

import {
  expect,
  test,
} from "bun:test"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  SOURCES,
  tidyImports,
} from "../src/tidy"
import { keysDoc } from "../src/ui/keys"

const root = join(import.meta.dir, "..")
const tidy = (text: string) => tidyImports("a.ts", text)

/** `text` becomes `want`, with nothing left alone, and tidying that changes nothing. */
function becomes(text: string, want: string) {
  expect(tidy(text)).toEqual({ path: "a.ts", text: want, left: [] })
  expect(tidy(want).text).toBe(want)
}

test("one name a line, in name order whatever its case, with a trailing comma", () => {
  becomes(`import { b, C, a } from "./x"\n`, `import {\n  a,\n  b,\n  C,\n} from "./x"\n`)
  becomes(`import {\n  b, a\n} from "./x";\n`, `import {\n  a,\n  b,\n} from "./x";\n`)
  becomes(`export { b, a } from "./x"\n`, `export {\n  a,\n  b,\n} from "./x"\n`)
})

test("a leading `type` doesn't count in the order, and stays", () => {
  becomes(`import { type Zed, b, type Ab } from "./x"\n`, `import {\n  type Ab,\n  b,\n  type Zed,\n} from "./x"\n`)
  becomes(`import type { B, A } from "./x"\n`, `import type {\n  A,\n  B,\n} from "./x"\n`)
  becomes(`import { type, as } from "./x"\n`, `import {\n  as,\n  type,\n} from "./x"\n`)
})

test("an `as` name goes by the name it imports", () => {
  becomes(`import { z as a, b as y } from "./x"\n`, `import {\n  b as y,\n  z as a,\n} from "./x"\n`)
  becomes(`import { type as kind, type B as A } from "./x"\n`, `import {\n  type B as A,\n  type as kind,\n} from "./x"\n`)
})

test("names that differ only in case have one order, whichever came first", () => {
  const want = `import {\n  Log,\n  log,\n} from "./x"\n`
  becomes(`import { log, Log } from "./x"\n`, want)
  becomes(`import { Log, log } from "./x"\n`, want)
})

test("a default beside the names stays where it is", () => {
  becomes(`import x, { b, a } from "./x"\n`, `import x, {\n  a,\n  b,\n} from "./x"\n`)
})

test("a name both sides of a conflict added is kept once", () => {
  becomes(`import {\n  a,\n  c,\n  b,\n  c,\n} from "./x"\n`, `import {\n  a,\n  b,\n  c,\n} from "./x"\n`)
})

test("nothing else changes: single names, `* as`, exports of the file's own, strings, the order of statements", () => {
  for (const same of [
    `import { a } from "./x"\nimport x from "./x"\nimport * as y from "./x"\nimport "./x"\nexport * from "./x"\n`,
    `const b = 1, a = 2\nexport { b, a }\n`,
    "const s = `\nimport { b, a } from \"./x\"\n`\n",
    `// import { b, a } from "./x"\n`,
  ]) becomes(same, same)
  becomes(
    `// why\nimport { d, c } from "./z" // z\n\nimport { b, a } from "./a"\nf( 1 )\n`,
    `// why\nimport {\n  c,\n  d,\n} from "./z" // z\n\nimport {\n  a,\n  b,\n} from "./a"\nf( 1 )\n`,
  )
})

test("what it can't read is left as it is, and named by the line it is on now", () => {
  const comment = `import { b, a } from "./x"\nimport {\n  d, // why\n  c,\n} from "./y"\n`
  expect(tidy(comment)).toEqual({
    path: "a.ts",
    text: `import {\n  a,\n  b,\n} from "./x"\nimport {\n  d, // why\n  c,\n} from "./y"\n`,
    left: ["a.ts:5: a comment inside the braces"],
  })
  const conflict = `import {\n  a,\n<<<<<<< HEAD\n  c,\n=======\n  b,\n>>>>>>> issue-1\n} from "./x"\n`
  expect(tidy(conflict).text).toBe(conflict)
  expect(tidy(conflict).left).toEqual([expect.stringContaining("a.ts:1: can't read")])
})

test("an import that lost its closing brace is left as it is, and named", () => {
  for (const broken of [
    `import {\n  b,\n  a\n from "./x"\n`,
    `import {\n  b,\n  a,\nimport { join } from "node:path"\n`,
    `import {\n  b,\n  a,\nimport x from "./y"\n`,
    `import {\n  b,\n  a,\nimport {\n  d,\n  c,\n} from "./y"\n`,
    `export {\n  b,\n  a,\n from "./x"\n`,
  ]) expect(tidy(broken)).toEqual({ path: "a.ts", text: broken, left: ["a.ts:1: no closing brace"] })
  // With its `from` gone too it reads as an export of the file's own, which tidy doesn't look at.
  const own = `export {\n  b,\n  a,\nexport { c } from "./y"\n`
  expect(tidy(own).text).toBe(own)
})

/** A repo of its own with this one's bin/tidy and src/ (docs/keys.md is written from it), tidied once,
 *  and how to run its tidy. */
function tidied() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-tidy-")))
  for (const d of ["bin", "docs", "test"]) mkdirSync(join(dir, d))
  cpSync(join(root, "bin/tidy"), join(dir, "bin/tidy"))
  cpSync(join(root, "src"), join(dir, "src"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"))
  const run = () => {
    const r = Bun.spawnSync([join(dir, "bin/tidy")], { cwd: tmpdir(), timeout: 20000 })
    expect({ code: r.exitCode, err: r.stderr.toString() }).toEqual({ code: 0, err: "" })
    return r.stdout.toString()
  }
  run()
  return { dir, run }
}

test("bin/tidy writes the files that aren't tidy, names them, and changes nothing the second time", () => {
  const { dir, run } = tidied()
  writeFileSync(join(dir, "test/b.tsx"), `import { b, a } from "./x"\nimport { d, /* why */ c } from "./y"\n`)
  expect(run()).toBe("left alone: test/b.tsx:5: a comment inside the braces\ntidied test/b.tsx\n")
  expect(readFileSync(join(dir, "test/b.tsx"), "utf8")).toBe(`import {\n  a,\n  b,\n} from "./x"\nimport { d, /* why */ c } from "./y"\n`)
  expect(run()).toBe("left alone: test/b.tsx:5: a comment inside the braces\nalready tidy\n")
})

test("bin/tidy writes docs/keys.md from the table of keys, once its imports are tidied", () => {
  const { dir, run } = tidied()
  const [doc, table] = [join(dir, "docs/keys.md"), join(dir, "src/ui/keys.ts")]
  expect(readFileSync(doc, "utf8")).toBe(keysDoc())
  const was = readFileSync(table, "utf8")
  // Both sides of a conflict kept: a key each added, and the name both imported, which doesn't load as it is.
  const key = `{ label: "gh", does: "Home", keys: { gh: "home" } },`
  expect(was).toContain(key)
  expect(was).toContain("import { SCREEN_COMMANDS }")
  writeFileSync(table, was.replace(key, `${key}\n      { label: "Z", does: "a new one" },`).replace("{ SCREEN_COMMANDS }", "{ SCREEN_COMMANDS, SCREEN_COMMANDS }"))
  expect(run()).toBe("tidied src/ui/keys.ts\ntidied docs/keys.md\n")
  expect(readFileSync(doc, "utf8")).toContain("- `gh` Home\n- `Z` a new one\n")
  // A table that doesn't load leaves the doc as it is, and the imports are tidied all the same.
  const kept = readFileSync(doc, "utf8")
  writeFileSync(table, `<<<<<<< HEAD\n${was}`)
  writeFileSync(join(dir, "test/b.ts"), `import { b, a } from "./x"\n`)
  const said = run()
  expect(said).toContain("tidied test/b.ts\n")
  expect(said).toContain("left alone: docs/keys.md: can't load src/ui/keys.ts")
  expect(readFileSync(doc, "utf8")).toBe(kept)
})

test("every file in src/ and test/ is tidy", () => {
  const untidy = [...new Bun.Glob(SOURCES).scanSync(root)].sort().filter((path) => {
    const text = readFileSync(join(root, path), "utf8")
    return tidyImports(path, text).text !== text
  })
  if (untidy.length) throw new Error(`imports out of order in ${untidy.join(", ")}: run \`npm run tidy\``)
})
