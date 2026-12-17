// f: the board's filter row, which the board always shows, and the picker of one of its fields' values.
// Its state is src/ui/use-filter.ts.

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
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "filter.choose", label: "j k", does: "choose a value", hint: "j/k choose", keys: { j: "filterDown", down: "filterDown", k: "filterUp", up: "filterUp" } },
  { id: "filter.field", label: "h l", does: "team, project, repo, milestone, parent, state (parked; in the row only while set or chosen)", hint: "h/l team, project, repo, milestone, parent", keys: { h: "filterLeft", left: "filterLeft", l: "filterRight", right: "filterRight", tab: "filterRight" } },
  { id: "filter.all", label: "x", does: "all", hint: "x all", keys: { x: "filterAll" } },
  { id: "filter.done", label: "enter", does: "done", hint: "enter done", keys: { return: "closeFilter", escape: "closeFilter", f: "closeFilter" } },
] as const satisfies readonly OverlayRow[]

export const filter: Overlay<"filter", typeof rows> = {
  mode: "filter",
  by: "name",
  rows,
  hints: ["filter.choose", "filter.field", "filter.all", "filter.done"],
  boardLines: ({ filt }) => 1 + Math.min(FILTER_ROWS, filt.values(filt.field).length),
  act: ({ filt, setMode }) => ({
    filterDown: () => filt.move(1),
    filterUp: () => filt.move(-1),
    filterLeft: () => filt.switchField(-1),
    filterRight: () => filt.switchField(1),
    filterAll: filt.all,
    closeFilter: () => setMode("normal"),
  }),
  draw: ({ filt, width }) => <FilterPicker field={filt.field} values={filt.values(filt.field)} at={filt.at} width={width} />,
}

/** The board view's one header row: team, project, repo, milestone and parent (each "all" unless set), the
 *  state only while it's set or f is on it (DEV-17906: parked, a rare look, so it takes no room), and
 *  the search with how many it found, in the other tab, and canceled (which the backlog lists while
 *  it searches, DEV-11178). `focus`: the field f is changing. The count is what the search
 *  is for, so it is made room for first (DEV-13974 review 1: a fourth field squeezed it to `1…` at 80
 *  columns): fields left at all go from the end (the one f is on stays), then the values shorten to
 *  12 and below (a parent never past its key), and only then is the search's own text cut, never its
 *  count. Without a search the row fits the same way, so a value set (a parent P followed, DEV-17928)
 *  stays in sight; with every field set at 60 columns, the others fold into `+N set` first. */
export function FilterRow(p: {
  canceled: number
  elsewhere: number
  filter: Filter
  focus: FilterField | null
  found: number
  names: (f: FilterField) => string
  searching: boolean
  tab: Tab
  width: number
}) {
  const q = p.filter.query.trim()
  const other = p.tab === "backlog" ? "on the board" : "in the backlog"
  const count = q ? `  ${p.found} found${p.elsewhere ? ` · ${p.elsewhere} ${other}` : ""}${p.canceled ? ` · ${p.canceled} canceled` : ""}` : ""
  const want = q || p.searching ? Bun.stringWidth(`/ ${q}${count}`) : 0
  // A field's value cut to `cap` cells, but never under what it needs to say which: a parent keeps its
  // key whole (`DEV-10…`), any other 4 cells.
  const least = (f: FilterField) => (f === "parent" && p.filter.parent ? Bun.stringWidth(p.names(f).split(" ")[0]!) + 1 : 4)
  const valueW = (f: FilterField, cap: number) => Math.max(least(f), cap)
  // Set fields folded away at the very last (`+2 set`), counted at the row's start.
  let hidden = 0
  const tag = () => (hidden ? `+${hidden} set · ` : "")
  const widthOf = (fields: readonly FilterField[], cap: number) => Bun.stringWidth(tag()) + fields.reduce((n, f, k) => n + (k ? 3 : 0) + f.length + 1 + Bun.stringWidth(fit(p.names(f), valueW(f, cap))), 0)
  // The search wants all of itself, or at the least its count and a little of its text.
  const fits = (fields: readonly FilterField[], cap: number, search = want) => widthOf(fields, cap) + (search ? 2 + search : 0) <= p.width
  // Fields left at all go from the end until the row fits, with or without a search (DEV-17928: a
  // fifth field ran the row off the screen at 60 columns, the value P set out of sight).
  // The state (DEV-17906) is in the row only while it's set or f is on it.
  let fields: readonly FilterField[] = FILTER_FIELDS.filter((f) => f !== "state" || p.filter.state || p.focus === f)
  for (let k = fields.length - 1; k >= 0 && !fits(fields, 24); k--) {
    const f = FILTER_FIELDS[k]!
    if (!p.filter[f] && p.focus !== f) fields = fields.filter((x) => x !== f)
  }
  // Then the values shorten, a cell at a time: to 12 beside the whole search, then cut further beside
  // the search cut to its count, each value to what says which (least).
  const fewest = want ? Math.min(want, Bun.stringWidth(count) + 4) : 0
  const shorten = () => {
    let w = 24
    while (w > 12 && !fits(fields, w)) w--
    while (w > 1 && !fits(fields, w) && !fits(fields, w, fewest)) w--
    return w
  }
  let nameW = shorten()
  // Still too wide (every field set at 60 columns): set fields fold into `+N set` from the left, the
  // parent and the one f is on last, so the most particular value stays in sight.
  while (!fits(fields, nameW, fewest) && fields.length > 1) {
    const drop = fields.find((f) => f !== "parent" && f !== p.focus) ?? fields[0]!
    fields = fields.filter((f) => f !== drop)
    hidden++
    nameW = shorten()
  }
  const leftW = widthOf(fields, nameW)
  const room = Math.max(0, p.width - leftW - 2)
  const right = !want ? "" : want <= room ? `/ ${q}${count}` : Bun.stringWidth(count) + 4 <= room ? `/ ${fit(q, room - 2 - Bun.stringWidth(count))}${count}` : fit(`/ ${q}${count}`, room)
  return (
    <box height={1} flexDirection="row" flexShrink={0}>
      <text flexShrink={0} selectable={false}>
        {hidden ? <span fg={t.dim}>{tag()}</span> : null}
        {fields.map((f, k) => {
          const set = !!p.filter[f]
          const on = p.focus === f
          return (
            <span key={f}>
              <span fg={t.faint}>{k ? " · " : ""}</span>
              <span fg={on ? t.accent : t.dim}>{`${f} `}</span>
              <span fg={on ? t.accent : set ? t.text : t.dim} bg={on ? t.selBg : undefined} attributes={set || on ? BOLD : 0}>
                {fit(p.names(f), valueW(f, nameW))}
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
const FILTER_ROWS = 8
function FilterPicker(p: { field: FilterField; values: { value: string | null; name: string; stray?: true }[]; at: number; width: number }) {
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
