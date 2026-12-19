// Jacob's to-dos (DEV-160): on Home, made with t, finished with x, and the issues that wait on them.
import {
  expect,
  test,
} from "bun:test"
import { act } from "react"
import { type Labels } from "../fakes"
import {
  acting,
  filled,
  frame,
  old,
} from "./screen"

/** filled(), with to-dos: DEV-2 waits on DEV-9 ("Ask Sam for the API key"); DEV-10 is overdue,
 *  DEV-11 has no date. Home's rows: DEV-3, DEV-4, the to-do DEV-2 waits on, DEV-10, DEV-11, then the project. */
function withTodos(more = 0) {
  const made = filled()
  const todo: Labels = { kind: "todo", assignee: "jacob" }
  made.store.put(
    old("9", "Ask Sam for the API key", todo),
    { ...made.store.root("2"), task: { ...made.store.root("2").task!, needs: ["9"], state: "waiting" } },
    old("10", "Renew the domain", { ...todo, due: "2026-01-01" }),
    old("11", "Book the dentist", todo),
    ...Array.from({ length: more }, (_, k) => old(String(20 + k), `Spare to-do ${k}`, todo)),
  )
  return made
}
const letters = (text: string) => [...text]

test("Home: a to-do an issue waits on is in Needs you, the rest under Your to-dos (DEV-160)", async () => {
  const f = await frame(100, 24, [], withTodos())
  console.log(f)
  expect(f).toContain("● 3 need you")
  expect(f).toMatch(/● DEV-2 +Ask Sam for the API key +waits on you · x done +1h/)
  expect(f).toMatch(/Your to-dos\s*\n.*○ Renew the domain +overdue \d+d +1h\s*\n.*○ Book the dentist +1h/)
  expect(f).toMatch(/Your to-dos[^]*Projects/)
  // The issue's card says what it waits on, by the to-do's key.
  expect(await frame(120, 16, ["b"], withTodos())).toContain("DEV-2 ⊘ DEV-9")
  // On a to-do's row the bottom line has the to-do's keys.
  expect(await frame(100, 24, ["j", "j"], withTodos())).toContain("j/k move · x done · enter open · t to-do · T all to-dos")
  // No to-dos, no heading.
  expect(await frame(100, 24)).not.toContain("Your to-dos")
})

test("Your to-dos shows 5 until T shows them all (DEV-160)", async () => {
  const f = await frame(100, 30, [], withTodos(4))
  console.log(f)
  expect(f).toContain("Your to-dos  5 of 6 · T all")
  expect(f).not.toContain("Spare to-do 3")
  const all = await frame(100, 30, ["T"], withTodos(4))
  console.log(all)
  expect(all).toContain("Spare to-do 3")
  expect(all).not.toContain("5 of 6")
})

test("t on Home makes a to-do in the first team, with its date (DEV-160)", async () => {
  const made = filled()
  const f = await frame(100, 24, ["t", ...letters("Call the bank due 2099-12-20"), "return"], made)
  console.log(f)
  expect(made.store.created).toEqual([{ id: "8", text: "Call the bank", labels: { kind: "todo", assignee: "jacob", due: "2099-12-20" }, needs: [] }]) // far off, so never "due tomorrow"
  expect(f).toContain("› a to-do for you: Call the bank")
  expect(f).toMatch(/Your to-dos\s*\n.*○ Call the bank +due 20 Dec/)
  // A date that isn't one is said, and nothing is made.
  const bad = filled()
  expect(await frame(100, 24, ["t", ...letters("Call due someday"), "return"], bad)).toContain("✕ not made: due someday: a date is 2026-12-20, today or tomorrow")
  expect(bad.store.created).toEqual([])
})

test("t in a thread makes a to-do that came from its issue, in its project (DEV-160)", async () => {
  const made = filled()
  const f = await frame(100, 24, ["return", "t"], made)
  expect(f).toContain("New to-do for you in DEV · screen · from DEV-3: what to do")
  await frame(100, 24, ["return", "t", ...letters("Ask Sam"), "return"], made)
  expect(made.store.created).toEqual([{ id: "8", text: "Ask Sam", labels: { kind: "todo", assignee: "jacob", project: "screen", from: "DEV-3" }, needs: [] }])
})

