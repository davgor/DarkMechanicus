import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_HEIGHT, MIN_HEIGHT } from './agentChat/ComposerResize'

const RENDERER_DIR = fileURLToPath(new URL('.', import.meta.url))

/** Every renderer stylesheet as text, keyed by its `./`-relative path from src/renderer/src. */
const SHEETS: Record<string, string> = Object.fromEntries(
  readdirSync(RENDERER_DIR, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.css'))
    .map((path) => [`./${path.split('\\').join('/')}`, readFileSync(join(RENDERER_DIR, path), 'utf8')])
)

const THEME_SHEET = './styles.css'
const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/g
const ROOT_BLOCK = /:root(\[data-theme='light'\])?\s*\{[^}]*\}/g

/** Blanks out the `:root { … }` blocks of a stylesheet but keeps its line numbers. */
function withoutTokenBlock(css: string): string {
  return css.replace(ROOT_BLOCK, (block) => block.replace(/[^\n]/g, ' '))
}

/** Hex colors a stylesheet hardcodes, as `path:line: literal`. Only the theme sheet may keep them in its :root block. */
function hardcodedHexColors(path: string, css: string): string[] {
  const scanned = path === THEME_SHEET ? withoutTokenBlock(css) : css
  return scanned.split('\n').flatMap((line, index) => (line.match(HEX_COLOR) ?? []).map((hex) => `${path}:${index + 1}: ${hex}`))
}

describe('hardcodedHexColors', () => {
  it('reports a hex color in a component stylesheet with its line', () => {
    expect(hardcodedHexColors('./graph/graph.css', '.pg {\n  color: var(--ink);\n  stroke: #8a8070;\n}\n')).toEqual([
      './graph/graph.css:3: #8a8070'
    ])
  })

  it('reports every literal, including short and alpha forms', () => {
    expect(hardcodedHexColors('./epic/epic.css', 'a { color: #fff; border-color: #11223344; }')).toEqual([
      './epic/epic.css:1: #fff',
      './epic/epic.css:1: #11223344'
    ])
  })

  it('allows hex colors inside the :root block of the theme sheet', () => {
    expect(hardcodedHexColors(THEME_SHEET, ':root {\n  --bg: #141310;\n  --ink: #ece6da;\n}\n')).toEqual([])
  })

  it('reports hex colors in the theme sheet outside its :root block', () => {
    const css = ':root {\n  --bg: #141310;\n}\n\na:hover {\n  color: #f0c27a;\n}\n'
    expect(hardcodedHexColors(THEME_SHEET, css)).toEqual(['./styles.css:6: #f0c27a'])
  })

  it('does not exempt a :root block in a component stylesheet', () => {
    expect(hardcodedHexColors('./ticket/ticket.css', ':root {\n  --edge: #8a8070;\n}\n')).toEqual([
      './ticket/ticket.css:2: #8a8070'
    ])
  })

  it('ignores id selectors, which are not colors', () => {
    expect(hardcodedHexColors('./home/home.css', '#root { height: 100%; }')).toEqual([])
  })
})

