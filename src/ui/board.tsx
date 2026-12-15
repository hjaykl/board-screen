// A project's board: its head, the tabs, the kanban's columns and their cards, and a card's mark
// (what its agent is doing, or who it waits for).

import { COLUMNS, ago, blockedMark, firstLine, type Issue, type Project, type Status } from "../model"
import { stuckMark } from "../stuck"
import type { Live, Watcher } from "../watch"
import { BOLD, SPIN, fit, keyWidth, pad, t } from "./theme"
import { TITLE } from "./copy"
import { TABS, type Tab } from "./view"

// ---- A project's head

export const PROJECT_HEAD = 3 // its lines, the gap under them included

/** Above a project's board: its description and branch, then its latest update (the keeper's) and
 *  its age. Two lines and a gap, whatever the width; the name is in the header already. */
export function ProjectHead({ project, width }: { project: Project; width: number }) {
  const branch = `⎇ ${project.branch ?? "main"}`
  const bw = Bun.stringWidth(branch)
  const about = fit(firstLine(project.about), width - bw - 2)
  const age = project.updateAt ? `  ${ago(project.updateAt)}` : ""
  const update = project.update ? firstLine(project.update) : null
  return (
    <box flexDirection="column" height={PROJECT_HEAD} flexShrink={0}>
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
    </box>
  )
}

// ---- Board

export const BACKLOG: (typeof COLUMNS)[number] = { status: "backlog", name: "Backlog", icon: "◌" }

export function Tabs({ at }: { at: Tab }) {
  return (
    <text flexShrink={0} selectable={false}>
      {"  "}
      {TABS.map((x) => (
        <span key={x.tab} fg={x.tab === at ? t.accent : t.dim} attributes={x.tab === at ? BOLD : 0}>
          {`${x.tab === at ? "▸" : " "} ${x.name} `}
        </span>
      ))}
    </text>
  )
}

// issues: the rows shown, an open parent's sub-issues under it; count: the column's own cards;
// depth: how far under its parent each row hangs (0 for the column's own).
type Column = (typeof COLUMNS)[number] & { issues: Issue[]; count: number; depth: Map<string, number> }
type Family = { done: number; total: number; you: boolean }

/** A parent's card has one mark too: its sub-issues done of all (`1/4`), or `● you` when it or any
 *  of them waits for Jacob. A question in its own tab, or something live on the parent itself
 *  (merging, working, stopped, stuck), still says so. */
export function familyMark(own: ReturnType<typeof mark>, f: Family): ReturnType<typeof mark> {
  if (own.s.startsWith("⚠")) return own
  if (f.you) return { s: "● you", c: t.you }
  if (own.c === t.working || own.c === t.bad || own.c === t.you) return own
  return { s: `${f.done}/${f.total}`, c: f.done === f.total ? t.text : t.dim }
}

const statusIcon = (s: Status) => COLUMNS.find((c) => c.status === s)?.icon ?? (s === "backlog" ? "◌" : "✕")
export const statusName = (s: Status) => COLUMNS.find((c) => c.status === s)?.name ?? s[0]!.toUpperCase() + s.slice(1)
const INDENT = 2 // columns per level a sub-issue hangs under its parent

/** A card's mark: one, by rank (the board-design brief's table). In Review it may carry the
 *  reviewer's latest verdict as `v`, shown after it (`● you ✓ claude`), unless something live
 *  (a question, merging, stuck, a new review running) outranks it. While Jacob's approval stands
 *  through a fix (src/approval.ts), a dim `✓ you` comes last (`⠹ reviewing ✓ you`). */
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

// s: the mark; v: the reviewer's verdict after it; ok: Jacob's approval, still standing, last.
type Mark = { s: string; c: string | undefined; v?: { s: string; c: string | undefined }; ok?: string }

function oneMark(i: Issue, live: Live | null, frame: number, reviewing: Live | null, keyOf: (id: string) => string, verdict: { s: string; verdict: string } | null): Mark {
  const v = i.status === "review" && verdict ? { v: { s: verdict.s, c: verdict.verdict === "approve" ? t.working : t.you } } : {}
  if (live?.state === "blocked") return { s: `⚠ ${live.msg ?? "asks"}`, c: t.you }
  if (reviewing?.state === "blocked") return { s: `⚠ reviewer: ${reviewing.msg ?? "asks"}`, c: t.you }
  if (i.merging) return { s: `${SPIN[frame % SPIN.length]} merging`, c: t.working }
  // Stuck (the runner's judgement, src/stuck.ts): the reason is its mark.
  if (i.stuck && i.status !== "done" && i.status !== "canceled") return { s: stuckMark(i.stuck, { turnAt: i.turnAt }), c: i.stuck.kind === "gone" ? t.bad : t.you }
  if (i.status === "done" && i.leftover && !i.turnAt && !i.waitingYou) return { s: "⚠ not cleared up", c: t.you }
  if (i.waitingYou) return { s: "● you", c: t.you, ...v }
  if (i.status === "review" && i.review === "team") return { s: "◇ team", c: t.dim, ...v }
  if (i.status === "review" && i.review === "handoff") return { s: "◌ to merge", c: t.dim, ...v }
  if (reviewing) return { s: `${SPIN[frame % SPIN.length]} reviewing`, c: t.working }
  // Who has its review, when nothing live says more.
  if (i.status === "review" && i.review === "you") return { s: "● you", c: t.you, ...v }
  if (i.status === "review" && i.review === "agent") return { s: "◇ reviewer", c: t.dim }
  if (live?.state === "working") return { s: `${SPIN[frame % SPIN.length]} ${i.agent ?? "agent"}`, c: t.working }
  if (live && (live.state === "error" || live.state === "gone") && i.status !== "done") return { s: "✕ stopped", c: t.bad }
  const blocked = blockedMark(i, keyOf)
  if (blocked) return { s: blocked, c: t.dim }
  if ("v" in v) return { s: "", c: t.dim, ...v } // in review, nothing else to say: the verdict alone
  if (i.agent) return { s: `◇ ${i.agent}`, c: t.dim }
  return { s: "", c: t.dim }
}

