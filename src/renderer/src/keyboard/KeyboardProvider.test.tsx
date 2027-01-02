// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, type RenderResult } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordLabel, keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap, type SavedKeymap } from '../../../shared/keyboard/keymap'
import { AppHarness } from '../__mocks__/appHarness'
import { FakeDm } from '../__mocks__/fakeDm'
import { FakeTerminalKit } from '../__mocks__/fakeTerminalKit'
import { FakeTerminals } from '../__mocks__/fakeTerminals'
import { chatRecord } from '../__mocks__/fixtures'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { SignInTerminal } from '../agents/SignInTerminal'
import { TerminalPane } from '../agents/TerminalPane'
import { FakeBackend } from '../epic/__mocks__/fakeBackend'
import {
  KeyboardProvider, useCommand, useCommandHandlers, useCommandKeys, useKeyboardSystem, useKeymap, useKeyRecorder, useSaveKeymap
} from './KeyboardProvider'

function Command({ id, run, enabled = true }: { id: KeyboardCommandId; run: () => void; enabled?: boolean }): JSX.Element {
  useCommand(id, run, { enabled })
  return <input aria-label="Field" />
}

function mount(commands: Array<{ id: KeyboardCommandId; run: () => void; enabled?: boolean }>, keymap = toSavedKeymap({})): FakeBackend {
  const backend = new FakeBackend()
  backend.settings.keymap = keymap
  window.dm = backend
  render(
    <KeyboardProvider>
      {commands.map((command) => <Command key={command.id} {...command} />)}
    </KeyboardProvider>
  )
  return backend
}

const CTRL_ALT_S = { key: 's', code: 'KeyS', ctrlKey: true, altKey: true }
const CTRL_COMMA = { key: ',', code: 'Comma', ctrlKey: true }
const CTRL_TAB = { key: 'Tab', code: 'Tab', ctrlKey: true }

/** Shows a command's installed keys, as a key hint does. */
function Keys({ id }: { id: KeyboardCommandId }): JSX.Element {
  return <output aria-label={id}>{useCommandKeys(id).map((chord) => chordLabel(chord, 'other')).join(' or ')}</output>
}

const hint = (id: KeyboardCommandId): string | null => screen.getByLabelText(id).textContent

let save: ReturnType<typeof useSaveKeymap>

function Saver(): null {
  save = useSaveKeymap()
  return null
}

function Keymap(): null {
  useKeymap()
  return null
}

function Recorder(): null {
  useKeyRecorder(true, () => undefined)
  return null
}

