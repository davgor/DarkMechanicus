import { formatDefinition } from '../../core/space/hostUsage'
import type { UsageFormat } from '../domain/hostUsage'
import type { UsageRecordInput } from './usage'

/** One model's list price, in USD per million tokens. A null rate is one the vendor does not publish for it. */
interface ModelPrice {
  /** An exact model id, or the id that a dated or context-window-suffixed id extends. */
  match: string
  input: number
  cachedInput: number | null
  /** The 5-minute cache-write rate: a row keeps one cache-write count, so it is priced at this rate. */
  cacheWrite: number | null
  output: number
}

interface PriceTable {
  /** The day the rates were read from `sources`. A row stores it with its estimate, so an estimate is never repriced. */
  version: string
  sources: readonly string[]
  models: readonly ModelPrice[]
}

/**
 * Dated list prices for estimating the cost of a row its host reported no cost for. An estimate is pay-as-you-go list
 * value, never a bill. Not modeled, so an estimate may be low: Claude Haiku 5.5 above 100,000 prompt tokens, OpenAI
 * above 272,000 input tokens, OpenAI regional processing, and the Batch, Flex, Fast and Ultrafast tiers. Claude Opus
 * 4.1 and Sonnet 4.5 are retired from the direct API, so they are not priced.
 */
export const PRICE_TABLE: PriceTable = {
  version: '2027-01-02',
  sources: ['https://platform.claude.com/docs/en/about-claude/pricing', 'https://developers.openai.com/api/docs/pricing'],
  models: [
    { match: 'claude-opus-5-6', input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
    { match: 'claude-opus-5-5', input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
    { match: 'claude-opus-4-8', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-7', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-6', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-opus-4-5', input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
    { match: 'claude-sonnet-5-6', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'claude-sonnet-5-5', input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
    { match: 'claude-sonnet-4-6', input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
    { match: 'claude-haiku-5-5', input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
    { match: 'claude-haiku-4-5', input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 },
    { match: 'claude-fable-5-2', input: 8, cachedInput: 0.2, cacheWrite: 10, output: 40 },
    { match: 'claude-mythos-5-2', input: 8, cachedInput: 0.2, cacheWrite: 10, output: 40 },
    { match: 'gpt-5.3-codex', input: 1.75, cachedInput: 0.175, cacheWrite: null, output: 14 },
    { match: 'gpt-5.6-luna', input: 0.2, cachedInput: 0.02, cacheWrite: null, output: 1.2 },
    { match: 'gpt-5.6-terra', input: 2, cachedInput: 0.2, cacheWrite: null, output: 12 },
    { match: 'gpt-5.6-sol', input: 5, cachedInput: 0.5, cacheWrite: null, output: 30 },
    { match: 'gpt-6-luna', input: 0.1, cachedInput: 0.01, cacheWrite: null, output: 0.5 },
    { match: 'gpt-6-sol', input: 2, cachedInput: 0.2, cacheWrite: null, output: 10 },
    { match: 'gpt-6-astra', input: 10, cachedInput: 1, cacheWrite: null, output: 50 },
    { match: 'gpt-6.1-terra', input: 1, cachedInput: 0.05, cacheWrite: null, output: 5 },
    { match: 'gpt-6.1-sol', input: 2, cachedInput: 0.1, cacheWrite: null, output: 10 },
    { match: 'gpt-6.2-sol', input: 2, cachedInput: 0.1, cacheWrite: null, output: 10 },
    { match: 'gpt-6.2-astra', input: 8, cachedInput: 0.4, cacheWrite: null, output: 40 },
    { match: 'gpt-6.3-astra', input: 8, cachedInput: 0.4, cacheWrite: null, output: 40 }
  ]
}

/** The counts an estimate is made from. Reasoning is not priced: for every format it is counted inside output. */
type Counts = Pick<UsageRecordInput, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens' | 'reasoningTokens'>

const MILLION = 1_000_000
/** What may follow a model id that a row's id extends: a dated suffix, a version, a context-window tag. */
const BOUNDARY = /^[-.@[]/

/** The row whose id `model` is, or extends at a boundary. The rows do not nest, so at most one matches. */
function priceOf(model: string): ModelPrice | null {
  const row = PRICE_TABLE.models.find(({ match }) => model.startsWith(match) && (model.length === match.length || BOUNDARY.test(model.slice(match.length))))
  return row ?? null
}

/**
 * The estimated USD cost of one usage row, or null when it cannot be priced: no dated price for its model, no reported
 * count, or a reported non-zero count the model has no rate for. Cached input is charged once, at its rate, and taken
 * out of input only where the format counts it inside input.
 */
export function estimateCost(model: string | null, counts: Counts, format: UsageFormat): number | null {
  if (model === null) return null
  const price = priceOf(model)
  if (price === null) return null
  const { inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens } = counts
  const cachedWithin = formatDefinition(format).includesCachedInput && inputTokens !== null && cachedInputTokens !== null
  const uncachedInput = cachedWithin ? inputTokens - cachedInputTokens : inputTokens
  if (uncachedInput !== null && uncachedInput < 0) return null
  return sumCharges([
    [uncachedInput, price.input],
    [cachedInputTokens, price.cachedInput],
    [cacheWriteTokens, price.cacheWrite],
    [outputTokens, price.output]
  ])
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
