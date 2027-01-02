// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_COMMANDS, type KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { keyChord, type KeyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { AppHarness } from '../__mocks__/appHarness'
import { FakeDm } from '../__mocks__/fakeDm'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { ToastProvider } from '../app/toasts'
import { KeyboardProvider, useCommand } from '../keyboard/KeyboardProvider'
import { KeyboardSettings } from './KeyboardSettings'

const CTRL_K = { key: 'k', code: 'KeyK', ctrlKey: true }
const CTRL_ALT_K = { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true }
const CTRL_C = { key: 'c', code: 'KeyC', ctrlKey: true }
const CTRL_COMMA = { key: ',', code: 'Comma', ctrlKey: true }
const CTRL_SLASH = { key: '/', code: 'Slash', ctrlKey: true }
const ESCAPE = { key: 'Escape', code: 'Escape' }

const PALETTE_KEYS = [keyChord('K', { ctrl: true }), keyChord('K', { ctrl: true, shift: true })]
const ALT_K = keyChord('K', { ctrl: true, alt: true })

let dm: FakeDm
/** Stand-ins for the surfaces the commands open; the palette itself is another ticket's. */
const opened = { 'commands.palette': vi.fn(), 'settings.open': vi.fn(), 'help.shortcuts': vi.fn() }

function Opens({ id }: { id: keyof typeof opened }): null {
  useCommand(id, opened[id])
  return null
}

