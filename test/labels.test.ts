// docs/board.md is the board's vocabulary written out for people; src/labels.ts is the same for the
// code (DEV-10486). This keeps them one list: a label or reply kind the code names, the table names.

import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import * as labels from "../src/labels"

const doc = readFileSync(new URL("../docs/board.md", import.meta.url), "utf8")
const named = (s: string) => doc.includes(`\`${s}\``) || doc.includes(`\`${s}=`) || doc.includes(` ${s}=`)

test("docs/board.md names every label", () => {
  const names = Object.values(labels).filter((v) => typeof v === "string") as string[]
  expect(names.length).toBeGreaterThan(50)
  expect(names.filter((n) => !named(n))).toEqual([])
})

test("docs/board.md names every kind of reply", () => {
  expect(Object.values(labels.KINDS).filter((k) => !new RegExp(`kind=${k}(?![\\w-])`).test(doc))).toEqual([])
})

test("no two labels share a name", () => {
  const names = Object.values(labels).filter((v) => typeof v === "string") as string[]
  expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
})
