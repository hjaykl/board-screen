// Teammates' feedback on a pull request (DEV-12718): what's new since pr.seen.*, when it's due (a review
// at once, a burst of comments once quiet for five minutes), the worker's view asked for in a turn of
// its own and posted as one event with the feedback folded under it, the issue then Jacob's until his
// `x` (the go, with its words) or `a` (no changes), a restart mid-turn, and nothing ever sent to GitHub
// but reads. Real git with a remote named as a GitHub URL (insteadOf), so gh's repo is read from it; the
// board, Rex and gh faked.
import {
  afterAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actions } from "../src/actions"
import { toItem } from "../src/events"
import {
  type Feedback,
  feedbackOf,
  type GhRun,
  GitHub,
} from "../src/github"
import {
  hisReview,
  needsYou,
} from "../src/model"
import {
  anyNewer,
  due,
  feedbackWhat,
  newFeedback,
  QUIET,
  viewCounts,
  viewTail,
} from "../src/pr-feedback"
import { Runner } from "../src/runner"
import { viewUnasked } from "../src/runner/pr-feedback"
import { PR_POLL } from "../src/pr-state"
import { prMark } from "../src/ui/board"
import { Watcher } from "../src/watch"
import {
  FakeStore,
  GIT_TIMEOUT,
  type Labels,
  project,
  reply,
  task,
} from "./fakes"

// ---- the rule, with plain values

const who = (login: string, bot = false) => ({ login, bot })
/** When review `id` was submitted, unless a test says: in the order of the numbers, a second apart. */
const sent = (id: number) => new Date(Date.parse("2026-12-15T10:00:00Z") + id * 1000).toISOString()
const review = (id: number, by: string, state: "approved" | "changes" | "commented" | "dismissed", body: string, lines: { id: number; body: string; by?: string }[] = [], bot = false, at = sent(id)) => ({
  id,
  by: who(by, bot),
  state,
  body,
  at,
  lines: lines.map((l) => ({ id: l.id, by: who(l.by ?? by), body: l.body, path: "src/fetch.ts", line: 12, at: "2026-12-15T11:00:00Z" })),
})
const comment = (id: number, by: string, body: string, at = "2026-12-15T11:00:00Z", bot = false) => ({ id, by: who(by, bot), body, at })
const NONE = { review: null, comment: null }
/** pr.seen.review's value, and what pr.view.upto holds of it, for review `id` submitted alone. */
const seenAt = (id: number) => `${sent(id)}/${id}`

test("what's new is what's newer than pr.seen, kind by kind, by people; bots and empty approvals only move it on", () => {
  const fb: Feedback = {
    reviews: [review(100, "sam", "changes", "old"), review(200, "sam", "changes", "Rename it.", [{ id: 50, body: "Not here." }]), review(210, "lee", "approved", ""), review(220, "codecov", "commented", "Coverage 91%", [], true)],
    comments: [comment(7, "lee", "old"), comment(9, "github-actions", "Deployed", undefined, true), comment(11, "hjaykl", "Agree with sam")],
  }
  const seen = { review: { at: sent(100), ids: [100] }, comment: 7 }
  const n = newFeedback(fb, seen)
  expect(n.reviews.map((r) => [r.id, r.lines.map((l) => l.id)])).toEqual([[200, [50]]]) // its line comments with it
  expect(n.comments.map((c) => c.id)).toEqual([11]) // his own comment too
  expect(n.upto).toEqual({ review: { at: sent(220), ids: [220] }, comment: 11 }) // the bot's and the empty approval passed over
  // With an upper bound (the view of a set already asked about), nothing past it.
  const bounded = newFeedback(fb, seen, { review: { at: sent(200), ids: [200] }, comment: 7 })
  expect([bounded.reviews.map((r) => r.id), bounded.comments]).toEqual([[200], []])
  // Only a bot and an approval with nothing to say: nothing to ask about.
  const quiet = newFeedback({ reviews: [review(300, "lee", "approved", "")], comments: [comment(12, "renovate", "Rebased", undefined, true)] }, n.upto)
  expect(due(quiet, 0)).toEqual({ at: "none" })
  expect(quiet.upto).toEqual({ review: { at: sent(300), ids: [300] }, comment: 12 })
})

