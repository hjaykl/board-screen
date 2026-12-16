// Which issues a PR links, and how (DEV-12726, src/pr-link.ts): Linear's words, the key in the title
// or branch, the branch itself, and never a board key.
import {
  expect,
  test,
} from "bun:test"
import {
  allMerged,
  linksOf,
  prList,
  prListLabel,
} from "../src/pr-link"

const ISSUES = [
  { id: "9", linear: "ENG-482", branch: "eng-482-add-a-retry" },
  { id: "10", linear: "ENG-5", branch: null },
  { id: "11", linear: null, branch: "rename-the-config-keys" },
]
const pr = (o: { title?: string; head?: string; body?: string }) => ({ title: "Tidy up", head: "sam/tidy", body: "", ...o })
const links = (o: { title?: string; head?: string; body?: string }) => linksOf(pr(o), ISSUES).map((l) => `${l.id} ${l.how} ${l.via}`)

test("the key in the title or the branch closes it, any case, never part of a longer key", () => {
  expect(links({ title: "ENG-482 Add a retry" })).toEqual(["9 close ENG-482"])
  expect(links({ head: "jacob/eng-482-add-a-retry" })).toEqual(["9 close ENG-482"])
  expect(links({ title: "ENG-4821 and XENG-482 and ENG-50" })).toEqual([])
})

test("Linear's words: closing, referring, and skip; a closing word outranks a referring one, either the title", () => {
  expect(links({ body: "Fixes ENG-482" })).toEqual(["9 close ENG-482"])
  expect(links({ body: "closes: ENG-482, ENG-5" })).toEqual(["9 close ENG-482", "10 close ENG-5"])
  expect(links({ body: "Resolves ENG-482 and ENG-5" })).toEqual(["9 close ENG-482", "10 close ENG-5"])
  expect(links({ body: "Fixes https://linear.app/acme/issue/ENG-482/add-a-retry" })).toEqual(["9 close ENG-482"])
  // As a Markdown link, as PR bodies often have it (review 1).
  expect(links({ body: "Fixes [ENG-482](https://linear.app/acme/issue/ENG-482/add-a-retry), [ENG-5](https://linear.app/acme/issue/ENG-5)" })).toEqual(["9 close ENG-482", "10 close ENG-5"])
  expect(links({ body: "Part of [ENG-482](https://linear.app/acme/issue/ENG-482)" })).toEqual(["9 ref ENG-482"])
  for (const w of ["Part of", "ref", "Relates to", "contributes to", "Towards"]) expect(links({ body: `${w} ENG-482` })).toEqual(["9 ref ENG-482"])
  expect(links({ title: "ENG-482 Add a retry", body: "Part of ENG-482" })).toEqual(["9 ref ENG-482"])
  expect(links({ body: "Part of ENG-482. Fixes ENG-482" })).toEqual(["9 close ENG-482"])
  expect(links({ title: "ENG-482 Add a retry", head: "eng-482-add-a-retry", body: "skip ENG-482" })).toEqual([])
  expect(links({ title: "ENG-482", body: "ignore eng-482" })).toEqual([])
  // The key alone in the description links nothing (Linear wants a word there), nor a word in the middle of another.
  expect(links({ body: "See ENG-482 for why" })).toEqual([])
  expect(links({ body: "prefix ENG-482" })).toEqual([])
})

test("a head branch that is an issue's branch closes it; a board key links nothing", () => {
  expect(links({ head: "rename-the-config-keys" })).toEqual(["11 close rename-the-config-keys"])
  expect(links({ head: "rename-the-config-keys-2" })).toEqual([])
  // DEV-9 is the board's key for the issue carrying ENG-482: no issue carries it as a Linear key.
  expect(links({ title: "DEV-9 Add a retry", head: "dev-9-add-a-retry", body: "Fixes DEV-9, DEV-11" })).toEqual([])
})

test("lists of PR numbers", () => {
  expect(prList("14,21, 21,x,0")).toEqual([14, 21])
  expect(prList(null)).toEqual([])
  expect(prListLabel([14, 21, 14])).toBe("14,21")
  expect(prListLabel([])).toBeNull()
  expect(allMerged([14, 21], [21])).toBe(false)
  expect(allMerged([14, 21], [21, 14])).toBe(true)
  expect(allMerged([], [])).toBe(false)
})
