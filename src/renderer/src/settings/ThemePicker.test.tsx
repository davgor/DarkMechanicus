// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS, OWN_THEME_LIMIT, type AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { BASE_TOKENS } from '../../../shared/desktop/baseTokens'
import { deriveTheme, type OwnTheme } from '../../../shared/desktop/themeDerivation'
import { keyChord } from '../../../shared/keyboard/chords'
import { toSavedKeymap } from '../../../shared/keyboard/keymap'
import { FakeDm } from '../__mocks__/fakeDm'
import { FakeTerminalKit } from '../__mocks__/fakeTerminalKit'
import { FakeTerminals } from '../__mocks__/fakeTerminals'
import { chatRecord } from '../__mocks__/fixtures'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { installRootTokens } from '../__mocks__/rootTokens'
import { settle } from '../__mocks__/settle'
import { TerminalPane } from '../agents/TerminalPane'
import { ToastProvider } from '../app/toasts'
import { KeyboardProvider } from '../keyboard/KeyboardProvider'
import { AppearanceProvider, useAppearance } from './appearance'
import { SettingsView } from './SettingsView'
import { useThemeCommand } from './useThemeCommand'

const GREEN: OwnTheme = {
  id: 'own-forge-green', name: 'Forge green', base: 'dark', colors: { background: '#0b1a0b', text: '#33ff66', accent: '#33ff66', primary: '#2a8f3a' }
}
const PAPER: OwnTheme = {
  id: 'own-paper', name: 'Paper', base: 'light', colors: { background: '#fdfdfb', text: '#22252b', accent: '#2f7de0', primary: '#d9480f' }
}

const root = document.documentElement
let dm: FakeDm
let kit: FakeTerminalKit

beforeEach(() => {
  dm = new FakeDm()
  dm.terminals = new FakeTerminals()
  window.dm = dm
  kit = new FakeTerminalKit()
  root.dataset.appearance = 'pending'
})

afterEach(() => {
  cleanup()
  document.head.innerHTML = ''
  root.removeAttribute('style')
  delete root.dataset.theme
  delete root.dataset.appearance
})

function ThemeCommand(): null {
  useThemeCommand()
  return null
}

/** Settings under the app's providers, with `children` beside it, as main answers `saved`. */
async function mount(saved: Partial<AppearanceSettings> = {}, children?: JSX.Element): Promise<void> {
  dm.settings.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, ...saved }
  const scheduler = new ManualScheduler()
  render(
    <ToastProvider scheduler={scheduler}>
      <AppearanceProvider>
        <KeyboardProvider>
          <ThemeCommand />
          <SettingsView onOpenEpic={() => undefined} />
          {children}
        </KeyboardProvider>
      </AppearanceProvider>
    </ToastProvider>
  )
  await settle()
}

async function perform(run: () => void): Promise<void> {
  await act(async () => run())
  await settle()
}

const group = (): HTMLElement => screen.getByRole('radiogroup', { name: 'Theme' })
const tile = (name: string): HTMLElement => within(group()).getByRole('radio', { name })
const worn = (): (string | null)[] => within(group()).getAllByRole('radio').filter((item) => item.getAttribute('aria-checked') === 'true').map((item) => item.textContent)
const click = (element: HTMLElement): Promise<void> => perform(() => void fireEvent.click(element))
const press = (key: string): Promise<void> => perform(() => void fireEvent.keyDown(document.activeElement ?? document.body, { key }))
const ownProperties = (): string[] => Array.from(root.style).filter((name) => name.startsWith('--'))

/** Main answers each save only when told to, oldest first. */
function holdSaves(): { save: ReturnType<typeof vi.spyOn>; answer(): Promise<void> } {
  const waiting: (() => void)[] = []
  const saved = dm.settings.setAppearance.bind(dm.settings)
  const save = vi.spyOn(dm.settings, 'setAppearance').mockImplementation(async (next) => {
    await new Promise<void>((done) => waiting.push(done))
    return saved(next)
  })
  return { save, answer: () => perform(() => waiting.shift()?.()) }
}