test("a review is new by when it was submitted, not its number: one started first and sent last is seen (review 1)", () => {
  // Lee's (200) was seen; Sam started his before it (150) and sent it after.
  const seen = { review: { at: sent(200), ids: [200] }, comment: null }
  const late = review(150, "sam", "changes", "Rename it.", [{ id: 40, body: "here" }], false, sent(260))
  const n = newFeedback({ reviews: [review(200, "lee", "commented", "ok"), late], comments: [] }, seen)
  expect(n.reviews.map((r) => [r.id, r.lines.map((l) => l.id)])).toEqual([[150, [40]]])
  expect(n.upto.review).toEqual({ at: sent(260), ids: [150] })
  expect(anyNewer({ review: { at: sent(260), ids: [150] }, comment: null }, seen)).toBe(true)
  expect(anyNewer({ review: { at: sent(200), ids: [200] }, comment: null }, seen)).toBe(false)
  // Two sent in the same second, one seen before the other came: the other is still new.
  const same = { review: { at: sent(200), ids: [150, 200] }, comment: null }
  expect(anyNewer(same, seen)).toBe(true)
  expect(newFeedback({ reviews: [review(150, "sam", "changes", "x", [], false, sent(200)), review(200, "lee", "commented", "ok")], comments: [] }, seen).upto.review).toEqual({ at: sent(200), ids: [150, 200] })
})

test("a review is due at once; loose comments once the newest has had five quiet minutes", () => {
  const at = Date.parse("2026-12-15T11:00:00Z")
  expect(due(newFeedback({ reviews: [review(1, "sam", "commented", "Hm.")], comments: [comment(1, "lee", "x")] }, NONE), at)).toEqual({ at: "now" })
  const burst = newFeedback({ reviews: [], comments: [comment(1, "sam", "a", "2026-12-15T10:58:00Z"), comment(2, "lee", "b", "2026-12-15T11:00:00Z")] }, NONE)
  expect(due(burst, at + 60_000)).toEqual({ at: "wait", until: at + QUIET })
  expect(due(burst, at + QUIET)).toEqual({ at: "now" })
})

test("the headline says who said what, the strongest say per person", () => {
  const n = (reviews: ReturnType<typeof review>[], comments: ReturnType<typeof comment>[] = []) => newFeedback({ reviews, comments }, NONE)
  expect(feedbackWhat(n([review(1, "sam", "changes", "Rename it.")]), 14)).toBe("sam asked for changes on PR #14")
  expect(feedbackWhat(n([review(1, "sam", "approved", "Nice, one nit.")]), 14)).toBe("sam approved with comments on PR #14")
  expect(feedbackWhat(n([review(1, "sam", "changes", "x")], [comment(1, "lee", "y"), comment(2, "sam", "z")]), 14)).toBe("sam asked for changes and lee commented on PR #14")
  expect(feedbackWhat(n([], [comment(1, "lee", "y"), comment(2, "ana", "z")]), 14)).toBe("lee and ana commented on PR #14")
})

test("the view's counts come from its two headings, counting the outer bullets", () => {
  const view = "Mostly fair.\n\n## Would change\n\n- Rename `go` to `run`: sam is right.\n  - and its test\n- Drop the retry log.\n\n**Would push back on**\n\n1. The new dependency: the stdlib does it.\n\nThat's all."
  expect(viewCounts(view)).toEqual({ change: 2, push: 1 })
  expect(viewCounts("Would change:\n- a\n\nWould push back on:\nnothing")).toEqual({ change: 1, push: 0 })
  expect(viewCounts("I'd rename it.")).toBeNull()
  expect(viewTail("claude", { change: 2, push: 1 })).toBe("claude would change 2, push back on 1")
  expect(viewTail("claude", { change: 0, push: 0 })).toBe("claude would change nothing")
  expect(viewTail("claude", null)).toBe("claude gave its view")
})

test("feedback is read from GitHub's answer: submitted reviews, their line comments, bots told apart", () => {
  const fb = feedbackOf({
    reviews: { nodes: [
      { databaseId: 5, state: "PENDING", body: "draft", author: { __typename: "User", login: "sam" }, comments: { nodes: [] } },
      { databaseId: 6, state: "CHANGES_REQUESTED", body: " Rename it. ", submittedAt: "2026-12-15T11:00:00Z", author: { __typename: "User", login: "sam" }, comments: { nodes: [{ databaseId: 70, body: "here", path: "a.ts", line: null, originalLine: 3, createdAt: "2026-12-15T11:00:00Z", author: { __typename: "User", login: "sam" } }] } },
    ] },
    comments: { nodes: [{ databaseId: 8, body: "Deployed", createdAt: "2026-12-15T11:01:00Z", author: { __typename: "Bot", login: "vercel" } }] },
  })
  expect(fb.reviews).toEqual([{ id: 6, by: { login: "sam", bot: false }, state: "changes", body: "Rename it.", at: "2026-12-15T11:00:00Z", lines: [{ id: 70, by: { login: "sam", bot: false }, body: "here", path: "a.ts", line: 3, at: "2026-12-15T11:00:00Z" }] }])
  expect(fb.comments).toEqual([{ id: 8, by: { login: "vercel", bot: true }, body: "Deployed", at: "2026-12-15T11:01:00Z" }])
})

