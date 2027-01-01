import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { openAppDatabase } from '../desktop/appDatabase'
import { createAllowances } from './allowances'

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
          amount: { used: 3, limit: 100 },
          status: 'ok'
        }
      ]
    },
    {
      provider: 'openai-codex',
      fetchedAt: T0,
      orgName: 'Example Org',
      limits: [
        {
          id: 'openai-codex:7d',
          label: 'Codex 7 Day',
          scope: { provider: 'openai-codex', windowId: '7d', shared: true },
          window: { id: '7d', label: '7 Day', durationMs: 604800000, resetsAt: CODEX_RESET },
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

describe('usage allowances from omp usage --json', () => {
  it('reads the Claude 7-day window at 12% used, with its reset, and leaves out the window without a usage figure', async () => {
    const allowances = createAllowances({ db, readOmpUsage: async () => OMP_USAGE, now: () => T0 })
    await allowances.refresh()
    const anthropic = allowances.read().find(reading => reading.provider === 'anthropic')
    expect(anthropic).toEqual({
      provider: 'anthropic',
      source: 'omp',
      windows: [{ id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.12, resetsAt: CLAUDE_RESET, measuredAt: T0 }]
    })
  })

  it('stores and returns no email, organisation or account id from the report', async () => {
    const allowances = createAllowances({ db, readOmpUsage: async () => OMP_USAGE, now: () => T0 })
    await allowances.refresh()
    const stored = db.get<{ value: string }>("SELECT value FROM app_meta WHERE key = 'usageAllowances'")?.value ?? ''
    const returned = JSON.stringify(allowances.read())
    for (const secret of [EMAIL, ORG_ID, 'Example Org']) {
      expect(stored).not.toContain(secret)
      expect(returned).not.toContain(secret)
    }
  })

  it('runs the CLI at most once per five minutes unless the person forces a refresh', async () => {
    let now = T0, runs = 0
    const allowances = createAllowances({ db, readOmpUsage: async () => { runs++; return OMP_USAGE }, now: () => now })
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
    const allowances = createAllowances({ db, readOmpUsage: async () => OMP_USAGE, now: () => now })
    await allowances.refresh()
    now = CLAUDE_RESET + MINUTE
    const remaining = allowances.read()
    expect(remaining.map(reading => reading.provider)).toEqual(['openai-codex'])
    expect(remaining[0].windows[0].measuredAt).toBe(T0)
  })
})

describe('usage allowances across restarts', () => {
  it('keeps the last reading and its measuredAt across a restart, and does not rerun the CLI inside the interval', async () => {
    await createAllowances({ db, readOmpUsage: async () => OMP_USAGE, now: () => T0 }).refresh()
    const reopened = createAllowances({
      db,
      readOmpUsage: async () => { throw new Error('the CLI ran again inside five minutes') },
      now: () => T0 + MINUTE
    })
    expect(reopened.read().find(reading => reading.provider === 'anthropic')?.windows[0]?.measuredAt).toBe(T0)
    await reopened.refresh()
  })
})
