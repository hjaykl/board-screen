// Home: the lead's morning brief's first line when there is one today (DEV-145, src/lead-morning.ts), then
// what needs Jacob (failures of the runner first, and to-dos an issue waits on last), then Next
// (DEV-1095: suggestions, and where things stand, src/ui/next.tsx), then his other to-dos, then his
// projects. And the two lines the screen keeps around every view: the
// runner's state at the top, a note at the bottom.

import {
  ago,
  firstLine,
  milestoneText,
  type NeedsYou,
  projectRows,
} from "../model"
import {
  dueText,
  type Todo,
  type Waited,
} from "../todos"
import type { Suggestion } from "../suggestions"
import type { RunnerAlert } from "../watch"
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
  type NextData,
  nextItems,
} from "./next"

/** The runner's state on the top line: on every view when it's down, starting or failing, or the
 *  dotfiles lack what it calls (DEV-10490: it checks when it starts, so gr checks again); on Home also
 *  when it runs (`runner up 2h`, dim), so Home always says whether the board drives itself. What the
 *  dotfiles lack wins over failing: a lib.lua without `agents` fails every look, and its name is
 *  what Jacob needs (review 1). Then what stops gh for the repos with pull requests on (DEV-12611: a
 *  login, an SSO 403, a rate limit), each with its fix, which isn't a failure of the runner's, and what
 *  stops Linear (DEV-13108: its key missing or refused, a rate limit). `room`:
 *  the cells it may take; a failing runner's error, what the dotfiles lack, or what stops gh, is cut
 *  to it, or left out (DEV-10160). */
export function runnerMark(
  w: {
    runner: string
    runnerFailing: string | null
    runnerGitHub?: string[]
    runnerLinear?: string[]
    runnerMissing?: string[]
    runnerSince: number | null
  },
  home: boolean,
  now = Date.now(),
  room = Infinity,
): Note | null {
  const lacking = (w.runner === "running" || w.runner === "failing") && w.runnerMissing?.length
  if (lacking) {
    const head = w.runner === "failing" ? "◌ runner failing: dotfiles lack " : "◌ dotfiles lack "
    return fitMark(head, w.runnerMissing!.join(", "), " · gr checks again", [`${head}something · gr checks again`, `${head}something`, w.runner === "failing" ? "◌ runner failing" : "◌ dotfiles", "◌ runner"], room)
  }
  if (w.runner === "failing") return fitMark("◌ runner failing: ", w.runnerFailing ?? "", " · gr restarts", ["◌ runner failing · gr restarts", "◌ runner failing", "◌ runner"], room)
  const gh = w.runnerGitHub ?? []
  const linear = w.runnerLinear ?? []
  if (w.runner === "running" && gh.length + linear.length) return fitMark("◌ ", [...gh, ...linear].join("; "), "", gh.length ? ["◌ gh needs you", "◌ gh"] : ["◌ Linear needs you", "◌ Linear"], room)
  if (w.runner !== "running") return { text: `◌ runner ${w.runner}`, bad: true }
  if (!home) return null
  return { text: w.runnerSince ? `runner up ${ago(new Date(w.runnerSince).toISOString(), now)}` : "runner up" }
}

/** The cells a project row gives its mark (`● 12 you`), when its current milestone follows. */
const MARK_W = 10

/** The fewest cells a Needs-you row's title keeps before its state text is cut, then dropped. */
const MIN_TITLE = 16

/** A bad mark of `head`, `what` cut to fit, then `tail`, in `room` cells: `what` gets at most 50 and at
 *  least 8, else the first of `shorts` that fits (the last when none does). */
function fitMark(head: string, what: string, tail: string, shorts: string[], room: number): Note {
  const w = Math.min(50, room - Bun.stringWidth(head + tail))
  if (w >= 8) return { text: `${head}${fit(what, w)}${tail}`, bad: true }
  return { text: shorts.find((x) => Bun.stringWidth(x) <= room) ?? shorts[shorts.length - 1]!, bad: true }
}

export type ReviewRow = { handOff: string | null; verdict: string | null; reviewer: string | null; diff: string | null }

/** The screen's bottom line when it has something to say: a failure (✕, red) or a progress note
 *  (what was just done, neutral). */
export type Note = { text: string; bad?: boolean; typing?: boolean; long?: boolean } // typing: about what is in the message field, so the next key there clears it; long: takes a second line rather than being cut, as a failure does (DEV-1095: what y left out)
export const noteLine = (n: Note) => (n.bad ? `✕ ${n.text}` : `› ${n.text}`)

