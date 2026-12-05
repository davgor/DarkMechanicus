import { readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastSet, MIN_SCENE_UNIT as CONTRAST_MIN_UNIT } from '../../../../scripts/antics/check-atlas.mjs'
import { blurredDisplay, paneTheme, type BlurredDisplayResult, type ContrastLayer } from '../../../../scripts/antics/contrast.mjs'
import sceneJson from '../assets/antics/scene/scene.json'
import downscale from '../assets/antics/downscale.json'
import { loadSceneMap, MAX_STAGE_HEIGHT, MIN_SCENE_UNIT } from './sceneMap'

/**
 * The glass over the Antics scene keeps its text readable (revision 24's blurred-display rule, scripts/antics/contrast.mjs):
 * every scene layer and every actor sheet, at its largest display size, blurred by the pane's real Antics blur and seen
 * under each text-bearing glass tint an Antics surface paints, holds --ink and --muted at 4.5:1 against the brightest
 * pixel of that blurred composite (the maximum, never a percentile). The stage adds no dimming scrim, so the proof runs
 * at scrim 0.
 */
const ROOT = join(__dirname, '..', '..', '..', '..')
const RENDERER = join(ROOT, 'src', 'renderer', 'src')
const ASSETS = 'src/renderer/src/assets'
const STYLES = readFileSync(join(RENDERER, 'styles.css'), 'utf8')
const theme = paneTheme(STYLES)

/** The declarations of the stylesheet rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start === -1) throw new Error(`no rule ${selector}`)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  return Object.fromEntries(body.split(';').map((line) => line.split(/:(.*)/s).map((part) => part.trim())).filter(([name, value]) => name && value))
}

function token(name: string): string {
  const match = new RegExp(`(?<![\\w-])${name}:\\s*([^;]+);`).exec(STYLES)
  if (!match) throw new Error(`styles.css has no ${name}`)
  return match[1]!.trim()
}

function rgba(value: string): { r: number; g: number; b: number; a: number } {
  const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value)
  if (!match) throw new Error(`not an rgba() colour: ${value}`)
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: Number(match[4]) }
}

const ANTICS_SURFACE = ":where(.agent-chat, .eap)[data-backdrop='antics']"
/** The tint each text-bearing glass on an Antics surface paints: `.glass`, the transcript pane and `.glass-strong`. */
const antics = rule(STYLES, ANTICS_SURFACE)
const TINTS = {
  '--glass-bg (header, rail, tabs, composer, docked cards)': antics['--glass-bg'],
  '--glass-bg-pane (the transcript pane)': antics['--glass-bg-pane'],
  '--glass-bg-strong (menus and floating cards)': 'var(--glass-bg-strong)'
}
const resolve = (value: string | undefined): string => {
  const ref = /^var\((--[\w-]+)\)$/.exec(value ?? '')
  return ref ? token(ref[1]!) : value ?? ''
}

let committed: BlurredDisplayResult | undefined
/** The committed contrast set judged at the Antics pane tint, decoded once for every test below. */
function set(): BlurredDisplayResult {
  committed ??= contrastSet({ root: ROOT, theme, scrim: 0 })
  return committed
}

