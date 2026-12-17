// The board's messages as issues and projects, and the rules read from them (src/model.ts, pure, tested
// directly): columns, what needs Jacob, projects' progress, branch names, blockers, the filter row,
// sub-issues and folds.

import {
  describe,
  expect,
  test,
} from "bun:test"
import type { MessageView } from "@vercel/board"
import {
  ancestorIs,
  andList,
  blockedMark,
  blockerChoices,
  branchName,
  branchOf,
  cantMove,
  columnOf,
  family,
  filterValues,
  foldRows,
  inLoop,
  type Issue,
  matchesQuery,
  needsCompleting,
  needsYou,
  newest,
  nextStatus,
  parentBranch,
  parentCantMove,
  parentId,
  passes,
  projectRows,
  repoOf,
  sessionName,
  splitText,
  type Status,
  subIssues,
  type TaskState,
  titleSlug,
  toIssue,
  toProject,
} from "../src/model"
import {
  DEV as team,
  issue as make,
  type Labels,
  message,
  project,
  task,
} from "./fakes"

test("a task root in a team's channel is an issue; others are not", () => {
  expect(toIssue(task("1", { status: "progress", project: "screen" }, { text: "Title\nbody" }), [team])).toMatchObject({ key: "DEV-1", title: "Title", body: "body", status: "progress", project: "screen" })
  expect(toIssue(project("2", "screen"), [team])).toBeNull() // not a task
  expect(toIssue(task("3", {}, { channel: "elsewhere" }), [team])).toBeNull() // not a team
  expect(toIssue(task("4", {}, { re: "1" }), [team])).toBeNull() // a reply
})

test("status: unknown labels fall back to todo; a canceled task is canceled", () => {
  expect(toIssue(task("1", { status: "weird" }), [team])!.status).toBe("todo")
  expect(toIssue(task("1", { status: "progress" }, { task: { state: "canceled" } }), [team])!.status).toBe("canceled")
  expect(toIssue(task("1", { status: "review" }, { task: { state: "completed" } }), [team])!.status).toBe("done")
})

test("done is final: a done issue moves back nowhere, In Review is the last column out", () => {
  expect(nextStatus("done", -1)).toBe("done")
  expect(nextStatus("review", -1)).toBe("progress")
  expect(cantMove("done", "review")).toContain("follow-up issue")
  expect(cantMove("review", "progress")).toBeNull()
  expect(cantMove("todo", "done")).toBeNull()
})

test("andList: A, B and C", () => {
  expect([andList([]), andList(["A"]), andList(["A", "B"]), andList(["A", "B", "C"])]).toEqual(["", "A", "A and B", "A, B and C"])
})

test("an issue in Done needs its task completed until it's completed (or canceled)", () => {
  expect(needsCompleting("done", "ready")).toBe(true)
  expect(needsCompleting("done", "waiting")).toBe(true)
  expect(needsCompleting("done", "completed")).toBe(false)
  expect(needsCompleting("done", "canceled")).toBe(false)
  expect(needsCompleting("review", "ready")).toBe(false)
  expect(needsCompleting("done", null)).toBe(false)
})

test("the newer view of a message wins, whatever order they arrive in", () => {
  const known = new Map<string, MessageView>()
  const a = task("1", { status: "todo" }, { version: 5 })
  const b = task("1", { status: "done" }, { version: 9 })
  newest(known, [b])
  expect(newest(known, [a])).toBe(false)
  expect(known.get("1")!.labels.status).toBe("done")
})

test("needs you: turns that ended and reviews, oldest first, never done work", () => {
  const issues = [
    toIssue(task("1", { waiting: "you" }, { createdAt: "2026-12-14T12:00:00Z" }), [team])!,
    toIssue(task("2", { status: "review" }, { createdAt: "2026-12-14T09:00:00Z" }), [team])!,
    toIssue(task("3", { status: "done", waiting: "you" }), [team])!,
    toIssue(task("4"), [team])!,
  ]
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind])).toEqual([["2", "review"], ["1", "reply"]])
})

