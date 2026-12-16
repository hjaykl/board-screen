// /: the board's search. What it finds is src/ui/use-filter.ts's.

import type { TextareaRenderable } from "@opentui/core"
import { t } from "../theme"
import type {
  Overlay,
  OverlayRow,
} from "./overlay"

const rows = [
  { id: "search.keep", label: "enter", does: "keep the search", hint: "enter keeps it" },
  { id: "search.drop", label: "esc", does: "drop the search", hint: "esc drops it", keys: { escape: "dropSearch" } },
] as const satisfies readonly OverlayRow[]

export const search: Overlay<"search", typeof rows> = {
  mode: "search",
  by: "name",
  rows,
  hints: [{ say: "type to search by number or title" }, "search.keep", "search.drop"],
  boardLines: () => 1,
  focus: ({ filt, searchField }) => {
    searchField.current?.setText(filt.filter.query)
    searchField.current?.gotoBufferEnd()
    searchField.current?.focus()
  },
  act: ({ filt, setMode }) => ({ dropSearch: () => (filt.setQuery(""), setMode("normal")) }),
  draw: ({ filt, searchField, setMode, width }) => <SearchField field={searchField} width={width} onQuery={() => filt.setQuery(searchField.current?.plainText ?? "")} onSubmit={() => setMode("normal")} />,
}

/** /: the search, at the foot like vim's. It filters as it's typed. */
function SearchField(p: { field: React.RefObject<TextareaRenderable | null>; width: number; onQuery: () => void; onSubmit: () => void }) {
  return (
    <box flexDirection="row" height={1} paddingLeft={1} backgroundColor={t.field} flexShrink={0}>
      <text fg={t.accent}>{"/ "}</text>
      <textarea ref={p.field} flexGrow={1} height={1} placeholder="DEV-12, or words of a title" placeholderColor={t.dim} textColor={t.text} focusedBackgroundColor={t.field} keyBindings={[{ name: "return", action: "submit" }]} onSubmit={p.onSubmit} onContentChange={p.onQuery} />
    </box>
  )
}
