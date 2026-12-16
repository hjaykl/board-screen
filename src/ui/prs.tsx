// The PRs tab (DEV-12729; DEV-12564's proposal, section 4): the open pull requests of the repos in
// view, grouped by who has each (src/ui/pr-rows.ts). A row is four things and one mark (Jacob's rule
// 1: the number, the board key, the title, the mark, the age); the rest is one step in, the detail
// pane that follows the selection at 120 columns. Below 80 a row drops its age, below 60 its key.

import type { Issue } from "../model"
import {
  type DetailLine,
  detailLines,
  type Group,
  prAge,
  type PrRow,
  type Tone,
} from "./pr-rows"
import {
  fit,
  pad,
  t,
} from "./theme"
import type { PrNote } from "./use-prs"

/** The detail pane's width at 120 columns and over, its rule included. */
const DETAIL_W = 44
/** Where the detail pane comes in. */
export const DETAIL_FROM = 120

const toneColour = (tone: Tone) => (tone === "ok" ? t.working : tone === "you" ? t.you : tone === "bad" ? t.bad : tone === "working" ? t.working : t.dim)

export function Prs(p: {
  groups: { group: Group; name: string; rows: PrRow[] }[]
  height: number
  notes: PrNote[]
  repos: number
  selected: PrRow | null
  status: (i: Issue) => string
  width: number
}) {
  const detail = p.width + 2 >= DETAIL_FROM && p.selected
  const listW = detail ? p.width - DETAIL_W : p.width
  const lines: ({ note: PrNote } | { head: string } | { row: PrRow })[] = [...p.notes.map((note) => ({ note })), ...p.groups.flatMap((g) => [{ head: `${g.name} · ${g.rows.length}` }, ...g.rows.map((row) => ({ row }))])]
  const at = Math.max(0, lines.findIndex((l) => "row" in l && l.row.id === p.selected?.id))
  const fits = Math.max(1, p.height)
  const from = Math.max(0, Math.min(at - fits + 1, lines.length - fits))
  const rows = p.groups.flatMap((g) => g.rows)
  const num = (r: PrRow) => (p.repos > 1 ? `${r.name}#${r.pr.number}` : `#${r.pr.number}`)
  const numW = Math.max(...rows.map((r) => Bun.stringWidth(num(r))), 3) + 2
  // Below 80 columns of terminal a row drops its age, below 60 its key too (the proposal's sketch).
  const keyW = p.width + 2 >= 60 ? Math.max(...rows.map((r) => Bun.stringWidth(r.issue?.key ?? "—")), 1) + 2 : 0
  const markW = Math.min(14, Math.max(...rows.map((r) => Bun.stringWidth(r.mark.s)), 9) + 2)
  const ageW = p.width + 2 >= 80 ? 4 : 0
  const titleW = Math.max(4, listW - 2 - numW - keyW - markW - ageW)
  const list = (
    <box flexDirection="column" width={listW} flexShrink={0}>
      {lines.slice(from, from + fits).map((l, k) => {
        if ("note" in l) return <text key={`n${k}`} fg={l.note.bad ? t.bad : t.dim} selectable={false}>{fit(l.note.s, listW)}</text>
        if ("head" in l) return <text key={`h${l.head}`} fg={t.dim} selectable={false}>{l.head}</text>
        const r = l.row
        const on = r.id === p.selected?.id
        return (
          <box key={r.id} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌ " : "  "}</text>
            <text fg={t.dim}>{pad(num(r), numW)}</text>
            {keyW ? <text fg={t.dim}>{pad(r.issue?.key ?? "—", keyW)}</text> : null}
            <text fg={t.text}>{pad(fit(r.pr.title, titleW - 2), titleW)}</text>
            <text fg={toneColour(r.mark.tone)} selectable={false}>{pad(fit(r.mark.s, markW - 1), markW)}</text>
            {ageW ? <text fg={t.dim} selectable={false}>{`${prAge(r.pr).padStart(ageW - 1)} `}</text> : null}
          </box>
        )
      })}
    </box>
  )
  if (!detail || !p.selected) return list
  return (
    <box flexDirection="row" flexGrow={1}>
      {list}
      <box width={1} flexShrink={0} height={p.height}>
        <text fg={t.faint} selectable={false}>{Array.from({ length: p.height }, () => "│").join("\n")}</text>
      </box>
      <Detail lines={detailLines(p.selected, p.status)} width={DETAIL_W - 2} />
    </box>
  )
}

/** The selected PR, in full: `Checks   ✓ 3 passed`, a label's column then its text. */
function Detail({ lines, width }: { lines: DetailLine[]; width: number }) {
  const LABEL = 9
  // The labelled block, from Checks to By: a line under a label (a second failed check) keeps to its column.
  const first = lines.findIndex((x) => x.label !== undefined)
  const last = lines.findLastIndex((x) => x.label !== undefined)
  return (
    <box flexDirection="column" paddingLeft={1} width={width + 1} flexShrink={0}>
      {lines.map((l, k) => {
        const lead = first >= 0 && k >= first && k <= last
        return (
          <text key={k} selectable={false}>
            {lead ? <span fg={t.dim}>{pad(l.label ?? "", LABEL)}</span> : null}
            <span fg={k === 0 ? t.text : toneColour(l.tone)}>{fit(l.s, lead ? width - LABEL : width)}</span>
          </text>
        )
      })}
    </box>
  )
}
