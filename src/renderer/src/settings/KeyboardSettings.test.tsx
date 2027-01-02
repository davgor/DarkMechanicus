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
const COMMA = keyChord(',', { ctrl: true })
const FOUR_KEYS = ['1', '2', '3', '4'].map((key) => keyChord(key, { ctrl: true }))
const CTRL_ALT_J = { key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true }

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

/** Holds every save until `answer` lets the oldest one through to main. */
function holdSaves(): { set: ReturnType<typeof vi.spyOn>; answer(): Promise<void> } {
  const waiting: Array<() => void> = []
  const reach = dm.settings.setKeymap.bind(dm.settings)
  const set = vi.spyOn(dm.settings, 'setKeymap').mockImplementation((next) => new Promise((resolve) => {
    waiting.push(() => resolve(reach(next)))
  }))
  return {
    set,
    async answer() {
      await act(async () => waiting.shift()!())
      await settle()
    }
  }
}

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
    expect(screen.getByRole('status').textContent).toBe('Press a key. Esc cancels.')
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

})

describe('Settings → Keyboard: a full command, IME input and the focus leaving the recorder', () => {
  it('takes at most four keys for a command: Add key then says so and records nothing', async () => {
    await mount({ 'chat.new': FOUR_KEYS })
    await click('Add key to New chat')
    expect(screen.queryByRole('status')).toBeNull()
    expect(within(row('New chat')).getByRole('alert').textContent).toBe('A command has at most 4 keys. Remove one first.')
    fireEvent.keyDown(window, CTRL_K)
    expect(opened['commands.palette']).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a key pressed during composition', { ...CTRL_ALT_K, isComposing: true }],
    ['a key the input method took (Process)', { key: 'Process', code: 'KeyK', keyCode: 229 }],
    ['a key the input method took (key code 229)', { key: 'k', code: 'KeyK', keyCode: 229, ctrlKey: true, altKey: true }]
  ])('keeps listening through IME input, %s, and records the key pressed after it', async (_case, press) => {
    await mount()
    await click('Add key to New chat')
    expect(fireEvent.keyDown(document.activeElement!, press)).toBe(false)
    await settle()
    expect(screen.getByRole('status').textContent).toBe('Press a key. Esc cancels.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(dm.settings.savedKeymap).toEqual([])
    fireEvent.keyDown(document.activeElement!, CTRL_ALT_K)
    await settle()
    expect(keysOf('New chat')).toEqual(['Ctrl+Alt+K'])
  })

  it('stops listening when the focus moves elsewhere, so the next key is a command again and is not recorded', async () => {
    await mount()
    await click('Add key to New chat')
    act(() => screen.getByRole('searchbox', { name: 'Filter commands' }).focus())
    expect(screen.queryByRole('status')).toBeNull()
    expect(button('Add key to New chat')).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, CTRL_ALT_K)
    fireEvent.keyDown(document.activeElement!, CTRL_K)
    await settle()
    expect(opened['commands.palette']).toHaveBeenCalledTimes(1)
    expect(dm.settings.savedKeymap).toEqual([])
    expect(keysOf('New chat')).toEqual([])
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
  it('keeps a change made while another is being saved, and builds it on that one', async () => {
    await mount()
    const { set, answer } = holdSaves()
    await click('Remove Ctrl+K from Command palette')
    await click('Remove Ctrl+, from Open settings')
    expect(set).toHaveBeenCalledTimes(1)
    await answer()
    expect(set).toHaveBeenCalledTimes(2)
    await answer()
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'commands.palette': [PALETTE_KEYS[1]!], 'settings.open': null }))
    expect(keysOf('Command palette')).toEqual(['Ctrl+Shift+K'])
    expect(keysOf('Open settings')).toEqual([])
  })

  it('keeps the new key when the old one is removed before the row has shown the new one', async () => {
    await mount()
    const { answer } = holdSaves()
    await record('Show keyboard shortcuts', CTRL_ALT_J)
    expect(keysOf('Show keyboard shortcuts')).toEqual(['Ctrl+/'])
    await click('Remove Ctrl+/ from Show keyboard shortcuts')
    await answer()
    await answer()
    expect(keysOf('Show keyboard shortcuts')).toEqual(['Ctrl+Alt+J'])
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'help.shortcuts': [keyChord('J', { ctrl: true, alt: true })] }))
    fireEvent.keyDown(window, CTRL_ALT_J)
    expect(opened['help.shortcuts']).toHaveBeenCalledTimes(1)
  })

  it('keeps the new key when the old one is removed at once, with no wait between the two', async () => {
    await mount()
    await click('Add key to Show keyboard shortcuts')
    fireEvent.keyDown(document.activeElement!, CTRL_ALT_J)
    fireEvent.click(button('Remove Ctrl+/ from Show keyboard shortcuts'))
    await settle()
    expect(keysOf('Show keyboard shortcuts')).toEqual(['Ctrl+Alt+J'])
    expect(dm.settings.savedKeymap).toHaveLength(2)
  })

})