export function Board(p: { columns: Column[]; selected: Issue | null; width: number; height: number; narrow: boolean; watcher: Watcher; keyOf: (id: string) => string; verdictOf: (i: Issue) => { s: string; verdict: string } | null; frame: number; family: (i: Issue) => Family | null; open: Set<string>; empty?: string | null; filtered?: boolean }) {
  // A card's mark, a parent's fold (▸ closed, ▾ open), and how far in it sits.
  const cardOf = (c: Column, i: Issue) => {
    const own = mark(i, p.watcher.live(i), p.frame, p.watcher.reviewing(i), p.keyOf, p.verdictOf(i))
    const f = p.family(i)
    const depth = c.depth.get(i.id) ?? 0
    // A sub-issue under its parent may be in another column: its key says which (◐ DEV-91).
    return { m: f ? familyMark(own, f) : own, fold: f ? (p.open.has(i.id) ? "▾ " : "▸ ") : "", ind: Math.min(depth, 3) * INDENT, key: depth ? `${statusIcon(i.status)} ${i.key}` : i.key }
  }
  const total = p.columns.reduce((n, c) => n + c.issues.length, 0)
  const backlog = p.columns.length === 1 && p.columns[0]!.status === "backlog"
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
          const kw = keyW && key !== i.key ? keyW + 2 : keyW
          const titleW = p.width - 20 - kw - ind - Bun.stringWidth(fold)
          return (
            <box key={i.id} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text fg={on ? t.accent : t.faint} selectable={false}>{(on ? "▌" : " ") + " ".repeat(ind)}</text>
              {kw ? <text fg={t.dim}>{pad(key, kw)}</text> : null}
              {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
              <text id={TITLE + i.id} fg={t.text}>{pad(fit(i.title, titleW - 2), titleW)}</text>
              <MarkText m={m} w={p.width} free={p.width - 1 - ind - kw - Bun.stringWidth(fold) - titleW} />
            </box>
          )
        })}
      </box>
    )
  }
  const colW = Math.floor((p.width - 2) / p.columns.length)
  const fits = Math.max(1, Math.floor((p.height - 2) / 3))
  return (
    <box flexDirection="row">
      {p.columns.map((c) => {
        const at = Math.max(0, c.issues.findIndex((i) => i.id === p.selected?.id))
        const from = Math.max(0, Math.min(at - fits + 1, c.issues.length - fits))
        const shown = c.issues.slice(from, from + fits)
        const keyW = keyWidth(c.issues.map((i) => i.key)) // of the whole column, so scrolling moves nothing
        return (
          <box key={c.status} width={colW} flexDirection="column" paddingRight={1}>
            <text fg={t.dim} selectable={false}>{`${c.icon} ${c.name}  ${c.count}`}</text>
            <text fg={t.faint} selectable={false}>{from > 0 ? `  ↑ ${from} more` : ""}</text>
            {shown.map((i) => {
              const on = p.selected?.id === i.id
              const { m, fold, ind, key } = cardOf(c, i)
              const w = colW - ind // a sub-issue's card is narrower by its indent
              const fw = Bun.stringWidth(fold)
              const kw = key === i.key ? keyW : keyW + 2
              return (
                <box key={i.id} flexDirection="row" height={3} paddingLeft={ind}>
                  <box flexDirection="column" height={2} backgroundColor={on ? t.selBg : undefined}>
                    <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌\n▌" : " \n "}</text>
                  </box>
                  <box flexDirection="column" flexGrow={1} height={2} backgroundColor={on ? t.selBg : undefined}>
                    <box flexDirection="row" height={1}>
                      {fold ? <text fg={t.dim} selectable={false}>{fold}</text> : null}
                      <text id={TITLE + i.id} fg={t.text}>{pad(fit(i.title, w - 3 - fw), w - 2 - fw)}</text>
                    </box>
                    <box flexDirection="row" height={1}>
                      <text fg={t.dim}>{pad(key, kw)}</text>
                      <MarkText m={m} w={w - kw - 2} />
                    </box>
                  </box>
                </box>
              )
            })}
            {from + fits < c.issues.length ? <text fg={t.faint} selectable={false}>{`  ↓ ${c.issues.length - from - fits} more`}</text> : null}
          </box>
        )
      })}
    </box>
  )
}

/** A card's mark and, after it, the verdict it carries: `● you ✓ claude`, cut to `w` cells. With
 *  room for one cell of the verdict, that is its ✓ or ✕, not an ellipsis. Jacob's standing approval
 *  comes last, only when it fits whole in the `free` cells (else `w`) after the rest of the row. */
function MarkText({ m, w, free = w }: { m: Mark; w: number; free?: number }) {
  const s = fit(m.s, w)
  const gap = m.s && m.v ? " " : ""
  const room = w - Bun.stringWidth(s) - gap.length
  const v = m.v ? (room === 1 ? m.v.s.slice(0, 1) : fit(m.v.s, room)) : ""
  const left = free - Bun.stringWidth(s + (v ? gap + v : ""))
  const ok = m.ok && left > m.ok.length ? ` ${m.ok}` : ""
  return (
    <text selectable={false}>
      <span fg={m.c}>{s}</span>
      {v ? <span fg={m.v!.c}>{gap + v}</span> : null}
      {ok ? <span fg={t.dim}>{ok}</span> : null}
    </text>
  )
}
