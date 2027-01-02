import { describe, expect, it } from 'vitest'
import type { AllowanceReading, AllowanceWindow } from '../../../shared/usage/allowance'
import { usageAmount } from '../__mocks__/idleUsage'
import {
  amountText, categoryRows, coverageText, dayRows, largestFirst, meterView, modelName, openableFolder, providerCards, rangeText, totalNote,
  unavailableHostsText
} from './usageView'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2027, 0, 2, 15)

/** A five-hour window measured now, half of it gone, with a tenth used. */
const reading = (patch: Partial<AllowanceWindow> = {}): AllowanceWindow =>
  ({ id: 'anthropic:5h', label: 'Claude 5 Hour', usedFraction: 0.1, resetsAt: NOW + 2.5 * HOUR, durationMs: 5 * HOUR, measuredAt: NOW, ...patch })

describe('amounts', () => {
  it('reads null as Not available, 0 as zero, and a positive estimate under half a cent as <$0.01', () => {
    const usd = (estimateUsd: number | null): string => amountText(usageAmount({ estimateUsd }), 'usd')
    expect([null, 0, 0.0001, 0.005, 1234.5].map(usd)).toEqual(['Not available', '$0.00', '<$0.01', '$0.01', '$1,234.50'])
    const tokens = (total?: number): string => amountText(usageAmount({ tokens: { total } }), 'tokens')
    expect([undefined, 0, 1, 48_200].map(tokens)).toEqual(['Not available', '0 tokens', '1 token', '48,200 tokens'])
  })

  it('says what a partial amount covers, and nothing about a whole or an absent one', () => {
    const partial = usageAmount({ records: 5, estimateUsd: 2, pricedRecords: 3, tokens: { total: 9 }, reported: { total: 4 } })
    expect(coverageText(partial, 'usd')).toBe('covers 3 of 5 records')
    expect(coverageText(partial, 'tokens')).toBe('covers 4 of 5 records')
    const whole = usageAmount({ records: 5, estimateUsd: 2, tokens: { total: 9 } })
    expect([coverageText(whole, 'usd'), coverageText(whole, 'tokens')]).toEqual([null, null])
    const absent = usageAmount({ records: 5 })
    expect([coverageText(absent, 'usd'), coverageText(absent, 'tokens')]).toEqual([null, null])
  })

  it('qualifies the total in both units', () => {
    const partial = usageAmount({ records: 5, estimateUsd: 2, pricedRecords: 3, tokens: { total: 9 }, reported: { total: 4 } })
    expect(totalNote(partial, 'usd')).toBe('This total covers 3 of 5 records. It is a pay-as-you-go estimate, not a bill.')
    expect(totalNote(partial, 'tokens')).toBe('This total covers 4 of 5 records, reported categories only.')
    const whole = usageAmount({ estimateUsd: 2, tokens: { total: 9 } })
    expect(totalNote(whole, 'usd')).toBe('A pay-as-you-go estimate, not a bill.')
    expect(totalNote(whole, 'tokens')).toBe('From 1 record.')
    expect(totalNote(usageAmount({}), 'usd')).toBe('No price is known for the record.')
    expect(totalNote(usageAmount({ records: 3 }), 'usd')).toBe('No price is known for any of the 3 records.')
    expect(totalNote(usageAmount({}), 'tokens')).toBe('No record reported a total.')
  })

  it('lists each category on its own, with how many records a partial one comes from', () => {
    const amount = usageAmount({ records: 3, tokens: { input: 1000, cachedInput: 0, output: 20, total: 1020 }, reported: { output: 2 } })
    expect(categoryRows(amount)).toEqual([
      { label: 'Input', value: '1,000', note: null },
      { label: 'Cached input', value: '0', note: null },
      { label: 'Cache write', value: 'Not available', note: null },
      { label: 'Output', value: '20', note: 'from 2 of 3 records' },
      { label: 'Reasoning', value: 'Not available', note: null }
    ])
  })
})

