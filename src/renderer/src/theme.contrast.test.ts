import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BASE_TOKENS } from '../../shared/desktop/baseTokens'
import {
  ANSI_TOKENS,
  ART_TOKENS,
  checkRatio,
  contrastFailures,
  contrastRatio,
  describeCheck,
  LIGHT_CHECKS,
  over,
  PALETTE_CHECKS,
  parseColor,
  type Rgba
} from '../../shared/desktop/contrast'
import { deriveTheme } from '../../shared/desktop/themeDerivation'

const RENDERER_DIR = fileURLToPath(new URL('.', import.meta.url))
const STYLES = readFileSync(join(RENDERER_DIR, 'styles.css'), 'utf8')
const PALETTE_DOC = readFileSync(join(RENDERER_DIR, '..', '..', '..', 'docs', 'design', 'palette.md'), 'utf8')

const COMMENT = /\/\*[\s\S]*?\*\//g
const DECLARATION = /(--[\w-]+)\s*:\s*([^;]+);/g
const COLOR_VALUE = /^(#|transparent$|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\()/i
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

  it('matches the shared base tokens an own theme starts from, in both themes', () => {
    expect(colorTokens(STYLES)).toEqual(BASE_TOKENS.dark)
    expect(colorTokens(STYLES, LIGHT_BLOCK)).toEqual(BASE_TOKENS.light)
  })

  it('meets every contrast pair and threshold in sections 5.1 to 5.5 of the palette doc', () => {
    expect(contrastFailures(rootTokens(STYLES), PALETTE_CHECKS)).toEqual([])
  })
})

/** The light theme's tokens, with the extremes of the Antics art. */
const light: Record<string, string> = { ...rootTokens(STYLES, LIGHT_BLOCK), ...ART_TOKENS }

describe('the light theme in styles.css', () => {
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
})

describe('the light theme over the Antics scene, and its ratios in the doc', () => {
  it('fails when the plate under text on the Antics scene is clear, as Mechanicus has it', () => {
    const failures = contrastFailures({ ...light, '--antics-plate': 'transparent' }, LIGHT_CHECKS)
    expect(failures).toHaveLength(6)
    expect(failures.some((failure) => failure.startsWith('--ink-2 on --antics-plate over --black-art: '))).toBe(true)
    expect(failures).toContain('--ink on --antics-plate over --black-art: 1.22 (needs 4.5)')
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

describe('an old allowance reading in Settings → Usage', () => {
  const css = readFileSync(join(RENDERER_DIR, 'settings', 'settings.css'), 'utf8')
  const opacityOf = (part: string): number => Number(new RegExp(`\\.usage-meter\\[data-stale\\] \\.${part} \\{\\s*opacity: ([\\d.]+);`).exec(css)?.[1])
  // An own theme's accent moves no further than 4.5:1, so it is the first to miss when it dims.
  const own = deriveTheme({ base: 'light', colors: { background: '#ffffff', text: '#222222', accent: '#e0a040', primary: '#9e1419' } })

  it.each([['Mechanicus', rootTokens(STYLES)], ['Light', light], ['an own theme', own.tokens]])('keeps its dimmed figure at 4.5:1 and its dimmed bar at 3:1 in %s', (_, tokens: Record<string, string>) => {
    const panel = color(tokens['--panel']!)
    const dimmed = (token: string, part: string): Rgba => over({ ...color(tokens[token]!), a: opacityOf(part) }, panel)
    for (const token of ['--st-failed', '--accent', '--ink']) {
      expect(contrastRatio(dimmed(token, 'usage-left'), panel), token).toBeGreaterThanOrEqual(4.5)
    }
    for (const token of ['--accent', '--tone-ok']) {
      expect(contrastRatio(dimmed(token, 'usage-track'), dimmed('--panel-3', 'usage-track')), token).toBeGreaterThanOrEqual(3)
    }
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
      '--tone-ok on --panel: --tone-ok is not a color token',
      '--tone-ok on --panel-3: --tone-ok is not a color token'
    ])
    expect(contrastFailures({ ...tokens, '--sidebar': 'rgba(28, 24, 22, 0.5)' }, PALETTE_CHECKS)).toContain(
      '--lens on --sidebar: --sidebar is translucent; name the surface under it'
    )
  })
})
