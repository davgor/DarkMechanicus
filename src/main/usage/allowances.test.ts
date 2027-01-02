import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import type { AllowanceReading } from '../../shared/usage/allowance'
import { openAppDatabase } from '../desktop/appDatabase'
import { createAllowances } from './allowances'
import { codexAllowance } from './allowanceSources'

const MINUTE = 60_000
/** 2026-11-01T10:00:00Z. */
const T0 = 1793527200000
/** Resets are in the future of T0; the codex window resets later than the Claude one. */
const CLAUDE_RESET = 1794261599965
const CODEX_RESET = 1794627590000
const ORG_ID = 'org_4f2a9c8e1b7d'
const EMAIL = 'person@example.test'

/** A synthetic `omp usage --json` document in the recorded shape; the account fields are invented and must never be stored. */
const OMP_USAGE = {
  generatedAt: T0,
  reports: [
    {
      provider: 'anthropic',
      fetchedAt: T0,
      email: EMAIL,
      orgId: ORG_ID,
      limits: [
        {
          id: 'anthropic:7d',
          label: 'Claude 7 Day',
          scope: { provider: 'anthropic', windowId: '7d', shared: true },
          window: { id: '7d', label: '7 Day', durationMs: 604800000, resetsAt: CLAUDE_RESET },
          amount: { used: 12, limit: 100, remaining: 88, usedFraction: 0.12, remainingFraction: 0.88, unit: 'percent' },
          status: 'ok'
        },
        {
          id: 'anthropic:5h',
          label: 'Claude 5 Hour',
          scope: { provider: 'anthropic', windowId: '5h', shared: true },
          window: { id: '5h', label: '5 Hour', durationMs: 18000000, resetsAt: CLAUDE_RESET - MINUTE },
          amount: { used: 3, limit: 100, remaining: 97, usedFraction: 0.03, remainingFraction: 0.97, unit: 'percent' },
          status: 'ok'
        },
        {
          id: 'anthropic:opus',
          label: 'Claude Opus',
          scope: { provider: 'anthropic', windowId: 'opus', shared: false },
          window: { id: 'opus', label: 'Opus', durationMs: 604800000, resetsAt: CLAUDE_RESET },
          amount: { used: 0, limit: 100 },
          status: 'unavailable'
        }
      ]
    },
    {
      provider: 'openai-codex',
      fetchedAt: T0,
      orgName: 'Example Org',
      limits: [
        {
          id: 'openai-codex:primary',
          label: '7 days',
          scope: { provider: 'openai-codex', windowId: '7d', shared: true },
          window: { id: '7d', label: '7 days', durationMs: 604800000, resetsAt: CODEX_RESET },
          amount: { used: 0, limit: 100, remaining: 100, usedFraction: 0, remainingFraction: 1, unit: 'percent' },
          status: 'ok'
        }
      ]
    }
  ],
  accountsWithoutUsage: [],
  disabledCredentials: []
}

let dir: string
let db: Db

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'allowances-'))
  db = openAppDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function store(readOmpUsage: () => Promise<unknown>, now: () => number, log: (message: string) => void = () => undefined) {
  return createAllowances({ db, readOmpUsage, log, now })
}

function codexStream(windows: AllowanceReading['windows'], measuredAt: number): AllowanceReading {
  return { provider: 'codex', account: 'Account 1', source: 'codex_stream', status: 'ok', measuredAt, windows }
}

describe('usage allowances from omp usage --json', () => {
  it('reads the Claude 7-day window at 12% used, with its reset, and leaves out the window without a usage figure', async () => {
    const allowances = store(async () => OMP_USAGE, () => T0)
    await allowances.refresh()
    const claude = allowances.read().find(reading => reading.provider === 'claude')
    expect(claude).toMatchObject({ account: 'Account 1', source: 'omp_usage', status: 'ok' })
    expect(claude?.windows.map(window => window.id)).toEqual(['anthropic:7d', 'anthropic:5h'])
    expect(claude?.windows[0]).toEqual({
      id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.12, resetsAt: CLAUDE_RESET, durationMs: 604800000, measuredAt: T0
    })
  })

  it('stores and returns no email, organisation or account id from the report', async () => {
    const allowances = store(async () => OMP_USAGE, () => T0)
    await allowances.refresh()
    const stored = db.get<{ value: string }>("SELECT value FROM app_meta WHERE key = 'usageAllowances'")?.value ?? ''
    const returned = JSON.stringify(allowances.read())
    for (const secret of [EMAIL, ORG_ID, 'Example Org']) {
      expect(stored).not.toContain(secret)
      expect(returned).not.toContain(secret)
    }
  })
})

