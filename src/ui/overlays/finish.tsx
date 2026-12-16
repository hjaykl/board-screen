// x on a to-do: finishing it.

import type { TextareaRenderable } from "@opentui/core"
import type { Todo } from "../../todos"
import {
  fit,
  t,
} from "../theme"
import { NEW_ISSUE } from "./new"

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
