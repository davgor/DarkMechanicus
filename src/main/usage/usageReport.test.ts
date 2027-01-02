import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import { USAGE_TOKEN_CATEGORIES, type UsageAmount, type UsageSummary } from '../../shared/desktop/usage'
import type { UsageRecordInput, UsageRow } from '../../shared/usage/usage'
import { openAppDatabase } from '../desktop/appDatabase'
import { createUsageLedger } from './usageLedger'
import { createUsageReport, type UsageReportDeps } from './usageReport'

const ZONE = 'America/Los_Angeles'
/** 2027-01-15, 12:00 in Los Angeles (UTC-8). */
const NOON = Date.parse('2027-01-15T20:00:00.000Z')
const DM = '/repos/dm'
const SITE = '/repos/site'

const cleanups: Array<() => void> = []
afterEach(() => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function openDb(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'dm-usage-report-'))
  const db = openAppDatabase(dir)
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return db
}

let rowNumber = 0
function row(fields: Partial<UsageRecordInput>): UsageRecordInput {
  rowNumber++
  return {
    at: '2027-01-15T18:00:00.000Z', folder: DM, chatId: null, epicId: null, runId: null, attemptId: null, ticketKey: null, cardId: null,
    host: 'claude', source: 'chat_stream', model: 'claude-opus',
    inputTokens: 10, cachedInputTokens: null, cacheWriteTokens: null, outputTokens: 5, reasoningTokens: null, totalTokens: null,
    costUsd: null, costSource: null, billing: 'unknown', dedupeKey: `secret-dedupe-${rowNumber}`, ...fields
  }
}

function rig(rows: readonly UsageRecordInput[], deps: Partial<UsageReportDeps> = {}) {
  const ledger = createUsageLedger({ db: openDb(), log: { error: () => {} } })
  for (const item of rows) ledger.record(item)
  const listEpics = vi.fn<UsageReportDeps['listEpics']>(async () => [])
  const report = createUsageReport({
    ledger,
    agents: { list: () => [] },
    folders: { resolve: path => path, list: () => [{ path: DM, name: 'dm' }, { path: SITE, name: 'site' }] },
    listEpics,
    now: () => NOON,
    timeZone: ZONE,
    ...deps
  })
  return { ledger, report, listEpics }
}

/** 90 rows over nine days, two folders and none, two epics (one id in both folders) and none, three models and none. */
function seededRows(): UsageRecordInput[] {
  return Array.from({ length: 90 }, (_, i) => {
    const priced = i % 4 !== 0
    return row({
      at: new Date(NOON - i * 2.4 * 3_600_000).toISOString(),
      folder: [DM, SITE, null][i % 3]!,
      epicId: i % 3 === 2 ? null : [null, 'ep_shared', 'ep_two', 'ep_shared'][i % 4]!,
      ...[{ host: 'claude' as const, model: 'claude-opus' }, { host: 'omp' as const, model: 'claude-opus' }, { host: 'codex' as const, model: 'gpt-5' }, { host: 'omp' as const, model: null }][i % 5 % 4]!,
      inputTokens: i % 7 === 0 ? null : i * 11,
      cachedInputTokens: i % 2 === 0 ? null : 0,
      cacheWriteTokens: i % 9 === 0 ? i : null,
      outputTokens: i + 1,
      reasoningTokens: null,
      totalTokens: i % 5 === 0 ? 1000 + i : null,
      costUsd: priced ? 0.01 * (i + 1) : null,
      costSource: priced ? (i % 3 === 0 ? 'host' as const : 'price_table' as const) : null
    })
  })
}

const reportedSum = (values: readonly (number | null)[]): number | null => {
  const known = values.filter(value => value !== null)
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0)
}