describe('the Antics glass: tint and blur while Antics is on', () => {
  it('blurs the panes by --glass-blur-antics (at most 4 px) and paints every text-bearing tint as the Antics pane tint or darker', () => {
    expect(antics['--glass-blur']).toBe('var(--glass-blur-antics)')
    expect(theme.blurPx).toBe(4)
    expect(token('--glass-bg-pane-antics')).toBe('rgba(21, 18, 17, 0.86)')
    for (const [name, value] of Object.entries(TINTS)) {
      const tint = rgba(resolve(value))
      expect({ r: tint.r, g: tint.g, b: tint.b }, name).toEqual({ r: theme.bg.r, g: theme.bg.g, b: theme.bg.b })
      expect(tint.a, name).toBeGreaterThanOrEqual(theme.pane.a)
    }
    // The panes keep their backdrop-filter: the scene behind them (art, dooders, speech bubbles) is blurred under the tint.
    expect(rule(STYLES, '.glass-strong')['backdrop-filter']).toBe('blur(var(--glass-blur)) saturate(1.2)')
  })

  it('draws no dimming scrim on the stage, so the proof runs at scrim 0', () => {
    const stageCss = readFileSync(join(RENDERER, 'antics', 'anticsStage.css'), 'utf8')
    expect(stageCss).not.toMatch(/scrim/i)
    expect(rule(stageCss, '.antics-stage')['background-color']).toBe('var(--bg)')
  })

  it('sets the turn activity line and its Stop button over the scene on plates of the Antics glass, every text at 4.5:1', () => {
    // DM-1176: the floor rests on the composer, so the activity line above it stands over the scene's props and dooders.
    const chatCss = readFileSync(join(RENDERER, 'agentChat', 'agentChat.css'), 'utf8')
    const plate = rule(chatCss, ":where(.agent-chat, .eap)[data-backdrop='antics'] .turn-activity > :is(span, .btn)")
    expect(plate.background).toBe('var(--glass-bg)')
    expect(plate['backdrop-filter']).toBe('blur(var(--glass-blur)) saturate(1.2)')
    // The plate's tint is the surface's --glass-bg, the Antics pane tint the proof below holds --ink and --muted under.
    expect(rgba(resolve(antics['--glass-bg']))).toEqual(theme.pane)
    // The Stop button (a transparent .btn) shows --ink on that plate; the line's text is --muted or, stalled, --accent.
    expect(rule(STYLES, '.btn').color).toBe('var(--ink)')
    // One pass judges both: the set always judges --ink, and --accent stands in for --muted. Decoding and blurring every
    // sheet is the slow part (two passes took 47 s to 71 s on CI against a 60 s bound), so it runs once.
    const accent = /--accent:\s*#([0-9a-f]{6});/.exec(STYLES)![1]!
    const colour = { r: parseInt(accent.slice(0, 2), 16), g: parseInt(accent.slice(2, 4), 16), b: parseInt(accent.slice(4, 6), 16), a: 1 }
    const plated = contrastSet({ root: ROOT, theme: { ...theme, muted: colour }, scrim: 0 })
    expect(plated.passes).toBe(true)
    expect(plated.worst.contrast).toBeGreaterThanOrEqual(4.5)
    expect(['--ink', '--muted']).toContain(plated.worst.text)
  }, 60_000)
})

describe('the contrast set at the smallest scene unit', () => {
  it(`holds at the smallest scene unit too (MIN_SCENE_UNIT, ${MIN_SCENE_UNIT} px): a short stage's shrunk props and dooders`, () => {
    // DM-1106: a short chat's floor band shrinks the scene down to MIN_SCENE_UNIT; the set is judged there as well.
    expect(CONTRAST_MIN_UNIT).toBe(MIN_SCENE_UNIT)
    const smallest = contrastSet({ root: ROOT, theme, scrim: 0, scale: MIN_SCENE_UNIT * 100 / downscale.recipe.actorCellCss })
    expect(smallest.passes).toBe(true)
    expect(smallest.worst.contrast).toBeGreaterThanOrEqual(4.5)
    for (const layer of smallest.layers) expect(layer.passes, layer.name).toBe(true)
  }, 60_000)
})

