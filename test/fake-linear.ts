// A fake of Linear's GraphQL API for tests (DEV-13108): a fetch that answers src/linear.ts's queries,
// told apart by their operation name, from issues, comments and history held in memory. It pages as
// Linear does (50 by default, newest first with `first`, a cursor per page), so a test can hold more
// than 50 of anything. `fail` answers a call some other way (a 401, a 429, a thrown fetch). Every call
// is kept in `calls`. Projects and their milestones too (DEV-16779).

import { Linear } from "../src/linear"

export type FakeUser = { id: string; name: string; displayName: string }
export type FakeState = { id: string; name: string; type: string }
export type FakeTeam = { id: string; key: string; name: string }
export type FakeHistory = {
  actor?: FakeUser | null
  createdAt: string
  fromAssignee?: FakeUser | null
  fromState?: FakeState | null
  fromTeam?: FakeTeam | null
  fromTitle?: string | null
  id: string
  toAssignee?: FakeUser | null
  toState?: FakeState | null
  toTeam?: FakeTeam | null
  toTitle?: string | null
  updatedAt: string
  updatedDescription?: boolean | null
}
export type FakeIssue = {
  id: string
  identifier: string
  title: string
  description?: string | null
  branchName?: string
  state: FakeState
  assignee?: FakeUser | null
  parent?: string | null // its parent's UUID
  team?: { id: string; key: string; name: string }
  project?: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
  history?: FakeHistory[]
  blocks?: string[] // the UUIDs of the issues it blocks
  milestone?: string | null // its project milestone's ID (DEV-16779)
}
/** A project's milestone (DEV-16779): `project` its project's ID. */
export type FakeMilestone = { id: string; name: string; description?: string | null; sortOrder: number; targetDate?: string | null; project: string }
export type FakeComment = { botActor?: { id: string; name: string } | null; body: string; createdAt: string; externalUser?: FakeUser | null; id: string; issueId: string; user?: FakeUser | null }
export type Call = { name: string; variables: Record<string, any>; auth: string | null }

const TEAM = { id: "team-eng", key: "ENG", name: "Engineering" }
export const STARTED: FakeState = { id: "st-started", name: "In Progress", type: "started" }
export const CANCELED: FakeState = { id: "st-canceled", name: "Canceled", type: "canceled" }
export const DONE: FakeState = { id: "st-done", name: "Done", type: "completed" }
export const SAM: FakeUser = { id: "u-sam", name: "Sam Smith", displayName: "sam" }
/** The key's owner: Jacob. */
export const JACOB: FakeUser = { id: "u-jacob", name: "Jacob", displayName: "jacob" }

/** An ISO time `n` minutes after a fixed start: tests never read the clock for Linear's times. */
export const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + n * 60_000).toISOString()

/** A UUID-shaped ID from a number. */
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

export const fakeIssue = (n: number, more: Partial<FakeIssue> = {}): FakeIssue => ({ id: uuid(n), identifier: `ENG-${n}`, title: `Issue ${n}`, description: `About ${n}`, branchName: `jacob/eng-${n}-issue-${n}`, state: STARTED, assignee: SAM, team: TEAM, project: null, createdAt: at(n), updatedAt: at(n), ...more })

export class FakeLinearApi {
  issues: FakeIssue[] = []
  projects: { id: string; name: string }[] = []
  milestones: FakeMilestone[] = []
  comments: FakeComment[] = []
  calls: Call[] = []
  /** Whose key it is (`viewer`). */
  viewer: FakeUser = JACOB
  /** Linear's clock, as its answers' Date header says it (to the second, as HTTP has it): by default
   *  long after every time a test uses. A function, to change it between one call and the next. */
  clock: () => string = () => at(10_000)
  /** Answers a call instead of the fake (a Response, or an Error the fetch throws), when it returns one. */
  fail: (call: Call, n: number) => Response | Error | undefined = () => undefined

  fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init.body)) as { operationName: string; variables: Record<string, any>; query: string }
    const auth = (init.headers as Record<string, string>).Authorization ?? null
    const call = { name: body.operationName, variables: body.variables, auth }
    this.calls.push(call)
    const failed = this.fail(call, this.calls.length)
    if (failed instanceof Error) throw failed
    if (failed) return failed
    const data = this.answer(call)
    const res = data instanceof Response ? data : Response.json({ data })
    res.headers.set("Date", new Date(this.clock()).toUTCString())
    return res
  }

  /** A Linear over this fake, with the key `key` and the clock `now`. */
  linear(o: { key?: string | null; now?: () => number } = {}) {
    return new Linear({ fetch: this.fetch, readKey: async () => (o.key === undefined ? "lin_api_test" : o.key), url: () => "https://linear.test/graphql", now: o.now ?? (() => 0) })
  }

  private answer({ name, variables: v }: Call): unknown {
    const find = (id: string) => this.issues.find((i) => i.id === id || i.identifier === id)
    const one = (id: string, render: (i: FakeIssue) => unknown) => {
      const i = find(id)
      return i ? { issue: render(i) } : notFound()
    }
    switch (name) {
      case "LinearIssue":
        return one(v.id, (i) => ({ ...this.node(i), description: i.description ?? null, url: `https://linear.app/acme/issue/${i.identifier}/x`, branchName: i.branchName ?? "", parent: i.parent ? this.ref(find(i.parent)!) : null, team: i.team ?? TEAM, project: i.project ?? null, projectMilestone: this.milestoneOf(i), updatedAt: i.updatedAt, comments: this.commentsOf(i.id, null), children: this.childrenOf(i.id, null), relations: this.relationsOf(i.id, null), inverseRelations: this.inverseOf(i.id, null) }))
      case "LinearIssueComments":
        return one(v.id, (i) => ({ comments: this.commentsOf(i.id, v.after) }))
      case "LinearIssueChildren":
        return one(v.id, (i) => ({ children: this.childrenOf(i.id, v.after) }))
      case "LinearIssueRelations":
        return one(v.id, (i) => ({ relations: this.relationsOf(i.id, v.after) }))
      case "LinearIssueInverseRelations":
        return one(v.id, (i) => ({ inverseRelations: this.inverseOf(i.id, v.after) }))
      case "LinearViewer":
        return { viewer: this.viewer }
      case "LinearHistory":
        return one(v.id, (i) => ({ history: page(newest(i.history ?? [], "updatedAt"), v.after, 10) }))
      case "LinearLook": {
        const ids = new Set<string>(v.ids)
        const hits = newest(this.issues.filter((i) => ids.has(i.id)), "createdAt")
        return { issues: page(hits, v.after, 50, (i) => ({ ...this.node(i), description: i.description ?? null, project: i.project ?? null, projectMilestone: this.milestoneOf(i), history: page(newest(i.history ?? [], "updatedAt"), null, 10) })) }
      }
      case "LinearProjectMilestones": {
        const p = this.projects.find((x) => x.id === v.id)
        // Linear's own order is by sortOrder; the fake hands them back by ID, so the reader must sort.
        const mine = this.milestones.filter((m) => m.project === v.id).sort((a, b) => a.id.localeCompare(b.id))
        return p ? { project: { projectMilestones: page(mine, v.after, 50, milestone) } } : Response.json({ data: null, errors: [{ message: "Entity not found: Project", extensions: { code: "INPUT_ERROR" } }] })
      }
      case "LinearProjects":
        return { projects: page(this.projects.filter((p) => p.name === v.name), v.after, 50) }
      case "LinearComments": {
        const ids = new Set<string>(v.ids)
        const hits = newest(this.comments.filter((c) => ids.has(c.issueId) && c.createdAt > v.since), "createdAt")
        return { comments: page(hits, v.after, 50, (c) => ({ ...comment(c), issue: { id: c.issueId } })) }
      }
    }
    throw new Error(`the fake Linear has no query ${name}`)
  }

  private milestoneOf = (i: FakeIssue) => {
    const m = i.milestone ? this.milestones.find((x) => x.id === i.milestone) : null
    return m ? milestone(m) : null
  }
  private node = (i: FakeIssue) => ({ id: i.id, identifier: i.identifier, title: i.title, state: i.state, assignee: i.assignee ?? null })
  private ref = (i: FakeIssue) => ({ id: i.id, identifier: i.identifier, title: i.title, state: i.state })
  private commentsOf = (id: string, after: string | null) => page(newest(this.comments.filter((c) => c.issueId === id), "createdAt"), after, 50, comment)
  private relationsOf = (id: string, after: string | null) => page((this.issues.find((i) => i.id === id)?.blocks ?? []).map((to) => ({ id: `rel-${id}-${to}`, type: "blocks", issue: { id }, relatedIssue: { id: to } })), after, 50)
  private inverseOf = (id: string, after: string | null) => page(this.issues.filter((i) => i.blocks?.includes(id)).map((b) => ({ id: `rel-${b.id}-${id}`, type: "blocks", issue: { id: b.id }, relatedIssue: { id } })), after, 50)
  private childrenOf = (id: string, after: string | null) => page(newest(this.issues.filter((i) => i.parent === id), "createdAt"), after, 50, this.ref)
}

const milestone = (m: FakeMilestone) => ({ id: m.id, name: m.name, description: m.description ?? null, sortOrder: m.sortOrder, targetDate: m.targetDate ?? null })
const comment = (c: FakeComment) => ({ id: c.id, body: c.body, createdAt: c.createdAt, user: c.user ?? null, externalUser: c.externalUser ?? null, botActor: c.botActor ?? null })
const newest = <T extends Record<K, string>, K extends string>(xs: T[], k: K) => [...xs].sort((a, b) => b[k].localeCompare(a[k]))
/** One page of `xs` after the cursor (an offset), as a Linear connection. */
function page<T>(xs: T[], after: string | null | undefined, size: number, render: (x: T) => unknown = (x) => x) {
  const from = after ? Number(after) : 0
  const slice = xs.slice(from, from + size)
  return { nodes: slice.map(render), pageInfo: { hasNextPage: from + size < xs.length, endCursor: slice.length ? String(from + slice.length) : null } }
}
/** What Linear answers for an issue it hasn't got (seen on `issue(id:)`): no data, an error. */
const notFound = () => Response.json({ data: null, errors: [{ message: "Entity not found: Issue", extensions: { type: "invalid input", code: "INPUT_ERROR", userPresentableMessage: "Could not find referenced Issue." } }] }, { status: 200 })