/** What several amounts add up to, field by field; no field of `UsageAmount` is left out. */
function added(amounts: readonly UsageAmount[]): UsageAmount {
  const count = (pick: (amount: UsageAmount) => number): number => amounts.reduce((sum, amount) => sum + pick(amount), 0)
  return {
    tokens: Object.fromEntries(USAGE_TOKEN_CATEGORIES.map(category => [category, {
      value: reportedSum(amounts.map(amount => amount.tokens[category].value)),
      reported: count(amount => amount.tokens[category].reported)
    }])) as UsageAmount['tokens'],
    records: count(amount => amount.records),
    estimateUsd: reportedSum(amounts.map(amount => amount.estimateUsd)),
    pricedRecords: count(amount => amount.pricedRecords),
    priceSources: [...new Set(amounts.flatMap(amount => amount.priceSources))].sort()
  }
}

function expectSame(actual: UsageAmount, expected: UsageAmount): void {
  const { estimateUsd, ...counts } = actual
  const { estimateUsd: expectedUsd, ...expectedCounts } = expected
  expect(counts).toEqual(expectedCounts)
  if (expectedUsd === null) expect(estimateUsd).toBeNull()
  else expect(estimateUsd).toBeCloseTo(expectedUsd, 8)
}

function rowAmount(stored: UsageRow): UsageAmount {
  const token = (value: number | null) => ({ value, reported: value === null ? 0 : 1 })
  return {
    tokens: {
      input: token(stored.inputTokens), cachedInput: token(stored.cachedInputTokens), cacheWrite: token(stored.cacheWriteTokens),
      output: token(stored.outputTokens), reasoning: token(stored.reasoningTokens), total: token(stored.totalTokens)
    },
    records: 1,
    estimateUsd: stored.costUsd,
    pricedRecords: stored.costUsd === null ? 0 : 1,
    priceSources: stored.costSource === null ? [] : [stored.costSource]
  }
}

const days = (summary: UsageSummary): string[] => summary.byDay.map(({ day }) => day)

describe('usage summary sums', () => {
  it.each(['7d', '30d', 'month'] as const)('adds the days, folders, epics and models of %s up to the total in every field', async period => {
    const { ledger, report } = rig(seededRows())
    const summary = await report.summary({ period })

    const since = { '7d': '2027-01-09T08:00:00.000Z', '30d': '2026-12-17T08:00:00.000Z', month: '2027-01-01T08:00:00.000Z' }[period]
    const stored = ledger.rows({ since, until: '2027-01-16T08:00:00.000Z' })
    expect(stored.length).toBeGreaterThan(50)
    expectSame(summary.total, added(stored.map(rowAmount)))

    for (const amounts of [summary.byDay, summary.byFolder, summary.byModel]) {
      expect(amounts.length).toBeGreaterThan(2)
      expectSame(added(amounts.map(({ amount }) => amount)), summary.total)
    }
    for (const folder of summary.byFolder) expectSame(added(folder.byEpic.map(({ amount }) => amount)), folder.amount)
  })

  it('answers only the rows of the one folder asked for, by its canonical path', async () => {
    const { report } = rig([row({}), row({ folder: SITE }), row({ folder: null })], {
      folders: { resolve: path => path === '/link/site' ? SITE : null, list: () => [] }
    })
    const linked = await report.summary({ period: '7d', folder: '/link/site' })
    expect(linked.total.records).toBe(1)
    expect(linked.byFolder.map(({ folder }) => folder)).toEqual([SITE])
    // A folder no longer tracked keeps its history.
    expect((await report.summary({ period: '7d', folder: DM })).byFolder.map(({ folder }) => folder)).toEqual([DM])
  })

  it('answers an empty period with no breakdown and nothing reported', async () => {
    const { report } = rig([])
    const none = { value: null, reported: 0 }
    expect(await report.summary({ period: '7d' })).toEqual({
      period: '7d', firstDay: '2027-01-09', lastDay: '2027-01-15',
      total: {
        tokens: { input: none, cachedInput: none, cacheWrite: none, output: none, reasoning: none, total: none },
        records: 0, estimateUsd: null, pricedRecords: 0, priceSources: []
      },
      byDay: [], byFolder: [], byModel: [], unavailableHosts: []
    })
  })
})