describe('the contrast set at its largest display size', () => {
  it('judges the art at the largest size the stage draws it: the scene unit stops at 1.2 px, a 1080 px stage', () => {
    const map = loadSceneMap(sceneJson)
    expect(downscale.recipe.stage.height).toBe(MAX_STAGE_HEIGHT)
    // An actor cell is 100 CSS px at one unit (anticsArt.ts CELL_SIZE), so 120 at the capped unit.
    expect(100 * MAX_STAGE_HEIGHT / map.designHeight).toBe(downscale.recipe.actorCellCss)
  })

  it('holds every scene layer, every actor sheet any role draws, and the bubble fill', () => {
    const names = new Set(set().layers.map((layer) => layer.name))
    const pngs = (folder: string): string[] => readdirSync(join(ROOT, ...folder.split('/'))).filter((file) => file.endsWith('.png'))
      .map((file) => `${folder}/${file}`)
    const atlasSheets = (folder: string): string[] => {
      const atlas = JSON.parse(readFileSync(join(ROOT, ...folder.split('/'), 'atlas.json'), 'utf8')) as { actions: Record<string, { image: string }> }
      return Object.values(atlas.actions).map((clip) => posix.normalize(`${folder}/${clip.image}`))
    }
    const roles = readdirSync(join(ROOT, ASSETS, 'antics'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== 'scene')
      .map((entry) => `${ASSETS}/antics/${entry.name}`)
    expect(roles.length).toBe(5)
    const expected = [
      ...pngs(`${ASSETS}/antics/scene`),
      ...roles.flatMap((folder) => [...pngs(folder), ...atlasSheets(folder)]),
      ...atlasSheets(`${ASSETS}/mascot`)
    ]
    const missing = [...new Set(expected)].filter((name) => !names.has(name))
    expect(missing).toEqual([])
    // The full-size sheets the atlases reuse are in it too: the mascot's own clips and the Cults Magos's idle and speak.
    expect(names).toContain(`${ASSETS}/mascot/idle.png`)
    expect(names).toContain(`${ASSETS}/magos/speak.png`)
    expect(names).toContain('bubble fill --antics-bubble')
  }, 60_000)

  it.each(Object.keys(TINTS))('keeps --ink and --muted at 4.5:1 under %s over the maximum of the blurred composite', (name) => {
    const tint = rgba(resolve(TINTS[name as keyof typeof TINTS]))
    const result = set()
    // The lightest passing alpha over the whole set; a darker --bg tint only raises the contrast.
    expect(result.lightestAlpha).not.toBeNull()
    expect(result.lightestAlpha!).toBeLessThanOrEqual(tint.a)
    expect(result.passes).toBe(true)
    expect(result.worst.contrast).toBeGreaterThanOrEqual(4.5)
    for (const layer of result.layers) expect(layer.passes, layer.name).toBe(true)
  }, 60_000)

  it('keeps --glass-bg-pane-antics the lightest tint that passes: one step lighter fails', () => {
    const result = set()
    expect(result.lightestAlpha).toBe(theme.pane.a)
    expect(contrastSet({ root: ROOT, theme: { ...theme, pane: { ...theme.pane, a: theme.pane.a - 0.01 } }, scrim: 0 }).passes).toBe(false)
  }, 60_000)
})

describe('the rule against specular dots and solid white areas', () => {
  const dark = [40, 30, 28, 255] as const

  /** A dark 64x64 layer with `paint` filled white, drawn at its own size under the pane's 4 px blur. */
  function layer(box: [number, number, number, number]): ContrastLayer {
    const img = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
    for (let i = 0; i < 64 * 64; i++) img.data.set(dark, i * 4)
    for (let y = box[1]; y <= box[3]; y++) for (let x = box[0]; x <= box[2]; x++) img.data.set([255, 255, 255, 255], (y * 64 + x) * 4)
    return { name: 'layer', img, sigma: theme.blurPx }
  }

  it('passes a lone 1 px white specular dot at the recomputed --glass-bg-pane-antics: the blur spreads it', () => {
    const dot = layer([32, 32, 32, 32])
    expect(blurredDisplay([dot], theme).passes).toBe(true)
    // Unblurred, the same dot would need a far darker tint.
    expect(blurredDisplay([{ ...dot, sigma: 0 }], theme).passes).toBe(false)
  })

  it('fails a solid white 20 px block at that tint, so the committed art has no such block under a pane', () => {
    const block = layer([20, 20, 39, 39])
    const result = blurredDisplay([block], theme)
    expect(result.passes).toBe(false)
    expect(result.lightestAlpha!).toBeGreaterThan(theme.pane.a)
    // The committed set passes at the same tint, so none of its layers holds such a block.
    expect(set().passes).toBe(true)
  }, 60_000)
})