test("x on the to-do an issue waits on finishes it with a note, and the issue is told (DEV-160)", async () => {
  const made = withTodos()
  const s = await acting(made)
  const asking = await s.press("j", "j", "x")
  expect(asking).toContain("Finish Ask Sam for the API key: a note, for DEV-2 and its agent (or just enter)")
  expect(asking).toContain("a note, if you like · enter finishes it · esc cancel")
  const f = await s.press(...letters("in 1Password"), "return")
  console.log(f)
  expect(made.store.posted.map((p) => [p.id, p.text])).toEqual([
    ["9", "in 1Password"],
    ["2", "Done: Ask Sam for the API key\n\nin 1Password"],
  ])
  expect(made.store.completed).toEqual(["9"])
  expect(f).toContain("› done: Ask Sam for the API key · DEV-2 was told")
  expect(f).not.toContain("waits on you")
  expect(f).toContain("● 2 need you")
  s.end()
})

test("x on a plain to-do finishes it with no note; on an issue's row it says what x is for (DEV-160)", async () => {
  const made = withTodos()
  const s = await acting(made)
  expect(await s.press("x")).toContain("› x finishes a to-do: this row isn't one")
  const f = await s.press("j", "j", "j", "x", "return")
  console.log(f)
  expect(made.store.posted).toEqual([])
  expect(made.store.completed).toEqual(["10"])
  expect(f).not.toContain("○ Renew the domain")
  s.end()
})

test("an issue's thread names the to-do it waits on; enter on it says how to finish it (DEV-160)", async () => {
  const f = await frame(100, 24, ["j", "j", "return"], withTodos())
  console.log(f)
  expect(f).toMatch(/⊘ Blocked by +DEV-9 Ask Sam for the API key · your to-do/)
  expect(await frame(100, 24, ["j", "j", "return", "r", "return"], withTodos())).toContain("› DEV-9 is a to-do of yours: x on its Home row finishes it")
})

test("enter on a to-do opens the issue it came from (DEV-160)", async () => {
  const made = withTodos()
  made.store.relabel("11", { from: "DEV-4" })
  expect(await frame(100, 24, ["j", "j", "j", "j", "return"], made)).toContain("DEV-4  Empty states")
  expect(await frame(100, 24, ["j", "j", "return"], withTodos())).toContain("DEV-2  Write the README")
  expect(await frame(100, 24, ["j", "j", "j", "return"], withTodos())).toContain("› Renew the domain: x when it's done")
})

test("x that fails says why on the bottom line, and keeps the note (DEV-160 review 1)", async () => {
  const made = withTodos()
  made.store.board.refuse("claim", "the board is read-only today")
  const s = await acting(made)
  const f = await s.press("j", "j", "x", ...letters("the key"), "return")
  console.log(f)
  expect(f).toContain("✕ DEV-9 isn't finished: the board is read-only today")
  expect(f).not.toContain("finishing")
  expect(f).toContain("the key") // still in the field, to try again
  s.end()
})

test("a to-do the board makes slowly doesn't close what was opened meanwhile (DEV-160 review 1)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.store.createTodo.bind(made.store)
  made.store.createTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  await s.press("t", ...letters("Slow"), "return", "escape", "c", ...letters("New"))
  await act(async () => answer())
  const f = await s.press()
  console.log(f)
  expect(f).toContain("New issue in DEV")
  expect(f).toMatch(/\n New +\n/)
  s.end()
})

test("t in the split's focused thread says the to-do came from its issue (DEV-160 review 1)", async () => {
  const f = await frame(100, 24, ["b", "l", "s", "tab", "t"])
  console.log(f)
  expect(f).toContain("New to-do for you in DEV · screen · from DEV-3: what to do")
})

test("a slow answer to t leaves a second t's form open with what it holds (DEV-160 review 2)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.store.createTodo.bind(made.store)
  made.store.createTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  await s.press("t", ...letters("Slow"), "return", "escape", "t", ...letters("Second"))
  await act(async () => answer())
  // A key that would act if the form had closed (not q: quitting would end the test run).
  const f = await s.press("x")
  console.log(f)
  expect(f).toContain("New to-do for you in DEV")
  expect(f).toMatch(/\n Secondx +\n/)
  s.end()
})

test("a slow answer to x leaves a second x's form open with its note (DEV-160 review 2)", async () => {
  const made = withTodos()
  let answer = () => {}
  const real = made.actions.finishTodo.bind(made.actions)
  made.actions.finishTodo = (...a) => new Promise((r) => (answer = () => r(real(...a))))
  const s = await acting(made)
  // The to-do DEV-2 waits on, then Renew the domain.
  await s.press("j", "j", "x", "return", "escape", "j", "x", ...letters("paid"))
  await act(async () => answer())
  const f = await s.press("a")
  console.log(f)
  expect(f).toContain("Finish Renew the domain")
  expect(f).toMatch(/\n paida +\n/)
  s.end()
})
