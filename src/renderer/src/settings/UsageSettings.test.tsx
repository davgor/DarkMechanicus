// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandResult } from '../../../shared/desktop/api'
import { DEFAULT_APPEARANCE_SETTINGS } from '../../../shared/desktop/appearanceSettings'
import type { UsageSummary } from '../../../shared/desktop/usage'
import type { AllowanceReading } from '../../../shared/usage/allowance'
import { FakeDm } from '../__mocks__/fakeDm'
import { usageAmount } from '../__mocks__/idleUsage'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { ToastProvider } from '../app/toasts'
import { ClockContext } from '../epic/clock'
import { AppearanceProvider } from './appearance'
import { UsageSettings } from './UsageSettings'

const HOUR = 3_600_000
const NOW = Date.UTC(2027, 0, 2, 15)
const CLOCK = { now: () => NOW, subscribe: () => () => undefined }
const TOTAL = usageAmount({
  records: 5, estimateUsd: 4.2, pricedRecords: 3, tokens: { input: 900, cachedInput: 0, output: 100, reasoning: 7, total: 1000 }, reported: { total: 4 }
})
const LARGE = usageAmount({ records: 3, estimateUsd: 4, tokens: { total: 800 } })
const SMALL = usageAmount({ records: 2, tokens: { total: 200 } })

const SUMMARY: UsageSummary = {
  period: '7d', firstDay: '2026-12-27', lastDay: '2027-01-02', total: TOTAL,
  byDay: [{ day: '2026-12-31', amount: LARGE }, { day: '2027-01-02', amount: SMALL }],
  byFolder: [
    { folder: '/old/beta', name: '/old/beta', amount: SMALL, byEpic: [{ epicId: 'ep_old', title: 'Old epic', amount: SMALL }] },
    {
      folder: '/work/alpha', name: 'alpha', amount: LARGE,
      byEpic: [{ epicId: 'ep_1', title: 'Usage ledger', amount: LARGE }, { epicId: null, title: 'Chats and cards', amount: SMALL }]
    }
  ],
  byModel: [{ host: 'claude', model: 'claude-opus', amount: LARGE }, { host: 'codex', model: null, amount: SMALL }],
  unavailableHosts: ['cursor', 'codex_terminal']
}

/** Measured 3 h ago, halfway to its reset, 70% used. */
const STALE: AllowanceReading = {
  provider: 'claude', account: 'Account 1', plan: 'max', source: 'omp_usage', status: 'ok', measuredAt: NOW - 3 * HOUR,
  windows: [{ id: 'anthropic:5h', label: 'Claude 5 Hour', usedFraction: 0.7, measuredAt: NOW - 3 * HOUR, durationMs: 10 * HOUR, resetsAt: NOW + 2 * HOUR }]
}

const ok = <T,>(data: T): CommandResult<T> => ({ ok: true, data })
const failed = { ok: false, error: { code: 'internal', message: 'disk gone' } } as const

/** An answer given later. The renderer's ES2022 lib predates Promise.withResolvers. */
function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

let dm: FakeDm
let changed: (() => void) | null
const onOpenEpic = vi.fn()
const summary = vi.fn<FakeDm['usage']['summary']>()
const allowances = vi.fn<FakeDm['usage']['allowances']>()
const refreshAllowances = vi.fn<FakeDm['usage']['refreshAllowances']>()

beforeEach(() => {
  vi.resetAllMocks()
  changed = null
  summary.mockResolvedValue(ok(SUMMARY))
  allowances.mockResolvedValue(ok([STALE]))
  refreshAllowances.mockResolvedValue(ok([STALE]))
  dm = new FakeDm()
  dm.usage = {
    summary, allowances, refreshAllowances,
    onChanged: (listener) => {
      changed = listener
      return () => { changed = null }
    }
  }
  window.dm = dm
})

afterEach(cleanup)

async function mount(): Promise<void> {
  render(
    <ToastProvider scheduler={new ManualScheduler()}>
      <AppearanceProvider>
        <ClockContext.Provider value={CLOCK}>
          <UsageSettings onOpenEpic={onOpenEpic} />
        </ClockContext.Provider>
      </AppearanceProvider>
    </ToastProvider>
  )
  await settle()
}

async function click(target: HTMLElement): Promise<void> {
  fireEvent.click(target)
  await settle()
}

const region = (name: string | RegExp): HTMLElement => screen.getByRole('region', { name })
const amounts = (): (string | null)[] =>
  [...document.querySelectorAll('.usage-total, .usage-amount, .usage-table td')].map((node) => node.textContent)
