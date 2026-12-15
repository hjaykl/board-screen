// What `npm run tidy` makes of a file (bin/tidy, DEV-15391): pure, from its text to its text.
//
// Imports, one name a line in name order. Two features that each added a name to one long import line
// were the most common landing conflict (docs/proposals/hotspots.md). Now each adds a line where its
// name goes, and after a conflict both sides are kept and tidied.

import ts from "typescript"

/** The files whose imports are kept tidy, from the repo's root. */
export const SOURCES = "{src,test}/**/*.{ts,tsx}"

/** A file as tidy would have it, and what in it was left alone: "src/a.ts:12: why", the
 *  line as it is in `text`. */
export type Tidied = { path: string; text: string; left: string[] }

const NAME = /^(?:type )?([\w$]+)(?: as [\w$]+)?$/

/** The names between an import's braces, each once, in name order (case and a leading `type` don't
 *  count), or why they can't be read. A name there twice is what keeping both sides of a conflict
 *  leaves when both added it. */
function namesIn(inside: string): string[] | string {
  if (/\/[/*]/.test(inside)) return "a comment inside the braces"
  const names = inside.split(",").map((n) => n.trim().replace(/\s+/g, " "))
  if (names.at(-1) === "") names.pop() // after a trailing comma
  const odd = names.find((n) => !NAME.test(n))
  if (odd !== undefined) return `can't read ${odd ? `"${odd}"` : "an empty name"} inside the braces`
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const name = (n: string) => NAME.exec(n)![1]!
  return [...new Set(names)].sort((a, b) => order(name(a).toLowerCase(), name(b).toLowerCase()) || order(name(a), name(b)) || order(a, b))
}

/** Every `import { … } from` and `export { … } from` of two or more names, one name a line, sorted,
 *  with a trailing comma. Nothing else changes: not the statements' order, nor one of a single name.
 *  Read with TypeScript's parser, so an import inside a string (a test's) isn't taken for one. */
export function tidyImports(path: string, text: string): Tidied {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
  const left: string[] = []
  let out = ""
  let upto = 0
  for (const s of file.statements) {
    const braces = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : ts.isExportDeclaration(s) && s.moduleSpecifier ? s.exportClause : undefined
    if (!braces || !(ts.isNamedImports(braces) || ts.isNamedExports(braces)) || braces.elements.length < 2) continue
    const start = braces.getStart(file)
    // The parser carries on past a brace that isn't there (a conflict resolved by hand can lose the line it
    // was on), and what it takes for the last character is then a name's.
    const names = text[braces.end - 1] === "}" ? namesIn(text.slice(start + 1, braces.end - 1)) : "no closing brace"
    if (typeof names === "string") {
      left.push(`${path}:${(out + text.slice(upto, start)).split("\n").length}: ${names}`)
      continue
    }
    out += `${text.slice(upto, start)}{\n${names.map((n) => `  ${n},\n`).join("")}}`
    upto = braces.end
  }
  return { path, text: out + text.slice(upto), left }
}
