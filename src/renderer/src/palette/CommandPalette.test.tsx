// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { cultView, FakeCults } from '../__mocks__/fakeCults'
import { FakeDm } from '../__mocks__/fakeDm'
import { EPIC_A, EPIC_B, epicSummary, folderView } from '../__mocks__/fixtures'
import { settle } from '../__mocks__/settle'
import type { ShellModel } from '../app/useShell'
import { KeyboardProvider, useCommand } from '../keyboard/KeyboardProvider'
import { CommandPalette } from './CommandPalette'

const CTRL_K = { key: 'k', code: 'KeyK', ctrlKey: true }
let dm: FakeDm

function fakeShell() {
  const actions = { selectEpic: vi.fn(), openSettings: vi.fn() }
  const shell = {
    folders: [folderView({ path: '/a', name: 'alpha' })],
    selection: { folderPath: '/a', epicId: null },
    lists: { '/a': { status: 'ready', error: null, epics: [epicSummary({ id: EPIC_A, title: 'Window UX' }), epicSummary({ id: EPIC_B, title: 'Window paint' })] } },
    allChats: { status: 'ready', chats: [] },
    agents: { agents: [] },
    setFolderTab: vi.fn(),
    actions
  }
  return { actions, shell: shell as unknown as ShellModel }
}

function Command({ id, run }: { id: KeyboardCommandId; run: () => void }): null {
  useCommand(id, run)
  return null
}

/** The palette under a provider, beside a button and a stand-in for a chat terminal's input. */
async function mount(children: JSX.Element | null = null): Promise<ReturnType<typeof fakeShell>['actions']> {
  const { shell, actions } = fakeShell()
  render(
    <KeyboardProvider>
      <button type="button">Elsewhere</button>
      <div className="xterm"><textarea aria-label="Terminal input" /></div>
      {children}
      <CommandPalette shell={shell} />
    </KeyboardProvider>
  )
  await settle()
  return actions
}

const palette = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Command palette' })
const field = (): HTMLInputElement => screen.getByRole('combobox', { name: 'Search commands' })
const options = (): HTMLElement[] => screen.queryAllByRole('option')
const active = (): HTMLElement | null => document.getElementById(field().getAttribute('aria-activedescendant') ?? '')
const press = (key: string): boolean => fireEvent.keyDown(field(), { key, code: key })
const type = (value: string): boolean => fireEvent.change(field(), { target: { value } })

async function open(init: KeyboardEventInit = CTRL_K, target: Element | Window = window): Promise<void> {
  fireEvent.keyDown(target, init)
  await settle()
}

