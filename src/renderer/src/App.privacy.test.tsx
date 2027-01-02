// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/desktop/appearanceSettings'
import { AppHarness } from './__mocks__/appHarness'
import { folderView } from './__mocks__/fixtures'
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
    expect(covered(highlights).join('|')).toContain('Folders')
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
    expect(covered(highlights).join('|')).not.toContain('Folders')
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
