import { describe, expect, it } from 'vitest'
import { BASE_TOKENS, type ColorToken } from './baseTokens'
import { ART_TOKENS, contrastFailures, contrastRatio, LIGHT_CHECKS, OWN_THEME_CHECKS, PALETTE_CHECKS, parseColor, type Rgba } from './contrast'
import { toLch } from './oklch'
import { deriveTheme, type DerivedTheme, type OwnTheme } from './themeDerivation'

type Seed = Pick<OwnTheme, 'base' | 'colors'>

const PHOSPHOR: Seed = { base: 'dark', colors: { background: '#0b1a0b', text: '#33ff66', accent: '#33ff66', primary: '#2a8f3a' } }
const NEAR_BLACK: Seed = { base: 'dark', colors: { background: '#050507', text: '#e8e8f0', accent: '#7aa2f7', primary: '#7a3cc8' } }
const NEAR_WHITE: Seed = { base: 'light', colors: { background: '#fdfdfb', text: '#22252b', accent: '#2f7de0', primary: '#d9480f' } }
/** Text, accent and primary all too dark for the background, so each must move. */
const DIM: Seed = { base: 'dark', colors: { background: '#1a1b26', text: '#4a5580', accent: '#8a3030', primary: '#30408a' } }

const ratio = (a: string, b: string): number => contrastRatio(parseColor(a) as Rgba, parseColor(b) as Rgba)
const failures = ({ base, tokens }: DerivedTheme): string[] => contrastFailures({ ...tokens, ...ART_TOKENS }, OWN_THEME_CHECKS[base])
const withColors = (seed: Seed, colors: Partial<Seed['colors']>): Seed => ({ ...seed, colors: { ...seed.colors, ...colors } })
const movedTokens = ({ moved }: DerivedTheme): ColorToken[] => moved.map(({ token }) => token)

/** The angle between two hues, in degrees. */
function hueGap(a: string, b: string): number {
  const gap = Math.abs(toLch(a).H - toLch(b).H)
  return (Math.min(gap, 2 * Math.PI - gap) * 180) / Math.PI
}

describe('deriveTheme: every pair passes', () => {
  it.each([
    ['a near-black seed', NEAR_BLACK],
    ['a near-white seed', NEAR_WHITE],
    ['a green phosphor seed', PHOSPHOR],
    ['a seed whose colors are all too dim', DIM],
    ['a pure black background', withColors(NEAR_BLACK, { background: '#000000' })],
    ['a pure white background', withColors(NEAR_WHITE, { background: '#ffffff' })],
    ['a white primary', withColors(NEAR_BLACK, { primary: '#ffffff' })],
    ['a near-black primary on paper', withColors(NEAR_WHITE, { primary: '#050505' })]
  ])('holds %s to the whole list without a fault', (_name, seed) => {
    const theme = deriveTheme(seed)
    expect(theme.faults).toEqual([])
    expect(failures(theme)).toEqual([])
  })

  it('holds an own theme to every pair the palette guard holds the built-in themes to', () => {
    expect(OWN_THEME_CHECKS.light).toEqual(expect.arrayContaining([...PALETTE_CHECKS, ...LIGHT_CHECKS]))
  })

  it('leaves out on a dark base only the text plates and ANSI black and bright black on the terminal background', () => {
    const left = OWN_THEME_CHECKS.light.filter((check) => !OWN_THEME_CHECKS.dark.includes(check))
    const terminal = left.filter(({ bg }) => !bg.includes('--antics-plate'))
    expect(terminal).toEqual([
      { fg: '--term-black', bg: ['--code-bg'], min: 4.5 },
      { fg: '--term-bright-black', bg: ['--code-bg'], min: 4.5 }
    ])
    expect(left.length).toBeGreaterThan(terminal.length)
  })

  it.each([['dark', PHOSPHOR], ['light', NEAR_WHITE]] as const)('returns every color token the %s base declares, and no other', (base, seed) => {
    const { tokens } = deriveTheme(seed)
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(BASE_TOKENS[base]).sort())
  })
})

