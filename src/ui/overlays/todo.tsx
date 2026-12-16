// t: a new to-do (DEV-160). Its state is src/ui/use-todos.ts.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import { NEW_ISSUE } from "./new"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "todo.create", label: "enter", does: "make it", hint: "enter makes it" },
  { id: "todo.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeTodo" } },
] as const satisfies readonly OverlayRow[]

export const todo: Overlay<"todo", typeof rows> = {
  mode: "todo",
  rows,
  hints: [{ say: "end with due 2026-12-20, today or tomorrow for a date" }, "todo.create", "todo.cancel"],
  homeLines: () => NEW_ISSUE,
  focus: ({ todos }) => todos.newField.current?.focus(),
  act: ({ setMode }) => ({ closeTodo: () => setMode("normal") }),
  draw: ({ todos }) => <NewTodo field={todos.newField} team={todos.place().team.key} project={todos.place().project} from={todos.place().from?.key ?? null} onSubmit={() => void todos.create()} />,
}

/** t: a to-do's title, in `team` (and `project`); `from`, the issue it says it came from. */
function NewTodo({ field, team, project, from, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; team: string; project: string | null; from: string | null; onSubmit: () => void }) {
  const where = [team, project, from ? `from ${from}` : null].filter(Boolean).join(" · ")
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{`New to-do for you in ${where}: what to do`}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}
