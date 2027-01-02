import { describe, expect, it } from 'vitest'
import type { UsageRecordInput } from './usage'
import { estimateCost } from './prices'

type Counts = Pick<UsageRecordInput, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens' | 'reasoningTokens'>

const none: Counts = { inputTokens: null, cachedInputTokens: null, cacheWriteTokens: null, outputTokens: null, reasoningTokens: null }
const MILLION = 1_000_000

describe('estimateCost', () => {
  it('prices a Sonnet input count at the dated table rate', () => {
    expect(estimateCost('claude-sonnet-5-6', { ...none, inputTokens: MILLION }, 'anthropic_messages')).toBeCloseTo(2, 10)
  })

  it('charges OpenAI cached input once, at the cached rate, taken out of input', () => {
    // gpt-6.2-sol: input $2.00, cached input $0.10 per million.
    const cost = estimateCost('gpt-6.2-sol', { ...none, inputTokens: MILLION, cachedInputTokens: 400_000 }, 'openai_responses')
    expect(cost).toBeCloseTo(0.6 * 2 + 0.4 * 0.1, 10)
  })

  it('charges Anthropic cache reads apart from input, without taking them out of it', () => {
    // claude-sonnet-5-6: input $2.00, cache hit $0.10 per million.
    const cost = estimateCost('claude-sonnet-5-6', { ...none, inputTokens: MILLION, cachedInputTokens: 400_000 }, 'anthropic_messages')
    expect(cost).toBeCloseTo(2 + 0.4 * 0.1, 10)
  })

  it('prices cache writes at the 5-minute rate and output at its own rate', () => {
    // claude-sonnet-5-6: 5-minute cache write $2.50, output $10.00 per million.
    expect(estimateCost('claude-sonnet-5-6', { ...none, cacheWriteTokens: MILLION, outputTokens: MILLION }, 'anthropic_messages')).toBeCloseTo(12.5, 10)
  })

  it('does not charge reasoning again when the format counts it inside output', () => {
    expect(estimateCost('gpt-6.2-sol', { ...none, outputTokens: MILLION, reasoningTokens: MILLION }, 'openai_responses')).toBeCloseTo(10, 10)
  })

  it('prices the GPT-5 Codex row from the Codex table', () => {
    expect(estimateCost('gpt-5.3-codex', { ...none, inputTokens: MILLION }, 'codex')).toBeCloseTo(1.75, 10)
  })

  it('matches dated ids and context-window suffixes to their row', () => {
    const counts = { ...none, inputTokens: MILLION }
    const exact = estimateCost('claude-sonnet-5-6', counts, 'anthropic_messages')
    expect(estimateCost('claude-sonnet-5-6-20270101', counts, 'anthropic_messages')).toBe(exact)
    expect(estimateCost('claude-sonnet-5-6[1m]', counts, 'anthropic_messages')).toBe(exact)
  })

  it('does not match a model that only shares a prefix with a row', () => {
    const counts = { ...none, inputTokens: MILLION }
    expect(estimateCost('gpt-6.2-solar', counts, 'openai_responses')).toBeNull()
    expect(estimateCost('gpt-6.2', counts, 'openai_responses')).toBeNull()
  })

  it('returns null for a model with no dated price, or an unknown model', () => {
    expect(estimateCost('claude-opus-9', { ...none, inputTokens: MILLION }, 'anthropic_messages')).toBeNull()
    expect(estimateCost(null, { ...none, inputTokens: MILLION }, 'anthropic_messages')).toBeNull()
  })

  it('returns null when no category is reported', () => {
    expect(estimateCost('claude-sonnet-5-6', none, 'anthropic_messages')).toBeNull()
  })

  it('returns null when a reported non-zero category has no rate', () => {
    // OpenAI has no cache-write rate; a reported write count must not be priced as zero.
    expect(estimateCost('gpt-6.2-sol', { ...none, inputTokens: MILLION, cacheWriteTokens: 5 }, 'openai_responses')).toBeNull()
  })

  it('returns null when cached input exceeds the input it is taken from', () => {
    expect(estimateCost('gpt-6.2-sol', { ...none, inputTokens: 1, cachedInputTokens: 2 }, 'openai_responses')).toBeNull()
  })
})

describe('estimateCost with partly reported counts', () => {
  it('prices a reported zero count without needing its rate', () => {
    // gpt-6.2-sol has no cache-write rate, but a zero write count is nothing to price.
    expect(estimateCost('gpt-6.2-sol', { ...none, inputTokens: MILLION, cacheWriteTokens: 0 }, 'openai_responses')).toBeCloseTo(2, 10)
  })

  it('prices cached input alone when the input count is not reported', () => {
    expect(estimateCost('gpt-6.2-sol', { ...none, cachedInputTokens: MILLION }, 'openai_responses')).toBeCloseTo(0.1, 10)
  })
})