/** A review row's "what": who reviewed it and how, and the diff's size. */
export function reviewWhat(f: ReviewRow): string {
  const v = f.verdict === "approve" ? `✓ ${f.reviewer ?? "agent"} approved` : f.verdict === "changes" ? `✕ ${f.reviewer ?? "agent"}: changes` : f.verdict ? `? ${f.reviewer ?? "agent"}: no verdict` : "no agent review"
  return ["review", v, f.diff].filter(Boolean).join(" · ")
}

/** How a Needs-you row of each kind draws its "what" (DEV-15721): one entry a kind, in name order, so a
 *  new kind is one entry. `loud`: in Jacob's colour (red when its agent's tab is gone), not dim. `own`:
 *  the column is at least as wide as its words, which are all needed (DEV-12691: "closed without
 *  merging", "mark it ready"). `wide`: with one in the list, the column takes half the row, as a
 *  review's facts do. `what`: the words, from the row, its review facts and why it's stuck. */
type RowKind = {
  loud?: true
  own?: true
  wide?: true
  what: (n: NeedsYou, f: ReviewRow | null, reason: (n: NeedsYou) => string) => string
}
const yourTurn = (_: NeedsYou, f: ReviewRow | null) => (f ? reviewWhat(f) : "your turn")
const ROWS: Record<NeedsYou["kind"], RowKind> = {
  answer: { what: () => "answered" },
  leftover: { loud: true, wide: true, what: (n) => (n.issue.leftover?.why ?? "").replace(/^its /, "") }, // why a Done issue isn't cleared up
  linear: { loud: true, what: (n) => `◇ ${n.msg} · enter` },
  merged: { loud: true, own: true, what: (n) => `◇ ${n.msg} · enter` }, // DEV-12726: whether it finishes the issue
  pr: { loud: true, own: true, wide: true, what: (n) => `● ${n.msg}` }, // DEV-12691
  question: { loud: true, what: (n) => `⚠ ${n.msg} · gt` },
  reply: { what: yourTurn },
  review: { what: yourTurn },
  start: { loud: true, wide: true, what: (n) => `✕ no start: ${n.msg}` }, // DEV-18131: why, in words; its thread has the keys
  stuck: { loud: true, what: (n, _, reason) => reason(n) },
}

/** One thing in Home's list: its lines, whether it counts as a row out of sight (a note doesn't), its
 *  place in j/k's order when it can be selected, the section it is in, and whether it is that
 *  section's heading. */
export type Item = {
  at?: number
  counts: boolean
  draw: () => React.ReactNode
  heading?: true
  lines: number
  section: Section
}
export type Section = "Needs you" | "Next" | "Your to-dos" | "Projects"

/** The items that fit in `room` lines, as [from, to): the first ones, or as far down as it takes to
 *  show item `at` whole. A last item that would fit on the "↓ more" line is shown instead of it.
 *  A window that would start on a heading (which the top line says already) starts after it, and
 *  the lines that frees go to the items under it (DEV-10630). */
function windowOf(items: Item[], at: number, room: number): [number, number] {
  let from = at
  for (let used = items[at]?.lines ?? 0; from > 0 && used + items[from - 1]!.lines <= room; from--) used += items[from - 1]!.lines
  if (items[from]?.heading && from < at) from++
  let to = from
  for (let used = 0; to < items.length && used + items[to]!.lines <= room; to++) used += items[to]!.lines
  const rest = items.slice(from).reduce((n, x) => n + x.lines, 0)
  return [from, rest <= room + 1 ? items.length : to]
}

/** Home is one list, Needs you, Next, Your to-dos then Projects, in `height` lines: when they don't all fit it scrolls
 *  with the selected row, and says how many rows are out of sight each way (DEV-2384). The top line
 *  is always the heading of the first row shown, so a scrolled list still says what it lists. */
