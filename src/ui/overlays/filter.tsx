// f: the board's filter row, and the picker of one of its fields' values.

import {
  type Filter,
  FILTER_FIELDS,
  type FilterField,
} from "../../model"
import {
  BOLD,
  fit,
  t,
} from "../theme"
import type { Tab } from "../view"

/** The board view's one header row: team, project, repo and milestone (each "all" unless set), and
 *  the search with how many it found. `focus`: the field f is changing. The count is what the search
 *  is for, so it is made room for first (DEV-13974 review 1: a fourth field squeezed it to `1…` at 80
 *  columns): fields left at all go (the one f is on stays), then the values shorten to 12, and only
 *  then is the search's own text cut, never its count. */
export function FilterRow(p: { filter: Filter; names: (f: FilterField) => string; focus: FilterField | null; searching: boolean; found: number; elsewhere: number; tab: Tab; width: number }) {
  const q = p.filter.query.trim()
  const other = p.tab === "backlog" ? "on the board" : "in the backlog"
  const count = q ? `  ${p.found} found${p.elsewhere ? ` · ${p.elsewhere} ${other}` : ""}` : ""
  const want = q || p.searching ? Bun.stringWidth(`/ ${q}${count}`) : 0
  const widthOf = (fields: readonly FilterField[], nameW: number) => fields.reduce((n, f, k) => n + (k ? 3 : 0) + f.length + 1 + Bun.stringWidth(fit(p.names(f), nameW)), 0)
  const setOnly = FILTER_FIELDS.filter((f) => p.filter[f] || p.focus === f)
  const fits = (fields: readonly FilterField[], nameW: number) => !want || widthOf(fields, nameW) + 2 + want <= p.width
  const [fields, nameW] = fits(FILTER_FIELDS, 24) ? [FILTER_FIELDS, 24] : fits(setOnly, 24) ? [setOnly, 24] : [setOnly, 12]
  const leftW = widthOf(fields, nameW)
  const room = Math.max(0, p.width - leftW - 2)
  const right = !want ? "" : want <= room ? `/ ${q}${count}` : Bun.stringWidth(count) + 4 <= room ? `/ ${fit(q, room - 2 - Bun.stringWidth(count))}${count}` : fit(`/ ${q}${count}`, room)
  return (
    <box height={1} flexDirection="row" flexShrink={0}>
      <text flexShrink={0} selectable={false}>
        {fields.map((f, k) => {
          const set = !!p.filter[f]
          const on = p.focus === f
          return (
            <span key={f}>
              <span fg={t.faint}>{k ? " · " : ""}</span>
              <span fg={on ? t.accent : t.dim}>{`${f} `}</span>
              <span fg={on ? t.accent : set ? t.text : t.dim} bg={on ? t.selBg : undefined} attributes={set || on ? BOLD : 0}>
                {fit(p.names(f), nameW)}
              </span>
            </span>
          )
        })}
      </text>
      <box flexGrow={1} />
      <text fg={p.searching ? t.accent : t.text} flexShrink={0} selectable={false}>{right}</text>
    </box>
  )
}

/** f: the values of one filter field, "all" first; j/k sets it as it moves. */
export const FILTER_ROWS = 8
export function FilterPicker(p: { field: FilterField; values: { value: string | null; name: string; stray?: true }[]; at: number; width: number }) {
  const fits = FILTER_ROWS
  const from = Math.max(0, Math.min(p.at - fits + 1, p.values.length - fits))
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Show which ${p.field}?`, p.width - 2)}</text>
      {p.values.slice(from, from + fits).map((v, k) => {
        const on = from + k === p.at
        return (
          <text key={v.value ?? ""} bg={on ? t.selBg : undefined}>
            <span fg={on ? t.accent : t.faint}>{on ? "▌ " : "  "}</span>
            <span fg={v.value === null ? t.dim : v.stray ? t.bad : t.text}>{fit(v.name, p.width - 6)}</span>
          </text>
        )
      })}
    </box>
  )
}