beforeEach(() => {
  window.localStorage.clear()
  dm = new FakeDm()
  window.dm = dm
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('CommandPalette: opening and closing', () => {
  it.each([['Ctrl+K', CTRL_K], ['Ctrl+Shift+K', { ...CTRL_K, shiftKey: true }]])('opens on %s with the field focused', async (_keys, init) => {
    await mount()
    expect(palette()).toBeNull()
    await open(init)
    expect(palette()?.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(field())
  })

  it('opens on ⌘K on macOS, not on Ctrl+K, and writes the keys as macOS does', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    await mount()
    await open()
    expect(palette()).toBeNull()
    await open({ key: 'k', code: 'KeyK', metaKey: true })
    expect(palette()).not.toBeNull()
    type('command palette')
    expect(within(active()!).getByText('⌘K')).toBeTruthy()
  })

  it.each([
    ['a button', () => screen.getByRole('button', { name: 'Elsewhere' }), CTRL_K],
    ['a chat terminal', () => screen.getByLabelText('Terminal input'), { ...CTRL_K, shiftKey: true }]
  ])('closes on Esc and returns the focus to %s', async (_where, element, init) => {
    await mount()
    const origin = element()
    origin.focus()
    await open(init, origin)
    expect(document.activeElement).toBe(field())
    press('Escape')
    expect(palette()).toBeNull()
    expect(document.activeElement).toBe(origin)
  })
})

describe('CommandPalette: searching and moving', () => {
  it('filters as the person types, says when nothing matches, and then runs nothing', async () => {
    await mount()
    await open()
    const all = options().length
    type('window')
    expect(options().length).toBeLessThan(all)
    expect(active()?.textContent).toContain('Window UX — alpha')
    type('qqqq')
    expect(options()).toEqual([])
    expect(screen.getByRole('status').textContent).toBe('Nothing matches “qqqq”.')
    press('ArrowDown')
    press('Enter')
    expect(palette()).not.toBeNull()
  })

  it('moves with the arrows, Home and End, wrapping at both ends, and starts at the top of a new search', async () => {
    await mount()
    await open()
    const rows = options()
    const at = (): number => rows.indexOf(active()!)
    expect(at()).toBe(0)
    const visited = ['ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'ArrowUp', 'ArrowDown', 'End'].map((key) => {
      press(key)
      return at()
    })
    expect(visited).toEqual([1, 2, 1, 0, rows.length - 1, 0, rows.length - 1])
    expect(screen.getAllByRole('option', { selected: true })).toEqual([active()])
    type('window')
    expect(active()).toBe(options()[0])
  })
})

describe('CommandPalette: the active row', () => {
  it('scrolls the active row into view', async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    try {
      await mount()
      await open()
      press('End')
      expect(scroll.mock.contexts.at(-1)).toBe(active())
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it('adds the cults once they load, keeping the active row', async () => {
    const cults = new FakeCults()
    cults.cults = [cultView({ name: 'Shrine Builders' })]
    dm.cults = cults
    await mount()
    fireEvent.keyDown(window, CTRL_K)
    press('End')
    const before = active()?.textContent
    expect(screen.queryByText('Shrine Builders')).toBeNull()
    await settle()
    expect(screen.getByText('Shrine Builders')).toBeTruthy()
    expect(active()?.textContent).toBe(before)
  })
})

describe('CommandPalette: running', () => {
  it('opens the epic the arrows chose on Enter, and lists it first next time', async () => {
    const actions = await mount()
    await open()
    type('window')
    press('ArrowDown')
    press('Enter')
    expect(actions.selectEpic.mock.calls).toEqual([['/a', EPIC_B]])
    expect(palette()).toBeNull()
    await open()
    expect(options()[0]?.textContent).toContain('Window paint — alpha')
  })

  it('runs a clicked row, and keeps the focus in the field while it is pressed', async () => {
    const actions = await mount()
    await open()
    const row = screen.getByText('Window UX — alpha')
    expect(fireEvent.mouseDown(row)).toBe(false)
    fireEvent.click(row)
    expect(actions.selectEpic.mock.calls).toEqual([['/a', EPIC_A]])
  })

  it('closes and returns the focus before the command runs', async () => {
    const seen: unknown[] = []
    await mount(<Command id="theme.next" run={() => seen.push(palette(), document.activeElement)} />)
    const origin = screen.getByRole('button', { name: 'Elsewhere' })
    origin.focus()
    await open()
    type('next theme')
    press('Enter')
    expect(seen).toEqual([null, origin])
  })

  it('leaves Enter to an input method that is composing', async () => {
    const actions = await mount()
    await open()
    type('window')
    fireEvent.keyDown(field(), { key: 'Enter', code: 'Enter', isComposing: true })
    expect(actions.selectEpic).not.toHaveBeenCalled()
    expect(palette()).not.toBeNull()
  })
})

describe('CommandPalette: commands', () => {
  it('shows why a command cannot run, and runs nothing, until something registers it', async () => {
    const run = vi.fn()
    let register = (): void => undefined
    function Later(): JSX.Element | null {
      const [ready, setReady] = useState(false)
      register = () => setReady(true)
      return ready ? <Command id="privacy.toggle" run={run} /> : null
    }
    await mount(<Later />)
    await open()
    type('private details')
    expect(active()?.getAttribute('aria-disabled')).toBe('true')
    expect(active()?.textContent).toContain('Not available on this screen.')
    press('Enter')
    fireEvent.click(active()!)
    expect(palette()).not.toBeNull()
    act(() => register())
    expect(active()?.getAttribute('aria-disabled')).toBe('false')
    press('Enter')
    expect(run).toHaveBeenCalledTimes(1)
    expect(palette()).toBeNull()
  })

  it('refuses to open itself again', async () => {
    await mount()
    await open()
    type('command palette')
    expect(active()?.textContent).toContain('The command palette is already open.')
  })

  it('shows the installed keys: a rebound key by its new label, and none for a command without keys', async () => {
    dm.settings.keymap = toSavedKeymap({ 'settings.open': [keyChord('S', { ctrl: true, alt: true })] })
    await mount()
    await open()
    const keys = (title: string): (string | null)[] =>
      Array.from(screen.getByText(title, { selector: '.palette-title' }).closest('[role="option"]')!.querySelectorAll('kbd'), (key) => key.textContent)
    expect(keys('Open settings')).toEqual(['Ctrl+Alt+S'])
    expect(keys('Settings')).toEqual(['Ctrl+Alt+S'])
    expect(keys('Command palette')).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
    expect(keys('Next theme')).toEqual([])
  })
})
