// PRs linked by their Linear key or branch (DEV-12726, src/runner/pr-links.ts): found every 5 minutes,
// linked once with nothing moved, a board key ignored; a merge that closes an issue not at review=pr
// asks Jacob, several closing PRs wait for the last, a linked one closed unmerged drops out. Real git
// with a real remote in a temporary folder (named as a GitHub URL by insteadOf, so gh's repo is read
// from it); the board, Rex and gh faked.
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { toItem } from "../src/events"
import {
  type GhRun,
  GitHub,
} from "../src/github"
import { needsYou } from "../src/model"
import { PR_FIND } from "../src/pr-link"
import { PR_POLL } from "../src/pr-state"
import { Runner } from "../src/runner"
import { rebaseAtHandOff } from "../src/runner/handoff"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
for (const k of ["GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const) process.env[k] = env[k]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-links-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, state: string
const BRANCH = "eng-482-add-a-retry"
const URL = "git@github.com:acme/app.git"
const T0 = Date.parse("2026-12-16T12:00:00Z")

beforeEach(() => {
  const dir = join(tmp, String(n++))
  repo = join(dir, "app")
  root = join(dir, "wt")
  state = join(dir, "state")
  const origin = join(dir, "origin.git")
  mkdirSync(repo, { recursive: true })
  mkdirSync(state)
  git(dir, "init", "-q", "--bare", "-b", "main", origin)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "remote", "add", "origin", URL)
  git(repo, "config", `url.${origin}.insteadOf`, URL)
  writeFileSync(join(repo, "a"), "1\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "a")
  git(repo, "push", "-q", "origin", "main")
})

/** A PR as GitHub's GraphQL gives it: open, by sam, from a branch of sam's. */
const node = (number: number, o: object = {}) => ({
  number, url: `https://github.com/acme/app/pull/${number}`, title: "Tidy up", body: "", state: "OPEN", isDraft: false, headRefName: `sam/pr-${number}`, headRefOid: "abc", baseRefName: "main", mergeable: "MERGEABLE",
  updatedAt: "2026-12-16T11:00:00Z", author: { login: "sam" }, mergedBy: null, latestReviews: { nodes: [] }, commits: { nodes: [] }, comments: { nodes: [] }, reviews: { nodes: [] },
  timelineItems: { nodes: [] }, allCommits: { totalCount: 2 }, ...o,
})

/** A gh whose repo has the PRs in `prs` (by number; change them between looks): the open ones are
 *  the open list, the merged ones the merged list, and any is read by number. */
function fakeGh() {
  const g = { prs: new Map<number, any>(), finds: 0, reads: [] as number[][] }
  const run: GhRun = async (args) => {
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    const query = args.find((a) => a.startsWith("query=")) ?? ""
    if (args[0] === "api" && args[1] === "graphql" && query.includes("pullRequests(")) {
      const merged = query.includes("[MERGED]")
      if (!merged) g.finds++
      const nodes = [...g.prs.values()].filter((p) => p.state === (merged ? "MERGED" : "OPEN"))
      return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes } } } }), stderr: "" }
    }
    if (args[0] === "api" && args[1] === "graphql") {
      const numbers = [...query.matchAll(/p(\d+): pullRequest/g)].map((m) => Number(m[1]))
      g.reads.push(numbers)
      return { code: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(numbers.map((k) => [`p${k}`, g.prs.get(k) ?? null])) } }), stderr: "" }
    }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run, set: (number: number, o: object = {}) => g.prs.set(number, node(number, o)) })
}

/** DEV-9 In Progress with Linear's ENG-482 and its branch, DEV-10 with ENG-5, in a project with pull
 *  requests on, and a runner over them. */