// ---- the runner, over a fake gh

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim()
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "board-screen-pr-feedback-")))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
let repo: string, root: string, state: string
const URL = "git@github.com:acme/app.git"
const PR_URL = "https://github.com/acme/app/pull/14"
const T0 = Date.parse("2026-12-15T12:00:00Z")
const iso = (ms: number) => new Date(ms).toISOString()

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
})

/** PR #14 ready, as the tracked read gives it, its newest feedback IDs from `fb`. */
const node = (fb: Feedback, draft = false) => ({
  number: 14, url: PR_URL, title: "ENG-482 Add a retry", body: "", state: "OPEN", isDraft: draft, headRefName: "eng-482", headRefOid: "abc", baseRefName: "main", mergeable: "MERGEABLE",
  updatedAt: "2026-12-15T10:00:00Z", author: { login: "hjaykl" }, mergedBy: null, latestReviews: { nodes: [] }, commits: { nodes: [] }, timelineItems: { nodes: [] }, allCommits: { totalCount: 3 },
  comments: { nodes: fb.comments.slice(-1).map((c) => ({ databaseId: c.id })) },
  reviews: { nodes: fb.reviews.map((r) => ({ databaseId: r.id, state: "COMMENTED", submittedAt: r.at })) },
})
/** The feedback read's answer for `fb`. */
const graph = (fb: Feedback) => ({
  reviews: { nodes: fb.reviews.map((r) => ({ databaseId: r.id, state: { approved: "APPROVED", changes: "CHANGES_REQUESTED", commented: "COMMENTED", dismissed: "DISMISSED" }[r.state], body: r.body, submittedAt: r.at, author: { __typename: r.by.bot ? "Bot" : "User", login: r.by.login }, comments: { nodes: r.lines.map((l) => ({ databaseId: l.id, body: l.body, path: l.path, line: l.line, createdAt: l.at, author: { __typename: "User", login: l.by.login } })) } })) },
  comments: { nodes: fb.comments.map((c) => ({ databaseId: c.id, body: c.body, createdAt: c.at, author: { __typename: c.by.bot ? "Bot" : "User", login: c.by.login } })) },
})

