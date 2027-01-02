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
    const limit = { id: 'openai-codex:7d', label: 'Codex 7 Day', amount: { usedFraction: 0.1 } }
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

describe('codexAllowance', () => {
  it('returns null for a snapshot without a window that has a usage figure', () => {
    expect(codexAllowance(null, T0, new Map())).toBeNull()
    expect(codexAllowance({ primary: 'x', secondary: { windowDurationMins: 300, resetsAt: 1 } }, T0, new Map())).toBeNull()
  })

  it('names windows in hours and minutes, gives their ids in the omp form, and keeps the plan', () => {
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
