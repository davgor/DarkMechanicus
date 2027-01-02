// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TelegramOptions, TelegramStatus } from '../../shared/desktop/api'
import { AppHarness } from './__mocks__/appHarness'
import { EPIC_A, epicDetail, epicSummary, folderView, storageStatus } from './__mocks__/fixtures'
import { settle } from './__mocks__/settle'
import { DESKTOP_LOCK_NOTE } from './agentChat/useDesktopControlOwners'

let h: AppHarness

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
  h.rememberEpicsTab('/a')
  h.dm.folders = [folderView({ path: '/a', name: 'alpha', displayPath: '~/code/alpha' })]
})

afterEach(cleanup)

const sidebar = (): ReturnType<typeof within> => within(screen.getByRole('complementary', { name: 'Tracked folders' }))

async function start(): Promise<void> {
  h.mount()
  await settle()
}

describe('App footer status', () => {
  it('shows MCP sessions and export state from the storage status', async () => {
    h.statuses['/a'] = storageStatus({ sessions: { active: 3, byRole: { desktop: 1, orchestrator: 2 } }, uncommittedRecordFiles: 3 })
    await start()
    expect(sidebar().getByText('MCP')).toBeTruthy()
    expect(sidebar().getByText('2 agent sessions · stdio')).toBeTruthy()
    expect(sidebar().getByText('Exported · 3 files uncommitted')).toBeTruthy()
  })

  it('shows a pending save and a failed export', async () => {
    h.statuses['/a'] = storageStatus({ outbox: { pending: 1, failed: 0, lastError: null } })
    await start()
    expect(sidebar().getByText('Save pending')).toBeTruthy()
    cleanup()
    h.statuses['/a'] = storageStatus({ outbox: { pending: 0, failed: 1, lastError: 'disk full' } })
    await start()
    expect(sidebar().getByText('Export failed')).toBeTruthy()
  })

  it('shows the status of the selected folder only', async () => {
    h.dm.folders = [...h.dm.folders, folderView({ path: '/setup', name: 'setup', displayPath: '~/setup', initialized: false })]
    h.statuses['/a'] = storageStatus({ uncommittedRecordFiles: 3 })
    await start()
    expect(sidebar().getByText('Exported · 3 files uncommitted')).toBeTruthy()
    fireEvent.click(sidebar().getByRole('button', { name: 'Setup required' }))
    await settle()
    expect(sidebar().getByText('Not initialized')).toBeTruthy()
    expect(sidebar().queryByRole('button', { name: 'Flush' })).toBeNull()
  })
})

