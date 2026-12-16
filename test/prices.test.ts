// src/prices.ts: the Claude API's dollars and Copilot's AI credits for a bucket of tokens (DEV-16807).
import {
  expect,
  test,
} from "bun:test"
import {
  apiDollars,
  copilotCredits,
  modelKey,
} from "../src/prices"
import {
  noTokens,
  type Tokens,
} from "../src/usage"

const M = 1_000_000
const tokens = (t: Partial<Tokens>): Tokens => ({ ...noTokens(), ...t })

test("one model however it's written: Claude Code's ID, a dated one, pi's through a gateway, GitHub's name", () => {
  for (const m of ["claude-opus-4-8", "claude-opus-4-8-20260101", "anthropic/claude-opus-4.8", "Claude Opus 4.8", "claude-opus-4-8[1m]"]) expect(modelKey(m)).toBe("claudeopus48")
})

test("the API: each kind of token at its price, an hour's cache write at twice input, a 5-minute one at 1.25×", () => {
  expect(apiDollars("claude-opus-5-5", tokens({ input: M, output: M, cacheRead: M }))).toBeCloseTo(4 + 20 + 0.2)
  expect(apiDollars("claude-opus-5-5", tokens({ cacheWrite: 2 * M, cacheWrite1h: M }))).toBeCloseTo(5 + 8)
  expect(apiDollars("claude-sonnet-4-6", tokens({ searches: 100 }))).toBeCloseTo(1)
})

test("the API: a long prompt's tier, fast mode and US-only inference", () => {
  const t = tokens({ input: M })
  expect(apiDollars("claude-haiku-5-5", t)).toBeCloseTo(0.1)
  expect(apiDollars("claude-haiku-5-5", t, { tier: 100_000 })).toBeCloseTo(0.5)
  expect(apiDollars("claude-opus-5-5", t, { tier: 272_000 })).toBeCloseTo(4) // no long tier
  expect(apiDollars("claude-opus-5-5", t, { fast: true })).toBeCloseTo(8)
  expect(apiDollars("claude-opus-5-5", t, { us: true })).toBeCloseTo(4.4)
})

test("Copilot in credits (a cent each), its long tier past its threshold only, a cache write at input's price where GitHub lists none", () => {
  expect(copilotCredits("claude-opus-5.5", tokens({ input: M, output: M }))).toBeCloseTo(2400)
  expect(copilotCredits("gpt-6.1-sol", tokens({ input: M }), 200_000)).toBeCloseTo(200)
  expect(copilotCredits("gpt-6.1-sol", tokens({ input: M }), 272_000)).toBeCloseTo(400)
  expect(copilotCredits("gemini-4-neon", tokens({ cacheWrite: M }))).toBeCloseTo(300)
})

test("a model with no price has none, never a guess", () => {
  expect(apiDollars("gpt-5.4", tokens({ input: M }))).toBeNull()
  expect(copilotCredits("gpt-5.4", tokens({ input: M }))).toBeNull()
})