function board(extra: Labels = {}, gh = fakeGh(), store?: FakeStore) {
  store ??= new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "progress", agent: "claude", branch: BRANCH, linear: "ENG-482", ...extra }, { text: "Add a retry" }),
    task("10", { project: "p", status: "todo", linear: "ENG-5" }, { text: "Rename the config keys" }),
  ])
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => [],
    answer: async () => "",
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async () => {},
    github: new GitHub(gh.run),
    waits: [],
  })
  const s = store
  let t = T0
  return {
    store: s, runner, gh,
    labels: (id = "9") => s.labels(id),
    prEvents: (id = "9") => s.posted.filter((p) => p.id === id && (p.labels?.kind === "pr" || p.labels?.kind === "merged")),
    line: (p: { text: string; labels?: Record<string, string> }) => toItem(reply("e", p.text, p.labels)),
    /** A look `after` ms after the last (the look for PRs to link is due, by default), its job
     *  settled. The first waits for GitHub's start check to find the repo. */
    async look(after: number = PR_FIND.every + 1) {
      t += after
      const c = (runner as any).c
      if (!c.ghRepos.size) {
        await runner.look([], t)
        for (let i = 0; i < 500 && !c.ghRepos.size; i++) await Bun.sleep(10)
      }
      await runner.look([], t)
      await runner.polled()
    },
  }
}

test("an open PR naming ENG-482 in its title is linked once and nothing moves; a board key links nothing", async () => {
  const b = board()
  b.gh.set(21, { title: "ENG-482 Add a retry (DEV-10)" })
  await b.look()
  const [linked, ...more] = b.prEvents()
  expect(more).toEqual([])
  expect(linked!.key).toBe("pr:9:21:linked")
  expect(linked!.labels).toMatchObject({ kind: "pr", event: "linked", pr: "21", by: "sam", link: "close", via: "ENG-482" })
  expect(b.line(linked!)).toMatchObject({ type: "event", icon: "◇", line: "PR #21 by sam is linked (ENG-482)" })
  expect(b.labels()).toMatchObject({ status: "progress", pr: "21" })
  expect(b.labels()["pr.state"]).toBeUndefined() // not the runner's own
  expect(b.labels()["review"]).toBeUndefined()
  // DEV-10 is named by its board key only.
  expect(b.prEvents("10")).toEqual([])
  expect(b.labels("10").pr).toBeUndefined()
  expect(needsYou(b.store.issues())).toEqual([])

  // From then on it's read by number; the next look for new ones links it no more.
  await b.look(PR_POLL.every + 1)
  expect(b.gh.reads.at(-1)).toEqual([21])
  const finds = b.gh.finds
  await b.look()
  expect(b.gh.finds).toBe(finds + 1)
  expect(b.prEvents()).toHaveLength(1)
}, GIT_TIMEOUT)

test("looked for every 5 minutes, not every look", async () => {
  const b = board()
  await b.look()
  expect(b.gh.finds).toBe(1)
  await b.look(PR_POLL.every + 1)
  expect(b.gh.finds).toBe(1)
  await b.look(PR_FIND.every)
  expect(b.gh.finds).toBe(2)
}, GIT_TIMEOUT)

test("part of links without closing; skip links nothing; the agent's pushed branch closes", async () => {
  const b = board({}, fakeGh(), new FakeStore([
    project("1", "p", { test: "none", prs: "on" }),
    task("9", { project: "p", status: "progress", branch: BRANCH, linear: "ENG-482" }, { text: "Add a retry" }),
    task("12", { project: "p", status: "review", review: "you", branch: "rename-the-config-keys" }, { text: "Rename the config keys" }),
  ]))
  b.gh.set(22, { body: "Part of ENG-482" })
  b.gh.set(23, { title: "ENG-482 Try another way", body: "skip ENG-482" })
  b.gh.set(24, { headRefName: "rename-the-config-keys" })
  await b.look()
  expect(b.labels()).toMatchObject({ "pr.ref": "22" })
  expect(b.labels().pr).toBeUndefined()
  expect(b.line(b.prEvents()[0]!)).toMatchObject({ line: "PR #22 by sam is linked (ENG-482, without closing it)" })
  expect(b.prEvents().map((e) => e.labels?.pr)).toEqual(["22"])
  expect(b.labels("12")).toMatchObject({ pr: "24", status: "review", review: "you" })
  expect(b.line(b.prEvents("12")[0]!)).toMatchObject({ line: "PR #24 by sam is linked (rename-the-config-keys)" })
}, GIT_TIMEOUT)