test("needs you: a Done issue's resurrected agent's answer (DEV-828), though it stays Done", () => {
  const issues = [
    toIssue(task("5", { status: "done", back: "yes", waiting: "you", "waiting.at": "2026-12-14T13:00:00Z" }), [team])!,
    toIssue(task("6", { status: "done", back: "yes" }), [team])!, // still working, or he answered
  ]
  expect(needsYou(issues).map((n) => [n.issue.id, n.kind, n.since])).toEqual([["5", "answer", "2026-12-14T13:00:00Z"]])
})

test("needs you: a Done issue whose clear-up was refused, until it goes; not while its agent is at it (DEV-10120)", () => {
  const left = { status: "done", leftover: "its worktree has uncommitted changes", "leftover.at": "2026-12-14T14:00:00Z" }
  const rows = (labels: Labels) => needsYou([toIssue(task("7", labels), [team])!]).map((n) => [n.kind, n.since])
  expect(rows(left)).toEqual([["leftover", "2026-12-14T14:00:00Z"]])
  expect(rows({ ...left, "turn.at": "2026-12-14T15:00:00Z" })).toEqual([])
  expect(rows({ ...left, back: "yes", waiting: "you", "waiting.at": "2026-12-14T16:00:00Z" })).toEqual([["answer", "2026-12-14T16:00:00Z"]])
  expect(rows({ ...left, status: "progress" })).toEqual([])
})

test("projects: counted from their top-level issues; finished ones drop out", () => {
  const p1 = toProject(project("10", "screen", {}, { text: "Board screen\nA TUI" }), message("11", "10", "Going well"))!
  const p2 = toProject(project("20", "old"), null)!
  expect(p1).toMatchObject({ name: "Board screen", about: "A TUI", update: "Going well" })
  const issues = [
    toIssue(task("1", { project: "screen", status: "done" }), [team])!,
    toIssue(task("2", { project: "screen", waiting: "you" }), [team])!,
    toIssue(task("3", { project: "screen", parent: "2" }), [team])!, // a sub-issue: not counted
    toIssue(task("4", { project: "old", status: "done" }), [team])!,
  ]
  const rows = projectRows({ projects: [p1, p2], issues, working: new Set(["2"]) })
  expect(rows.map((r) => [r.project.slug, r.done, r.total, r.youCount, r.working])).toEqual([["screen", 1, 2, 1, 1]])
})

test("projects: a sub-issue's marks count on its parent's project; progress stays top-level (DEV-10063)", () => {
  const p1 = toProject(project("10", "screen"), null)!
  const issues = [
    toIssue(task("1", { project: "screen" }), [team])!,
    toIssue(task("2", { parent: "1", status: "review", review: "you" }), [team])!, // made with C: no project label
    toIssue(task("3", { parent: "2" }), [team])!, // a grandchild
    toIssue(task("4", { project: "screen", status: "done" }), [team])!,
  ]
  const rows = projectRows({ projects: [p1], issues, working: new Set(["3"]) })
  expect(rows.map((r) => [r.done, r.total, r.youCount, r.working])).toEqual([[1, 2, 1, 1]])
})

test("projects: a parent counts as done by its sub-issues; two issues naming each other still count (DEV-10063)", () => {
  const p1 = toProject(project("10", "screen"), null)!
  const issues = [
    toIssue(task("1", { project: "screen" }), [team])!,
    toIssue(task("2", { parent: "1", status: "done" }), [team])!,
    toIssue(task("110", { project: "screen", parent: "111" }), [team])!,
    toIssue(task("111", { project: "screen", parent: "110" }), [team])!,
  ]
  expect(projectRows({ projects: [p1], issues, working: new Set() }).map((r) => [r.done, r.total])).toEqual([[1, 3]])
})

