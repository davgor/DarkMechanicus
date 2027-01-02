import { describe, expect, it } from 'vitest'
import type { UsageFormat } from '../domain/hostUsage'
import { estimateCost, PRICE_TABLE } from './prices'
import type { UsageRecordInput } from './usage'

type Counts = Pick<UsageRecordInput, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens' | 'reasoningTokens'>

const none: Counts = { inputTokens: null, cachedInputTokens: null, cacheWriteTokens: null, outputTokens: null, reasoningTokens: null }
const MILLION = 1_000_000
const input: Counts = { ...none, inputTokens: MILLION }

/** The estimated dollars, or null for an unpriced row. */
function usdOf(model: string | null, counts: Counts, format: UsageFormat): number | null {
  return estimateCost(model, counts, format)?.usd ?? null
}

describe('the price table', () => {
  it('names the real calendar day it was read on', () => {
    expect(PRICE_TABLE.version).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(new Date(`${PRICE_TABLE.version}T00:00:00.000Z`).toISOString().slice(0, 10)).toBe(PRICE_TABLE.version)
  })

  it("cites both vendors' pricing pages", () => {
    expect(PRICE_TABLE.sources).toEqual([
      'https://platform.claude.com/docs/en/about-claude/pricing',
      'https://developers.openai.com/api/docs/pricing'
    ])
  })

  it('lists each model once', () => {
    const ids = PRICE_TABLE.models.map(({ match }) => match)
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
  })

  it('has only positive rates', () => {
    const rates = PRICE_TABLE.models.flatMap((row) => [row.input, row.cachedInput, row.cacheWrite, row.output].map((rate) => ({ match: row.match, rate })))
    expect(rates.filter(({ rate }) => rate !== null && !(rate > 0))).toEqual([])
  })

  it.each([
    'claude-opus-5-5',
    'claude-opus-5-6',
    'claude-sonnet-5-5',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    'claude-mythos-5-2'
  ])('prices %s, which Claude hosts report', (model) => {
    expect(usdOf(model, { ...none, inputTokens: 1, cachedInputTokens: 1, cacheWriteTokens: 1, outputTokens: 1 }, 'anthropic_messages')).toBeGreaterThan(0)
  })

  it.each(['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'])('prices %s, which Codex reports', (model) => {
    expect(usdOf(model, { ...none, inputTokens: 3, cachedInputTokens: 1, cacheWriteTokens: 1, outputTokens: 1 }, 'codex')).toBeGreaterThan(0)
  })
})