describe('Settings → Keyboard: a queued change that meets a failure or no longer applies', () => {
  it('saves the change queued behind a refused save, on the keys that stayed installed', async () => {
    await mount()
    const { answer } = holdSaves()
    dm.settings.failures.push({ code: 'internal', message: 'The disk is full.' })
    await record('Show keyboard shortcuts', CTRL_ALT_J)
    await click('Remove Ctrl+, from Open settings')
    await answer()
    expect(screen.getByText('The disk is full.')).toBeTruthy()
    await answer()
    expect(dm.settings.keymap).toEqual(toSavedKeymap({ 'settings.open': null }))
    expect(keysOf('Show keyboard shortcuts')).toEqual(['Ctrl+/'])
    expect(keysOf('Open settings')).toEqual([])
  })

  it('refuses a queued key that the change before it gave to another command, and saves nothing for it', async () => {
    await mount()
    const { set, answer } = holdSaves()
    await record('New chat', CTRL_ALT_K)
    await record('Track a folder', CTRL_ALT_K)
    await answer()
    expect(within(row('Track a folder')).getByRole('alert').textContent).toBe('Ctrl+Alt+K is already used by New chat.')
    expect(set).toHaveBeenCalledTimes(1)
    expect(keysOf('Track a folder')).toEqual([])
  })

  it('refuses a queued fifth key, and saves a removal asked twice only once', async () => {
    await mount({ 'chat.new': FOUR_KEYS.slice(0, 3) })
    const { set, answer } = holdSaves()
    await record('New chat', CTRL_ALT_K)
    await record('New chat', CTRL_ALT_J)
    const remove = button('Remove Ctrl+1 from New chat')
    fireEvent.click(remove)
    fireEvent.click(remove)
    await answer()
    expect(within(row('New chat')).getByRole('alert').textContent).toBe('A command has at most 4 keys. Remove one first.')
    await answer()
    expect(set).toHaveBeenCalledTimes(2)
    expect(keysOf('New chat')).toEqual(['Ctrl+2', 'Ctrl+3', 'Ctrl+Alt+K'])
  })

})