test("moving between columns stops at the ends", () => {
  expect(nextStatus("todo", 1)).toBe("progress")
  expect(nextStatus("done", 1)).toBe("done")
  expect(nextStatus("backlog", -1)).toBe("backlog")
  expect(splitText("  One\n\nTwo  ")).toEqual({ title: "One", body: "Two" })
})

test("an issue's agent works in its project's Rex session, else its parent's project's, else its team's", () => {
  const issue = (labels: Labels) => toIssue(task("7", labels), [team])!
  expect(sessionName(issue({ project: "board-screen" }))).toBe("board-screen")
  expect(sessionName(issue({ parent: "3" }), issue({ project: "board-screen" }))).toBe("board-screen")
  expect(sessionName(issue({}))).toBe("dev")
})

// ---- DEV-12673: the branch label is the only source of a branch's name

test("an issue's branch is its label, else issue-<n> for one started before", () => {
  const labels: Record<string, string> = { "94": "add-a-retry" }
  const label = (id: string) => labels[id] ?? null
  expect(branchOf("94", label)).toBe("add-a-retry")
  expect(branchOf("95", label)).toBe("issue-95")
})

test("a sub-issue's parent branch is the parent's label, whether the parent is named by id or key", () => {
  const label = (id: string) => (id === "90" ? "jacob/eng-482-add-a-retry" : null)
  const none = { get: () => undefined }
  expect(parentBranch({ id: "95", parent: "90" }, label, none)).toBe("jacob/eng-482-add-a-retry")
  expect(parentBranch({ id: "95", parent: "DEV-90" }, label, none)).toBe("jacob/eng-482-add-a-retry")
  expect(parentBranch({ id: "95", parent: "91" }, label, none)).toBe("issue-91")
  expect(parentBranch({ id: "95", parent: null }, label, none)).toBeNull()
})

test("a parent label that loops names no parent branch: such an issue is on main, as on the screen (DEV-12532)", () => {
  const label = (id: string) => `issue-${id}`
  const byId = new Map([
    ["110", make("110", { parent: "111" })],
    ["111", make("111", { parent: "110" })],
    ["112", make("112", { parent: "110" })],
  ])
  expect(parentBranch(byId.get("110")!, label, byId)).toBeNull()
  expect(parentBranch({ id: "111", parent: "DEV-110" }, label, byId)).toBeNull()
  expect(parentBranch({ id: "7", parent: "7" }, label, byId)).toBeNull() // its own parent
  // 112 hangs under the loop without being in it: its parent's branch is still where it lands.
  expect(parentBranch(byId.get("112")!, label, byId)).toBe("issue-110")
})

test("a title's slug: lower case, words joined by -, at most 40 characters cut at a word", () => {
  expect(titleSlug("Add a retry to the GitHub poll")).toBe("add-a-retry-to-the-github-poll")
  expect(titleSlug("  Café: naïve résumé (v2)!  ")).toBe("cafe-naive-resume-v2")
  const long = titleSlug("Branch names by the project's rule: the branch label is the only source")
  expect(long).toBe("branch-names-by-the-project-s-rule-the")
  expect(long.length).toBeLessThanOrEqual(40)
  expect(titleSlug("a".repeat(50))).toBe("a".repeat(40))
  expect(titleSlug(`${"a".repeat(40)} b`)).toBe("a".repeat(40))
  expect(titleSlug("!!!")).toBe("")
})

test("pull requests off: issue-<n>, as before, whatever the prefix, key or branches taken", () => {
  expect(branchName({ id: "94", title: "Add a retry", prs: false, linear: "ENG-482", prefix: "jacob/" }, () => true)).toBe("issue-94")
})

test("pull requests on: the Linear key and the slug, else the slug, after the prefix; never the board's key", () => {
  expect(branchName({ id: "94", title: "Add a retry", prs: true, linear: "ENG-482" })).toBe("eng-482-add-a-retry")
  expect(branchName({ id: "94", title: "Add a retry", prs: true })).toBe("add-a-retry")
  expect(branchName({ id: "94", title: "Add a retry", prs: true, linear: "ENG-482", prefix: "jacob/" })).toBe("jacob/eng-482-add-a-retry")
  expect(branchName({ id: "94", title: "Add a retry", prs: true, prefix: "jacob/" })).toBe("jacob/add-a-retry")
  expect(branchName({ id: "94", title: "???", prs: true })).toBe("change")
  expect(branchName({ id: "94", title: "Add a retry", prs: true })).not.toContain("94")
})

