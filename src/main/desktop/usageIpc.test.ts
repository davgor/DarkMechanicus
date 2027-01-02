import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CommandResult } from '../../shared/desktop/api'
import { USAGE_CHANGED_CHANNEL } from '../../shared/desktop/usage'
import { guardIpc } from '../ipcGuard'
import { createAllowances } from '../usage/allowances'
import { openAppDatabase } from './appDatabase'
import { createUsageHandlers, registerUsageIpc, startUsageChangedPush } from './usageIpc'

type Listener = Parameters<IpcMain['handle']>[1]
const APP_URL = 'http://localhost:5173'
const frame = (url: string) => ({ url, parent: null, detached: false, isDestroyed: () => false })
const TRUSTED = { sender: {}, senderFrame: frame(`${APP_URL}/`) } as unknown as IpcMainInvokeEvent
const FOREIGN = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
const CHANNELS = ['usage:allowances', 'usage:refreshAllowances', 'usage:summary']
const T0 = Date.parse('2027-01-15T20:00:00.000Z')
const EMAIL = 'person@example.test'

const cleanups: Array<() => void> = []
afterEach(() => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** The handlers over a real allowance store behind the real sender guard; `runs` counts the `omp usage` runs. */
function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'dm-usageipc-'))
  const db = openAppDatabase(dir)
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const readOmpUsage = vi.fn(async (): Promise<unknown> => ({
    reports: [{
      provider: 'anthropic', fetchedAt: T0, email: EMAIL,
      limits: [{ id: 'anthropic:7d', label: 'Claude 7 Day', window: { resetsAt: T0 + 1000, durationMs: 604800000 }, amount: { usedFraction: 0.1 * readOmpUsage.mock.calls.length } }]
    }]
  }))
  const allowances = createAllowances({ db, readOmpUsage, log: () => {}, now: () => T0 })
  const summary = vi.fn(async (request: unknown) => ({ answered: request }) as never)
  const onUnexpectedError = vi.fn()
  const listeners = new Map<string, Listener>()
  const refused: string[] = []
  const unguarded: string[] = []
  const guarded = guardIpc({ handle: (channel, listener) => { listeners.set(channel, listener) } }, { appUrl: APP_URL, onRefused: channel => { refused.push(channel) } })
  registerUsageIpc({ handle: (channel, listener) => { unguarded.push(channel); guarded.handle(channel, listener) } },
    createUsageHandlers({ report: { summary }, allowances, onUnexpectedError }))
  const invoke = async (channel: string, event: IpcMainInvokeEvent, ...args: unknown[]) => await listeners.get(channel)!(event, ...args) as CommandResult<unknown>
  return { allowances, readOmpUsage, summary, onUnexpectedError, refused, unguarded, invoke }
}

