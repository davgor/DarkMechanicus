import type { Db, SqlValue } from '../../core/db/database'
import { fail } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import { textProblem } from '../../core/space/ledger'
import { holdsSecretText } from '../../core/storedSecrets'
import type { UsageTokenCategory } from '../../shared/desktop/usage'
import { estimateCost, PRICE_TABLE } from '../../shared/usage/prices'
import { type UsageRecordInput, usageRecordInputSchema, type UsageRow, type UsageRowsQuery, usageRowsQuerySchema } from '../../shared/usage/usage'

type UsageRecordedListener = (row: UsageRecordInput) => void

interface UsageLedgerOptions {
  db: Db
  log: { error: (...args: unknown[]) => void }
  /** The time a row is recorded, as `toISOString` writes it. Default: the system clock. */
  now?: () => string
}

/** The rows of one folder, epic, host, model and price source, added up. A sum no row reported is null, not 0. */
export interface UsageGroup
  extends Pick<UsageRow, 'folder' | 'epicId' | 'host' | 'model' | 'costSource' | 'costUsd'>,
    Record<UsageTokenCategory, number | null>,
    Record<`${UsageTokenCategory}Reported`, number> {
  records: number
  pricedRecords: number
}

export interface UsageLedger {
  /** Stores one usage row; a row whose (host, dedupeKey) is already stored is kept as it was and not recorded again. */
  record: (input: UsageRecordInput) => { recorded: boolean }
  /** Calls `listener` after each row this ledger stores. Returns the function that removes it. */
  onRecorded: (listener: UsageRecordedListener) => () => void
  /** The stored rows the query takes, ordered by `at`, then by recording. */
  rows: (query: UsageRowsQuery) => UsageRow[]
  /** The same rows added up in SQL, for a summary: reading each of 30,000 rows would hold the main thread too long. */
  groups: (query: UsageRowsQuery) => UsageGroup[]
}

/**
 * Refuses free text that must not be stored: claim or grant tokens, credentials, local paths, or more than one line.
 * The folder is a local path by definition, so it is screened for tokens only.
 */
function screen(input: UsageRecordInput): void {
  const texts = [input.chatId, input.epicId, input.runId, input.attemptId, input.ticketKey, input.cardId, input.model, input.source, input.dedupeKey]
  for (const text of texts) {
    const problem = text === null ? null : textProblem(text)
    if (problem !== null) fail('invalid_input', `A usage field ${problem}.`)
  }
  if (input.folder !== null && holdsSecretText(input.folder)) fail('invalid_input', 'The usage folder holds a claim or grant token.')
}

/** Inserts one row unless its (host, dedupe_key) is stored already; true when this call inserted it. */
function insertRow(db: Db, input: UsageRecordInput, recordedAt: string, priceVersion: string | null): boolean {
  const result = db.run(
    `INSERT INTO usage_events (at, recorded_at, folder, chat_id, epic_id, run_id, attempt_id, ticket_key, card_id, host, source, model,
       input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens,
       cost_usd, cost_source, billing, dedupe_key, price_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (host, dedupe_key) DO NOTHING`,
    input.at,
    recordedAt,
    input.folder,
    input.chatId,
    input.epicId,
    input.runId,
    input.attemptId,
    input.ticketKey,
    input.cardId,
    input.host,
    input.source,
    input.model,
    input.inputTokens,
    input.cachedInputTokens,
    input.cacheWriteTokens,
    input.outputTokens,
    input.reasoningTokens,
    input.totalTokens,
    input.costUsd,
    input.costSource,
    input.billing,
    input.dedupeKey,
    priceVersion
  )
  return result.changes === 1
}

/** The WHERE clause of a query and its parameters. */
function filterOf(query: UsageRowsQuery): { where: string; params: SqlValue[] } {
  const conditions: string[] = []
  const params: SqlValue[] = []
  const where = (condition: string, value: SqlValue | undefined): void => {
    if (value === undefined) return
    conditions.push(condition)
    params.push(value)
  }
  where('at >= ?', query.since)
  where('at < ?', query.until)
  where('folder IS ?', query.folder)
  return { where: conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`, params }
}

function selectRows(db: Db, query: UsageRowsQuery): UsageRow[] {
  const { where, params } = filterOf(query)
  return db.all<UsageRow>(
    `SELECT id, at, recorded_at AS recordedAt, folder, chat_id AS chatId, epic_id AS epicId, run_id AS runId, attempt_id AS attemptId,
       ticket_key AS ticketKey, card_id AS cardId, host, source, model, input_tokens AS inputTokens,
       cached_input_tokens AS cachedInputTokens, cache_write_tokens AS cacheWriteTokens, output_tokens AS outputTokens,
       reasoning_tokens AS reasoningTokens, total_tokens AS totalTokens, cost_usd AS costUsd, cost_source AS costSource,
       billing, dedupe_key AS dedupeKey, price_version AS priceVersion
     FROM usage_events ${where}
     ORDER BY at, id`,
    ...params
  )
}

const TOKEN_COLUMNS: Readonly<Record<UsageTokenCategory, string>> = {
  input: 'input_tokens',
  cachedInput: 'cached_input_tokens',
  cacheWrite: 'cache_write_tokens',
  output: 'output_tokens',
  reasoning: 'reasoning_tokens',
  total: 'total_tokens'
}
const TOKEN_SUMS = Object.entries(TOKEN_COLUMNS).map(([category, column]) => `SUM(${column}) AS ${category}, COUNT(${column}) AS ${category}Reported`).join(', ')

function selectGroups(db: Db, query: UsageRowsQuery): UsageGroup[] {
  const { where, params } = filterOf(query)
  return db.all<UsageGroup>(
    `SELECT folder, epic_id AS epicId, host, model, cost_source AS costSource, COUNT(*) AS records, ${TOKEN_SUMS},
       SUM(cost_usd) AS costUsd, COUNT(cost_usd) AS pricedRecords
     FROM usage_events ${where}
     GROUP BY folder, epic_id, host, model, cost_source`,
    ...params
  )
}

/** The one recorder of the app-wide usage ledger: validates, screens free text, then stores. */
export function createUsageLedger(options: UsageLedgerOptions): UsageLedger {
  const { db, log, now = () => new Date().toISOString() } = options
  const listeners = new Set<UsageRecordedListener>()

  function notify(row: UsageRecordInput): void {
    for (const listener of listeners) {
      try {
        listener(row)
      } catch (error) {
        log.error('Usage listener failed:', error)
      }
    }
  }

  return {
    record(raw) {
      const input = parseInput(usageRecordInputSchema, raw, 'usage record')
      screen(input)
      const estimate = input.costUsd === null && input.format !== undefined ? estimateCost(input.model, input, input.format) : null
      const row = estimate === null ? input : { ...input, costUsd: estimate.usd, costSource: estimate.costSource }
      const recorded = insertRow(db, row, now(), estimate === null ? null : PRICE_TABLE.version)
      if (recorded) notify(row)
      return { recorded }
    },
    onRecorded(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    rows(query) {
      return selectRows(db, parseInput(usageRowsQuerySchema, query, 'usage query'))
    },
    groups(query) {
      return selectGroups(db, parseInput(usageRowsQuerySchema, query, 'usage query'))
    }
  }
}