describe('Settings → Keyboard: a Move pressed late', () => {
  it('adds a key whose Move was pressed after the other command had already given it up', async () => {
    await mount()
    const { answer } = holdSaves()
    await click('Remove Ctrl+K from Command palette')
    await record('New chat', CTRL_COMMA)
    await click('Remove Ctrl+, from Open settings')
    await answer()
    await click('Move from Open settings')
    await answer()
    await answer()
    expect(keysOf('Open settings')).toEqual([])
    expect(keysOf('New chat')).toEqual(['Ctrl+,'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

})

describe('Settings → Keyboard: a save that fails', () => {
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

})

describe('Settings → Keyboard: resetting a row whose catalog key is held elsewhere, and resetting all', () => {
  it.each([
    ['no key', null],
    ['one custom key', [ALT_K]],
    ['four custom keys', FOUR_KEYS]
  ])('resets a row with %s whose catalog key another command has: Move frees it there and restores the catalog keys in one save', async (_case, custom) => {
    await mount({ 'settings.open': custom, 'chat.new': [COMMA] })
    await click('Reset Open settings')
    expect(within(row('Open settings')).getByRole('alert').textContent).toBe('Ctrl+, is already used by New chat.')
    expect(dm.settings.savedKeymap).toEqual([])
    await click('Move from New chat')
    expect(dm.settings.savedKeymap).toEqual([toSavedKeymap({ 'chat.new': null })])
    expect(keysOf('Open settings')).toEqual(['Ctrl+,'])
    expect(keysOf('New chat')).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(button('Add key to Open settings'))
    expect(button('Reset Open settings').disabled).toBe(true)
  })

  it('takes each catalog key back from the command that has it, and leaves their other keys', async () => {
    await mount({ 'commands.palette': [ALT_K], 'chat.new': [PALETTE_KEYS[0]!, COMMA], 'folder.track': [PALETTE_KEYS[1]!], 'settings.open': null })
    await click('Reset Command palette')
    expect(within(row('Command palette')).getByRole('alert').textContent).toBe('Ctrl+K is already used by New chat. Ctrl+Shift+K is already used by Track a folder.')
    await click('Move from Track a folder and New chat')
    expect(dm.settings.savedKeymap).toEqual([toSavedKeymap({ 'chat.new': [COMMA], 'folder.track': null, 'settings.open': null })])
    expect(keysOf('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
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

describe('Settings → Keyboard: the focus after a change', () => {
  const focused = (): HTMLButtonElement | HTMLInputElement => document.activeElement as HTMLButtonElement | HTMLInputElement

  it('is on Add key, which can be pressed, after a key is removed from a command with four keys', async () => {
    await mount({ 'chat.new': FOUR_KEYS })
    await click('Remove Ctrl+1 from New chat')
    expect(keysOf('New chat')).toEqual(['Ctrl+2', 'Ctrl+3', 'Ctrl+4'])
    expect(focused()).toBe(button('Add key to New chat'))
    expect(focused().disabled).toBe(false)
  })

  it('stays on Add key, which can be pressed, after the fourth key is recorded', async () => {
    await mount({ 'chat.new': FOUR_KEYS.slice(0, 3) })
    await record('New chat', CTRL_ALT_K)
    expect(keysOf('New chat')).toHaveLength(4)
    expect(focused()).toBe(button('Add key to New chat'))
    expect(focused().disabled).toBe(false)
  })

  it('is on the filter field after Reset all keys is confirmed, as the button that opened the dialog is disabled', async () => {
    await mount({ 'commands.palette': [ALT_K] })
    await click('Reset all keys')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset all keys?' })).getByRole('button', { name: 'Reset all keys' }))
    await settle()
    expect(button('Reset all keys').disabled).toBe(true)
    expect(focused()).toBe(screen.getByRole('searchbox', { name: 'Filter commands' }))
  })

  it('returns to Reset all keys when the confirmation is cancelled', async () => {
    await mount({ 'commands.palette': [ALT_K] })
    await click('Reset all keys')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset all keys?' })).getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(focused()).toBe(button('Reset all keys'))
  })
})

describe('Settings → Keyboard: the focus when a change takes the row out of a filtered list', () => {
  const filter = (): HTMLElement => screen.getByRole('searchbox', { name: 'Filter commands' })

  it.each([
    ['removing the key the filter found it by', {}, 'ctrl+/', 'Remove Ctrl+/ from Show keyboard shortcuts'],
    ['resetting it', { 'chat.new': [ALT_K] }, 'ctrl+alt+k', 'Reset New chat']
  ])('goes to the filter field after %s', async (_case, keymap, typed, press) => {
    await mount(keymap)
    fireEvent.change(filter(), { target: { value: typed } })
    expect(rows()).toHaveLength(1)
    await click(press)
    expect(rows()).toEqual([])
    expect(document.activeElement).toBe(filter())
  })

  it('stays where it is when a row leaves the list without holding the focus', async () => {
    await mount({ 'chat.new': [ALT_K] })
    button('Reset all keys').focus()
    fireEvent.change(filter(), { target: { value: 'palette' } })
    expect(rows()).toEqual(['Command palette'])
    expect(document.activeElement).toBe(button('Reset all keys'))
  })
})

describe('Settings → Keyboard: a refusal goes away', () => {
  async function refused(): Promise<void> {
    await mount({ 'chat.new': [ALT_K] })
    await record('Command palette', CTRL_C)
    expect(within(row('Command palette')).getByRole('alert').textContent).toBe('Ctrl+C is reserved for Copy.')
  }

  it('when a key of another row is saved', async () => {
    await refused()
    await click('Remove Ctrl+, from Open settings')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('when another row starts recording, and stays away when that is cancelled', async () => {
    await refused()
    await click('Add key to New chat')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.keyDown(document.activeElement!, ESCAPE)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('when another row is refused: only that row says why', async () => {
    await refused()
    await record('New chat', CTRL_K)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(within(row('New chat')).getByRole('alert').textContent).toBe('Ctrl+K is already used by Command palette.')
  })

  it('when all keys are reset', async () => {
    await refused()
    await click('Reset all keys')
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset all keys?' })).getByRole('button', { name: 'Reset all keys' }))
    await settle()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('App: a rebinding made in Settings → Keyboard', () => {
  it('opens the command palette with the new key, and no longer with the old ones', async () => {
    new AppHarness().mount()
    await settle()
    fireEvent.keyDown(window, CTRL_COMMA)
    await settle()
    await record('Command palette', CTRL_ALT_K)
    await click('Remove Ctrl+K from Command palette')
    await click('Remove Ctrl+Shift+K from Command palette')
    expect(keysOf('Command palette')).toEqual(['Ctrl+Alt+K'])
    const palette = (): HTMLElement | null => screen.queryByRole('combobox', { name: 'Search commands' })
    fireEvent.keyDown(window, CTRL_K)
    fireEvent.keyDown(window, { ...CTRL_K, shiftKey: true })
    await settle()
    expect(palette()).toBeNull()
    fireEvent.keyDown(window, CTRL_ALT_K)
    await settle()
    expect(palette()).not.toBeNull()
  })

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
