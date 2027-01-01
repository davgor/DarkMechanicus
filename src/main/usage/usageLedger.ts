import type { Db } from '../../core/db/database'
import { fail } from '../../core/errors'
import { textProblem } from '../../core/space/ledger'
import { type UsageRecordInput, usageRecordInputSchema } from '../../shared/usage/usage'

type UsageRecordedListener = (row: UsageRecordInput) => void

export interface UsageLedgerOptions {
  db: Db
  now: () => string
  log: { error: (...args: unknown[]) => void }
}

export interface UsageLedger {
  /** Stores one usage row; a row whose (host, dedupeKey) is already stored is kept as it was and not recorded again. */
  record: (input: UsageRecordInput) => { recorded: boolean }
  /** Calls `listener` after each row this ledger stores. Returns the function that removes it. */
  onRecorded: (listener: UsageRecordedListener) => () => void
}

/** Refuses free text that must not be stored: claim or grant tokens, credentials, local paths, or more than one line. */
function screen(input: UsageRecordInput): void {
  const texts = [input.chatId, input.epicId, input.runId, input.attemptId, input.ticketKey, input.cardId, input.model, input.source, input.dedupeKey]
  for (const text of texts) {
    const problem = text === null ? null : textProblem(text)
    if (problem !== null) fail('invalid_input', `A usage field ${problem}.`)
  }
}

/** Inserts one row unless its (host, dedupe_key) is stored already; true when this call inserted it. */
function insertRow(db: Db, input: UsageRecordInput, recordedAt: string): boolean {
  const result = db.run(
    `INSERT INTO usage_events (at, recorded_at, folder, chat_id, epic_id, run_id, attempt_id, ticket_key, card_id, host, source, model,
       input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens,
       cost_usd, cost_source, billing, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    input.dedupeKey
  )
  return result.changes === 1
}

/** The one recorder of the app-wide usage ledger: validates, screens free text, then stores. Folder is a path, not screened. */
export function createUsageLedger(options: UsageLedgerOptions): UsageLedger {
  const { db, now, log } = options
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
      const input = usageRecordInputSchema.parse(raw)
      screen(input)
      const recorded = insertRow(db, input, now())
      if (recorded) notify(input)
      return { recorded }
    },
    onRecorded(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    }
  }
}
