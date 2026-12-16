// ?: the help, which takes the whole screen.

import type { ScrollBoxRenderable } from "@opentui/core"
import {
  BOLD,
  t,
} from "./theme"
import {
  HELP,
  hintLine,
} from "./keys"

/** ?: every key (src/ui/keys.ts), on a screen of its own. It used to share the view's height, which cut rows out of
 *  it without a word (DEV-1255); now it scrolls when it is taller than the terminal. */
export function Help({ scroll }: { scroll: React.RefObject<ScrollBoxRenderable | null> }) {
  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1}>
      <text fg={t.text} attributes={BOLD} height={1} flexShrink={0} selectable={false}>Keys</text>
      <scrollbox ref={scroll} flexGrow={1}>
        {HELP.map(({ where, keys }) => (
          <box key={where} flexDirection="column" flexShrink={0} paddingTop={1}>
            <text fg={t.dim}>{where}</text>
            {keys.map(([key, does]) => (
              <box key={key} flexDirection="row" flexShrink={0}>
                <text fg={t.accent} width={13} flexShrink={0}>{key}</text>
                <text fg={t.text} flexGrow={1} flexShrink={1} wrapMode="word">{does}</text>
              </box>
            ))}
          </box>
        ))}
      </scrollbox>
      <text fg={t.dim} height={1} flexShrink={0} selectable={false}>{hintLine("help")}</text>
    </box>
  )
}