const choosePeriod = (value: string): boolean => fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), { target: { value } })

describe('Settings → Usage: amounts', () => {
  it('says what a partial dollar total covers and reads a category nobody reported as Not available', async () => {
    await mount()
    const total = region('Total, Dec 27 – Jan 2')
    expect(within(total).getByText('$4.20')).toBeTruthy()
    expect(total.textContent).toContain('This total covers 3 of 5 records. It is a pay-as-you-go estimate, not a bill.')
    const categories = within(total).getByRole('group', { name: 'Tokens by category' })
    const category = (label: string): string | null => within(categories).getByText(label).nextElementSibling!.textContent
    expect(category('Cache write tokens')).toBe('Not available')
    expect(category('Cached input tokens')).toBe('0')
  })

  it('switches every amount to tokens without a new read, and saves the unit beside the backdrop', async () => {
    dm.settings.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }
    await mount()
    const before = amounts()
    await click(screen.getByRole('radio', { name: 'Tokens' }))
    const after = amounts()
    expect(after).toHaveLength(before.length)
    before.forEach((text, index) => {
      if (text !== 'No activity') expect(after[index], `amount ${index}`).not.toBe(text)
    })
    expect(after[0]).toBe('1,000 tokens')
    expect(region(/^Total/).textContent).toContain('This total covers 4 of 5 records, reported categories only.')
    expect(summary).toHaveBeenCalledTimes(1)
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient', usageUnit: 'tokens' }])
  })

  it('lists every day in the table, a day without records as No activity', async () => {
    await mount()
    const rows = within(screen.getByRole('table', { name: 'Daily values', hidden: true })).getAllByRole('row', { hidden: true })
    expect(rows.map((row) => row.textContent)).toEqual([
      'DayEstimated $', 'Dec 27No activity', 'Dec 28No activity', 'Dec 29No activity', 'Dec 30No activity', 'Dec 31$4.00', 'Jan 1No activity', 'Jan 2Not available'
    ])
  })
})

describe('Settings → Usage: the saved unit', () => {
  it('opens in the saved unit', async () => {
    dm.settings.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, usageUnit: 'tokens' }
    await mount()
    expect((screen.getByRole('radio', { name: 'Tokens' }) as HTMLInputElement).checked).toBe(true)
    expect(amounts()[0]).toBe('1,000 tokens')
  })

  it('keeps the unit and reports a save main refuses, or that fails', async () => {
    await mount()
    dm.settings.failures.push({ code: 'internal', message: 'not saved' })
    await click(screen.getByRole('radio', { name: 'Tokens' }))
    expect(screen.getByText('not saved')).toBeTruthy()
    vi.spyOn(dm.settings, 'setAppearance').mockRejectedValueOnce(new Error('pipe closed'))
    await click(screen.getByRole('radio', { name: 'Tokens' }))
    expect(screen.getByText('pipe closed')).toBeTruthy()
    expect(amounts()[0]).toBe('$4.20')
  })

  it('does not offer the unit while the saved one cannot be read', async () => {
    vi.spyOn(dm.settings, 'getAppearance').mockResolvedValue(failed)
    await mount()
    expect((screen.getByRole('radio', { name: 'Tokens' }) as HTMLInputElement).disabled).toBe(true)
    expect(amounts()[0]).toBe('$4.20')
  })
})

