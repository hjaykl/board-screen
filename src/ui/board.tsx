// A project's board: its head, the tabs, the kanban's columns and their cards, and a card's mark
// (what its agent is doing, or who it waits for).

import {
  ago,
  blockedMark,
  COLUMNS,
  firstLine,
  type Issue,
  type MilestoneRow,
  milestoneText,
  type Project,
  type Status,
} from "../model"
import {
  doneMark,
  parkedMark,
} from "../parked"
import { stuckMark } from "../stuck"
import { parentChip } from "../sub-issues"
import type {
  Live,
  Watcher,
} from "../watch"
import {
  BOLD,
  fit,
  keyWidth,
  pad,
  SPIN,
  t,
} from "./theme"
import { TITLE } from "./copy"
import {
  type Tab,
  TABS,
} from "./view"

// ---- A project's head

/** Its lines, the gap under them included: one more for a project with milestones. */
export const projectHeadLines = (milestones: MilestoneRow[]) => (milestones.length ? 4 : 3)

/** Above a project's board: its description and branch, then its latest update (the keeper's) and
 *  its age, then its milestones in order with their progress (DEV-13974). Two lines (three with
 *  milestones) and a gap, whatever the width; the name is in the header already. */
export function ProjectHead({ project, width, milestones = [] }: { project: Project; width: number; milestones?: MilestoneRow[] }) {
  const branch = `⎇ ${project.branch ?? "main"}`
  const bw = Bun.stringWidth(branch)
  const about = fit(firstLine(project.about), width - bw - 2)
  const age = project.updateAt ? `  ${ago(project.updateAt)}` : ""
  const update = project.update ? firstLine(project.update) : null
  return (
    <box flexDirection="column" height={projectHeadLines(milestones)} flexShrink={0}>
      <text>
        <span fg={t.dim}>{pad(about, width - bw)}</span>
        <span fg={project.branch ? t.text : t.dim}>{branch}</span>
      </text>
      {update ? (
        <text>
          <span fg={t.text}>{fit(update, width - Bun.stringWidth(age))}</span>
          <span fg={t.dim}>{age}</span>
        </text>
      ) : (
        <text fg={t.faint}>No update yet.</text>
      )}
      {milestones.length ? <MilestoneLine rows={milestones} width={width} /> : null}
    </box>
  )
}

/** A project's milestones on one line, in order: `✓ Setup · 5/5   ◆ Work laptop · 9/17   ◇ Release · 0/4`,
 *  the current one bold. Where they don't all fit, the finished ones before the current one become
 *  their count (`✓ 2`), then the last one shown has its name cut, never its count, and those after it
 *  go. Each sign says what its colour does (milestoneText). */
function MilestoneLine({ rows, width }: { rows: MilestoneRow[]; width: number }) {
  const GAP = "   "
  const all = rows.map((r) => ({ s: milestoneText(r), r }))
  const lineW = (xs: { s: string }[]) => Bun.stringWidth(xs.map((x) => x.s).join(GAP))
  const before = rows.findIndex((r) => !r.finished)
  const done = before < 0 ? rows.filter((r) => r.finished).length : before
  const shown = lineW(all) <= width || done < 2 ? all : [{ s: `✓ ${done}`, r: null }, ...all.slice(done)]
  let left = width
  return (
    <text selectable={false}>
      {shown.map((x, k) => {
        const gap = k ? GAP : ""
        if (left - gap.length < (k ? 8 : 2)) return null
        const s = x.r ? milestoneText(x.r, { width: left - gap.length }) : fit(x.s, left - gap.length)
        if (Bun.stringWidth(s) > left - gap.length) return void (left = 0)
        // One cut short ends the line: what comes after it would read as part of it.
        left = s.includes("…") ? 0 : left - gap.length - Bun.stringWidth(s)
        const c = !x.r || x.r.finished ? t.dim : x.r.unknown ? t.bad : x.r.current ? t.accent : t.text
        return (
          <span key={k} fg={c} attributes={x.r?.current ? BOLD : 0}>
            {gap + s}
          </span>
        )
      })}
    </text>
  )
}

