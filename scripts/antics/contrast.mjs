/**
 * The blurred-display contrast rule for text on the glass over the Antics scene (docs/antics/art-bible.md, revision 24).
 * Development-time only: `check-atlas.mjs --scene` uses it, and DM-1087's sceneContrast.test.ts imports
 * `blurredDisplay` rather than copying the math.
 *
 * A layer is judged as the pane shows it: at its largest display size, through the pane's Antics `backdrop-filter`
 * blur (`--glass-blur-antics`), under the dimming scrim (if any) and the pane tint (`--glass-bg-pane-antics`, a `--bg`
 * tint). A prop or actor layer is first composited over the ground under it, the blurred backdrop's brightest colour,
 * then blurred. The bound is the maximum over every pixel (a worst case, never a percentile): `--ink` and `--muted`
 * must keep 4.5:1 on every colour the blurred layers show.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const STYLES = join(ROOT, 'src', 'renderer', 'src', 'styles.css')

export const PANE_TOKEN = '--glass-bg-pane-antics'
export const BLUR_TOKEN = '--glass-blur-antics'
export const MIN_CONTRAST = 4.5

const linear = (c) => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
/** WCAG relative luminance of an sRGB colour (0-255 channels). */
export const relativeLuminance = ({ r, g, b }) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

function cssValue(css, token) {
  const match = css.match(new RegExp(`(?<![\\w-])${token}:\\s*([^;]+);`))
  if (!match) throw new Error(`styles.css has no ${token}`)
  return match[1].trim()
}

function cssColor(css, token) {
  const value = cssValue(css, token)
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 }
  }
  const rgba = value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/)
  if (!rgba) throw new Error(`${token} is not a hex or rgba() colour: ${value}`)
  return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: rgba[4] === undefined ? 1 : +rgba[4] }
}

/**
 * The pane text sits on while Antics is on: its tint (`--glass-bg-pane-antics`, refused unless it is a `--bg` tint),
 * its blur radius in CSS px (`--glass-blur-antics`) and the two text colours that must keep 4.5:1.
 */
export function paneTheme(css = readFileSync(STYLES, 'utf8')) {
  const pane = cssColor(css, PANE_TOKEN)
  const bg = cssColor(css, '--bg')
  if (pane.r !== bg.r || pane.g !== bg.g || pane.b !== bg.b) throw new Error(`${PANE_TOKEN} is no longer a --bg tint`)
  const blur = /^(\d+(?:\.\d+)?)px$/.exec(cssValue(css, BLUR_TOKEN))
  if (!blur) throw new Error(`${BLUR_TOKEN} is not a px length`)
  return { pane, bg, blurPx: Number(blur[1]), ink: cssColor(css, '--ink'), muted: cssColor(css, '--muted') }
}

/**
 * The box sizes of the CSS Filter Effects approximation of a Gaussian blur of standard deviation `sigma`: three box
 * blurs of d = floor(sigma * 3 * sqrt(2 * pi) / 4 + 0.5); an even d takes two boxes offset left and right, then d + 1.
 */
function boxes(sigma) {
  const d = Math.floor(sigma * 3 * Math.sqrt(2 * Math.PI) / 4 + 0.5)
  if (d < 2) return []
  if (d % 2 === 1) return [[(d - 1) / 2, (d - 1) / 2], [(d - 1) / 2, (d - 1) / 2], [(d - 1) / 2, (d - 1) / 2]]
  return [[d / 2, d / 2 - 1], [d / 2 - 1, d / 2], [d / 2, d / 2]]
}

/**
 * One box pass from `src` to `dst` along each row of a `width` x `height` plane; outside the row reads `edge`, or the
 * nearest sample when `edge` is null. Each row is copied once into a padded buffer, so the sliding sum reads it with no
 * per-sample bounds test.
 */
function rowPass([src, dst], { width, height }, [left, right], edge) {
  const size = left + right + 1
  const padded = new Float64Array(width + size + 1)
  for (let row = 0; row < height; row++) {
    const base = row * width
    for (let i = 0; i < left; i++) padded[i] = edge ?? src[base]
    padded.set(src.subarray(base, base + width), left)
    for (let i = left + width; i < padded.length; i++) padded[i] = edge ?? src[base + width - 1]
    // padded[left + i] holds the sample at i, for i in [-left, width + right].
    let sum = 0
    for (let i = 0; i < size; i++) sum += padded[i]
    for (let i = 0; i < width; i++) {
      dst[base + i] = sum / size
      sum += padded[i + size] - padded[i]
    }
  }
}

