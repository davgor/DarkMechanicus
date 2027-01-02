// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_COMMANDS } from '../../../shared/keyboard/catalog'
import { keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { AppHarness } from '../__mocks__/appHarness'
import { settle } from '../__mocks__/settle'
import { KeyboardProvider, useSaveKeymap } from './KeyboardProvider'
import { ShortcutHelp } from './ShortcutHelp'

const CTRL_SLASH = { key: '/', code: 'Slash', ctrlKey: true }

let app: AppHarness
/** The text of each element scrolled into view, oldest first. */
let scrolled: Array<string | null>

beforeEach(() => {
  app = new AppHarness()
  scrolled = []
  // jsdom has no scrollIntoView.
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
    scrolled.push(this.textContent)
  }
})

afterEach(() => {
  cleanup()
  delete (Element.prototype as Partial<Element>).scrollIntoView
  vi.restoreAllMocks()
})

async function press(key: object): Promise<void> {
  fireEvent.keyDown(window, key)
  await settle()
}

const help = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })

/** What the overlay lists: each group's commands with their keys. */
function listed(): Record<string, Record<string, string[]>> {
  return Object.fromEntries(within(help()!).getAllByRole('region').map((group) => [
    group.getAttribute('aria-label'),
    Object.fromEntries(within(group).getAllByRole('listitem').map((item) => [
      item.firstElementChild!.textContent, [...item.querySelectorAll('kbd')].map((key) => key.textContent)
    ]))
  ]))
}

describe('the shortcut help overlay', () => {
  it('opens on Ctrl+/ and lists the commands that have a key, grouped', async () => {
    app.mount()
    await settle()
    await press(CTRL_SLASH)
    expect(listed()).toEqual({
      Navigation: { 'Command palette': ['Ctrl+K', 'Ctrl+Shift+K'], 'Show keyboard shortcuts': ['Ctrl+/'], 'Open settings': ['Ctrl+,'] },
      'Agent tabs': { 'Next agent tab': ['Ctrl+Tab'], 'Previous agent tab': ['Ctrl+Shift+Tab'] },
      View: { 'Toggle private details': ['Ctrl+Alt+P'] }
    })
  })

  it('opens on ⌘/ on macOS, with the keys as macOS writes them', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    app.mount()
    await settle()
    await press({ key: '/', code: 'Slash', metaKey: true })
    expect(listed().View).toEqual({ 'Toggle private details': ['⌥⌘P'] })
  })

  it('lists the installed keys, not the catalog keys', async () => {
    app.dm.settings.keymap = toSavedKeymap({
      'commands.palette': [keyChord('K', { ctrl: true, alt: true })], 'chat.new': [keyChord('N', { alt: true })], 'privacy.toggle': null
    })
    app.mount()
    await settle()
    await press(CTRL_SLASH)
    const groups = listed()
    expect(groups.Navigation).toMatchObject({ 'Command palette': ['Ctrl+Alt+K'], 'New chat': ['Alt+N'] })
    expect(groups.View).toBeUndefined()
  })

  it('closes with Esc and with Close', async () => {
    app.mount()
    await settle()
    await press(CTRL_SLASH)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape', code: 'Escape' })
    expect(help()).toBeNull()
    await press(CTRL_SLASH)
    fireEvent.click(within(help()!).getByRole('button', { name: 'Close' }))
    expect(help()).toBeNull()
  })
})

describe('the shortcut help overlay while the keymap changes', () => {
  let save: ReturnType<typeof useSaveKeymap>

  function Saver(): null {
    save = useSaveKeymap()
    return null
  }

  it('says so once no command has a key', async () => {
    render(<KeyboardProvider><Saver /><ShortcutHelp onOpenKeyboardSettings={() => undefined} /></KeyboardProvider>)
    await settle()
    await press(CTRL_SLASH)
    await act(async () => void (await save(() => toSavedKeymap(Object.fromEntries(KEYBOARD_COMMANDS.map(({ id }) => [id, null]))))))
    expect(within(help()!).getByText('No command has a key.')).toBeTruthy()
    expect(within(help()!).queryByRole('region')).toBeNull()
  })
})

describe('opening Settings → Keyboard', () => {
  it('Change keys… closes the help and opens Settings scrolled to Keyboard, held there while the screen still loads', async () => {
    app.mount()
    await settle()
    await press(CTRL_SLASH)
    fireEvent.click(within(help()!).getByRole('button', { name: 'Change keys…' }))
    await settle()
    expect(help()).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Keyboard' }))
    // Once on opening, and again after the sections above it loaded.
    expect(scrolled.length).toBeGreaterThan(1)
    expect(new Set(scrolled)).toEqual(new Set(['Keyboard']))
  })

  it('stays where the person went once they scroll, and is not asked for again by Open settings', async () => {
    app.dm.settings.keymap = toSavedKeymap({ 'settings.keyboard': [keyChord('J', { alt: true })] })
    app.mount()
    await settle()
    await press({ key: 'j', code: 'KeyJ', altKey: true })
    const before = scrolled.length
    expect(before).toBeGreaterThan(0)
    fireEvent.wheel(window)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter commands' }), { target: { value: 'theme' } })
    await settle()
    await press({ key: ',', code: 'Comma', ctrlKey: true })
    expect(scrolled).toHaveLength(before)
    await act(async () => void fireEvent.keyDown(window, { key: 'j', code: 'KeyJ', altKey: true }))
    expect(scrolled.length).toBeGreaterThan(before)
  })
})
