import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const RENDERER_DIR = fileURLToPath(new URL('.', import.meta.url))
const STYLES = readFileSync(join(RENDERER_DIR, 'styles.css'), 'utf8')
const PALETTE_DOC = readFileSync(join(RENDERER_DIR, '..', '..', '..', 'docs', 'design', 'palette.md'), 'utf8')

/** An sRGB color: 0–255 channels, 0–1 alpha. */
interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const COMMENT = /\/\*[\s\S]*?\*\//g
const DECLARATION = /(--[\w-]+)\s*:\s*([^;]+);/g
const COLOR_VALUE = /^(#|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\()/i
const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
const RGBA = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i
const DOC_TOKEN_ROW = /^\|\s*`(--[\w-]+)`[^|]*\|[^|]*\|\s*`([^`]+)`/

/** The dark Mechanicus `:root` block, and the light theme's `:root[data-theme='light']` block. */
const DARK_BLOCK = /:root\s*\{([^}]*)\}/
const LIGHT_BLOCK = /:root\[data-theme='light'\]\s*\{([^}]*)\}/
/** A row of the light table in section 3 of the palette doc: `| token | light value |`. */
const LIGHT_DOC_ROW = /^\|\s*`(--[\w-]+)`\s*\|\s*`([^`]+)`\s*\|\s*$/

/** The custom properties declared in one `:root` block of a stylesheet, by name. */
function rootTokens(css: string, block: RegExp = DARK_BLOCK): Record<string, string> {
  const body = block.exec(css.replace(COMMENT, ''))?.[1] ?? ''
  return Object.fromEntries([...body.matchAll(DECLARATION)].map(([, name, value]) => [name, value.trim()]))
}

/** Lower case, with one space after each comma, so `rgba(1,2,3,0.5)` and `rgba(1, 2, 3, 0.5)` compare equal. */
function normalizeColor(value: string): string {
  return value.trim().toLowerCase().replace(/\s*,\s*/g, ', ')
}

/** The `:root` tokens of a stylesheet whose value is a color, normalized. */
function colorTokens(css: string, block: RegExp = DARK_BLOCK): Record<string, string> {
  return Object.fromEntries(
    Object.entries(rootTokens(css, block))
      .filter(([, value]) => COLOR_VALUE.test(value))
      .map(([name, value]) => [name, normalizeColor(value)])
  )
}

/** The "Proposed" value of every token in the token tables (section 3) of the palette doc, normalized. */
function paletteDocTokens(markdown: string): Record<string, string> {
  const start = markdown.search(/^## 3\. /m)
  const end = markdown.search(/^## 4\. /m)
  if (start < 0 || end < start) throw new Error('the palette doc has no section 3 token table')
  const rows = markdown
    .slice(start, end)
    .split('\n')
    .map((line) => DOC_TOKEN_ROW.exec(line))
    .filter((row): row is RegExpExecArray => row !== null)
  return Object.fromEntries(rows.map(([, name, value]) => [name, normalizeColor(value)]))
}

/** The light values of every token in the light table (section 3) of the palette doc, normalized. */
function lightDocTokens(markdown: string): Record<string, string> {
  const start = markdown.search(/^### Light theme/m)
  const end = markdown.search(/^## 4\. /m)
  if (start < 0 || end < start) throw new Error('the palette doc has no light theme table')
  const rows = markdown
    .slice(start, end)
    .split('\n')
    .map((line) => LIGHT_DOC_ROW.exec(line))
    .filter((row): row is RegExpExecArray => row !== null)
  return Object.fromEntries(rows.map(([, name, value]) => [name, normalizeColor(value)]))
}

/** `#rrggbb`, `rgb()` or `rgba()`; anything else, including `var()`, is not a color this guard can measure. */
function parseColor(value: string | undefined): Rgba | undefined {
  const hex = HEX.exec(value?.trim() ?? '')
  if (hex) return { r: parseInt(hex[1], 16), g: parseInt(hex[2], 16), b: parseInt(hex[3], 16), a: 1 }
  const rgba = RGBA.exec(value?.trim() ?? '')
  if (rgba) return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) }
  return undefined
}

/** `top` painted over the opaque color `bottom` (source-over, in sRGB as browsers blend). */
function over(top: Rgba, bottom: Rgba): Rgba {
  const blend = (t: number, b: number): number => t * top.a + b * (1 - top.a)
  return { r: blend(top.r, bottom.r), g: blend(top.g, bottom.g), b: blend(top.b, bottom.b), a: 1 }
}

/** WCAG 2.x relative luminance. */
function luminance({ r, g, b }: Rgba): number {
  const linear = (channel: number): number => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** WCAG 2.x contrast ratio of two opaque colors, from 1 to 21. */
function contrastRatio(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** One pair from the palette doc's contrast tables. */
interface ContrastCheck {
  /** The text or indicator token. */
  fg: string
  /** What it sits on, bottom layer first. The first is an opaque surface; translucent tokens above it are composited. */
  bg: string[]
  /** The foreground's own tint at this opacity, laid over `bg` first, as inside a state pill. */
  tint?: number
  min: number
}

function describeCheck({ fg, bg, tint }: ContrastCheck): string {
  const below = [...bg].reverse().join(' over ')
  return tint === undefined ? `${fg} on ${below}` : `${fg} in its ${Math.round(tint * 100)}% tint over ${below}`
}

/** The contrast ratio of one check against the tokens, or why it cannot be measured. */
function checkRatio(tokens: Record<string, string>, check: ContrastCheck): number | string {
  const missing = [check.fg, ...check.bg].find((token) => parseColor(tokens[token]) === undefined)
  if (missing) return `${missing} is not a color token`
  const [surface, ...layers] = check.bg.map((token) => parseColor(tokens[token]) as Rgba)
  if (surface.a !== 1) return `${check.bg[0]} is translucent; name the surface under it`
  const fg = parseColor(tokens[check.fg]) as Rgba
  const ground = layers.reduce((below, layer) => over(layer, below), surface)
  const tinted = check.tint === undefined ? ground : over({ ...fg, a: check.tint }, ground)
  return contrastRatio(over(fg, tinted), tinted)
}

/** Measures one check against the tokens; returns why it fails, or undefined when it passes. */
function checkFailure(tokens: Record<string, string>, check: ContrastCheck): string | undefined {
  const ratio = checkRatio(tokens, check)
  if (typeof ratio === 'string') return `${describeCheck(check)}: ${ratio}`
  return ratio >= check.min ? undefined : `${describeCheck(check)}: ${ratio.toFixed(2)} (needs ${check.min})`
}

/** Every check the tokens fail, in order. */
function contrastFailures(tokens: Record<string, string>, checks: ContrastCheck[]): string[] {
  return checks.map((check) => checkFailure(tokens, check)).filter((failure): failure is string => failure !== undefined)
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
const BODY = 4.5
const NON_TEXT = 3

/** Every pair and threshold in sections 5.1 to 5.5 of docs/design/palette.md. The 5.6 checks are advisory. */
const PALETTE_CHECKS: ContrastCheck[] = [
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
  // Diff view: text and gutter on each line tint, and the code surface.
  ...['--diff-add-bg', '--diff-del-bg', '--diff-hunk-bg', '--code-bg'].map((surface) => ({ fg: '--ink', bg: [surface], min: BODY })),
  ...['--diff-add-bg', '--diff-del-bg', '--diff-hunk-bg', '--code-bg'].map((surface) => ({ fg: '--diff-gutter-ink', bg: [surface], min: BODY })),
  { fg: '--diff-add-ink', bg: ['--diff-add-bg'], min: BODY },
  { fg: '--diff-del-ink', bg: ['--diff-del-bg'], min: BODY }
]

/** Solid black as a pseudo-token: no pixel of the Antics art is darker, so a light tint that passes over it always passes. */
const BLACK_ART = '--black-art'
const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const ANSI_TOKENS = [...ANSI_COLORS.map((name) => `--term-${name}`), ...ANSI_COLORS.map((name) => `--term-bright-${name}`)]

/** The text pairs only the light theme has to prove here: sceneContrast.test.ts and styles.test.ts measure the dark glass. */
const LIGHT_CHECKS: ContrastCheck[] = [
  // Danger text, which the light theme splits from the pale danger fill.
  ...TEXT_SURFACES.map((surface) => ({ fg: '--danger-text', bg: [surface], min: BODY })),
  // Antics: the panes and menus over the scene, and the speech bubble in it.
  ...['--glass-bg-pane-antics', '--glass-bg-strong'].flatMap((tint) =>
    ['--ink', '--muted', '--accent'].map((fg) => ({ fg, bg: [BLACK_ART, tint], min: BODY }))
  ),
  ...['--ink', '--muted'].map((fg) => ({ fg, bg: ['--antics-bubble'], min: BODY })),
  // The gradient backdrop: each glass tint where both glows overlap at full strength.
  ...['--glass-bg', '--glass-bg-pane'].flatMap((tint) =>
    ['--ink', '--muted'].map((fg) => ({ fg, bg: ['--bg', '--glow-crimson', '--glow-brass', tint], min: BODY }))
  ),
  // Chat terminals: every ANSI color as text on the terminal's background.
  ...ANSI_TOKENS.map((fg) => ({ fg, bg: ['--code-bg'], min: BODY }))
]

/** The rows of the light contrast tables (section 5.7) of the palette doc, as `[pair, min, ratio]`. */
function lightDocRatios(markdown: string): string[][] {
  const start = markdown.search(/^### 5\.7 /m)
  const end = markdown.search(/^## 6\. /m)
  if (start < 0 || end < start) throw new Error('the palette doc has no section 5.7 light contrast table')
  return [...markdown.slice(start, end).matchAll(/^\| (`--[^|]+) \| ([\d.]+) \| ([\d.]+) \|$/gm)].map(([, pair, min, ratio]) => [
    pair.replaceAll('`', ''),
    min,
    ratio
  ])
}

const color = (value: string): Rgba => parseColor(value) as Rgba

describe('contrast helpers', () => {
  it('reads #rrggbb, rgb() and rgba() values and nothing else', () => {
    expect(parseColor('#B51A1F')).toEqual({ r: 181, g: 26, b: 31, a: 1 })
    expect(parseColor('rgb(9, 7, 6)')).toEqual({ r: 9, g: 7, b: 6, a: 1 })
    expect(parseColor('rgba(181,26,31,0.24)')).toEqual({ r: 181, g: 26, b: 31, a: 0.24 })
    expect(parseColor('var(--primary)')).toBeUndefined()
    expect(parseColor('#fff')).toBeUndefined()
    expect(parseColor(undefined)).toBeUndefined()
  })

  it('measures the WCAG extremes: black on white is 21:1 and a color on itself is 1:1', () => {
    expect(contrastRatio(color('#000000'), color('#ffffff'))).toBeCloseTo(21, 6)
    expect(contrastRatio(color('#ffffff'), color('#000000'))).toBeCloseTo(21, 6)
    expect(contrastRatio(color('#b51a1f'), color('#b51a1f'))).toBe(1)
  })

  it('reproduces the palette doc ratios for opaque pairs', () => {
    expect(contrastRatio(color('#fbe9c8'), color('#b51a1f'))).toBeCloseTo(5.616, 3)
    expect(contrastRatio(color('#9c9284'), color('#28211d'))).toBeCloseTo(5.174, 3)
    expect(contrastRatio(color('#ea4134'), color('#302823'))).toBeCloseTo(3.649, 3)
  })

  it('composites translucent colors over the surface below before measuring', () => {
    expect(over(color('rgba(181, 26, 31, 0.5)'), color('#000000'))).toEqual({ r: 90.5, g: 13, b: 15.5, a: 1 })
    const activeRow = over(color('rgba(181, 26, 31, 0.24)'), color('#1c1816'))
    expect(contrastRatio(color('#ece6da'), activeRow)).toBeCloseTo(12.327, 3)
  })
})

describe('reading tokens', () => {
  it('reads the custom properties of the :root block only, without comments', () => {
    const css = '/* --x: #000000; */\n:root {\n  color-scheme: dark;\n  /* Surfaces */\n  --bg: #151211;\n  --overlay: rgba(9, 7, 6, 0.72);\n}\n.a { --bg: #000000; }\n'
    expect(rootTokens(css)).toEqual({ '--bg': '#151211', '--overlay': 'rgba(9, 7, 6, 0.72)' })
  })

  it('keeps only the color tokens, normalized', () => {
    const css = ':root {\n  --bg: #151211;\n  --soft: RGBA(214,155,74,0.14);\n  --font-sans: "IBM Plex Sans", sans-serif;\n  --radius: 8px;\n}\n'
    expect(colorTokens(css)).toEqual({ '--bg': '#151211', '--soft': 'rgba(214, 155, 74, 0.14)' })
  })

  it('reads the Proposed column of the palette doc token tables', () => {
    const doc = [
      '## 3. Token table',
      '| Token | Today | Proposed | Role |',
      '|---|---|---|---|',
      '| `--ink` | `#ece6da` | `#ece6da` (unchanged) | Body text |',
      '| `--primary` (new) | — (role held by `--accent`) | `#b51a1f` | Primary button fill |',
      '| `--primary-soft` (new) | — | `rgba(181, 26, 31, 0.24)` | Selection |',
      '`rgba(236, 230, 218, 0.04)` is not a token.',
      '## 4. Collision rules',
      '| `--st-failed` | `#e06a5a` | `#ef6b8f` | not in section 3 |'
    ].join('\n')
    expect(paletteDocTokens(doc)).toEqual({ '--ink': '#ece6da', '--primary': '#b51a1f', '--primary-soft': 'rgba(181, 26, 31, 0.24)' })
    expect(() => paletteDocTokens('# no tables')).toThrow('no section 3 token table')
  })
})

describe('the Mechanicus palette in styles.css', () => {
  it('gives every :root color token the value the approved palette doc proposes', () => {
    const doc = paletteDocTokens(PALETTE_DOC)
    expect(Object.keys(doc)).toEqual(expect.arrayContaining(['--bg', '--primary', '--ring', '--lens', '--node-bg']))
    expect(colorTokens(STYLES)).toEqual(doc)
  })

  it('meets every contrast pair and threshold in sections 5.1 to 5.5 of the palette doc', () => {
    expect(contrastFailures(rootTokens(STYLES), PALETTE_CHECKS)).toEqual([])
  })
})

describe('the light theme in styles.css', () => {
  const light: Record<string, string> = { ...rootTokens(STYLES, LIGHT_BLOCK), [BLACK_ART]: '#000000' }

  it('overrides every color token of the dark :root block, and no other', () => {
    expect(Object.keys(colorTokens(STYLES, LIGHT_BLOCK)).sort()).toEqual(Object.keys(colorTokens(STYLES)).sort())
  })

  it('gives every light color token the value the palette doc lists in its light table', () => {
    expect(colorTokens(STYLES, LIGHT_BLOCK)).toEqual(lightDocTokens(PALETTE_DOC))
  })

  it('meets every contrast pair and threshold in sections 5.1 to 5.5 of the palette doc on the light theme', () => {
    expect(contrastFailures(light, PALETTE_CHECKS)).toEqual([])
  })

  it('fails a light focus ring set to the light panel it sits on', () => {
    expect(contrastFailures({ ...light, '--ring': light['--panel'] }, PALETTE_CHECKS)).toContain('--ring on --panel: 1.00 (needs 3)')
  })

  it('fails a light --muted below 4.5:1, naming every surface it misses', () => {
    expect(contrastFailures({ ...light, '--muted': '#857a6d' }, PALETTE_CHECKS)).toEqual([
      '--muted on --bg: 3.69 (needs 4.5)',
      '--muted on --panel: 3.99 (needs 4.5)',
      '--muted on --panel-2: 3.60 (needs 4.5)',
      '--muted on --sidebar: 3.38 (needs 4.5)'
    ])
  })

  it('keeps danger text, the Antics pane and bubble, the glass and every ANSI color at 4.5:1', () => {
    expect(contrastFailures(light, LIGHT_CHECKS)).toEqual([])
  })

  it('fails when the Antics surfaces or the ANSI colors keep their dark values', () => {
    const dark = rootTokens(STYLES)
    const kept = ['--glass-bg-pane-antics', '--antics-bubble', ...ANSI_TOKENS].map((name) => [name, dark[name]])
    const failures = contrastFailures({ ...light, ...Object.fromEntries(kept) }, LIGHT_CHECKS)
    expect(failures).toEqual(
      expect.arrayContaining([
        '--ink on --antics-bubble: 1.14 (needs 4.5)',
        '--muted on --antics-bubble: 2.48 (needs 4.5)',
        '--term-red on --code-bg: 3.48 (needs 4.5)',
        '--term-bright-white on --code-bg: 1.06 (needs 4.5)'
      ])
    )
    expect(failures.filter((failure) => failure.includes('on --glass-bg-pane-antics over'))).toHaveLength(3)
  })

  it('lists the ratio of every light pair in section 5.7 of the palette doc', () => {
    const measured = [...PALETTE_CHECKS, ...LIGHT_CHECKS].map((check) => [
      describeCheck(check),
      String(check.min),
      Number(checkRatio(light, check)).toFixed(2)
    ])
    expect(lightDocRatios(PALETTE_DOC)).toEqual(measured)
  })
})

describe('the contrast guard', () => {
  const tokens = rootTokens(STYLES)

  it('fails a text token darkened below 4.5:1, on every surface it misses', () => {
    expect(contrastFailures({ ...tokens, '--muted': '#6b6458' }, PALETTE_CHECKS)).toEqual([
      '--muted on --bg: 3.19 (needs 4.5)',
      '--muted on --panel: 2.91 (needs 4.5)',
      '--muted on --panel-2: 2.71 (needs 4.5)',
      '--muted on --sidebar: 3.01 (needs 4.5)'
    ])
  })

  it('fails a state label that only loses contrast inside its tinted pill', () => {
    expect(contrastFailures({ ...tokens, '--st-failed': '#e06a5a' }, PALETTE_CHECKS)).toEqual([
      '--st-failed in its 12% tint over --panel: 4.41 (needs 4.5)'
    ])
  })

  it('fails a focus ring below 3:1 and a translucent fill that drowns the text on it', () => {
    expect(contrastFailures({ ...tokens, '--ring': '#b51a1f' }, PALETTE_CHECKS)).toEqual([
      '--ring on --bg: 2.78 (needs 3)',
      '--ring on --panel: 2.54 (needs 3)',
      '--ring on --panel-2: 2.36 (needs 3)',
      '--ring on --panel-3: 2.16 (needs 3)',
      '--ring on --sidebar: 2.63 (needs 3)',
      '--ring on --node-bg: 2.60 (needs 3)'
    ])
    expect(contrastFailures({ ...tokens, '--primary-soft': 'rgba(236, 230, 218, 0.8)' }, PALETTE_CHECKS)).toEqual([
      '--ink on --primary-soft over --sidebar: 1.51 (needs 4.5)',
      '--ink on --primary-soft over --panel: 1.50 (needs 4.5)'
    ])
  })

  it('fails closed on a missing token, a token it cannot read and a translucent base surface', () => {
    const withoutLens = Object.fromEntries(Object.entries(tokens).filter(([name]) => name !== '--lens'))
    expect(contrastFailures(withoutLens, PALETTE_CHECKS)).toEqual(['--lens on --sidebar: --lens is not a color token'])
    expect(contrastFailures({ ...tokens, '--tone-ok': 'var(--st-accepted)' }, PALETTE_CHECKS)).toEqual([
      '--tone-ok on --panel: --tone-ok is not a color token'
    ])
    expect(contrastFailures({ ...tokens, '--sidebar': 'rgba(28, 24, 22, 0.5)' }, PALETTE_CHECKS)).toContain(
      '--lens on --sidebar: --sidebar is translucent; name the surface under it'
    )
  })
})