/**
 * The same box pass down each column, every column's sliding sum advanced together a row at a time so the plane is
 * read row by row (each column's sums and their order are those of a pass along it).
 */
function columnPass([src, dst], { width, height }, [left, right], edge) {
  const size = left + right + 1
  const sum = new Float64Array(width)
  const edgeRow = edge === null ? null : new Float64Array(width).fill(edge)
  const rowAt = (row) => {
    if (row >= 0 && row < height) return src.subarray(row * width, (row + 1) * width)
    if (edgeRow !== null) return edgeRow
    const nearest = Math.min(height - 1, Math.max(0, row))
    return src.subarray(nearest * width, (nearest + 1) * width)
  }
  for (let row = -left; row <= right; row++) {
    const values = rowAt(row)
    for (let x = 0; x < width; x++) sum[x] += values[x]
  }
  for (let row = 0; row < height; row++) {
    const base = row * width
    const enter = rowAt(row + right + 1)
    const leave = rowAt(row - left)
    for (let x = 0; x < width; x++) {
      dst[base + x] = sum[x] / size
      sum[x] += enter[x] - leave[x]
    }
  }
}

function gaussianBlur(plane, img, sigma, edge) {
  const tmp = new Float64Array(plane.length)
  for (const box of boxes(sigma)) {
    rowPass([plane, tmp], img, box, edge)
    columnPass([tmp, plane], img, box, edge)
  }
}

/** A layer's three channel planes composited over `ground` (null: the layer is opaque) and blurred by `sigma`. */
function blurredPlanes(img, sigma, ground) {
  const n = img.width * img.height
  const planes = [new Float64Array(n), new Float64Array(n), new Float64Array(n)]
  const under = ground ? [ground.r, ground.g, ground.b] : [0, 0, 0]
  for (let i = 0; i < n; i++) {
    const a = ground ? img.data[i * 4 + 3] / 255 : 1
    for (let c = 0; c < 3; c++) planes[c][i] = img.data[i * 4 + c] * a + under[c] * (1 - a)
  }
  // Outside a prop is its ground; outside an opaque backdrop its edge pixels continue (CSS `cover` fills the stage).
  planes.forEach((plane, c) => gaussianBlur(plane, img, sigma, ground ? under[c] : null))
  return planes
}

/** The colours blurred layers show, as a bit set of sRGB triplets, each channel rounded up so the bound stays worst. */
class ColourSet {
  bits = new Uint8Array(1 << 21)
  brightest = null

  add([r, g, b], source) {
    const up = (v) => Math.min(255, Math.ceil(v - 1e-9))
    for (let i = 0; i < r.length; i++) {
      const c = { r: up(r[i]), g: up(g[i]), b: up(b[i]) }
      const key = (c.r << 16) | (c.g << 8) | c.b
      if (this.bits[key >> 3] & (1 << (key & 7))) continue
      this.bits[key >> 3] |= 1 << (key & 7)
      const luminance = relativeLuminance(c)
      if (!this.brightest || luminance > this.brightest.luminance) this.brightest = { ...c, luminance, source }
    }
  }

  /**
   * The colours that can be the worst case: a colour that another colour matches or beats in every channel is dropped,
   * because the tinted composite's luminance rises with each channel.
   */
  list() {
    const maxBlue = new Int16Array(1 << 16).fill(-1)
    for (let byte = 0; byte < this.bits.length; byte++) {
      if (this.bits[byte] === 0) continue
      for (let bit = 0; bit < 8; bit++) {
        if (!(this.bits[byte] & (1 << bit))) continue
        const key = (byte << 3) | bit
        if ((key & 255) > maxBlue[key >> 8]) maxBlue[key >> 8] = key & 255
      }
    }
    const out = []
    for (let r = 0; r < 256; r++) {
      let best = -1
      for (let g = 255; g >= 0; g--) {
        const b = maxBlue[(r << 8) | g]
        if (b > best) {
          out.push({ r, g, b })
          best = b
        }
      }
    }
    return out
  }
}

const over = (top, alpha, bottom) => ({
  r: top.r * alpha + bottom.r * (1 - alpha), g: top.g * alpha + bottom.g * (1 - alpha), b: top.b * alpha + bottom.b * (1 - alpha)
})