test("a closing PR merged while the issue isn't its PR's asks Jacob: Done? yes moves it, no leaves it", async () => {
  const b = board()
  b.gh.set(21, { title: "ENG-482 Add a retry" })
  await b.look()
  b.gh.set(21, { title: "ENG-482 Add a retry", state: "MERGED", mergedBy: { login: "lee" } })
  await b.look(PR_POLL.every + 1)
  const merged = b.prEvents().at(-1)!
  expect(merged.key).toBe("pr:9:21:merged")
  expect(merged.labels).toMatchObject({ kind: "merged", pr: "21", by: "lee", into: "main" })
  expect(merged.text).toContain("whether it's Done is yours")
  expect(b.labels()).toMatchObject({ status: "progress", "pr.merged": "21", "pr.ask": "21" })
  const rows = needsYou(b.store.issues())
  expect(rows.map((r) => [r.issue.key, r.kind, r.msg])).toEqual([["DEV-9", "merged", "PR #21 merged and closes ENG-482: Done?"]])
  // Not read again, nor asked again.
  const reads = b.gh.reads.length
  await b.look(PR_POLL.every + 1)
  expect(b.gh.reads.length).toBe(reads)

  const actions = new Actions(b.store, new Watcher(b.store))
  expect(await actions.answerMerged(b.store.issue("9"), false, repo)).toEqual({ text: "DEV-9 stays as it is" })
  expect(b.labels()).toMatchObject({ status: "progress" })
  expect(b.labels()["pr.ask"]).toBeUndefined()
  expect(needsYou(b.store.issues())).toEqual([])
}, GIT_TIMEOUT)

test("yes to Done? is a move to Done; the question goes with it", async () => {
  const store = new FakeStore([project("1", "p", {}), task("9", { project: "p", status: "progress", linear: "ENG-482", pr: "21", "pr.merged": "21", "pr.ask": "21", "pr.ask.at": "2026-12-16T12:00:00Z" })])
  const actions = new Actions(store, new Watcher(store))
  expect(await actions.answerMerged(store.issue("9"), true, "/nowhere")).toEqual({ text: "DEV-9 is Done" })
  expect(store.labels("9").status).toBe("done")
  expect(store.labels("9")["pr.ask"]).toBeUndefined()
  expect(await actions.answerMerged(store.issue("9"), true, "/nowhere")).toEqual({ refused: "DEV-9 has no question about a merged PR" })
})

test("yes to Done? on an issue whose repo the config doesn't have asks first, as a move does (DEV-14909 review 1)", async () => {
  const store = new FakeStore([project("1", "p", {}), task("9", { project: "p", status: "progress", branch: "issue-9", repo: "typo", pr: "21", "pr.merged": "21", "pr.ask": "21", "pr.ask.at": "2026-12-16T12:00:00Z" })])
  const actions = new Actions(store, new Watcher(store))
  expect(await actions.answerMerged(store.issue("9"), true, "/nowhere", undefined, "the config has no repo `typo`")).toMatchObject({ question: expect.stringContaining("the config has no repo `typo`") })
  expect(store.labels("9").status).toBe("progress")
  expect(store.labels("9")["pr.ask"]).toBe("21")
})