describe('usage allowances from omp usage --json: refresh and expiry', () => {
  it('runs the CLI at most once per five minutes unless the person forces a refresh', async () => {
    let now = T0, runs = 0
    const allowances = store(async () => { runs++; return OMP_USAGE }, () => now)
    await allowances.refresh()
    now = T0 + 4 * MINUTE
    await allowances.refresh()
    expect(runs).toBe(1)
    await allowances.refresh({ force: true })
    expect(runs).toBe(2)
    now = T0 + 9 * MINUTE
    await allowances.refresh()
    expect(runs).toBe(3)
  })

  it('drops a window whose reset has passed, and keeps the other windows with their age', async () => {
    let now = T0
    const allowances = store(async () => OMP_USAGE, () => now)
    await allowances.refresh()
    now = CLAUDE_RESET + MINUTE
    const remaining = allowances.read()
    expect(remaining.map(reading => reading.provider)).toEqual(['codex'])
    expect(remaining[0].windows[0].measuredAt).toBe(T0)
  })

  it('keeps the previous readings and tells its caller when a run returns no document or throws, and logs the throw without its content', async () => {
    let now = T0
    let next: () => Promise<unknown> = async () => OMP_USAGE
    const log = vi.fn()
    const allowances = store(() => next(), () => now, log)
    expect(await allowances.refresh()).toBe(true)
    now = T0 + 6 * MINUTE
    next = async () => null
    expect(await allowances.refresh()).toBe(false)
    now = T0 + 12 * MINUTE
    next = async () => { throw new Error(`failed for ${EMAIL}`) }
    expect(await allowances.refresh()).toBe(false)
    expect(allowances.read().find(reading => reading.provider === 'claude')?.windows).toHaveLength(2)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).not.toContain(EMAIL)
  })

  it('shares one run between two refresh calls made at the same time', async () => {
    let runs = 0
    const allowances = store(async () => { runs++; return OMP_USAGE }, () => T0)
    expect(await Promise.all([allowances.refresh(), allowances.refresh()])).toEqual([true, true])
    expect(runs).toBe(1)
  })
})

describe('usage allowances from live CLI sessions', () => {
  it.each([
    { newer: 'codex_stream', streamAt: T0 + MINUTE, usedFraction: 0.3 },
    { newer: 'omp_usage', streamAt: T0 - MINUTE, usedFraction: 0 }
  ])('shows a window that omp and a live Codex session both report once, from the newer source ($newer)', async ({ newer, streamAt, usedFraction }) => {
    const allowances = store(async () => OMP_USAGE, () => T0)
    const stream = codexAllowance({
      limitId: 'codex', limitName: null, primary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: CODEX_RESET / 1000 }, secondary: null
    }, streamAt, new Map())
    if (!stream) throw new Error('the stream snapshot gave no reading')
    allowances.ingest(stream)
    await allowances.refresh()
    const codex = allowances.read().filter(reading => reading.provider === 'codex')
    expect(codex.map(reading => [reading.source, reading.windows])).toEqual([[newer, [{
      id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction, resetsAt: CODEX_RESET, durationMs: 604800000, measuredAt: Math.max(T0, streamAt)
    }]]])
  })

  it('keeps a reset and duration that a sparse live update leaves out, and the plan', async () => {
    const allowances = store(async () => null, () => T0)
    allowances.ingest({ ...codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.1, resetsAt: CODEX_RESET, durationMs: 604800000, measuredAt: T0 }], T0), plan: 'pro' })
    allowances.ingest(codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.4, measuredAt: T0 + MINUTE }], T0 + MINUTE))
    const [codex] = allowances.read()
    expect(codex.plan).toBe('pro')
    expect(codex.windows[0]).toEqual({ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.4, resetsAt: CODEX_RESET, durationMs: 604800000, measuredAt: T0 + MINUTE })
  })
})

describe('usage allowances across restarts', () => {
  it('keeps the last reading and its measuredAt across a restart, and does not rerun the CLI inside the interval', async () => {
    await store(async () => OMP_USAGE, () => T0).refresh()
    const reopened = store(async () => { throw new Error('the CLI ran again inside five minutes') }, () => T0 + MINUTE)
    expect(reopened.read().find(reading => reading.provider === 'claude')?.windows[0]?.measuredAt).toBe(T0)
    await reopened.refresh()
  })

  it('treats a stored value that does not match its schema as empty', () => {
    db.run("INSERT INTO app_meta (key, value) VALUES ('usageAllowances', '{\"readings\":\"bad\"}')")
    expect(store(async () => null, () => T0).read()).toEqual([])
  })
})

