// I: a Linear issue's key or link, to import (DEV-13114). Its state is src/ui/use-linear.ts.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import { NEW_ISSUE } from "./new"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "linear.import", label: "enter", does: "import it", hint: "enter imports it" },
  { id: "linear.cancel", label: "esc", does: "cancel", hint: "esc cancel", keys: { escape: "closeLinear" } },
] as const satisfies readonly OverlayRow[]

export const linear: Overlay<"linear", typeof rows> = {
  mode: "linear",
  rows,
  hints: [{ say: "paste a link, or type ENG-482" }, "linear.import", "linear.cancel"],
  homeLines: () => NEW_ISSUE,
  focus: ({ importer }) => importer.field.current?.focus(),
  act: ({ importer }) => ({ closeLinear: importer.cancel }),
  draw: ({ importer }) => <LinearImport field={importer.field} onSubmit={() => void importer.submit()} />,
}

/** I: a Linear issue's key or link, to import (DEV-13114). Its lines are a new issue's. */
function LinearImport({ field, onSubmit }: { field: React.RefObject<TextareaRenderable | null>; onSubmit: () => void }) {
  return (
    <box flexDirection="column" height={NEW_ISSUE} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.dim}>Import from Linear into Backlog: the issue's key or link</text>
      <textarea ref={field} height={1} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={onSubmit} />
    </box>
  )
}