/** A gh whose PR #14 has `fb` as its feedback (change it between reads); every call it's given kept. */
function fakeGh() {
  const g = { fb: { reviews: [], comments: [] } as Feedback, draft: false, calls: [] as string[][], feedbackReads: 0 }
  const run: GhRun = async (args) => {
    g.calls.push(args)
    if (args[0] === "auth") return { code: 0, stdout: "Token scopes: 'repo'", stderr: "" }
    if (args[0] === "api" && args[1] === "graphql") {
      const query = args.find((a) => a.startsWith("query="))!
      if (query.includes("$number")) {
        g.feedbackReads++
        return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: graph(g.fb) } } }), stderr: "" }
      }
      return { code: 0, stdout: JSON.stringify({ data: { repository: { p14: node(g.fb, g.draft) } } }), stderr: "" }
    }
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` }
  }
  return Object.assign(g, { run })
}

const VIEW = "## Would change\n\n- Rename `go` to `run`.\n- Drop the log line.\n\n## Would push back on\n\n- The new dependency: the stdlib does it."

/** DEV-9 at review=pr with its ready PR #14, its worker idle in block:w (none with `worker: false`),
 *  and a runner over it; `gh` and `store` shared by a restarted runner. */
function board(o: { extra?: Labels; gh?: ReturnType<typeof fakeGh>; store?: FakeStore; worker?: boolean; deliver?: (text: string) => Promise<void> } = {}) {
  const gh = o.gh ?? fakeGh()
  const store =
    o.store ??
    new FakeStore([
      project("1", "p", { test: "none", prs: "on" }),
      task("9", { project: "p", status: "review", review: "pr", agent: "claude", "rex.block": "block:w", branch: "eng-482", pr: "14", "pr.state": "ready", "pr.head": "abc", ...o.extra }, { text: "Add a retry" }),
    ])
  const sent: string[] = []
  let rows: any[] = o.worker === false ? [] : [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
  const answers: Record<string, string> = {}
  let prompt: string | null = null // what opened the worker's turn, as its conversation says
  const runner = new Runner(store, { profiles: { claude: { agent: "claude" }, reviewer: { agent: "pi" } }, reviewer: "reviewer", repos: {}, cwd: repo }, state, root, {
    listAgents: async () => rows,
    answer: async (b) => answers[b] ?? "",
    closeTab: async () => true,
    paneExists: async () => true,
    deliver: async (_row, text) => {
      sent.push(text)
      await o.deliver?.(text)
    },
    prompts: () => (prompt === null ? null : [{ text: prompt, at: new Date().toISOString() }]),
    github: new GitHub(gh.run),
    waits: [],
  })
  let t = T0
  const settle = async () => {
    for (let i = 0; i < 500 && !runner.idle(); i++) await Bun.sleep(10)
    await runner.polled()
  }
  return {
    store, runner, gh, sent,
    now: () => t,
    get labels() {
      return store.labels("9")
    },
    feedbackEvents: () => store.posted.filter((p) => p.labels?.kind === "pr" && p.labels?.event === "feedback"),
    /** A look `after` ms after the last (the poll's turn, by default), its reads settled. */
    async look(after: number = PR_POLL.every + 1) {
      t += after
      const c = (runner as any).c
      if (!c.ghRepos.size) {
        await runner.look(rows, t)
        for (let i = 0; i < 500 && !c.ghRepos.size; i++) await Bun.sleep(10)
      }
      await runner.look(rows, t)
      await settle()
    },
    /** Its worker starts work, on `opened` (its turn's prompt); what follows settles. */
    async starts(opened: string | null) {
      prompt = opened
      rows = [{ block_id: "block:w", session_id: "s", state: "working", agent: "claude", since: new Date().toISOString() }]
      await runner.look(rows, t)
      await settle()
    },
    /** Its worker answers `text` and its turn ends; what follows settles. */
    async answers(text: string) {
      rows = [{ block_id: "block:w", session_id: "s", state: "done", agent: "claude", since: new Date(Date.now() + 1000).toISOString() }]
      answers["block:w"] = text
      await runner.look(rows, t)
      await settle()
      rows = [{ block_id: "block:w", session_id: "s", state: "idle", agent: "claude" }]
    },
  }
}

/** Every gh call that isn't a read: there must be none (Jacob: nothing posts on GitHub from the board). */
const writes = (gh: ReturnType<typeof fakeGh>) => gh.calls.filter((a) => !(a[0] === "auth" || (a[0] === "api" && (a[1] === "graphql" || a[1] === "rate_limit"))))

test("a review goes to the worker at once for its view, posted as one event, and the issue is Jacob's", async () => {
  const b = board()
  await b.look()
  expect(b.sent).toHaveLength(0) // nothing yet
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Please rename `go`.", [{ id: 50, body: "This log line is noise." }])], comments: [] }
  await b.look()

  // Asked, in a turn of its own, only for its view.
  expect(b.sent).toHaveLength(1)
  const ask = b.sent[0]!
  expect(ask).toContain(PR_URL)
  expect(ask).toContain("sam asked for changes on PR #14")
  expect(ask).toContain("> Please rename `go`.")
  expect(ask).toContain("`src/fetch.ts:12`")
  expect(ask).toContain("don't edit, commit or push anything, don't hand off, and don't reply")
  expect(ask).toContain("**Would change** and **Would push back on**")
  expect(b.labels["pr.view"]).toBe(b.labels["turn.at"]!)
  expect(b.labels["pr.view.sent"]).toBe(b.labels["pr.view"]!)
  expect(b.labels["pr.view.upto"]).toBe(`;${seenAt(200)}`)
  expect(b.labels["pr.seen.review"]).toBeUndefined() // not until the view comes
  expect(needsYou([b.store.issue("9")])).toEqual([]) // not his yet

  await b.look() // asked once
  expect(b.sent).toHaveLength(1)

  await b.answers(VIEW)
  const events = b.feedbackEvents()
  expect(events).toHaveLength(1)
  const e = events[0]!
  expect(e.key).toBe(`pr:9:14:feedback:;${seenAt(200)}`)
  expect(e.labels).toMatchObject({ kind: "pr", event: "feedback", pr: "14", url: PR_URL, change: "2", "push.back": "1" })
  const item = toItem(reply("e", e.text, e.labels))
  expect(item).toMatchObject({ type: "event", icon: "◇", line: "sam asked for changes on PR #14 · claude would change 2, push back on 1" })
  const fold = item.type === "event" ? item.fold!.text : ""
  expect(fold).toContain("> Please rename `go`.") // the feedback
  expect(fold).toContain("This log line is noise.")
  expect(fold).toContain("Rename `go` to `run`.") // and the view
  // Its answer is that event, not a reply of its own, a hand-off or more work.
  expect(b.store.posted.some((p) => p.text === VIEW)).toBe(false)
  expect(b.labels).toMatchObject({ status: "review", review: "pr", "pr.seen.review": seenAt(200), "pr.feedback.what": "sam asked for changes on PR #14" })
  for (const k of ["pr.view", "pr.view.sent", "pr.view.upto", "turn.at", "waiting"] as const) expect(b.labels[k]).toBeUndefined()

  // His: ● PR #14, a Needs-you row, his review.
  const issue = b.store.issue("9")
  expect(needsYou([issue]).map((r) => [r.kind, r.msg])).toEqual([["pr", "sam asked for changes on PR #14: x to make changes, a for none"]])
  expect(prMark(issue.pr).s).toBe("● PR #14")
  expect(hisReview(issue)).toBe(true)

  // Nothing new: nothing more asked, nothing posted.
  await b.look()
  expect(b.sent).toHaveLength(1)
  expect(b.feedbackEvents()).toHaveLength(1)
  expect(writes(b.gh)).toEqual([])
}, GIT_TIMEOUT)

test("a burst of comments is one view, asked once five minutes have passed without another", async () => {
  const b = board()
  b.gh.fb = { reviews: [], comments: [comment(11, "sam", "Why a retry here?", iso(T0))] }
  await b.look() // a minute after the first comment
  expect(b.sent).toHaveLength(0)
  b.gh.fb = { reviews: [], comments: [...b.gh.fb.comments, comment(12, "lee", "And why three times?", iso(T0 + 2 * 60_000))] }
  await b.look(2 * 60_000) // three minutes after the first, one after the second
  await b.look(2 * 60_000)
  expect(b.sent).toHaveLength(0)
  await b.look(2 * 60_000) // the second is five minutes old: one view of both
  expect(b.sent).toHaveLength(1)
  expect(b.sent[0]).toContain("Why a retry here?")
  expect(b.sent[0]).toContain("And why three times?")
  expect(b.labels["pr.view.upto"]).toBe("12;")

  await b.answers("Would change:\nnothing\n\nWould push back on:\n- Three tries is the API's own advice.")
  const e = b.feedbackEvents().at(-1)!
  expect(toItem(reply("e", e.text, e.labels))).toMatchObject({ line: "sam and lee commented on PR #14 · claude would push back on 1" })
  expect(b.labels["pr.seen.comment"]).toBe("12")
  expect(writes(b.gh)).toEqual([])
}, GIT_TIMEOUT)

test("a bot's comment or an approval with nothing to say moves pr.seen on quietly", async () => {
  const b = board()
  b.gh.fb = { reviews: [review(300, "lee", "approved", "")], comments: [comment(20, "vercel", "Preview ready", iso(T0 - QUIET), true)] }
  await b.look()
  expect(b.sent).toHaveLength(0)
  expect(b.labels).toMatchObject({ "pr.seen.review": seenAt(300), "pr.seen.comment": "20" })
  expect(b.labels["pr.feedback"]).toBeUndefined()
  const reads = b.gh.feedbackReads
  await b.look()
  expect(b.gh.feedbackReads).toBe(reads) // nothing newer: not read again
}, GIT_TIMEOUT)

test("feedback while its worker is at work, or with its draft, waits until the PR is the team's and the worker free", async () => {
  const b = board({ extra: { "turn.at": iso(Date.now() - 1000) } })
  b.gh.fb = { reviews: [review(200, "sam", "commented", "Hm.")], comments: [] }
  await b.look()
  expect(b.sent).toHaveLength(0)
  expect(b.gh.feedbackReads).toBe(0)
  const draft = board({ extra: { "pr.state": "draft" } })
  draft.gh.fb = b.gh.fb
  draft.gh.draft = true
  await draft.look()
  expect(draft.sent).toHaveLength(0)
}, GIT_TIMEOUT)

test("a runner restarted mid-turn posts the view when the turn ends, once; one stopped before the message arrived asks again", async () => {
  const gh = fakeGh()
  const first = board({ gh })
  gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await first.look()
  expect(first.sent).toHaveLength(1)

  // The restarted runner, its memory empty: the turn's end is read from the labels.
  const again = board({ gh, store: first.store })
  await again.look()
  expect(again.sent).toHaveLength(0) // not asked twice
  await again.answers(VIEW)
  await again.answers(VIEW)
  expect(again.feedbackEvents()).toHaveLength(1)
  expect(again.labels["pr.feedback"]).toBeDefined()

  // Stopped after labelling, before the message arrived (no pr.view.sent): asked again. pr.view is its
  // turn's turn.at, one time for both as ask() writes them (DEV-16540: two clock reads a millisecond
  // apart made a turn that wasn't the view's, which the drop left open, so it was never asked again).
  const asked = iso(Date.now() - 5000)
  const lost = board({ extra: { "pr.view": asked, "pr.view.upto": `;${seenAt(200)}`, "turn.at": asked } })
  lost.gh.fb = gh.fb
  await lost.look()
  await lost.look()
  expect(lost.sent).toHaveLength(1)
  expect(lost.labels["pr.view.sent"]).toBe(lost.labels["pr.view"]!)
}, GIT_TIMEOUT)

test("resurrected just after the ask, with nothing unsent: its turn is gone, so the view is dropped and asked again (DEV-16010)", async () => {
  const b = board()
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  expect(b.sent).toHaveLength(1)
  expect(b.labels["pr.view.sent"]).toBe(b.labels["pr.view"]!)
  // Its tab closed and came back with no unsent message from Jacob: the resurrect took turn.at off,
  // so no turn ends to post the view or drop it.
  b.store.relabel("9", { "turn.at": undefined })
  await b.look()
  await b.look()
  expect(b.sent).toHaveLength(2) // asked again, in a turn of its own
  expect(b.labels["pr.view"]).toBe(b.labels["turn.at"]!)
  expect(b.labels["pr.view.sent"]).toBe(b.labels["pr.view"]!)
  expect(b.labels["pr.seen.review"]).toBeUndefined()
  await b.answers(VIEW)
  expect(b.feedbackEvents()).toHaveLength(1)
  expect(b.labels["pr.feedback"]).toBeDefined()
}, GIT_TIMEOUT)

test("a view whose turn is gone isn't dropped while a message written meanwhile is on its way (DEV-16010)", async () => {
  const b = board()
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  expect(b.sent).toHaveLength(1)
  b.store.relabel("9", { "turn.at": undefined })
  ;(b.runner as any).c.catchUps.set("9", Date.now()) // Jacob wrote while it came back: not sent yet
  viewUnasked((b.runner as any).c)
  await Bun.sleep(20)
  expect(b.labels["pr.view"]).toBeDefined()
}, GIT_TIMEOUT)

test("with no worker running the feedback comes to Jacob all the same, saying there's no view", async () => {
  const b = board({ worker: false })
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  const e = b.feedbackEvents().at(-1)!
  expect(toItem(reply("e", e.text, e.labels))).toMatchObject({ line: "sam asked for changes on PR #14 · no view" })
  expect(e.text).toContain("> Rename it.")
  expect(e.text).toContain("isn't running")
  expect(b.labels).toMatchObject({ "pr.seen.review": seenAt(200), "pr.feedback.what": "sam asked for changes on PR #14" })
  expect(needsYou([b.store.issue("9")])).toHaveLength(1)
}, GIT_TIMEOUT)

test("its worker can't hand off in the view's turn", async () => {
  const b = board()
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  await b.runner.handle({ kind: "ready", issue: "9", id: "r1", text: "Renamed it." } as any)
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })
  expect(b.labels["pr.view"]).toBe(b.labels["turn.at"]!)
  expect(b.store.posted.some((p) => p.text === "Renamed it.")).toBe(false) // no hand-off
}, GIT_TIMEOUT)

// ---- Jacob's keys on it

/** DEV-9 with feedback waiting for his go, and Actions over it whose queue is a scratch folder. */
function waiting() {
  const dir = mkdtempSync(join(tmpdir(), "board-screen-test-"))
  const was = process.env.BOARD_SCREEN_STATE
  process.env.BOARD_SCREEN_STATE = dir
  const store = new FakeStore([
    project("1", "p", { prs: "on" }),
    task("9", { project: "p", status: "review", review: "pr", agent: "claude", "rex.block": "b1", pr: "14", "pr.state": "ready", "pr.feedback": "2026-12-15T12:05:00Z", "pr.feedback.what": "sam asked for changes on PR #14", "pr.seen.review": "200" }),
  ])
  const watcher = new Watcher(store)
  watcher.see([{ block_id: "b1", session_id: "s", state: "idle", agent: "claude" }])
  const queued = () => {
    const q = join(dir, "queue")
    return existsSync(q) ? readdirSync(q).sort().map((f) => JSON.parse(readFileSync(join(q, f), "utf8"))) : []
  }
  return { store, actions: new Actions(store, watcher), queued, done: () => (process.env.BOARD_SCREEN_STATE = was) }
}

test("x is his go: the worker gets his words and goes to work, In Progress, the feedback his no more", async () => {
  const w = waiting()
  try {
    expect(await w.actions.requestChanges(w.store.issue("9"), "Make the changes you proposed.")).toBe("sent")
    expect(w.store.labels("9")).toMatchObject({ status: "progress", pr: "14", "pr.state": "ready", "pr.seen.review": "200" })
    for (const k of ["review", "pr.feedback", "pr.feedback.what"] as const) expect(w.store.labels("9")[k]).toBeUndefined()
    expect(w.queued().map((r) => [r.kind, r.text])).toEqual([["send", expect.stringContaining("Make the changes you proposed.")]])
    expect(needsYou([w.store.issue("9")])).toEqual([])
  } finally {
    w.done()
  }
})

test("writing asks more and leaves it his; a means no changes, the PR the team's again", async () => {
  const w = waiting()
  try {
    expect(await w.actions.message(w.store.issue("9"), "Why push back on the dependency?")).toBe("sent")
    expect(w.store.labels("9")).toMatchObject({ status: "review", review: "pr", "pr.feedback.what": "sam asked for changes on PR #14" })
    expect(w.queued().at(-1)!.text).toContain("not a request for changes")

    expect(await w.actions.approve(w.store.issue("9"), "/nowhere")).toBe(true)
    expect(w.store.labels("9")).toMatchObject({ status: "review", review: "pr", "pr.state": "ready" })
    expect(w.store.labels("9")["pr.feedback"]).toBeUndefined()
    const kept = w.store.posted.at(-1)!
    expect(kept.key).toBe("pr-kept:9:14:2026-12-15T12:05:00Z")
    expect(toItem(reply("e", kept.text, kept.labels))).toMatchObject({ type: "event", line: "no changes: PR #14 is the team's again" })
    expect(w.queued().map((r) => r.kind)).toEqual(["send"]) // no approval, no landing, nothing for gh
    expect(prMark(w.store.issue("9").pr).s).toBe("◇ PR #14")
    expect(await w.actions.noChanges(w.store.issue("9"))).toBe(false) // nothing waits any more
  } finally {
    w.done()
  }
})

test("moved out of review, or its worker set to work from its tab, the feedback waits for him no more", async () => {
  const w = waiting()
  try {
    expect(await w.actions.move(w.store.issue("9"), "progress", "/nowhere")).toBe(true)
    expect(w.store.labels("9").status).toBe("progress")
    expect(w.store.labels("9")["pr.feedback"]).toBeUndefined()
    expect(w.store.labels("9")["pr.feedback.what"]).toBeUndefined()
  } finally {
    w.done()
  }
  // Jacob types in its tab while the feedback is his: the worker starts on its own, back to In Progress.
  const b = board({ extra: { "pr.feedback": "2026-12-15T12:05:00Z", "pr.feedback.what": "sam asked for changes on PR #14" } })
  await b.runner.look([{ block_id: "block:w", session_id: "s", state: "working", agent: "claude", since: new Date().toISOString() }], b.now())
  for (let i = 0; i < 100 && b.labels.status !== "progress"; i++) await Bun.sleep(10)
  expect(b.labels.status).toBe("progress")
  expect(b.labels["pr.feedback"]).toBeUndefined()
}, GIT_TIMEOUT)

test("Jacob writing while the worker gives its view: its answer is a reply, and the feedback is asked about again (review 1)", async () => {
  const b = board()
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  expect(b.sent).toHaveLength(1)
  // His message opens a turn over the view's (as send() does).
  const his = new Date(Date.now() + 500).toISOString()
  b.store.relabel("9", { "turn.at": his, "turn.jacob": his })
  await b.answers("Renamed nothing yet; here's what I think…")
  expect(b.feedbackEvents()).toHaveLength(0)
  expect(b.store.posted.some((p) => p.text === "Renamed nothing yet; here's what I think…")).toBe(true)
  for (const k of ["pr.view", "pr.view.sent", "pr.view.upto", "pr.seen.review", "turn.at"] as const) expect(b.labels[k]).toBeUndefined()
  // Free again: the same feedback is asked about, and its view comes as before.
  await b.look()
  expect(b.sent).toHaveLength(2)
  await b.answers(VIEW)
  expect(b.feedbackEvents()).toHaveLength(1)
  expect(b.labels["pr.feedback"]).toBeDefined()
}, GIT_TIMEOUT)

test("feedback and a view too long for the board are cut to fit, saying where the rest is (review 1)", async () => {
  const long = "word ".repeat(3000)
  const b = board()
  b.gh.fb = { reviews: [review(200, "sam", "changes", long, [{ id: 50, body: long }, { id: 51, body: long }])], comments: [] }
  await b.look()
  await b.answers(`## Would change\n\n- ${long}\n\n## Would push back on\n\nnothing`)
  const e = b.feedbackEvents().at(-1)!
  expect(e.text.length).toBeLessThanOrEqual(10_000)
  expect(e.text).toContain("(cut short: the rest is on GitHub: gx opens the PR)")
  expect(e.text).toContain("(cut short: the rest is in claude's tab: gt)")
  expect(e.labels).toMatchObject({ change: "1", "push.back": "0" }) // counted on the whole answer
  expect(b.labels["pr.feedback"]).toBeDefined()
  // With no worker, the same.
  const none = board({ worker: false })
  none.gh.fb = b.gh.fb
  await none.look()
  expect(none.feedbackEvents().at(-1)!.text.length).toBeLessThanOrEqual(10_000)
  expect(none.labels["pr.feedback"]).toBeDefined()
  for (const p of [...b.store.posted, ...none.store.posted]) expect(p.text.length).toBeLessThanOrEqual(10_000)
}, GIT_TIMEOUT)

