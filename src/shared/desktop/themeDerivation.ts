/**
 * A person's own theme: four colors on a base, from which `deriveTheme` works out every color token the base declares.
 * Surfaces and lines step from the background and text greys from the text as far as the base's own do, `--accent`,
 * `--primary` and `--ring` come from their seeds, and everything else (states, diff tints, terminal colors) starts at
 * the base's value. A token that misses one of its base's `OWN_THEME_CHECKS` then moves in OKLCH lightness only, away
 * from what it sits on and no further than it must.
 *
 * A new token needs nothing here when the base's value suits every theme. One that should follow a seed goes into
 * `SURFACES`, `TEXT_GREYS` or `TINTS`; its contrast pairs go into contrast.ts.
 */
import { z } from 'zod'
import { BASE_TOKENS, type ColorToken, type ThemeBase } from './baseTokens'
import { ART_TOKENS, contrastRatio, describeCheck, measureCheck, OWN_THEME_CHECKS, parseColor, type ContrastCheck, type Rgba } from './contrast'
import { colorDistance, fromLch, toLch, type Lch } from './oklch'

const seedColor = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, 'Use a color written as #rrggbb')
  .toLowerCase()

export const ownThemeSchema = z.strictObject({
  /** `own-<slug>`: what the chosen `theme` names. */
  id: z
    .string()
    .max(64)
    .regex(/^own-[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Not an own theme id'),
  name: z.string().trim().min(1).max(40),
  base: z.enum(['dark', 'light']),
  colors: z.strictObject({ background: seedColor, text: seedColor, accent: seedColor, primary: seedColor })
})

export type OwnTheme = z.infer<typeof ownThemeSchema>

/** One token the derivation moved in lightness to reach its contrast pairs. */
interface ThemeMove {
  token: ColorToken
  from: string
  to: string
}

export interface DerivedTheme {
  base: ThemeBase
  /** Every color token the base declares. */
  tokens: Record<ColorToken, string>
  moved: ThemeMove[]
  /** What no move can repair, in words naming the failing pair; a theme with any must not be saved or painted. */
  faults: string[]
}

/** Opaque tokens that sit as far from `--bg` in lightness as the base's do, in the background's hue. */
const SURFACES: readonly ColorToken[] = [
  '--bg-canvas', '--panel', '--panel-2', '--panel-3', '--sidebar', '--code-bg', '--node-bg', '--antics-bubble',
  '--line', '--line-soft', '--line-strong', '--edge', '--edge-waiting'
]

/** Text greys, each as far between `--bg` and `--ink` as in the base, in the text's hue. */
const TEXT_GREYS: readonly ColorToken[] = ['--ink-2', '--ink-soft', '--muted', '--faint']

/** Translucent tokens that are another token at the base's alpha. */
const TINTS: Partial<Record<ColorToken, readonly ColorToken[]>> = {
  '--bg': ['--glass-bg-strong', '--glass-bg-pane', '--glass-bg-pane-antics', '--antics-plate'],
  '--panel': ['--glass-bg'],
  '--ink': ['--hover-wash', '--hover-wash-strong'],
  '--ink-display': ['--glass-edge'],
  '--primary': ['--primary-soft', '--glow-crimson'],
  '--accent': ['--accent-soft', '--glow-brass']
}

/** Each seed a person reads or sees against the background, with the pair it must be able to keep there. */
const SEED_PAIRS = [
  { seed: 'text', check: { fg: '--ink', bg: ['--bg'], min: 4.5 } },
  { seed: 'accent', check: { fg: '--accent', bg: ['--bg'], min: 4.5 } },
  { seed: 'primary', check: { fg: '--ring', bg: ['--bg'], min: 3 } }
] as const

/** A seed nearer the background than this (OKLab) is the background again, not a color a move should invent. */
const LEAST_DISTANCE = 0.05
/** Raised surfaces step from at least this lightness, so cards still show on a black background. */
const DARKEST_STEP = 0.1
/** The lightness step of the primary button's hover. */
const HOVER_STEP = 0.05
/** Halvings of the lightness range of a move; 2^-10 is below one 8-bit step. */
const MOVE_STEPS = 10

const TOKENS = Object.keys(BASE_TOKENS.dark) as ColorToken[]

const checksByToken = (checks: readonly ContrastCheck[]): ReadonlyMap<string, readonly ContrastCheck[]> =>
  new Map(checks.map(({ fg }) => [fg, checks.filter((check) => check.fg === fg)]))
/** The pairs whose text or line is a token, by base; none for a surface or a tint. */
const CHECKS_OF = { dark: checksByToken(OWN_THEME_CHECKS.dark), light: checksByToken(OWN_THEME_CHECKS.light) }
/** The primary button's pairs are the same on both bases. */
const PRIMARY_INK = OWN_THEME_CHECKS.dark.filter(({ fg }) => fg === '--primary-ink')
const INK_ON_PRIMARY = PRIMARY_INK.filter(({ bg }) => bg[0] === '--primary')
const INK_ON_PRIMARY_HOVER = PRIMARY_INK.filter(({ bg }) => bg[0] === '--primary-hover')

/** The tokens of a theme while it is worked out, each with its parsed color and its tints kept in step. */
class Palette {
  readonly tokens: Record<ColorToken, string>
  readonly moved: ThemeMove[] = []
  readonly held = new Set<ColorToken>()
  private readonly colors = new Map<string, Rgba | undefined>(Object.entries(ART_TOKENS).map(([name, value]) => [name, parseColor(value)]))

  constructor(private readonly base: ThemeBase) {
    this.tokens = { ...BASE_TOKENS[base] }
    for (const token of TOKENS) this.colors.set(token, parseColor(this.tokens[token]))
  }

  /** The base theme's own value of a token. */
  shipped(token: ColorToken): Lch {
    return toLch(BASE_TOKENS[this.base][token])
  }

  /** The pairs this base holds `token` to. */
  checksOf(token: ColorToken): readonly ContrastCheck[] {
    return CHECKS_OF[this.base].get(token) ?? []
  }

  paint(token: ColorToken, value: string): void {
    const color = parseColor(value) as Rgba
    this.tokens[token] = value
    this.colors.set(token, color)
    for (const tint of TINTS[token] ?? []) {
      const { a } = this.colors.get(tint) as Rgba
      this.tokens[tint] = `rgba(${color.r}, ${color.g}, ${color.b}, ${a})`
      this.colors.set(tint, { ...color, a })
    }
  }

  /** The ratio of a check, whose tokens a base always declares as colors; NaN, which passes nothing, if one did not. */
  ratio(check: ContrastCheck): number {
    return Number(measureCheck((token) => this.colors.get(token), check))
  }

  passes(checks: readonly ContrastCheck[]): boolean {
    return checks.every((check) => this.ratio(check) >= check.min)
  }

  /** Paints `wanted`, moved toward `end` (lightness 0 or 1) just until `checks` pass, or all the way when they cannot. */
  hold(token: ColorToken, wanted: string, end: 0 | 1, checks = this.checksOf(token)): void {
    this.held.add(token)
    this.paint(token, wanted)
    if (this.passes(checks)) return
    const color = toLch(wanted)
    const reaches = (L: number): boolean => {
      this.paint(token, fromLch({ ...color, L }))
      return this.passes(checks)
    }
    let failing = color.L
    let passing: number = end
    if (reaches(end)) {
      for (let step = 0; step < MOVE_STEPS; step++) {
        const middle = (failing + passing) / 2
        if (reaches(middle)) passing = middle
        else failing = middle
      }
      this.paint(token, fromLch({ ...color, L: passing }))
    }
    if (this.tokens[token] !== wanted) this.moved.push({ token, from: wanted, to: this.tokens[token] })
  }
}

/** Every color token of an own theme, the moves that made its pairs pass, and the faults that refuse it. */
export function deriveTheme({ base, colors }: Pick<OwnTheme, 'base' | 'colors'>): DerivedTheme {
  const palette = new Palette(base)
  const lighter = base === 'dark' ? 1 : 0
  const darker = base === 'dark' ? 0 : 1
  paintSurfaces(palette, colors.background)
  paintPrimary(palette, colors.primary, base)
  palette.hold('--ring', colors.primary, lighter)
  paintAccent(palette, colors.accent, lighter, darker)
  paintText(palette, colors, lighter)
  // What is left starts at the base's value: states, tones, diff inks, terminal colors, and the edges stepped above.
  for (const token of TOKENS) {
    if (!palette.held.has(token) && palette.checksOf(token).length > 0) palette.hold(token, palette.tokens[token], lighter)
  }
  return { base, tokens: palette.tokens, moved: palette.moved, faults: [...seedFaults(colors), ...pairFaults(palette, base)] }
}

function paintSurfaces(palette: Palette, background: string): void {
  const bg = toLch(background)
  const shippedBg = palette.shipped('--bg').L
  palette.paint('--bg', background)
  for (const token of SURFACES) {
    const step = palette.shipped(token).L - shippedBg
    palette.paint(token, fromLch({ ...bg, L: step > 0 ? Math.max(bg.L, DARKEST_STEP) + step : bg.L + step }))
  }
}

/** The primary fill darkens until light ink reads on it: the danger button alone is dark ink on a light fill. */
function paintPrimary(palette: Palette, primary: string, base: ThemeBase): void {
  const seed = toLch(primary)
  const ink = palette.shipped('--primary-ink')
  palette.paint('--primary-ink', fromLch({ L: ink.L, C: Math.min(ink.C, seed.C), H: seed.H }))
  palette.hold('--primary', primary, 0, INK_ON_PRIMARY)
  const fill = toLch(palette.tokens['--primary'])
  const hover = (step: number): void => palette.paint('--primary-hover', fromLch({ ...fill, L: fill.L + step }))
  // Mechanicus brightens on hover and Light deepens; a fill at the end of its room goes the other way.
  hover(base === 'dark' || fill.L < 2 * HOVER_STEP ? HOVER_STEP : -HOVER_STEP)
  if (!palette.passes(INK_ON_PRIMARY_HOVER)) hover(-HOVER_STEP)
}

function paintAccent(palette: Palette, seed: string, lighter: 0 | 1, darker: 0 | 1): void {
  palette.hold('--accent', seed, lighter)
  const accent = toLch(palette.tokens['--accent'])
  const hoverStep = palette.shipped('--accent-hover').L - palette.shipped('--accent').L
  palette.paint('--accent-hover', fromLch({ ...accent, L: accent.L + hoverStep }))
  const ink = palette.shipped('--accent-ink')
  palette.hold('--accent-ink', fromLch({ L: ink.L, C: Math.min(ink.C, accent.C), H: accent.H }), darker)
}

function paintText(palette: Palette, colors: OwnTheme['colors'], lighter: 0 | 1): void {
  palette.hold('--ink', colors.text, lighter)
  const bg = toLch(colors.background).L
  const ink = toLch(palette.tokens['--ink']).L
  const shippedBg = palette.shipped('--bg').L
  const shippedInk = palette.shipped('--ink').L
  const lightnessOf = (token: ColorToken): number => bg + ((palette.shipped(token).L - shippedBg) / (shippedInk - shippedBg)) * (ink - bg)
  const text = toLch(colors.text)
  for (const token of TEXT_GREYS) palette.hold(token, fromLch({ ...text, L: lightnessOf(token) }), lighter)
  // Titles take the accent's hue, as bone sits beside brass.
  const accent = toLch(colors.accent)
  const chroma = Math.min(accent.C, palette.shipped('--ink-display').C)
  palette.hold('--ink-display', fromLch({ L: lightnessOf('--ink-display'), C: chroma, H: accent.H }), lighter)
}

/** The seeds that are the background again: a move would have to invent the color the person did not pick. */
function seedFaults(colors: OwnTheme['colors']): string[] {
  return SEED_PAIRS.filter(({ seed }) => colorDistance(colors[seed], colors.background) < LEAST_DISTANCE).map(({ seed, check }) => {
    const ratio = contrastRatio(parseColor(colors[seed]) as Rgba, parseColor(colors.background) as Rgba)
    return `The ${seed} color ${colors[seed]} is too close to the background ${colors.background}: ${describeCheck({ ...check, bg: [...check.bg] })} is ${ratio.toFixed(2)}:1 and needs ${check.min}:1.`
  })
}

/** The pair furthest below its floor after every move. Its token is already black or white, so only the background can give. */
function pairFaults(palette: Palette, base: ThemeBase): string[] {
  const failing = OWN_THEME_CHECKS[base].filter((check) => !palette.passes([check]))
  if (failing.length === 0) return []
  const reach = (check: ContrastCheck): number => palette.ratio(check) / check.min
  const worst = failing.reduce((low, check) => (reach(check) < reach(low) ? check : low))
  return [
    `${describeCheck(worst)} reaches only ${palette.ratio(worst).toFixed(2)}:1 and needs ${worst.min}:1. Choose a ${base === 'dark' ? 'darker' : 'lighter'} background for a ${base} theme.`
  ]
}