describe('ThemePicker: choosing a theme', () => {
  it('offers Mechanicus, Light and each own theme, with the worn one checked and the only tab stop', async () => {
    await mount({ ownThemes: [GREEN, PAPER], theme: PAPER.id })
    const tiles = within(group()).getAllByRole('radio')
    expect(tiles.map((item) => item.textContent?.replace('Aa', ''))).toEqual(['Mechanicus', 'Light', 'Forge green', 'Paper'])
    expect(tiles.map((item) => item.tabIndex)).toEqual([-1, -1, -1, 0])
    expect(tile('Paper').getAttribute('aria-checked')).toBe('true')
  })

  it('draws each tile in its own colors', async () => {
    await mount({ ownThemes: [GREEN] })
    const art = (name: string): string => tile(name).querySelector<HTMLElement>('.theme-art')!.style.getPropertyValue('--bg')
    expect([art('Mechanicus'), art('Light'), art('Forge green')]).toEqual(['#151211', '#f4f0e8', '#0b1a0b'])
  })

  it('sets data-theme and saves when Light is chosen, and takes it off again for Mechanicus', async () => {
    await mount()
    expect(root.dataset.theme).toBeUndefined()
    await click(tile('Light'))
    expect(root.dataset.theme).toBe('light')
    expect(dm.settings.appearance.theme).toBe('light')
    expect(worn()).toEqual(['AaLight'])
    await click(tile('Mechanicus'))
    expect(root.dataset.theme).toBeUndefined()
    expect(dm.settings.savedAppearance.map(({ theme }) => theme)).toEqual(['light', 'mechanicus'])
  })

  it('sets every token of an own theme on <html>, and switching back clears them all', async () => {
    await mount({ ownThemes: [GREEN, PAPER], theme: GREEN.id })
    const { tokens } = deriveTheme(GREEN)
    expect(ownProperties().sort()).toEqual(Object.keys(tokens).sort())
    for (const [token, value] of Object.entries(tokens)) expect(root.style.getPropertyValue(token), token).toBe(value)
    expect(root.dataset.theme).toBeUndefined()

    await click(tile('Paper'))
    expect(root.dataset.theme).toBe('light')
    expect(root.style.getPropertyValue('--bg')).toBe('#fdfdfb')

    await click(tile('Mechanicus'))
    expect(ownProperties()).toEqual([])
    expect(root.dataset.theme).toBeUndefined()
  })
})

describe('ThemePicker: the arrows and a refused choice', () => {
  it('moves the pick and the focus with the arrows, around both ends, and leaves other keys alone', async () => {
    await mount({ ownThemes: [GREEN] })
    act(() => tile('Mechanicus').focus())
    await press('ArrowRight')
    expect(document.activeElement).toBe(tile('Light'))
    await press('ArrowDown')
    expect(document.activeElement).toBe(tile('Forge green'))
    await press('ArrowRight')
    expect(document.activeElement).toBe(tile('Mechanicus'))
    await press('ArrowLeft')
    await press('ArrowUp')
    await press('a')
    expect(dm.settings.savedAppearance.map(({ theme }) => theme)).toEqual(['light', GREEN.id, 'mechanicus', GREEN.id, 'light'])
    expect(worn()).toEqual(['AaLight'])
  })

  it('applies both of two quick picks in order, so the last one is worn', async () => {
    await mount({ ownThemes: [GREEN] })
    const main = holdSaves()
    act(() => tile('Mechanicus').focus())
    await press('ArrowRight')
    expect(group().getAttribute('aria-busy')).toBe('true')
    await click(tile('Forge green'))
    expect(main.save).toHaveBeenCalledTimes(1)
    await main.answer()
    expect(root.dataset.theme).toBe('light')
    expect(group().getAttribute('aria-busy')).toBe('true')
    await main.answer()
    expect(dm.settings.savedAppearance.map(({ theme }) => theme)).toEqual(['light', GREEN.id])
    expect(root.dataset.theme).toBeUndefined()
    expect(root.style.getPropertyValue('--bg')).toBe('#0b1a0b')
    expect(worn()).toEqual(['AaForge green'])
    expect(group().getAttribute('aria-busy')).toBe('false')
  })

  it('keeps the worn theme and says why when main refuses the choice or cannot be reached', async () => {
    await mount()
    dm.settings.failures.push({ code: 'internal', message: 'The disk is full.' })
    await click(tile('Light'))
    expect(screen.getByText('The disk is full.')).toBeTruthy()
    vi.spyOn(dm.settings, 'setAppearance').mockRejectedValueOnce(new Error('Main is gone.'))
    await click(tile('Light'))
    expect(screen.getByText('Main is gone.')).toBeTruthy()
    expect(root.dataset.theme).toBeUndefined()
    expect(worn()).toEqual(['AaMechanicus'])
  })
})

