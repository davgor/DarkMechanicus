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
      costUsd: null,
      costSource: null
    })
  })

  it('carries the OMP list price as host cost, never as a marginal cost', () => {
    const fields = usageFieldsOf(
      breakdownOf('omp', { input: 10, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 17, cost: { total: 0.12 } })
    )
    expect(fields).toMatchObject({ costUsd: 0.12, costSource: 'host' })
  })
})
