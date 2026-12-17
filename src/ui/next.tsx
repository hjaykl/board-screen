// Home's Next block (DEV-1095): its heading, a suggestion's two lines (what it does, who suggested it
// and its age; then why, dim), an opened one's line a part, and where things stand (src/stand.ts), so
// it never just goes blank. Which suggestions, and the words, are src/next.ts's; this lays them out as
// items of Home's one list (home.tsx), in Needs you's columns, so the ages line up.

import {
  ago,
  firstLine,
  type Issue,
} from "../model"
import {
  namedIssues,
  type PartLine,
} from "../next"
import type { Stand } from "../stand"
import type { Suggestion } from "../suggestions"
import type { Item } from "./home"
import {
  BOLD,
  fit,
  pad,
  t,
} from "./theme"
import { andList } from "../model"

/** What Home draws Next from: the suggestions shown and how many are open, the one opened and its
 *  lines, where things stand, and the issues by ID. */
export type NextData = {
  shown: Suggestion[]
  total: number
  open: string | null
  parts: { lines: PartLine[]; nothing: string | null } | null
  stand: Stand | null
  issue: (id: string) => Issue | null
}

/** The cells of the column that says who suggested it (`runner`), and the gap before the age. */
const BY_W = 8

/** A row's first line, and more when it must: its line with the issue's title after its key when it
 *  names one issue and there is room (`Move DEV-100 The project keeper to Done`); too long, it goes on
 *  to a second line, or, when two don't hold it, the lines after the first name every issue it changes,
 *  as many lines as that takes, never "and 2 more". `room`: the first line's cells, `wide`: the others'. */
export function whatLines(s: Suggestion, issue: (id: string) => Issue | null, room: number, wide: number): string[] {
  const ids = namedIssues(s)
  const one = ids.length === 1 ? issue(ids[0]!) : null
  const left = room - Bun.stringWidth(s.line) - 1
  const line = one && left >= 8 ? s.line.replace(one.key, `${one.key} ${fit(one.title, left)}`) : s.line
  if (Bun.stringWidth(line) <= room) return [line]
  let first = ""
  for (const word of line.split(" ")) {
    if (Bun.stringWidth(first ? `${first} ${word}` : word) > room) break
    first = first ? `${first} ${word}` : word
  }
  const rest = line.slice(first.length).trim()
  if (first && Bun.stringWidth(rest) <= wide) return [first, rest]
  // A new issue or a to-do names no issue: its title goes on, broken between words, never cut.
  if (!ids.length) return first ? [first, ...wordLines(rest, wide)] : wordLines(line, wide)
  return [fit(line, room), ...wordLines(andList(ids.map((id) => issue(id)?.key ?? `#${id}`)), wide)]
}

/** Text in lines of at most `w` cells, broken between words and never cut: eight five-digit keys don't
 *  fit one line at 80 columns, and each must be named. */
function wordLines(text: string, w: number): string[] {
  const out: string[] = []
  for (const word of text.split(" ")) {
    const last = out.at(-1)
    if (last !== undefined && Bun.stringWidth(`${last} ${word}`) <= w) out[out.length - 1] = `${last} ${word}`
    else out.push(word)
  }
  return out
}

/** Next's items for Home's list, from j/k's place `base` on: the heading, then each suggestion (and,
 *  opened, its lines), then where things stand when it has room. `row`: the selected place; `w`: the
 *  list's width; `besideAge`: a Needs-you row's cells between its mark and its age. */
export function nextItems(d: NextData, o: { base: number; row: number; w: number; besideAge: number; now?: number }): Item[] {
  const { row, w, besideAge } = o
  const items: Item[] = []
  items.push({
    lines: 2,
    counts: false,
    section: "Next",
    heading: true,
    draw: () => (
      <text key="next" height={2} selectable={false}>
        <span fg={t.text} attributes={BOLD}>{"\nNext"}</span>
        <span fg={t.faint}>{d.total > d.shown.length ? `  ${d.shown.length} of ${d.total}` : ""}</span>
      </text>
    ),
  })
  const room = besideAge - BY_W
  let at = o.base
  for (const s of d.shown) {
    const here = at++
    const what = whatLines(s, d.issue, room, w - 4)
    const lines = what.length + (s.why ? 1 : 0)
    items.push({
      lines,
      counts: true,
      at: here,
      section: "Next",
      draw: () => {
        const on = row === here
        return (
          <box key={`next-${s.id}`} flexDirection="column" height={lines} backgroundColor={on ? t.selBg : undefined}>
            <box flexDirection="row" height={1}>
              <text selectable={false}>
                <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
                <span fg={t.accent}>◇ </span>
              </text>
              <text fg={t.text}>{pad(what[0]!, room)}</text>
              <text fg={t.dim} selectable={false}>{`${(s.by ?? "").padStart(BY_W - 2)}  ${ago(s.createdAt, o.now)}`}</text>
            </box>
            {what.slice(1).map((l, n) => <text key={n} height={1} fg={t.text}>{"   " + l}</text>)}
            {s.why ? <text height={1} fg={t.dim}>{"     " + fit(firstLine(s.why), w - 5)}</text> : null}
          </box>
        )
      },
    })
    if (d.open !== s.id || !d.parts) continue
    const keyW = Math.max(0, ...d.parts.lines.map((p) => Bun.stringWidth(p.key))) + 2
    // The titles take what the longest needs, up to half the line, so what happens has the rest.
    const titleW = Math.max(12, Math.min(Math.floor((w - 5 - keyW) / 2), Math.max(0, ...d.parts.lines.map((p) => Bun.stringWidth(p.title))) + 2))
    for (const [n, p] of d.parts.lines.entries()) {
      const place = at++
      items.push({
        lines: 1,
        counts: true,
        at: place,
        section: "Next",
        draw: () => {
          const on = row === place
          const left = w - 5 - keyW - titleW
          const what = fit(p.what, left)
          return (
            <box key={`next-${s.id}-${n}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌    " : "     "}</text>
              <text fg={t.dim}>{pad(p.key, keyW)}</text>
              <text fg={t.text}>{pad(fit(p.title, titleW - 2), titleW)}</text>
              <text selectable={false}>
                <span fg={t.text}>{what}</span>
                <span fg={p.note?.startsWith("left out") ? t.you : t.dim}>{p.note ? ` ${fit(`· ${p.note}`, left - Bun.stringWidth(what) - 1)}` : ""}</span>
              </text>
            </box>
          )
        },
      })
    }
    if (d.parts.nothing) {
      const why = d.parts.nothing
      items.push({ lines: 1, counts: false, section: "Next", draw: () => <text key={`next-${s.id}-none`} height={1} fg={t.you}>{"     " + fit(`nothing would be done: ${why}`, w - 5)}</text> })
    }
  }
  // Where things stand: alone with no suggestions; under one or two, only a line about waiting (rules 1
  // to 3); with three there is no room for it.
  const stand = d.stand
  if (stand && (d.shown.length === 0 || (d.shown.length < 3 && stand.rule <= 3))) {
    // Nothing running and nothing ready is the lead's question (DEV-16997): L opens its view, where u asks it.
    const text = stand.rule === 4 ? `${stand.text} · L asks the lead` : stand.text
    items.push({ lines: 1, counts: false, section: "Next", draw: () => <text key="next-stand" height={1} fg={t.dim}>{"  " + fit(text, w - 2)}</text> })
  }
  return items
}
