import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import { breakdownOf } from '../../core/space/hostUsage'
import { PRICE_TABLE } from '../../shared/usage/prices'
import { type UsageRecordInput, usageFieldsOf } from '../../shared/usage/usage'
import { thrownBy } from '../../test/thrownBy'
import { openAppDatabase } from '../desktop/appDatabase'
import { createUsageLedger } from './usageLedger'

const dirs: string[] = []
const dbs: Db[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const NOW = '2027-01-02T03:04:05.678Z'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dm-usage-'))
  dirs.push(dir)
  const db = openAppDatabase(dir)
  dbs.push(db)
  const logged: unknown[][] = []
  const log = { error: (...args: unknown[]) => void logged.push(args) }
  return { db, log, logged, ledger: createUsageLedger({ db, log, now: () => NOW }) }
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
/** Shaped like a provider key, and built here so that no secret scanner takes this file for a leak. */
const PROVIDER_KEY = ['sk', 'x'.repeat(24)].join('-')

function storedRows(db: Db): number | undefined {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM usage_events')?.n
}

describe('usage ledger recorder', () => {
  it('stores one row per host and dedupe key and reports the second record as not recorded', () => {
    const { db, ledger } = setup()
    expect(ledger.record(base)).toEqual({ recorded: true })
    expect(ledger.record({ ...base, inputTokens: 999 })).toEqual({ recorded: false })
    expect(db.all('SELECT input_tokens FROM usage_events')).toEqual([{ input_tokens: 10 }])
  })

  it('stores a category Anthropic did not report as NULL, and cache reads apart from input', () => {
    const { db, ledger } = setup()
    const usage = { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 }
    ledger.record({ ...base, ...usageFieldsOf(breakdownOf('anthropic_messages', usage)) })
    expect(db.get('SELECT input_tokens, cached_input_tokens, cache_write_tokens, reasoning_tokens, cost_usd FROM usage_events')).toEqual({
      input_tokens: 10,
      cached_input_tokens: 5,
      cache_write_tokens: null,
      reasoning_tokens: null,
      cost_usd: null
    })
  })

  it('keeps a reported zero as 0, apart from an unreported null', () => {
    const { db, ledger } = setup()
    ledger.record({ ...base, cachedInputTokens: 0, costUsd: 0, costSource: 'host' })
    expect(db.get('SELECT cached_input_tokens, cache_write_tokens, cost_usd FROM usage_events')).toEqual({
      cached_input_tokens: 0,
      cache_write_tokens: null,
      cost_usd: 0
    })
    expect(ledger.rows({})).toMatchObject([{ cachedInputTokens: 0, cacheWriteTokens: null, costUsd: 0 }])
  })

  it('stamps recorded_at from its clock, apart from when the usage happened', () => {
    const { db, ledger } = setup()
    ledger.record(base)
    expect(db.get('SELECT at, recorded_at FROM usage_events')).toEqual({ at: base.at, recorded_at: NOW })
  })

  it('stamps recorded_at from the system clock when it is given none', () => {
    const { db, log } = setup()
    const before = new Date().toISOString()
    createUsageLedger({ db, log }).record(base)
    const recordedAt = db.get<{ recorded_at: string }>('SELECT recorded_at FROM usage_events')?.recorded_at ?? ''
    expect(recordedAt >= before && recordedAt <= new Date().toISOString()).toBe(true)
  })

  it('stores at in one form, and hands listeners that same form', () => {
    const { db, ledger } = setup()
    const heard: string[] = []
    ledger.onRecorded((row) => void heard.push(row.at))
    ledger.record({ ...base, at: '2027-01-01T00:00:00Z' })
    expect(db.all('SELECT at FROM usage_events')).toEqual([{ at: '2027-01-01T00:00:00.000Z' }])
    expect(heard).toEqual(['2027-01-01T00:00:00.000Z'])
  })
})

describe('usage ledger refusals', () => {
  it.each([
    { what: 'a claim token in a chat id', input: { chatId: CLAIM_TOKEN }, message: 'claim or grant token' },
    { what: 'a claim token in a folder', input: { folder: `/repos/${CLAIM_TOKEN}` }, message: 'claim or grant token' },
    { what: 'a provider key in a model', input: { model: PROVIDER_KEY }, message: 'looks like a credential' },
    { what: 'a provider key in a dedupe key', input: { dedupeKey: `claude:${PROVIDER_KEY}` }, message: 'looks like a credential' },
    { what: 'a dedupe key of 201 characters', input: { dedupeKey: 'k'.repeat(201) }, message: 'at dedupeKey' },
    { what: 'a negative token count', input: { inputTokens: -1 }, message: 'at inputTokens' },
    { what: 'an empty string for a token count', input: { inputTokens: '' as unknown as number }, message: 'at inputTokens' },
    { what: 'an at that is no time', input: { at: 'yesterday' }, message: 'at at' }
  ])('refuses $what with invalid_input and stores nothing', ({ input, message }) => {
    const { db, ledger } = setup()
    const error = thrownBy(() => ledger.record({ ...base, ...input }))
    expect(error).toBeInstanceOf(DomainError)
    expect(error).toMatchObject({ code: 'invalid_input', message: expect.stringContaining(message) as string })
    expect(storedRows(db)).toBe(0)
  })

  it('never repeats the refused secret in its message', () => {
    const { ledger } = setup()
    expect(String(thrownBy(() => ledger.record({ ...base, model: PROVIDER_KEY })))).not.toContain(PROVIDER_KEY)
  })
})

describe('usage ledger rows', () => {
  it('reads back every field of a row, an unreported category as null', () => {
    const { ledger } = setup()
    const full: UsageRecordInput = {
      ...base,
      chatId: 'ch_1',
      epicId: 'ep_1',
      runId: 'rn_1',
      attemptId: 'at_1',
      ticketKey: 'DM-1',
      cardId: 'kc_1',
      source: 'tool:web_search',
      totalTokens: 21,
      costUsd: 0.25,
      costSource: 'host'
    }
    ledger.record(full)
    expect(ledger.rows({})).toEqual([{ ...full, id: 1, recordedAt: NOW, priceVersion: null }])
    expect(ledger.rows({})).toMatchObject([{ cacheWriteTokens: null, reasoningTokens: null }])
  })
})

/** Four rows, recorded out of order: two at one instant, one of them without a folder. */
function filled() {
  const { ledger } = setup()
  ledger.record({ ...base, dedupeKey: 'noon', at: '2027-01-01T12:00:00Z' })
  ledger.record({ ...base, dedupeKey: 'night', at: '2027-01-02T00:00:00.000Z' })
  ledger.record({ ...base, dedupeKey: 'morning', at: '2027-01-01T06:00:00.000Z', folder: '/repos/other' })
  ledger.record({ ...base, dedupeKey: 'noon, no folder', at: '2027-01-01T12:00:00.000Z', folder: null })
  return (query: Parameters<typeof ledger.rows>[0]) => ledger.rows(query).map((row) => row.dedupeKey)
}

describe('usage ledger rows query', () => {
  it('orders by at, then by the order of recording', () => {
    expect(filled()({})).toEqual(['morning', 'noon', 'noon, no folder', 'night'])
  })

  it('takes rows from since on and before until', () => {
    const keys = filled()
    expect(keys({ since: '2027-01-01T12:00:00.000Z' })).toEqual(['noon', 'noon, no folder', 'night'])
    expect(keys({ until: '2027-01-01T12:00:00.000Z' })).toEqual(['morning'])
    expect(keys({ since: '2027-01-01T06:00:00.000Z', until: '2027-01-02T00:00:00.000Z' })).toEqual(['morning', 'noon', 'noon, no folder'])
  })

  it('reads a bound without milliseconds as the same instant', () => {
    const keys = filled()
    expect(keys({ since: '2027-01-02T00:00:00Z' })).toEqual(['night'])
    expect(keys({ until: '2027-01-01T06:00:00Z' })).toEqual([])
  })

  it('takes one folder, only the rows without a folder for null, and all when folder is absent', () => {
    const keys = filled()
    expect(keys({ folder: '/repos/dm' })).toEqual(['noon', 'night'])
    expect(keys({ folder: null })).toEqual(['noon, no folder'])
    expect(keys({ folder: '/repos/dm', until: '2027-01-02T00:00:00.000Z' })).toEqual(['noon'])
    expect(keys({ folder: undefined })).toHaveLength(4)
  })

  it('refuses a bound that is no time with invalid_input', () => {
    expect(thrownBy(() => filled()({ since: 'yesterday' }))).toMatchObject({ name: 'DomainError', code: 'invalid_input' })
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
    expect(storedRows(db)).toBe(1)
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

describe('usage ledger cost', () => {
  it('keeps a host-reported cost as host and never prices it again', () => {
    const { db, ledger } = setup()
    const omp = usageFieldsOf(breakdownOf('omp', { input: 10, output: 7, totalTokens: 17, cost: { total: 0.0123 } }))
    ledger.record({ ...base, host: 'omp', dedupeKey: 'omp:1', model: 'claude-sonnet-5-6', format: 'omp', ...omp })
    expect(db.get('SELECT cost_usd, cost_source, price_version FROM usage_events')).toEqual({
      cost_usd: 0.0123,
      cost_source: 'host',
      price_version: null
    })
  })

  it('estimates a row the host priced not at all from the dated table and stamps its version', () => {
    const { db, ledger } = setup()
    const usage = { input_tokens: 1_000_000, output_tokens: 0 }
    ledger.record({ ...base, ...usageFieldsOf(breakdownOf('anthropic_messages', usage)), model: 'claude-sonnet-5-6', format: 'anthropic_messages' })
    expect(db.get('SELECT cost_usd, cost_source, price_version FROM usage_events')).toEqual({
      cost_usd: 2,
      cost_source: 'price_table',
      price_version: PRICE_TABLE.version
    })
  })

  it('hands listeners the estimated cost and its source', () => {
    const { ledger } = setup()
    const heard: Pick<UsageRecordInput, 'costUsd' | 'costSource'>[] = []
    ledger.onRecorded(({ costUsd, costSource }) => void heard.push({ costUsd, costSource }))
    const usage = { input_tokens: 1_000_000, output_tokens: 0 }
    ledger.record({ ...base, ...usageFieldsOf(breakdownOf('anthropic_messages', usage)), model: 'claude-sonnet-5-6' })
    expect(heard).toEqual([{ costUsd: 2, costSource: 'price_table' }])
  })

  it('leaves a row unpriced, with no cost and no version, when its model has no price', () => {
    const { db, ledger } = setup()
    const usage = { input_tokens: 1_000_000, output_tokens: 0 }
    ledger.record({ ...base, ...usageFieldsOf(breakdownOf('anthropic_messages', usage)), model: 'claude-opus-9', format: 'anthropic_messages' })
    expect(db.get('SELECT cost_usd, cost_source, price_version FROM usage_events')).toEqual({
      cost_usd: null,
      cost_source: null,
      price_version: null
    })
  })

  it('does not store the format of a record', () => {
    const { db, ledger } = setup()
    ledger.record({ ...base, format: 'openai_responses' })
    expect(db.all('SELECT * FROM usage_events')).not.toContainEqual(expect.objectContaining({ format: 'openai_responses' }))
    expect(ledger.rows({})[0]).not.toHaveProperty('format')
  })
})

describe('usage ledger groups', () => {
  it('adds up the rows of a query by folder, epic, host, model and price source, keeping unreported sums null', () => {
    const { ledger } = setup()
    ledger.record(base)
    ledger.record({ ...base, dedupeKey: 'claude:s1:m2', cachedInputTokens: null, costUsd: 0.5, costSource: 'host' })
    ledger.record({ ...base, dedupeKey: 'claude:s1:m3', outputTokens: null })
    ledger.record({ ...base, dedupeKey: 'claude:s1:late', at: '2027-01-02T00:00:00.000Z' })
    ledger.record({ ...base, dedupeKey: 'claude:s1:other', folder: '/repos/other' })
    const groups = ledger.groups({ since: '2027-01-01T00:00:00.000Z', until: '2027-01-02T00:00:00.000Z', folder: '/repos/dm' })
    const unreported = { cacheWrite: null, cacheWriteReported: 0, reasoning: null, reasoningReported: 0, total: null, totalReported: 0 }
    const group = { folder: '/repos/dm', epicId: null, host: 'claude', model: 'claude-opus', ...unreported }
    expect(groups).toHaveLength(2)
    expect(groups).toContainEqual({
      ...group, costSource: null, costUsd: null, records: 2, pricedRecords: 0,
      input: 20, inputReported: 2, cachedInput: 8, cachedInputReported: 2, output: 7, outputReported: 1
    })
    expect(groups).toContainEqual({
      ...group, costSource: 'host', costUsd: 0.5, records: 1, pricedRecords: 1,
      input: 10, inputReported: 1, cachedInput: null, cachedInputReported: 0, output: 7, outputReported: 1
    })
  })
})
