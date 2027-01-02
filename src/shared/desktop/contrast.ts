/**
 * The WCAG contrast math and the color pairs every theme must keep, from section 5 of docs/design/palette.md. The
 * palette guard (theme.contrast.test.ts) holds the two stylesheet themes to them and `deriveTheme` every own theme, so
 * a pair added here binds both.
 */
import type { ThemeBase } from './baseTokens'

/** An sRGB color: 0–255 channels, 0–1 alpha. */
export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
const RGBA = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i

/** `#rrggbb`, `rgb()`, `rgba()` or `transparent`; anything else, including `var()`, is not a color these checks can measure. */
export function parseColor(value: string | undefined): Rgba | undefined {
  if (value?.trim() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  const hex = HEX.exec(value?.trim() ?? '')
  if (hex) return { r: parseInt(hex[1], 16), g: parseInt(hex[2], 16), b: parseInt(hex[3], 16), a: 1 }
  const rgba = RGBA.exec(value?.trim() ?? '')
  if (rgba) return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) }
  return undefined
}

/** `top` painted over the opaque color `bottom` (source-over, in sRGB as browsers blend). */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const blend = (t: number, b: number): number => t * top.a + b * (1 - top.a)
  return { r: blend(top.r, bottom.r), g: blend(top.g, bottom.g), b: blend(top.b, bottom.b), a: 1 }
}

