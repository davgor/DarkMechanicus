import { describe, expect, it } from 'vitest'
import { breakdownOf } from '../../core/space/hostUsage'
import { usageFieldsOf } from './usage'

describe('usageFieldsOf', () => {
  it('keeps Anthropic cache reads and writes apart from input and leaves reasoning null', () => {
    const fields = usageFieldsOf(
      breakdownOf('anthropic_messages', {
        input_tokens: 10,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 3,
        output_tokens: 7
      })
    )
    expect(fields).toMatchObject({
      inputTokens: 10,
      cachedInputTokens: 5,
      cacheWriteTokens: 3,
      outputTokens: 7,
      reasoningTokens: null,
      totalTokens: 25,
      costUsd: null,
      costSource: null
    })
  })

  it('carries the OMP list price as host cost and keeps a reported zero apart from an unreported category', () => {
    const fields = usageFieldsOf(
      breakdownOf('omp', { input: 10, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 17, cost: { total: 0.12 } })
    )
    expect(fields).toEqual({
      inputTokens: 10,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 7,
      reasoningTokens: null,
      totalTokens: 17,
      costUsd: 0.12,
      costSource: 'host',
      format: 'omp'
    })
  })
})

describe('usageFieldsOf a provider that counts cached input inside input', () => {
  it('keeps the Codex input as reported, with its cached part inside it, and the Codex total', () => {
    const fields = usageFieldsOf(
      breakdownOf('codex', { input_tokens: 10, cached_input_tokens: 4, output_tokens: 7, reasoning_output_tokens: 2, total_tokens: 17 })
    )
    expect(fields).toEqual({
      inputTokens: 10,
      cachedInputTokens: 4,
      cacheWriteTokens: null,
      outputTokens: 7,
      reasoningTokens: 2,
      totalTokens: 17,
      costUsd: null,
      costSource: null,
      format: 'codex'
    })
  })
})