// ---- Board

export const BACKLOG: (typeof COLUMNS)[number] = { status: "backlog", name: "Backlog", icon: "◌" }
/** The backlog's list of canceled issues a search matches, under its own (DEV-11178). */
export const CANCELED: (typeof COLUMNS)[number] = { status: "canceled", name: "Canceled", icon: "✕" }

/** The board view's tabs, `tabs` those shown (PRs only where pull requests are on, DEV-12729), and
 *  `flat` after them while the view shows sub-issues flat (DEV-17928): nested is the default, so only
 *  the other mode is said. */
export function Tabs({ at, flat = false, tabs = TABS }: { at: Tab; flat?: boolean; tabs?: typeof TABS }) {
  return (
    <text flexShrink={0} selectable={false}>
      {"  "}
      {tabs.map((x) => (
        <span key={x.tab} fg={x.tab === at ? t.accent : t.dim} attributes={x.tab === at ? BOLD : 0}>
          {`${x.tab === at ? "▸" : " "} ${x.name} `}
        </span>
      ))}
      {flat ? <span fg={t.dim}>{" · flat"}</span> : null}
    </text>
  )
}

// issues: the rows shown, an open parent's sub-issues under it; count: the column's own cards;
// depth: how far under its parent each row hangs (0 for the column's own).
type Column = (typeof COLUMNS)[number] & { issues: Issue[]; count: number; depth: Map<string, number> }
// summary: what a parent's card says in flat mode in place of its count, and its short form
// (`3/7 · 1 in review`, `3/7 ◑1`; DEV-17928).
type Family = { done: number; total: number; parked?: number; you: boolean; working?: boolean; column?: Status; summary?: { s: string; short: string } }

/** A parent's card has one mark too: its sub-issues done of all (`1/4`), or `● you` when it or any
 *  of them waits for Jacob. A question in its own tab, or something live on the parent itself
 *  (merging, working, stopped, stuck), still says so. An agent at work under it (a worker, a
 *  reviewer, a landing) puts a spinner before the count (`⠋ 1/3`), so a folded parent doesn't
 *  hide work in flight (DEV-10063). In flat mode the count grows into the family's summary
 *  (`3/7 · 1 in review · 1 stuck`, DEV-17928), with its short form (`3/7 ◑1 ⚠1`) for a narrow card;
 *  a flat parent is never `working`, since its sub-issues' cards show their own spinners. */
export function familyMark(own: ReturnType<typeof mark>, f: Family, frame = 0): ReturnType<typeof mark> {
  if (own.s.startsWith("⚠")) return own
  if (f.you) return { s: "● you", c: t.you, live: true }
  // A parked parent (DEV-17906, its PR is the family's) says so, and for how long: its sub-issues
  // being done is what parked it, so their count would read as finished.
  if (own.live || own.parked) return own
  const count = `${f.done}/${f.total}`
  // Parked sub-issues aren't done (DEV-17906): the count says how many of the rest are (`3/4 · 1 parked`).
  const nested = f.parked ? { s: `${count} · ${f.parked} parked`, short: `${count} ⏸${f.parked}` } : null
  const whole = f.summary?.s ?? nested?.s ?? count
  const shortOf = f.summary?.short ?? nested?.short
  const short = shortOf && shortOf !== whole ? { short: shortOf } : {}
  if (f.working) return { s: `${SPIN[frame % SPIN.length]} ${count}`, c: t.working, live: true }
  return { s: whole, ...short, c: f.done === f.total ? t.text : t.dim }
}

const statusIcon = (s: Status) => COLUMNS.find((c) => c.status === s)?.icon ?? (s === "backlog" ? "◌" : "✕")
export const statusName = (s: Status) => COLUMNS.find((c) => c.status === s)?.name ?? s[0]!.toUpperCase() + s.slice(1)
const INDENT = 2 // columns per level a sub-issue hangs under its parent

