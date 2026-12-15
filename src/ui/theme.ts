// Colours by meaning, never by name at the call site. Every mark also has a shape or a word, so the
// screen reads the same in monochrome (NO_COLOR turns the colours off).
import { TextAttributes } from "@opentui/core"

const plain = !!process.env.NO_COLOR
const c = (hex: string) => (plain ? undefined : hex)

export const t = {
  text: c("#d8dee9"),
  dim: c("#6b7280"),
  faint: c("#4b5260"),
  accent: c("#88c0d0"), // selection, focus
  you: c("#ebcb8b"), // waits for Jacob
  working: c("#a3be8c"),
  bad: c("#bf616a"),
  agent: c("#b48ead"), // an agent's words
  field: c("#1f2430"), // the message field's background
  selBg: c("#2e3440"),
}

/** Cuts a string to `w` terminal cells, with an ellipsis. */
export function fit(s: string, w: number): string {
  if (w <= 0) return ""
  const one = s.replace(/\s+/g, " ").trim()
  if (Bun.stringWidth(one) <= w) return one
  let out = ""
  for (const ch of one) {
    if (Bun.stringWidth(out + ch) > w - 1) break
    out += ch
  }
  return out + "…"
}

export const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - Bun.stringWidth(s)))

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export const BOLD = TextAttributes.BOLD
