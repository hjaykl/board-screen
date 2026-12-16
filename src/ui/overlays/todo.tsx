// t: a new to-do.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import { NEW_ISSUE } from "./new"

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