describe('renderer stylesheets', () => {
  it('scans the theme sheet and every component sheet', () => {
    expect(Object.keys(SHEETS)).toEqual(
      expect.arrayContaining([
        './styles.css',
        './graph/graph.css',
        './epic/tones.css',
        './epic/epic.css',
        './ticket/ticket.css',
        './checkpoint/checkpoint.css',
        './markdown/markdown.css'
      ])
    )
  })

  it('keeps the palette in two token blocks in styles.css: the Mechanicus :root and the light theme', () => {
    const theme = SHEETS[THEME_SHEET] ?? ''
    expect(theme.match(ROOT_BLOCK)).toHaveLength(2)
    expect(theme.match(ROOT_BLOCK)?.[0].match(HEX_COLOR)?.length).toBeGreaterThan(20)
  })

  it('reports a hex color in a third data-theme block of styles.css', () => {
    const css = ":root {\n  --bg: #151211;\n}\n:root[data-theme='light'] {\n  --bg: #f4f0e8;\n}\n:root[data-theme='x'] {\n  --bg: #000000;\n}\n"
    expect(hardcodedHexColors(THEME_SHEET, css)).toEqual(['./styles.css:8: #000000'])
  })

  it('hardcodes no hex color outside that :root block', () => {
    const offenders = Object.entries(SHEETS)
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([path, css]) => hardcodedHexColors(path, css))

    expect(offenders).toEqual([])
  })

  it('keeps no pale translucent wash outside the token blocks: it would vanish on the light theme', () => {
    const pale = Object.entries(SHEETS).flatMap(([path, css]) =>
      [...(path === THEME_SHEET ? withoutTokenBlock(css) : css).matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)[^)]*\)/g)]
        .filter(([, ...channels]) => channels.every((channel) => Number(channel) >= 128))
        .map(([literal]) => `${path}: ${literal}`)
    )
    expect(pale).toEqual([])
  })

  it('sets no text in --danger, a button fill that is pale on the light theme; text uses --danger-text', () => {
    const text = Object.entries(SHEETS).filter(([, css]) => /(?<![\w-])color:\s*var\(--danger\)/.test(css))
    expect(text.map(([path]) => path)).toEqual([])
  })
})

/** The declarations of the rule that starts with exactly this selector at the beginning of a line. */
function declarationsOf(css: string, selector: string): string {
  const start = css.indexOf(`
${selector} {`)
  return start < 0 ? '' : css.slice(start, css.indexOf('}', start))
}

describe('size badge styles', () => {
  const graph = SHEETS['./graph/graph.css'] ?? ''

  it('fills the micro badge from a different theme token than the other sizes', () => {
    expect(declarationsOf(graph, '.pg-size')).toContain('background: var(--panel-3);')
    expect(declarationsOf(graph, '.pg-size.is-micro')).toContain('background: var(--accent);')
    expect(declarationsOf(graph, '.pg-size.is-micro')).toContain('color: var(--accent-ink);')
  })
})

const COMMENT = /\/\*[\s\S]*?\*\//g

/** The `:root` custom properties of the theme sheet, without comments, by name. */
function rootTokens(css: string): Record<string, string> {
  const block = /:root\s*\{([^}]*)\}/.exec(css.replace(COMMENT, ''))?.[1] ?? ''
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim().replace(/\s+/g, ' ')]))
}

/** The body of the first at-rule with exactly this prelude, braces balanced; '' when there is none. */
function atRuleBody(css: string, prelude: string): string {
  const start = css.indexOf(`${prelude} {`)
  if (start < 0) return ''
  const open = start + prelude.length + 1
  let depth = 0
  for (let index = open; index < css.length; index++) {
    depth += css[index] === '{' ? 1 : css[index] === '}' ? -1 : 0
    if (depth === 0) return css.slice(open + 1, index)
  }
  return ''
}

/** An at-rule block with flat rules inside (`@media`, `@supports`, `@keyframes`) or none (`@font-face`). */
const AT_RULE_BLOCK = /@[^{};]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g

/**
 * Every top-level rule of a stylesheet as selector -> declarations, skipping at-rule blocks (read those with
 * `atRuleBody`); a selector list contributes to each selector.
 */
function rulesOf(css: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>()
  const flat = css.replace(COMMENT, '').replace(AT_RULE_BLOCK, '')
  for (const [, selectors, body] of flat.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const declarations = Object.fromEntries(
      body.split(';').map((line) => line.split(/:(.*)/s).map((part) => part.trim())).filter(([name, value]) => name && value)
    )
    for (const selector of selectors.split(',').map((part) => part.trim())) rules.set(selector, { ...rules.get(selector), ...declarations })
  }
  return rules
}

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** `#rrggbb` or `rgb()`/`rgba()`; throws on anything else so a token this test cannot measure fails it. */
function parseColor(value: string | undefined): Rgba {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value ?? '')
  if (hex) return { r: parseInt(hex[1], 16), g: parseInt(hex[2], 16), b: parseInt(hex[3], 16), a: 1 }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value ?? '')
  if (rgba) return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) }
  throw new Error(`not a measurable color: ${value}`)
}

