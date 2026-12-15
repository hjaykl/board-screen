// Thread messages as Markdown: OpenTUI's native engine (CommonMark + GFM) with the screen's palette.
// Markers are concealed, tables are borderless columns, and fenced code sits on a tinted block.

import {
  BoxRenderable,
  type MarkdownBlock,
  type RenderNodeContext,
  RGBA,
  SyntaxStyle,
} from "@opentui/core"
import { useRenderer } from "@opentui/react"
import {
  useCallback,
  useEffect,
  useMemo,
} from "react"
import { t } from "./theme"

type Style = { fg?: string; bold?: boolean; italic?: boolean; underline?: boolean; dim?: boolean }

// Scope → style. Colours are undefined under NO_COLOR; the attributes still carry the meaning.
const SCOPES: Record<string, Style> = {
  default: { fg: t.text },
  "markup.heading": { fg: t.accent, bold: true },
  "markup.heading.1": { fg: t.accent, bold: true, underline: true },
  "markup.strong": { bold: true },
  "markup.italic": { italic: true },
  "markup.strikethrough": { fg: t.dim },
  "markup.raw": { fg: t.working },
  "markup.link": { fg: t.accent, underline: true },
  "markup.link.label": { fg: t.accent, underline: true },
  "markup.link.url": { fg: t.dim },
  "markup.list": { fg: t.dim },
  "markup.quote": { fg: t.dim, italic: true },
  conceal: { fg: t.faint },
  // fenced code (Tree-sitter)
  keyword: { fg: t.agent },
  string: { fg: t.working },
  number: { fg: t.you },
  constant: { fg: t.you },
  function: { fg: t.accent },
  type: { fg: t.accent },
  comment: { fg: t.dim, italic: true },
  operator: { fg: t.dim },
  punctuation: { fg: t.dim },
}

const TABLE = { style: "columns", wrapMode: "word" } as const

export function Markdown({ text }: { text: string }) {
  const renderer = useRenderer()
  const syntaxStyle = useMemo(() => {
    const styles = Object.fromEntries(
      Object.entries(SCOPES).map(([scope, { fg, ...rest }]) => [scope, fg ? { ...rest, fg: RGBA.fromHex(fg) } : rest]),
    )
    return SyntaxStyle.fromStyles(styles, renderer.nativeScene)
  }, [renderer])
  useEffect(() => () => syntaxStyle.destroy(), [syntaxStyle])

  // Fenced code on a tinted block, one cell of padding either side (under NO_COLOR, the padding alone).
  const renderBlock = useCallback(
    (block: MarkdownBlock, context: RenderNodeContext) => {
      if (block.kind !== "code") return undefined
      const code = context.defaultRender()
      if (!code) return undefined
      const box = new BoxRenderable(renderer, { width: "100%", paddingX: 1, backgroundColor: t.field })
      box.add(code)
      return box
    },
    [renderer],
  )

  return <markdown content={text} syntaxStyle={syntaxStyle} tableOptions={TABLE} renderBlock={renderBlock} />
}