function terminal(): HTMLElement {
  const element = document.createElement('div')
  element.className = 'xterm'
  document.body.appendChild(element)
  return element
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('KeyboardProvider: dispatch', () => {
  it('runs the bound command once and prevents the default', () => {
    const run = vi.fn()
    mount([{ id: 'agentTabs.next', run }])
    const kept = fireEvent.keyDown(document.querySelector('input')!, { key: 'Tab', code: 'Tab', ctrlKey: true })
    expect(kept).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('leaves an unbound chord, a key that is no chord, and a disabled command untouched', () => {
    const run = vi.fn()
    mount([{ id: 'settings.open', run, enabled: false }, { id: 'agentTabs.next', run: vi.fn() }])
    expect(fireEvent.keyDown(window, { key: 'j', code: 'KeyJ', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftLeft', shiftKey: true })).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })

  it('leaves the key of a command that says why it cannot run untouched', () => {
    const run = vi.fn()
    function Refused(): null {
      useCommand('settings.open', run, { enabled: false, refusal: 'Not now.' })
      return null
    }
    window.dm = new FakeBackend()
    render(<KeyboardProvider><Refused /></KeyboardProvider>)
    expect(fireEvent.keyDown(window, CTRL_COMMA)).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })

})

describe('KeyboardProvider: a command registered twice, IME input and dialogs', () => {
  it('keeps another component\'s enabled handler when a disabled one registers only why it cannot run', () => {
    const enabled = vi.fn()
    const refused = vi.fn()
    let handlers: ReturnType<typeof useCommandHandlers> = new Map()
    function Refused(): null {
      useCommand('settings.open', refused, { enabled: false, refusal: 'Not now.' })
      handlers = useCommandHandlers()
      return null
    }
    window.dm = new FakeBackend()
    const view = render(<KeyboardProvider><Command id="settings.open" run={enabled} /><Refused /></KeyboardProvider>)
    expect(handlers.get('settings.open')?.refusal).toBeNull()
    expect(fireEvent.keyDown(window, CTRL_COMMA)).toBe(false)
    expect(enabled).toHaveBeenCalledTimes(1)
    view.rerender(<KeyboardProvider><Refused /></KeyboardProvider>)
    expect(handlers.get('settings.open')?.refusal).toBe('Not now.')
    expect(fireEvent.keyDown(window, CTRL_COMMA)).toBe(true)
    expect(enabled).toHaveBeenCalledTimes(1)
    expect(refused).not.toHaveBeenCalled()
  })

  it('ignores IME composition and key repeat', () => {
    const run = vi.fn()
    mount([{ id: 'agentTabs.next', run }])
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true, repeat: true })
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses every command under a modal dialog, and runs again once it closes', () => {
    const run = vi.fn()
    mount([{ id: 'agentTabs.next', run }])
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    expect(fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true })).toBe(true)
    expect(run).not.toHaveBeenCalled()
    dialog.remove()
    fireEvent.keyDown(window, { key: 'Tab', code: 'Tab', ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('KeyboardProvider: focused terminal', () => {
  it('keeps plain Ctrl+letter with the CLI, and hands app chords over', () => {
    const palette = vi.fn()
    const next = vi.fn()
    mount([{ id: 'commands.palette', run: palette }, { id: 'agentTabs.next', run: next }])
    const element = terminal()
    expect(fireEvent.keyDown(element, { key: 'k', code: 'KeyK', ctrlKey: true })).toBe(true)
    expect(palette).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(element, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(palette).toHaveBeenCalledTimes(1)
    expect(fireEvent.keyDown(element, { key: 'Tab', code: 'Tab', ctrlKey: true })).toBe(false)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('keeps Tab and Escape with the CLI', () => {
    const run = vi.fn()
    mount([{ id: 'settings.open', run }])
    const element = terminal()
    expect(fireEvent.keyDown(element, { key: 'Tab', code: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(element, { key: 'Escape', code: 'Escape' })).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })

  it('hands every Cmd chord from a terminal to the app on macOS, and keeps Ctrl chords there', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    const palette = vi.fn()
    mount([{ id: 'commands.palette', run: palette }])
    expect(fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true })).toBe(true)
    expect(palette).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(terminal(), { key: 'k', code: 'KeyK', metaKey: true })).toBe(false)
    expect(palette).toHaveBeenCalledTimes(1)
  })
})

describe('KeyboardProvider: keymap and registration', () => {
  it('applies a rebound chord from the saved keymap, and drops the default', async () => {
    const run = vi.fn()
    mount([{ id: 'settings.open', run }], toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] }))
    await waitFor(() => expect(fireEvent.keyDown(window, { key: 's', code: 'KeyS', ctrlKey: true, altKey: true })).toBe(false))
    expect(run).toHaveBeenCalledTimes(1)
    expect(fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps the catalog keys when the saved keymap cannot be read', async () => {
    const run = vi.fn()
    const backend = new FakeBackend()
    vi.spyOn(backend.settings, 'getKeymap').mockResolvedValue({ ok: false, error: { code: 'io', message: 'unreadable' } } as never)
    window.dm = backend
    render(<KeyboardProvider><Command id="settings.open" run={run} /></KeyboardProvider>)
    await waitFor(() => expect(backend.settings.getKeymap).toHaveBeenCalled())
    expect(fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('drops a keymap that arrives after the provider unmounted', async () => {
    const backend = new FakeBackend()
    vi.spyOn(backend.settings, 'getKeymap').mockResolvedValue({ ok: true, data: toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] }) })
    window.dm = backend
    const { unmount } = render(<KeyboardProvider><div /></KeyboardProvider>)
    unmount()
    await Promise.resolve()
    expect(backend.settings.getKeymap).toHaveBeenCalledTimes(1)
  })

  it('keeps a command registered by another component when the earlier one unmounts', () => {
    const first = vi.fn()
    const second = vi.fn()
    const view = render(
      <KeyboardProvider>
        <Command key="first" id="settings.open" run={first} />
        <Command key="second" id="settings.open" run={second} />
      </KeyboardProvider>
    )
    view.rerender(<KeyboardProvider><Command key="second" id="settings.open" run={second} /></KeyboardProvider>)
    fireEvent.keyDown(window, { key: ',', code: 'Comma', ctrlKey: true })
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
  })
})

describe('KeyboardProvider: hooks outside a provider', () => {
  it('refuses to read the registered commands or the keyboard system outside a KeyboardProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const Handlers = (): JSX.Element => <output>{useCommandHandlers().size}</output>
    const System = (): JSX.Element => <output>{useKeyboardSystem()}</output>
    expect(() => render(<Handlers />)).toThrow('useCommandHandlers needs a KeyboardProvider above it.')
    expect(() => render(<System />)).toThrow('useKeyboardSystem needs a KeyboardProvider above it.')
  })
})

describe('KeyboardProvider: hooks outside it', () => {
  it('refuses to register a command, read or save the keymap or record a key outside a KeyboardProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<Keys id="settings.open" />)).toThrow("useCommandKeys('settings.open') needs a KeyboardProvider above it.")
    expect(() => render(<Keymap />)).toThrow('useKeymap needs a KeyboardProvider above it.')
    expect(() => render(<Recorder />)).toThrow('useKeyRecorder needs a KeyboardProvider above it.')
    expect(() => render(<Saver />)).toThrow('useSaveKeymap needs a KeyboardProvider above it.')
    expect(() => render(<Command id="settings.open" run={vi.fn()} />)).toThrow("useCommand('settings.open') needs a KeyboardProvider above it.")
  })
})

describe('KeyboardProvider: saving a keymap', () => {
  const rebound: SavedKeymap = toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] })

  async function mountSaver(run: () => void): Promise<FakeBackend> {
    const backend = new FakeBackend()
    window.dm = backend
    render(<KeyboardProvider><Saver /><Command id="settings.open" run={run} /><Keys id="settings.open" /></KeyboardProvider>)
    await settle()
    return backend
  }

  it('installs the saved keymap without a reload: the new chord works and the old one does not', async () => {
    const run = vi.fn()
    const backend = await mountSaver(run)
    await act(async () => expect(await save(() => rebound)).toEqual({ ok: true, data: rebound }))
    expect(backend.settings.savedKeymap).toEqual([rebound])
    expect(fireEvent.keyDown(window, CTRL_COMMA)).toBe(true)
    expect(run).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(window, CTRL_ALT_S)).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
  })

  it('changes nothing when main refuses the save, and answers why', async () => {
    const run = vi.fn()
    const backend = await mountSaver(run)
    const error = { code: 'invalid_input' as const, message: 'Ctrl+Alt+S is already used.' }
    backend.settings.failures.push(error)
    await act(async () => expect(await save(() => rebound)).toEqual({ ok: false, error }))
    expect(fireEvent.keyDown(window, CTRL_ALT_S)).toBe(true)
    expect(run).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(window, CTRL_COMMA)).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
    expect(hint('settings.open')).toBe('Ctrl+,')
  })
})

const S = keyChord('S', { ctrl: true, alt: true })
const addS = (current: SavedKeymap): SavedKeymap => toSavedKeymap({ ...current.commands, 'settings.open': [keyChord(',', { ctrl: true }), S] })
const dropComma = (current: SavedKeymap): SavedKeymap =>
  toSavedKeymap({ ...current.commands, 'settings.open': (current.commands['settings.open'] ?? [keyChord(',', { ctrl: true })]).filter((chord) => chord.key !== ',') })
const removeHelp = (current: SavedKeymap): SavedKeymap => toSavedKeymap({ ...current.commands, 'help.shortcuts': null })

async function mountQueueSaver(): Promise<FakeBackend> {
  const backend = new FakeBackend()
  window.dm = backend
  render(<KeyboardProvider><Saver /><Keys id="settings.open" /><Keys id="help.shortcuts" /></KeyboardProvider>)
  await settle()
  return backend
}

describe('KeyboardProvider: saves asked for in quick succession', () => {
  it('builds the second change on the first while the first is still being saved', async () => {
    const backend = await mountQueueSaver()
    let answer: () => void = () => undefined
    const set = vi.spyOn(backend.settings, 'setKeymap').mockImplementationOnce((next) => new Promise((resolve) => {
      answer = () => resolve({ ok: true, data: next })
    }))
    const both = Promise.all([save(addS), save(dropComma)])
    await settle()
    expect(set).toHaveBeenCalledTimes(1)
    await act(async () => answer())
    await act(async () => void (await both))
    expect(set).toHaveBeenCalledTimes(2)
    expect(backend.settings.keymap).toEqual(toSavedKeymap({ 'settings.open': [S] }))
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
  })

  it('builds the second change on the first when it is asked before React has redrawn', async () => {
    const backend = await mountQueueSaver()
    // No act() around the first save: its result is installed, and nothing has rendered, when the second is asked.
    await save(addS)
    expect(hint('settings.open')).toBe('Ctrl+,')
    await act(async () => void (await save(dropComma)))
    expect(backend.settings.keymap).toEqual(toSavedKeymap({ 'settings.open': [S] }))
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
  })

})

describe('KeyboardProvider: a save that fails or changes nothing', () => {
  it.each([
    ['main refuses', (backend: FakeBackend) => void backend.settings.failures.push({ code: 'internal', message: 'The disk is full.' })],
    ['main cannot be reached', (backend: FakeBackend) => void vi.spyOn(backend.settings, 'setKeymap').mockRejectedValueOnce(new Error('main is gone'))]
  ])('runs the queued save on the installed keymap when the one before it fails because %s', async (_why, fail) => {
    const backend = await mountQueueSaver()
    fail(backend)
    const failed = save(addS).then((result) => result.ok, () => false)
    const kept = save(removeHelp)
    await act(async () => expect(await failed).toBe(false))
    await act(async () => expect((await kept).ok).toBe(true))
    expect(backend.settings.keymap).toEqual(toSavedKeymap({ 'help.shortcuts': null }))
    expect(hint('settings.open')).toBe('Ctrl+,')
    expect(hint('help.shortcuts')).toBe('')
  })

  it('saves nothing for a change that returns the keymap it was given', async () => {
    const backend = await mountQueueSaver()
    await act(async () => expect(await save((current) => current)).toEqual({ ok: true, data: toSavedKeymap({}) }))
    expect(backend.settings.savedKeymap).toEqual([])
  })
})

describe('KeyboardProvider: a key pressed right after the first DOM commit', () => {
  /** Presses the key in a layout effect: after the DOM commit, before any passive effect has run. */
  function PressAtCommit({ press }: { press: object }): null {
    useLayoutEffect(() => void fireEvent.keyDown(window, press), [press])
    return null
  }

  it('runs its command', () => {
    window.dm = new FakeBackend()
    const run = vi.fn()
    render(
      <>
        <KeyboardProvider><Command id="settings.open" run={run} /></KeyboardProvider>
        <PressAtCommit press={CTRL_COMMA} />
      </>
    )
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('goes to a recorder that started listening in that commit, and to no command', () => {
    window.dm = new FakeBackend()
    const run = vi.fn()
    const recorded = vi.fn()
    function Listening(): null {
      useKeyRecorder(true, recorded)
      return null
    }
    render(
      <>
        <KeyboardProvider><Command id="settings.open" run={run} /><Listening /></KeyboardProvider>
        <PressAtCommit press={CTRL_COMMA} />
      </>
    )
    expect(recorded).toHaveBeenCalledTimes(1)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('KeyboardProvider: a first read that answers late', () => {
  const rebound = toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] })
  const older = toSavedKeymap({ 'settings.open': [keyChord('O', { ctrl: true, alt: true })] })

  /** The provider with its first `getKeymap` held until `answer` is called. */
  async function mountHeld(): Promise<{ backend: FakeBackend; answer(): Promise<void> }> {
    const backend = new FakeBackend()
    let release: () => void = () => undefined
    vi.spyOn(backend.settings, 'getKeymap').mockReturnValueOnce(new Promise((resolve) => {
      release = () => resolve({ ok: true, data: older })
    }))
    window.dm = backend
    render(<KeyboardProvider><Saver /><Keys id="settings.open" /></KeyboardProvider>)
    await settle()
    return { backend, answer: () => act(async () => release()) }
  }

  it('does not replace the keymap a save installed', async () => {
    const { answer } = await mountHeld()
    await act(async () => void (await save(() => rebound)))
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
    await answer()
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
  })

  it('is still installed after a refused save', async () => {
    const { backend, answer } = await mountHeld()
    backend.settings.failures.push({ code: 'invalid_input', message: 'Refused.' })
    await act(async () => void (await save(() => rebound)))
    expect(hint('settings.open')).toBe('Ctrl+,')
    await answer()
    expect(hint('settings.open')).toBe('Ctrl+Alt+O')
  })
})

describe('useCommandKeys', () => {
  it('gives the default keys, a rebound command its saved keys, and none for a command without keys', async () => {
    const backend = new FakeBackend()
    backend.settings.keymap = toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })], 'help.shortcuts': null })
    window.dm = backend
    render(
      <KeyboardProvider>
        <Keys id="commands.palette" /><Keys id="settings.open" /><Keys id="help.shortcuts" /><Keys id="chat.new" />
      </KeyboardProvider>
    )
    await settle()
    expect(hint('commands.palette')).toBe('Ctrl+K or Ctrl+Shift+K')
    expect(hint('settings.open')).toBe('Ctrl+Alt+S')
    expect(hint('help.shortcuts')).toBe('')
    expect(hint('chat.new')).toBe('')
  })
})