test("pull requests on: a board key in the title, any case, is left out of the branch; the Linear key stays", () => {
  const name = (title: string, linear?: string) => branchName({ id: "94", title, prs: true, linear, keys: ["DEV", "OPS"] })
  expect(name("Fix what DEV-31 broke")).toBe("fix-what-broke")
  expect(name("DEV-90 follow-up: retry")).toBe("follow-up-retry")
  expect(name("ops-7 and dev-8, then Dev-9")).toBe("and-then")
  expect(name("Fix DEV-31", "ENG-482")).toBe("eng-482-fix")
  expect(name("DEV-31")).toBe("change")
  // not a key: a word that only ends in one, a team the config hasn't
  expect(name("Move to DEVOPS-2 and ENG-5")).toBe("move-to-devops-2-and-eng-5")
})

test("pull requests on: -2, -3 while the name is taken", () => {
  const taken = new Set(["jacob/add-a-retry", "jacob/add-a-retry-2"])
  expect(branchName({ id: "94", title: "Add a retry", prs: true, prefix: "jacob/" }, (n) => taken.has(n))).toBe("jacob/add-a-retry-3")
  expect(branchName({ id: "94", title: "Add a retry", prs: true }, (n) => taken.has(n))).toBe("add-a-retry")
})

test("blocked: ⊘ and the one issue it waits on, or how many; nothing once done", () => {
  const wait = (id: string, needs: string[], labels: Labels = {}) => toIssue(task(id, labels, { task: { needs } }), [team])!
  const key = (id: string) => `DEV-${id}`
  expect(blockedMark(wait("5", ["2"]), key)).toBe("⊘ DEV-2")
  expect(blockedMark(wait("5", ["2", "3"]), key)).toBe("⊘ 2")
  expect(blockedMark(wait("5", ["2"], { status: "done" }), key)).toBeNull()
  // A ready task's needs have all completed: it waits on nothing, though it keeps the list.
  const ready = toIssue(task("6", {}, { task: { state: "ready", needs: ["2"] } }), [team])!
  expect([ready.needs, ready.blockedBy, blockedMark(ready, key)]).toEqual([["2"], [], null])
})

test("the B picker offers its blockers first, then matches by number or title; never itself or canceled", () => {
  const i = (id: string, text: string, state: TaskState = "ready", needs: string[] = []) => toIssue(task(id, {}, { text, task: { state, needs } }), [team])!
  const issues = [
    i("12", "Message field"),
    i("13", "Board loads", "completed"),
    i("14", "Message history", "canceled"),
    i("15", "Blockers mark", "waiting", ["12"]),
    i("120", "Thread lines"),
  ]
  const self = issues[3]!
  expect(blockerChoices(issues, self, "").map((x) => x.id)).toEqual(["12", "120"]) // its blocker, then the rest newest first; not done 13, canceled 14 or itself
  expect(blockerChoices(issues, self, "12").map((x) => x.id)).toEqual(["12", "120"])
  expect(blockerChoices(issues, self, "DEV-120").map((x) => x.id)).toEqual(["120"])
  expect(blockerChoices(issues, self, "thread").map((x) => x.id)).toEqual(["120"])
  expect(blockerChoices(issues, self, "message").map((x) => x.id)).toEqual(["12"])
})