describe('deriveTheme: where the tokens come from', () => {
  it('keeps the background exactly and every seed that already passes', () => {
    const { tokens } = deriveTheme(NEAR_BLACK)
    expect(tokens['--bg']).toBe('#050507')
    expect(tokens['--ink']).toBe('#e8e8f0')
    expect(tokens['--accent']).toBe('#7aa2f7')
    expect(tokens['--primary']).toBe('#7a3cc8')
  })

  it('steps the surfaces from the background in its hue, in the order the base has them', () => {
    const { tokens } = deriveTheme(withColors(DIM, {}))
    const lightness = (['--code-bg', '--bg', '--sidebar', '--panel', '--panel-2', '--panel-3'] as const).map((token) => toLch(tokens[token]).L)
    expect(lightness).toEqual([...lightness].sort((a, b) => a - b))
    for (const token of ['--panel', '--panel-3', '--line-strong'] as const) expect(hueGap(tokens[token], '#1a1b26'), token).toBeLessThan(8)
  })

  it('tells panels from a pure black background', () => {
    const { tokens } = deriveTheme(withColors(NEAR_BLACK, { background: '#000000' }))
    expect(toLch(tokens['--panel']).L).toBeGreaterThan(0.1)
  })

  it('keeps each tint the color of its source at the base alpha', () => {
    const { tokens } = deriveTheme(DIM)
    const tints = { '--glass-bg': '--panel', '--glass-bg-pane-antics': '--bg', '--hover-wash': '--ink', '--primary-soft': '--primary', '--glow-brass': '--accent' } as const
    for (const [tint, source] of Object.entries(tints) as [keyof typeof tints, ColorToken][]) {
      const alpha = parseColor(BASE_TOKENS.dark[tint])?.a
      expect(parseColor(tokens[tint]), tint).toEqual({ ...parseColor(tokens[source]), a: alpha })
    }
  })

  it('takes states and terminal colors from the base, unmoved where they already read', () => {
    const { tokens } = deriveTheme(NEAR_BLACK)
    expect(tokens['--st-running']).toBe(BASE_TOKENS.dark['--st-running'])
    expect(tokens['--term-red']).toBe(BASE_TOKENS.dark['--term-red'])
    expect(tokens['--danger']).toBe(BASE_TOKENS.dark['--danger'])
  })
})

describe('deriveTheme: what each base keeps', () => {
  it('keeps ANSI black and bright black dark on a dark base, so text on them reads, and both readable on a light one', () => {
    for (const seed of [PHOSPHOR, NEAR_BLACK, DIM]) {
      const { tokens } = deriveTheme(seed)
      expect(tokens['--term-black']).toBe(BASE_TOKENS.dark['--term-black'])
      expect(tokens['--term-bright-black']).toBe(BASE_TOKENS.dark['--term-bright-black'])
      expect(ratio(tokens['--term-red'], tokens['--term-black'])).toBeGreaterThan(3)
    }
    const light = deriveTheme(NEAR_WHITE).tokens
    for (const token of ['--term-black', '--term-bright-black'] as const) expect(ratio(light[token], light['--code-bg'])).toBeGreaterThanOrEqual(4.5)
  })

  it('leaves the Antics text plate clear on a dark base and fills it with the background at the pane tint on a light one', () => {
    expect(parseColor(deriveTheme(NEAR_BLACK).tokens['--antics-plate'])?.a).toBe(0)
    const light = deriveTheme(NEAR_WHITE).tokens
    expect(light['--antics-plate']).toBe(light['--glass-bg-pane-antics'])
    expect(parseColor(light['--antics-plate'])).toEqual({ ...parseColor(light['--bg']), a: 0.94 })
  })

  it('moves the secondary text of a light own theme until it reads on the text plate over the scene', () => {
    const lilac = deriveTheme(withColors(NEAR_WHITE, { background: '#f7e9fa', text: '#435441' }))
    const move = lilac.moved.find(({ token }) => token === '--ink-2')
    const onPlate = OWN_THEME_CHECKS.light.filter(({ fg, bg }) => fg === '--ink-2' && bg.includes('--antics-plate'))
    const onSurfaces = OWN_THEME_CHECKS.light.filter(({ fg, bg }) => fg === '--ink-2' && !bg.includes('--antics-plate'))
    expect(onPlate.map(({ bg }) => bg[0])).toEqual(['--black-art', '--white-art'])
    expect(move).toBeDefined()
    // As first derived it read on every surface and missed only the plate over black art.
    const unmoved = { ...lilac.tokens, ...ART_TOKENS, '--ink-2': move?.from ?? '' }
    expect(contrastFailures(unmoved, onSurfaces)).toEqual([])
    expect(contrastFailures(unmoved, onPlate)).toHaveLength(1)
    expect(lilac.faults).toEqual([])
    expect(failures(lilac)).toEqual([])
    expect(OWN_THEME_CHECKS.dark.filter(({ bg }) => bg.includes('--antics-plate'))).toEqual([])
  })

  it('keeps the primary button light ink on a deep fill and the danger button the opposite, and shows a hover', () => {
    for (const seed of [PHOSPHOR, NEAR_WHITE, withColors(NEAR_BLACK, { primary: '#ffe600' }), withColors(NEAR_WHITE, { primary: '#050505' })]) {
      const { tokens } = deriveTheme(seed)
      const lightness = (token: ColorToken): number => toLch(tokens[token]).L
      expect(lightness('--primary-ink')).toBeGreaterThan(lightness('--primary'))
      expect(lightness('--danger-ink')).toBeLessThan(lightness('--danger'))
      expect(Math.abs(lightness('--primary-hover') - lightness('--primary'))).toBeGreaterThan(0.03)
    }
  })
})