/** `top` painted over the opaque `bottom` (source-over in sRGB, as browsers blend). */
function over(top: Rgba, bottom: Rgba): Rgba {
  const blend = (t: number, b: number): number => t * top.a + b * (1 - top.a)
  return { r: blend(top.r, bottom.r), g: blend(top.g, bottom.g), b: blend(top.b, bottom.b), a: 1 }
}

/** WCAG 2.x contrast ratio of two opaque colors. */
function contrastRatio(a: Rgba, b: Rgba): number {
  const channel = (value: number): number => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = ({ r, g, b }: Rgba): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/**
 * The brightest point of `--agent-backdrop`: its base layer (the last) with every glow it names composited on top at
 * full strength, bottom layer first, as where the glows overlap.
 */
function brightestBackdrop(tokens: Record<string, string>): Rgba {
  const backdrop = tokens['--agent-backdrop'] ?? ''
  const layers = [...backdrop.matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name)
  const base = layers.at(-1) ?? ''
  return layers.slice(0, -1).reverse().reduce((below, glow) => over(parseColor(tokens[glow]), below), parseColor(tokens[base]))
}

const GLASS = ['.glass', '.glass-strong']

describe('glass tokens and utilities', () => {
  const theme = SHEETS[THEME_SHEET] ?? ''
  const tokens = rootTokens(theme)

  it('declares the glass tokens: a translucent --panel tint, a near-solid tint, an edge, a 12-20 px blur and a shadow', () => {
    const glass = parseColor(tokens['--glass-bg'])
    const panel = parseColor(tokens['--panel'])
    expect({ ...glass, a: 1 }).toEqual(panel)
    expect(glass.a).toBeGreaterThan(0)
    expect(glass.a).toBeLessThanOrEqual(0.72)
    expect(parseColor(tokens['--glass-bg-strong']).a).toBeGreaterThanOrEqual(0.9)
    expect(parseColor(tokens['--glass-bg-strong']).a).toBeLessThan(1)
    const pane = parseColor(tokens['--glass-bg-pane'])
    expect({ ...pane, a: 1 }).toEqual(parseColor(tokens['--bg']))
    expect(pane.a).toBeGreaterThan(0)
    expect(pane.a).toBeLessThan(parseColor(tokens['--glass-bg-strong']).a)
    expect(parseColor(tokens['--glass-edge']).a).toBeLessThan(1)
    const blur = /^(\d+)px$/.exec(tokens['--glass-blur'] ?? '')
    expect(Number(blur?.[1])).toBeGreaterThanOrEqual(12)
    expect(Number(blur?.[1])).toBeLessThanOrEqual(20)
    expect(tokens['--glass-shadow']).toMatch(/^0 \d+px \d+px rgba\(/)
  })

  it('gives .glass and .glass-strong their surface, edge, radius, shadow and backdrop blur', () => {
    const rules = rulesOf(theme)
    for (const selector of GLASS) {
      expect(rules.get(selector)).toMatchObject({
        border: '1px solid var(--glass-edge)',
        'border-radius': 'var(--radius)',
        'box-shadow': 'var(--glass-shadow)',
        'backdrop-filter': 'blur(var(--glass-blur)) saturate(1.2)'
      })
    }
    expect(rules.get('.glass')?.background).toBe('var(--glass-bg)')
    expect(rules.get('.glass-strong')?.background).toBe('var(--glass-bg-strong)')
  })

  it.each(['@supports not (backdrop-filter: blur(1px))', '@media (prefers-reduced-transparency: reduce)'])(
    'switches every glass surface to an opaque panel under %s',
    (prelude) => {
      const rules = rulesOf(atRuleBody(theme, prelude))
      for (const selector of GLASS) {
        const background = rules.get(selector)?.background
        expect(background, `${selector} background`).toBe('var(--panel-2)')
        expect(parseColor(tokens['--panel-2']).a).toBe(1)
      }
    }
  )

  it('drops the blur when the person prefers reduced transparency', () => {
    const rules = rulesOf(atRuleBody(theme, '@media (prefers-reduced-transparency: reduce)'))
    for (const selector of GLASS) expect(rules.get(selector)?.['backdrop-filter']).toBe('none')
  })
})

describe('the Agent backdrop, glass contrast and placement', () => {
  const tokens = rootTokens(SHEETS[THEME_SHEET] ?? '')

  it('builds the backdrop from --bg with low-alpha brass and crimson glows, and no image asset', () => {
    const backdrop = tokens['--agent-backdrop'] ?? ''
    expect(backdrop).toMatch(/gradient\(.*var\(--glow-brass\)/)
    expect(backdrop).toMatch(/gradient\(.*var\(--glow-crimson\)/)
    expect(backdrop).toMatch(/var\(--bg\)$/)
    expect(backdrop).not.toMatch(/url\(/)
    const brass = parseColor(tokens['--glow-brass'])
    const crimson = parseColor(tokens['--glow-crimson'])
    expect({ ...brass, a: 1 }).toEqual(parseColor(tokens['--accent']))
    expect({ ...crimson, a: 1 }).toEqual(parseColor(tokens['--primary']))
    expect(Math.max(brass.a, crimson.a)).toBeLessThanOrEqual(0.3)
  })
})

describe('the glass contrast over the backdrop, and the stage under the panes', () => {
  const tokens = rootTokens(SHEETS[THEME_SHEET] ?? '')

  // --ink is the body text; --muted is the quietest text the rail and transcript keep at body contrast.
  it.each([
    ['--ink', '--glass-bg-strong'],
    ['--ink', '--glass-bg'],
    ['--ink', '--glass-bg-pane'],
    ['--muted', '--glass-bg-strong'],
    ['--muted', '--glass-bg'],
    ['--muted', '--glass-bg-pane']
  ])('keeps %s on %s at 4.5:1 or more over the brightest backdrop glow', (text, surface) => {
    const ground = over(parseColor(tokens[surface]), brightestBackdrop(tokens))
    expect(contrastRatio(parseColor(tokens[text]), ground)).toBeGreaterThanOrEqual(4.5)
  })

  it('fails the contrast rule for a glass tint that lets a bright glow through', () => {
    const glaring: Record<string, string> = { ...tokens, '--glow-brass': 'rgba(242, 215, 174, 0.95)', '--glass-bg-strong': 'rgba(21, 18, 17, 0.1)' }
    const ground = over(parseColor(glaring['--glass-bg-strong']), brightestBackdrop(glaring))
    expect(contrastRatio(parseColor(glaring['--ink']), ground)).toBeLessThan(4.5)
  })

  it('lays the Antics stage under the Agent stage and glass on its rail, prompt cards, composer and transcript', () => {
    const rule = (sheet: string, selector: string): Record<string, string> | undefined => rulesOf(SHEETS[sheet] ?? '').get(selector)
    // The chat and the epic stage paint no backdrop of their own and make no stacking context (a dialog rendered inside
    // must still stack against the page): the Antics stage fills each at z-index 0 and its other children paint after.
    for (const [sheet, selector] of [['./agentChat/agentChat.css', '.agent-chat'], ['./epic/epicAgentPanel.css', '.eap']] as const) {
      expect(rule(sheet, selector), selector).toMatchObject({ position: 'relative' })
      expect(rule(sheet, selector), selector).not.toHaveProperty('isolation')
      expect(rule(sheet, selector), selector).not.toHaveProperty('z-index')
      expect(rule(sheet, selector)?.background, selector).toBeUndefined()
    }
    expect(rule('./antics/anticsStage.css', '.antics-stage')).toMatchObject({
      position: 'absolute', inset: '0', 'z-index': '0', 'pointer-events': 'none', 'background-color': 'var(--bg)'
    })
    // Every other child of the surface is positioned (z-index auto), so it paints after the stage.
    expect(SHEETS['./antics/anticsStage.css']).toMatch(/:where\(\.agent-chat, \.eap\) > :where\(:not\(\.antics-stage\)\) \{\s*position: relative;\s*\}/)
    // The glass classes bring their own surface; a component background or border here would cover them.
    for (const [sheet, selector] of [
      ['./components/rightRail.css', '.rr'],
      ['./agentChat/pendingPrompt.css', '.agent-prompt'],
      ['./agentChat/chatComposer.css', '.chat-composer'],
      ['./agentChat/agentChat.css', '.agent-chat-scroll']
    ] as const) {
      expect(Object.keys(rule(sheet, selector) ?? {}).filter((name) => /^(background|border)/.test(name)), `${sheet} ${selector}`).toEqual([])
    }
  })
})

describe('text with no glass of its own over the Antics scene', () => {
  /** What paints each element straight on the stage, by its sheet. */
  const PLATED = [
    ['./agentChat/agentChat.css', '.todo-card'],
    ['./agentChat/agentChat.css', '.agent-chat-detail'],
    ['./agentChat/pendingPrompt.css', '.agent-prompt-notice'],
    ['./epic/epicAgentPanel.css', '.eap-terminal'],
    ['./epic/epicAgentPanel.css', '.eap-empty']
  ] as const

  it.each(PLATED)('%s puts %s on the plate with Antics on, and paints nothing under it otherwise', (sheet, selector) => {
    const rules = [...(SHEETS[sheet] ?? '').replace(COMMENT, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, prelude, body]) => ({ prelude: prelude.trim(), body }))
    const names = (prelude: string): boolean => new RegExp(`\\${selector}(?![\\w-])`).test(prelude)
    const plates = rules.filter(({ prelude, body }) => names(prelude) && body.includes('background: var(--antics-plate);'))
    expect(plates).toHaveLength(1)
    expect(plates[0].prelude).toContain("[data-backdrop='antics']")
    expect(rules.filter(({ prelude }) => prelude === selector).map(({ body }) => body).join('')).not.toContain('background')
  })
})

describe('an answered prompt\u2019s line on the Antics scene', () => {
  const sheet = (SHEETS['./agentChat/pendingPrompt.css'] ?? '').replace(COMMENT, '')
  const preludes = [...sheet.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(([, prelude]) => prelude.trim()).filter((prelude) => prelude.endsWith('.agent-prompt-notice'))

  it('is plated only in the chat\u2019s main column, at the specificity of the Browser rail\u2019s own rule, which the question layer outranks', () => {
    expect(preludes).toEqual([
      "[data-backdrop='antics'] .agent-question-layer > .agent-prompt-notice",
      "[data-backdrop='antics'] :where(.agent-chat-main) .agent-prompt-notice",
      '.agent-prompt-notice'
    ])
    // `:where()` counts for nothing: one attribute and one class, as `.bp .agent-prompt-notice` has two classes.
    const weight = (prelude: string): number => (prelude.replace(/:where\([^)]*\)/g, '').match(/\[[^\]]+\]|\.[\w-]+/g) ?? []).length
    expect(preludes.map(weight)).toEqual([3, 2, 1])
    expect(weight('.bp .agent-prompt-notice')).toBe(2)
    expect(SHEETS['./browser/browserPanel.css']).toContain('.bp .agent-prompt-notice {')
    expect(readFileSync(join(RENDERER_DIR, 'agentChat/AgentChat.tsx'), 'utf8')).toContain('<div className="agent-chat-main">')
  })
})

/** A GUI chat pane on the Agent stage: its stylesheet rule, the glass utility it wears and the markup that applies it. */
const PANES = [
  {
    name: 'the chat header', sheet: './agentChat/agentChat.css', selector: '.agent-chat-header', utility: '.glass',
    markup: [['agentChat/AgentChat.tsx', 'className="agent-chat-header glass"'], ['epic/EpicAgentPanel.tsx', 'className="agent-chat-header glass"']]
  },
  {
    name: 'the agent rail', sheet: './components/rightRail.css', selector: '.rr', utility: '.glass',
    markup: [['components/RightRail.tsx', "className={classNames('rr glass',"]]
  },
  {
    name: 'the transcript pane', sheet: './agentChat/agentChat.css', selector: '.agent-chat-scroll', utility: '.glass-strong',
    markup: [['agentChat/AgentChat.tsx', 'className="agent-chat-scroll glass-strong'], ['epic/EpicAgentPanel.tsx', 'className="agent-chat-scroll glass-strong"']]
  }
] as const

const FALLBACKS = ['@supports not (backdrop-filter: blur(1px))', '@media (prefers-reduced-transparency: reduce)'] as const

/** The custom property a `var(--name)` value reads; '' for anything else. */
function tokenOf(value: string | undefined): string {
  return /^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1] ?? ''
}

describe('the frosted chat header, agent rail and transcript pane', () => {
  const theme = SHEETS[THEME_SHEET] ?? ''
  const tokens = rootTokens(theme)
  const utilities = rulesOf(theme)
  const own = (pane: (typeof PANES)[number]): Record<string, string> => rulesOf(SHEETS[pane.sheet] ?? '').get(pane.selector) ?? {}
  /** The token a pane's glass paints: the utility's background token, or what the pane's own rule sets that token to. */
  const tintOf = (pane: (typeof PANES)[number]): string => {
    const token = tokenOf(utilities.get(pane.utility)?.background)
    return tokenOf(own(pane)[token]) || token
  }

  it.each(PANES)('$name wears the glass utility in every place it renders', (pane) => {
    for (const [file, literal] of pane.markup) expect(readFileSync(join(RENDERER_DIR, file), 'utf8'), file).toContain(literal)
    expect(Object.keys(own(pane)).filter((name) => /^(background|border-color|border-bottom|border-top)/.test(name)), pane.selector).toEqual([])
  })

  it.each(PANES)('$name is translucent under a backdrop blur, not a solid panel', (pane) => {
    const tint = tintOf(pane)
    expect(tint).not.toBe('--panel')
    const color = parseColor(tokens[tint])
    expect(color.a).toBeGreaterThan(0)
    expect(color.a).toBeLessThanOrEqual(0.72)
    expect(utilities.get(pane.utility)?.['backdrop-filter']).toMatch(/^blur\(var\(--glass-blur\)\)/)
  })

  it.each(PANES.flatMap((pane) => ['--ink', '--muted'].map((text) => [pane.name, text, pane] as const)))(
    '%s keeps %s at 4.5:1 or more over the brightest backdrop point under its tint',
    (_name, text, pane) => {
      const ground = over(parseColor(tokens[tintOf(pane)]), brightestBackdrop(tokens))
      expect(contrastRatio(parseColor(tokens[text]), ground)).toBeGreaterThanOrEqual(4.5)
    }
  )

  it.each(FALLBACKS)('turns the header, rail and transcript into opaque panels without a blur under %s', (prelude) => {
    const fallback = rulesOf(atRuleBody(theme, prelude))
    for (const pane of PANES) {
      // The pane's own rule sets no background, so the utility's fallback background is the one that paints it.
      expect(own(pane).background, pane.name).toBeUndefined()
      expect(fallback.get(pane.utility)?.background, pane.name).toBe('var(--panel-2)')
      expect(parseColor(tokens['--panel-2']).a).toBe(1)
      if (prelude.startsWith('@media')) expect(fallback.get(pane.utility)?.['backdrop-filter'], pane.name).toBe('none')
    }
  })
})

describe('the transcript pane’s tint, the rail rows and the active agent tab on the glass', () => {
  const tokens = rootTokens(SHEETS[THEME_SHEET] ?? '')

  it('makes --glass-bg-pane the lowest two-decimal alpha of its tint that keeps --muted at 4.5:1', () => {
    const pane = parseColor(tokens['--glass-bg-pane'])
    const muted = (alpha: number): number => contrastRatio(parseColor(tokens['--muted']), over({ ...pane, a: alpha }, brightestBackdrop(tokens)))
    expect(muted(pane.a)).toBeGreaterThanOrEqual(4.5)
    expect(muted(Math.round(pane.a * 100 - 1) / 100)).toBeLessThan(4.5)
  })

  it('keeps the rail rows readable on the glass: hover and selection fill opaque panels holding --ink and --muted at 4.5:1', () => {
    const tree = rulesOf(SHEETS['./agentTree/agentTree.css'] ?? '')
    const rail = rulesOf(SHEETS['./components/rightRail.css'] ?? '')
    const fills = [
      tree.get('.at-row:hover')?.background,
      tree.get('.at-root [aria-selected="true"] > .at-row')?.background,
      rail.get('.rr button:hover')?.background
    ]
    for (const fill of fills) {
      const ground = parseColor(tokens[tokenOf(fill)])
      expect(ground.a, fill).toBe(1)
      for (const text of ['--ink', '--muted']) expect(contrastRatio(parseColor(tokens[text]), ground), `${text} on ${fill}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('gives the epic’s active agent tab the header’s glass, its line cover included', () => {
    expect(readFileSync(join(RENDERER_DIR, 'epic/AgentTabStrip.tsx'), 'utf8')).toContain("selected && 'is-active glass'")
    const strip = rulesOf(SHEETS['./epic/agentTabStrip.css'] ?? '')
    expect(strip.get('.ats-tab.is-active')?.background).toBeUndefined()
    expect(strip.get('.ats-tab.is-active::after')?.background).toBe('inherit')
  })
})

describe('the chat composer card', () => {
  it('rounds the composer card to 16 px or more and centres it in the 760 px reading column', () => {
    const rules = rulesOf(SHEETS['./agentChat/chatComposer.css'] ?? '')
    expect(parseFloat(rules.get('.chat-composer.glass')?.['border-radius'] ?? '0')).toBeGreaterThanOrEqual(16)
    expect(rules.get('.chat-composer')?.['max-width']).toBe('min(760px, calc(100% - 32px))')
    expect(rules.get('.chat-composer')?.margin).toMatch(/^\S+ auto\b/)
    expect(rules.get('.chat-composer-send')?.['border-radius']).toBe('50%')
    expect(rules.get('.chat-composer-stop')?.['border-radius']).toBe('8px')
  })

  it('draws one focus ring: the card edge, with the field\'s own :focus-visible outline beating the global ring', () => {
    const rules = rulesOf(SHEETS['./agentChat/chatComposer.css'] ?? '')
    expect(rules.get('.chat-composer.glass:focus-within')?.['border-color']).toBe('var(--ring)')
    // The global `:focus-visible` ring loads after this sheet; only a selector at least as specific as
    // `.chat-composer-input:focus-visible` removes it from the field.
    expect(rules.get('.chat-composer-input:focus-visible')?.outline).toBe('none')
    expect(rules.get('.chat-composer-input')?.outline).toBeUndefined()
  })

  it('sizes the text area\'s default and least heights to whole lines of the text it draws: three lines and one', () => {
    const composer = rulesOf(SHEETS['./agentChat/chatComposer.css'] ?? '')
    const input = composer.get('.chat-composer-input') ?? {}
    // The composer sets no font size of its own, so the text area inherits the body's.
    expect(composer.get('.chat-composer')?.['font-size']).toBeUndefined()
    expect(input.font).toBe('inherit')
    expect(input['box-sizing']).toBe('border-box')
    const fontSize = parseFloat(rulesOf(SHEETS[THEME_SHEET] ?? '').get('body')?.['font-size'] ?? '')
    const line = fontSize * Number(input['line-height'])
    const [paddingY] = (input.padding ?? '').split(' ').map(parseFloat)
    expect(line).toBe(21)
    expect(DEFAULT_HEIGHT).toBe(3 * line + 2 * paddingY)
    expect(MIN_HEIGHT).toBe(line + 2 * paddingY)
  })
})

describe('the docked multi-select card beside the transcript', () => {
  const prompt = rulesOf(SHEETS['./agentChat/pendingPrompt.css'] ?? '')

  it('keeps the transcript at its declared minimum and each description to one line', () => {
    const chat = rulesOf(SHEETS['./agentChat/agentChat.css'] ?? '')
    expect(chat.get('.agent-chat')?.['--agent-transcript-min']).toBe('128px')
    expect(chat.get('.agent-chat-scroll')?.['min-height']).toBe('var(--agent-transcript-min)')
    expect(prompt.get('.agent-prompt-check-description')).toMatchObject({ 'white-space': 'nowrap', 'text-overflow': 'ellipsis' })
  })

  it('draws every question\'s options, checkboxes and radios alike, as a list: bare stacked lines, no border, pill or fill', () => {
    expect(prompt.get('.agent-prompt-checklist')).toMatchObject({ margin: '0', padding: '0', 'list-style': 'none' })
    // A form's radio groups are lists too: one column, no longer the grid of option cards.
    expect(prompt.get('.agent-prompt-field .agent-prompt-checklist')?.['grid-template-columns']).toBe('minmax(0, 1fr)')
    expect(prompt.get('.agent-prompt-field .agent-prompt-choices')).toBeUndefined()
    expect([...prompt.keys()].filter((selector) => selector.includes('.agent-prompt-check') && selector.includes('input:checked'))).toEqual([])
    const row = prompt.get('.agent-prompt-check') ?? {}
    for (const property of ['border', 'border-color', 'background', 'outline']) expect(row[property], property).toBeUndefined()
    expect(prompt.get('.agent-prompt-check-text')?.['flex-direction']).toBe('column')
    expect(prompt.get('.agent-prompt-check:hover')?.background).toBe('var(--accent-soft)')
  })

  it('shows a native checkbox or radio of at least 16 px in the theme accent, with a keyboard focus ring on the input', () => {
    const box = prompt.get('.agent-prompt-check input') ?? {}
    expect(box.appearance).not.toBe('none')
    expect(parseFloat(box.width)).toBeGreaterThanOrEqual(16)
    expect(parseFloat(box.height)).toBeGreaterThanOrEqual(16)
    expect(box['accent-color']).toBe('var(--accent)')
    expect(prompt.get('.agent-prompt-check input:focus-visible')).toMatchObject({ outline: '2px solid var(--accent)' })
    expect([...prompt.keys()].filter((selector) => selector.includes('.agent-prompt-check:has(input:focus-visible)'))).toEqual([])
  })

  it('lets a form\'s detail yield its room first on a squeezed card, so the heading and Submit stay whole', () => {
    // Every docked card's child keeps its size unless a rule lets it shrink; the form below the detail shrinks at 1.
    expect(prompt.get('.agent-prompt > *')?.flex).toBe('none')
    expect(prompt.get('.agent-prompt-form-card > .agent-prompt-form')).toMatchObject({ flex: '0 1 auto', 'min-height': '0' })
    const detail = prompt.get('.agent-prompt-form-card > .agent-prompt-detail') ?? {}
    expect(detail).toMatchObject({ 'min-height': '0', 'max-height': '3lh', overflow: 'auto' })
    const [grow, shrink, basis] = (detail.flex ?? '').split(' ')
    expect([grow, basis]).toEqual(['0', 'auto'])
    expect(Number(shrink)).toBeGreaterThanOrEqual(1000)
  })
})