beforeEach(() => {
  dm = new FakeDm()
  window.dm = dm
  for (const open of Object.values(opened)) open.mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function mount(overrides: Partial<Record<KeyboardCommandId, KeyChord[] | null>> = {}): Promise<void> {
  dm.settings.keymap = toSavedKeymap(overrides)
  render(
    <ToastProvider scheduler={new ManualScheduler()}>
      <KeyboardProvider>
        <Opens id="commands.palette" /><Opens id="settings.open" /><Opens id="help.shortcuts" />
        <KeyboardSettings />
      </KeyboardProvider>
    </ToastProvider>
  )
  await settle()
}

const row = (label: string): HTMLElement => screen.getByText(label, { selector: '.keyboard-command-label' }).closest('li')!
const keysOf = (label: string): string[] => [...row(label).querySelectorAll('kbd')].map((key) => key.textContent ?? '')
const rows = (): string[] => [...document.querySelectorAll('.keyboard-command-label')].map((label) => label.textContent ?? '')
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement

async function click(name: string): Promise<void> {
  const target = button(name)
  target.focus()
  fireEvent.click(target)
  await settle()
}

/** Presses Add key on a command, then the key, as the focused button receives it. */
async function record(label: string, key: object): Promise<void> {
  await click(`Add key to ${label}`)
  fireEvent.keyDown(document.activeElement!, key)
  await settle()
}

describe('Settings → Keyboard: the list', () => {
  it('lists every catalog command with its installed keys', async () => {
    await mount({ 'settings.open': [ALT_K], 'help.shortcuts': null })
    expect(rows()).toEqual(KEYBOARD_COMMANDS.map((command) => command.label))
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
    expect(keysOf('Open settings')).toEqual(['Ctrl+Alt+K'])
    expect(within(row('Show keyboard shortcuts')).getByText('No key')).toBeTruthy()
  })

  it('filters by label, search word and key', async () => {
    await mount()
    const filter = (value: string): string[] => {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Filter commands' }), { target: { value } })
      return rows()
    }
    expect(filter('agent TAB')).toEqual(['Next agent tab', 'Previous agent tab'])
    expect(filter('preferences')).toEqual(['Open settings'])
    expect(filter('ctrl+alt+p')).toEqual(['Toggle private details'])
    expect(filter('nothing like this')).toEqual([])
    expect(screen.getByText('No command matches.')).toBeTruthy()
  })

  it('offers Retry when the keymap cannot be read, and shows no keys to change until then', async () => {
    vi.spyOn(dm.settings, 'getKeymap').mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    await mount()
    expect(screen.getByRole('alert').textContent).toContain('Could not load the keyboard settings. disk gone')
    expect(rows()).toEqual([])
    await click('Retry')
    expect(rows()).toHaveLength(KEYBOARD_COMMANDS.length)
  })
})

describe('Settings → Keyboard: recording a key', () => {
  it('saves the recorded key, and the command opens with it at once', async () => {
    await mount()
    await record('Command palette', CTRL_ALT_K)
    expect(opened['commands.palette']).not.toHaveBeenCalled()
    expect(dm.settings.savedKeymap).toEqual([toSavedKeymap({ 'commands.palette': [...PALETTE_KEYS, ALT_K] })])
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K', 'Ctrl+Alt+K'])
    fireEvent.keyDown(window, CTRL_ALT_K)
    expect(opened['commands.palette']).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Ctrl+,', CTRL_COMMA, 'settings.open'],
    ['Ctrl+/', CTRL_SLASH, 'help.shortcuts']
  ] as const)('hands %s, a bound key, to the recorder and not to its command', async (label, press, id) => {
    await mount()
    await click('Add key to New chat')
    expect(fireEvent.keyDown(document.activeElement!, press)).toBe(false)
    await settle()
    expect(opened[id]).not.toHaveBeenCalled()
    expect(within(row('New chat')).getByRole('alert').textContent).toContain(`${label} is already used by`)
    fireEvent.keyDown(window, press)
    expect(opened[id]).toHaveBeenCalledTimes(1)
  })
})

describe('Settings → Keyboard: what the recorder ignores, refuses and cancels on', () => {
  it('waits while only a modifier or a repeat comes in, and refuses a key no command can have', async () => {
    await mount()
    await click('Add key to New chat')
    fireEvent.keyDown(document.activeElement!, { key: 'Control', code: 'ControlLeft', ctrlKey: true })
    fireEvent.keyDown(document.activeElement!, { ...CTRL_ALT_K, repeat: true })
    expect(screen.getByRole('status').textContent).toBe('Press the new key. Esc cancels.')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp', code: 'ArrowUp', ctrlKey: true })
    expect(within(row('New chat')).getByRole('alert').textContent).toContain('That key cannot be used.')
    expect(dm.settings.savedKeymap).toEqual([])
  })

  it.each([
    ['Esc', () => fireEvent.keyDown(document.activeElement!, ESCAPE)],
    ['a second press of the button', () => fireEvent.click(button('Cancel adding a key to New chat'))],
    ['leaving the button', () => fireEvent.blur(button('Cancel adding a key to New chat'))]
  ])('cancels with %s, and the keys run commands again', async (_how, cancel) => {
    await mount()
    await click('Add key to New chat')
    cancel()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.keyDown(window, CTRL_K)
    expect(opened['commands.palette']).toHaveBeenCalledTimes(1)
    expect(dm.settings.savedKeymap).toEqual([])
    expect(within(row('New chat')).queryByRole('alert')).toBeNull()
  })

  it('takes at most four keys for a command', async () => {
    await mount({ 'chat.new': ['1', '2', '3', '4'].map((key) => keyChord(key, { ctrl: true })) })
    expect(button('Add key to New chat').disabled).toBe(true)
  })
})

describe('Settings → Keyboard: refusals', () => {
  it.each([
    ['a reserved key', CTRL_C, 'Ctrl+C is reserved for Copy.'],
    ['a key without a modifier', { key: 'k', code: 'KeyK' }, 'K needs a modifier key (⌘, Ctrl or Alt).'],
    ['a key the command already has', CTRL_K, 'Ctrl+K is already a key of Command palette.']
  ])('refuses %s with the reason, offers no Move and saves nothing', async (_case, press, reason) => {
    await mount()
    await record('Command palette', press)
    expect(within(row('Command palette')).getByRole('alert').textContent).toBe(reason)
    expect(screen.queryByRole('button', { name: /^Move from/ })).toBeNull()
    expect(dm.settings.savedKeymap).toEqual([])
  })

  it('offers Move for a clash, and moving frees the other command in the same save', async () => {
    await mount()
    await record('New chat', CTRL_K)
    expect(within(row('New chat')).getByRole('alert').textContent).toBe('Ctrl+K is already used by Command palette.')
    expect(dm.settings.savedKeymap).toEqual([])
    await click('Move from Command palette')
    expect(dm.settings.savedKeymap).toEqual([toSavedKeymap({ 'commands.palette': [PALETTE_KEYS[1]!], 'chat.new': [PALETTE_KEYS[0]!] })])
    expect(keysOf('Command palette')).toEqual(['Ctrl+Shift+K'])
    expect(keysOf('New chat')).toEqual(['Ctrl+K'])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(button('Add key to New chat'))
    fireEvent.keyDown(window, CTRL_K)
    expect(opened['commands.palette']).not.toHaveBeenCalled()
  })

  it('leaves a command whose only key was moved without keys', async () => {
    await mount()
    await record('New chat', CTRL_COMMA)
    await click('Move from Open settings')
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'settings.open': null, 'chat.new': [keyChord(',', { ctrl: true })] }))
  })

  it('drops the refusal once the other command gave the key up', async () => {
    await mount()
    await record('New chat', CTRL_COMMA)
    await click('Remove Ctrl+, from Open settings')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers no Move while two other commands hold the key, as moving it from one would not free it', async () => {
    await mount({ 'chat.new': [ALT_K], 'theme.next': [ALT_K] })
    await record('Track a folder', CTRL_ALT_K)
    expect(within(row('Track a folder')).getByRole('alert').textContent).toContain('Ctrl+Alt+K is already used by')
    expect(screen.queryByRole('button', { name: /^Move from/ })).toBeNull()
  })
})

