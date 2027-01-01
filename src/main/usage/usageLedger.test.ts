import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import { openAppDatabase } from '../desktop/appDatabase'
import { createUsageLedger, type UsageLedgerOptions } from './usageLedger'
import type { UsageRecordInput } from '../../shared/usage/usage'

const dirs: string[] = []
const dbs: Db[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(overrides: Partial<UsageLedgerOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dm-usage-'))
  dirs.push(dir)
  const db = openAppDatabase(dir)
  dbs.push(db)
  const logged: unknown[][] = []
  const ledger = createUsageLedger({
    db,
    now: () => '2027-01-01T00:00:01.000Z',
    log: { error: (...args: unknown[]) => void logged.push(args) },
    ...overrides
  })
  return { db, ledger, logged }
}

const base: UsageRecordInput = {
  at: '2027-01-01T00:00:00.000Z',
  folder: '/repos/dm',
  chatId: null,
  epicId: null,
  runId: null,
  attemptId: null,
  ticketKey: null,
  cardId: null,
  host: 'claude',
  source: 'chat_stream',
  model: 'claude-opus',
  inputTokens: 10,
  cachedInputTokens: 4,
  cacheWriteTokens: null,
  outputTokens: 7,
  reasoningTokens: null,
  totalTokens: null,
  costUsd: null,
  costSource: null,
  billing: 'subscription',
  dedupeKey: 'claude:s1:m1'
}

const CLAIM_TOKEN = `at_01mb9rz9y2jgy3q611rawgyp2h.${'a'.repeat(32)}`

describe('usage ledger recorder', () => {
  it('stores one row per host and dedupe key and reports the second record as not recorded', () => {
    const { db, ledger } = setup()
    expect(ledger.record(base)).toEqual({ recorded: true })
    expect(ledger.record({ ...base, inputTokens: 999 })).toEqual({ recorded: false })
    const rows = db.all<{ input_tokens: number }>('SELECT input_tokens FROM usage_events')
    expect(rows).toEqual([{ input_tokens: 10 }])
  })

  it('stores a category the host did not report as NULL, never as 0', () => {
    const { db, ledger } = setup()
    ledger.record(base)
    const row = db.get<{ cache_write_tokens: number | null; reasoning_tokens: number | null }>(
      'SELECT cache_write_tokens, reasoning_tokens FROM usage_events'
    )
    expect(row).toEqual({ cache_write_tokens: null, reasoning_tokens: null })
  })

  it('refuses a claim token in a chat id before anything is stored', () => {
    const { db, ledger } = setup()
    const error = refusal(() => ledger.record({ ...base, chatId: CLAIM_TOKEN }))
    expect(error.code).toBe('invalid_input')
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM usage_events')?.n).toBe(0)
  })

  it('refuses credential-shaped text in a model before anything is stored', () => {
    const { db, ledger } = setup()
    refusal(() => ledger.record({ ...base, model: `model ${CLAIM_TOKEN}` }))
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM usage_events')?.n).toBe(0)
  })

})

describe('usage ledger listeners', () => {
  it('notifies each listener once per real insert and never for a duplicate', () => {
    const { ledger } = setup()
    const seen: string[] = []
    ledger.onRecorded((row) => void seen.push(row.dedupeKey))
    ledger.record(base)
    ledger.record(base)
    expect(seen).toEqual(['claude:s1:m1'])
  })

  it('isolates a throwing listener: the row is kept, it is logged, and other listeners still run', () => {
    const { db, ledger, logged } = setup()
    let reached = false
    ledger.onRecorded(() => {
      throw new Error('listener broke')
    })
    ledger.onRecorded(() => void (reached = true))
    expect(ledger.record(base)).toEqual({ recorded: true })
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM usage_events')?.n).toBe(1)
    expect(reached).toBe(true)
    expect(logged).toHaveLength(1)
  })

  it('stops calling a listener once its unsubscribe function has run', () => {
    const { ledger } = setup()
    const seen: string[] = []
    const stop = ledger.onRecorded((row) => void seen.push(row.dedupeKey))
    stop()
    ledger.record(base)
    expect(seen).toEqual([])
  })
})

function refusal(action: () => unknown): DomainError {
  try {
    action()
  } catch (error) {
    if (error instanceof DomainError) return error
    throw error
  }
  throw new Error('expected a refusal')
}
