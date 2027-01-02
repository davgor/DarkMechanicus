// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { FakeBackend } from '../epic/__mocks__/fakeBackend'
import { KeyboardProvider, useCommand } from './KeyboardProvider'

function Command({ id, run, enabled = true }: { id: KeyboardCommandId; run: () => void; enabled?: boolean }): JSX.Element {
  useCommand(id, run, enabled)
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

  it('refuses to register a command outside a KeyboardProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<Command id="settings.open" run={vi.fn()} />)).toThrow("useCommand('settings.open') needs a KeyboardProvider above it.")
  })
})