describe('Settings → Keyboard: saving', () => {
  it('makes one change at a time, so a second press cannot undo the first', async () => {
    await mount()
    let answer: () => void = () => undefined
    const set = vi.spyOn(dm.settings, 'setKeymap').mockImplementationOnce((next) => new Promise((resolve) => {
      answer = () => resolve({ ok: true, data: next })
    }))
    await click('Remove Ctrl+K from Command palette')
    await click('Remove Ctrl+, from Open settings')
    expect(set).toHaveBeenCalledTimes(1)
    await act(async () => answer())
    expect(keysOf('Command palette')).toEqual(['Ctrl+Shift+K'])
    expect(keysOf('Open settings')).toEqual(['Ctrl+,'])
    await click('Remove Ctrl+, from Open settings')
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'commands.palette': [PALETTE_KEYS[1]!], 'settings.open': null }))
  })

  it('keeps the old keys and reports when main refuses the save or cannot be reached', async () => {
    await mount()
    dm.settings.failures.push({ code: 'internal', message: 'The disk is full.' })
    await record('Command palette', CTRL_ALT_K)
    expect(screen.getByText('The disk is full.')).toBeTruthy()
    vi.spyOn(dm.settings, 'setKeymap').mockRejectedValueOnce(new Error('main is gone'))
    await record('Command palette', CTRL_ALT_K)
    expect(screen.getByText('main is gone')).toBeTruthy()
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
    fireEvent.keyDown(window, CTRL_ALT_K)
    expect(opened['commands.palette']).not.toHaveBeenCalled()
  })
})

describe('Settings → Keyboard: removing and resetting', () => {
  it('removes one key, then the last one, and resets the row to its catalog keys', async () => {
    await mount()
    await click('Remove Ctrl+K from Command palette')
    expect(keysOf('Command palette')).toEqual(['Ctrl+Shift+K'])
    expect(document.activeElement).toBe(button('Add key to Command palette'))
    await click('Remove Ctrl+Shift+K from Command palette')
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'commands.palette': null }))
    fireEvent.keyDown(window, CTRL_K)
    expect(opened['commands.palette']).not.toHaveBeenCalled()
    await click('Reset Command palette')
    expect(dm.settings.keymap).toEqual(toSavedKeymap({}))
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
    expect(button('Reset Command palette').disabled).toBe(true)
  })

  it('refuses to reset a row whose catalog key another command now has, and offers to move it back', async () => {
    await mount({ 'settings.open': null, 'chat.new': [keyChord(',', { ctrl: true })] })
    await click('Reset Open settings')
    expect(within(row('Open settings')).getByRole('alert').textContent).toBe('Ctrl+, is already used by New chat.')
    expect(dm.settings.savedKeymap).toEqual([])
    await click('Move from New chat')
    expect(keysOf('Open settings')).toEqual(['Ctrl+,'])
    expect(keysOf('New chat')).toEqual([])
  })

  it('resets every command only after the confirmation', async () => {
    await mount({ 'commands.palette': [ALT_K], 'help.shortcuts': null })
    await click('Reset all keys')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset all keys?' })).getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(dm.settings.savedKeymap).toEqual([])
    await click('Reset all keys')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset all keys?' })).getByRole('button', { name: 'Reset all keys' }))
    await settle()
    expect(dm.settings.savedKeymap).toEqual([toSavedKeymap({})])
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
    expect(keysOf('Show keyboard shortcuts')).toEqual(['Ctrl+/'])
    expect(button('Reset all keys').disabled).toBe(true)
  })
})

describe('App: a rebinding made in Settings → Keyboard', () => {
  it('works at once, and again after the app restarts', async () => {
    const app = new AppHarness()
    app.mount()
    await settle()
    fireEvent.keyDown(window, CTRL_COMMA)
    await settle()
    await record('Show keyboard shortcuts', CTRL_ALT_K)
    await click('Remove Ctrl+/ from Show keyboard shortcuts')
    const helpOpensWith = async (press: object): Promise<boolean> => {
      fireEvent.keyDown(window, press)
      await settle()
      return screen.queryByRole('dialog', { name: 'Keyboard shortcuts' }) !== null
    }
    expect(await helpOpensWith(CTRL_SLASH)).toBe(false)
    expect(await helpOpensWith(CTRL_ALT_K)).toBe(true)
    cleanup()
    await act(async () => void app.mount())
    await settle()
    expect(await helpOpensWith(CTRL_SLASH)).toBe(false)
    expect(await helpOpensWith(CTRL_ALT_K)).toBe(true)
  })
})
