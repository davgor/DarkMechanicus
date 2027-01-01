import { z } from 'zod'
import type { UsageBreakdown } from '../../core/space/hostUsage'
import { USAGE_BILLINGS } from '../domain/hostUsage'

const USAGE_HOSTS = ['claude', 'codex', 'omp', 'cursor', 'autonomous', 'custom'] as const

const tokenCount = z.number().int().nonnegative().safe().nullable()

export const usageRecordInputSchema = z.object({
  at: z.iso.datetime(),
  folder: z.string().min(1).nullable(),
  chatId: z.string().min(1).nullable(),
  epicId: z.string().min(1).nullable(),
  runId: z.string().min(1).nullable(),
  attemptId: z.string().min(1).nullable(),
  ticketKey: z.string().min(1).nullable(),
  cardId: z.string().min(1).nullable(),
  host: z.enum(USAGE_HOSTS),
  source: z.union([z.enum(['chat_stream', 'terminal_session', 'session_file']), z.string().regex(/^tool:[a-z_]{1,32}$/)]),
  model: z.string().min(1).nullable(),
  inputTokens: tokenCount,
  cachedInputTokens: tokenCount,
  cacheWriteTokens: tokenCount,
  outputTokens: tokenCount,
  reasoningTokens: tokenCount,
  totalTokens: tokenCount,
  costUsd: z.number().nonnegative().finite().nullable(),
  costSource: z.enum(['host', 'price_table']).nullable(),
  billing: z.enum(USAGE_BILLINGS),
  dedupeKey: z.string().min(1).max(200)
})

export type UsageRecordInput = z.infer<typeof usageRecordInputSchema>

/** The token and cost fields of one usage row, taken from a host's parsed usage. */
type UsageFields = Pick<
  UsageRecordInput,
  | 'inputTokens'
  | 'cachedInputTokens'
  | 'cacheWriteTokens'
  | 'outputTokens'
  | 'reasoningTokens'
  | 'totalTokens'
  | 'costUsd'
  | 'costSource'
>

/**
 * A host's usage in the shared row shape. Each category keeps the meaning its provider gives it (`hostUsage`), and a
 * category the host did not report stays null. The OMP list price is the host's cost, not a marginal one.
 */
export function usageFieldsOf(breakdown: UsageBreakdown): UsageFields {
  const hostCost = breakdown.listPriceUsd
  return {
    inputTokens: breakdown.input,
    cachedInputTokens: breakdown.cachedInput,
    cacheWriteTokens: breakdown.cacheWrite,
    outputTokens: breakdown.output,
    reasoningTokens: breakdown.reasoning,
    totalTokens: breakdown.total,
    costUsd: hostCost,
    costSource: hostCost === null ? null : 'host'
  }
}
