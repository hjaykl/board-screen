// What is drawn above the footer while Jacob picks or types something: a new issue, the agent
// picker, the blocker picker, the filter row and its picker, the search. And the help (?), which
// takes the whole screen.

import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import type { Config } from "../config"
import { FILTER_FIELDS, profileText, type Filter, type FilterField, type Issue } from "../model"
import { statusName } from "./board"
import { BOLD, fit, keyWidth, pad, t } from "./theme"
import type { Tab } from "./view"

export const NEW_ISSUE = 2 // its lines
export function NewIssue({ field, team, project, parent, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; team: string; project: string | null; parent?: Issue | null; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{parent ? `New sub-issue of ${parent.key} ${parent.title}: its title` : `New issue in ${team}${project ? ` · ${project}` : ""}: its title (the description can follow in the thread)`}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}

export function Picker({ profiles, config, at }: { profiles: string[]; config: Config; at: number }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>Assign to which agent?</text>
      {profiles.map((name, k) => {
        const about = profileText(config.profiles[name]!)
        return (
          <text key={name}>
            <span fg={k === at ? t.accent : t.faint}>{k === at ? "▌ " : "  "}</span>
            <span fg={t.text}>{pad(name, 12)}</span>
            <span fg={t.dim}>{about + (name === config.defaultProfile ? "  (default)" : "")}</span>
          </text>
        )
      })}
    </box>
  )
}

/** B: what an issue waits on. Its blockers first (⊘), then the issues the search matches; enter
 *  adds the highlighted one or removes it. */
export function BlockerPicker(p: { field: React.RefObject<TextareaRenderable | null>; issue: Issue; choices: Issue[]; at: number; width: number; onQuery: () => void; onSubmit: () => void }) {
  const keyW = keyWidth(p.choices.map((i) => i.key))
  const titleW = p.width - 21 - keyW
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`What ${p.issue.key} waits on: search by number or title · enter adds or removes · ↑↓ choose · esc done`, p.width - 2)}</text>
      <box flexDirection="row" height={1}>
        <text fg={t.accent}>{"› "}</text>
        <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
      </box>
      {p.choices.length === 0 ? <text fg={t.dim}>  No issue matches.</text> : null}
      {p.choices.map((i, k) => {
        const has = p.issue.needs.includes(i.id)
        return (
          <text key={i.id} bg={k === p.at ? t.selBg : undefined}>
            <span fg={k === p.at ? t.accent : t.faint}>{k === p.at ? "▌" : " "}</span>
            <span fg={t.you}>{has ? "⊘ " : "  "}</span>
            <span fg={t.dim}>{pad(i.key, keyW)}</span>
            <span fg={t.text}>{pad(fit(i.title, titleW - 2), titleW)}</span>
            <span fg={t.dim}>{statusName(i.status)}</span>
          </text>
        )
      })}
    </box>
  )
}

/** The board view's one header row: team, project and repo (each "all" unless set), and the search
 *  with how many it found. `focus`: the field f is changing. */