describe('usage allowances: sparse updates, failed saves and several accounts', () => {
  it('keeps a reset duration into a newer sparse update once the reset has passed, but not the reset', () => {
    const allowances = store(async () => null, () => T0 + 10 * MINUTE)
    allowances.ingest(codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.1, resetsAt: T0 + 5 * MINUTE, durationMs: 604800000, measuredAt: T0 }], T0))
    allowances.ingest(codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.4, measuredAt: T0 + 10 * MINUTE }], T0 + 10 * MINUTE))
    expect(allowances.read()[0].windows[0]).toEqual({ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.4, durationMs: 604800000, measuredAt: T0 + 10 * MINUTE })
  })

  it('does not let refresh or ingest reject when the database write fails, and logs without content', async () => {
    const log = vi.fn()
    const allowances = createAllowances({ db, readOmpUsage: async () => OMP_USAGE, log, now: () => T0 })
    vi.spyOn(db, 'run').mockImplementation(() => { throw new Error(`write failed for ${EMAIL}`) })
    await expect(allowances.refresh()).resolves.toBe(true)
    expect(() => allowances.ingest(codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.3, measuredAt: T0 }], T0))).not.toThrow()
    expect(log).toHaveBeenCalledWith('allowance readings were not saved')
    for (const call of log.mock.calls) expect(call[0]).not.toContain(EMAIL)
  })

  it('keeps every OMP account window beside a live stream, which is labelled as the current session', async () => {
    const codexReport = (usedFraction: number) => ({
      provider: 'openai-codex', fetchedAt: T0,
      limits: [{ id: 'openai-codex:primary', label: '7 days', window: { resetsAt: CODEX_RESET, durationMs: 604800000 }, amount: { usedFraction } }]
    })
    const allowances = store(async () => ({ reports: [codexReport(0.2), codexReport(0.6)] }), () => T0)
    await allowances.refresh()
    allowances.ingest(codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.3, measuredAt: T0 + MINUTE }], T0 + MINUTE))
    const codex = allowances.read().filter(reading => reading.provider === 'codex')
    expect(codex.map(reading => [reading.account, reading.source, reading.windows.map(window => window.usedFraction)])).toEqual([
      ['Account 1', 'omp_usage', [0.2]],
      ['Account 2', 'omp_usage', [0.6]],
      ['Current session', 'codex_stream', [0.3]]
    ])
  })
})

describe('usage allowances change listeners', () => {
  const live = (usedFraction: number, measuredAt = T0) =>
    codexStream([{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction, measuredAt }], measuredAt)

  it('calls a listener after a new reading is stored, and not for a run that reported nothing or the same', async () => {
    let next: unknown = null
    const allowances = store(async () => next, () => T0)
    const seen: number[] = []
    allowances.onChanged(() => void seen.push(allowances.read().length))
    await allowances.refresh({ force: true })
    expect(seen).toEqual([])
    next = OMP_USAGE
    await allowances.refresh({ force: true })
    const reported = allowances.read().length
    expect(reported).toBeGreaterThan(0)
    expect(seen).toEqual([reported])
    await allowances.refresh({ force: true })
    expect(seen).toHaveLength(1)
    allowances.ingest(live(0.3, T0 + MINUTE))
    expect(seen).toHaveLength(2)
  })

  it('does not call a listener for a change the database refused', () => {
    const allowances = store(async () => null, () => T0)
    const listener = vi.fn()
    allowances.onChanged(listener)
    const write = vi.spyOn(db, 'run').mockImplementation(() => { throw new Error('disk full') })
    allowances.ingest(live(0.3))
    expect(listener).not.toHaveBeenCalled()
    write.mockRestore()
    allowances.ingest(live(0.3))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('still calls the other listeners when one throws, logging no content, and none once it unsubscribed', () => {
    const log = vi.fn()
    const allowances = createAllowances({ db, readOmpUsage: async () => null, log, now: () => T0 })
    const listener = vi.fn()
    allowances.onChanged(() => { throw new Error(`failed for ${EMAIL}`) })
    const stop = allowances.onChanged(listener)
    expect(() => allowances.ingest(live(0.3))).not.toThrow()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(log.mock.calls).toEqual([['an allowance listener failed']])
    stop()
    allowances.ingest(live(0.4))
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