describe('days', () => {
  it('fills the days without records over a month end, and scales the bars to the largest day', () => {
    const byDay = [{ day: '2026-12-31', amount: usageAmount({ estimateUsd: 4 }) }, { day: '2027-01-02', amount: usageAmount({ records: 2, estimateUsd: 1, pricedRecords: 1 }) }]
    expect(dayRows({ firstDay: '2026-12-30', lastDay: '2027-01-02', byDay }, 'usd')).toEqual([
      { day: '2026-12-30', label: 'Dec 30', value: 'No activity', note: null, percent: 0 },
      { day: '2026-12-31', label: 'Dec 31', value: '$4.00', note: null, percent: 100 },
      { day: '2027-01-01', label: 'Jan 1', value: 'No activity', note: null, percent: 0 },
      { day: '2027-01-02', label: 'Jan 2', value: '$1.00', note: 'covers 1 of 2 records', percent: 25 }
    ])
  })

  it('says how many of a day’s records a partial token amount covers', () => {
    const byDay = [{ day: '2027-01-02', amount: usageAmount({ records: 12, tokens: { total: 92_328 }, reported: { total: 9 } }) }]
    expect(dayRows({ firstDay: '2027-01-02', lastDay: '2027-01-02', byDay }, 'tokens'))
      .toMatchObject([{ value: '92,328 tokens', note: 'covers 9 of 12 records' }])
  })

  it('draws no bar for a day whose amount nobody reported', () => {
    const byDay = [{ day: '2027-01-02', amount: usageAmount({}) }]
    expect(dayRows({ firstDay: '2027-01-02', lastDay: '2027-01-02', byDay }, 'tokens'))
      .toEqual([{ day: '2027-01-02', label: 'Jan 2', value: 'Not available', note: null, percent: 0 }])
  })

  it('keeps every day once across a daylight saving change', () => {
    const days = dayRows({ firstDay: '2027-03-12', lastDay: '2027-03-16', byDay: [] }, 'usd').map(({ label }) => label)
    expect(days).toEqual(['Mar 12', 'Mar 13', 'Mar 14', 'Mar 15', 'Mar 16'])
  })

  it('names a range, or its one day', () => {
    expect(rangeText({ firstDay: '2026-12-27', lastDay: '2027-01-02' })).toBe('Dec 27 – Jan 2')
    expect(rangeText({ firstDay: '2027-01-01', lastDay: '2027-01-01' })).toBe('Jan 1')
  })
})

describe('rows', () => {
  it('sorts by the chosen unit, zero before not available, without changing the input', () => {
    const rows = [
      { name: 'none', amount: usageAmount({ tokens: { total: 900 } }) },
      { name: 'zero', amount: usageAmount({ estimateUsd: 0, tokens: { total: 5 } }) },
      { name: 'most', amount: usageAmount({ estimateUsd: 3, tokens: { total: 50 } }) }
    ]
    expect(largestFirst(rows, 'usd').map(({ name }) => name)).toEqual(['most', 'zero', 'none'])
    expect(largestFirst(rows, 'tokens').map(({ name }) => name)).toEqual(['none', 'most', 'zero'])
    expect(rows[0]!.name).toBe('none')
  })

  it('opens epics only in a tracked folder', () => {
    expect(openableFolder({ folder: '/work/alpha', name: 'alpha' })).toBe('/work/alpha')
    expect(openableFolder({ folder: 'C:\\old', name: 'C:\\old' })).toBeNull()
    expect(openableFolder({ folder: null, name: 'No folder' })).toBeNull()
  })

  it('names models with their agent, a custom agent and an unnamed model included', () => {
    expect(modelName({ host: 'claude', model: 'claude-opus' })).toEqual({ agent: 'Claude Code', model: 'claude-opus' })
    expect(modelName({ host: 'custom', model: null })).toEqual({ agent: 'Custom agent', model: 'Model not named' })
  })

  it('names the connected agents that report no usage', () => {
    expect(unavailableHostsText([])).toBeNull()
    expect(unavailableHostsText(['cursor'])).toBe('Cursor Agent does not report usage.')
    expect(unavailableHostsText(['antigravity'])).toBe('Antigravity does not report usage.')
    expect(unavailableHostsText(['codex_terminal'])).toBe('Codex terminal chats do not report usage.')
    expect(unavailableHostsText(['cursor', 'codex_terminal'])).toBe('Cursor Agent and Codex terminal chats do not report usage.')
  })
})

