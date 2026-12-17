// An issue's thread: its header and relations, its messages and events, and its agent's live steps.

import type {
  ScrollBoxRenderable,
  TextareaRenderable,
} from "@opentui/core"
import { lengthNote } from "../field"
import {
  ago,
  andList,
  firstLine,
  type Issue,
  prWhat,
  type Status,
} from "../model"
import { answered } from "../leftover"
import {
  type Choice,
  stoppedLine,
} from "../resurrect"
import {
  clock,
  type ThreadItem,
  threadItems,
  type Tone,
} from "../events"
import type { Store } from "../store"
import type { Live } from "../watch"
import { statusName } from "./board"
import {
  BOLD,
  fit,
  keyWidth,
  pad,
  SPIN,
  t,
} from "./theme"
import {
  type Popup,
  Suggestions,
} from "./field"
import { Markdown } from "./markdown"
import { reviewNumber } from "../review"
import {
  MSG,
  MSG_HEAD,
} from "./copy"
import type {
  Mode,
  Relation,
} from "./view"
import { REVIEWER } from "../labels"
import {
  type RelationLine,
  statusSummary,
} from "./relations"

/** What the state line says while its pull request has it (DEV-12700): his, as its Needs-you row says
 *  it (a draft to mark ready, closed without merging), or the team's once ready; before it opens (its
 *  description being written), that it waits for one. */
function prState(issue: Issue): { s: string; c: string | undefined } {
  const pr = issue.pr
  const his = prWhat(pr)
  if (his) return { s: `● ${his}`, c: t.you }
  if (!pr) return { s: "◇ approved: waits for its pull request", c: t.dim }
  const which = `PR #${pr.number}${pr.count > 1 ? ` and ${pr.count - 1} more` : ""}`
  return { s: pr.state === "ready" ? `◇ ${which} is the team's: they review and merge it on GitHub` : `◇ ${which}`, c: t.dim }
}

/** An agent's steps in its current turn, live under the thread (and under the lead's answers,
 *  DEV-16997); never kept. */
export function Steps(p: { live: Live; frame: number; width: number; what: string }) {
  return (
    <box flexDirection="column" paddingLeft={2} paddingBottom={1}>
      {p.live.steps.length === 0 ? <text fg={t.dim}>Thinking…</text> : null}
      {p.live.steps.map((s, k) => (
        <text key={k} fg={t.dim}>
          {`✓ ${fit(s.text, p.width - 10)}`}
        </text>
      ))}
      <text fg={t.working} selectable={false}>{`${SPIN[p.frame % SPIN.length]} ${p.what}`}</text>
    </box>
  )
}

