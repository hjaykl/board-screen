// What an issue's agents cost, and how the screen and `issue cost` say it (DEV-16807). From the token
// sums of its transcripts (src/usage.ts) and the price lists (src/prices.ts), kept as three amounts
// that are never added together, since they come out of different allowances: the Claude API's
// dollars (an estimate), GitHub Copilot's AI credits, and tokens under a subscription (Claude Max),
// where nothing is billed. What can't be priced is counted, and said, never guessed.
//
// Pure: test/cost.test.ts.

import {
  apiDollars,
  copilotCredits,
} from "./prices"
import {
  type FileUsage,
  parseBucket,
  type Tokens,
} from "./usage"

/** How a profile's agent is paid for (the config's `billing`): by the token through the API, or a
 *  subscription such as Claude Max, where nothing is billed and only tokens are shown. Copilot, which
 *  pi reaches as a provider, is told by the transcript, whatever the profile says. */
export type Billing = "api" | "subscription"
export const BILLINGS: readonly Billing[] = ["api", "subscription"]

/** What some transcripts cost. `usd`: the API's estimate, over the `billed` replies (by the token,
 *  not Copilot's) that have a price; `unpriced`: those whose model has no price here; `credits`: Copilot's AI
 *  credits, over `copilot` replies of which `copilotUnpriced` have no price; `prompts`: Copilot replies
 *  a person's message started; `subscription`: tokens not billed; `tokens`: all of them; `bare`:
 *  replies with no usage at all (a harness that doesn't record it); `sessions`: transcripts. */
export type Spend = {
  bare: number
  billed: number
  copilot: number
  copilotUnpriced: number
  credits: number
  prompts: number
  sessions: number
  subscription: number
  tokens: number
  unpriced: number
  usd: number
}

export const noSpend = (): Spend => ({ bare: 0, billed: 0, copilot: 0, copilotUnpriced: 0, credits: 0, prompts: 0, sessions: 0, subscription: 0, tokens: 0, unpriced: 0, usd: 0 })

export function addSpend(a: Spend, b: Spend): Spend {
  for (const k of Object.keys(a) as (keyof Spend)[]) a[k] += b[k]
  return a
}

const COPILOT = "github-copilot"
const total = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite

/** What one transcript cost, counting only the days `day` keeps (all, without it). */
export function spendOf(u: Pick<FileUsage, "days" | "bare">, billing: Billing, day: (d: string) => boolean = () => true): Spend {
  const s = noSpend()
  s.sessions = 1
  for (const [d, n] of Object.entries(u.bare)) if (day(d)) s.bare += n
  for (const [d, buckets] of Object.entries(u.days)) {
    if (!day(d)) continue
    for (const [key, t] of Object.entries(buckets)) {
      const b = parseBucket(key)
      s.tokens += total(t)
      if (b.provider === COPILOT) {
        // Copilot charges AI credits by the token, whatever the profile; pi's own `cost` for it is
        // the provider's list price, which Copilot doesn't charge, so it isn't used.
        const c = copilotCredits(b.model, t, b.tier)
        s.copilot += t.requests
        s.prompts += t.prompts
        if (c === null) s.copilotUnpriced += t.requests
        else s.credits += c
      } else if (billing === "subscription") s.subscription += total(t)
      else {
        // A Claude model at the API's prices; another (pi through a gateway, a local model) at what pi
        // said it cost, when it said so for every reply; else unpriced.
        s.billed += t.requests
        const d = apiDollars(b.model, t, b)
        if (d !== null) s.usd += d
        else if (t.costed === t.requests) s.usd += t.cost
        else s.unpriced += t.requests
      }
    }
  }
  return s
}

/** A spend by day (`YYYY-MM-DD`), so it can be summed whole, by month or by day. */
export type Daily = Map<string, Spend>

/** What one transcript cost on each day `day` keeps, its replies without usage on theirs, so a date
 *  filter keeps them as unknown rather than dropping them (DEV-16807 review 1). */
export function dailyOf(u: Pick<FileUsage, "days" | "bare">, billing: Billing, day: (d: string) => boolean = () => true): Daily {
  const daily: Daily = new Map()
  for (const d of new Set([...Object.keys(u.days), ...Object.keys(u.bare)])) {
    if (day(d)) daily.set(d, { ...spendOf({ days: u.days[d] ? { [d]: u.days[d] } : {}, bare: u.bare[d] ? { [d]: u.bare[d] } : {} }, billing), sessions: 0 })
  }
  return daily
}

/** Adds b's days into a. */
export function addDaily(a: Daily, b: Daily): Daily {
  for (const [d, s] of b) a.set(d, addSpend(a.get(d) ?? noSpend(), s))
  return a
}

/** A daily spend summed by `group` (a day's month, say): the whole of it under "" without one. */
export function fold(daily: Daily, group: (d: string) => string = () => ""): Map<string, Spend> {
  const out = new Map<string, Spend>()
  for (const [d, s] of [...daily].sort(([a], [b]) => a.localeCompare(b))) out.set(group(d), addSpend(out.get(group(d)) ?? noSpend(), s))
  return out
}

