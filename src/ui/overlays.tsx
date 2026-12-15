// What is drawn above the footer while Jacob picks or types something: a new issue, the agent
// picker, the blocker picker, the filter row and its picker, the search. And the help (?), which
// takes the whole screen.

import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import type { Config } from "../config"
import { FILTER_FIELDS, milestoneText, profileText, type Filter, type FilterField, type Issue } from "../model"
import type { MilestoneChoice } from "./use-milestone"
import type { Todo } from "../todos"
import { statusName } from "./board"
import { BOLD, fit, keyWidth, pad, t } from "./theme"
import { HELP, hintLine } from "./keys"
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

/** n: an entry in today's log (DEV-133). Its lines: the heading and the field. */
export const LOG_FIELD = 4
export function LogField({ field, project, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; project: string | null; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={LOG_FIELD} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{`In today's log${project ? ` · ${project}` : ""}: a note, a meeting, a decision`}</text>
      <textarea
        ref={field}
        height={LOG_FIELD - 1}
        textColor={t.text}
        focusedBackgroundColor={t.field}
        keyBindings={[
          { name: "return", action: "submit" },
          { name: "return", shift: true, action: "newline" },
          { name: "return", meta: true, action: "newline" },
          { name: "linefeed", action: "newline" },
          { name: "j", ctrl: true, action: "newline" },
        ]}
        onSubmit={onSubmit}
      />
    </box>
  )
}

/** t: a to-do's title, in `team` (and `project`); `from`, the issue it says it came from. */
export function NewTodo({ field, team, project, from, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; team: string; project: string | null; from: string | null; onSubmit: () => void }) {
  const where = [team, project, from ? `from ${from}` : null].filter(Boolean).join(" · ")
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{`New to-do for you in ${where}: what to do`}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}

/** x: finishing a to-do, with an optional note; `waiting`, the keys of the issues told. */
export function FinishTodo({ field, todo, waiting, width, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; todo: Todo; waiting: string[]; width: number; onSubmit: () => void }) {
  const to = waiting.length ? `, for ${waiting.join(", ")} and its agent` : ""
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Finish ${todo.title}: a note${to} (or just enter)`, width - 2)}</text>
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

/** M: which of its project's milestones an issue serves (DEV-13974): each in order with its
 *  progress, the one it is in marked `●`, then "no milestone". Its lines: the question and a row each. */
export function MilestonePicker(p: { issue: Issue; project: string; choices: MilestoneChoice[]; at: number; width: number }) {
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Which of ${p.project}'s milestones is ${p.issue.key} for?`, p.width - 2)}</text>
      {p.choices.map((c, k) => {
        const on = k === p.at
        const mine = c.slug === p.issue.milestone
        return (
          <text key={c.slug ?? ""} bg={on ? t.selBg : undefined}>
            <span fg={on ? t.accent : t.faint}>{on ? "▌" : " "}</span>
            <span fg={t.accent}>{mine ? "● " : "  "}</span>
            <span fg={c.row ? t.text : t.dim}>{fit(c.row ? milestoneText(c.row) : "no milestone", p.width - 6)}</span>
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

/** ?: every key (src/ui/keys.ts), on a screen of its own. It used to share the view's height, which cut rows out of
 *  it without a word (DEV-1255); now it scrolls when it is taller than the terminal. */
export function Help({ scroll }: { scroll: React.RefObject<ScrollBoxRenderable | null> }) {
  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1}>
      <text fg={t.text} attributes={BOLD} height={1} flexShrink={0} selectable={false}>Keys</text>
      <scrollbox ref={scroll} flexGrow={1}>
        {HELP.map(({ where, keys }) => (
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
      <text fg={t.dim} height={1} flexShrink={0} selectable={false}>{hintLine("help")}</text>
    </box>
  )
}