/** One sRGB channel, 0–1, as linear light. */
export function linearChannel(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.x relative luminance. */
function luminance({ r, g, b }: Rgba): number {
  return 0.2126 * linearChannel(r / 255) + 0.7152 * linearChannel(g / 255) + 0.0722 * linearChannel(b / 255)
}

/** WCAG 2.x contrast ratio of two opaque colors, from 1 to 21. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** One pair from the palette doc's contrast tables. */
export interface ContrastCheck {
  /** The text or indicator token. */
  fg: string
  /** What it sits on, bottom layer first. The first is an opaque surface; translucent tokens above it are composited. */
  bg: string[]
  /** The foreground's own tint at this opacity, laid over `bg` first, as inside a state pill. */
  tint?: number
  min: number
}

export function describeCheck({ fg, bg, tint }: ContrastCheck): string {
  const below = [...bg].reverse().join(' over ')
  return tint === undefined ? `${fg} on ${below}` : `${fg} in its ${Math.round(tint * 100)}% tint over ${below}`
}

/** The contrast ratio of one check, its tokens read through `colorOf`, or why it cannot be measured. */
export function measureCheck(colorOf: (token: string) => Rgba | undefined, { fg, bg, tint }: ContrastCheck): number | string {
  const missing = [fg, ...bg].find((token) => colorOf(token) === undefined)
  if (missing !== undefined) return `${missing} is not a color token`
  const color = colorOf(fg) as Rgba
  let ground = colorOf(bg[0]) as Rgba
  if (ground.a !== 1) return `${bg[0]} is translucent; name the surface under it`
  for (const token of bg.slice(1)) ground = over(colorOf(token) as Rgba, ground)
  if (tint !== undefined) ground = over({ ...color, a: tint }, ground)
  return contrastRatio(over(color, ground), ground)
}

/** The contrast ratio of one check against a theme's tokens, or why it cannot be measured. */
export function checkRatio(tokens: Record<string, string>, check: ContrastCheck): number | string {
  return measureCheck((token) => parseColor(tokens[token]), check)
}

/** Every check the tokens fail, in order, each with its ratio or why it cannot be measured. */
export function contrastFailures(tokens: Record<string, string>, checks: readonly ContrastCheck[]): string[] {
  return checks.flatMap((check) => {
    const ratio = checkRatio(tokens, check)
    if (typeof ratio === 'string') return [`${describeCheck(check)}: ${ratio}`]
    return ratio >= check.min ? [] : [`${describeCheck(check)}: ${ratio.toFixed(2)} (needs ${check.min})`]
  })
}

const TEXT_SURFACES = ['--bg', '--panel', '--panel-2', '--sidebar']
const TEXT_TOKENS = ['--ink', '--ink-2', '--muted', '--ink-soft', '--ink-display', '--accent']
const STATE_TOKENS = [
  '--st-accepted',
  '--st-review',
  '--st-running',
  '--st-ready',
  '--st-waiting',
  '--st-failed',
  '--st-blocked',
  '--attention'
]
const RING_SURFACES = ['--bg', '--panel', '--panel-2', '--panel-3', '--sidebar', '--node-bg']
const DIFF_SURFACES = ['--diff-add-bg', '--diff-del-bg', '--diff-hunk-bg', '--code-bg']
const BODY = 4.5
const NON_TEXT = 3

/** Every pair and threshold in sections 5.1 to 5.5 of docs/design/palette.md. The 5.6 checks are advisory. */
export const PALETTE_CHECKS: readonly ContrastCheck[] = [
  // 5.1 Text on surfaces; --faint is decorative.
  ...TEXT_TOKENS.flatMap((fg) => TEXT_SURFACES.map((surface) => ({ fg, bg: [surface], min: BODY }))),
  ...TEXT_SURFACES.map((surface) => ({ fg: '--faint', bg: [surface], min: NON_TEXT })),
  // 5.2 State labels: on a panel, on a graph node card, and inside the pill's 12% tint over a panel.
  ...STATE_TOKENS.flatMap((fg) => [
    { fg, bg: ['--panel'], min: BODY },
    { fg, bg: ['--node-bg'], min: BODY },
    { fg, bg: ['--panel'], tint: 0.12, min: BODY }
  ]),
  // 5.3 Text on fills.
  { fg: '--accent-ink', bg: ['--accent'], min: BODY },
  { fg: '--danger-ink', bg: ['--danger'], min: BODY },
  { fg: '--primary-ink', bg: ['--primary'], min: BODY },
  { fg: '--primary-ink', bg: ['--primary-hover'], min: BODY },
  { fg: '--danger-ink', bg: ['--btn-danger-hover'], min: BODY },
  { fg: '--ink', bg: ['--sidebar', '--primary-soft'], min: BODY },
  { fg: '--ink', bg: ['--panel', '--primary-soft'], min: BODY },
  // 5.4 The crimson ring is a non-text indicator.
  ...RING_SURFACES.map((surface) => ({ fg: '--ring', bg: [surface], min: NON_TEXT })),
  // 5.5 Other tones.
  { fg: '--tone-edited', bg: ['--panel'], min: BODY },
  { fg: '--tone-ok', bg: ['--panel'], min: BODY },
  { fg: '--accent', bg: ['--panel', '--accent-soft'], min: BODY },
  { fg: '--lens', bg: ['--sidebar'], min: BODY },
  // Settings → Usage: a link under the pointer, a meter's reset over the page, and its bar on the track.
  { fg: '--accent-hover', bg: ['--panel'], min: BODY },
  { fg: '--ink', bg: ['--panel-3'], min: BODY },
  ...['--tone-ok', '--accent'].map((fg) => ({ fg, bg: ['--panel-3'], min: NON_TEXT })),
  // Diff view: text and gutter on each line tint, and the code surface.
  ...['--ink', '--diff-gutter-ink'].flatMap((fg) => DIFF_SURFACES.map((surface) => ({ fg, bg: [surface], min: BODY }))),
  { fg: '--diff-add-ink', bg: ['--diff-add-bg'], min: BODY },
  { fg: '--diff-del-ink', bg: ['--diff-del-bg'], min: BODY }
]

/**
 * The extremes of the Antics art as pseudo-tokens: no pixel of it is darker than black or brighter than white, so a
 * glass tint whose text passes over both passes over any scene.
 */
export const ART_TOKENS = { '--black-art': '#000000', '--white-art': '#ffffff' } as const

const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
export const ANSI_TOKENS = [...ANSI_COLORS.map((name) => `--term-${name}`), ...ANSI_COLORS.map((name) => `--term-bright-${name}`)]

/** The text on the panes and menus over the Antics scene, were its art all one color. */
const overArt = (art: keyof typeof ART_TOKENS): ContrastCheck[] =>
  ['--glass-bg-pane-antics', '--glass-bg-strong'].flatMap((tint) =>
    ['--ink', '--muted', '--accent'].map((fg) => ({ fg, bg: [art, tint], min: BODY }))
  )

/**
 * Text over the scene with no glass of its own: the to-do card, chat details, notices and the epic's terminal notes.
 * `--ink-2` is the epic's no-agents note (`.ew-empty`).
 */
const onPlate = (art: keyof typeof ART_TOKENS): ContrastCheck[] =>
  ['--ink', '--ink-2', '--muted', '--accent', '--danger-text', '--st-failed'].map((fg) => ({ fg, bg: [art, '--antics-plate'], min: BODY }))

/** A glass tint where both glows of the gradient backdrop overlap at full strength. */
const overGlows = (tint: string): string[] => ['--bg', '--glow-crimson', '--glow-brass', tint]

/** The text pairs the light theme adds: sceneContrast.test.ts and styles.test.ts measure the Mechanicus glass. */
export const LIGHT_CHECKS: readonly ContrastCheck[] = [
  // Danger text, which the light theme splits from the pale danger fill.
  ...TEXT_SURFACES.map((surface) => ({ fg: '--danger-text', bg: [surface], min: BODY })),
  // Antics: the panes, menus and text plates over the scene, and the speech bubble in it.
  ...overArt('--black-art'),
  ...onPlate('--black-art'),
  ...['--ink', '--muted'].map((fg) => ({ fg, bg: ['--antics-bubble'], min: BODY })),
  // The gradient backdrop behind each glass tint.
  ...['--glass-bg', '--glass-bg-pane'].flatMap((tint) => ['--ink', '--muted'].map((fg) => ({ fg, bg: overGlows(tint), min: BODY }))),
  // Chat terminals: every ANSI color as text on the terminal's background.
  ...ANSI_TOKENS.map((fg) => ({ fg, bg: ['--code-bg'], min: BODY }))
]

const LIGHT_BASE_CHECKS: readonly ContrastCheck[] = [
  ...PALETTE_CHECKS,
  ...LIGHT_CHECKS,
  ...overArt('--white-art'),
  ...onPlate('--white-art'),
  ...['--ink', '--muted'].map((fg) => ({ fg, bg: overGlows('--glass-bg-strong'), min: BODY })),
  ...[...TEXT_SURFACES, '--panel-3'].map((surface) => ({ fg: '--role-techmarine', bg: [surface], min: BODY })),
  ...['--glass-bg', '--glass-bg-strong', '--glass-bg-pane'].map((tint) => ({ fg: '--role-techmarine', bg: overGlows(tint), min: BODY })),
  ...['--edge', '--edge-waiting'].map((fg) => ({ fg, bg: ['--bg'], min: NON_TEXT })),
  { fg: '--desktop-lock', bg: ['--sidebar'], min: NON_TEXT }
]

/**
 * Every pair an own theme is held to, by its base: the two lists above, and the pairs other tests hold the built-in
 * themes to, which a person's colors could break (menus over the glows, the Techmarine's role color, graph edges and
 * the desktop lock). White art takes the place of the decoded scene that sceneContrast.test.ts measures.
 *
 * A dark base leaves out what Mechanicus does not keep either: it has no plate, as its light ink reads on the dark art,
 * and its ANSI black and bright black stay dark, because a CLI paints them as backgrounds under other colors.
 */
export const OWN_THEME_CHECKS: Readonly<Record<ThemeBase, readonly ContrastCheck[]>> = {
  light: LIGHT_BASE_CHECKS,
  dark: LIGHT_BASE_CHECKS.filter(({ fg, bg }) => !bg.includes('--antics-plate') && !(bg[0] === '--code-bg' && /^--term-(bright-)?black$/.test(fg)))
}
