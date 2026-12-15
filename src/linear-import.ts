// A Linear issue as a board issue (DEV-13111, from DEV-12679's proposal, docs/proposals/linear.md
// sections 2, 3 and 5): its text, its labels, where it lands, and the event that brings the comments
// made before the import. Pure: Actions.importLinear (src/actions.ts) reads Linear and writes the board.
//
// What it keeps to:
// - The text is Linear's title, then its description as Linear's Markdown, then a last line `From
//   Linear: ENG-482 · <url>`; a description too long for the board's 10,000 characters is cut with `…`
//   before that line, since the link is the way to the rest.
// - The labels tie it to Linear: `linear=<identifier>` (what the PR flow names), `linear.id=<UUID>`
//   (what never changes, and what a second import asks by), `linear.branch=<branchName>` (what branch
//   naming takes). Linear's own labels, priority, estimate and cycle aren't copied: they'd go stale.
// - The comments so far are one event, oldest first, cut to fit with `…` and the link.

import type { LinearConfig } from "./config"
import type {
  LinearComment,
  LinearIssue,
  LinearIssueRef,
} from "./linear"
import {
  isBranchName,
  type Team,
} from "./model"
import {
  labelFits,
  LINEAR,
  LINEAR_BRANCH,
  LINEAR_ID,
} from "./labels"

/** Why an import can't start: the config has no `linear` (`issue linear`, the screen's I, DEV-13114). */
export function linearNotSetUp(config: { linear?: LinearConfig }): string | null {
  return config.linear ? null : 'Linear isn\'t set up here: add "linear": { "teams": { "ENG": { "team": "DEV" } } } to the config, and its read-only key to the keychain (docs/linear.md)'
}

/** What Linear is asked for, from what Jacob typed or pasted (`issue linear`, the screen's key): a
 *  Linear link, a UUID or a key (ENG-482) as it is; anything else with a key in it (a branch name,
 *  `jacob/eng-482-fix-checkout`, `eng-482/fix`, `jacob-eng-482-fix`) as the first key in it,
 *  upper-cased. src/linear.ts says when it names no issue. */
export function linearKeyOf(ref: string): string {
  const s = ref.trim()
  if (/^https?:\/\//.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(s)) return s
  const key = s.match(/(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]*)-(\d+)(?![0-9])/)
  return key ? `${key[1]!.toUpperCase()}-${key[2]}` : s
}

/** The most characters a board message holds (src/field.ts's limit). */
const MAX = 10_000

/** The last line of an imported issue's description. */
export const fromLinear = (i: Pick<LinearIssue, "identifier" | "url">) => `From Linear: ${i.identifier} · ${i.url}`

/** An issue's text as the board holds it (the first line its title): Linear's title, its description,
 *  `parent` (a line naming its Linear parent when that isn't its board parent), and the From Linear
 *  line, the description cut with `…` so the whole fits. */
export function importText(i: Pick<LinearIssue, "identifier" | "title" | "description" | "url">, parent: string | null = null): string {
  const title = i.title.replace(/\s+/g, " ").trim() || i.identifier
  const tail = [parent, fromLinear(i)].filter(Boolean).join("\n\n")
  const description = i.description.trim()
  const whole = (d: string) => `${title}\n\n${d ? `${d}\n\n` : ""}${tail}`
  if (whole(description).length <= MAX) return whole(description)
  const room = MAX - whole("…").length
  return whole(`${cut(description, room).trimEnd()}…`)
}

/** The line naming a Linear parent that isn't on the board as an open issue. */
export const parentLine = (p: LinearIssueRef) => `A sub-issue of ${p.identifier} in Linear: ${p.title}`

/** The labels that tie a board issue to `i`. `linear.branch` only when the board takes it as a label
 *  and git as a branch's name: otherwise branch naming makes its own (src/model.ts branchName). */
export function linearLabels(i: Pick<LinearIssue, "id" | "identifier" | "branchName">): Record<string, string> {
  const branch = i.branchName.trim()
  return { [LINEAR]: i.identifier, [LINEAR_ID]: i.id, ...(branch && labelFits(branch) && isBranchName(branch) ? { [LINEAR_BRANCH]: branch } : {}) }
}

/** Where an import lands: the team `team` names (a key or channel), else the config's for the Linear
 *  team, else the first team; the project `project` names, else the config's for the Linear project,
 *  else the Linear team's, else none. A string is why it can't: `team` names no team of the config. */
export function importPlace(i: Pick<LinearIssue, "team" | "project">, config: { teams: Team[]; linear?: LinearConfig }, o: { team?: string; project?: string } = {}): { team: Team; project: string | null } | string {
  const map = config.linear?.teams[i.team.key.toUpperCase()]
  const want = o.team ?? map?.team
  const team = want ? config.teams.find((t) => t.key === want.toUpperCase() || t.channel === want) : config.teams[0]
  if (!team) return `no team ${want}: the config has ${config.teams.map((t) => t.key).join(", ")}`
  const project = o.project ?? (i.project ? config.linear?.projects[i.project.name] : undefined) ?? map?.project ?? null
  return { team, project }
}

/** The newest time an import read: the issue's `updatedAt` or its newest comment's `createdAt`. What
 *  the look takes as already on the board. */
export function linearAt(i: Pick<LinearIssue, "updatedAt" | "comments">): string {
  const times = [i.updatedAt, ...i.comments.map((c) => c.createdAt)].filter((t) => Date.parse(t))
  return times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), times[0] ?? new Date(0).toISOString())
}

/** The event that brings the comments made before the import (kind=linear): its first line the line
 *  the thread shows (`4 comments in Linear before import`), then each comment, oldest first, under who
 *  wrote it and when, folded under that line. Cut to fit with `…` and the link. Null with no comments. */
export function beforeText(i: Pick<LinearIssue, "identifier" | "url" | "comments">): string | null {
  const n = i.comments.length
  if (!n) return null
  const head = `${n} comment${n === 1 ? "" : "s"} in Linear before import`
  const body = i.comments.map(commentText).join("\n\n")
  const whole = `${head}\n\n${body}`
  if (whole.length <= MAX) return whole
  const more = `\n\n…\n\nThe rest is in Linear: ${i.url}`
  return `${head}\n\n${cut(body, MAX - head.length - 2 - more.length).trimEnd()}${more}`
}

/** One comment as the event shows it: who and when (UTC, so it reads the same anywhere), then its text. */
const commentText = (c: LinearComment) => `**${c.by?.name ?? "someone"}** · ${c.createdAt.replace("T", " ").replace(/:\d\d(\.\d+)?Z$/, " UTC")}\n\n${c.body.trim()}`

/** `text`'s first `n` characters, never through a surrogate pair. */
const cut = (text: string, n: number) => text.slice(0, Math.max(0, n)).replace(/[\uD800-\uDBFF]$/, "")
