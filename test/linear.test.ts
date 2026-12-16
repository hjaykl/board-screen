// What is read from Linear (src/linear.ts), paged, the key, and the back-off, over a fake API
// (test/fake-linear.ts).

import {
  expect,
  test,
} from "bun:test"
import {
  KEY_MISSING,
  KEY_REFUSED,
  keychainKey,
  Linear,
  LINEAR_BACK_OFF,
  LinearError,
  linearRef,
  LOOK_MARGIN,
} from "../src/linear"
import {
  at,
  CANCELED,
  type FakeHistory,
  fakeIssue,
  FakeLinearApi,
  SAM,
  STARTED,
  uuid,
} from "./fake-linear"

const trouble = (p: Promise<unknown>) => p.then(() => null, (e: LinearError) => ({ trouble: e.trouble, message: e.message, first: e.first }))

test("a key, a link or a UUID names an issue; anything else doesn't", () => {
  expect(linearRef("ENG-482")).toBe("ENG-482")
  expect(linearRef(" eng-482 ")).toBe("ENG-482")
  expect(linearRef("https://linear.app/acme/issue/ENG-482/fix-the-thing")).toBe("ENG-482")
  expect(linearRef("https://linear.app/acme/issue/eng-482")).toBe("ENG-482")
  expect(linearRef("https://linear.app/acme/issue/ENG-482?x=1")).toBe("ENG-482")
  expect(linearRef("2A5C1E3F-0000-4000-8000-000000000001")).toBe("2a5c1e3f-0000-4000-8000-000000000001")
  for (const no of ["", "ENG", "482", "eng 482", "https://example.com/issue/ENG-1", "https://linear.app/acme/project/x-1"]) expect(linearRef(no)).toBeNull()
})

test("an issue comes with all its comments, oldest first, and its children, past 50 of each", async () => {
  const api = new FakeLinearApi()
  const parent = fakeIssue(1, { description: "The thing", project: { id: "p1", name: "Payments v2" } })
  api.issues.push(fakeIssue(1000), parent, ...Array.from({ length: 53 }, (_, k) => fakeIssue(100 + k, { parent: parent.id })))
  for (let k = 0; k < 120; k++) api.comments.push({ id: `c${k}`, issueId: parent.id, body: `comment ${k}`, createdAt: at(k), user: k % 2 ? SAM : null })
  api.comments.push({ id: "elsewhere", issueId: uuid(1000), body: "not this one", createdAt: at(5) })

  const i = await api.linear().issue("https://linear.app/acme/issue/eng-1/the-thing")
  expect(api.calls[0]).toMatchObject({ name: "LinearIssue", variables: { id: "ENG-1" }, auth: "lin_api_test" })
  expect(i).toMatchObject({ id: parent.id, identifier: "ENG-1", title: "Issue 1", description: "The thing", branchName: "jacob/eng-1-issue-1", state: STARTED, assignee: { id: SAM.id, name: "sam" }, team: { key: "ENG" }, project: { id: "p1", name: "Payments v2" }, parent: null })
  expect(i.comments.map((c) => c.id)).toEqual(Array.from({ length: 120 }, (_, k) => `c${k}`))
  expect(i.comments[0]).toEqual({ id: "c0", issueId: parent.id, body: "comment 0", createdAt: at(0), by: null })
  expect(i.comments[1]!.by).toEqual({ id: SAM.id, name: "sam" })
  expect(i.children.map((c) => c.identifier).sort()).toEqual(Array.from({ length: 53 }, (_, k) => `ENG-${100 + k}`).sort())
  // The later pages ask by its UUID: the key it was asked by may change (a team move).
  expect(api.calls.filter((c) => c.name === "LinearIssueComments").map((c) => c.variables)).toEqual([{ id: parent.id, after: "50" }, { id: parent.id, after: "100" }])
  expect(api.calls.filter((c) => c.name === "LinearIssueChildren").map((c) => c.variables)).toEqual([{ id: parent.id, after: "50" }])

  const child = await api.linear().issue("ENG-100")
  expect(child.parent).toMatchObject({ id: parent.id, identifier: "ENG-1" })
})

test("an issue Linear hasn't got, or something that names none, says so", async () => {
  const api = new FakeLinearApi()
  expect(await trouble(api.linear().issue("ENG-9"))).toEqual({ trouble: "notFound", message: "Linear has no ENG-9, or its key can't see that team", first: false })
  expect(await trouble(api.linear().issue("not an issue"))).toMatchObject({ trouble: "bad" })
  expect(api.calls.length).toBe(1) // what names nothing isn't sent
})

