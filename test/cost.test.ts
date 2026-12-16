// src/cost.ts: what transcripts cost, each allowance apart, and the words for it (DEV-16807).
import {
  expect,
  test,
} from "bun:test"
import {
  dailyOf,
  fold,
  issueSpendText,
  monthText,
  noSpend,
  type Spend,
  spendOf,
  spendText,
} from "../src/cost"
import {
  noTokens,
  type Tokens,
} from "../src/usage"

const M = 1_000_000
const t = (x: Partial<Tokens>): Tokens => ({ ...noTokens(), requests: 1, ...x })
const usage = (days: Record<string, Record<string, Tokens>>, bare: Record<string, number> = {}) => ({ days, bare })
const spend = (x: Partial<Spend>): Spend => ({ ...noSpend(), sessions: 1, ...x })

test("the API's at its prices; Copilot's in credits whatever the profile; a subscription's in tokens; another provider at pi's cost", () => {
  const u = usage({
    "2026-12-15": {
      "anthropic|claude-opus-5-5|0||": t({ input: M }),
      "github-copilot|claude-opus-5.5|0||": t({ input: M, prompts: 1, cost: 4, costed: 1 }),
      "vercel-ai-gateway|some-model|0||": t({ input: 10, cost: 0.3, costed: 1 }),
    },
  })
  expect(spendOf(u, "api")).toMatchObject({ usd: 4.3, billed: 2, credits: 400, copilot: 1, prompts: 1, subscription: 0, tokens: 2 * M + 10 })
  expect(spendOf(u, "subscription")).toMatchObject({ usd: 0, billed: 0, credits: 400, subscription: M + 10 })
})

test("a model with no price, and pi's cost missing for one of its replies, are unpriced, not guessed", () => {
  const u = usage({ "2026-12-15": { "anthropic|claude-new-9|0||": t({ input: M }), "openrouter|x|0||": t({ input: 1, requests: 2, cost: 1, costed: 1 }), "github-copilot|gpt-5.4|0||": t({ input: 1 }) } })
  expect(spendOf(u, "api")).toMatchObject({ usd: 0, billed: 3, unpriced: 3, copilot: 1, copilotUnpriced: 1 })
})

test("the words: dollars as an estimate, Copilot's credits or turns, a subscription's tokens, unknown, nothing", () => {
  expect(spendText(spend({ usd: 1.8, billed: 3 }))).toBe("~$1.80")
  expect(spendText(spend({ usd: 0.001, billed: 1 }))).toBe("<$0.01")
  expect(spendText(spend({ usd: 123.4, billed: 9, unpriced: 1 }))).toBe("~$123 + 1 reply unpriced")
  expect(spendText(spend({ billed: 2, unpriced: 2 }))).toBe("price unknown (2 replies)")
  expect(spendText(spend({ copilot: 12, credits: 41.2 }))).toBe("Copilot ~41 credits")
  expect(spendText(spend({ copilot: 12, copilotUnpriced: 12 }))).toBe("Copilot: 12 turns")
  expect(spendText(spend({ subscription: 1_234_567 }))).toBe("1.2M tokens")
  expect(spendText(spend({ usd: 1, billed: 1, copilot: 2, credits: 1900 }))).toBe("~$1.00 · Copilot ~1,900 credits")
  expect(spendText(spend({ bare: 4 }))).toBe("unknown") // pi, or a harness that records no usage
  expect(spendText(noSpend())).toBeNull()
})

test("an issue's: the whole, and its review's part", () => {
  expect(issueSpendText({ worker: spend({ usd: 1.8, billed: 1 }), reviewer: spend({ usd: 0.6, billed: 1 }) })).toBe("~$2.40 (review ~$0.60)")
  expect(issueSpendText({ worker: spend({ usd: 1.8, billed: 1 }), reviewer: noSpend() })).toBe("~$1.80")
})

test("by day and by month", () => {
  const u = usage({ "2026-11-30": { "anthropic|claude-opus-5-5|0||": t({ input: M }) }, "2026-12-01": { "anthropic|claude-opus-5-5|0||": t({ output: M }) } })
  const d = dailyOf(u, "api", (day) => day >= "2026-12-01")
  expect([...d.keys()]).toEqual(["2026-12-01"])
  const months = fold(dailyOf(u, "api"), (day) => day.slice(0, 7))
  expect([...months].map(([m, s]) => [m, s.usd])).toEqual([
    ["2026-11", 4],
    ["2026-12", 20],
  ])
})

test("the month against its budgets: what's left, or over; none for an allowance with nothing billed and no budget", () => {
  expect(monthText(spend({ usd: 84, billed: 10 }), { api: 300 })).toEqual({ api: "~$84.00 of $300 · $216 left", copilot: null })
  expect(monthText(spend({ usd: 320, billed: 10 }), { api: 300 }).api).toBe("~$320 of $300 · $20 over")
  expect(monthText(spend({ copilot: 30, credits: 412 }), { copilot: 1900 })).toEqual({ api: null, copilot: "Copilot ~412 of 1,900 credits · 1,488 left" })
  expect(monthText(spend({ copilot: 30, copilotUnpriced: 30 })).copilot).toBe("Copilot: 30 turns")
  expect(monthText(spend({ subscription: M }))).toEqual({ api: null, copilot: null })
})

test("replies that recorded no usage are said beside a figure, never dropped from it, a date filter included (review 1)", () => {
  expect(spendText(spend({ usd: 1.8, billed: 5, bare: 12 }))).toBe("~$1.80 + 12 replies unknown")
  expect(monthText(spend({ usd: 84, billed: 5, bare: 12 }), { api: 300 }).api).toBe("~$84.00 of $300 · $216 left + 12 replies unknown")
  expect(monthText(spend({ bare: 3 })).api).toBe("3 replies unknown")
  const u = usage({ "2026-12-15": { "anthropic|claude-opus-5-5|0||": t({ input: M }) } }, { "2026-12-15": 2, "2026-11-30": 1 })
  expect(spendOf(u, "api", (d) => d >= "2026-12-01")).toMatchObject({ usd: 4, bare: 2 })
  const onlyBare = dailyOf(usage({}, { "2026-12-15": 4 }), "api", (d) => d >= "2026-12-01")
  expect(spendText({ ...fold(onlyBare).get("")!, sessions: 1 })).toBe("unknown")
})
