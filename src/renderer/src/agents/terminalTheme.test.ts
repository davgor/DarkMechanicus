// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { installRootTokens, tokenSource } from '../__mocks__/rootTokens'
import { appTerminalLook, chatTerminalTheme, rootTokens, terminalTheme, type TerminalTheme } from './terminalTheme'

/** A token of styles.css without its spaces: the browser serializes `rgba(1, 2, 3, 0.2)` without them. */
const token = (name: string): string => tokenSource(name).replace(/\s/g, '')
const squashed = (theme: TerminalTheme): Record<string, string> => Object.fromEntries(Object.entries(theme).map(([color, value]) => [color, value.replace(/\s/g, '')]))

afterEach(() => {
  document.head.innerHTML = ''
  delete document.documentElement.dataset.theme
})

describe('terminalTheme', () => {
  it('takes every color from the :root tokens of styles.css', () => {
    installRootTokens()

    const theme = terminalTheme(rootTokens(document))

    expect(squashed(theme)).toEqual({
      background: token('--code-bg'),
      foreground: token('--ink'),
      cursor: token('--accent'),
      cursorAccent: token('--code-bg'),
      selectionBackground: token('--primary-soft'),
      black: token('--term-black'),
      red: token('--term-red'),
      green: token('--term-green'),
      yellow: token('--term-yellow'),
      blue: token('--term-blue'),
      magenta: token('--term-magenta'),
      cyan: token('--term-cyan'),
      white: token('--term-white'),
      brightBlack: token('--term-bright-black'),
      brightRed: token('--term-bright-red'),
      brightGreen: token('--term-bright-green'),
      brightYellow: token('--term-bright-yellow'),
      brightBlue: token('--term-bright-blue'),
      brightMagenta: token('--term-bright-magenta'),
      brightCyan: token('--term-bright-cyan'),
      brightWhite: token('--term-bright-white')
    })
    expect(Object.values(theme).every((value) => /^(#[0-9a-f]{6}|rgba\()/i.test(value))).toBe(true)
  })

  it('leaves a color whose token is missing to xterm', () => {
    const tokens: Record<string, string> = { '--code-bg': '#000000', '--ink': ' #ffffff ' }
    expect(terminalTheme((name) => (tokens[name] ?? '').trim())).toEqual({ background: '#000000', foreground: '#ffffff', cursorAccent: '#000000' })
  })
})

describe('chatTerminalTheme', () => {
  const OMP = { background: '#101820', foreground: '#e0e0e0', red: '#ff0033', brightBlack: '#667788' }

  it('lets an OMP chat take OMP\u2019s theme key by key, with every other key from the app tokens', () => {
    installRootTokens()
    const read = rootTokens(document)

    const theme = chatTerminalTheme(read, 'omp', OMP)

    expect(theme).toEqual({ ...terminalTheme(read), ...OMP })
    expect(theme.background).toBe('#101820')
    expect(theme.green).toBe(terminalTheme(read).green)
    expect(theme.cursor).toBe(terminalTheme(read).cursor)
  })

  it('fills what OMP leaves out from the dark theme when OMP gives no background and a light theme is worn', () => {
    installRootTokens()
    document.documentElement.dataset.theme = 'light'
    const read = rootTokens(document)
    const theme = chatTerminalTheme(read, 'omp', { foreground: '#e6e6e6', red: '#ff0033' })
    delete document.documentElement.dataset.theme
    const dark = terminalTheme(rootTokens(document))

    expect(read('--code-bg')).toBe('#faf7f1')
    expect(squashed(theme)).toEqual({ ...squashed(dark), foreground: '#e6e6e6', red: '#ff0033' })
    expect(theme.background).toBe('#100d0c')
  })

  it('leaves a background OMP gives, and a dark theme that is worn, as they were', () => {
    installRootTokens()
    const dark = rootTokens(document)
    expect(chatTerminalTheme(dark, 'omp', { foreground: '#e6e6e6' })).toEqual({ ...terminalTheme(dark), foreground: '#e6e6e6' })
    document.documentElement.dataset.theme = 'light'
    const light = rootTokens(document)
    expect(chatTerminalTheme(light, 'omp', { background: '#fffdf5' })).toEqual({ ...terminalTheme(light), background: '#fffdf5' })
  })

  it('keeps the app palette for an OMP chat with no theme, and for every other agent', () => {
    installRootTokens()
    const read = rootTokens(document)

    expect(chatTerminalTheme(read, 'omp', null)).toEqual(terminalTheme(read))
    expect(chatTerminalTheme(read, 'claude', OMP)).toEqual(terminalTheme(read))
    expect(chatTerminalTheme(read, 'cu_custom1', OMP)).toEqual(terminalTheme(read))
  })

  it('ignores a value that is not a #rrggbb color and a key xterm does not have', () => {
    const read = (name: string): string => (name === '--code-bg' ? '#000000' : '')

    const theme = chatTerminalTheme(read, 'omp', { background: 'url(x)', red: 'red', foreground: '#fff', nope: '#123456' } as TerminalTheme)

    expect(theme).toEqual({ background: '#000000', cursorAccent: '#000000' })
  })
})

describe('appTerminalLook', () => {
  it('prints every color as the CLI asked on Mechanicus, and lifts text to 4.5:1 on the light theme', () => {
    installRootTokens()
    const dark = appTerminalLook(rootTokens(document))
    expect(dark).toEqual({ theme: terminalTheme(rootTokens(document)), minimumContrast: 1 })

    document.documentElement.dataset.theme = 'light'
    const light = appTerminalLook(rootTokens(document))
    expect(light.minimumContrast).toBe(4.5)
    expect(light.theme).toMatchObject({ background: '#faf7f1', foreground: '#1f1a16', white: '#5a5046', brightWhite: '#3d342c' })
  })

  it('goes by the background, so an own theme follows its base and a missing token leaves colors alone', () => {
    expect(appTerminalLook((name) => (name === '--code-bg' ? '#fdfdfb' : '')).minimumContrast).toBe(4.5)
    expect(appTerminalLook((name) => (name === '--code-bg' ? '#071207' : '')).minimumContrast).toBe(1)
    expect(appTerminalLook(() => '').minimumContrast).toBe(1)
  })
})

describe('rootTokens', () => {
  it('reads a token of the document root, trimmed, and nothing for an unknown one', () => {
    const sheet = document.createElement('style')
    sheet.textContent = ':root { --font-mono: "IBM Plex Mono", monospace; }'
    document.head.append(sheet)
    const read = rootTokens(document)
    expect(read('--font-mono')).toBe('"IBM Plex Mono",monospace')
    expect(read('--nope')).toBe('')
  })
})
