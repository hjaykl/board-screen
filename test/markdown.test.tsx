// Thread messages render as Markdown (src/ui/markdown.tsx, tested directly): markers concealed, column
// tables, code on a tinted block.
import {
  expect,
  test,
} from "bun:test"
import { testRender } from "@opentui/react/test-utils"
import { Markdown } from "../src/ui/markdown"
import { t } from "../src/ui/theme"

const reply = `Found it in **store.ts**: \`replies()\` never drops its cache.

## What changed

- [x] drop the cache on watch events
- [ ] a test for the *stale* case

| File | Lines |
| --- | ---: |
| store.ts | 12 |

\`\`\`ts
const x = 1
\`\`\``

async function render(width: number) {
  const s = await testRender(<Markdown text={reply} />, { width, height: 20 })
  await s.renderOnce()
  await new Promise((r) => setTimeout(r, 200)) // Tree-sitter highlights the fence asynchronously
  await s.renderOnce()
  const out = { frame: s.captureCharFrame(), spans: s.captureSpans() }
  s.renderer.destroy()
  return out
}

test("a reply renders as Markdown at 40 columns", async () => {
  const { frame, spans } = await render(40)
  console.log(frame)
  expect(frame).toContain("Found it in store.ts: replies() never")
  expect(frame).not.toContain("**")
  expect(frame).not.toContain("## ")
  expect(frame).toContain("What changed")
  expect(frame).toContain("☑ drop the cache")
  expect(frame).toContain("☐ a test for the stale case")
  expect(frame).not.toContain("┌") // columns, not a boxed grid
  expect(frame).toMatch(/store\.ts\s+12/)
  expect(frame).toContain(" const x = 1") // one cell of padding in the code block

  // the code block's row sits on the field tint
  const row = spans.lines.find((l) => l.spans.map((x) => x.text).join("").includes("const x = 1"))!
  const [r, g, b] = [0x1f, 0x24, 0x30]
  const tinted = row.spans.some((x) => {
    const c = (x.bg as any)?.buffer
    return c && c[0] === r && c[1] === g && c[2] === b
  })
  if (t.field) expect(tinted).toBe(true)
})