describe('allowance meters', () => {
  it('reads 70% used halfway to the reset, measured 3 h ago, as 30% left, ahead and old', () => {
    const measuredAt = NOW - 3 * HOUR
    const view = meterView(reading({ usedFraction: 0.7, measuredAt, durationMs: 7 * DAY, resetsAt: measuredAt + 3.5 * DAY }), NOW)
    expect(view).toMatchObject({ left: 30, level: 'low', levelText: 'Low', ahead: true, paceText: 'Ahead of an even pace', ageText: 'as of 3h ago' })
  })

  it('compares the use with the even pace at the time of the reading', () => {
    // Half of the window had passed when it was measured.
    expect(meterView(reading({ usedFraction: 0.51 }), NOW).ahead).toBe(true)
    expect(meterView(reading({ usedFraction: 0.5 }), NOW).ahead).toBe(false)
    expect(meterView(reading({ usedFraction: 0.4 }), NOW)).toMatchObject({ ahead: false, paceText: 'Within an even pace' })
    // 60% used with 80% of the window gone by now, but only half of it gone at the reading.
    expect(meterView(reading({ usedFraction: 0.6 }), NOW + 1.5 * HOUR).ahead).toBe(true)
  })

  it.each([{ resetsAt: undefined }, { durationMs: undefined }, { durationMs: 0 }])('gives no pace for %j', (patch) => {
    expect(meterView(reading({ usedFraction: 0.9, ...patch }), NOW)).toMatchObject({ ahead: null, paceText: null })
  })

  it.each([[0.5, 50, 'ok'], [0.51, 49, 'low'], [0.8, 20, 'low'], [0.81, 19, 'critical'], [1, 0, 'critical'], [0, 100, 'ok']] as const)(
    'rates %d used as %d left, %s', (usedFraction, left, level) => {
      expect(meterView(reading({ usedFraction }), NOW)).toMatchObject({ left, level })
    })

  it('names an age only after 15 minutes', () => {
    const age = (ms: number): string | null => meterView(reading({ measuredAt: NOW - ms }), NOW).ageText
    expect([15 * 60_000, 15 * 60_000 + 1, 59 * 60_000, 47 * HOUR, 50 * HOUR].map(age)).toEqual([null, 'as of 15m ago', 'as of 59m ago', 'as of 47h ago', 'as of 2d ago'])
  })

  it('says when the window resets, or that nobody reported it', () => {
    expect(meterView(reading(), NOW).resetText).toMatch(/^Resets .+ in 2h$/)
    expect(meterView(reading(), NOW + DAY).resetText).toMatch(/^Reset (?!time)/)
    expect(meterView(reading({ resetsAt: undefined }), NOW).resetText).toBe('Reset time not reported')
  })
})

describe('provider cards', () => {
  const claude = (patch: Partial<AllowanceReading> = {}): AllowanceReading =>
    ({ provider: 'claude', account: 'Account 1', source: 'omp_usage', status: 'ok', measuredAt: NOW, windows: [reading()], ...patch })

  it('gives every provider a card, with the reason in place of a reading', () => {
    const [first, second] = providerCards([claude({ plan: 'max' })], NOW)
    expect(first).toMatchObject({ name: 'Claude', reason: null, accounts: [{ account: null, plan: 'max', reason: null }] })
    expect(second).toEqual({
      provider: 'codex', name: 'Codex', accounts: [], reason: 'No current reading. Sign in to Skitarii (OMP) to read allowances. They are also reported while a Codex GUI chat runs.'
    })
  })

  it('names the accounts once a provider has several readings, and joins the two sources of one account', () => {
    const weekly = reading({ id: 'anthropic:7d', label: 'Claude 7 Day' })
    const [card] = providerCards([claude(), claude({ source: 'claude_stream', windows: [weekly] }), claude({ account: 'Account 2' })], NOW)
    expect(card!.accounts.map(({ account, meters }) => [account, meters.map(({ id }) => id)]))
      .toEqual([['Account 1', ['anthropic:5h', 'anthropic:7d']], ['Account 2', ['anthropic:5h']]])
  })

  it('shows the reason and no meter for an unavailable reading', () => {
    const reasonOf = (patch: Partial<AllowanceReading>) => providerCards([claude({ status: 'unavailable', ...patch })], NOW)[0]!.accounts[0]
    expect(reasonOf({})).toMatchObject({ meters: [], reason: 'Skitarii (OMP) reported no allowance window for this account.' })
    expect(reasonOf({ source: 'claude_stream', windows: [] })).toMatchObject({ meters: [], reason: 'The last Claude GUI chat reported no allowance window for this account.' })
  })
})
