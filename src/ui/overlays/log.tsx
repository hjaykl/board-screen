// n: an entry in today's log (DEV-133). Enter posts it, shift+enter is a new line. Its state is
// src/ui/use-log.ts.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "log.post", label: "enter", does: "log it", hint: "enter logs it" },
  { id: "log.kind", label: "/meeting", does: "a first word /meeting, /decision or /done says its kind", hint: "/meeting /decision /done first" },
  { id: "log.editor", label: "ctrl+g", does: "write it in $EDITOR", hint: "ctrl+g editor", keys: { "ctrl+g": "logEditor" } },
  { id: "log.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeLog" } },
] as const satisfies readonly OverlayRow[]

export const log: Overlay<"log", typeof rows> = {
  mode: "log",
  rows,
  hints: ["log.post", "log.kind", "log.editor", "log.cancel"],
  homeLines: () => LOG_FIELD,
  focus: ({ logField }) => logField.current?.focus(),
  act: ({ editField, logField, setMode }) => ({
    logEditor: () => void editField(logField),
    closeLog: () => setMode("normal"),
  }),
  draw: ({ logField, logger }) => <LogField field={logField} project={logger.project} onSubmit={() => void logger.submit()} />,
}

/** n: an entry in today's log (DEV-133). Its lines: the heading and the field. */
const LOG_FIELD = 4
function LogField({ field, project, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; project: string | null; onSubmit: () => void }) {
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