test("a view request called undelivered that arrives late isn't his go: the feedback stays his (review 1)", async () => {
  const b = board({ deliver: async () => { throw new Error("the prompt wasn't empty") } })
  b.gh.fb = { reviews: [review(200, "sam", "changes", "Rename it.")], comments: [] }
  await b.look()
  expect(b.feedbackEvents().at(-1)!.labels?.what).toBe("sam asked for changes on PR #14 · no view")
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })
  expect(b.labels["pr.feedback"]).toBeDefined()
  // It shows up after all, and the worker starts on it.
  await b.starts(b.sent[0]!)
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })
  expect(b.labels["pr.feedback"]).toBeDefined()
  expect(b.labels["turn.at"]).toBeDefined()
  await b.answers(VIEW)
  expect(b.labels).toMatchObject({ status: "review", review: "pr" })
  expect(b.labels["pr.feedback"]).toBeDefined()
  expect(needsYou([b.store.issue("9")])).toHaveLength(1)
  // Whereas Jacob typing in its tab is his go, as before.
  await b.starts("keep the old name")
  expect(b.labels.status).toBe("progress")
}, GIT_TIMEOUT)

test("a review started first and submitted last is picked up by the poll (review 1)", async () => {
  const b = board({ extra: { "pr.seen.review": seenAt(200) } })
  b.gh.fb = { reviews: [review(200, "lee", "commented", "ok"), review(150, "sam", "changes", "Rename it.", [], false, sent(260))], comments: [] }
  await b.look()
  expect(b.sent).toHaveLength(1)
  expect(b.sent[0]).toContain("sam asked for changes on PR #14")
  expect(b.sent[0]).not.toContain("> ok")
}, GIT_TIMEOUT)

test("closed, or a draft again, says so before feedback that waited; reopened ready, it waits again (review 1)", () => {
  const store = new FakeStore([task("9", { status: "review", review: "pr", pr: "14", "pr.state": "closed", "pr.by": "sam", "pr.feedback": "2026-12-15T12:05:00Z", "pr.feedback.what": "sam asked for changes on PR #14" })])
  const closed = store.issue("9")
  expect(needsYou([closed]).map((r) => r.msg)).toEqual(["PR #14 closed without merging (by sam)"])
  expect(prMark(closed.pr).s).toBe("● PR #14 closed")
  expect(hisReview(closed)).toBe(false)
  store.relabel("9", { "pr.state": "draft", "pr.by": undefined })
  expect(needsYou([store.issue("9")]).map((r) => r.msg)).toEqual(["draft PR #14: mark it ready"])
  store.relabel("9", { "pr.state": "ready" })
  expect(needsYou([store.issue("9")]).map((r) => r.msg)).toEqual(["sam asked for changes on PR #14: x to make changes, a for none"])
})
