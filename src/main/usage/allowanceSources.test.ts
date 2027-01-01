import { describe, expect, it } from 'vitest'
import { claudeAllowance, codexAllowance, ompAllowances } from './allowanceSources'

const T0 = Date.parse('2027-01-01T12:00:00Z')

describe('ompAllowances', () => {
  it('skips malformed reports and limits and keeps the valid window', () => {
    const readings = ompAllowances({
      reports: [
        'not a report',
        { provider: 'x', fetchedAt: T0, limits: [{ id: 'bad' }] },
        {
          provider: 'anthropic',
          fetchedAt: T0,
          limits: ['junk', { id: 'anthropic:7d', label: 'Claude 7 Day', window: { resetsAt: 5 }, amount: { usedFraction: 0.5 } }]
        }
      ]
    })
    expect(readings).toEqual([{
      provider: 'anthropic',
      source: 'omp',
      windows: [{ id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.5, resetsAt: 5, measuredAt: T0 }]
    }])
  })

  it('returns nothing for a document without reports', () => {
    expect(ompAllowances({ other: 1 })).toEqual([])
  })
})

describe('codexAllowance', () => {
  it('returns null for a snapshot without a usable window', () => {
    expect(codexAllowance(null, T0)).toBeNull()
    expect(codexAllowance({ primary: 'x', secondary: null }, T0)).toBeNull()
  })

  it('names windows in hours and minutes and rejects a percentage above 100', () => {
    const reading = codexAllowance({
      primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1000 },
      secondary: { usedPercent: 10, windowDurationMins: 45, resetsAt: 2000 }
    }, T0)
    expect(reading?.windows.map(window => window.label)).toEqual(['Codex 5 Hour', 'Codex 45 Min'])
    expect(reading?.windows[0]).toEqual({ id: 'openai-codex:300m', label: 'Codex 5 Hour', usedFraction: 0.4, resetsAt: 1000000, measuredAt: T0 })
    expect(codexAllowance({ primary: { usedPercent: 140, windowDurationMins: 300, resetsAt: 1 }, secondary: null }, T0)).toBeNull()
  })
})

describe('claudeAllowance', () => {
  it('returns null without a usable utilization', () => {
    expect(claudeAllowance({ rateLimitType: 'seven_day', resetsAt: 1 }, T0)).toBeNull()
  })

  it('keeps an unknown window type under its own id', () => {
    expect(claudeAllowance({ rateLimitType: 'monthly', utilization: 0.3, resetsAt: 9 }, T0)).toEqual({
      provider: 'anthropic',
      source: 'claude',
      windows: [{ id: 'anthropic:monthly', label: 'Claude monthly', usedFraction: 0.3, resetsAt: 9000, measuredAt: T0 }]
    })
  })
})