describe('usage summary coverage', () => {
  it('counts an unpriced row in records only, so the estimate stays a lower bound', async () => {
    const { report } = rig([row({ costUsd: 0.25, costSource: 'host' }), row({})])
    expect((await report.summary({ period: '7d' })).total).toMatchObject({ records: 2, pricedRecords: 1, estimateUsd: 0.25, priceSources: ['host'] })
  })

  it('answers null dollars when no row is priced, and 0 for a row priced at zero', async () => {
    const unpriced = await rig([row({})]).report.summary({ period: '7d' })
    expect(unpriced.total).toMatchObject({ records: 1, pricedRecords: 0, estimateUsd: null, priceSources: [] })
    const free = await rig([row({ costUsd: 0, costSource: 'price_table' })]).report.summary({ period: '7d' })
    expect(free.total).toMatchObject({ records: 1, pricedRecords: 1, estimateUsd: 0, priceSources: ['price_table'] })
  })

  it('keeps a category nobody reported null, a reported zero 0, and the provider total with its own count', async () => {
    const { report } = rig([row({ cachedInputTokens: 0, totalTokens: 15 }), row({ inputTokens: null })])
    expect((await report.summary({ period: '7d' })).total.tokens).toEqual({
      input: { value: 10, reported: 1 },
      cachedInput: { value: 0, reported: 1 },
      cacheWrite: { value: null, reported: 0 },
      output: { value: 10, reported: 2 },
      reasoning: { value: null, reported: 0 },
      total: { value: 15, reported: 1 }
    })
  })

  it('names both price sources when host and table prices are mixed', async () => {
    const { report } = rig([row({ costUsd: 1, costSource: 'price_table' }), row({ costUsd: 1, costSource: 'host' })])
    expect((await report.summary({ period: '7d' })).total.priceSources).toEqual(['host', 'price_table'])
  })
})

describe('usage summary days', () => {
  it('puts rows at 23:30 and 00:30 local on two days, and leaves days without rows out', async () => {
    const { report } = rig([row({ at: '2027-01-12T07:30:00.000Z' }), row({ at: '2027-01-12T08:30:00.000Z' })])
    const summary = await report.summary({ period: '7d' })
    expect(summary.byDay.map(({ day, amount }) => [day, amount.records])).toEqual([['2027-01-11', 1], ['2027-01-12', 1]])
    expect([summary.firstDay, summary.lastDay]).toEqual(['2027-01-09', '2027-01-15'])
  })

  it.each([
    ['7d', '2027-01-09', '2027-01-09T08:00:00.000Z'],
    ['30d', '2026-12-17', '2026-12-17T08:00:00.000Z'],
    ['month', '2027-01-01', '2027-01-01T08:00:00.000Z']
  ] as const)('starts %s at local midnight of %s and ends it with today', async (period, firstDay, start) => {
    const before = new Date(Date.parse(start) - 1).toISOString()
    const { report } = rig([before, start, '2027-01-16T07:59:59.999Z', '2027-01-16T08:00:00.000Z'].map(at => row({ at })))
    const summary = await report.summary({ period })
    expect(summary).toMatchObject({ period, firstDay, lastDay: '2027-01-15', total: { records: 2 } })
    expect(days(summary)).toEqual([firstDay, '2027-01-15'])
  })

  it('takes the local month, not the UTC one, on the last evening of a month', async () => {
    const { report } = rig([row({ at: '2027-01-01T08:00:00.000Z' })], { now: () => Date.parse('2027-02-01T04:00:00.000Z') })
    expect(await report.summary({ period: 'month' })).toMatchObject({ firstDay: '2027-01-01', lastDay: '2027-01-31', total: { records: 1 } })
  })

  it('keeps the 25-hour day that leaves daylight saving whole', async () => {
    const { report } = rig(['2026-11-01T06:30:00.000Z', '2026-11-01T07:30:00.000Z', '2026-11-02T07:30:00.000Z', '2026-11-02T08:30:00.000Z'].map(at => row({ at })),
      { now: () => Date.parse('2026-11-03T20:00:00.000Z') })
    const summary = await report.summary({ period: '7d' })
    expect(summary.byDay.map(({ day, amount }) => [day, amount.records])).toEqual([['2026-10-31', 1], ['2026-11-01', 2], ['2026-11-02', 1]])
  })

  it('keeps the 23-hour day that enters daylight saving whole', async () => {
    const { report } = rig(['2027-03-14T07:30:00.000Z', '2027-03-14T08:30:00.000Z', '2027-03-15T06:30:00.000Z', '2027-03-15T07:30:00.000Z'].map(at => row({ at })),
      { now: () => Date.parse('2027-03-16T19:00:00.000Z') })
    const summary = await report.summary({ period: '7d' })
    expect(summary.byDay.map(({ day, amount }) => [day, amount.records])).toEqual([['2027-03-13', 1], ['2027-03-14', 2], ['2027-03-15', 1]])
  })

  it('starts a day whose midnight the clock skips at its first instant', async () => {
    // Cairo went from 2026-04-23 23:59:59 (UTC+2) straight to 2026-04-24 01:00 (UTC+3).
    const { report } = rig(['2026-04-23T21:59:59.999Z', '2026-04-23T22:00:00.000Z'].map(at => row({ at })),
      { now: () => Date.parse('2026-04-25T09:00:00.000Z'), timeZone: 'Africa/Cairo' })
    expect(days(await report.summary({ period: '7d' }))).toEqual(['2026-04-23', '2026-04-24'])
  })

  it('uses the time zone of the system when none is given', async () => {
    const { report } = rig([], { timeZone: undefined })
    const local = new Date(NOON)
    const today = [local.getFullYear(), local.getMonth() + 1, local.getDate()].map(part => String(part).padStart(2, '0')).join('-')
    expect((await report.summary({ period: '7d' })).lastDay).toBe(today)
  })
})