export function Thread(p: {
  issue: Issue
  column: (i: Issue) => Status // an issue's column: a parent's follows its sub-issues (columnOf, DEV-10063)
  diff: string | null
  store: Store
  live: Live | null
  stopped?: Choice | null // its agent's tab closed: what resurrecting it offers
  afterDone?: string | null // a Done issue whose agent isn't running: what writing to it does (DEV-828)
  reviewing: Live | null
  reviewWait?: string | null // its review waits for room: when its reviewer starts (DEV-13287)
  frame: number
  width: number
  mode: Mode
  field: React.RefObject<TextareaRenderable | null>
  scroll: React.RefObject<ScrollBoxRenderable | null>
  onSend: () => void
  popup: Popup | null
  length: number // of what the field holds
  onField: () => void
  relations: Relation[]
  keys: boolean // it has the keys: zoomed, or the split's focused pane
  relLines: RelationLine[] // the relations as their groups show (src/ui/relations.ts)
  relAt: number | null // the highlighted one of relLines' stops
  relRows: number // the most lines its relations may take, so a message and the field keep theirs (DEV-12262)
  msgAt: number | null
  unfolded: Set<string>
  byId: Map<string, Issue>
  changes?: boolean // the field is open for what to change (x)
  milestone?: string | null // its milestone as the header shows it (`◆ Work laptop`, DEV-13974), or none
  cost?: string | null // a finished issue's: what its agents spent, the header's (`~$2.40 (review ~$0.60)`, DEV-16807)
  doneCost?: string | null // the same, whole, which ends its landing's line (`· ~$2.40`)
}) {
  const { issue, live, reviewing } = p
  const replies = p.store.replies(issue.id)
  const reviewer = p.store.labelOf(issue.id, REVIEWER) ?? "reviewer"
  const number = reviewNumber(replies ?? []) // the review under way: one more than the verdicts so far (DEV-10160)
  const state = issue.merging
    ? { s: `${SPIN[p.frame % SPIN.length]} merging: rebase onto main, tests, fast-forward`, c: t.working }
    : live?.state === "blocked"
      ? { s: `⚠ ${issue.agent} waits in its tab: ${live.msg ?? "a question"} · gt to answer`, c: t.you, long: true }
      : reviewing?.state === "blocked"
      ? { s: `⚠ ${reviewer} waits in its tab (${issue.key} review): ${reviewing.msg ?? "a question"}`, c: t.you, long: true }
      : reviewing
      ? { s: `${SPIN[p.frame % SPIN.length]} ${reviewer} reviewing (review ${number}) · ${ago(new Date(reviewing.since).toISOString())}`, c: t.working }
      : live?.state === "working"
      ? { s: `${SPIN[p.frame % SPIN.length]} ${issue.agent} working · ${ago(new Date(live.since).toISOString())}`, c: t.working }
      : p.reviewWait && issue.status === "review"
        ? { s: `◌ ${p.reviewWait}`, c: t.dim }
      : issue.status === "review" && issue.review === "pr"
        ? prState(issue)
      : issue.status === "review" && issue.review === "handoff"
        ? { s: `◌ cleared to merge: merges when ${issue.agent ?? "its agent"}'s turn ends`, c: t.dim }
      : answered(issue)
        ? { s: `● ${issue.agent ?? "its agent"} answered`, c: t.you }
      : issue.status === "done" && issue.leftover
        ? { s: `⚠ not cleared up: ${issue.leftover.why}`, c: t.you, long: true }
      : p.afterDone
        ? { s: p.afterDone, c: t.dim }
      : p.stopped && issue.status !== "review"
        ? { s: stoppedLine(issue.agent ?? "agent", p.stopped), c: t.bad }
      : issue.stuck?.kind === "stopped"
        ? { s: `● ${issue.agent ?? "its agent"} stopped without handing off · write to it`, c: t.you }
      : issue.waitingNeeds && issue.blockedBy.length && issue.status === "progress"
        ? { s: `⊘ waits on ${andList(issue.blockedBy.map((b) => p.store.keyOf(b)))} · ${issue.agent ?? "its agent"} is told when ${issue.blockedBy.length === 1 ? "it lands" : "they land"}`, c: t.dim, long: true } // not Jacob's move (DEV-14988)
      : issue.waitingYou || (issue.status === "review" && issue.review !== "agent")
        ? { s: issue.status === "review" ? "● your review" : "● your turn", c: t.you } // the keys are on the bottom line (DEV-10160)
        : live && live.state !== "gone"
          ? { s: `◇ ${issue.agent} · ${live.state}`, c: t.dim }
          : issue.agent
            ? { s: `◇ ${issue.agent} · not running`, c: t.dim }
            : { s: "no agent · A assigns one", c: t.dim }
  // Jacob's approval, standing through a fix (src/approval.ts): a landing under way says enough.
  const approved = issue.approved && !issue.merging && (issue.status === "progress" || issue.status === "review") ? ` · ✓ your approval stands (${clock(issue.approved)})` : ""
  // One line, cut to the pane: in his review at 80 columns it wrapped onto a second (DEV-10160). A
  // question or a reason (an agent waiting, not cleared up), or his approval standing, may take two,
  // since they are read here. The diff's size goes first, then the milestone, then the project; the
  // state and the approval are cut only when the status alone leaves them no room.
  const lines = ("long" in state && state.long) || approved ? 2 : 1
  // A finished issue's cost goes with its status, so the state is cut before it is (DEV-16807).
  const status = `${statusName(p.column(issue))} · ${p.cost ? `${p.cost} · ` : ""}`
  const project = `${issue.project ?? (issue.parent ? p.byId.get(issue.parent)?.project : null) ?? "no project"} · `
  const room = p.width - 2
  // Two lines are cut short of two whole lines: words wrap, and leave a line's end empty.
  const cap = lines * room - (lines - 1) * 12
  const goal = p.milestone ? `${p.milestone} · ` : ""
  const wheres = [status + project + goal + (p.diff ? `${p.diff} · ` : ""), status + project + goal, status + project, status]
  const where = wheres.find((w) => Bun.stringWidth(w + state.s + approved) <= cap) ?? status
  const cut = (x: string, w: number) => (Bun.stringWidth(x) <= w ? x : fit(x, w))
  const left = cap - Bun.stringWidth(where)
  const stateS = cut(state.s, left - Bun.stringWidth(approved) >= 12 ? left - Bun.stringWidth(approved) : left)
  const approvedS = cut(approved, left - Bun.stringWidth(stateS))
  const typing = p.mode === "insert"
  const long = typing ? lengthNote(p.length) : null
  return (
    <box flexDirection="column" flexGrow={1}>
      <text flexShrink={0} height={Bun.stringWidth(where + stateS + approvedS) > room ? lines : 1} wrapMode="word" selectable={false}>
        <span fg={t.dim}>{where}</span>
        <span fg={state.c}>{stateS}</span>
        {approvedS ? <span fg={t.dim}>{approvedS}</span> : null}
      </text>
      <Relations
        at={p.relAt}
        byId={p.byId}
        column={p.column}
        keys={p.keys}
        lines={p.relLines}
        relations={p.relations}
        rows={p.relRows}
        store={p.store}
        width={p.width}
      />
      <box height={1} flexShrink={0} />
      <scrollbox ref={p.scroll} flexGrow={1} stickyScroll stickyStart="bottom">
        <Message
          agent={false}
          at={issue.createdAt}
          id={issue.id}
          on={p.msgAt === 0}
          text={issue.body || issue.title}
          who="jacob"
        />
        {replies === null ? <text fg={t.dim}>Reading the thread…</text> : null}
        {threadItems(replies ?? [], p.doneCost).map((it, k) =>
          it.type === "event" ? (
            <Event key={it.reply.id} item={it} open={p.unfolded.has(it.reply.id)} on={p.msgAt === k + 1} width={p.width} />
          ) : (
            <Message
              agent={it.reply.agent}
              at={it.reply.at}
              id={it.reply.id}
              key={it.reply.id}
              on={p.msgAt === k + 1}
              text={it.reply.text}
              who={it.reply.who}
            />
          ),
        )}
        {live?.state === "working" ? <Steps live={live} frame={p.frame} width={p.width} what="working" /> : null}
        {reviewing ? <Steps live={reviewing} frame={p.frame} width={p.width} what={`${reviewer} reviewing`} /> : null}
      </scrollbox>
      {typing && p.popup ? <Suggestions popup={p.popup} width={p.width} /> : null}
      <box flexDirection="row" height={4} flexShrink={0} backgroundColor={typing ? t.field : undefined}>
        <text fg={typing ? t.accent : t.faint} selectable={false} flexShrink={0}>{"▌\n▌\n▌\n▌"}</text>
        <textarea
          ref={p.field}
          flexGrow={1}
          height={4}
          placeholder={p.changes ? `What should ${issue.agent ?? "it"} change?` : issue.agent ? `Message ${issue.agent}…  (i)` : "Write in the thread…  (i)"}
          placeholderColor={t.dim}
          textColor={t.text}
          focusedBackgroundColor={t.field}
          keyBindings={[
            { name: "return", action: "submit" },
            { name: "return", shift: true, action: "newline" },
            { name: "return", meta: true, action: "newline" },
            { name: "linefeed", action: "newline" },
            { name: "j", ctrl: true, action: "newline" },
          ]}
          onSubmit={p.onSend}
          onContentChange={p.onField}
          onCursorChange={p.onField}
        />
      </box>
      {long ? <text fg={long.over ? t.bad : t.dim} flexShrink={0} selectable={false}>{fit(`  ${long.text}`, p.width - 2)}</text> : null}
    </box>
  )
}

