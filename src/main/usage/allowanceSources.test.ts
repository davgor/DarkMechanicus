import { describe, expect, it } from 'vitest'
import { claudeAllowance, codexAllowance, ompAllowances } from './allowanceSources'

const T0 = Date.parse('2027-01-01T12:00:00Z')

describe('ompAllowances', () => {
  it('skips malformed reports and limits and keeps the valid window with its reset and duration', () => {
    const readings = ompAllowances({
      reports: [
        'not a report',
        { provider: 'x', fetchedAt: T0, limits: [{ id: 'bad' }] },
        {
          provider: 'anthropic',
          fetchedAt: T0,
          limits: ['junk', { id: 'anthropic:7d', label: 'Claude 7 Day', window: { resetsAt: 5, durationMs: 604800000 }, amount: { usedFraction: 0.5 } }]
        }
      ]
    })
    expect(readings).toEqual([{
      provider: 'claude', account: 'Account 1', source: 'omp_usage', status: 'ok', measuredAt: T0,
      windows: [{ id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.5, resetsAt: 5, durationMs: 604800000, measuredAt: T0 }]
    }])
  })

  it('labels each account of one provider by position and ignores providers the app does not show', () => {
    const limit = { id: 'openai-codex:primary', label: '7 days', window: { durationMs: 604800000 }, amount: { usedFraction: 0.1 } }
    const readings = ompAllowances({
      reports: [
        { provider: 'openai-codex', fetchedAt: T0, limits: [limit] },
        { provider: 'google', fetchedAt: T0, limits: [{ id: 'google:x', label: 'X', amount: { usedFraction: 0.2 } }] },
        { provider: 'openai-codex', fetchedAt: T0, limits: [limit] }
      ]
    }) ?? []
    expect(readings.map(reading => [reading.provider, reading.account])).toEqual([['codex', 'Account 1'], ['codex', 'Account 2']])
  })

  it('keeps a window whose reset is absent, and clamps usage above the window to full', () => {
    const [reading] = ompAllowances({
      reports: [{ provider: 'anthropic', fetchedAt: T0, limits: [{ id: 'anthropic:5h', label: 'Claude 5 Hour', amount: { usedFraction: 1.4 } }] }]
    }) ?? []
    expect(reading.windows[0]).toEqual({ id: 'anthropic:5h', label: 'Claude 5 Hour', usedFraction: 1, measuredAt: T0 })
  })

  it('marks a report with no usable window unavailable', () => {
    const [reading] = ompAllowances({ reports: [{ provider: 'anthropic', fetchedAt: T0, limits: [{ id: 'anthropic:7d' }] }] }) ?? []
    expect(reading).toMatchObject({ status: 'unavailable', windows: [] })
  })

  it('returns null for a document without reports', () => {
    expect(ompAllowances({ other: 1 })).toBeNull()
  })
})

describe('ompAllowances: Codex windows', () => {
  const FIVE_HOURS = 18000000, SEVEN_DAYS = 604800000
  const limit = (id: string, label: string, durationMs?: number) => ({ id, label, window: { durationMs }, amount: { usedFraction: 0.1 } })
  const named = (...limits: unknown[]) =>
    ompAllowances({ reports: [{ provider: 'openai-codex', fetchedAt: T0, limits }] })?.[0]?.windows.map(window => [window.id, window.label])

  it('names the primary and secondary windows by their durations, as the live stream does', () => {
    const stream = codexAllowance({
      limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 10, windowDurationMins: 10080 }
    }, T0, new Map())
    const windows = named(limit('openai-codex:primary', '5 hours', FIVE_HOURS), limit('openai-codex:secondary', '7 days', SEVEN_DAYS))
    expect(windows).toEqual([['openai-codex:5h', 'Codex 5 Hour'], ['openai-codex:7d', 'Codex 7 Day']])
    expect(stream?.windows.map(window => [window.id, window.label])).toEqual(windows)
  })

  it('keeps two slots of the same duration apart, under the same names as the live stream', () => {
    const stream = codexAllowance({
      limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 10080 }, secondary: { usedPercent: 10, windowDurationMins: 10080 }
    }, T0, new Map())
    const windows = named(limit('openai-codex:secondary', '7 days', SEVEN_DAYS), limit('openai-codex:primary', '7 days', SEVEN_DAYS))
    expect(windows).toEqual([['openai-codex:7d:secondary', 'Codex 7 Day (secondary)'], ['openai-codex:7d', 'Codex 7 Day']])
    expect(stream?.windows.map(window => [window.id, window.label])).toEqual([['openai-codex:7d', 'Codex 7 Day'], ['openai-codex:7d:secondary', 'Codex 7 Day (secondary)']])
  })

  it('keeps an extra limit under the id and label of omp, apart from the main limit', () => {
    expect(named(limit('openai-codex:primary', '7 days', SEVEN_DAYS), limit('openai-codex:spark:primary', '7 days (Spark)', SEVEN_DAYS)))
      .toEqual([['openai-codex:7d', 'Codex 7 Day'], ['openai-codex:spark:primary', '7 days (Spark)']])
  })

  it('keeps the id and label of omp for a limit without a duration', () => {
    expect(named(limit('openai-codex:primary', 'Primary window'), limit('openai-codex:secondary', 'Secondary window'), limit('openai-codex:spend-cap', 'Spend cap')))
      .toEqual([['openai-codex:primary', 'Primary window'], ['openai-codex:secondary', 'Secondary window'], ['openai-codex:spend-cap', 'Spend cap']])
  })
})