describe('App flush', () => {
  it('flushes the selected folder and confirms', async () => {
    h.dm.responses.flushPortableState = { flushed: 2, failed: 0, errors: [] }
    await start()
    fireEvent.click(sidebar().getByRole('button', { name: 'Flush' }))
    await settle()
    expect(h.dm.callsOf('flushPortableState').map((call) => call.folder)).toEqual(['/a'])
    expect(screen.getByText('Exported 2 pending changes.')).toBeTruthy()
  })

  it('is busy while flushing and refreshes the status afterwards', async () => {
    const gate = h.dm.holdNext('flushPortableState')
    h.dm.responses.flushPortableState = { flushed: 1, failed: 0, errors: [] }
    await start()
    const statusCalls = h.dm.callsOf('getStorageStatus').length
    fireEvent.click(sidebar().getByRole('button', { name: 'Flush' }))
    await settle()
    expect((sidebar().getByRole('button', { name: 'Flush' }) as HTMLButtonElement).disabled).toBe(true)
    gate.resolve()
    await settle()
    expect((sidebar().getByRole('button', { name: 'Flush' }) as HTMLButtonElement).disabled).toBe(false)
    expect(h.dm.callsOf('getStorageStatus').length).toBeGreaterThan(statusCalls)
  })

  it('reports a flush failure as an error toast', async () => {
    h.dm.failures.flushPortableState = { code: 'internal', message: 'Could not write records' }
    await start()
    fireEvent.click(sidebar().getByRole('button', { name: 'Flush' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toContain('Could not write records')
  })
})

describe('App reconcile', () => {
  const changed = storageStatus({ branch: { recorded: 'main', current: 'feature/x', changed: true, repository: true } })

  it('warns after a branch change and reconciles on request', async () => {
    h.statuses['/a'] = changed
    h.dm.responses.reconcileRepository = { imported: ['a'], unchanged: [], conflicts: [], profileConflicts: [], rejected: [], branchChanged: true, pausedRuns: [] }
    await start()
    expect(sidebar().getByText('Branch changed: main → feature/x')).toBeTruthy()
    fireEvent.click(sidebar().getByRole('button', { name: 'Reconcile' }))
    await settle()
    expect(h.dm.callsOf('reconcileRepository').map((call) => call.folder)).toEqual(['/a'])
    expect(screen.getByText('Reconciled. 1 record imported.')).toBeTruthy()
  })

  it('shows no warning while the branch matches', async () => {
    await start()
    expect(sidebar().queryByText(/Branch changed/)).toBeNull()
  })
})

describe('App creating epics', () => {
  it('creates an epic from the folder home and opens it', async () => {
    h.dm.handlers.createEpic = () => {
      h.epics['/a'] = [epicSummary({ id: EPIC_A, title: 'Ship it', status: 'backlog' })]
      return epicDetail({ id: EPIC_A, title: 'Ship it' })
    }
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'New epic' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Ship it' } })
    fireEvent.change(screen.getByLabelText('Success criteria'), { target: { value: '- works\n- tested' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create epic' }))
    await settle()
    expect(h.dm.callsOf('createEpic').map((call) => call.input)).toEqual([
      { title: 'Ship it', successCriteria: ['works', 'tested'] }
    ])
    expect(screen.getByTestId('epic-stub').textContent).toBe(`alpha|${EPIC_A}|1`)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sidebar().getByRole('button', { name: /Ship it/ }).getAttribute('aria-current')).toBe('true')
  })

  it('keeps the dialog open and shows the reason when creation fails', async () => {
    h.dm.failures.createEpic = { code: 'invalid_input', message: 'Title is not allowed' }
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'New epic' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create epic' }))
    await settle()
    expect(screen.getByRole('dialog', { name: 'New epic' })).toBeTruthy()
    expect(screen.getByText('Title is not allowed')).toBeTruthy()
  })
})

describe('App updates', () => {
  it('checks for updates from the footer', async () => {
    await start()
    fireEvent.click(sidebar().getByRole('button', { name: 'Check for updates' }))
    expect(h.autoUpdate.checks).toBe(1)
  })

  it('keeps the update banner mounted and offers a restart once downloaded', async () => {
    await start()
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()
    act(() => h.autoUpdate.emit({ phase: 'downloaded', currentVersion: '0.4.0', availableVersion: '0.5.0' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(h.autoUpdate.installs).toBe(1)
  })

  it('locks Restart now with the note while desktop control is on, and lifts it when control ends (dc-lock-ui)', async () => {
    await start()
    act(() => h.autoUpdate.emit({ phase: 'downloaded', currentVersion: '0.4.0', availableVersion: '0.5.0' }))
    const restart = screen.getByRole('button', { name: 'Restart now' }) as HTMLButtonElement
    const banner = restart.closest<HTMLElement>('.update-banner')!
    act(() => h.dm.agentChat.emit({ type: 'desktop_control', folder: '/a', chatId: 'chat_owner', phase: 'active' }))
    expect(restart.disabled).toBe(true)
    expect(within(banner).getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    act(() => h.dm.agentChat.emit({ type: 'desktop_control', folder: '/a', chatId: 'chat_owner', phase: 'off' }))
    expect(restart.disabled).toBe(false)
    expect(within(banner).queryByRole('note')).toBeNull()
    fireEvent.click(restart)
    expect(h.autoUpdate.installs).toBe(1)
  })

  it('shows a version label next to the brand that follows the app version', async () => {
    await start()
    expect(sidebar().getByLabelText('Application version 0.4.0').textContent).toBe('v0.4.0')
    act(() => h.autoUpdate.emit({ phase: 'idle', currentVersion: '0.5.0' }))
    expect(sidebar().getByLabelText('Application version 0.5.0').textContent).toBe('v0.5.0')
  })
})

describe('App GitHub account', () => {
  it('shows the signed-out footer and follows a sign-in from main', async () => {
    await start()
    expect(sidebar().getByRole('button', { name: 'Sign in to GitHub' })).toBeTruthy()
    act(() => h.github.changeAccount({ login: 'octocat', name: 'Mona' }))
    expect(sidebar().getByText('@octocat')).toBeTruthy()
  })
})

describe('footer notification controls', () => {
  it('remembers collapse across mounts and pairs the bot without rendering credentials', async () => {
    await start()
    fireEvent.click(sidebar().getByRole('button', { name: /Collapse footer/ }))
    expect(sidebar().queryByText('Notifications')).toBeNull()
    cleanup()
    await start()
    expect(sidebar().queryByText('Notifications')).toBeNull()
    fireEvent.click(sidebar().getByRole('button', { name: /Expand footer/ }))
    fireEvent.click(sidebar().getByRole('button', { name: 'Notifications' }))
    await settle()
    const modal = within(screen.getByRole('dialog', { name: 'Notifications' }))
    expect(modal.getByText('Connect your bot to receive agent questions.')).toBeTruthy()
    fireEvent.click(modal.getByRole('button', { name: 'Pair from clipboard' }))
    await settle()
    expect(modal.getByText('/start pair-code')).toBeTruthy()
    expect(modal.getByText('Token configured, awaiting pairing')).toBeTruthy()
    fireEvent.click(modal.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    let enabled = true
    h.dm.setTelegramEnabled = async value => { enabled = value }
    h.dm.telegramStatus = async () => ({ configured: true, enabled, paired: true, issue: '', preview: 'masked', events: { blocking: true, agent: true } })
    fireEvent.click(sidebar().getByRole('button', { name: 'Notifications' }))
    await settle()
    expect(screen.getByText('Recipient paired')).toBeTruthy()
    expect(screen.queryByText('/start pair-code')).toBeNull()
    const toggle = screen.getByRole('switch', { name: 'Telegram notifications' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    await settle()
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })
})

describe('App folder home storage card', () => {
  const storage = (): ReturnType<typeof within> => within(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('region', { name: 'Storage' }))

  it('flushes and reconciles the open folder, and says what came of each', async () => {
    h.dm.responses.flushPortableState = { flushed: 2, failed: 0, errors: [] }
    h.dm.responses.reconcileRepository = { imported: ['a'], unchanged: [], conflicts: [], profileConflicts: [], rejected: [], branchChanged: false, pausedRuns: [] }
    await start()
    fireEvent.click(storage().getByRole('button', { name: 'Flush' }))
    await settle()
    expect(h.dm.callsOf('flushPortableState').map((call) => call.folder)).toEqual(['/a'])
    expect(h.dm.callsOf('reconcileRepository')).toEqual([])
    expect(screen.getByText('Exported 2 pending changes.')).toBeTruthy()
    fireEvent.click(storage().getByRole('button', { name: 'Reconcile' }))
    await settle()
    expect(h.dm.callsOf('reconcileRepository').map((call) => call.folder)).toEqual(['/a'])
    expect(screen.getByText('Reconciled. 1 record imported.')).toBeTruthy()
  })

  it('settles an epic records conflict on the side the person keeps', async () => {
    h.statuses['/a'] = storageStatus({ conflicts: [{ epicId: EPIC_A, message: 'edited on two machines', resolvable: true }] })
    h.dm.responses.resolveEpicConflict = { epicId: EPIC_A, kept: 'local', abandonedRevisionIds: [], error: null }
    await start()
    fireEvent.click(storage().getByRole('button', { name: 'Write local' }))
    await settle()
    expect(h.dm.callsOf('resolveEpicConflict').map(({ folder, input }) => [folder, input])).toEqual([['/a', { epicId: EPIC_A, keep: 'local' }]])
    expect(screen.getByText("Wrote this machine's records of the epic over the tracked ones.")).toBeTruthy()
  })
})

const STORED: TelegramStatus = { configured: true, enabled: true, paired: true, issue: '', preview: 'generic', events: { blocking: false, agent: true } }

async function openDialog(): Promise<void> {
  await start()
  fireEvent.click(sidebar().getByRole('button', { name: 'Notifications' }))
  await settle()
}
const radio = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>('radio', { name })
const box = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>('checkbox', { name })
const group = (name: string): HTMLFieldSetElement => screen.getByRole<HTMLFieldSetElement>('group', { name })

/** A promise the test settles by hand. */
function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('footer Telegram options', () => {
  it('shows the stored options and saves the full object on each change', async () => {
    const saved: TelegramOptions[] = []
    let status = STORED
    h.dm.telegramStatus = async () => status
    h.dm.setTelegramOptions = async (options) => { saved.push(options); status = { ...status, ...options } }
    await openDialog()
    expect(screen.getByRole('dialog').textContent).toContain('Telegram also receives blocking events and agent notices.')
    expect(group('Preview').disabled).toBe(false)
    expect([radio('Masked preview').checked, radio('Generic only').checked]).toEqual([false, true])
    expect([box('Blocking events').checked, box('Agent notices').checked]).toEqual([false, true])
    fireEvent.click(box('Agent notices'))
    await settle()
    fireEvent.click(radio('Masked preview'))
    await settle()
    expect(saved).toEqual([
      { preview: 'generic', events: { blocking: false, agent: false } },
      { preview: 'masked', events: { blocking: false, agent: false } }
    ])
    expect([radio('Masked preview').checked, box('Agent notices').checked]).toEqual([true, false])
  })

  it('disables the controls until a recipient is paired', async () => {
    await openDialog()
    expect([group('Preview').disabled, group('Categories').disabled]).toEqual([true, true])
    expect([radio('Masked preview').checked, box('Blocking events').checked, box('Agent notices').checked]).toEqual([true, true, true])
  })

})

describe('footer Telegram options while saving', () => {
  afterEach(() => vi.useRealTimers())

  it('is not undone by a status refresh during or across a save', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let status = STORED
    let held: Promise<TelegramStatus> | undefined
    h.dm.telegramStatus = () => held ?? Promise.resolve(status)
    const save = deferred()
    h.dm.setTelegramOptions = () => save.promise
    await openDialog()
    fireEvent.click(box('Agent notices'))
    await act(() => vi.advanceTimersByTimeAsync(2000))
    expect(box('Agent notices').checked).toBe(false)
    const stale = deferred<TelegramStatus>()
    held = stale.promise
    await act(() => vi.advanceTimersByTimeAsync(2000))
    status = { ...STORED, events: { blocking: false, agent: false } }
    held = undefined
    await act(async () => save.resolve())
    await act(async () => stale.resolve(STORED))
    expect(box('Agent notices').checked).toBe(false)
  })

  it('keeps the newest choice shown until every overlapping save has finished', async () => {
    h.dm.telegramStatus = async () => STORED
    const saves: ReturnType<typeof deferred<void>>[] = []
    h.dm.setTelegramOptions = () => { saves.push(deferred()); return saves.at(-1)!.promise }
    await openDialog()
    fireEvent.click(box('Agent notices'))
    fireEvent.click(box('Blocking events'))
    await act(async () => saves[0].resolve())
    expect([box('Blocking events').checked, box('Agent notices').checked]).toEqual([true, false])
    await act(async () => saves[1].resolve())
    expect([box('Blocking events').checked, box('Agent notices').checked]).toEqual([true, false])
  })

  it('reports a failed save and shows the stored value again', async () => {
    h.dm.telegramStatus = async () => STORED
    h.dm.setTelegramOptions = async () => { throw new Error('no store') }
    await openDialog()
    fireEvent.click(box('Agent notices'))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Could not save Telegram settings.')
    expect(box('Agent notices').checked).toBe(true)
  })
})
