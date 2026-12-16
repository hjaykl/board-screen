// /: the board's search.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"

/** /: the search, at the foot like vim's. It filters as it's typed. */
export function SearchField(p: { field: React.RefObject<TextareaRenderable | null>; width: number; onQuery: () => void; onSubmit: () => void }) {
  return (
    <box flexDirection="row" height={1} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.accent}>{"/ "}</text>
      <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
    </box>
  )
}