describe('usage summary folders, epics and models', () => {
  it('names tracked folders, keeps the path of others, and gathers rows without an epic or a folder', async () => {
    const sanctum = '/user-data/cults/one'
    const listEpics = vi.fn(async (folder: string) => folder === DM ? [{ id: 'ep_1', title: 'Usage' }, { id: 'ep_2', title: 'Unused' }] : [{ id: 'ep_1', title: 'Site copy' }])
    const { report } = rig([
      row({ epicId: 'ep_1' }), row({ epicId: 'ep_1' }), row({}), row({ folder: SITE, epicId: 'ep_1' }), row({ folder: sanctum }), row({ folder: null })
    ], { listEpics })
    const { byFolder } = await report.summary({ period: '7d' })
    expect(byFolder.map(({ folder, name, byEpic }) => [folder, name, byEpic.map(({ epicId, title, amount }) => [epicId, title, amount.records])])).toEqual([
      [sanctum, sanctum, [[null, 'Chats and cards', 1]]],
      [DM, 'dm', [['ep_1', 'Usage', 2], [null, 'Chats and cards', 1]]],
      [SITE, 'site', [['ep_1', 'Site copy', 1]]],
      [null, 'No folder', [[null, 'Chats and cards', 1]]]
    ])
    // One read per folder that has an epic, none for the others.
    expect(listEpics.mock.calls).toEqual([[DM], [SITE]])
  })

  it('lists two folders of the same name apart, in the order of their paths', async () => {
    const { report } = rig([row({ folder: '/b/app' }), row({ folder: '/a/app' }), row({ folder: '/a/app' })], {
      folders: { resolve: path => path, list: () => [{ path: '/b/app', name: 'app' }, { path: '/a/app', name: 'app' }] }
    })
    const { byFolder } = await report.summary({ period: '7d' })
    expect(byFolder.map(({ folder, name, amount }) => [folder, name, amount.records])).toEqual([['/a/app', 'app', 2], ['/b/app', 'app', 1]])
  })

  it('falls back to the epic id for a folder that refuses and for an epic its folder no longer lists', async () => {
    const { report } = rig([row({ epicId: 'ep_1' }), row({ folder: SITE, epicId: 'ep_1' })], {
      listEpics: async folder => {
        if (folder === DM) throw new Error('That folder is not tracked by Dark Mechanicus.')
        return [{ id: 'ep_other', title: 'Another' }]
      }
    })
    const { byFolder } = await report.summary({ period: '7d' })
    expect(byFolder.map(({ byEpic }) => byEpic.map(({ title }) => title))).toEqual([['ep_1'], ['ep_1']])
  })

  it('reads the folders side by side and gives up on slow ones after two seconds', async () => {
    const { report } = rig([row({ epicId: 'ep_1' }), row({ folder: SITE, epicId: 'ep_1' }), row({ folder: '/repos/fast', epicId: 'ep_1' })], {
      listEpics: folder => folder === '/repos/fast' ? Promise.resolve([{ id: 'ep_1', title: 'Fast' }]) : new Promise(() => {})
    })
    vi.useFakeTimers()
    let answer: UsageSummary | undefined
    const reading = report.summary({ period: '7d' }).then(summary => { answer = summary })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect(answer?.byFolder.map(({ name, byEpic }) => [name, byEpic[0]?.title])).toEqual([['/repos/fast', 'Fast'], ['dm', 'ep_1'], ['site', 'ep_1']])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('usage summary models and privacy', () => {
  it('keeps the same model of two hosts apart, and a row without a model as null', async () => {
    const { report } = rig([row({ host: 'omp' }), row({ host: 'claude' }), row({ host: 'omp', model: null }), row({ host: 'omp' })])
    expect((await report.summary({ period: '7d' })).byModel.map(({ host, model, amount }) => [host, model, amount.records])).toEqual([
      ['claude', 'claude-opus', 1], ['omp', 'claude-opus', 2], ['omp', null, 1]
    ])
  })

  it('never answers a dedupe key', async () => {
    const { report } = rig(seededRows())
    expect(JSON.stringify(await report.summary({ period: '30d' }))).not.toContain('secret-dedupe')
  })
})

describe('usage summary reads', () => {
  it('reads a day again only once it got another row, whichever period or folder is asked for', async () => {
    const { ledger, report } = rig([row({}), row({ at: '2027-01-14T18:00:00.000Z', folder: SITE })])
    const read = vi.spyOn(ledger, 'groups')
    await report.summary({ period: '30d' })
    expect(read).toHaveBeenCalledTimes(30)
    read.mockClear()

    expect((await report.summary({ period: '7d' })).total.records).toBe(2)
    expect((await report.summary({ period: '7d', folder: SITE })).total.records).toBe(1)
    expect(read).not.toHaveBeenCalled()

    ledger.record(row({ at: '2027-01-14T18:30:00.000Z' }))
    const { total, byDay } = await report.summary({ period: '7d' })
    expect(total.records).toBe(3)
    expect(byDay.map(({ day, amount }) => [day, amount.records])).toEqual([['2027-01-14', 2], ['2027-01-15', 1]])
    expect(read.mock.calls).toEqual([[{ since: '2027-01-14T08:00:00.000Z', until: '2027-01-15T08:00:00.000Z' }]])
  })
})

describe('usage summary unavailable hosts', () => {
  it('lists the connected agents whose usage is not read, and no host that is read or not connected', async () => {
    const connected = (...kinds: ReturnType<UsageReportDeps['agents']['list']>[number]['kind'][]) =>
      rig([], { agents: { list: () => kinds.map(kind => ({ kind })) } }).report.summary({ period: '7d' })
    expect((await connected('codex', 'claude', 'antigravity', 'autonomous', 'omp', 'cursor')).unavailableHosts).toEqual(['cursor', 'autonomous', 'antigravity', 'codex_terminal'])
    expect((await connected('claude', 'omp')).unavailableHosts).toEqual([])
    expect((await connected('cursor')).unavailableHosts).toEqual(['cursor'])
  })
})