describe('Settings → Usage: where it went', () => {
  it('lists the folders largest first, and an epic of a tracked folder opens through the callback', async () => {
    await mount()
    const where = region('Where it went')
    expect([...where.querySelectorAll('summary .usage-name')].map((name) => name.textContent)).toEqual(['alpha', '/old/beta'])
    await click(within(where).getByText('alpha'))
    await click(within(where).getByRole('button', { name: 'Usage ledger' }))
    expect(onOpenEpic.mock.calls).toEqual([['/work/alpha', 'ep_1']])
  })

  it('links neither Chats and cards nor an epic of an untracked folder', async () => {
    await mount()
    for (const name of ['Chats and cards', 'Old epic']) {
      expect(screen.getByText(name)).toBeTruthy()
      expect(screen.queryByRole('button', { name, hidden: true })).toBeNull()
    }
  })

  it('lists the models with their agent, and the agents that report nothing', async () => {
    await mount()
    expect(within(region('By model')).getAllByRole('listitem').map((row) => row.textContent))
      .toEqual(['claude-opus Claude Code$4.00', 'Model not named CodexNot available'])
    expect(screen.getByText('Cursor Agent and Codex terminal chats do not report usage.')).toBeTruthy()
  })

  it('says what a partial category, day and row leave out, and lists the usage without a folder', async () => {
    const partial = usageAmount({ records: 4, estimateUsd: 2, pricedRecords: 1, tokens: { output: 30 }, reported: { output: 3 } })
    summary.mockResolvedValue(ok({
      ...SUMMARY, total: partial, byDay: [{ day: '2027-01-02', amount: partial }],
      byFolder: [{ folder: null, name: 'No folder', amount: partial, byEpic: [{ epicId: null, title: 'Chats and cards', amount: partial }] }]
    }))
    await mount()
    expect(screen.getByText('Output tokens').nextElementSibling!.textContent).toBe('30 from 3 of 4 records')
    expect(screen.getByRole('row', { name: /^Jan 2/, hidden: true }).textContent).toBe('Jan 2$2.00 covers 1 of 4 records')
    expect(region('Where it went').querySelector('summary')!.textContent).toBe('No folder $2.00 covers 1 of 4 records')
  })

  it('says so when the period has no records', async () => {
    dm.usage.summary = async () => ok({ ...SUMMARY, total: usageAmount({ records: 0 }), byDay: [], byFolder: [], byModel: [] })
    await mount()
    expect(screen.getByText('No usage recorded for Dec 27 – Jan 2. Turns in Claude, Codex and Skitarii (OMP) chats appear here.')).toBeTruthy()
    expect(screen.queryByRole('region', { name: /^Total/ })).toBeNull()
  })
})