describe('ThemePicker: the first paint', () => {
  it('ends the unpainted start only with the saved theme on, whether main answers or not', async () => {
    const seen: (string | undefined)[] = []
    const observer = new MutationObserver(() => seen.push(root.dataset.theme))
    observer.observe(root, { attributes: true, attributeFilter: ['data-appearance'] })
    await mount({ theme: 'light' })
    observer.disconnect()
    expect(seen).toEqual(['light'])
    expect(root.dataset.appearance).toBeUndefined()
    cleanup()

    root.dataset.appearance = 'pending'
    vi.spyOn(dm.settings, 'getAppearance').mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    await mount()
    expect(root.dataset.appearance).toBeUndefined()
    expect(root.dataset.theme).toBeUndefined()
  })
})

describe('ThemePicker: a window closed before main answers', () => {
  it.each(['answers', 'fails'])('changes nothing on <html> when main then %s', async (outcome) => {
    let settleRead = (): void => undefined
    vi.spyOn(dm.settings, 'getAppearance').mockImplementationOnce(() => new Promise((done, fail) => {
      settleRead = () => outcome === 'answers' ? done({ ok: true, data: { ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light' } }) : fail(new Error('gone'))
    }))
    await mount()
    cleanup()
    await perform(() => settleRead())
    expect(root.dataset.theme).toBeUndefined()
    expect(root.dataset.appearance).toBe('pending')
  })
})

describe('ThemePicker: removing an own theme', () => {
  it('falls back to Mechanicus in the same save when the worn theme is removed', async () => {
    await mount({ ownThemes: [GREEN, PAPER], theme: GREEN.id })
    await click(screen.getByRole('button', { name: 'Remove Forge green' }))
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'mechanicus', ownThemes: [PAPER] }])
    expect(ownProperties()).toEqual([])
    expect(worn()).toEqual(['AaMechanicus'])
    expect(document.activeElement).toBe(tile('Mechanicus'))
    expect(screen.queryByRole('radio', { name: 'Forge green' })).toBeNull()
  })

  it('keeps the worn theme when another one is removed', async () => {
    await mount({ ownThemes: [GREEN, PAPER], theme: GREEN.id })
    await click(screen.getByRole('button', { name: 'Remove Paper' }))
    expect(dm.settings.appearance).toMatchObject({ theme: GREEN.id, ownThemes: [GREEN] })
    expect(root.style.getPropertyValue('--bg')).toBe('#0b1a0b')
  })
})

describe('ThemePicker: the focus after Remove, and a tile whose Remove is pending', () => {
  const removeButton = (name: string): HTMLElement => screen.getByRole('button', { name: `Remove ${name}` })

  it('leaves the focus on Remove when main refuses to remove the worn theme', async () => {
    await mount({ ownThemes: [GREEN], theme: GREEN.id })
    act(() => removeButton('Forge green').focus())
    dm.settings.failures.push({ code: 'internal', message: 'The disk is full.' })
    await click(removeButton('Forge green'))
    expect(worn()).toEqual(['AaForge green'])
    expect(document.activeElement).toBe(removeButton('Forge green'))
  })

  it('puts the focus on the tile that is worn after Remove is pressed twice', async () => {
    await mount({ ownThemes: [GREEN], theme: 'light' })
    const button = removeButton('Forge green')
    act(() => button.focus())
    await perform(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light', ownThemes: [] }])
    expect(document.activeElement).toBe(tile('Light'))
  })

  it('leaves the focus where the person moved it before main answered', async () => {
    await mount({ ownThemes: [GREEN], theme: GREEN.id })
    const main = holdSaves()
    act(() => removeButton('Forge green').focus())
    await click(removeButton('Forge green'))
    const elsewhere = screen.getByRole('button', { name: 'Make your own' })
    act(() => elsewhere.focus())
    await main.answer()
    expect(worn()).toEqual(['AaMechanicus'])
    expect(document.activeElement).toBe(elsewhere)
  })

  it('saves no pick of a theme whose Remove was pressed first', async () => {
    await mount({ ownThemes: [GREEN] })
    await perform(() => {
      fireEvent.click(removeButton('Forge green'))
      fireEvent.click(tile('Forge green'))
    })
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes: [] }])
    expect(dm.settings.appearance.theme).toBe('mechanicus')
    expect(worn()).toEqual(['AaMechanicus'])
  })
})

const form = (): HTMLElement => screen.getByRole('form', { name: 'Make your own theme' })
const typeName = (value: string): void => void fireEvent.change(within(form()).getByLabelText('Name'), { target: { value } })
const setColor = (label: RegExp, value: string): void => void fireEvent.change(within(form()).getByLabelText(label), { target: { value } })
const saveTheme = (): Promise<void> => click(within(form()).getByRole('button', { name: 'Save theme' }))
const preview = (token: string): string => within(form()).getByRole('img', { name: 'Preview of the theme' }).style.getPropertyValue(token)