test("at review=pr, several closing PRs: Done when the last merges", async () => {
  const b = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  b.gh.set(14, { title: "ENG-482 Add a retry", headRefName: BRANCH, author: { login: "hjaykl" } })
  b.gh.set(21, { body: "Fixes ENG-482" })
  await b.look()
  expect(b.labels().pr).toBe("14,21") // the runner's own first
  expect(b.prEvents().map((e) => e.key)).toEqual(["pr:9:21:linked"]) // its own isn't linked again
  expect(b.prEvents()[0]!.text).toContain("it's Done")

  b.gh.set(21, { body: "Fixes ENG-482", state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.prEvents().at(-1)!.text).toContain("It waits for PR #14")
  expect(b.labels()).toMatchObject({ status: "review", review: "pr", "pr.state": "ready", "pr.merged": "21" })
  expect(b.labels()["pr.ask"]).toBeUndefined()

  b.gh.set(14, { title: "ENG-482 Add a retry", headRefName: BRANCH, state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.prEvents().at(-1)!.key).toBe("pr:9:14:merged")
  expect(b.labels()).toMatchObject({ status: "done", "pr.state": "merged", "pr.merged": "21,14" })
}, GIT_TIMEOUT)

test("a linked PR closed without merging drops out; if what's left has merged, that finishes it", async () => {
  const b = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  b.gh.set(14, { headRefName: BRANCH })
  b.gh.set(21, { title: "ENG-482 Another way" })
  await b.look()
  expect(b.labels().pr).toBe("14,21")
  b.gh.set(14, { headRefName: BRANCH, state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ status: "review", "pr.state": "merged" }) // waits for #21
  expect(needsYou(b.store.issues())).toEqual([])

  b.gh.set(21, { title: "ENG-482 Another way", state: "CLOSED" })
  await b.look(PR_POLL.every + 1)
  const unlinked = b.prEvents().at(-1)!
  expect(unlinked.key).toBe("pr:9:21:unlinked")
  expect(b.line(unlinked)).toMatchObject({ icon: "✕", line: "PR #21 closed without merging: no longer linked" })
  expect(b.labels()).toMatchObject({ pr: "14", status: "done" })
}, GIT_TIMEOUT)

test("a linked PR closed unmerged, while the issue isn't at review=pr, just drops out", async () => {
  const b = board()
  b.gh.set(21, { title: "ENG-482 Add a retry" })
  b.gh.set(22, { body: "refs ENG-482" })
  await b.look()
  b.gh.set(21, { title: "ENG-482 Add a retry", state: "CLOSED" })
  b.gh.set(22, { body: "refs ENG-482", state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.labels().pr).toBeUndefined()
  expect(b.labels()).toMatchObject({ status: "progress", "pr.ref": "22", "pr.merged": "22" })
  expect(b.line(b.prEvents().at(-1)!)).toMatchObject({ line: "PR #22 merged by sam: it only referred to this" })
  expect(needsYou(b.store.issues())).toEqual([])
}, GIT_TIMEOUT)

test("a PR opened and merged between looks is still linked, from the merged list", async () => {
  const b = board()
  b.gh.set(25, { body: "Closes ENG-482", state: "MERGED", mergedBy: { login: "sam" }, updatedAt: new Date(T0 - 60 * 60_000).toISOString() })
  b.gh.set(26, { body: "Closes ENG-5", state: "MERGED", updatedAt: new Date(T0 - 2 * PR_FIND.back).toISOString() }) // before the first look's day
  await b.look()
  expect(b.prEvents().map((e) => e.key)).toEqual(["pr:9:25:linked", "pr:9:25:merged"])
  expect(b.labels()).toMatchObject({ pr: "25", "pr.merged": "25", "pr.ask": "25", status: "progress" })
  expect(b.prEvents("10")).toEqual([])
}, GIT_TIMEOUT)

test("a restart between a link's event and its label links it once", async () => {
  const gh = fakeGh()
  gh.set(21, { title: "ENG-482 Add a retry" })
  const first = board({}, gh)
  first.store.board.refuse("label", "the board is down", 502)
  await first.look()
  expect(first.prEvents()).toHaveLength(1)
  expect(first.labels().pr).toBeUndefined()
  first.store.board.refuse("label", null)
  const again = board({}, gh, first.store)
  await again.look()
  expect(again.labels().pr).toBe("21")
  expect(again.prEvents()).toHaveLength(1)
}, GIT_TIMEOUT)

// ---- review 1

test("Done? asks about the agent's unmerged commits when the merged PR came from another branch, not from its own", async () => {
  git(repo, "checkout", "-q", "-b", BRANCH)
  writeFileSync(join(repo, "retry"), "retry()\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "Retry the fetch")
  git(repo, "checkout", "-q", "main")
  const b = board()
  b.gh.set(21, { title: "ENG-482 Another way", state: "MERGED", mergedBy: { login: "sam" }, updatedAt: new Date(T0 - 60_000).toISOString() })
  await b.look()
  expect(b.labels()).toMatchObject({ "pr.ask": "21" })
  expect(b.labels()["pr.branch"]).toBeUndefined()
  const actions = new Actions(b.store, new Watcher(b.store))
  expect((await actions.beforeDone(b.store.issue("9"), repo))?.question).toBe(`${BRANCH} has 1 commit not on origin/main: Done anyway?`)
  expect(await actions.answerMerged(b.store.issue("9"), true, repo)).toMatchObject({ question: `${BRANCH} has 1 commit not on origin/main: Done anyway?` })
  expect(b.labels().status).toBe("progress")

  // A teammate's PR from the agent's own branch, squash-merged: that's the agent's work merged.
  const c = board({}, fakeGh(), new FakeStore([project("1", "p", { test: "none", prs: "on" }), task("9", { project: "p", status: "progress", branch: BRANCH, linear: "ENG-482" }, { text: "Add a retry" })]))
  c.gh.set(24, { headRefName: BRANCH, state: "MERGED", mergedBy: { login: "sam" }, updatedAt: new Date(T0 - 60_000).toISOString() })
  await c.look()
  expect(c.labels()).toMatchObject({ pr: "24", "pr.branch": "24", "pr.ask": "24" })
  expect(await new Actions(c.store, new Watcher(c.store)).beforeDone(c.store.issue("9"), repo)).toBeNull()
}, GIT_TIMEOUT)

test("a linked PR merging while its own PR's description is being written asks, never Done mid-opening", async () => {
  const b = board({ status: "review", review: "pr", "pr.text": "2026-12-16T11:59:00Z", "pr.sent": "2026-12-16T11:59:00Z" })
  b.gh.set(21, { title: "ENG-482 Another way" })
  await b.look()
  expect(b.labels().pr).toBe("21")
  b.gh.set(21, { title: "ENG-482 Another way", state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ status: "review", review: "pr", "pr.ask": "21", "pr.text": "2026-12-16T11:59:00Z" })
  expect(needsYou(b.store.issues()).map((r) => r.kind)).toEqual(["merged"])
}, GIT_TIMEOUT)

test("its own PR closed unmerged doesn't hold up Done: a linked PR merged asks, in either order", async () => {
  // Closed first, then the linked one merges.
  const b = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  b.gh.set(14, { headRefName: BRANCH })
  b.gh.set(21, { title: "ENG-482 Another way" })
  await b.look()
  b.gh.set(14, { headRefName: BRANCH, state: "CLOSED" })
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "14,21", "pr.state": "closed" })
  expect(b.labels()["pr.ask"]).toBeUndefined()
  b.gh.set(21, { title: "ENG-482 Another way", state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.prEvents().at(-1)!.text).not.toContain("It waits for")
  expect(b.labels()).toMatchObject({ status: "review", "pr.ask": "21", "pr.merged": "21" })
  expect(needsYou(b.store.issues()).map((r) => r.msg)).toEqual(["PR #21 merged and closes ENG-482: Done?"])

  // The linked one merges first (it waits for #14), then #14 closes.
  const c = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  c.gh.set(14, { headRefName: BRANCH })
  c.gh.set(21, { title: "ENG-482 Another way" })
  await c.look()
  c.gh.set(21, { title: "ENG-482 Another way", state: "MERGED", mergedBy: { login: "sam" } })
  await c.look(PR_POLL.every + 1)
  expect(c.labels()["pr.ask"]).toBeUndefined() // waits for #14
  c.gh.set(14, { headRefName: BRANCH, state: "CLOSED" })
  await c.look(PR_POLL.every + 1)
  expect(c.labels()).toMatchObject({ status: "review", "pr.state": "closed", "pr.ask": "21" })
}, GIT_TIMEOUT)

test("the hand-off's rebase isn't turned off by a linked PR naming its key, only by its own PR or one from its branch", async () => {
  git(repo, "branch", BRANCH)
  const runs = async (extra: Labels) => {
    const b = board({ status: "review", review: "agent", ...extra })
    return rebaseAtHandOff((b.runner as any).c, b.store.issue("9"), false)
  }
  // Tried (null is "not tried"): here there's nothing to rebase onto, but it looked.
  expect(await runs({ pr: "21" })).not.toBeNull()
  expect(await runs({ pr: "21", "pr.merged": "21" })).not.toBeNull()
  expect(await runs({ pr: "24", "pr.branch": "24" })).toBeNull()
  expect(await runs({ pr: "14", "pr.state": "ready" })).toBeNull()
}, GIT_TIMEOUT)

test("a close and the Done it finishes are one write: refused, the next look does both (DEV-15918)", async () => {
  const b = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  b.gh.set(14, { headRefName: BRANCH })
  b.gh.set(21, { title: "ENG-482 Another way" })
  await b.look()
  b.gh.set(14, { headRefName: BRANCH, state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "14,21", "pr.state": "merged", status: "review" })

  // #21 closes and the board takes no label: nothing is half written, and #21 is still read.
  b.gh.set(21, { title: "ENG-482 Another way", state: "CLOSED" })
  b.store.board.refuse("label", "not now")
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "14,21", status: "review" })
  b.store.board.refuse("label", null)
  const before = b.store.board.wrote("label").filter((w) => w.id === "9").length
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "14", status: "done" })
  const writes = b.store.board.wrote("label").filter((w) => w.id === "9").slice(before)
  expect(writes[0]).toMatchObject({ set: { pr: "14", status: "done" } })
}, GIT_TIMEOUT)