/** A number of tokens, short: `950`, `12k`, `1.4M`. */
export function tokensText(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1e6) return `${Math.round(n / 1000)}k`
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`
}

/** Dollars as an estimate: `~$1.80`, `~$123`, `<$0.01`. */
export function dollarsText(usd: number): string {
  if (usd > 0 && usd < 0.005) return "<$0.01"
  return usd >= 100 ? `~$${Math.round(usd)}` : `~$${usd.toFixed(2)}`
}

/** Credits, whole: `412`, `1,900`. */
export const creditsText = (n: number) => Math.round(n).toLocaleString("en-GB")

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one === "reply" ? "replies" : `${one}s`}`

/** What a spend comes to, in words, each allowance apart: `~$1.80`, `Copilot ~41 credits`,
 *  `1.2M tokens` (a subscription's), `unknown` when its transcripts recorded no usage; null when there
 *  are no transcripts. What has no price says so (`+ 3 replies unpriced`, `Copilot: 12 turns`). */
export function spendText(s: Spend): string | null {
  if (!s.sessions) return null
  const parts: string[] = []
  if (s.billed > s.unpriced) parts.push(dollarsText(s.usd) + (s.unpriced ? ` + ${plural(s.unpriced, "reply")} unpriced` : ""))
  else if (s.unpriced) parts.push(`price unknown (${plural(s.unpriced, "reply")})`)
  if (s.copilot > s.copilotUnpriced) parts.push(`Copilot ~${creditsText(s.credits)} credits${s.copilotUnpriced ? ` + ${plural(s.copilotUnpriced, "turn")} unpriced` : ""}`)
  else if (s.copilot) parts.push(`Copilot: ${plural(s.copilot, "turn")}`)
  if (s.subscription) parts.push(`${tokensText(s.subscription)} tokens`)
  if (!parts.length) return s.bare ? "unknown" : null
  // Replies that recorded no usage are said, never left out of a figure (DEV-16807 review 1).
  return parts.join(" · ") + (s.bare ? ` + ${plural(s.bare, "reply")} unknown` : "")
}

/** An issue's spend, its workers' and its reviewers' apart. */
export type IssueSpend = { worker: Spend; reviewer: Spend }

/** What the thread's header says of a finished issue: the whole, then its review's part when it had
 *  one (`~$2.40 (review ~$0.60)`); null with no transcripts. */
export function issueSpendText(s: IssueSpend): string | null {
  const all = spendText(addSpend(addSpend(noSpend(), s.worker), s.reviewer))
  if (!all) return null
  const review = spendText(s.reviewer)
  return review && review !== all ? `${all} (review ${review})` : all
}

/** The month so far, each allowance against its budget (the config's `budgets`), for Home: the API's
 *  dollars (`~$84 of $300 · $216 left`) and Copilot's credits (`Copilot ~412 of 1,900 credits · 1,488
 *  left`). Null for an allowance with nothing billed this month and no budget, so a machine whose
 *  profiles are all a subscription shows none. */
export function monthText(s: Spend, budgets: Budgets = {}): { api: string | null; copilot: string | null } {
  let api: string | null = null
  if (s.billed || budgets.api !== undefined) {
    const of = budgets.api !== undefined ? ` of $${budgets.api} · ${left(budgets.api - s.usd, (n) => `$${Math.round(n)}`)}` : ""
    api = `${dollarsText(s.usd)}${of}${s.unpriced ? ` + ${plural(s.unpriced, "reply")} unpriced` : ""}`
  }
  let copilot: string | null = null
  if (s.copilot || budgets.copilot !== undefined) {
    const unpriced = s.copilotUnpriced ? ` + ${plural(s.copilotUnpriced, "turn")} unpriced` : ""
    const of = budgets.copilot !== undefined ? ` of ${creditsText(budgets.copilot)} credits · ${left(budgets.copilot - s.credits, creditsText)}` : " credits"
    copilot = s.copilot && s.copilot === s.copilotUnpriced ? `Copilot: ${plural(s.copilot, "turn")}` : `Copilot ~${creditsText(s.credits)}${of}${unpriced}`
  }
  // Replies with no usage (a harness that records none) aren't priced in either: said once, after both.
  if (s.bare) {
    const unknown = ` + ${plural(s.bare, "reply")} unknown`
    if (copilot) copilot += unknown
    else api = (api ?? "") ? api + unknown : `${plural(s.bare, "reply")} unknown`
  }
  return { api, copilot }
}

/** The config's `budgets`: a month's API dollars, and Copilot's AI credits. */
export type Budgets = { api?: number; copilot?: number }

const left = (n: number, f: (n: number) => string) => (n >= 0 ? `${f(n)} left` : `${f(-n)} over`)
