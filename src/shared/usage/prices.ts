import { formatDefinition } from '../../core/space/hostUsage'
import type { UsageFormat } from '../domain/hostUsage'
import type { UsageRecordInput } from './usage'

/** One model's list price, in USD per million tokens. A null rate is one the vendor's page shows as "-". */
interface ModelPrice {
  /** The model id. A row's id may add a date and a bracketed tag to it, and nothing else. */
  match: string
  input: number
  cachedInput: number | null
  /**
   * What a cache write costs depends on the cache's lifetime, and a row keeps one cache-write count, so each vendor's
   * default lifetime is used: Anthropic's 5-minute rate and OpenAI's 30-minute rate.
   */
  cacheWrite: number | null
  output: number
}

interface PriceTable {
  /** The UTC day the rates were read from `sources`. A row stores it with its estimate, so an estimate is never repriced. */
  version: string
  sources: readonly string[]
  models: readonly ModelPrice[]
}

/**
 * Dated list prices for estimating the cost of a row its host reported no cost for. An estimate is pay-as-you-go list
 * value, never a bill. Not modeled, so an estimate may be off: the higher rates for Claude Haiku 5.5 above 100,000
 * prompt tokens and for OpenAI above 272,000 input tokens, cache writes with a longer lifetime (Anthropic 1 hour,
 * OpenAI 12 hours), regional processing and data residency, and the Batch, Flex, Fast and Ultrafast tiers.
 */
export const PRICE_TABLE: PriceTable = {
  version: '2027-01-02',
  sources: ['https://platform.claude.com/docs/en/about-claude/pricing', 'https://developers.openai.com/api/docs/pricing'],
  models: [
    { match: 'claude-fable-5-2', input: 8, cachedInput: 0.2, cacheWrite: 10, output: 40 },
    { match: 'claude-mythos-5-2', input: 8, cachedInput: 0.2, cacheWrite: 10, output: 40 },
    { match: 'claude-fable-5-1', input: 10, cachedInput: 0.25, cacheWrite: 12.5, output: 50 },
    { match: 'claude-mythos-5-1', input: 10, cachedInput: 0.25, cacheWrite: 12.5, output: 50 },
    { match: 'claude-fable-5', input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 },
    { match: 'claude-mythos-5', input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 },
    { match: 'claude-opus-5-6', input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
    { match: 'claude-opus-5-5', input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
    { match: 'claude-opus-5', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-8', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-7', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-6', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-5', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-1', input: 15, cachedInput: 1.5, cacheWrite: 18.75, output: 75 },
    { match: 'claude-opus-4', input: 15, cachedInput: 1.5, cacheWrite: 18.75, output: 75 },
    { match: 'claude-sonnet-5-6', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'claude-sonnet-5-5', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'claude-sonnet-5', input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 },
    { match: 'claude-sonnet-4-6', input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
    { match: 'claude-sonnet-4-5', input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
    { match: 'claude-sonnet-4', input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
    { match: 'claude-haiku-5-5', input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
    { match: 'claude-haiku-4-5', input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 },
    { match: 'gpt-6.3-astra', input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
    { match: 'gpt-6.2-astra', input: 8, cachedInput: 0.4, cacheWrite: 10, output: 40 },
    { match: 'gpt-6.2-sol', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'gpt-6.1-sol', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'gpt-6.1-terra', input: 1, cachedInput: 0.05, cacheWrite: 1.25, output: 5 },
    { match: 'gpt-6-astra', input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50 },
    { match: 'gpt-6-sol', input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10 },
    { match: 'gpt-6-luna', input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
    { match: 'gpt-5.6-sol', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
    { match: 'gpt-5.6-terra', input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12 },
    { match: 'gpt-5.6-luna', input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 },
    { match: 'gpt-5.5', input: 5, cachedInput: 0.5, cacheWrite: null, output: 30 },
    { match: 'gpt-5.5-pro', input: 30, cachedInput: null, cacheWrite: null, output: 180 },
    { match: 'gpt-5.4', input: 2.5, cachedInput: 0.25, cacheWrite: null, output: 15 },
    { match: 'gpt-5.4-pro', input: 30, cachedInput: null, cacheWrite: null, output: 180 },
    { match: 'gpt-5.4-mini', input: 0.75, cachedInput: 0.075, cacheWrite: null, output: 4.5 },
    { match: 'gpt-5.4-nano', input: 0.2, cachedInput: 0.02, cacheWrite: null, output: 1.25 },
    { match: 'gpt-5.3-codex', input: 1.75, cachedInput: 0.175, cacheWrite: null, output: 14 },
    { match: 'gpt-5.2', input: 1.75, cachedInput: 0.175, cacheWrite: null, output: 14 },
    { match: 'gpt-5.2-pro', input: 21, cachedInput: null, cacheWrite: null, output: 168 },
    { match: 'gpt-5.1', input: 1.25, cachedInput: 0.125, cacheWrite: null, output: 10 }
  ]
}

/** The counts an estimate is made from. Reasoning is not priced: both vendors in the table count it inside output. */
type Counts = Pick<UsageRecordInput, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens' | 'reasoningTokens'>

interface CostEstimate {
  usd: number
  costSource: 'price_table'
}

const MILLION = 1_000_000
/** All that may follow a row's id in a model id: a date (`-20270101`, `@2027-01-01`), then a bracketed tag (`[1m]`). */
const ID_SUFFIX = /^(?:[-@](?:\d{8}|\d{4}-\d{2}-\d{2}))?(?:\[[^[\]]+\])?$/

/** The row for `model`. No row's id is another's plus a date or a tag, so at most one matches. */
function priceOf(model: string): ModelPrice | undefined {
  return PRICE_TABLE.models.find(({ match }) => model.startsWith(match) && ID_SUFFIX.test(model.slice(match.length)))
}

/**
 * The input tokens charged at the input rate. OpenAI's input count includes cached and cache-write tokens, each billed
 * at its own rate instead, so both are taken out. `includesCachedInput` decides for both: the formats that count cached
 * input inside input are the ones whose vendor counts cache writes there too, and Anthropic's and OMP's keep both apart.
 */
function plainInputOf(counts: Counts, format: UsageFormat): number | null {
  if (counts.inputTokens === null || !formatDefinition(format).includesCachedInput) return counts.inputTokens
  return counts.inputTokens - (counts.cachedInputTokens ?? 0) - (counts.cacheWriteTokens ?? 0)
}

/**
 * The estimated cost of one usage row, or null when it cannot be priced: no dated price for its model, no reported
 * count, a reported non-zero count the model has no rate for, or parts of input that add up to more than input.
 */
export function estimateCost(model: string | null, counts: Counts, format: UsageFormat): CostEstimate | null {
  const price = model === null ? undefined : priceOf(model)
  if (price === undefined) return null
  const plainInput = plainInputOf(counts, format)
  if (plainInput !== null && plainInput < 0) return null
  const usd = sumCharges([
    [plainInput, price.input],
    [counts.cachedInputTokens, price.cachedInput],
    [counts.cacheWriteTokens, price.cacheWrite],
    [counts.outputTokens, price.output]
  ])
  return usd === null ? null : { usd, costSource: 'price_table' }
}

/** The cost of the reported counts at their rates; null when a reported non-zero count has no rate, or none is reported. */
function sumCharges(charges: [count: number | null, rate: number | null][]): number | null {
  let total = 0
  let reported = false
  for (const [count, rate] of charges) {
    if (count === null) continue
    reported = true
    if (count === 0) continue
    if (rate === null) return null
    total += (count * rate) / MILLION
  }
  return reported ? total : null
}
