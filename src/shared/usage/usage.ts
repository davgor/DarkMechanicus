import { z } from 'zod'
import type { UsageBreakdown } from '../../core/space/hostUsage'
import { USAGE_BILLINGS, USAGE_FORMATS } from '../domain/hostUsage'

const USAGE_HOSTS = ['claude', 'codex', 'omp', 'cursor', 'autonomous', 'custom'] as const

const tokenCount = z.number().int().nonnegative().safe().nullable()

/** A UTC time in the one form `toISOString` writes, so that times compare as text in their true order. */
const instant = z.iso.datetime().transform((at) => new Date(at).toISOString())

const usageFolder = z.string().min(1).nullable()

export const usageRecordInputSchema = z.object({
  at: instant,
  folder: usageFolder,
  chatId: z.string().min(1).nullable(),
  epicId: z.string().min(1).nullable(),
  runId: z.string().min(1).nullable(),
  attemptId: z.string().min(1).nullable(),
  ticketKey: z.string().min(1).nullable(),
  cardId: z.string().min(1).nullable(),
  host: z.enum(USAGE_HOSTS),
  source: z.union([z.enum(['chat_stream', 'terminal_session', 'session_file']), z.string().regex(/^tool:[a-z_]{1,32}$/)]),
  model: z.string().min(1).nullable(),
  /** The host's usage format, so that the estimate knows whether input includes cached input. Never stored. */
  format: z.enum(USAGE_FORMATS).optional(),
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

/** One stored usage row: what was recorded, and when this app recorded it. */
export interface UsageRow extends UsageRecordInput {
  id: number
  recordedAt: string
  /** The price table version a cost was estimated with; null for a host cost or an unpriced row. */
  priceVersion: string | null
}

/** Which rows to read: `at` from `since` on and before `until`; a null folder means rows without one, an absent one all. */
export const usageRowsQuerySchema = z.object({
  since: instant.optional(),
  until: instant.optional(),
  folder: usageFolder.optional()
})

export type UsageRowsQuery = z.infer<typeof usageRowsQuerySchema>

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
  | 'format'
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
    costSource: hostCost === null ? null : 'host',
    format: breakdown.format
  }
}