test("in the B picker typed digits select that issue first, then numbers that start with them, then titles (DEV-10160)", () => {
  const i = (id: string, text: string) => toIssue(task(id, {}, { text, task: { state: "ready", needs: [] } }), [team])!
  const issues = [i("12", "Message field"), i("5", "Planning"), i("120", "Thread lines"), ...Array.from({ length: 10 }, (_, k) => i(String(200 + k), `Fix the 12 hour clock ${k}`))]
  const self = issues[1]!
  const got = blockerChoices(issues, self, "12").map((x) => x.id)
  expect(got.slice(0, 3)).toEqual(["12", "120", "209"])
  expect(got.length).toBe(8)
})

describe("the filter row", () => {
  const teams = [{ channel: "dev", key: "DEV", name: "Dev" }, { channel: "home", key: "HOME", name: "Home" }]
  const issue = (id: string, title: string, o: Partial<Issue> = {}) => make(id, { title, ...o })
  const none = { team: null, project: null, repo: null, query: "" }

  test("a search matches a number from the start, a key, or every word of the title", () => {
    const i = issue("92", "Search and the filter row")
    for (const q of ["", "92", "9", "#92", "DEV-92", "dev-92", "filter search", "ROW"]) expect(matchesQuery(i, q)).toBe(true)
    for (const q of ["2", "93", "filter sort"]) expect(matchesQuery(i, q)).toBe(false)
  })

  test("bare digits match the title too; a number marked as one (#, DEV-) only the key (DEV-10160)", () => {
    const page = issue("7", "Fix 404 page")
    expect(matchesQuery(page, "404")).toBe(true)
    expect(matchesQuery(issue("404", "Something else"), "404")).toBe(true)
    for (const q of ["#404", "DEV-404"]) expect(matchesQuery(page, q)).toBe(false)
  })

  test("team, project and repo each narrow it; a sub-issue takes its parent's project and repo", () => {
    const parent = issue("1", "Parent", { project: "screen", repo: "board-screen" })
    const child = issue("2", "Child", { parent: "1" })
    const other = issue("3", "Other", { team: teams[1]!, project: "lab" })
    expect(passes(parent, { ...none, project: "screen", repo: "board-screen" })).toBe(true)
    expect(passes(child, { ...none, project: "screen" }, parent)).toBe(true)
    expect(passes(child, { ...none, repo: "board-screen" })).toBe(false)
    expect(passes(other, { ...none, team: "DEV" })).toBe(false)
    expect(passes(other, { ...none, team: "HOME", project: "lab" })).toBe(true)
  })

  test("its values: teams, projects by name then loose slugs, repos from the config and issues", () => {
    const projects = [{ slug: "screen", id: "9", name: "Board screen", about: "", branch: null, update: null, updateAt: null }]
    const issues = [issue("1", "a", { project: "lab", repo: "lab" }), issue("2", "b", { project: "screen" })]
    expect(filterValues({ field: "team", issues, projects, teams, repos: [] }).map((v) => v.name)).toEqual(["Dev", "Home"])
    expect(filterValues({ field: "project", issues, projects, teams, repos: [] })).toEqual([{ value: "screen", name: "Board screen" }, { value: "lab", name: "lab" }])
    expect(filterValues({ field: "repo", issues, projects, teams, repos: ["dotfiles", "lab"] }).map((v) => v.value)).toEqual(["dotfiles", "lab"])
  })

  test("a repo only issues name, not the config, comes after the config's and says so (DEV-11316)", () => {
    const issues = [issue("1", "a", { repo: "nope" }), issue("2", "b", { repo: "lab" }), issue("3", "c", { repo: "abc" })]
    expect(filterValues({ field: "repo", issues, projects: [], teams, repos: ["lab", "dotfiles"] })).toEqual([
      { value: "dotfiles", name: "dotfiles" },
      { value: "lab", name: "lab" },
      { value: "abc", name: "abc ✕ not in config", stray: true },
      { value: "nope", name: "nope ✕ not in config", stray: true },
    ])
  })
})

