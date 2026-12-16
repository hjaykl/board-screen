// What an agent's tokens cost (DEV-16807): the one place prices are kept. Two lists, since they come
// out of two allowances: the Claude API's in dollars, and GitHub Copilot's in AI credits (1 credit =
// $0.01), which Copilot has charged by the token since June 2026, against the plan's monthly credits.
// Both are an estimate: list prices on the day they were copied, no discounts, and a model that isn't
// here has no price rather than a guessed one.
//
// Sources, copied 2026-12-16:
// - Claude API: https://platform.claude.com/docs/en/about-claude/pricing
// - Copilot: https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
//
// Pure: test/prices.test.ts.

import type { Tokens } from "./usage"

/** A model's prices, in dollars a million tokens. `write1h`: a 1-hour cache write (the API's; Copilot
 *  has one cache write). `long`: the prices of a request whose prompt (input, cache reads and writes
 *  together) is over `over` tokens. */
type Rate = { input: number; read: number; write: number; write1h?: number; output: number; long?: { over: number } & Omit<Rate, "long"> }

/** A rate with the API's usual cache prices: a 5-minute write at 1.25× input, an hour's at 2×. */
const api = (input: number, read: number, output: number): Rate => ({ input, read, write: input * 1.25, write1h: input * 2, output })

/** The Claude API, by model, in name order. */
const CLAUDE: Record<string, Rate> = {
  "claude-fable-5": api(10, 1, 50),
  "claude-fable-5-1": api(10, 0.25, 50),
  "claude-fable-5-2": api(8, 0.2, 40),
  "claude-haiku-4-5": api(1, 0.1, 5),
  "claude-haiku-5-5": { ...api(0.1, 0.01, 0.5), long: { over: 100_000, ...api(0.5, 0.05, 2.5) } },
  "claude-mythos-5": api(10, 1, 50),
  "claude-mythos-5-1": api(10, 0.25, 50),
  "claude-mythos-5-2": api(8, 0.2, 40),
  "claude-opus-4": api(15, 1.5, 75),
  "claude-opus-4-1": api(15, 1.5, 75),
  "claude-opus-4-5": api(5, 0.5, 25),
  "claude-opus-4-6": api(5, 0.5, 25),
  "claude-opus-4-7": api(5, 0.5, 25),
  "claude-opus-4-8": api(5, 0.5, 25),
  "claude-opus-5": api(5, 0.5, 25),
  "claude-opus-5-5": api(4, 0.2, 20),
  "claude-sonnet-4": api(3, 0.3, 15),
  "claude-sonnet-4-5": api(3, 0.3, 15),
  "claude-sonnet-4-6": api(3, 0.3, 15),
  "claude-sonnet-5": api(2, 0.2, 10),
  "claude-sonnet-5-5": api(2, 0.1, 10),
}

/** A Copilot rate: input, cached input, cache write (the input price where GitHub lists none: such a
 *  model charges no extra for writing the cache), output; and its long-context tier, if it has one. */
const cp = (input: number, read: number, write: number | null, output: number, long?: [over: number, input: number, read: number, write: number | null, output: number]): Rate => ({
  input,
  read,
  write: write ?? input,
  output,
  ...(long ? { long: { over: long[0], input: long[1], read: long[2], write: long[3] ?? long[1], output: long[4] } } : {}),
})