test("a linked PR's close and the Done? it leaves are one write, and its own PR's close and Done? too (DEV-15918)", async () => {
  // Not its PR's: #21 merged, #22 closes.
  const b = board()
  b.gh.set(21, { title: "ENG-482 Add a retry" })
  b.gh.set(22, { body: "Fixes ENG-482" })
  await b.look()
  b.gh.set(21, { title: "ENG-482 Add a retry", state: "MERGED", mergedBy: { login: "sam" } })
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "21,22", "pr.merged": "21" })
  expect(b.labels()["pr.ask"]).toBeUndefined()
  b.gh.set(22, { body: "Fixes ENG-482", state: "CLOSED" })
  b.store.board.refuse("label", "not now")
  await b.look(PR_POLL.every + 1)
  expect(b.labels()).toMatchObject({ pr: "21,22" })
  b.store.board.refuse("label", null)
  const before = b.store.board.wrote("label").filter((w) => w.id === "9").length
  await b.look(PR_POLL.every + 1)
  expect(b.store.board.wrote("label").filter((w) => w.id === "9").slice(before)[0]).toMatchObject({ set: { pr: "21", "pr.ask": "21" } })
  expect(needsYou(b.store.issues()).map((r) => r.msg)).toEqual(["PR #21 merged and closes ENG-482: Done?"])

  // Its own: #21 merged first, then its own #14 closes.
  const c = board({ status: "review", review: "pr", pr: "14", "pr.state": "ready", "pr.head": "abc" })
  c.gh.set(14, { headRefName: BRANCH })
  c.gh.set(21, { title: "ENG-482 Another way" })
  await c.look()
  c.gh.set(21, { title: "ENG-482 Another way", state: "MERGED", mergedBy: { login: "sam" } })
  await c.look(PR_POLL.every + 1)
  c.gh.set(14, { headRefName: BRANCH, state: "CLOSED" })
  c.store.board.refuse("label", "not now")
  await c.look(PR_POLL.every + 1)
  expect(c.labels()).toMatchObject({ "pr.state": "ready" })
  c.store.board.refuse("label", null)
  const was = c.store.board.wrote("label").filter((w) => w.id === "9").length
  await c.look(PR_POLL.every + 1)
  expect(c.store.board.wrote("label").filter((w) => w.id === "9").slice(was)[0]).toMatchObject({ set: { "pr.state": "closed", "pr.ask": "21" } })
}, GIT_TIMEOUT)