/** A card's mark: one, by rank (the board-design brief's table). In Review the reviewer's latest
 *  verdict is the mark only when nothing else is (DEV-10158). The one exception to one mark: while
 *  Jacob's approval stands through a fix (src/approval.ts, DEV-10841), a dim `✓ you` comes last
 *  (`⠹ reviewing ✓ you`), and only when it fits whole (fitMark). */
export function mark(
  i: Issue,
  live: Live | null,
  frame: number,
  reviewing: Live | null = null,
  keyOf: (id: string) => string = (id) => `#${id}`,
  verdict: { s: string; verdict: string } | null = null,
): Mark {
  const m = oneMark(i, live, frame, reviewing, keyOf, verdict)
  const stands = i.approved && !i.merging && (i.status === "progress" || i.status === "review")
  return stands ? { ...m, ok: "✓ you" } : m
}

// s: the mark; short: what a narrow card says instead (DEV-10158), when it differs; ok: Jacob's
// approval, still standing, after it; live: something is happening or waits for Jacob (not a quiet
// ◇ or a blocked-by), which a parent's card shows over its sub-issue count. Said here, not read off
// the colour: under NO_COLOR every colour is undefined.
type Mark = { s: string; short?: string; c: string | undefined; ok?: string; live?: true; parked?: true }

function oneMark(i: Issue, live: Live | null, frame: number, reviewing: Live | null, keyOf: (id: string) => string, verdict: { s: string; verdict: string } | null): Mark {
  const spin = SPIN[frame % SPIN.length]
  if (live?.state === "blocked") return { s: `⚠ ${live.msg ?? "asks"}`, short: "⚠ prompt", c: t.you, live: true }
  if (reviewing?.state === "blocked") return { s: `⚠ reviewer: ${reviewing.msg ?? "asks"}`, short: "⚠ reviewer", c: t.you, live: true }
  if (i.merging) return { s: `${spin} merging`, short: `${spin} merge`, c: t.working, live: true }
  // Its agent didn't start, and why (DEV-18131).
  if (i.startFailed) return { s: `✕ ${i.startFailed.why}`, short: "✕ no start", c: t.bad, live: true }
  // Stuck (the runner's judgement, src/stuck.ts): the reason is its mark.
  if (i.stuck && i.status !== "done" && i.status !== "canceled") return { ...stuckMark(i.stuck, { turnAt: i.turnAt }), c: i.stuck.kind === "gone" ? t.bad : t.you, live: true }
  if (i.status === "done" && i.leftover && !i.turnAt && !i.waitingYou) return { s: "⚠ not cleared up", short: "⚠ cleanup", c: t.you, live: true }
  if (i.waitingYou) return { s: "● you", c: t.you, live: true }
  // Approved and parked (DEV-17906): where its work is and for how long; O opens its PR.
  if (i.parked) return { ...parkedMark(i.parked), c: t.text, parked: true }
  // Its pull request has it (prs on, DEV-12608): prMark says whose move it is.
  if (i.status === "review" && i.review === "pr") return prMark(i.pr)
  if (i.status === "review" && i.review === "handoff") return { s: "◌ to merge", short: "◌ merge", c: t.dim }
  if (reviewing) return { s: `${spin} reviewing`, short: `${spin} review`, c: t.working, live: true }
  // Who has its review, when nothing live says more.
  if (i.status === "review" && i.review === "you") return { s: "● you", c: t.you, live: true }
  // Its review waits for one of the project's agents to finish (DEV-13287).
  if (i.status === "review" && i.review === "agent" && i.reviewDue) return { s: "◌ reviewer waits", short: "◌ waits", c: t.dim }
  if (i.status === "review" && i.review === "agent") return { s: "◇ reviewer", short: "◇ review", c: t.dim }
  if (live?.state === "working") return { s: `${SPIN[frame % SPIN.length]} ${i.agent ?? "agent"}`, c: t.working, live: true }
  if (live && (live.state === "error" || live.state === "gone") && i.status !== "done") return { s: "✕ stopped", c: t.bad, live: true }
  const blocked = blockedMark(i, keyOf)
  if (blocked) return { s: blocked, short: bareKey(blocked, i.team.key), c: t.dim } // ⊘ 1103, but ⊘ OPS-12
  // In review with nothing else to say: the reviewer's verdict is the mark. Beside another it was a
  // second mark, which the brief rules out (DEV-10158); Home and the thread still show it.
  if (i.status === "review" && verdict) return { s: verdict.s, c: verdict.verdict === "approve" ? t.working : t.you, live: true }
  if (i.agent && i.status !== "done" && i.status !== "canceled") return { s: `◇ ${i.agent}`, c: t.dim }
  // A finished issue says only where its work went, when that isn't shipped the usual way (DEV-17906):
  // its PR merged, or landed on main and not pushed. Else nothing (the brief's mark table, DEV-10160).
  const done = i.status === "done" ? doneMark({ merged: i.pr?.state === "merged" ? i.pr.number : null, landed: i.landed?.into ?? null, pushed: !!i.landed?.pushed }) : null
  if (done) return { s: done.s, short: done.short, c: done.his ? t.you : t.dim }
  return { s: "", c: t.dim }
}

