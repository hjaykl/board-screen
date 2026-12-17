// Sub-issues flat across the board (DEV-17928): what the board's flat mode needs beyond the nested
// one's folds. Pure: plain issues in, plain values out.
//
//   nested   today's board: a parent is one card, its sub-issues folded under it (zo zc za)
//   flat     every sub-issue a card in the column its own status puts it in, its parent named on
//            it (`↳ lead & keeper`), the parent one card whose mark sums them up
//            (`3/7 · 1 in review · 1 stuck`); selecting any of one tree marks the rest of it

import {
  ancestorIs,
  type ById,
  countsAs,
  firstLine,
  type Issue,
  projectOf,
} from "./model"

/** How a board view shows sub-issues. Nested is the default. */
export type SubIssues = "nested" | "flat"

/** The top of an issue's chain of parents: itself when it has none. A parent label that loops counts
 *  as none (ancestorIs), so an issue in a loop is its own top. */
export function topOf(i: Issue, byId: ById): Issue {
  let top = i
  ancestorIs(i, byId, (p) => {
    top = p
    return false // on up: the last one seen is the top
  })
  return top
}

/** The parent P follows from an issue (DEV-17928): its top (topOf), or on a project's board the highest
 *  of it and its parents that is of that project, since the filter counts a parent of another
 *  project as all. Itself when none above it is. */
export function followable(i: Issue, byId: ById, project: string | null): Issue {
  let top = i
  ancestorIs(i, byId, (p) => {
    if (!project || projectOf(p, byId) === project) top = p
    return false
  })
  return top
}

/** Every issue of the tree an issue is in: its top parent (topOf) and all under it, at any depth;
 *  null for an issue with no parent and no sub-issues, which is in no tree. `kids` is subIssues'. In
 *  flat mode the selected card's tree stands out and the rest dims, so a piece of work reads across
 *  the columns (DEV-17928: the whole tree under the top parent, not only the siblings). */
export function treeOf(i: Issue, byId: ById, kids: Map<string, Issue[]>): Set<string> | null {
  const top = topOf(i, byId)
  if (top === i && !kids.get(i.id)?.length) return null
  const out = new Set<string>()
  const walk = (x: Issue) => {
    if (out.has(x.id)) return
    out.add(x.id)
    for (const k of kids.get(x.id) ?? []) walk(k)
  }
  walk(top)
  return out
}

/** A parent's title as its sub-issues' chip says it: its first line up to a colon, a dash or a
 *  bracket, without a leading article, and a capital that only starts the sentence made small
 *  ("The lead & keeper: one layer up" → "lead & keeper"; "PR flow" stays). */
export function shortTitle(title: string): string {
  const head = firstLine(title).split(/:\s|\s[—–-]\s|\s\(/)[0]!.trim()
  const bare = head.replace(/^(the|a|an)\s+/i, "") || head
  return /^[A-Z][a-z]/.test(bare) ? bare[0]!.toLowerCase() + bare.slice(1) : bare
}

/** The fewest cells a chip is shown in, cut: below that it says too little to name a parent. */
const CHIP_MIN = 8

/** A sub-issue's chip in `w` cells: `↳ ` and its nearest parent's short title, cut to fit; null when
 *  it doesn't fit even cut, since it is the first thing a flat card drops (before its title, key or
 *  mark). */
export function parentChip(title: string, w: number): string | null {
  const whole = `↳ ${shortTitle(title)}`
  if (Bun.stringWidth(whole) <= w) return whole
  if (w < CHIP_MIN) return null
  let out = "↳ "
  for (const ch of shortTitle(title)) {
    if (Bun.stringWidth(out + ch) > w - 1) break
    out += ch
  }
  return `${out.trimEnd()}…`
}

/** A parent's card in flat mode: its sub-issues done of all (canceled ones aside), then how many are
 *  in review and how many stuck (one with any issue under it stuck counts), each said only when there
 *  are some: `3/7 · 1 in review · 1 stuck`. `short` says it in a narrow column with the signs the
 *  board uses for those (`3/7 ◑1 ⚠1`), and past that the count alone is left (the mark's first word).
 *  The children's own cards don't repeat it. */
export function familySummary(i: Issue, kids: Map<string, Issue[]>): { s: string; short: string } {
  const mine = kids.get(i.id) ?? []
  // Counted by what each is (countsAs): a parked one isn't done, and is said apart from those in review
  // (DEV-17906: `3/4 · 1 parked`).
  const cols = mine.map((k) => countsAs(k, kids))
  const count = `${cols.filter((c) => c === "done").length}/${mine.length}`
  const parked = mine.filter((k) => k.parked).length
  const review = cols.filter((c) => c === "review").length - parked
  const stuck = mine.filter((k) => stuckUnder(k, kids, new Set())).length
  const s = [count, review ? `${review} in review` : "", parked ? `${parked} parked` : "", stuck ? `${stuck} stuck` : ""].filter(Boolean).join(" · ")
  const short = [count, review ? `◑${review}` : "", parked ? `⏸${parked}` : "", stuck ? `⚠${stuck}` : ""].filter(Boolean).join(" ")
  return { s, short }
}

const stuckUnder = (i: Issue, kids: Map<string, Issue[]>, seen: Set<string>): boolean => {
  if (seen.has(i.id)) return false
  seen.add(i.id)
  if (i.stuck && i.status !== "done" && i.status !== "canceled") return true
  return (kids.get(i.id) ?? []).some((k) => stuckUnder(k, kids, seen))
}

/** Which board view a choice of nested or flat is kept for: the all-issues board or a project's, and
 *  the repo the filter narrows it to, if any (`all`, `screen`, `all repo=lab`). */
export const viewKey = (project: string | null, repo: string | null) => `${project ?? "all"}${repo ? ` repo=${repo}` : ""}`