describe('ThemePicker: Make your own', () => {
  it('builds a theme from a name, a base and four colors, then saves and wears it', async () => {
    await mount()
    await click(screen.getByRole('button', { name: 'Make your own' }))
    expect(within(form()).getByRole('button', { name: 'Save theme' })).toHaveProperty('disabled', true)
    typeName('  Forge green ')
    setColor(/^Background/, '#0b1a0b')
    setColor(/^Text/, '#33ff66')
    setColor(/^Accent/, '#33ff66')
    setColor(/^Primary/, '#2a8f3a')
    expect(ownProperties()).toEqual([])
    await saveTheme()
    expect(dm.settings.savedAppearance).toEqual([{ ...DEFAULT_APPEARANCE_SETTINGS, theme: GREEN.id, ownThemes: [GREEN] }])
    expect(root.style.getPropertyValue('--ink')).toBe('#33ff66')
    expect(worn()).toEqual(['AaForge green'])
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('previews the derived tokens as the colors change and lists every color the floors moved', async () => {
    await mount()
    await click(screen.getByRole('button', { name: 'Make your own' }))
    expect(preview('--bg')).toBe('#151211')
    setColor(/^Primary/, '#ffe600')
    const { moved } = deriveTheme({ base: 'dark', colors: { ...seeds('dark'), primary: '#ffe600' } })
    expect(preview('--primary')).toBe('#786b00')
    const notes = within(within(form()).getByRole('list', { name: 'Moved colors' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(notes).toHaveLength(moved.length)
    for (const [index, { token, from, to }] of moved.entries()) expect(notes[index]).toBe(`${token.slice(2)} ${from} becomes  ${to}`)
    expect(notes).toContain('primary #ffe600 becomes  #786b00')
  })

  it('moves the untouched colors to the other base and keeps the picked one', async () => {
    await mount()
    await click(screen.getByRole('button', { name: 'Make your own' }))
    setColor(/^Accent/, '#2f7de0')
    await click(within(form()).getByRole('radio', { name: 'Light' }))
    typeName('Paper')
    await saveTheme()
    expect(dm.settings.appearance.ownThemes).toEqual([{ id: 'own-paper', name: 'Paper', base: 'light', colors: { ...seeds('light'), accent: '#2f7de0' } }])
    expect(root.dataset.theme).toBe('light')
  })
})

describe('ThemePicker: Make your own, refused, renamed or left', () => {
  it('warns of a fault before the save, and shows main\u2019s refusal without applying the theme', async () => {
    await mount({ theme: 'light' })
    await click(screen.getByRole('button', { name: 'Make your own' }))
    typeName('Faulty')
    setColor(/^Accent/, '#151211')
    expect(within(form()).getByRole('status').textContent).toContain('The accent color #151211 is too close to the background #151211')
    const message = 'The theme "Faulty" cannot be used. The accent color is too close.'
    dm.settings.failures.push({ code: 'invalid_input', message })
    await saveTheme()
    expect(within(form()).getByRole('alert').textContent).toBe(message)
    expect(root.dataset.theme).toBe('light')
    expect(ownProperties()).toEqual([])
    expect(worn()).toEqual(['AaLight'])
  })

  it('numbers the id of a second theme with the same name, and names one with no Latin letters', async () => {
    await mount({ ownThemes: [GREEN] })
    for (const name of ['Forge Green', '森']) {
      await click(screen.getByRole('button', { name: 'Make your own' }))
      typeName(name)
      await saveTheme()
    }
    expect(dm.settings.appearance.ownThemes.map(({ id }) => id)).toEqual([GREEN.id, 'own-forge-green-2', 'own-theme'])
  })

  it('closes on Cancel with nothing saved, and offers no form at the limit', async () => {
    await mount()
    await click(screen.getByRole('button', { name: 'Make your own' }))
    await click(within(form()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form')).toBeNull()
    expect(dm.settings.savedAppearance).toEqual([])
    cleanup()
    await mount({ ownThemes: Array.from({ length: OWN_THEME_LIMIT }, (_, index) => ({ ...GREEN, id: `own-${index}` })) })
    expect(screen.getByRole('button', { name: 'Make your own' })).toHaveProperty('disabled', true)
    expect(screen.getByText(/You have 12 own themes/)).toBeTruthy()
  })
})

/** The colors the form starts from on a base. */
function seeds(base: 'dark' | 'light'): OwnTheme['colors'] {
  const tokens = BASE_TOKENS[base]
  return { background: tokens['--bg'], text: tokens['--ink'], accent: tokens['--accent'], primary: tokens['--primary'] }
}

describe('ThemePicker: an open chat terminal', () => {
  const pane = (agent: string): JSX.Element => (
    <TerminalPane folder="/a" chat={chatRecord({ id: 'chat_a', folder: '/a', title: 'Fix', agent })} agentName="Agent" kit={kit} scheduler={new ManualScheduler()} />
  )

  it('repaints a Claude terminal in Light without opening the chat again', async () => {
    installRootTokens()
    await mount({}, pane('claude'))
    expect(kit.latest().options).toMatchObject({ theme: { background: BASE_TOKENS.dark['--code-bg'] }, minimumContrast: 1 })
    await click(tile('Light'))
    expect(kit.views).toHaveLength(1)
    expect(kit.latest().looks.at(-1)).toMatchObject({
      theme: { background: BASE_TOKENS.light['--code-bg'], red: BASE_TOKENS.light['--term-red'] }, minimumContrast: 4.5
    })
    expect(dm.settings.appearance.theme).toBe('light')
  })

  it('keeps OMP\u2019s own colors for an OMP chat, and moves only the ones OMP leaves to the app', async () => {
    installRootTokens()
    dm.ompTheme = { background: '#101820', red: '#ff0033' }
    await mount({}, pane('omp'))
    await click(tile('Light'))
    expect(kit.views).toHaveLength(1)
    expect(kit.latest().looks.at(-1)).toMatchObject({
      theme: { background: '#101820', red: '#ff0033', green: BASE_TOKENS.light['--term-green'] }, minimumContrast: 1
    })
  })
})

describe('ThemePicker: an open OMP terminal whose theme has no background', () => {
  it('stays on the dark terminal background when Light is chosen, so OMP\u2019s light text reads', async () => {
    installRootTokens()
    dm.ompTheme = { foreground: '#e6e6e6' }
    await mount({}, <TerminalPane folder="/a" chat={chatRecord({ id: 'chat_o', folder: '/a', title: 'Fix', agent: 'omp' })} agentName="Agent" kit={kit} scheduler={new ManualScheduler()} />)
    await click(tile('Light'))
    expect(root.dataset.theme).toBe('light')
    expect(kit.latest().looks.at(-1)).toMatchObject({ theme: { background: BASE_TOKENS.dark['--code-bg'], foreground: '#e6e6e6' }, minimumContrast: 1 })
  })
})

describe('the Next theme command', () => {
  const next = (): Promise<void> => perform(() => void fireEvent.keyDown(document.body, { key: 'F8', code: 'F8', ctrlKey: true }))
  beforeEach(() => {
    dm.settings.keymap = toSavedKeymap({ 'theme.next': [keyChord('F8', { ctrl: true })] })
  })

  it('walks Mechanicus, Light and the own themes, and round again', async () => {
    await mount({ ownThemes: [GREEN] })
    for (let count = 0; count < 4; count++) await next()
    expect(dm.settings.savedAppearance.map(({ theme }) => theme)).toEqual(['light', GREEN.id, 'mechanicus', 'light'])
    expect(root.dataset.theme).toBe('light')
  })

  it('reports a refused save and keeps the theme', async () => {
    await mount()
    dm.settings.failures.push({ code: 'internal', message: 'The disk is full.' })
    await next()
    expect(screen.getByText('The disk is full.')).toBeTruthy()
    expect(root.dataset.theme).toBeUndefined()
  })

  it('keeps a theme being saved by Make your own, and steps on from it', async () => {
    await mount()
    await click(screen.getByRole('button', { name: 'Make your own' }))
    typeName('Forge green')
    setColor(/^Background/, '#0b1a0b')
    setColor(/^Text/, '#33ff66')
    setColor(/^Accent/, '#33ff66')
    setColor(/^Primary/, '#2a8f3a')
    const main = holdSaves()
    await saveTheme()
    // The form's name field has the focus, where a command key still runs.
    await next()
    expect(main.save).toHaveBeenCalledTimes(1)
    await main.answer()
    expect(worn()).toEqual(['AaForge green'])
    await main.answer()
    expect(dm.settings.savedAppearance).toEqual([
      { ...DEFAULT_APPEARANCE_SETTINGS, theme: GREEN.id, ownThemes: [GREEN] },
      { ...DEFAULT_APPEARANCE_SETTINGS, theme: 'mechanicus', ownThemes: [GREEN] }
    ])
    expect(dm.settings.appearance.ownThemes).toEqual([GREEN])
    expect(within(group()).getAllByRole('radio').map((item) => item.textContent)).toEqual(['AaMechanicus', 'AaLight', 'AaForge green'])
    expect(worn()).toEqual(['AaMechanicus'])
  })
})

describe('appearance saves in a row', () => {
  it.each([
    ['refuses', (): void => void dm.settings.failures.push({ code: 'invalid_input', message: 'The appearance settings are invalid.' })],
    ['cannot be reached for', (): void => void vi.spyOn(dm.settings, 'setAppearance').mockRejectedValueOnce(new Error('Main is gone.'))]
  ])('runs the next save from the unchanged value when main %s the one before it', async (_, fail) => {
    await mount({ ownThemes: [GREEN] })
    fail()
    // Both start before main answers the first.
    await perform(() => {
      fireEvent.click(tile('Light'))
      fireEvent.click(screen.getByRole('radio', { name: /^Gradient/ }))
    })
    expect(dm.settings.appearance).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes: [GREEN], backdrop: 'gradient' })
    expect(root.dataset.theme).toBeUndefined()
    expect(worn()).toEqual(['AaMechanicus'])
    expect(screen.getByText(/The appearance settings are invalid\.|Main is gone\./)).toBeTruthy()
    expect(group().getAttribute('aria-busy')).toBe('false')
  })

  it('builds each save from what main answered, so a pick and a backdrop choice made together both stay', async () => {
    await mount()
    const main = holdSaves()
    await perform(() => {
      fireEvent.click(tile('Light'))
      fireEvent.click(screen.getByRole('radio', { name: /^Gradient/ }))
    })
    await main.answer()
    await main.answer()
    expect(dm.settings.savedAppearance).toEqual([
      { ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light' },
      { ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light', backdrop: 'gradient' }
    ])
  })

})

describe('a usage unit chosen beside a theme', () => {
  it.each([
    ['during the theme save', ['Light', 'Tokens']],
    ['just before the theme', ['Tokens', 'Light']]
  ])('loses neither when it is chosen %s', async (_, picks) => {
    await mount({ backdrop: 'gradient' })
    const main = holdSaves()
    // The second pick comes while main still holds the first save.
    for (const pick of picks) await click(pick === 'Tokens' ? screen.getByRole('radio', { name: 'Tokens' }) : tile(pick))
    expect(main.save).toHaveBeenCalledTimes(1)
    await main.answer()
    await main.answer()
    expect(dm.settings.appearance).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient', theme: 'light', usageUnit: 'tokens' })
    expect(root.dataset.theme).toBe('light')
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Tokens' }).checked).toBe(true)
  })
})

describe('appearance saves that have nothing to save', () => {
  it('saves nothing for a pick of the theme already worn once the saves before it are done', async () => {
    await mount()
    await perform(() => {
      fireEvent.click(tile('Light'))
      fireEvent.click(tile('Light'))
    })
    expect(dm.settings.savedAppearance.map(({ theme }) => theme)).toEqual(['light'])
    expect(group().getAttribute('aria-busy')).toBe('false')
  })

  it('fails a save started before main has answered the first read, and saves nothing', async () => {
    vi.spyOn(dm.settings, 'getAppearance').mockImplementationOnce(() => new Promise(() => undefined))
    let failure: unknown
    function EarlySave(): null {
      const { save } = useAppearance()
      useEffect(() => {
        save((current) => ({ ...current, theme: 'light' })).catch((error: unknown) => { failure = error })
      }, [save])
      return null
    }
    render(<AppearanceProvider><EarlySave /></AppearanceProvider>)
    await settle()
    expect(failure).toEqual(new Error('The appearance settings have not been read yet.'))
    expect(dm.settings.savedAppearance).toEqual([])
  })
})

it('lists no moved colors for a theme whose picked colors are all readable', async () => {
  await mount()
  await click(screen.getByRole('button', { name: 'Make your own' }))
  expect(within(form()).getByRole('list', { name: 'Moved colors' })).toBeTruthy()
  await click(within(form()).getByRole('radio', { name: 'Light' }))
  expect(within(form()).queryByRole('list', { name: 'Moved colors' })).toBeNull()
  expect(within(form()).queryByText(/Moved lighter or darker/)).toBeNull()
})
