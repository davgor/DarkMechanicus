// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/desktop/appearanceSettings'
import { AppHarness } from './__mocks__/appHarness'
import { folderView } from './__mocks__/fixtures'
import { usageAmount } from './__mocks__/idleUsage'
import { settle } from './__mocks__/settle'
import { covered, installHighlights, press } from './privacy/__mocks__/fakeHighlights'

let h: AppHarness
let highlights: Map<string, Set<AbstractRange>>

beforeEach(() => {
  window.localStorage.clear()
  highlights = installHighlights()
  h = new AppHarness()
  h.dm.folders = [folderView({ path: '/Users/sam/alpha', name: 'sam', displayPath: '/Users/sam/alpha' })]
  h.dm.settings.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, privateDetails: true }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function start(): Promise<void> {
  h.mount()
  await settle()
}

const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init)
const palette = () => screen.queryByRole('dialog', { name: 'Command palette' })
const coveredIn = (element: Element) => [...(highlights.get('dm-private') ?? [])]
  .filter(({ startContainer }) => element.contains(startContainer)).length
const unread = () => document.documentElement.hasAttribute('data-private-unread')

async function openPalette(): Promise<void> {
  key({ key: 'k', code: 'KeyK', ctrlKey: true })
  await settle()
}

describe('private details and the palette', () => {
  it('covers its rows; Esc hides a shown detail first and closes the palette next', async () => {
    await start()
    await openPalette()
    const rows = palette()!
    const before = coveredIn(rows)
    expect(before).toBeGreaterThan(0)
    const row = [...rows.querySelectorAll('.palette-title')].find((title) => /\bsam\b/.test(title.textContent ?? ''))!
    await act(async () => { press(row) })
    expect(palette()).not.toBeNull()
    expect(coveredIn(rows)).toBeLessThan(before)
    key({ key: 'Escape' })
    await settle()
    expect(palette()).not.toBeNull()
    expect(coveredIn(rows)).toBe(before)
    key({ key: 'Escape' })
    await settle()
    expect(palette()).toBeNull()
  })

  it('runs Toggle private details from the palette, off and on', async () => {
    await start()
    expect(screen.getByText('Private')).toBeTruthy()
    for (const on of [false, true]) {
      await openPalette()
      fireEvent.change(screen.getByRole('combobox', { name: 'Search commands' }), { target: { value: 'toggle private' } })
      key({ key: 'Enter', code: 'Enter' })
      await settle()
      expect(h.dm.settings.appearance.privateDetails).toBe(on)
      expect(screen.queryByText('Private') !== null).toBe(on)
      expect(highlights.has('dm-private')).toBe(on)
    }
  })
})

describe('private details in Settings → Usage', () => {
  it('covers the paths, names and emails of its rows and tooltips, and no amount, plan or day', async () => {
    const amount = usageAmount({ estimateUsd: 1234.5, tokens: { total: 192168 } })
    h.dm.usage.summary = async ({ period }) => ({
      ok: true,
      data: {
        period, firstDay: '2027-01-02', lastDay: '2027-01-02', total: amount, byDay: [{ day: '2027-01-02', amount }], unavailableHosts: [],
        byFolder: [
          { folder: '/Users/sam/alpha', name: 'sam', amount, byEpic: [{ epicId: 'ep_1', title: 'Mail jo@ex.com', amount }] },
          { folder: '/Users/sam/old', name: '/Users/sam/old', amount, byEpic: [] }
        ],
        byModel: [{ host: 'claude', model: 'claude-opus', amount }]
      }
    })
    h.dm.usage.allowances = async () => ({
      ok: true,
      data: [{
        provider: 'claude', account: 'Account 1', plan: 'max', source: 'omp_usage', status: 'ok', measuredAt: 0,
        windows: [{ id: 'anthropic:5h', label: 'Claude 5 Hour', usedFraction: 0.5, measuredAt: 0 }]
      }]
    })
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await settle()
    const usage = screen.getByRole('region', { name: 'Usage' })
    const inUsage = new Map([...highlights].map(([name, ranges]) => [name, new Set([...ranges].filter(({ startContainer }) => usage.contains(startContainer)))]))
    expect(covered(inUsage)).toEqual(['sam', 'jo@ex.com', '/Users/sam/old'])
    expect([...usage.querySelectorAll<HTMLElement>('summary[title]')].map(({ title }) => title)).toEqual(['[hidden path]', '[hidden path]'])
    expect(usage.querySelector<HTMLElement>('.usage-day')!.title).toBe('Jan 2: $1,234.50')
    expect(usage.textContent).toContain('Plan: max')
  })
})

