// x on a to-do: finishing it (DEV-160), with a note if he likes. Its state is src/ui/use-todos.ts.

import type { TextareaRenderable } from "@opentui/core"
import type { Todo } from "../../todos"
import {
  fit,
  t,
} from "../theme"
import { NEW_ISSUE } from "./new"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "finish.done", label: "enter", does: "finish it", hint: "enter finishes it" },
  { id: "finish.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeFinish" } },
] as const satisfies readonly OverlayRow[]

export const finish: Overlay<"finish", typeof rows> = {
  mode: "finish",
  rows,
  hints: [{ say: "a note, if you like" }, "finish.done", "finish.cancel"],
  homeLines: () => NEW_ISSUE,
  focus: ({ todos }) => todos.finishField.current?.focus(),
  act: ({ todos }) => ({ closeFinish: todos.cancelFinish }),
  draw: ({ todos, width }) =>
    todos.finishing ? <FinishTodo field={todos.finishField} todo={todos.finishing} waiting={todos.waitingKeys(todos.finishing.id)} width={width} onSubmit={() => void todos.finish()} /> : null,
}

/** x: finishing a to-do, with an optional note; `waiting`, the keys of the issues told. */
function FinishTodo({ field, todo, waiting, width, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; todo: Todo; waiting: string[]; width: number; onSubmit: () => void }) {
  const to = waiting.length ? `, for ${waiting.join(", ")} and its agent` : ""
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>{fit(`Finish ${todo.title}: a note${to} (or just enter)`, width - 2)}</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}