describe('deriveTheme: moves', () => {
  it('moves the phosphor primary until its ink reads, and names it', () => {
    const { tokens, moved } = deriveTheme(PHOSPHOR)
    expect(ratio(tokens['--primary-ink'], tokens['--primary'])).toBeGreaterThanOrEqual(4.5)
    expect(moved).toContainEqual({ token: '--primary', from: '#2a8f3a', to: tokens['--primary'] })
  })

  it('lists every seed and base color it changed, with what it was and became', () => {
    const theme = deriveTheme(DIM)
    const { tokens, moved } = theme
    expect(moved).toEqual(
      expect.arrayContaining([
        { token: '--ink', from: '#4a5580', to: tokens['--ink'] },
        { token: '--accent', from: '#8a3030', to: tokens['--accent'] },
        { token: '--ring', from: '#30408a', to: tokens['--ring'] }
      ])
    )
    const fromBase = (Object.keys(tokens) as ColorToken[]).filter((token) => /^--(st-|term-|tone-|diff-|attention|lens|danger|role-)/.test(token))
    const changed = fromBase.filter((token) => tokens[token] !== BASE_TOKENS.dark[token])
    expect(changed.length).toBeGreaterThan(0)
    expect(movedTokens(theme).filter((token) => fromBase.includes(token)).sort()).toEqual(changed.sort())
    for (const move of moved) {
      expect(move.to, move.token).toBe(tokens[move.token])
      expect(move.to, move.token).not.toBe(move.from)
    }
  })

  it('keeps the hue of a moved token and moves it no further than its floor', () => {
    const { tokens, moved } = deriveTheme(DIM)
    const colorful = moved.filter(({ from, to }) => Math.min(toLch(from).C, toLch(to).C) > 0.04)
    expect(colorful.length).toBeGreaterThan(3)
    for (const { token, from, to } of colorful) expect(hueGap(from, to), token).toBeLessThan(3)
    const ringGrounds = ['--bg', '--panel', '--panel-2', '--panel-3', '--sidebar', '--node-bg'] as const
    const least = Math.min(...ringGrounds.map((ground) => ratio(tokens['--ring'], tokens[ground])))
    expect(least).toBeGreaterThanOrEqual(3)
    expect(least).toBeLessThan(3.1)
  })
})

describe('deriveTheme: faults', () => {
  it.each([
    ['accent', '--accent on --bg is 1.00:1 and needs 4.5:1'],
    ['text', '--ink on --bg is 1.00:1 and needs 4.5:1'],
    ['primary', '--ring on --bg is 1.00:1 and needs 3:1']
  ] as const)('refuses a background-colored %s, naming the pair', (seed, pair) => {
    const { faults } = deriveTheme(withColors(PHOSPHOR, { [seed]: '#0b1a0b' }))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain(`The ${seed} color #0b1a0b`)
    expect(faults[0]).toContain(pair)
  })

  it('refuses a mid-grey background no text can read on, naming the worst pair and what to change', () => {
    const dark = deriveTheme(withColors(NEAR_BLACK, { background: '#8a8a8a' }))
    expect(dark.faults).toHaveLength(1)
    expect(dark.faults[0]).toMatch(/^--[\w-]+ (on|in) .* reaches only \d+\.\d\d:1 and needs (3|4\.5):1\. Choose a darker background for a dark theme\.$/)
    expect(failures(dark)).not.toEqual([])
    const light = deriveTheme(withColors(NEAR_WHITE, { background: '#6a6a6a' }))
    expect(light.faults.join(' ')).toContain('Choose a lighter background for a light theme.')
  })
})
