// B: what an issue waits on.

import type { TextareaRenderable } from "@opentui/core"
import type { Issue } from "../../model"
import { statusName } from "../board"
import {
  fit,
  keyWidth,
  pad,
  t,
} from "../theme"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "blockers.choose", label: "↑ ↓", does: "choose", hint: "↑↓ choose", keys: { down: "blockerDown", "ctrl+n": "blockerDown", up: "blockerUp", "ctrl+p": "blockerUp" } },
  { id: "blockers.toggle", label: "enter", does: "add or remove", hint: "enter adds or removes" },
  { id: "blockers.done", label: "esc", does: "done", hint: "esc done", keys: { escape: "closeBlockers" } },
] as const satisfies readonly OverlayRow[]

export const blockers: Overlay<"blockers", typeof rows> = {
  mode: "blockers",
  by: "name",
  rows,
  hints: [{ say: "type to search" }, "blockers.choose", "blockers.toggle", "blockers.done"],
  homeLines: ({ blocking }) => 2 + Math.max(1, blocking.choices.length),
  focus: ({ blocking }) => blocking.field.current?.focus(),
  act: ({ blocking, setMode }) => ({
    blockerDown: () => blocking.set((x) => x && { ...x, at: Math.min(blocking.choices.length - 1, x.at + 1) }),
    blockerUp: () => blocking.set((x) => x && { ...x, at: Math.max(0, x.at - 1) }),
    closeBlockers: () => (setMode("normal"), blocking.set(null)),
  }),
  draw: ({ blocking, width }) =>
    blocking.issue ? (
      <BlockerPicker
        field={blocking.field}
        issue={blocking.issue}
        choices={blocking.choices}
        at={blocking.at}
        width={width}
        onQuery={() => blocking.set((x) => x && { ...x, query: blocking.field.current?.plainText ?? "", at: 0 })}
        onSubmit={() => void blocking.toggle()}
      />
    ) : null,
}

/** B: what an issue waits on. Its blockers first (⊘), then the issues the search matches; enter
 *  adds the highlighted one or removes it. */
function BlockerPicker(p: {
  at: number
  choices: Issue[]
  field: React.RefObject<TextareaRenderable | null>
  issue: Issue
  onQuery: () => void
  onSubmit: () => void
  width: number
}) {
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
