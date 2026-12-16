// Linking pull requests to issues (DEV-12726; DEV-12564's proposal, section 3, "A PR opened by a
// human", and its Linear rules in section 1). Pure: a PR's title, branch and body, and the issues it
// could name, in; which issues it links and how, out. The runner's side is src/runner/pr-links.ts.
//
// A PR is linked by the Linear key an issue carries (label linear) or by its branch (label branch),
// never by a board key (Jacob, 2026-12-15): the board's keys never reach GitHub, and a PR that names
// one anyway links nothing, since only the issues' Linear keys are looked for. Linear's own words:
//
// - a closing word before the key (`Fixes ENG-482`, `Closes ENG-1, ENG-2 and ENG-3`), or the key in
//   the PR's title or branch: it closes the issue (pr=), so its merge can finish it;
// - a word that only refers to it (`ref`, `part of`, `contributes to`, `relates to`, …): pr.ref=,
//   shown and never finishing it;
// - `skip ENG-482` or `ignore ENG-482`: no link at all, whatever else names it;
// - a head branch that is an issue's branch (a teammate's PR from the agent's pushed branch): closes.
//
// A closing word outranks a referring one, and either outranks the key in the title or branch (Linear:
// a description's word says what the author meant).
//
// The issue's PRs are kept as lists of numbers (pr=14,21): prList reads one, prListLabel writes one.

import { LINKS } from "./labels"

/** How a PR is linked to an issue: it closes it, or only refers to it. */
export type Link = (typeof LINKS)[number]

/** What a PR says of itself, as linking reads it. */
export type PrText = { body: string; head: string; title: string }

/** An issue a PR could name: its ID, its Linear key (label linear) and its branch (label branch). */
export type LinkTarget = { branch: string | null; id: string; linear: string | null }

/** A link found: the issue, how, and what named it (its Linear key, or its branch). */
export type Found = { how: Link; id: string; via: string }

// From Linear's docs (linear.app/docs/github, read 2026-12-15): closing words, and the ones that only
// refer to an issue (non-closing and relation alike: neither finishes it).
const CLOSING = ["close", "closes", "closed", "closing", "complete", "completes", "completed", "completing", "fix", "fixes", "fixed", "fixing", "implement", "implements", "implemented", "implementing", "resolve", "resolves", "resolved", "resolving"]
const REFERRING = ["contributes to", "part of", "ref", "references", "refs", "related to", "relates to", "towards"]
const SKIPPING = ["ignore", "skip"]

/** A key, or a Linear link to one (`https://linear.app/acme/issue/ENG-482/add-a-retry`), either of
 *  them as a Markdown link's text (`[ENG-482](https://linear.app/…)`), as PR bodies often have it. */
const REF = String.raw`\[?(?:https?://linear\.app/[^\s/]+/issue/)?[A-Za-z][A-Za-z0-9]*-\d+(?:/[^\s,\])]*)?\]?(?:\([^)\s]*\))?`
/** Keys one after another: `ENG-1, ENG-2 and ENG-3`, `ENG-1 & ENG-2`. */
const LIST = String.raw`${REF}(?:\s*(?:,|&|\band\b)?\s*${REF})*`

const words = (list: readonly string[]) => list.map((w) => w.replace(/ /g, String.raw`\s+`)).join("|")

/** The keys each kind of word names in `text`, upper case. */
function named(text: string, list: readonly string[]): Set<string> {
  const out = new Set<string>()
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\w-])(?:${words(list)})\b:?\s*(${LIST})`, "gi"))) {
    // A link's slug may hold something like a key (`fix-2`): only the key after /issue/ counts.
    const keys = m[1]!.replace(/\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)\/\S*/g, "/issue/$1")
    for (const k of keys.matchAll(/(?<![\w-])([A-Za-z][A-Za-z0-9]*-\d+)(?!\w)/g)) out.add(k[1]!.toUpperCase())
  }
  return out
}

/** Whether `key` is in `text` as a key of its own (not `ENG-4821`, nor `XENG-482`), any case. */
const has = (text: string, key: string) => new RegExp(String.raw`(?<![A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])`, "i").test(text)

/** The issues a PR links, and how. An issue with neither a Linear key nor a branch can't be linked. */
export function linksOf(pr: PrText, issues: readonly LinkTarget[]): Found[] {
  const said = `${pr.title}\n${pr.body}`
  const skip = named(said, SKIPPING)
  const close = named(said, CLOSING)
  const ref = named(said, REFERRING)
  const out: Found[] = []
  for (const i of issues) {
    const key = i.linear?.trim().toUpperCase() || null
    if (key && skip.has(key)) continue
    if (key && close.has(key)) out.push({ id: i.id, how: "close", via: key })
    else if (key && ref.has(key)) out.push({ id: i.id, how: "ref", via: key })
    else if (key && (has(pr.title, key) || has(pr.head, key))) out.push({ id: i.id, how: "close", via: key })
    else if (i.branch && pr.head === i.branch) out.push({ id: i.id, how: "close", via: i.branch })
  }
  return out
}

/** A list of PR numbers as a label holds it (`14,21`): each positive number once, in order. */
export function prList(label: string | null | undefined): number[] {
  const out: number[] = []
  for (const s of (label ?? "").split(",")) {
    const n = Number.parseInt(s.trim(), 10)
    if (n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

/** The label for a list of PR numbers, or null for none (the label then goes). */
export const prListLabel = (ns: readonly number[]): string | null => (ns.length ? [...new Set(ns)].join(",") : null)

/** Whether every PR that closes the issue has merged: the last one merging finishes it (Linear's
 *  rule). `closing`: its pr list; `merged`: its pr.merged list. False with none. */
export const allMerged = (closing: readonly number[], merged: readonly number[]) => closing.length > 0 && closing.every((n) => merged.includes(n))

/** How often the runner looks for PRs to link in a repo (every open one, paged, and those merged since
 *  its last look), and how far back its first look after a start goes for merged ones: a PR opened and
 *  merged while it was stopped is still seen. */
export const PR_FIND = { back: 24 * 60 * 60_000, every: 5 * 60_000 } as const