export function FilterRow(p: { filter: Filter; names: (f: FilterField) => string; focus: FilterField | null; searching: boolean; found: number; elsewhere: number; tab: Tab; width: number }) {
  const q = p.filter.query.trim()
  const other = p.tab === "backlog" ? "on the board" : "in the backlog"
  const right = q || p.searching ? `/ ${q}${q ? `  ${p.found} found${p.elsewhere ? ` · ${p.elsewhere} ${other}` : ""}` : ""}` : ""
  const leftW = FILTER_FIELDS.reduce((n, f, k) => n + (k ? 3 : 0) + f.length + 1 + Bun.stringWidth(fit(p.names(f), 24)), 0)
  return (
    <box height={1} flexDirection="row" flexShrink={0}>
      <text flexShrink={0} selectable={false}>
        {FILTER_FIELDS.map((f, k) => {
          const set = p.filter[f] !== null
          const on = p.focus === f
          return (
            <span key={f}>
              <span fg={t.faint}>{k ? " · " : ""}</span>
              <span fg={on ? t.accent : t.dim}>{`${f} `}</span>
              <span fg={on ? t.accent : set ? t.text : t.dim} bg={on ? t.selBg : undefined} attributes={set || on ? BOLD : 0}>
                {fit(p.names(f), 24)}
              </span>
            </span>
          )
        })}
      </text>
      <box flexGrow={1} />
      <text fg={p.searching ? t.accent : t.text} flexShrink={0} selectable={false}>{fit(right, Math.max(0, p.width - leftW - 2))}</text>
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

/** /: the search, at the foot like vim's. It filters as it's typed. */
export function SearchField(p: { field: React.RefObject<TextareaRenderable | null>; width: number; onQuery: () => void; onSubmit: () => void }) {
  return (
    <box flexDirection="row" height={1} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.accent}>{"/ "}</text>
      <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
    </box>
  )
}

// Every key, where it applies, one per line.
const KEYS: { where: string; keys: [key: string, does: string][] }[] = [
  {
    where: "Anywhere",
    keys: [
      ["b", "the board: all issues"],
      ["gh", "Home"],
      ["/", "search issues (esc drops the search)"],
      ["?", "these keys"],
      ["esc", "back"],
      ["q", "back, or quit at Home"],
      ["ctrl+c", "quit"],
      ["gr", "restart the runner"],
      ["drag", "copy the text you drag over"],
    ],
  },
  {
    where: "Home",
    keys: [
      ["j k", "move"],
      ["gg G", "first, last row"],
      ["enter", "open the issue or project"],
      ["c", "new issue"],
      ["a A B gd …", "on a Needs-you row: every key of an issue, below"],
    ],
  },
  {
    where: "Board",
    keys: [
      ["h j k l", "move"],
      ["gg G", "first, last card of the column"],
      ["enter", "open the thread"],
      ["[ ]", "switch tabs: Board, Backlog"],
      ["f", "filter by team, project, repo"],
      ["s", "the stacked split: board above, thread below"],
      ["tab", "switch between the split's panes"],
      ["c", "new issue"],
      ["zo zc za", "open, close, toggle a parent's sub-issues"],
      ["zR zM", "open all, close all"],
    ],
  },
  {
    where: "An issue",
    keys: [
      ["y", "copy its key and title (in a thread: a message)"],
      ["A", "assign an agent (it starts in Todo, once nothing blocks it)"],
      ["R", "ask the reviewer (In Progress or In Review, with commits)"],
      ["B", "what it waits on"],
      ["C", "new sub-issue"],
      ["< >", "move a column (never out of Done)"],
      ["a", "approve a review (merges)"],
      ["gd", "its diff in Hunk"],
      ["gt", "its agent's tab"],
    ],
  },
  {
    where: "Thread",
    keys: [
      ["i", "write (in your review: a question, it stays there)"],
      ["x", "request changes (back to In Progress)"],
      ["j k", "scroll"],
      ["ctrl+d/u", "scroll half a page down, up"],
      ["[ ]", "previous, next issue"],
      ["{ }", "focus the previous, next message"],
      ["y", "copy the focused message (else the newest)"],
      ["r", "walk its Part of, Sub-issues, Blocked by and Blocks lines"],
      ["enter", "open the highlighted line's issue, or unfold the focused event; else write"],
    ],
  },
  {
    where: "Writing",
    keys: [
      ["enter", "send"],
      ["shift+enter", "new line (also alt+enter, ctrl+j)"],
      ["ctrl+g", "write in $EDITOR"],
      ["↑ ↓", "earlier, later messages"],
      ["@", "mention an issue or agent"],
      ["/", "a command: /agent /move /edit /review /changes; the agent's own (/model, /compact…) go to it; /tmp is full is a message"],
      ["tab", "take a suggestion (enter does too)"],
      ["esc", "close the suggestions, or stop typing"],
    ],
  },
]

/** ?: every key, on a screen of its own. It used to share the view's height, which cut rows out of
 *  it without a word (DEV-1255); now it scrolls when it is taller than the terminal. */
export function Help({ scroll }: { scroll: React.RefObject<ScrollBoxRenderable | null> }) {
  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1}>
      <text fg={t.text} attributes={BOLD} height={1} flexShrink={0} selectable={false}>Keys</text>
      <scrollbox ref={scroll} flexGrow={1}>
        {KEYS.map(({ where, keys }) => (
          <box key={where} flexDirection="column" flexShrink={0} paddingTop={1}>
            <text fg={t.dim}>{where}</text>
            {keys.map(([key, does]) => (
              <box key={key} flexDirection="row" flexShrink={0}>
                <text fg={t.accent} width={13} flexShrink={0}>{key}</text>
                <text fg={t.text} flexGrow={1} flexShrink={1} wrapMode="word">{does}</text>
              </box>
            ))}
          </box>
        ))}
      </scrollbox>
      <text fg={t.dim} height={1} flexShrink={0} selectable={false}>j/k scroll · any other key closes</text>
    </box>
  )
}
