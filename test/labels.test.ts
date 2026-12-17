// docs/board.md is the board's vocabulary written out for people; src/labels.ts is the same for the
// code (DEV-10486). This keeps them one list: a label or reply kind the code names, the doc names.

import {
  expect,
  test,
} from "bun:test"
import { readFileSync } from "node:fs"
import * as labels from "../src/labels"
import {
  labelFits,
  labelText,
} from "../src/labels"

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

// ---- DEV-15399: name order, so two features that each add a label don't both add it at the end

const source = readFileSync(new URL("../src/labels.ts", import.meta.url), "utf8")
/** Name order, as `npm run tidy` has it for imports: case doesn't count. */
const before = (a: string, b: string) => a.toLowerCase() < b.toLowerCase()
/** Where each of `names` that comes after one it should come before goes: none when they're in order. */
const misplaced = (names: string[], where: string) =>
  names.flatMap((n, i) => {
    const next = names.slice(0, i).find((m) => before(n, m))
    return next ? [`${n} goes before ${next} in ${where}`] : []
  })
/** The sections of constants, by title: their comments, each with the constants under it. */
const sections = source
  .split(/^\/\/ ---- /m)
  .slice(1)
  .map((s) => ({
    title: s.slice(0, s.indexOf("\n")),
    blocks: s.split(/^(?=\/\*\*)/m).slice(1).map((b) => [...b.matchAll(/^export const (\w+)/gm)].map((m) => m[1]!)).filter((names) => names.length),
  }))
  .filter((s) => s.title !== "a label's value") // what a value may hold: code, not a list
/** Placed by another's name: STAGES is above REVIEWS, which is made of it. */
const PLACED: Record<string, string> = { STAGES: "REVIEWS" }

test("the constants of each section are in name order, each under its comment", () => {
  expect(sections.map((s) => s.title.split(/[;:(]/)[0]!.trim())).toEqual(["an issue's labels", "a to-do's root", "a suggestion's root", "a project's root", "the lead's root", "a reply's labels", "the daily log", "values, where a label has few", "groups that come and go together"])
  expect(sections.flatMap((s) => s.blocks).flat().length).toBe(Object.values(labels).filter((v) => typeof v === "string" || typeof v === "object").length)
  expect(sections.flatMap((s) => misplaced(s.blocks.map(([first]) => PLACED[first!] ?? first!), s.title))).toEqual([])
  expect(sections.flatMap((s) => s.blocks.flatMap((b) => misplaced(b, `${s.title}, under the comment it shares with ${b[0]} (or give it its own)`)))).toEqual([])
})

test("the kinds of reply are in name order", () => {
  expect(misplaced(Object.keys(labels.KINDS), "KINDS")).toEqual([])
})

// ---- DEV-11367: what a label's value may hold

test("text becomes one line, at most 256 characters, that the board takes", () => {
  expect(labelText("  Allow this?\n  1. Yes\r\n\t2. No  ")).toBe("Allow this? 1. Yes 2. No")
  expect(labelText("bell\x07 and sep\x7f\x9bend")).toBe("bell and sep end")
  expect(labelText("\n \n")).toBe("")
  const long = labelText("word ".repeat(100))
  expect(long.length).toBeLessThanOrEqual(256)
  expect(long.endsWith("word…")).toBe(true)
  expect(labelFits(long)).toBe(true)
  expect(labelText("a".repeat(256))).toBe("a".repeat(256))
  expect(labelText("abcdefgh", 5)).toBe("abcd…")
})

test("a cut never splits a character in two, and a lone surrogate goes", () => {
  const cut = labelText("a".repeat(254) + "😀😀😀")
  expect(cut).toBe("a".repeat(254) + "…")
  expect(labelFits(cut)).toBe(true)
  expect(labelText("x\uD800y")).toBe("xy")
})

test("labelFits says what the board refuses", () => {
  expect(labelFits("a".repeat(256))).toBe(true)
  expect(labelFits("a".repeat(257))).toBe(false)
  expect(labelFits("two\nlines")).toBe(false)
  expect(labelFits("tab\there")).toBe(false)
  expect(labelFits("lone \uDC00")).toBe(false)
  expect(labelFits("emoji 😀 ok")).toBe(true)
})