describe("sub-issues and folds", () => {
  const issue = (id: string, o: Partial<Issue> = {}) => make(id, { title: `Issue ${id}`, ...o })
  const parent = issue("10", { status: "progress" })
  const kids = [issue("13", { parent: "10" }), issue("11", { parent: "10", status: "done" }), issue("12", { parent: "10", status: "progress" }), issue("14", { parent: "10", status: "canceled" })]
  const all = [parent, ...kids, issue("20")]

  test("a parent label is the parent's id, given as an id or a key", () => {
    expect(parentId("10")).toBe("10")
    expect(parentId("DEV-10")).toBe("10")
    expect(parentId(undefined)).toBe(null)
    expect(toIssue(task("11", { parent: "DEV-10" }), [team])!.parent).toBe("10")
  })

  test("a parent's sub-issues, oldest first, canceled ones aside", () => {
    const m = subIssues(all)
    expect(m.get("10")!.map((i) => i.id)).toEqual(["11", "12", "13"])
    expect(m.has("20")).toBe(false)
  })

  test("a parent counts its sub-issues done, and says when it or any of them waits for Jacob", () => {
    const m = subIssues(all)
    expect(family(parent, m, new Set())).toEqual({ done: 1, total: 3, parked: 0, you: false, working: false, column: "progress" })
    expect(family(parent, m, new Set(["13"]))!.you).toBe(true)
    expect(family(parent, m, new Set(["10"]))!.you).toBe(true)
    expect(family(issue("20"), m, new Set())).toBe(null)
  })

  test("a parent says when an agent works on any issue under it, a grandchild's too (DEV-10063)", () => {
    const m = subIssues([...all, issue("15", { parent: "12" })])
    expect(family(parent, m, new Set(), new Set(["13"]))!.working).toBe(true)
    expect(family(parent, m, new Set(), new Set(["15"]))!.working).toBe(true)
    expect(family(parent, m, new Set(), new Set(["20"]))!.working).toBe(false)
    expect(family(parent, m, new Set(["15"]))!.you).toBe(true)
  })

  test("a parent's column follows its sub-issues (DEV-10063)", () => {
    const col = (own: Status, ...kids: Status[]) => {
      const p = issue("1", { status: own })
      const all = [p, ...kids.map((s, n) => issue(String(n + 2), { parent: "1", status: s }))]
      return columnOf(p, subIssues(all))
    }
    expect(col("todo", "done", "done")).toBe("done")
    expect(col("todo", "done", "review")).toBe("review")
    expect(col("todo", "todo", "progress")).toBe("progress")
    expect(col("todo", "todo", "review")).toBe("progress") // started, not all in review
    expect(col("todo", "todo", "done")).toBe("progress")
    expect(col("backlog", "done", "done", "canceled")).toBe("done") // canceled ones aside
    // Nothing started: its own, but never past Todo, so a Done parent doesn't hide open work.
    expect(col("todo", "todo", "backlog")).toBe("todo")
    expect(col("backlog", "todo")).toBe("backlog")
    expect(col("done", "todo")).toBe("todo")
    expect(col("done", "progress")).toBe("progress")
    expect(col("done", "done")).toBe("done")
    // Work of its own in flight (its agent, its review, its landing): its own column, whatever theirs.
    expect(col("progress", "todo")).toBe("progress")
    expect(col("review", "backlog")).toBe("review")
    expect(col("review", "done")).toBe("review")
    expect(col("progress", "done", "done")).toBe("progress")
    expect(col("canceled", "progress")).toBe("canceled")
    expect(col("progress")).toBe("progress") // no sub-issues: its own
    // A sub-issue with sub-issues counts by its own column.
    const g = [issue("1", { status: "todo" }), issue("2", { parent: "1", status: "todo" }), issue("3", { parent: "2", status: "progress" })]
    expect(columnOf(g[0]!, subIssues(g))).toBe("progress")
  })

  test("a parent moves only where its card would show it, and into Done only when its sub-issues are (DEV-10063)", () => {
    const fam = (own: Status, kid: Status) => {
      const p = issue("1", { status: own })
      return { p, kids: subIssues([p, issue("2", { parent: "1", status: kid })]) }
    }
    let f = fam("todo", "todo")
    expect(parentCantMove(f.p, "progress", f.kids)).toBe(null)
    expect(parentCantMove(f.p, "backlog", f.kids)).toBe(null)
    expect(parentCantMove(f.p, "done", f.kids)).toMatch(/open sub-issues/)
    f = fam("todo", "progress") // shown In Progress: back to Todo would show nothing
    expect(parentCantMove(f.p, "todo", f.kids)).toMatch(/follows its sub-issues/) // its own already: nothing would move
    expect(parentCantMove(f.p, "backlog", f.kids)).toMatch(/follows its sub-issues/)
    expect(parentCantMove(f.p, "review", f.kids)).toBe(null)
    f = fam("review", "done")
    expect(parentCantMove(f.p, "done", f.kids)).toBe(null)
    expect(parentCantMove(issue("9"), "done", f.kids)).toBe(null) // no sub-issues: any move
  })

  test("two issues that name each other as parent are both top-level, with no sub-issues (DEV-10063)", () => {
    const loop = [issue("110", { parent: "111" }), issue("111", { parent: "110" }), issue("112", { parent: "110" }), issue("113", { parent: "113" })]
    const byId = new Map(loop.map((i) => [i.id, i]))
    expect(inLoop(byId.get("110")!, byId)).toBe(true)
    expect(inLoop(byId.get("113")!, byId)).toBe(true)
    expect(inLoop(byId.get("112")!, byId)).toBe(false)
    expect(ancestorIs(byId.get("110")!, byId, () => true)).toBe(false)
    expect(ancestorIs(byId.get("112")!, byId, (p) => p.id === "110")).toBe(true)
    expect(ancestorIs(byId.get("112")!, byId, (p) => p.id === "111")).toBe(false) // 110's label counts as none
    const m = subIssues(loop)
    expect([...m.keys()]).toEqual(["110"])
    expect(m.get("110")!.map((i) => i.id)).toEqual(["112"])
  })

  test("a parent label naming no issue makes no sub-issue", () => {
    expect(subIssues([issue("5", { parent: "99" })]).size).toBe(0)
  })

  test("a fold opens in place: an open parent's sub-issues under it, one level deeper, whatever their status", () => {
    const m = subIssues([...all, issue("15", { parent: "12" })])
    expect(foldRows([parent, issue("20")], m, new Set()).map((r) => r.issue.id)).toEqual(["10", "20"])
    expect(foldRows([parent, issue("20")], m, new Set(["10"])).map((r) => `${r.issue.id}:${r.depth}`)).toEqual(["10:0", "11:1", "12:1", "13:1", "20:0"])
    expect(foldRows([parent], m, new Set(["10", "12"])).map((r) => `${r.issue.id}:${r.depth}`)).toEqual(["10:0", "11:1", "12:1", "15:2", "13:1"])
  })

  test("a sub-issue works in its own repo, else its parent's, else its grandparent's", () => {
    const byId = new Map([issue("1", { repo: "lab" }), issue("2", { parent: "1" }), issue("3", { parent: "2" }), issue("4", { parent: "1", repo: "other" })].map((i) => [i.id, i]))
    expect(repoOf(byId.get("3")!, byId)).toBe("lab")
    expect(repoOf(byId.get("4")!, byId)).toBe("other")
    expect(repoOf(issue("9"), byId)).toBe(null)
  })

  test("an issue's ancestors are walked up, and a parent label that loops stops", () => {
    const byId = new Map([...all, issue("15", { parent: "12" })].map((i) => [i.id, i]))
    expect(ancestorIs(byId.get("15")!, byId, (p) => p.id === "10")).toBe(true)
    expect(ancestorIs(byId.get("10")!, byId, () => true)).toBe(false)
    const loop = new Map([issue("1", { parent: "2" }), issue("2", { parent: "1" })].map((i) => [i.id, i]))
    expect(ancestorIs(loop.get("1")!, loop, (p) => p.id === "3")).toBe(false)
  })
})