describe('usage IPC', () => {
  it('registers exactly the three usage channels, each once', () => {
    expect(rig().unguarded.sort()).toEqual(CHANNELS)
  })

  it('refuses an untrusted sender on every channel before the report or the allowances are reached', async () => {
    const { allowances, readOmpUsage, summary, refused, invoke } = rig()
    const read = vi.spyOn(allowances, 'read')
    for (const channel of CHANNELS) {
      expect(await invoke(channel, FOREIGN, { period: '7d' })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    }
    expect(refused).toEqual(CHANNELS)
    expect(summary).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(readOmpUsage).not.toHaveBeenCalled()
  })

  it('answers a valid request with the report, passing on the period and folder only', async () => {
    const { summary, invoke } = rig()
    const request = { period: 'month', folder: '/repos/dm' }
    expect(await invoke('usage:summary', TRUSTED, request, 'extra')).toEqual({ ok: true, data: { answered: request } })
    expect(summary.mock.calls).toEqual([[request]])
  })

  it('answers an invalid request as invalid_input before the report runs', async () => {
    const { summary, onUnexpectedError, invoke } = rig()
    for (const request of [{ period: 'year' }, {}, undefined, '7d', { period: '7d', folder: '' }, { period: '7d', folder: null }, { period: '7d', since: '2020-01-01' }]) {
      expect(await invoke('usage:summary', TRUSTED, request)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    }
    expect(summary).not.toHaveBeenCalled()
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })

  it('answers an unexpected failure as internal and reports it', async () => {
    const { summary, onUnexpectedError, invoke } = rig()
    const failure = new Error('disk gone')
    summary.mockRejectedValueOnce(failure)
    expect(await invoke('usage:summary', TRUSTED, { period: '7d' })).toEqual({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    expect(onUnexpectedError.mock.calls).toEqual([[failure]])
  })
})

describe('usage IPC: allowances', () => {
  it('reads the held allowances without a run, and forces one on every refresh, never answering the account email', async () => {
    const { allowances, readOmpUsage, invoke } = rig()
    await allowances.refresh()
    const used = (usedFraction: number) => ({ ok: true, data: [expect.objectContaining({ provider: 'claude', account: 'Account 1', windows: [expect.objectContaining({ usedFraction })] })] })
    const held = await invoke('usage:allowances', TRUSTED)
    expect(held).toEqual(used(0.1))
    expect(readOmpUsage).toHaveBeenCalledTimes(1)
    const refreshed = await invoke('usage:refreshAllowances', TRUSTED)
    expect(refreshed).toEqual(used(0.2))
    expect(readOmpUsage).toHaveBeenCalledTimes(2)
    expect(JSON.stringify([held, refreshed])).not.toContain(EMAIL)
  })

  it('answers a refresh whose run fails or gives no report as a failure without its content, and keeps the readings', async () => {
    const { allowances, readOmpUsage, onUnexpectedError, invoke } = rig()
    await allowances.refresh()
    const held = await invoke('usage:allowances', TRUSTED)
    const refused = {
      ok: false,
      error: { code: 'operation_unavailable', message: 'Skitarii (OMP) gave no allowance report. Check that it is connected and signed in.' }
    }
    readOmpUsage.mockRejectedValueOnce(new Error(`omp failed for ${EMAIL}`))
    expect(await invoke('usage:refreshAllowances', TRUSTED)).toEqual(refused)
    readOmpUsage.mockResolvedValueOnce(null)
    expect(await invoke('usage:refreshAllowances', TRUSTED)).toEqual(refused)
    expect(await invoke('usage:allowances', TRUSTED)).toEqual(held)
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })
})

/** The push over two bare change sources, two open windows and two closed ones. */
function pushRig() {
  vi.useFakeTimers()
  const changes = { ledger: new Set<() => void>(), allowances: new Set<() => void>() }
  /** Listeners are called without the row: the push must not need it. */
  const subscribe = (listeners: Set<() => void>) => (listener: (...args: never[]) => void) => {
    const call = listener as () => void
    listeners.add(call)
    return () => void listeners.delete(call)
  }
  const open = [vi.fn(), vi.fn()]
  const closed = vi.fn()
  const window = (send: (...args: unknown[]) => void, destroyed = false, contentsDestroyed = false) =>
    ({ isDestroyed: () => destroyed, webContents: { isDestroyed: () => contentsDestroyed, send } })
  const stop = startUsageChangedPush({
    ledger: { onRecorded: subscribe(changes.ledger) },
    allowances: { onChanged: subscribe(changes.allowances) },
    windows: () => [window(open[0]!), window(closed, true), window(closed, false, true), window(open[1]!)]
  })
  const change = (source: keyof typeof changes) => { for (const listener of changes[source]) listener() }
  return { change, open, closed, stop, changes }
}

describe('usage_changed push', () => {
  it('tells every open window once a second without a payload, and a last time for the last change', () => {
    const { change, open, closed } = pushRig()
    change('ledger')
    change('allowances')
    expect(open[0]).not.toHaveBeenCalled()
    for (let elapsed = 0; elapsed < 2_500; elapsed += 100) {
      vi.advanceTimersByTime(100)
      change('ledger')
    }
    expect(open[0]).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(10_000)
    for (const send of open) expect(send.mock.calls).toEqual([[USAGE_CHANGED_CHANNEL], [USAGE_CHANGED_CHANNEL], [USAGE_CHANGED_CHANNEL]])
    expect(closed).not.toHaveBeenCalled()
  })

  it('pushes for an allowance change alone', () => {
    const { change, open } = pushRig()
    change('allowances')
    vi.advanceTimersByTime(1_000)
    expect(open[0]).toHaveBeenCalledTimes(1)
  })

  it('drops the waiting push and both subscriptions when stopped', () => {
    const { change, open, stop, changes } = pushRig()
    change('ledger')
    stop()
    expect(vi.getTimerCount()).toBe(0)
    expect([changes.ledger.size, changes.allowances.size]).toEqual([0, 0])
    vi.advanceTimersByTime(5_000)
    expect(open[0]).not.toHaveBeenCalled()
  })
})
