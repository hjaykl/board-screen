// n: today's log.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"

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
