import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const RENDERER_DIR = fileURLToPath(new URL('..', import.meta.url))
const sheet = (path: string): string => readFileSync(join(RENDERER_DIR, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The `:root` custom properties of the theme sheet, by name. */
const TOKENS: Record<string, string> = Object.fromEntries(
  [...(/:root\s*\{([^}]*)\}/.exec(sheet('styles.css'))?.[1] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim().replace(/\s+/g, ' ')])
)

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

/** The brightest point of `--agent-backdrop`: its base layer with every glow it names composited on top at full strength. */
function brightestBackdrop(tokens: Record<string, string>): Rgba {
  const layers = [...(tokens['--agent-backdrop'] ?? '').matchAll(/var\((--[\w-]+)\)/g)].map(([, name]) => name)
  const base = layers.at(-1) ?? ''
  return layers.slice(0, -1).reverse().reduce((below, glow) => over(parseColor(tokens[glow]), below), parseColor(tokens[base]))
}

/** Every ground a role chip's text sits on: the opaque panels, then each text-bearing glass tint over the brightest glow. */
function grounds(tokens: Record<string, string>): [string, Rgba][] {
  const opaque = ['--panel', '--panel-2', '--panel-3', '--sidebar', '--bg'].map((name): [string, Rgba] => [name, parseColor(tokens[name])])
  const glass = ['--glass-bg', '--glass-bg-strong', '--glass-bg-pane']
    .map((name): [string, Rgba] => [`${name} over the backdrop`, over(parseColor(tokens[name]), brightestBackdrop(tokens))])
  return [...opaque, ...glass]
}

function failures(tokens: Record<string, string>, token: string): string[] {
  const text = parseColor(tokens[token])
  return grounds(tokens)
    .map(([name, ground]) => [name, contrastRatio(text, ground)] as const)
    .filter(([, ratio]) => ratio < 4.5)
    .map(([name, ratio]) => `${token} on ${name}: ${ratio.toFixed(2)}`)
}

describe.each([
  ['Techmarine', '--role-techmarine'],
  ['Artis', '--role-artis']
])('the %s role colour', (_role, token) => {
  it('is an opaque token in the theme sheet', () => {
    expect(parseColor(TOKENS[token]).a).toBe(1)
  })

  it('keeps chip text at 4.5:1 or more on --panel and every text-bearing glass tint', () => {
    expect(grounds(TOKENS).map(([name]) => name)).toContain('--panel')
    expect(failures(TOKENS, token)).toEqual([])
  })
})

describe('the role colour rule', () => {
  it('fails a deep red that only reads as a fill', () => {
    expect(failures({ ...TOKENS, '--role-techmarine': '#b51a1f' }, '--role-techmarine')).toContain('--role-techmarine on --panel: 2.54')
  })

  it('fails a deep violet that only reads as a fill', () => {
    expect(failures({ ...TOKENS, '--role-artis': '#5b2a86' }, '--role-artis')).toContain('--role-artis on --panel: 1.72')
  })
})

describe('the Techmarine chips', () => {
  it('paints every Techmarine chip in the role colour inside brass trim, and marks its tab with it', () => {
    const chips = [
      [sheet('agentTree/agentTree.css'), '.at-chip[data-role="Techmarine"]'],
      [sheet('agents/chatView.css'), '.chat-chip[data-role="Techmarine"]'],
      [sheet('kanban/kanban.css'), '.kanban-role-chip[data-role="Techmarine"]']
    ] as const
    for (const [css, selector] of chips) {
      const body = new RegExp(`${selector.replace(/[.[\]"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
      expect(body, selector).toMatch(/(^|[;\s])color: var\(--role-techmarine\)/)
      expect(body, selector).toMatch(/border(-color)?: [^;]*var\(--accent\)/)
    }
    expect(sheet('epic/agentTabStrip.css')).toMatch(/\.ats-tab\[data-role="Techmarine"\]\s*\{[^}]*var\(--role-techmarine\)/)
  })
})
