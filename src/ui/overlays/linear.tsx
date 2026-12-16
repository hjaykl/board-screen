// I: importing a Linear issue.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import { NEW_ISSUE } from "./new"

/** I: a Linear issue's key or link, to import (DEV-13114). Its lines are a new issue's. */
export function LinearImport({ field, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>Import from Linear into Backlog: the issue's key or link</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}