describe('private details that cannot be read', () => {
  it('covers all text while the settings load, and nothing once the mode is known to be off', async () => {
    h.dm.settings.appearance = DEFAULT_APPEARANCE_SETTINGS
    h.mount()
    expect(unread()).toBe(true)
    await settle()
    expect(unread()).toBe(false)
    expect(highlights.has('dm-private')).toBe(false)
  })

  it('covers all text when the settings cannot be read, until a retry or the person asks to see it', async () => {
    vi.spyOn(h.dm.settings, 'getAppearance').mockResolvedValue({ ok: false, error: { code: 'internal', message: 'no' } })
    await start()
    expect(unread()).toBe(true)
    expect(covered(highlights).join('|')).toContain('FOLDERS')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(unread()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Show all text' }))
    expect(highlights.has('dm-private')).toBe(false)
    key({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true })
    await settle()
    expect(unread()).toBe(true)
  })
})

describe('private details whose owner cannot be read', () => {
  it('covers all text while the mode is on and the home folder is being read or cannot be', async () => {
    const read = vi.spyOn(h.dm.settings, 'getPrivacyContext').mockReturnValueOnce(new Promise(() => undefined))
    read.mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'no' } })
    await start()
    expect(unread()).toBe(true)
    expect(screen.getByText(/your home folder and user name could not be read/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(unread()).toBe(false)
    expect(covered(highlights)).toContain('sam')
    expect(covered(highlights).join('|')).not.toContain('FOLDERS')
  })

  it('can be turned off when the home folder cannot be read', async () => {
    vi.spyOn(h.dm.settings, 'getPrivacyContext').mockRejectedValue(new Error('no'))
    await start()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off Private details' }))
    await settle()
    expect(h.dm.settings.appearance.privateDetails).toBe(false)
    expect(highlights.has('dm-private')).toBe(false)
  })

  it('leaves nothing covered when the mode is off and the home folder cannot be read', async () => {
    h.dm.settings.appearance = DEFAULT_APPEARANCE_SETTINGS
    vi.spyOn(h.dm.settings, 'getPrivacyContext').mockRejectedValue(new Error('no'))
    await start()
    expect(unread()).toBe(false)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})

describe('the full name, when it could not be read at first', () => {
  const nameless = { ok: true as const, data: { homeDir: '/Users/sam', userName: 'sam', fullName: '' } }
  const toggle = async () => {
    key({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true })
    await settle()
  }

  it('is read again each time the mode is turned on, until it is known', async () => {
    h.dm.settings.appearance = DEFAULT_APPEARANCE_SETTINGS
    h.dm.folders = [folderView({ path: '/work/a', name: 'Sam Vimes', displayPath: '/work/a' })]
    const read = vi.spyOn(h.dm.settings, 'getPrivacyContext').mockResolvedValueOnce(nameless).mockResolvedValueOnce(nameless)
    await start()
    await toggle()
    expect(read).toHaveBeenCalledTimes(2)
    expect(covered(highlights)).not.toContain('Sam Vimes')
    await toggle()
    await toggle()
    expect(read).toHaveBeenCalledTimes(3)
    expect(covered(highlights)).toContain('Sam Vimes')
    await toggle()
    await toggle()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('ignores a reply, or a failure, to a question that was asked again meanwhile', async () => {
    h.dm.folders = [folderView({ path: '/work/a', name: 'Sam Vimes', displayPath: '/work/a' })]
    const replies: { resolve(value: typeof nameless): void; reject(error: Error): void }[] = []
    vi.spyOn(h.dm.settings, 'getPrivacyContext').mockImplementation(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }) }))
    await start()
    expect(replies).toHaveLength(2)
    replies[0]!.reject(new Error('late'))
    await settle()
    expect(screen.queryByText(/could not be read/)).toBeNull()
    await toggle()
    await toggle()
    replies[1]!.resolve({ ok: true, data: { homeDir: '/Users/old', userName: 'old', fullName: 'Old Name' } })
    await settle()
    expect(unread()).toBe(true)
    replies.at(-1)!.resolve({ ok: true, data: { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' } })
    await settle()
    expect(covered(highlights)).toContain('Sam Vimes')
  })
})

describe('an engine without highlights', () => {
  it('hides all text, shows no badge and says so, until the mode is turned off', async () => {
    vi.stubGlobal('CSS', {})
    await start()
    expect(screen.queryByText('Private')).toBeNull()
    expect(screen.getByText(/could not be covered, so all text is hidden/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(document.documentElement.hasAttribute('data-private-blind')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Turn off Private details' }))
    await settle()
    expect(document.documentElement.hasAttribute('data-private-blind')).toBe(false)
    expect(h.dm.settings.appearance.privateDetails).toBe(false)
  })
})