describe('KeyboardProvider: the listener', () => {
  it('is one capture-phase listener, kept across a rebinding and gone after unmount', async () => {
    window.dm = new FakeBackend()
    const keydowns = (calls: readonly unknown[][]): unknown[][] => calls.filter(([type]) => type === 'keydown')
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const view = render(<KeyboardProvider><Saver /><Command id="settings.open" run={vi.fn()} /></KeyboardProvider>)
    await settle()
    await act(async () => void (await save(() => toSavedKeymap({ 'settings.open': null }))))
    expect(keydowns(added.mock.calls)).toEqual([['keydown', expect.any(Function), true]])
    expect(keydowns(removed.mock.calls)).toEqual([])
    view.unmount()
    expect(keydowns(removed.mock.calls)).toEqual(keydowns(added.mock.calls))
  })
})

describe('KeyboardProvider: an open terminal', () => {
  const rebound = toSavedKeymap({ 'agentTabs.next': [keyChord('J', { ctrl: true, alt: true })] })
  const CTRL_ALT_J = { key: 'j', code: 'KeyJ', ctrlKey: true, altKey: true }

  async function show(pane: (kit: FakeTerminalKit) => JSX.Element): Promise<{ kit: FakeTerminalKit; view: RenderResult }> {
    const dm = new FakeDm()
    dm.terminals = new FakeTerminals()
    window.dm = dm
    const kit = new FakeTerminalKit()
    const view = render(<KeyboardProvider><Saver />{pane(kit)}</KeyboardProvider>)
    await settle()
    return { kit, view }
  }

  it.each([
    ['chat', (kit: FakeTerminalKit) => (
      <TerminalPane folder="/a" chat={chatRecord({ id: 'chat_a', folder: '/a', agent: 'claude' })} agentName="Claude Code" kit={kit} scheduler={new ManualScheduler()} />
    )],
    ['sign-in', (kit: FakeTerminalKit) => <SignInTerminal agent="claude" name="Claude Code" kit={kit} scheduler={new ManualScheduler()} />]
  ])('leaves the installed chords of a %s terminal to the app, and follows a rebinding without remounting', async (_kind, pane) => {
    const { kit } = await show(pane)
    expect(kit.latest().leavesToApp(CTRL_TAB)).toBe(true)
    expect(kit.latest().leavesToApp({ key: 'k', code: 'KeyK', ctrlKey: true })).toBe(false)
    expect(kit.latest().leavesToApp({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })).toBe(false)
    await act(async () => void (await save(() => rebound)))
    expect(kit.latest().leavesToApp(CTRL_ALT_J)).toBe(true)
    expect(kit.latest().leavesToApp(CTRL_TAB)).toBe(false)
    expect(kit.views).toHaveLength(1)
    expect(kit.latest().disposed).toBe(false)
  })
})

describe('a terminal without a KeyboardProvider', () => {
  it('keeps every key, the app chords too, as nothing would answer them', async () => {
    const dm = new FakeDm()
    dm.terminals = new FakeTerminals()
    window.dm = dm
    const kit = new FakeTerminalKit()
    render(<TerminalPane folder="/a" chat={chatRecord({ id: 'chat_a', folder: '/a', agent: 'claude' })} agentName="Claude Code" kit={kit} scheduler={new ManualScheduler()} />)
    await settle()
    expect(kit.latest().leavesToApp(CTRL_TAB)).toBe(false)
  })
})

describe('App: settings.open', () => {
  it('opens Settings on its rebound chord, and leaves the default chord alone', async () => {
    const app = new AppHarness()
    app.dm.settings.keymap = toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] })
    app.mount()
    await settle()
    expect(fireEvent.keyDown(document, CTRL_COMMA)).toBe(true)
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull()
    expect(fireEvent.keyDown(document, CTRL_ALT_S)).toBe(false)
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
  })
})