describe('codexAllowance', () => {
  it('returns null for a snapshot without a window that has a usage figure', () => {
    expect(codexAllowance(null, T0, new Map())).toBeNull()
    expect(codexAllowance({ primary: 'x', secondary: { windowDurationMins: 300, resetsAt: 1 } }, T0, new Map())).toBeNull()
  })

  it('names windows in hours and minutes, gives them ids by duration, and keeps the plan', () => {
    const reading = codexAllowance({
      planType: 'pro',
      primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1000 },
      secondary: { usedPercent: 10, windowDurationMins: 45, resetsAt: 2000 }
    }, T0, new Map())
    expect(reading).toMatchObject({ provider: 'codex', account: 'Account 1', plan: 'pro', source: 'codex_stream', status: 'ok' })
    expect(reading?.windows.map(window => window.label)).toEqual(['Codex 5 Hour', 'Codex 45 Min'])
    expect(reading?.windows[0]).toEqual({ id: 'openai-codex:5h', label: 'Codex 5 Hour', usedFraction: 0.4, resetsAt: 1000000, durationMs: 18000000, measuredAt: T0 })
  })

  it('keeps a window whose reset is absent, and clamps usage above the window to full', () => {
    const reading = codexAllowance({ primary: { usedPercent: 140, windowDurationMins: 10080 }, secondary: null }, T0, new Map())
    expect(reading?.windows[0]).toEqual({ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 1, durationMs: 604800000, measuredAt: T0 })
  })

  it('labels a named limit by its own name and id, so it never takes the main window id', () => {
    const reading = codexAllowance({
      limitId: 'codex-spark', limitName: 'Spark', primary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1000 }, secondary: null
    }, T0, new Map())
    expect(reading?.windows[0]).toEqual({ id: 'openai-codex:codex-spark:7d', label: 'Spark 7 Day', usedFraction: 0.2, resetsAt: 1000000, durationMs: 604800000, measuredAt: T0 })
  })

  it('takes a window with usage but no duration from the last named window of its slot', () => {
    const slots = new Map()
    codexAllowance({ primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1000 }, secondary: null }, T0, slots)
    const reading = codexAllowance({ primary: { usedPercent: 30, resetsAt: 2000 }, secondary: null }, T0 + 1000, slots)
    expect(reading?.windows[0]).toEqual({ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.3, resetsAt: 2000000, durationMs: 604800000, measuredAt: T0 + 1000 })
  })

  it('keeps a secondary window without a duration apart once the primary window takes the same length', () => {
    const slots = new Map()
    codexAllowance({ primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 10, windowDurationMins: 10080 } }, T0, slots)
    const reading = codexAllowance({ primary: { usedPercent: 20, windowDurationMins: 10080 }, secondary: { usedPercent: 30 } }, T0, slots)
    expect(reading?.windows.map(window => [window.id, window.usedFraction])).toEqual([['openai-codex:7d', 0.2], ['openai-codex:7d:secondary', 0.3]])
  })

  it('omits a window with usage but no duration when its slot was never named', () => {
    expect(codexAllowance({ primary: { usedPercent: 30, resetsAt: 2000 }, secondary: null }, T0, new Map())).toBeNull()
  })
})

describe('claudeAllowance', () => {
  it('returns null without a usage figure', () => {
    expect(claudeAllowance({ rateLimitType: 'seven_day', resetsAt: 1 }, T0)).toBeNull()
  })

  it('names the known windows in omp ids with their durations', () => {
    expect(claudeAllowance({ rateLimitType: 'seven_day', utilization: 0.12, resetsAt: 1794261599 }, T0)).toEqual({
      provider: 'claude', account: 'Account 1', source: 'claude_stream', status: 'ok', measuredAt: T0,
      windows: [{ id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.12, resetsAt: 1794261599000, durationMs: 604800000, measuredAt: T0 }]
    })
  })

  it('keeps an unknown window type under its own id and no invented duration', () => {
    expect(claudeAllowance({ rateLimitType: 'monthly', utilization: 0.3 }, T0)?.windows).toEqual([
      { id: 'anthropic:monthly', label: 'Claude monthly', usedFraction: 0.3, measuredAt: T0 }
    ])
  })
})
