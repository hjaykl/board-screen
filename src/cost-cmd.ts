// `issue cost [--project p] [--since YYYY-MM-DD] [--by day|month]` (DEV-16807): what the board's agents
// spent, from their transcripts on disk (src/spend.ts): a row an issue (its worker, its reviews, the
// whole), a row a project's keeper, and the total, each allowance apart (src/cost.ts); or, with --by,
// a row a day or a month. Every price is an estimate, and the table says so.

import {
  addDaily,
  addSpend,
  fold,
  type Spend,
  spendText,
} from "./cost"
import { parseOptions } from "./issue-args"
import { projectOf } from "./model"
import {
  boardParts,
  type Part,
  type SpendConfig,
  whole,
} from "./spend"
import type { Store } from "./store"

export const COST_USAGE = "       issue cost [--project p] [--since 2026-12-01] [--by day|month]   (what agents spent: an estimate)"

/** What's said under the table, so a figure is never taken for a bill. */
const ESTIMATE = "An estimate from the agents' transcripts at list prices (docs/work.md); Copilot is in AI credits, a subscription's in tokens."

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The command's answer: text or JSON, or what was wrong with how it was asked (`usage`). */
export function costCommand(args: string[], store: Store, config: SpendConfig, json: boolean): { out: string; code: number; usage?: true } {
  const o = parseOptions(args.filter((a) => a !== "--json"), ["project", "since", "by"])
  if (typeof o === "string") return { out: o, code: 2, usage: true }
  if (o.words.length) return { out: `cost takes options only, not ${o.words[0]}`, code: 2, usage: true }
  const since = o.opts.since
  if (since !== undefined && !DAY.test(since)) return { out: `--since takes a day, like 2026-12-01, not ${since}`, code: 2, usage: true }
  const by = o.opts.by
  if (by !== undefined && by !== "day" && by !== "month") return { out: `--by takes day or month, not ${by}`, code: 2, usage: true }
  const project = o.opts.project ?? null

  const b = boardParts(store, config, since ? (d) => d >= since : undefined)
  const byId = new Map(store.issues().map((i) => [i.id, i]))
  const issues = b.issues.filter((x) => !project || projectOf(x.issue, byId) === project).sort((x, y) => keyNumber(x.issue.key) - keyNumber(y.issue.key))
  const keepers = [...b.keepers].filter(([p]) => !project || p === project).sort(([x], [y]) => x.localeCompare(y))
  const total: Part = { daily: new Map(), sessions: 0, bare: 0 }
  const into = (p: Part) => {
    addDaily(total.daily, p.daily)
    total.sessions += p.sessions
    total.bare += p.bare
  }
  for (const x of issues) [x.worker, x.reviewer].forEach(into)
  for (const [, k] of keepers) into(k)
  const all = whole(total)
  const say = (s: Spend) => spendText(s) ?? "-"

  if (by) {
    const rows = [...fold(total.daily, (d) => (by === "month" ? d.slice(0, 7) : d))]
    if (json) return { out: JSON.stringify({ ok: true, by, rows: rows.map(([at, s]) => ({ at, spend: s, text: say({ ...s, sessions: 1 }) })), total: all, text: say(all) }), code: 0 }
    if (!rows.length) return { out: "nothing spent", code: 0 }
    const lines = rows.map(([at, s]) => [at, say({ ...s, sessions: 1 })])
    return { out: [...columns([...lines, ["total", say(all)]]), "", ESTIMATE].join("\n"), code: 0 }
  }

  if (json) {
    return {
      out: JSON.stringify({
        ok: true,
        issues: issues.map((x) => ({ key: x.issue.key, title: x.issue.title, worker: whole(x.worker), reviewer: whole(x.reviewer), text: say(both(x.worker, x.reviewer)) })),
        keepers: keepers.map(([p, k]) => ({ project: p, spend: whole(k), text: say(whole(k)) })),
        total: all,
        text: say(all),
      }),
      code: 0,
    }
  }
  if (!issues.length && !keepers.length) return { out: "nothing spent", code: 0 }
  const rows = [
    ["", "", "worker", "review", "all"],
    ...issues.map((x) => [x.issue.key, short(x.issue.title), say(whole(x.worker)), say(whole(x.reviewer)), say(both(x.worker, x.reviewer))]),
    ...keepers.map(([p, k]) => ["keeper", p, "", "", say(whole(k))]),
    ["total", "", "", "", say(all)],
  ]
  return { out: [...columns(rows), "", ESTIMATE].join("\n"), code: 0 }
}

const keyNumber = (key: string) => Number(key.split("-").pop()) || 0
const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const both = (a: Part, b: Part): Spend => addSpend(whole(a), whole(b))

/** Rows padded to their columns' widths, the last column as it is. */
function columns(rows: string[][]): string[] {
  const n = Math.max(...rows.map((r) => r.length))
  const widths = Array.from({ length: n - 1 }, (_, c) => Math.max(...rows.map((r) => Bun.stringWidth(r[c] ?? ""))))
  return rows.map((r) => r.map((cell, c) => (c < n - 1 ? cell + " ".repeat(widths[c]! - Bun.stringWidth(cell)) : cell)).join("  ").trimEnd())
}
