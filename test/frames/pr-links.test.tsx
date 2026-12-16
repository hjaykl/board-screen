// PRs linked by their Linear key or branch (DEV-12726): the Needs-you row asking whether a merged PR
// finishes an issue, answered by enter on it, and the links' lines in the thread.
import {
  expect,
  test,
} from "bun:test"
import { message } from "../fakes"
import {
  acting,
  ago,
  filled,
  HOUR,
  old,
} from "./screen"

test("a merged PR that closes an issue not at review=pr is a Needs-you row, and enter on it is its yes/no", async () => {
  const made = filled()
  made.store.put(old("9", "Add a retry", { project: "screen", status: "progress", linear: "ENG-482", pr: "21", "pr.merged": "21", "pr.ask": "21", "pr.ask.at": ago(2 * HOUR) }))
  const answered: string[] = []
  made.actions.answerMerged = async (i, yes) => (answered.push(`${i.key} ${yes}`), { text: yes ? `${i.key} is Done` : `${i.key} stays as it is` })
  const s = await acting(made)
  const home = await s.press()
  expect(home).toMatch(/DEV-9 +Add a retry +◇ PR #21 merged and closes ENG-482: Done\? · enter/)
  expect(await s.press("return")).toContain("? PR #21 merged and closes ENG-482: is DEV-9 Done?")
  expect(await s.press("n")).toContain("› DEV-9 stays as it is")
  expect(await s.press("return", "y")).toContain("› DEV-9 is Done")
  expect(answered).toEqual(["DEV-9 false", "DEV-9 true"])
  s.end()
})

test("the thread says what was linked, how, and what became of it", async () => {
  const made = filled()
  made.store.put(old("9", "Add a retry", { project: "screen", status: "progress", linear: "ENG-482", pr: "21", "pr.ref": "22" }))
  const pr = (n: number, event: string, o: Record<string, string> = {}) => ({ author: "runner", kind: "pr", event, pr: String(n), url: `https://github.com/acme/app/pull/${n}`, ...o })
  made.store.put(message("90", "9", "**PR #21 by sam is linked to this issue**", pr(21, "linked", { by: "sam", link: "close", via: "ENG-482" }), { createdAt: ago(HOUR) }))
  made.store.put(message("91", "9", "**PR #22 by lee is linked to this issue**", pr(22, "linked", { by: "lee", link: "ref", via: "ENG-482" }), { createdAt: ago(HOUR) }))
  made.store.put(message("92", "9", "**PR #23 was closed without merging**", pr(23, "unlinked", { link: "close", via: "ENG-482" }), { createdAt: ago(HOUR) }))
  made.store.put(message("93", "9", "**PR #22 was merged by lee**", pr(22, "merged", { by: "lee", link: "ref", via: "ENG-482" }), { createdAt: ago(HOUR) }))
  const s = await acting(made)
  const f = await s.press("/", ..."DEV-9", "return", "return")
  expect(f).toContain("◇ PR #21 by sam is linked (ENG-482)")
  expect(f).toContain("◇ PR #22 by lee is linked (ENG-482, without closing it)")
  expect(f).toContain("✕ PR #23 closed without merging: no longer linked")
  expect(f).toContain("◇ PR #22 merged by lee: it only referred to this")
  s.end()
})
