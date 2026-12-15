// What is drawn above the footer while Jacob picks or types something: a new issue, the agent
// picker, the blocker picker, the filter row and its picker, the search, and the help.

import type { TextareaRenderable } from "@opentui/core"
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
export function FilterPicker(p: { field: FilterField; values: { value: string | null; name: string }[]; at: number; width: number }) {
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
            <span fg={v.value === null ? t.dim : t.text}>{fit(v.name, p.width - 6)}</span>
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

export function Help() {
  const keys = [
    ["anywhere", "b board · gh home · / search · gr restart the runner · ? keys · esc back · q back/quit · ctrl+c quit · drag over text to copy it"],
    ["home", "j/k move · enter open · c new issue · on a needs-you row, an issue's keys too (a, A, B, gd, gt…)"],
    ["board", "h/j/k/l move · gg/G · enter thread · [ ] board/backlog · / search, esc drops it · f filter by team, project, repo · s split · tab switch pane · c new issue · zo/zc/za open, close, toggle a parent's sub-issues · zR all open · zM all closed"],
    ["an issue", "y copy its key and title · A assign an agent (it starts in Todo, once nothing blocks it) · R ask the reviewer · B what it waits on · C new sub-issue · < > move between columns · a approve (merges) · gd diff in Hunk · gt agent's tab"],
    ["thread", "i write (in your review: a question, it stays there) · x request changes (back to In Progress) · enter send · shift+enter or ctrl+j new line · ctrl+g $EDITOR · [ ] prev/next · r walks Part of/Sub-issues/Blocked by/Blocks, enter opens one · { } focus a message, y copies it (else the newest)"],
    ["writing", "↑↓ earlier messages · @ an issue or agent · / commands: /agent /move /edit /review /changes, the agent's own (/model, /compact…) go to it · /tmp is full is a message · tab takes a suggestion"],
  ]
  return (
    <box flexDirection="column" paddingLeft={1} backgroundColor={t.field}>
      {keys.map(([a, b]) => (
        <text key={a}>
          <span fg={t.accent}>{pad(a!, 10)}</span>
          <span fg={t.text}>{b}</span>
        </text>
      ))}
      <text fg={t.dim}>any key closes this</text>
    </box>
  )
}