describe('estimateCost', () => {
  it('prices a Sonnet input count at the dated table rate', () => {
    expect(estimateCost('claude-sonnet-5-6', { ...input, outputTokens: 0 }, 'anthropic_messages')).toEqual({ usd: 2, costSource: 'price_table' })
  })

  it('charges OpenAI cached input once, at the cached rate, taken out of input', () => {
    // gpt-5.3-codex: input $1.75, cached input $0.175 per million.
    expect(usdOf('gpt-5.3-codex', { ...input, cachedInputTokens: 400_000 }, 'codex')).toBeCloseTo(0.6 * 1.75 + 0.4 * 0.175, 10)
  })

  it('takes OpenAI cached input and cache writes both out of input', () => {
    // gpt-6.2-sol: input $2.00, cached input $0.10, 30-minute cache write $2.50 per million.
    const counts = { ...input, cachedInputTokens: 400_000, cacheWriteTokens: 100_000 }
    expect(usdOf('gpt-6.2-sol', counts, 'openai_responses')).toBeCloseTo(0.5 * 2 + 0.4 * 0.1 + 0.1 * 2.5, 10)
  })

  it('takes OpenAI cache writes out of input when cached input is not reported', () => {
    expect(usdOf('gpt-6.2-sol', { ...input, cacheWriteTokens: 100_000 }, 'openai_responses')).toBeCloseTo(0.9 * 2 + 0.1 * 2.5, 10)
  })

  it('charges Anthropic cache reads and writes apart from input, without taking them out of it', () => {
    // claude-sonnet-5-6: input $2.00, cache hit $0.10, 5-minute cache write $2.50 per million.
    const counts = { ...input, cachedInputTokens: 400_000, cacheWriteTokens: 100_000 }
    expect(usdOf('claude-sonnet-5-6', counts, 'anthropic_messages')).toBeCloseTo(2 + 0.4 * 0.1 + 0.1 * 2.5, 10)
  })

  it('does not charge reasoning again when the format counts it inside output', () => {
    expect(usdOf('gpt-6.2-sol', { ...none, outputTokens: MILLION, reasoningTokens: MILLION }, 'openai_responses')).toBeCloseTo(10, 10)
  })

  it('returns null for an unknown model, or none', () => {
    expect(estimateCost('claude-opus-9', input, 'anthropic_messages')).toBeNull()
    expect(estimateCost(null, input, 'anthropic_messages')).toBeNull()
  })

  it('returns null when no category is reported', () => {
    expect(estimateCost('claude-sonnet-5-6', none, 'anthropic_messages')).toBeNull()
  })

  it('returns null when a reported non-zero category has no rate', () => {
    // The page shows "-" for gpt-5.5 cache writes.
    expect(estimateCost('gpt-5.5', { ...input, cacheWriteTokens: 5 }, 'openai_responses')).toBeNull()
  })

  it.each([
    ['cached input', { ...none, inputTokens: 1, cachedInputTokens: 2 }],
    ['cached input and cache writes together', { ...none, inputTokens: 3, cachedInputTokens: 2, cacheWriteTokens: 2 }]
  ])('returns null when %s exceed the input they are part of', (_, counts) => {
    expect(estimateCost('gpt-6.2-sol', counts, 'openai_responses')).toBeNull()
  })

  it('prices a reported zero count without needing its rate', () => {
    expect(usdOf('gpt-5.5', { ...input, cacheWriteTokens: 0 }, 'openai_responses')).toBeCloseTo(5, 10)
  })

  it('prices cached input alone when the input count is not reported', () => {
    expect(usdOf('gpt-6.2-sol', { ...none, cachedInputTokens: MILLION }, 'openai_responses')).toBeCloseTo(0.1, 10)
  })
})

describe('matching a model id to its row', () => {
  it.each([
    ['claude-opus-5-20270101', 5],
    ['claude-opus-5-2027-01-01', 5],
    ['claude-opus-5@20270101', 5],
    ['claude-opus-5@2027-01-01', 5],
    ['claude-opus-5[1m]', 5],
    ['claude-opus-5-20270101[1m]', 5],
    ['claude-opus-5-6[1m]', 4],
    ['claude-opus-4-20250514', 15],
    ['claude-opus-4-1-20250805', 15],
    ['claude-opus-4-5-20251101', 5]
  ])('prices %s at $%d per million input', (model, rate) => {
    expect(usdOf(model, input, 'anthropic_messages')).toBe(rate)
  })

  it('prices gpt-5.4-mini from its own row, not from gpt-5.4', () => {
    expect(usdOf('gpt-5.4', input, 'codex')).toBe(2.5)
    expect(usdOf('gpt-5.4-mini', input, 'codex')).toBe(0.75)
  })

  it.each([
    'claude-opus-5-9',
    'claude-opus-5-latest',
    'claude-opus-5-2027010',
    'claude-opus-5[1m]-20270101',
    'claude-opus-5[]',
    'my-claude-opus-5',
    'gpt-5.4-micro',
    'gpt-6.2',
    'gpt-6.2-solar',
    'gpt-6.2-sol-fast',
    'gpt-6'
  ])('leaves %s unpriced', (model) => {
    expect(estimateCost(model, input, 'anthropic_messages')).toBeNull()
  })
})
