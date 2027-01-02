import { TERMINAL_COLOR, TERMINAL_COLOR_KEYS, type TerminalColors } from '../../../shared/agents/terminalColors'
import { BASE_TOKENS, type ColorToken } from '../../../shared/desktop/baseTokens'
import { contrastRatio, parseColor } from '../../../shared/desktop/contrast'

/**
 * A chat terminal's colors and face (`docs/design/chat-shells.md`, "Theme"). xterm takes colors in JavaScript,
 * so they are read from the `:root` tokens of `styles.css`, which keeps the palette in that one block.
 */

/** Which `:root` token each of xterm's theme colors (`ITheme`) comes from. */
const THEME_TOKENS = {
  background: '--code-bg',
  foreground: '--ink',
  cursor: '--accent',
  cursorAccent: '--code-bg',
  selectionBackground: '--primary-soft',
  black: '--term-black',
  red: '--term-red',
  green: '--term-green',
  yellow: '--term-yellow',
  blue: '--term-blue',
  magenta: '--term-magenta',
  cyan: '--term-cyan',
  white: '--term-white',
  brightBlack: '--term-bright-black',
  brightRed: '--term-bright-red',
  brightGreen: '--term-bright-green',
  brightYellow: '--term-bright-yellow',
  brightBlue: '--term-bright-blue',
  brightMagenta: '--term-bright-magenta',
  brightCyan: '--term-bright-cyan',
  brightWhite: '--term-bright-white'
} as const

/** The token of the app's monospace face. */
export const TERMINAL_FONT_TOKEN = '--font-mono'

/** xterm's theme colors, as CSS colors. */
export type TerminalTheme = TerminalColors

/** How a terminal paints: its colors, and the contrast xterm lifts each cell's text to against its own background. */
export interface TerminalLook {
  theme: TerminalTheme
  /** From 1, which leaves every color as the CLI asked for it, to 21. */
  minimumContrast: number
}

/** The value of a `:root` token, or '' when there is none. */
export type TokenReader = (name: string) => string

/**
 * The terminal's colors from the tokens; a color whose token is missing is left to xterm's default. `override` (OMP's
 * theme) replaces the tokens key by key; it is data, so only known keys with a `#rrggbb` value count.
 */
export function terminalTheme(read: TokenReader, override: TerminalColors | null = null): TerminalTheme {
  const theme: TerminalTheme = {}
  for (const [color, name] of Object.entries(THEME_TOKENS) as [keyof TerminalTheme, string][]) {
    const value = read(name)
    if (value !== '') {
      theme[color] = value
    }
  }
  for (const key of TERMINAL_COLOR_KEYS) {
    const value = override?.[key]
    if (value !== undefined && TERMINAL_COLOR.test(value)) {
      theme[key] = value
    }
  }
  return theme
}

const WHITE = { r: 255, g: 255, b: 255, a: 1 }
const BLACK = { r: 0, g: 0, b: 0, a: 1 }

/** Whether the terminal background the tokens give is a light one. */
function lightGround(read: TokenReader): boolean {
  const ground = parseColor(read(THEME_TOKENS.background))
  return ground !== undefined && contrastRatio(ground, BLACK) > contrastRatio(ground, WHITE)
}

/** Mechanicus's tokens, whatever theme is worn. */
const darkTokens: TokenReader = (name) => BASE_TOKENS.dark[name as ColorToken] ?? ''

/**
 * A chat's theme: an OMP chat takes OMP's theme over the tokens; any other agent keeps the app's palette. An OMP theme
 * is made for a dark terminal unless it says otherwise, so one that gives no background is laid over Mechanicus's
 * tokens while a light theme is worn: its own light text would not read on a light `--code-bg`.
 */
export function chatTerminalTheme(read: TokenReader, agent: string, omp: TerminalColors | null): TerminalTheme {
  if (agent !== 'omp' || omp === null) return terminalTheme(read)
  const ownGround = omp.background !== undefined && TERMINAL_COLOR.test(omp.background)
  return terminalTheme(ownGround || !lightGround(read) ? read : darkTokens, omp)
}

/**
 * The app's own look. On a light `--code-bg` the ANSI colors are deep enough to read as text, white included, so a CLI
 * that prints white on a colored background, or pale RGB text meant for a dark terminal, would print dark on dark or
 * pale on pale: there xterm moves each cell's text to 4.5:1. A dark theme prints every color as it is.
 */
export function appTerminalLook(read: TokenReader): TerminalLook {
  return { theme: terminalTheme(read), minimumContrast: lightGround(read) ? 4.5 : 1 }
}

/** Reads tokens as the document root computes them. */
export function rootTokens(doc: Document): TokenReader {
  const style = getComputedStyle(doc.documentElement)
  return (name) => style.getPropertyValue(name).trim()
}