/** GitHub Copilot, by model as GitHub names it, in name order. */
const COPILOT: Record<string, Rate> = {
  "Claude Fable 5.1": cp(10, 0.25, 12.5, 50),
  "Claude Fable 5.2": cp(8, 0.2, 10, 40),
  "Claude Haiku 4.5": cp(1, 0.1, 1.25, 5),
  "Claude Haiku 5.5": cp(0.1, 0.01, 0.125, 0.5, [100_000, 0.5, 0.05, 0.625, 2.5]),
  "Claude Opus 4.8": cp(5, 0.5, 6.25, 25),
  "Claude Opus 5.5": cp(4, 0.2, 5, 20),
  "Claude Sonnet 4": cp(3, 0.3, 3.75, 15),
  "Claude Sonnet 4.6": cp(3, 0.3, 3.75, 15),
  "Claude Sonnet 5": cp(2, 0.2, 2.5, 10),
  "Claude Sonnet 5.5": cp(2, 0.1, 2.5, 10),
  "Gemini 4 Carbon": cp(4, 0.2, null, 20),
  "Gemini 4 Hydrogen": cp(1.5, 0.075, null, 7.5),
  "Gemini 4 Neon": cp(3, 0.15, null, 15),
  "GPT-5.3-Codex": cp(1.75, 0.175, null, 14),
  "GPT-5.4 nano": cp(0.2, 0.02, null, 1.25),
  "GPT-5.6 Luna": cp(0.2, 0.02, 0.25, 1.2, [200_000, 0.4, 0.04, 0.5, 1.8]),
  "GPT-5.6 Sol": cp(4, 0.4, 5, 20, [272_000, 8, 0.8, 10, 30]),
  "GPT-6 Astra": cp(10, 1, 12.5, 50, [272_000, 20, 2, 25, 75]),
  "GPT-6 Luna": cp(0.1, 0.01, 0.125, 0.5, [272_000, 0.2, 0.02, 0.25, 0.75]),
  "GPT-6 Sol": cp(2, 0.2, 2.5, 10, [272_000, 4, 0.4, 5, 15]),
  "GPT-6.1 Sol": cp(2, 0.1, 2.5, 10, [272_000, 4, 0.2, 5, 15]),
  "GPT-6.1 Terra": cp(1, 0.05, 1.25, 5, [272_000, 2, 0.1, 2.5, 7.5]),
  "GPT-6.2 Astra": cp(8, 0.4, 10, 40, [272_000, 16, 0.8, 20, 60]),
  "GPT-6.2 Sol": cp(2, 0.1, 2.5, 10, [272_000, 4, 0.2, 5, 15]),
  "GPT-6.3 Astra": cp(8, 0.4, 10, 40, [272_000, 16, 0.8, 20, 60]),
  "Grok 4.5": cp(2, 0.5, null, 6, [200_000, 4, 1, null, 12]),
  "Grok 4.7": cp(2, 0.5, null, 6, [200_000, 4, 1, null, 12]),
  "Kimi K3": cp(3, 0.3, null, 15),
  "Kimi K3.1 Pro": cp(2, 0.2, null, 10),
  "MAI Code 2": cp(0.5, 0.025, null, 2.5),
  "MAI Code 2 Flash": cp(0.05, 0.005, null, 0.25),
  "MAI-Code-1.1-Flash": cp(0.2, 0.02, null, 1.2),
}

/** The prompt sizes a long-context tier starts above, every one either list has: a request is filed
 *  under the highest it passes (src/usage.ts), so its tier can be priced from the sums. */
export const TIERS = [100_000, 200_000, 272_000] as const

/** A model's name with only its letters and digits, lower case, so `claude-opus-4.8`,
 *  `anthropic/claude-opus-4-8`, `claude-opus-4-8-20260101` and GitHub's `Claude Opus 4.8` are one. */
export function modelKey(model: string): string {
  const name = model.split("/").pop()!.replace(/\[.*\]$/, "").replace(/-\d{8}$/, "")
  return name.toLowerCase().replace(/[^a-z0-9]/g, "")
}

const byKey = (t: Record<string, Rate>) => new Map(Object.entries(t).map(([k, r]) => [modelKey(k), r]))
const CLAUDE_BY = byKey(CLAUDE)
const COPILOT_BY = byKey(COPILOT)

/** Fast mode costs twice as much on every kind of token, cache included; US-only inference 1.1×. */
const FAST = 2
const US = 1.1

/** What a bucket of tokens cost, in dollars, at `rate`: null when the model has no price. */
function dollars(rate: Rate | undefined, t: Tokens, tier: number): number | null {
  if (!rate) return null
  const r = rate.long && tier >= rate.long.over ? rate.long : rate
  const write5m = t.cacheWrite - t.cacheWrite1h
  return (t.input * r.input + t.cacheRead * r.read + write5m * r.write + t.cacheWrite1h * (r.write1h ?? r.write) + t.output * r.output) / 1e6
}

/** What a bucket of Claude API tokens cost, in dollars, or null when the model has no price here.
 *  `tier`: the long-context tier its requests passed (TIERS, 0 for none); fast mode and US-only
 *  inference as the transcript says. Web searches are $10 a thousand. */
export function apiDollars(model: string, t: Tokens, o: { tier?: number; fast?: boolean; us?: boolean } = {}): number | null {
  const d = dollars(CLAUDE_BY.get(modelKey(model)), t, o.tier ?? 0)
  if (d === null) return null
  return (d * (o.fast ? FAST : 1) + t.searches * 0.01) * (o.us ? US : 1)
}

/** What a bucket of tokens through GitHub Copilot cost, in AI credits (1 = $0.01), or null when the
 *  model has no price here. */
export function copilotCredits(model: string, t: Tokens, tier = 0): number | null {
  const d = dollars(COPILOT_BY.get(modelKey(model)), t, tier)
  return d === null ? null : d * 100
}