// Each group's label, its count after it when it has more than one (`Blocks 6`). Blocked by has the
// blocked sign, as the card does, and is bold: what stands in the issue's way reads first.
const RELATION: Record<Relation["kind"], string> = { parent: "  Part of", sub: "  Sub-issues", by: "⊘ Blocked by", blocks: "  Blocks" }
const LABEL_W = 16 // the longest label with a two-digit count, and a space

/** Under a thread's header: the issue it is part of, what it waits on ("Blocked by"), its sub-issues
 *  and what waits on it ("Blocks"), in groups (src/ui/relations.ts, DEV-15345): each labelled with its
 *  count (on its first line, and on the first shown when the window starts inside it), a blank line
 *  between groups of more than one line, Blocks dimmer than the rest, and a long
 *  Sub-issues or Blocks group folded to its first lines and `+N more · all Todo` (za or enter shows
 *  them). r highlights a line, enter opens it. Nothing when there are none. In at most `rows` lines:
 *  at 80×24 a split's thread with 4 sub-issues showed no message (DEV-12262), so more than fit drops
 *  the blank lines, then is a window around r's highlight and a `+N more`. */
function Relations(p: {
  at: number | null
  byId: Map<string, Issue>
  column: (i: Issue) => Status
  keys: boolean // the thread has the keys (not the split's board), so za is its fold
  lines: RelationLine[]
  relations: Relation[]
  rows: number
  store: Store
  width: number
}) {
  if (!p.relations.length) return null
  const keyOf = (r: Relation) => p.byId.get(r.id)?.key ?? p.store.keyOf(r.id)
  const keyW = keyWidth(p.relations.map(keyOf))
  const room = p.width - 3 - LABEL_W // the bar, the label, and the pane's edge
  const statusOf = (r: Relation) => {
    const i = p.byId.get(r.id)
    if (i) return { title: i.title, status: statusName(p.column(i)) }
    const todo = p.store.todo(r.id) // a to-do of Jacob's it waits on (DEV-160)
    return todo ? { title: todo.title, status: todo.done ? "done" : "your to-do" } : { title: "", status: "not on this board" }
  }
  const lines = p.lines.length > p.rows ? p.lines.filter((l) => l.type !== "gap") : p.lines
  const stops = lines.filter((l) => l.type !== "gap")
  const atLine = p.at === null ? null : lines.indexOf(stops[p.at]!)
  const win = relationWindow(lines.length, atLine === -1 ? null : atLine, p.rows)
  const shown = lines.slice(win.start, win.end)
  const issuesOn = (l: RelationLine) => (l.type === "row" ? 1 : l.type === "more" ? l.hidden.length : 0)
  const hidden = lines.reduce((n, l) => n + issuesOn(l), 0) - shown.reduce((n, l) => n + issuesOn(l), 0)
  if (!shown.length && !win.more) return null
  return (
    <box flexDirection="column" flexShrink={0}>
      {shown.map((l, j) => {
        if (l.type === "gap") return <box key={`gap-${win.start + j}`} height={1} />
        const on = p.at !== null && stops[p.at] === l
        const quiet = l.kind === "blocks" // what waits on it: the least urgent, so the dimmest
        const bar = <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
        // A group's label is on its first line, and on the window's first line too when the window
        // starts partway through a group, so no line is left without one (review 2).
        const top = shown.findIndex((x) => x.type !== "gap") === j
        const count = l.type === "row" && l.count !== null ? l.count : top ? p.relations.filter((x) => x.kind === l.kind).length : null
        const label = count === null ? "" : RELATION[l.kind] + (count > 1 ? ` ${count}` : "")
        const labelS = <span fg={quiet ? t.dim : t.text} attributes={l.kind === "by" ? BOLD : undefined}>{pad(label, LABEL_W)}</span>
        if (l.type === "more") {
          const what = statusSummary(l.hidden.map((k) => statusOf(p.relations[k]!).status))
          // za and enter are the board's while the split's keys are on the board: no hint then, until tab.
          const say = [`+${l.hidden.length} more`, what, ...(!p.keys ? [] : on ? ["enter shows them"] : ["za shows them"])]
          const text = [say, say.slice(0, 2), say.slice(0, 1)].map((x) => x.join(" · ")).find((x) => Bun.stringWidth(x) <= room) ?? say[0]!
          return (
            <box key={`more-${l.kind}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
              <text selectable={false}>{bar}{labelS}</text>
              <text fg={t.dim} selectable={false}>{fit(text, room)}</text>
            </box>
          )
        }
        const r = p.relations[l.at]!
        // The status is kept whole and the title cut, so each line still says where its issue is.
        const { title, status } = statusOf(r)
        const tail = title ? ` · ${status}` : status
        const titleS = title ? fit(title, room - keyW - Bun.stringWidth(tail)) : ""
        return (
          <box key={`${r.kind}-${r.id}`} flexDirection="row" height={1} backgroundColor={on ? t.selBg : undefined}>
            <text selectable={false}>
              {bar}
              {labelS}
            </text>
            <text>
              <span fg={t.dim}>{pad(keyOf(r), keyW)}</span>
              <span fg={quiet ? t.dim : t.text}>{titleS}</span>
              <span fg={t.dim}>{Bun.stringWidth(tail) <= room - keyW - Bun.stringWidth(titleS) ? tail : fit(status, room - keyW)}</span>
            </text>
          </box>
        )
      })}
      {win.more ? (
        <box flexDirection="row" height={1}>
          <text selectable={false}>{pad("", LABEL_W + 1)}</text>
          <text fg={t.dim} selectable={false}>{fit(`${shown.length ? `+${hidden} more` : `${hidden} related issues`} · r goes through them`, room)}</text>
        </box>
      ) : null}
    </box>
  )
}

/** Which of `n` relation lines fit in `rows`: all, or as many as leave a line for `+N more`, around
 *  the highlighted one (`at`). With no room at all, only a highlighted line shows, since r is looking
 *  for it (DEV-12262). */
export function relationWindow(n: number, at: number | null, rows: number): { start: number; end: number; more: boolean } {
  if (n <= rows) return { start: 0, end: n, more: false }
  if (rows <= 0) return at === null ? { start: 0, end: 0, more: false } : { start: at, end: at + 1, more: false }
  const fits = rows - 1
  if (fits === 0 && at !== null) return { start: at, end: at + 1, more: false }
  const start = at === null ? 0 : Math.max(0, Math.min(n - fits, at - Math.floor((fits - 1) / 2)))
  return { start, end: start + fits, more: true }
}

/** A message in a thread: who wrote it and when, then its Markdown. The ids are what copying
 *  looks for (`copy.ts`): a selection over all of its body copies its source. `on` when { } has
 *  focused it (y copies it). */
export function Message({
  agent,
  at,
  id,
  on,
  text,
  who,
}: {
  agent: boolean
  at: string
  id: string
  on?: boolean
  text: string
  who: string
}) {
  return (
    <box id={MSG + id} flexDirection="row" paddingBottom={1}>
      <text fg={t.accent} selectable={false} width={1} flexShrink={0}>{on ? "▌" : ""}</text>
      <box flexDirection="column" flexGrow={1}>
        <box id={MSG_HEAD + id} flexDirection="row" height={1}>
          <text fg={agent ? t.agent : t.accent} attributes={BOLD}>
            {who}
          </text>
          <text selectable={false}>
            <span fg={t.faint}>{`  ${ago(at)}`}</span>
          </text>
        </box>
        <Markdown text={text} />
      </box>
    </box>
  )
}

const TONE: Record<Tone, string | undefined> = { good: t.working, bad: t.bad, warn: t.you, handOff: t.accent, info: t.dim }

/** An event in a thread (src/events.ts): one line in its own colour, `✓ you approved · merged into
 *  main (3 commits) · 20:05`, with its longer text folded under it: `▸ findings: …`, enter (once
 *  { } has focused it) opens it. */
export function Event({ item, open, on, width }: { item: Extract<ThreadItem, { type: "event" }>; open: boolean; on?: boolean; width: number }) {
  const { reply: r, fold } = item
  const c = TONE[item.tone]
  const preview = fold ? `: ${firstLine(fold.text)}` : ""
  return (
    <box id={MSG + r.id} flexDirection="row" paddingBottom={1}>
      <text fg={t.accent} selectable={false} width={1} flexShrink={0}>{on ? "▌" : ""}</text>
      <box flexDirection="column" flexGrow={1}>
        <box id={MSG_HEAD + r.id} flexDirection="row" height={1}>
          <text fg={c}>{fit(`${item.icon} ${item.line}`, width - 12)}</text>
          <text fg={t.faint} selectable={false}>{` · ${clock(r.at)}`}</text>
        </box>
        {fold && !open ? (
          <text fg={t.dim} selectable={false} paddingLeft={2}>{fit(`▸ ${fold.label}${preview}`, width - 6 - (on ? 13 : 0)) + (on ? "  enter opens" : "")}</text>
        ) : null}
        {fold && open ? (
          <box flexDirection="column" paddingLeft={2}>
            <text fg={t.dim} selectable={false}>{`▾ ${fold.label}${on ? "  enter folds" : ""}`}</text>
            <Markdown text={fold.text} />
          </box>
        ) : null}
      </box>
    </box>
  )
}