test("a page that fails fails the whole read: no half answer", async () => {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(1))
  for (let k = 0; k < 60; k++) api.comments.push({ id: `c${k}`, issueId: uuid(1), body: "", createdAt: at(k) })
  api.fail = (c) => (c.name === "LinearIssueComments" ? new Error("socket hang up") : undefined)
  expect(await trouble(api.linear().issue("ENG-1"))).toMatchObject({ trouble: "unreachable", message: "couldn't reach Linear: socket hang up" })
  api.fail = (c) => (c.name === "LinearIssueComments" ? new Response("oops", { status: 502 }) : undefined)
  expect(await trouble(api.linear().issue("ENG-1"))).toMatchObject({ trouble: "unreachable" })
})

// ---- the look

const entry = (id: string, n: number, more: Partial<FakeHistory> = {}): FakeHistory => ({ id, createdAt: at(n), updatedAt: at(n), actor: SAM, ...more })

test("the look reads more than 50 issues and comments, every page, and a missing issue is missing", async () => {
  const api = new FakeLinearApi()
  api.issues.push(...Array.from({ length: 75 }, (_, k) => fakeIssue(k + 1)))
  api.issues[3]!.state = CANCELED
  api.issues[3]!.history = [entry("h-cancel", 500, { fromState: STARTED, toState: CANCELED })]
  for (let k = 0; k < 130; k++) api.comments.push({ id: `c${k}`, issueId: uuid((k % 75) + 1), body: `c ${k}`, createdAt: at(100 + k), user: SAM })
  api.comments.push({ id: "old", issueId: uuid(1), body: "before since", createdAt: at(50) })
  api.comments.push({ id: "other", issueId: uuid(900), body: "another issue's", createdAt: at(300) })

  const ids = [...api.issues.map((i) => i.id), uuid(999)] // 999: deleted, or out of the key's teams
  const look = await api.linear().look(ids, at(60))
  expect(look.issues.size).toBe(75)
  expect(look.missing).toEqual([uuid(999)])
  expect(look.issues.get(uuid(4))).toMatchObject({ identifier: "ENG-4", state: CANCELED, assignee: { name: "sam" } })
  expect(look.issues.get(uuid(4))!.history).toMatchObject([{ id: "h-cancel", fromState: STARTED, toState: CANCELED, actor: { name: "sam" }, updatedDescription: false }])
  expect(look.comments.map((c) => c.id)).toEqual(Array.from({ length: 130 }, (_, k) => `c${k}`)) // oldest first, none before since
  expect(look.comments[7]).toMatchObject({ issueId: uuid(8), by: { name: "sam" } })
  expect(api.calls.filter((c) => c.name === "LinearLook").map((c) => c.variables.after ?? null)).toEqual([null, "50"])
  expect(api.calls.filter((c) => c.name === "LinearComments").map((c) => c.variables.after ?? null)).toEqual([null, "50", "100"])
  expect(api.calls.find((c) => c.name === "LinearComments")!.variables).toMatchObject({ since: at(60), ids })
})

test("history pages on while a whole page is newer than since, and only what's newer comes back", async () => {
  const api = new FakeLinearApi()
  // 25 entries, one a minute; an old entry updated late (an entry grows) counts by its updatedAt.
  const history = Array.from({ length: 25 }, (_, k) => entry(`h${k}`, k))
  history[0] = entry("h0", 0, { updatedAt: at(40), toTitle: "Renamed" })
  api.issues.push(fakeIssue(1, { history }), fakeIssue(2, { history: [entry("x", 1)] }))

  const look = await api.linear().look([uuid(1), uuid(2)], at(12))
  // Newest first by updatedAt: h0 (40), h24 … h13; the page of h15…h6 runs past since, so no third page.
  expect(look.issues.get(uuid(1))!.history.map((h) => h.id)).toEqual(["h0", ...Array.from({ length: 12 }, (_, k) => `h${24 - k}`)])
  expect(look.issues.get(uuid(1))!.history[0]).toMatchObject({ toTitle: "Renamed" })
  expect(api.calls.filter((c) => c.name === "LinearHistory").map((c) => c.variables)).toEqual([{ id: uuid(1), after: "10" }])
  expect(look.issues.get(uuid(2))!.history).toEqual([])

  // A since before everything reads every page.
  api.calls = []
  expect((await api.linear().look([uuid(1)], at(-10))).issues.get(uuid(1))!.history.length).toBe(25)
  expect(api.calls.filter((c) => c.name === "LinearHistory").map((c) => c.variables.after)).toEqual(["10", "20"])
})

