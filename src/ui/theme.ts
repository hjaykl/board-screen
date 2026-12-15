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

/** `s` on at most `lines` lines of `w` cells, broken at a space where it can be, the last line cut
 *  with an ellipsis (fit). */
export function wrap(s: string, w: number, lines: number): string {
  const out: string[] = []
  let rest = s.replace(/\s+/g, " ").trim()
  while (out.length < lines - 1 && Bun.stringWidth(rest) > w) {
    let cut = ""
    for (const ch of rest) {
      if (Bun.stringWidth(cut + ch) > w) break
      cut += ch
    }
    const space = cut.lastIndexOf(" ")
    const line = space > w / 2 ? cut.slice(0, space) : cut
    out.push(line)
    rest = rest.slice(line.length).trimStart()
  }
  return [...out, fit(rest, w)].join("\n")
}

export const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - Bun.stringWidth(s)))

/** How wide a column of issue keys is: the longest key in it and a space. A fixed width ran the key
 *  into what follows once the board's numbers grew (`DEV-1103Message…`, DEV-1253). */
export const keyWidth = (keys: string[]) => Math.max(0, ...keys.map((k) => Bun.stringWidth(k))) + 1

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export const BOLD = TextAttributes.BOLD