export function Home({
  alerts = [],
  facts,
  frame,
  height,
  lead = null,
  needs,
  needSugs = [],
  next = null,
  now = new Date(),
  reason,
  row,
  rows,
  spend = null,
  todos = [],
  todoCount = todos.length, // after todos, which it counts
  waited = [],
  width,
}: {
  alerts?: RunnerAlert[]
  facts: (n: NeedsYou) => ReviewRow | null
  frame: number
  height: number
  lead?: { text: string; at: string } | null // the lead's morning brief's first line, until he opens its view (DEV-145)
  needs: NeedsYou[]
  needSugs?: { s: Suggestion; issue: { key: string; title: string }; what: string }[] // a suggestion that is a Needs-you row (DEV-1095: a canceled need)
  next?: NextData | null // the Next block; none leaves it out
  now?: Date
  reason: (n: NeedsYou) => string
  row: number
  rows: ReturnType<typeof projectRows>
  spend?: string | null // the month so far, against the budgets (DEV-16807, src/ui/use-spend.ts), beside the Projects heading
  todoCount?: number
  todos?: Todo[]
  waited?: Waited[]
  width: number
}) {
  const w = width - 4
  const rowFacts = needs.map(facts)
  // A review's "what" is longer (verdict, diff size): with one in the list, every row gives it room;
  // so does a `wide` kind's (ROWS), and an `own` kind's gets at least its own width.
  // A suggestion's row in Needs you (DEV-1095) is an own kind too: its y drop it must show.
  const ownW = Math.max(0, ...needs.map((n, k) => (ROWS[n.kind].own ? Bun.stringWidth(ROWS[n.kind].what(n, rowFacts[k] ?? null, reason)) + 1 : 0)), ...needSugs.map((x) => Bun.stringWidth(x.what) + 1))
  // Past the usual most when it needs it: the question whether a merged PR finishes the issue (DEV-12726).
  const wantW = Math.max(ownW, Math.min(46, Math.max(rowFacts.some(Boolean) || needs.some((n) => ROWS[n.kind].wide) ? Math.max(24, Math.floor(w / 2) - 10) : 24, ownW)))
  const keyW = keyWidth([...needs.map((n) => n.issue.key), ...needSugs.map((x) => x.issue.key), ...waited.map((x) => x.issues[0]!.key)])
  // Narrow, the state gives way before the title: at 40 columns the title went and the state stayed,
  // so a row said what was wrong but not with what (DEV-10160).
  const room = w - 12 - keyW
  const whatW = room - wantW >= MIN_TITLE ? wantW : room - MIN_TITLE >= 8 ? room - MIN_TITLE : 0
  const titleW = room - whatW
  const besideAge = keyW + titleW + whatW + 1 // a row between its mark and its age
  const items: Item[] = []
  if (needs.length + alerts.length + needSugs.length + waited.length === 0) items.push({ lines: 1, counts: false, section: "Needs you", draw: () => <text key="nothing" height={1} fg={t.dim}>  Nothing. Agents are working or idle.</text> })
  // The runner's own trouble (DEV-1071): first, and not a row to open (it has no issue).
  for (const a of alerts) {
    items.push({
      lines: 1,
      counts: true,
      section: "Needs you",
      draw: () => (
        <box key={a.text} flexDirection="row" height={1}>
          <text fg={t.bad} selectable={false}>{" ✕ "}</text>
          <text fg={t.bad}>{pad(fit(a.text, besideAge - 2), besideAge)}</text>
          <text fg={t.dim} selectable={false}>{ago(a.since)}</text>
        </box>
      ),
    })
  }
  needs.forEach((n, k) => {
    const f = rowFacts[k]
    items.push({
      lines: f ? 2 : 1,
      counts: true,
      at: k,
      section: "Needs you",
      draw: () => {
        const on = row === k
        const what = ROWS[n.kind].what(n, f ?? null, reason)
        const whatC = ROWS[n.kind].loud ? (n.issue.stuck?.kind === "gone" ? t.bad : t.you) : t.dim
        return (
          <box key={n.issue.id} flexDirection="column" height={f ? 2 : 1} backgroundColor={on ? t.selBg : undefined}>
            <box flexDirection="row" height={1}>
              <text selectable={false}>
                <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
                <span fg={t.you}>● </span>
              </text>
              <text fg={t.dim}>{pad(n.issue.key, keyW)}</text>
              <text id={TITLE + n.issue.id} fg={t.text}>{pad(fit(n.issue.title, titleW - 2), titleW)}</text>
              <text fg={whatC}>{pad(fit(what, whatW), whatW + 1)}</text>
              <text fg={t.dim} selectable={false}>{ago(n.since)}</text>
            </box>
            {f ? <text height={1} fg={t.dim}>{" ".repeat(3 + keyW) + fit(f.handOff ?? "(no summary: it reached review without issue ready)", w - 4 - keyW)}</text> : null}
          </box>
        )
      },
    })
  })
  // A suggestion to drop what an issue waits on, canceled (DEV-1095): stuck until he acts, so a
  // Needs-you row, with y and x as in Next.
  needSugs.forEach((x, k) => {
    const at = needs.length + k
    items.push({
      lines: 1,
      counts: true,
      at,
      section: "Needs you",
      draw: () => {
        const on = row === at
        return (
          <box key={`sug-${x.s.id}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text selectable={false}>
              <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
              <span fg={t.you}>● </span>
            </text>
            <text fg={t.dim}>{pad(x.issue.key, keyW)}</text>
            <text fg={t.text}>{pad(fit(x.issue.title, titleW - 2), titleW)}</text>
            <text fg={t.you}>{pad(fit(x.what, whatW), whatW + 1)}</text>
            <text fg={t.dim} selectable={false}>{ago(x.s.createdAt)}</text>
          </box>
        )
      },
    })
  })
  // A to-do an issue waits on (DEV-160): the issue's key, the to-do's title, and x to finish it.
  waited.forEach((x, k) => {
    const at = needs.length + needSugs.length + k
    const more = x.issues.length > 1 ? ` +${x.issues.length - 1}` : ""
    items.push({
      lines: 1,
      counts: true,
      at,
      section: "Needs you",
      draw: () => {
        const on = row === at
        return (
          <box key={`todo-${x.todo.id}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text selectable={false}>
              <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
              <span fg={t.you}>● </span>
            </text>
            <text fg={t.dim}>{pad(x.issues[0]!.key, keyW)}</text>
            <text fg={t.text}>{pad(fit(x.todo.title, titleW - 2), titleW)}</text>
            <text fg={t.you}>{pad(fit(`waits on you${more} · x done`, whatW), whatW + 1)}</text>
            <text fg={t.dim} selectable={false}>{ago(x.todo.createdAt)}</text>
          </box>
        )
      },
    })
  })
  // Next: the suggestions, and where things stand (src/ui/next.tsx).
  const nextBase = needs.length + needSugs.length + waited.length
  const nextIn = next ? nextItems(next, { base: nextBase, row, w, besideAge, now: now.getTime() }) : []
  items.push(...nextIn)
  const nextRows = nextIn.filter((x) => x.at !== undefined).length
  // Your other to-dos: a heading saying how many there are when not all show, then a row each, its
  // title and its date (in Jacob's colour when it is today or past), else nothing, and its age.
  if (todos.length) {
    const base = nextBase + nextRows
    items.push({
      lines: 2,
      counts: false,
      section: "Your to-dos",
      heading: true,
      draw: () => (
        <text key="todos" height={2} selectable={false}>
          <span fg={t.text} attributes={BOLD}>{"\nYour to-dos"}</span>
          <span fg={t.faint}>{todoCount > todos.length ? `  ${todos.length} of ${todoCount} · T all` : ""}</span>
        </text>
      ),
    })
    // In Needs you's columns: the title where a row's key and title are, the date where its state is,
    // so the ages line up, and narrow, the date gives way before the title as the state does.
    const todoTitleW = keyW + titleW
    todos.forEach((x, k) => {
      const at = base + k
      const due = x.due ? dueText(x.due, now) : null
      items.push({
        lines: 1,
        counts: true,
        at,
        section: "Your to-dos",
        draw: () => {
          const on = row === at
          return (
            <box key={`todo-${x.id}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text selectable={false}>
                <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
                <span fg={t.dim}>○ </span>
              </text>
              <text fg={t.text}>{pad(fit(x.title, todoTitleW - 2), todoTitleW)}</text>
              <text fg={due?.late ? t.you : t.dim}>{pad(fit(due?.text ?? "", whatW), whatW + 1)}</text>
              <text fg={t.dim} selectable={false}>{ago(x.createdAt, now.getTime())}</text>
            </box>
          )
        },
      })
    })
  }
  const first = nextBase + nextRows + todos.length // the first project's place in j/k's order
  items.push({
    lines: 2,
    counts: false,
    section: "Projects",
    heading: true,
    // What agents spent this month, faint beside the heading (DEV-16807): only when the screen has
    // something billed to say, so a machine on a subscription shows none.
    draw: () => (
      <text key="projects" height={2} selectable={false}>
        <span fg={t.text} attributes={BOLD}>{"\nProjects"}</span>
        <span fg={t.faint}>{spend && w - 12 >= 20 ? `  ${fit(spend, w - 12)}` : ""}</span>
      </text>
    ),
  })
  if (rows.length === 0) {
    const none = "  No open projects. A project is a thread labelled kind=project."
    const lines = none.length > width - 2 ? 2 : 1 // it wraps on a narrow screen
    items.push({ lines, counts: false, section: "Projects", draw: () => <text key="none" height={lines} fg={t.dim}>{none}</text> })
  }
  rows.forEach((r, k) => {
    const at = first + k
    items.push({
      lines: 2,
      counts: true,
      at,
      section: "Projects",
      draw: () => {
        const on = row === at
        const mark = r.youCount ? { s: `● ${r.youCount} you`, c: t.you } : r.working ? { s: `${SPIN[frame % SPIN.length]} ${r.working}`, c: t.working } : { s: "", c: t.dim }
        // Its current milestone and how far it is (DEV-13974), after the marks, in what the line has left.
        const goalW = w - 1 - 30 - 8 - MARK_W
        const goal = r.milestone && goalW >= 8 ? milestoneText(r.milestone, { width: goalW }) : ""
        return (
          <box key={r.project.id} flexDirection="column" height={2} backgroundColor={on ? t.selBg : undefined}>
            <box flexDirection="row" height={1}>
              <text fg={on ? t.accent : t.faint} selectable={false}>{on ? "▌" : " "}</text>
              <text fg={t.text} attributes={BOLD}>
                {pad(fit(r.project.name, 28), 30)}
              </text>
              <text selectable={false}>
                <span fg={t.dim}>{pad(`${r.done}/${r.total}`, 8)}</span>
                <span fg={mark.c}>{goal ? pad(mark.s, MARK_W) : mark.s}</span>
                <span fg={t.text}>{goal}</span>
              </text>
            </box>
            {/* Its update's first line, which the keeper writes to stand alone here (DEV-100), and its age;
                fainter, and saying stale, once it's over a day old and issues have landed since. */}
            <text height={1} fg={r.stale ? t.faint : t.dim}>{"  " + fit(r.project.update ? firstLine(r.project.update) : (r.project.about ?? ""), w - (r.stale ? 17 : 10)) + (r.project.updateAt ? `  ${ago(r.project.updateAt)}` : "") + (r.stale ? " · stale" : "")}</text>
          </box>
        )
      },
    })
  })

  // A gap and the heading above the list, and the "↓ more" line under it.
  // The top line says the heading already, so a window starting on one starts after it.
  // The lead's morning line and a gap take two lines off the list.
  const leadH = lead ? 2 : 0
  const [from, to] = windowOf(items, Math.max(0, items.findIndex((x) => x.at === row)), Math.max(2, height - 3 - leadH))
  const top = items[from]?.section ?? "Needs you"
  const hidden = (xs: Item[]) => xs.filter((x) => x.counts).length
  const above = hidden(items.slice(0, from))
  const below = hidden(items.slice(to))
  return (
    <box flexDirection="column" height={height} overflow="hidden">
      <box height={1} />
      {lead ? <LeadLine lead={lead} now={now.getTime()} width={width - 2} /> : null}
      {lead ? <box height={1} /> : null}
      <box flexDirection="row" height={1}>
        <text fg={top === "Needs you" ? t.you : t.text} attributes={BOLD}>{top}</text>
        {above ? <text fg={t.faint} selectable={false}>{`  ↑ ${above} more`}</text> : null}
      </box>
      {items.slice(from, to).map((x) => x.draw())}
      {below ? <text height={1} fg={t.faint} selectable={false}>{`  ↓ ${below} more`}</text> : null}
    </box>
  )
}

/** The lead's morning brief on Home, above Needs you (DEV-145): `Lead  <its first line> · 2h · L`, the
 *  line cut to `width` and the rest always shown, since L is how it goes. */
function leadLine(text: string, age: string, width: number): { line: string; tail: string } {
  const tail = ` · ${age} · L`
  return { line: fit(text, Math.max(1, width - LEAD.length - Bun.stringWidth(tail))), tail }
}
const LEAD = "Lead  "

function LeadLine(p: { lead: { text: string; at: string }; now: number; width: number }) {
  const { line, tail } = leadLine(p.lead.text, ago(p.lead.at, p.now), p.width)
  return (
    <text height={1}>
      <span fg={t.text} attributes={BOLD}>{LEAD}</span>
      <span fg={t.text}>{line}</span>
      <span fg={t.dim}>{tail}</span>
    </text>
  )
}