test("a look is whole as of Linear's clock at its first answer, less the margin, not at a later page's (DEV-14179)", async () => {
  const api = new FakeLinearApi()
  api.issues.push(...Array.from({ length: 60 }, (_, k) => fakeIssue(k + 1)))
  let minute = 30
  api.clock = () => at(minute++) // each answer a minute after the last
  const look = await api.linear().look(api.issues.map((i) => i.id), at(0))
  expect(look.asOf).toBe(new Date(Date.parse(at(30)) - LOOK_MARGIN).toISOString())
  // An answer with no Date header: this machine's clock.
  api.clock = () => "not a time"
  const local = await api.linear({ now: () => Date.parse(at(90)) }).look([uuid(1)], at(0))
  expect(local.asOf).toBe(new Date(Date.parse(at(90)) - LOOK_MARGIN).toISOString())
})

test("a comment by someone outside the workspace, through an integration, is theirs; else the integration's", async () => {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(1))
  const bot = { id: "bot-1", name: "Intercom" }
  api.comments.push({ id: "c1", issueId: uuid(1), body: "From a customer", createdAt: at(5), externalUser: { id: "ext-1", name: "Pat Jones", displayName: "pat" }, botActor: bot }, { id: "c2", issueId: uuid(1), body: "Synced", createdAt: at(6), botActor: bot })
  const look = await api.linear().look([uuid(1)], at(0))
  expect(look.comments.map((c) => c.by)).toEqual([{ id: "ext-1", name: "pat" }, { id: "bot-1", name: "Intercom" }])
  expect((await api.linear().issue("ENG-1")).comments.map((c) => c.by?.name)).toEqual(["pat", "Intercom"])
})

test("a look of nothing asks nothing, and a look that fails on any page fails", async () => {
  const api = new FakeLinearApi()
  expect(await api.linear().look([], at(0))).toEqual({ issues: new Map(), missing: [], comments: [], asOf: at(0) })
  expect(api.calls).toEqual([])

  api.issues.push(...Array.from({ length: 60 }, (_, k) => fakeIssue(k + 1)))
  api.fail = (c) => (c.name === "LinearLook" && c.variables.after ? new Error("offline") : undefined)
  expect(await trouble(api.linear().look(api.issues.map((i) => i.id), at(0)))).toMatchObject({ trouble: "unreachable" })
  api.fail = (c) => (c.name === "LinearComments" ? Response.json({ errors: [{ message: "Argument Validation Error", extensions: { code: "INVALID_INPUT" } }] }, { status: 400 }) : undefined)
  expect(await trouble(api.linear().look([uuid(1)], at(0)))).toEqual({ trouble: "failed", message: "Linear said: Argument Validation Error", first: false })
})

// ---- the key and the back-offs

test("no key: said once, backed off from, and read again after the wait", async () => {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(1))
  let now = 1_000_000
  let key: string | null = null
  const linear = new Linear({ fetch: api.fetch, readKey: async () => key, url: () => "x", now: () => now })
  expect(await trouble(linear.issue("ENG-1"))).toEqual({ trouble: "key", message: KEY_MISSING, first: true })
  expect(await trouble(linear.issue("ENG-1"))).toEqual({ trouble: "key", message: KEY_MISSING, first: false })
  expect(linear.problems()).toEqual([KEY_MISSING])
  expect(api.calls).toEqual([]) // Linear was never asked
  key = "lin_api_new"
  now += LINEAR_BACK_OFF.key.first - 1
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "key", first: false }) // still waiting
  now += 1
  expect(linear.problems()).toEqual([KEY_MISSING]) // a key's trouble stays said until a call works
  expect((await linear.issue("ENG-1")).identifier).toBe("ENG-1")
  expect(api.calls[0]!.auth).toBe("lin_api_new")
  expect(linear.problems()).toEqual([])
})