/** A text colour's WCAG contrast on colour `p` seen through the scrim (`scrim` alpha of `--bg`) and a pane of alpha `a`. */
function textContrast(theme, text, p, { a, scrim }) {
  const seen = over(theme.bg, a, over(theme.bg, scrim, p))
  const [light, dark] = [relativeLuminance(text), relativeLuminance(seen)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

function worstOver(colours, theme, a, scrim) {
  let worst = { contrast: Infinity, colour: null, text: null }
  for (const colour of colours) {
    for (const text of ['ink', 'muted']) {
      const contrast = textContrast(theme, theme[text], colour, { a, scrim })
      if (contrast < worst.contrast) worst = { contrast, colour, text: `--${text}` }
    }
  }
  return worst
}
/** The lightest pane alpha in 0.01 steps at which both texts keep 4.5:1 over `colours`, or null when even 1 fails. */
function lightestAlpha(colours, theme, scrim) {
  const passes = (alpha) => worstOver(colours, theme, alpha, scrim).contrast >= MIN_CONTRAST
  if (!passes(1)) return null
  let lo = -1
  let hi = 100
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (passes(mid / 100)) hi = mid
    else lo = mid
  }
  return hi / 100
}

/**
 * The blurred-display rule (revision 24) over a contrast set.
 *
 * `layers`: `{ name, img, sigma, backdrop? }`, `img` a decoded RGBA image ({ width, height, data }) and `sigma` the
 * pane's blur radius in that image's pixels at the layer's largest display size (`blurPx * img.width / cssWidth`). A
 * `backdrop` layer is opaque; every other layer is composited over the blurred backdrops' brightest colour (`--bg` when
 * there is none). `fills`: `{ name, colour }` flat colours in the set, such as the bubble fill. `a`: the pane alpha to
 * judge (default the token's); `scrim`: the dimming scrim's alpha of `--bg` (0 when the stage has none).
 *
 * Returns the ground and, per layer and over the whole set: the brightest blurred colour, the worst text contrast at
 * `a`, whether `--ink` and `--muted` both keep 4.5:1, and the lightest pane alpha (0.01 steps) that passes.
 */
/**
 * The colours one decoded image shows blurred by `sigma` over `ground`, kept per image: a theme's text colours, pane
 * alpha and scrim never change them, so judging the same art under another theme reuses its blur.
 */
const blurredColours = new WeakMap()
function layerColours(img, sigma, ground, name) {
  const key = `${sigma}|${ground ? `${ground.r},${ground.g},${ground.b}` : 'opaque'}|${name}`
  let byKey = blurredColours.get(img)
  if (!byKey) blurredColours.set(img, byKey = new Map())
  let colours = byKey.get(key)
  if (!colours) {
    const set = new ColourSet()
    set.add(blurredPlanes(img, sigma, ground), name)
    colours = { list: set.list(), brightest: set.brightest }
    byKey.set(key, colours)
  }
  return colours
}

export function blurredDisplay(layers, theme, { fills = [], a = theme.pane.a, scrim = 0 } = {}) {
  const judge = (name, { list, brightest }) => {
    const worst = worstOver(list, theme, a, scrim)
    return { name, brightest, worst, passes: worst.contrast >= MIN_CONTRAST, lightestAlpha: lightestAlpha(list, theme, scrim) }
  }
  const flat = (fill) => {
    const set = new ColourSet()
    set.add([[fill.colour.r], [fill.colour.g], [fill.colour.b]], fill.name)
    return { list: set.list(), brightest: set.brightest }
  }
  const backdrops = layers.filter((l) => l.backdrop).map((layer) => judge(layer.name, layerColours(layer.img, layer.sigma, null, layer.name)))
  const top = backdrops.map((b) => b.brightest).sort((x, y) => y.luminance - x.luminance)[0]
  const ground = top ? { r: top.r, g: top.g, b: top.b } : theme.bg
  const results = [
    ...backdrops,
    ...layers.filter((l) => !l.backdrop).map((layer) => judge(layer.name, layerColours(layer.img, layer.sigma, ground, layer.name))),
    ...fills.map((fill) => judge(fill.name, flat(fill)))
  ]
  const worst = results.map((r) => ({ ...r.worst, layer: r.name })).sort((x, y) => x.contrast - y.contrast)[0]
  const alphas = results.map((r) => r.lightestAlpha)
  return {
    ground, layers: results, worst, passes: results.every((r) => r.passes),
    lightestAlpha: alphas.includes(null) ? null : Math.max(0, ...alphas)
  }
}