/** An issue's mark while its pull request has it (DEV-12700; the proposal's "The draft is Jacob's"): `● PR #14`
 *  while it's a draft (his: he marks it ready) or teammates' feedback waits for his go (DEV-12718), `◇ PR #14` once ready (the team's), `● PR #14 closed`
 *  when closed without merging (his: nothing moves until he says), and `◇ 2 PRs` with several. Under
 *  NO_COLOR the shape says whose it is (● his, ◇ someone else's) and the words the rest. Before the PR
 *  is opened (its description being written), `◇ PR`. */
export function prMark(pr: Issue["pr"]): Mark {
  if (!pr) return { s: "◇ PR", c: t.dim }
  const what = pr.count > 1 ? `${pr.count} PRs` : `PR #${pr.number}`
  // Teammates' feedback with its worker's view waits for his go (DEV-12718), or it's a draft.
  if ((pr.feedback && pr.state === "ready") || pr.state === "draft") return { s: `● ${what}`, c: t.you, live: true }
  if (pr.state === "closed") return { s: `● ${what} closed`, short: "● closed", c: t.you, live: true }
  return { s: `◇ ${what}`, c: t.dim }
}

export function Board(p: {
  /** Flat (DEV-17928): a sub-issue's nearest parent's title, for its chip; null for a top-level
   *  issue, and always in nested mode, where a sub-issue hangs under its parent instead. */
  chipOf?: (i: Issue) => string | null
  columns: Column[]
  empty?: string | null
  family: (i: Issue) => Family | null
  filtered?: boolean
  /** Sub-issues flat (DEV-17928): no folds, so a parent's card has no ▸. */
  flat?: boolean
  frame: number
  height: number
  keyOf: (id: string) => string
  narrow: boolean
  open: Set<string>
  selected: Issue | null
  /** Flat (DEV-17928): the selected card's tree, which stands out (`│` beside each card) while the
   *  rest dims; null when the selection is in none, or nested. */
  tree?: Set<string> | null
  verdictOf: (i: Issue) => { s: string; verdict: string } | null
  watcher: Watcher
  width: number
}) {
  // Out of the selected tree: dimmed, mark and all. In it: a bar the selection's `▌` stands out from,
  // since under NO_COLOR the dimming is gone and only the shape says it.
  const outOf = (i: Issue) => !!p.tree && !p.tree.has(i.id)
  const gutter = (i: Issue, on: boolean) => (on ? "▌" : p.tree?.has(i.id) ? "│" : " ")
  const dimmed = (f: Fitted | null, i: Issue): Fitted | null => (f && outOf(i) ? { ...f, c: t.faint } : f)
  // A card's mark, a parent's fold (▸ closed, ▾ open), and how far in it sits.
  const cardOf = (c: Column, i: Issue) => {
    const own = mark(i, p.watcher.live(i), p.frame, p.watcher.reviewing(i), p.keyOf, p.verdictOf(i))
    const f = p.family(i)
    const depth = c.depth.get(i.id) ?? 0
    // A sub-issue under its parent may be in another column: its key says which (◐ DEV-91; a
    // sub-issue with sub-issues of its own, theirs).
    const icon = depth ? statusIcon(f?.column ?? i.status) : ""
    return { m: f ? familyMark(own, f, p.frame) : own, fold: f && !p.flat ? (p.open.has(i.id) ? "▾ " : "▸ ") : "", depth: Math.min(depth, 3), ind: Math.min(depth, 3) * INDENT, key: icon ? `${icon} ${i.key}` : i.key, icon }
  }
  const total = p.columns.reduce((n, c) => n + c.issues.length, 0)
  const backlog = p.columns[0]?.status === "backlog"
  if (!total && p.filtered) return <text fg={t.dim}>Nothing here matches. esc drops the search · f changes the filter.</text>
  if (!total) {
    const where = p.empty ? ` in ${p.empty}` : ""
    return <text fg={t.dim}>{backlog ? `Nothing in the backlog${where}. c adds one.` : `No issues${where} yet. c makes one.`}</text>
  }
  if (p.narrow) {
    // One list grouped by column, scrolled so the selection stays in view.
    const lines: ({ head: Column } | { issue: Issue; col: Column })[] = p.columns.flatMap((c) => [{ head: c }, ...c.issues.map((issue) => ({ issue, col: c }))])
    const at = Math.max(0, lines.findIndex((l) => "issue" in l && l.issue.id === p.selected?.id))
    const fits = Math.max(1, p.height)
    const from = Math.max(0, Math.min(at - fits + 1, lines.length - fits))
    const keyW = p.width >= 60 ? keyWidth(p.columns.flatMap((c) => c.issues.map((i) => i.key))) : 0
    return (
      <box flexDirection="column">
        {lines.slice(from, from + fits).map((l) => {
          if ("head" in l) return <text key={`h-${l.head.status}`} fg={t.dim} selectable={false}>{`${l.head.icon} ${l.head.name} ${l.head.count}`}</text>
          const i = l.issue
          const on = p.selected?.id === i.id
          const { m, fold, ind, key } = cardOf(l.col, i)
          const gone = l.col.status === "canceled" // dimmed: out of sight but for the search
          const kw = keyW && key !== i.key ? keyW + 2 : keyW
          const titleW = p.width - 20 - kw - ind - Bun.stringWidth(fold)
          const title = fit(i.title, titleW - 2)
          // Flat, the parent's chip takes what the title leaves, and goes before the title is cut.
          const parent = p.chipOf?.(i)
          const chip = parent ? parentChip(parent, titleW - 2 - Bun.stringWidth(title) - 1) : null
          const out = outOf(i)
          return (
            <box key={i.id} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text fg={on || p.tree?.has(i.id) ? t.accent : t.faint} selectable={false}>{gutter(i, on) + " ".repeat(ind)}</text>
              {kw ? <text fg={out ? t.faint : t.dim}>{pad(key, kw)}</text> : null}
              {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
              <text id={TITLE + i.id} fg={gone || out ? t.dim : t.text}>{chip ? title : pad(title, titleW)}</text>
              {chip ? <text fg={t.faint} selectable={false}>{pad(` ${chip}`, titleW - Bun.stringWidth(title))}</text> : null}
              {/* The board's left margin and the ▌ take 2: a mark given a cell more wrapped off its row (DEV-17906). */}
              <MarkText f={dimmed(fitMark(m, p.width - 2 - ind - kw - Bun.stringWidth(fold) - titleW), i)} />
            </box>
          )
        })}
      </box>
    )
  }
  const colW = Math.floor((p.width - 2) / p.columns.length)
  const tight = p.height < 4
  return (
    <box flexDirection="row">
      {p.columns.map((c) => {
        const { fits, down } = columnRows(c.issues.length, p.height)
        const at = Math.max(0, c.issues.findIndex((i) => i.id === p.selected?.id))
        const from = Math.max(0, Math.min(at - fits + 1, c.issues.length - fits))
        const below = c.issues.length - from - fits
        const up = from > 0 ? `  ↑ ${from}${down === "inline" && below > 0 ? ` ↓ ${below}` : ""} more` : down === "inline" && below > 0 ? `  ↓ ${below} more` : ""
        const keyW = keyWidth(c.issues.map((i) => i.key)) // of the whole column, so scrolling moves nothing
        const cards = c.issues.map((i) => {
          const card = cardOf(c, i)
          return { i, ...card, kw: card.key === i.key ? keyW : keyW + 2 }
        })
        // A sub-issue's card is narrower by its indent. When that would cut a sub-issue's mark, every
        // sub-issue in the column hangs in one cell a level, not two (DEV-11729): its siblings stay in
        // line, and scrolling moves nothing.
        const footAt = (step: number, x: (typeof cards)[number]) => footOf(x.m, x.i.key, x.icon, x.i.team.key, x.kw, colW - x.depth * step - 2)
        const step = cards.some((x) => x.depth && footAt(INDENT, x).cut) ? 1 : INDENT
        const shown = cards.slice(from, from + fits)
        return (
          <box key={c.status} width={colW} flexDirection="column" paddingRight={1}>
            <text fg={t.dim} selectable={false}>{`${c.icon} ${c.name}  ${c.count}`}</text>
            {/* At its fewest rows (the split's, 3) the head and a card's two lines take them all: the
                line for ↑ and the gap under the card pushed the heads out (DEV-12262). */}
            {tight ? null : <text fg={t.faint} selectable={false}>{up}</text>}
            {shown.map((x, k) => {
              const { i, fold } = x
              const on = p.selected?.id === i.id
              const ind = x.depth * step
              const w = colW - ind
              const fw = Bun.stringWidth(fold)
              const foot = footAt(step, x)
              // Flat, the parent's chip takes what the key and mark leave on the card's second line:
              // the first thing to go as the column narrows (DEV-17928).
              const parent = p.chipOf?.(i)
              const used = Bun.stringWidth(foot.key) + (foot.f?.s ? Bun.stringWidth(foot.f.s + (foot.f.ok ?? "")) + 1 : 0)
              const chip = parent ? parentChip(parent, w - 2 - used) : null
              const bar = gutter(i, on)
              const out = outOf(i)
              return (
                <box key={i.id} flexDirection="row" height={k === shown.length - 1 ? 2 : 3} paddingLeft={ind}>
                  <box flexDirection="column" height={2} backgroundColor={on ? t.selBg : undefined}>
                    <text fg={on || p.tree?.has(i.id) ? t.accent : t.faint} selectable={false}>{`${bar}\n${bar}`}</text>
                  </box>
                  <box flexDirection="column" flexGrow={1} height={2} backgroundColor={on ? t.selBg : undefined}>
                    <box flexDirection="row" height={1}>
                      {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
                      <text id={TITLE + i.id} fg={out ? t.dim : t.text}>{pad(fit(i.title, w - 3 - fw), w - 2 - fw)}</text>
                    </box>
                    <CardFoot f={{ ...foot, f: dimmed(foot.f, i) }} chip={chip} out={out} />
                  </box>
                </box>
              )
            })}
            {below > 0 && down === "line" ? <text fg={t.faint} selectable={false}>{`  ↓ ${below} more`}</text> : null}
          </box>
        )
      })}
    </box>
  )
}

/** How many of a column's `n` cards fit in `height` rows, and where `↓ N more` goes. A column is its
 *  head, the line for `↑ N more` (none at 3 rows, the split's fewest), then cards of 2 lines with a gap
 *  between them, then `↓ N more` when cards are hidden below. The budget counts that last line, and when
 *  it has no row of its own it shares the `↑` line: the split's board, giving rows to the thread's
 *  relation lines, lost its head or its `↑` at 80×24 (DEV-12262 review 1). */
function columnRows(n: number, height: number): { fits: number; down: "line" | "inline" | "none" } {
  if (height < 4) return { fits: 1, down: "none" }
  const room = height - 2 // under the head and the ↑ line
  const all = Math.floor((room + 1) / 3) // k cards take 3k - 1 rows
  if (n <= all) return { fits: n, down: "none" }
  const fits = Math.max(1, Math.floor(room / 3)) // and the ↓ line: 3k rows
  return { fits, down: 3 * fits <= room ? "line" : "inline" }
}

/** Keys without the card's own team's prefix: for a DEV card `DEV-1103` → `1103`, `◐ DEV-12` →
 *  `◐ 12`. Inside one team the number says which issue (DEV-10158); another team's key keeps its
 *  prefix (`⊘ OPS-12`), since `12` alone would name a DEV issue (DEV-11345). */
const bareKey = (key: string, team: string) => key.replace(new RegExp(`\\b${team}-(?=\\d)`, "g"), "")

type Fitted = { s: string; c: string | undefined; ok?: string }

/** What of a mark to show in `w` cells, so it always reads (DEV-10158): its whole text, else its
 *  short form; Jacob's standing approval after it only when it fits whole. `null`
 *  when even the short form doesn't fit, unless `cut`, which then cuts the short form to `w`. */
function fitMark(m: Mark, w: number, cut = true): Fitted | null {
  const width = Bun.stringWidth
  const s = width(m.s) <= w ? m.s : m.short && width(m.short) <= w ? m.short : cut ? fit(m.short ?? m.s, w) : null
  if (s === null) return null
  const ok = m.ok && width(` ${m.ok}`) <= w - width(s) ? ` ${m.ok}` : undefined
  return { s, c: m.c, ...(ok ? { ok } : {}) }
}

/** A card's second line in `w` cells: its key (after a sub-issue's status `icon`) padded to the
 *  column's `kw`, then its mark. When the mark doesn't fit even short, the key loses its team's
 *  prefix before the mark loses its meaning (`1109 ✕ stopped`, DEV-10158), then a sub-issue its
 *  status icon (`1118 ⊘ OPS-1201`, not `○ 1118 ⊘ OPS-1…`, DEV-11729); only past that does the
 *  mark shrink to its sign, and `cut` says so (the column then narrows its indent, DEV-11729). */
function footOf(m: Mark, k: string, icon: string, team: string, kw: number, w: number): { key: string; f: Fitted | null; cut: boolean } {
  const withIcon = (key: string) => (icon ? `${icon} ${key}` : key)
  const bare = bareKey(k, team) + " "
  for (const key of [pad(withIcon(k), kw), withIcon(bare), bare]) {
    const f = fitMark(m, w - Bun.stringWidth(key), false)
    if (f) return { key, f, cut: false }
  }
  // Past all that, the mark's sign alone (`⊘`, `⚠`), whole: never part of a key (`⊘ OPS-120…`).
  // The thread says the rest. A mark without one (`1/4`) is whole or not there.
  const sign = (m.short ?? m.s).split(" ")[0]!
  return { key: bare, f: sign && Bun.stringWidth(sign) <= w - Bun.stringWidth(bare) ? { s: sign, c: m.c } : null, cut: true }
}

function CardFoot({ chip = null, f: { key, f }, out = false }: { chip?: string | null; f: ReturnType<typeof footOf>; out?: boolean }) {
  return (
    <box flexDirection="row" height={1}>
      <text fg={out ? t.faint : t.dim}>{key}</text>
      <MarkText f={f} />
      {chip ? <text fg={t.faint} selectable={false}>{f?.s ? ` ${chip}` : chip}</text> : null}
    </box>
  )
}

function MarkText({ f }: { f: Fitted | null }) {
  if (!f?.s) return null
  return (
    <text selectable={false}>
      <span fg={f.c}>{f.s}</span>
      {f.ok ? <span fg={t.dim}>{f.ok}</span> : null}
    </text>
  )
}