describe('Settings → Usage: reading', () => {
  it('reads the chosen period and drops the answer of an older one that arrives late', async () => {
    const late = deferred<CommandResult<UsageSummary>>()
    await mount()
    summary.mockReturnValueOnce(late.promise)
    choosePeriod('30d')
    await settle()
    summary.mockResolvedValueOnce(ok({ ...SUMMARY, period: 'month', firstDay: '2027-01-01' }))
    choosePeriod('month')
    await settle()
    expect(summary.mock.calls).toEqual([[{ period: '7d' }], [{ period: '30d' }], [{ period: 'month' }]])
    await act(async () => late.resolve(ok({ ...SUMMARY, period: '30d', firstDay: '2026-12-04' })))
    await settle()
    expect(region('Total, Jan 1 – Jan 2')).toBeTruthy()
  })

  it('re-reads on a usage change with no timer, and stops listening when closed', async () => {
    const interval = vi.spyOn(window, 'setInterval')
    await mount()
    expect(interval).not.toHaveBeenCalled()
    await act(async () => changed!())
    await settle()
    expect(summary).toHaveBeenCalledTimes(2)
    expect(allowances).toHaveBeenCalledTimes(2)
    cleanup()
    expect(changed).toBeNull()
  })

  it('keeps the data of a failed re-read beside Try again, which reads once more', async () => {
    await mount()
    summary.mockResolvedValueOnce(failed)
    await act(async () => changed!())
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Could not read the usage. disk gone Still showing Dec 27 – Jan 2.')
    expect(amounts()[0]).toBe('$4.20')
    await click(screen.getByRole('button', { name: 'Try again to read the usage' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(summary).toHaveBeenCalledTimes(3)
  })

  it('offers Try again when nothing was read yet', async () => {
    summary.mockRejectedValueOnce(new Error('pipe closed'))
    allowances.mockResolvedValueOnce(failed)
    await mount()
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual(['Could not read the usage. pipe closed', 'Could not read the allowances. disk gone'])
    await click(screen.getByRole('button', { name: 'Try again to read the allowances' }))
    expect(screen.getByRole('meter')).toBeTruthy()
  })
})

describe('Settings → Usage: allowances', () => {
  it('shows a stale reading with its share left, pace, age and reset', async () => {
    await mount()
    const meter = screen.getByRole('meter', { name: 'Claude 5 Hour' })
    expect(meter.getAttribute('aria-valuenow')).toBe('30')
    expect(meter.getAttribute('aria-valuetext')).toBe('30% left, Low, Ahead of an even pace, as of 3h ago')
    expect({ ...meter.dataset }).toEqual({ level: 'low', pace: 'ahead' })
    expect(within(meter).getByText('as of 3h ago')).toBeTruthy()
    expect(meter.tabIndex).toBe(0)
    expect(document.getElementById(meter.getAttribute('aria-describedby')!)!.textContent).toMatch(/^Resets .+ in 2h$/)
  })

  it('shows no meter for a provider without a reading, and says why', async () => {
    await mount()
    const codex = region('Codex')
    expect(within(codex).queryByRole('meter')).toBeNull()
    expect(codex.textContent).toContain('No current reading. Sign in to Skitarii (OMP) to read allowances.')
  })

  it('shows no pace or age for a fresh window without a reset, and the reason of an unavailable reading', async () => {
    const window = { id: 'openai:7d', label: 'Codex 7 Day', usedFraction: 0.1, measuredAt: NOW }
    allowances.mockResolvedValue(ok([{ ...STALE, status: 'unavailable', windows: [] }, { provider: 'codex', account: 'Account 1', source: 'codex_stream', status: 'ok', measuredAt: NOW, windows: [window] }]))
    await mount()
    expect({ ...screen.getByRole('meter').dataset }).toEqual({ level: 'ok' })
    expect(region('Claude').textContent).toContain('Skitarii (OMP) reported no allowance window for this account.')
  })

  it('names the accounts of a provider with several, and a window within its pace', async () => {
    const even = { ...STALE.windows[0]!, usedFraction: 0.1, measuredAt: NOW }
    allowances.mockResolvedValue(ok([STALE, { ...STALE, account: 'Account 2', plan: undefined, windows: [even] }]))
    await mount()
    expect(within(region('Claude')).getByText('Account 1 · Plan: max')).toBeTruthy()
    expect(within(region('Claude')).getByText('Account 2')).toBeTruthy()
    expect({ ...screen.getAllByRole('meter')[1]!.dataset }).toEqual({ level: 'ok', pace: 'within' })
  })
})

const FRESH: AllowanceReading = { ...STALE, windows: [{ ...STALE.windows[0]!, usedFraction: 0.9, measuredAt: NOW }] }
const refreshFailed = 'Could not read the allowances. disk gone Still showing the last readings.'
const refreshButton = (): HTMLElement => screen.getByRole('button', { name: 'Refresh allowances' })
const shareLeft = (): string | null => screen.getByRole('meter').getAttribute('aria-valuenow')
const push = async (): Promise<void> => {
  await act(async () => changed!())
  await settle()
}

describe('Settings → Usage: refreshing the allowances', () => {
  it('keeps the last readings when Refresh fails, and Try again asks the CLI once more', async () => {
    await mount()
    refreshAllowances.mockResolvedValueOnce(failed)
    await click(screen.getByRole('button', { name: 'Refresh allowances' }))
    expect(screen.getByRole('alert').textContent).toBe('Could not read the allowances. disk gone Still showing the last readings.')
    expect(screen.getByRole('meter')).toBeTruthy()
    await click(screen.getByRole('button', { name: 'Try again to read the allowances' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(refreshAllowances).toHaveBeenCalledTimes(2)
  })

  it('refreshes through the CLI on request, busy meanwhile', async () => {
    await mount()
    const answer = deferred<CommandResult<AllowanceReading[]>>()
    refreshAllowances.mockReturnValueOnce(answer.promise)
    const button = screen.getByRole('button', { name: 'Refresh allowances' }) as HTMLButtonElement
    await click(button)
    expect(button.disabled).toBe(true)
    await act(async () => answer.resolve(ok([{ ...STALE, windows: [{ ...STALE.windows[0]!, usedFraction: 0.9, measuredAt: NOW }] }])))
    await settle()
    expect(button.disabled).toBe(false)
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('10')
  })

  it('shows one alert when the stored readings and the Refresh both fail, and one Refresh clears it', async () => {
    allowances.mockResolvedValue(failed)
    await mount()
    refreshAllowances.mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'no report' } })
    await click(refreshButton())
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual(['Could not read the allowances. no report'])
    await click(screen.getByRole('button', { name: 'Try again to read the allowances' }))
    expect(refreshAllowances).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(shareLeft()).toBe('30')
  })
})

describe('Settings → Usage: a usage change around a Refresh', () => {
  it('says that a Refresh failed when a usage change came while it ran', async () => {
    await mount()
    const answer = deferred<CommandResult<AllowanceReading[]>>()
    refreshAllowances.mockReturnValueOnce(answer.promise)
    await click(refreshButton())
    await push()
    await act(async () => answer.resolve(failed))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(refreshFailed)
    expect(shareLeft()).toBe('30')
  })

  it('keeps the failure of a Refresh through a later usage change, until a Refresh succeeds', async () => {
    await mount()
    refreshAllowances.mockResolvedValueOnce(failed)
    await click(refreshButton())
    await push()
    expect(allowances).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('alert').textContent).toBe(refreshFailed)
    refreshAllowances.mockResolvedValueOnce(ok([FRESH]))
    await click(refreshButton())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(shareLeft()).toBe('10')
  })

  it.each(['before', 'after'])('shows the readings of a Refresh when a change’s own read answers %s it', async (order) => {
    await mount()
    const refreshed = deferred<CommandResult<AllowanceReading[]>>()
    const stored = deferred<CommandResult<AllowanceReading[]>>()
    refreshAllowances.mockReturnValueOnce(refreshed.promise)
    allowances.mockReturnValueOnce(stored.promise)
    await click(refreshButton())
    await push()
    const answers = [() => stored.resolve(ok([STALE])), () => refreshed.resolve(ok([FRESH]))]
    for (const answer of order === 'before' ? answers : answers.reverse()) {
      await act(async () => answer())
      await settle()
    }
    expect(shareLeft()).toBe('10')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Settings → Usage: the focus of Try again', () => {
  const tryAgain = (): HTMLElement => screen.getByRole('button', { name: 'Try again to read the usage' })

  it('keeps the focus on Try again while it reads, then on the Period it leaves behind', async () => {
    await mount()
    summary.mockResolvedValueOnce(failed)
    await act(async () => changed!())
    await settle()
    const answers = [deferred<CommandResult<UsageSummary>>(), deferred<CommandResult<UsageSummary>>()]
    for (const { promise } of answers) summary.mockReturnValueOnce(promise)
    const button = tryAgain()
    button.focus()
    await click(button)
    expect(screen.getByRole('button', { name: 'Reading the usage again…' })).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    await click(button)
    expect(summary).toHaveBeenCalledTimes(3)
    await act(async () => answers[0]!.resolve(failed))
    await settle()
    expect(tryAgain()).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBeNull()
    expect(document.activeElement).toBe(button)
    await click(button)
    await act(async () => answers[1]!.resolve(ok(SUMMARY)))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Period' }))
  })
})

describe('Settings → Usage: the focus of the allowances’ Try again', () => {
  it('moves the focus from the allowances’ Try again to Refresh, and never from elsewhere', async () => {
    allowances.mockResolvedValueOnce(failed)
    await mount()
    const retry = screen.getByRole('button', { name: 'Try again to read the allowances' })
    retry.focus()
    await click(retry)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh allowances' }))
    const period = screen.getByRole('combobox', { name: 'Period' })
    allowances.mockResolvedValueOnce(failed)
    await act(async () => changed!())
    await settle()
    period.focus()
    await click(screen.getByRole('button', { name: 'Try again to read the allowances' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(period)
  })

  it('keeps the focus on Try again while it refreshes the allowances, then on Refresh', async () => {
    await mount()
    refreshAllowances.mockResolvedValueOnce(failed)
    const refresh = screen.getByRole('button', { name: 'Refresh allowances' })
    await click(refresh)
    const answer = deferred<CommandResult<AllowanceReading[]>>()
    refreshAllowances.mockReturnValueOnce(answer.promise)
    const button = screen.getByRole('button', { name: 'Try again to read the allowances' })
    button.focus()
    await click(button)
    expect(screen.getByRole('button', { name: 'Reading the allowances again…' })).toBe(button)
    expect(document.activeElement).toBe(button)
    await act(async () => answer.resolve(ok([STALE])))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(refresh)
  })
})

describe('Settings → Usage: accessibility', () => {
  it('gives every control an accessible name, and keeps each in the tab order', async () => {
    summary.mockResolvedValueOnce(ok(SUMMARY)).mockResolvedValueOnce(failed)
    await mount()
    await act(async () => changed!())
    await settle()
    const controls = [
      ...screen.getAllByRole('combobox'), ...screen.getAllByRole('radio'), ...screen.getAllByRole('button', { hidden: true }), ...screen.getAllByRole('meter'),
      ...document.querySelectorAll<HTMLElement>('summary')
    ]
    // The period, two units, Try again, the epic link, Refresh, the meter, Daily values and two folders.
    expect(controls).toHaveLength(10)
    for (const control of controls) {
      const name = control.getAttribute('aria-label') ?? control.closest('label')?.textContent ?? control.textContent
      expect(name?.trim(), control.outerHTML).toBeTruthy()
      expect(control.tabIndex, control.outerHTML).toBe(0)
    }
  })
})