test("a refused key: backed off from, the wait doubling, and the keychain read again", async () => {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(1))
  let now = 1_000_000
  let reads = 0
  const linear = new Linear({ fetch: api.fetch, readKey: async () => `key${++reads}`, url: () => "x", now: () => now })
  const refused = () => Response.json({ errors: [{ message: "Authentication required, not authenticated", extensions: { code: "AUTHENTICATION_ERROR" } }] }, { status: 401 })
  api.fail = refused
  expect(await trouble(linear.look([uuid(1)], at(0)))).toEqual({ trouble: "key", message: KEY_REFUSED, first: true })
  expect(linear.problems()).toEqual([KEY_REFUSED])
  now += LINEAR_BACK_OFF.key.first
  expect(await trouble(linear.look([uuid(1)], at(0)))).toMatchObject({ trouble: "key", first: false })
  expect(api.calls.map((c) => c.auth)).toEqual(["key1", "key2"])
  now += LINEAR_BACK_OFF.key.first // the wait doubled: not yet
  expect(await trouble(linear.look([uuid(1)], at(0)))).toMatchObject({ trouble: "key" })
  expect(api.calls.length).toBe(2)
  now += LINEAR_BACK_OFF.key.first
  api.fail = () => undefined
  expect((await linear.look([uuid(1)], at(0))).issues.size).toBe(1)
  expect(linear.problems()).toEqual([])
})

test("a key taken without data ends its block: not still said refused, and the next refusal is a first (DEV-14314)", async () => {
  const api = new FakeLinearApi()
  let now = 1_000_000
  let reads = 0
  const linear = new Linear({ fetch: api.fetch, readKey: async () => `key${++reads}`, url: () => "x", now: () => now })
  const refused = () => Response.json({ errors: [{ message: "Authentication required, not authenticated", extensions: { code: "AUTHENTICATION_ERROR" } }] }, { status: 401 })
  api.fail = refused
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "key", first: true })
  now += LINEAR_BACK_OFF.key.first
  api.fail = () => new Response("bad gateway", { status: 502 })
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "unreachable" })
  expect(linear.problems()).toEqual([KEY_REFUSED]) // a 5xx says nothing of the key
  api.fail = () => undefined
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "notFound" }) // the new key is taken: ENG-1 just isn't there
  expect(linear.problems()).toEqual([])
  api.fail = refused
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "key", first: true })
  now += LINEAR_BACK_OFF.key.first // the wait starts again from the first, not doubled
  api.fail = () => Response.json({ errors: [{ message: "Something else", extensions: { code: "INTERNAL" } }] }, { status: 400 })
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "failed" })
  expect(linear.problems()).toEqual([])
})

test("a rate limit ends at any answer that isn't one, data or not: the next is a first", async () => {
  const api = new FakeLinearApi()
  let now = Date.UTC(2026, 11, 15, 14, 0)
  const linear = api.linear({ now: () => now })
  const limited = () => Response.json({ errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] }, { status: 429 })
  api.fail = limited
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "rate", first: true })
  now += LINEAR_BACK_OFF.rate.first
  api.fail = () => undefined
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "notFound" })
  api.fail = limited
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "rate", first: true })
  expect(api.calls.length).toBe(3)
  now += LINEAR_BACK_OFF.rate.first // not doubled
  api.fail = () => undefined
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "notFound" })
})

test("a rate limit: back when Retry-After says, else at the window's reset, else a minute", async () => {
  const api = new FakeLinearApi()
  api.issues.push(fakeIssue(1))
  let now = Date.UTC(2026, 11, 15, 14, 0)
  const linear = api.linear({ now: () => now })
  const limited = (headers: Record<string, string>) => () => Response.json({ errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] }, { status: 429, headers })
  api.fail = limited({ "Retry-After": "120" })
  const e = await trouble(linear.issue("ENG-1"))
  expect(e).toMatchObject({ trouble: "rate", first: true })
  expect(e!.message).toStartWith("Linear's rate limit · back ")
  expect(linear.problems()).toEqual([e!.message])
  now += 119_000
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "rate", first: false })
  expect(api.calls.length).toBe(1)
  now += 1000
  expect(linear.problems()).toEqual([]) // a rate limit is said while it lasts
  api.fail = limited({ "X-RateLimit-Requests-Reset": String(now + 600_000) })
  await trouble(linear.issue("ENG-1"))
  now += 599_000
  expect(await trouble(linear.issue("ENG-1"))).toMatchObject({ trouble: "rate" })
  expect(api.calls.length).toBe(2)
  now += 1000
  api.fail = limited({})
  await trouble(linear.issue("ENG-1"))
  expect(linear.problems().length).toBe(1)
  now += LINEAR_BACK_OFF.rate.first * 4 // met three times in a row: the wait has doubled twice
  api.fail = () => undefined
  expect((await linear.issue("ENG-1")).identifier).toBe("ENG-1")
})

test("under test the key is the variable's, and the API is an address nothing listens on", async () => {
  expect(await keychainKey()).toBe("test")
  const e = await trouble(new Linear().issue("ENG-1"))
  expect(e).toMatchObject({ trouble: "unreachable" })
})
