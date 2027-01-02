/** OKLCH for `#rrggbb` colors, so a theme can step or move a color's lightness and keep its hue. */
import { linearChannel, parseColor, type Rgba } from './contrast'

/** Lightness 0–1, chroma, and hue in radians (as `atan2` gives it). */
export interface Lch {
  L: number
  C: number
  H: number
}

type Triple = [number, number, number]

/** Halvings of the chroma when a color falls outside sRGB; 2^-12 is far below one 8-bit step. */
const GAMUT_STEPS = 12
/** How far outside 0–1 linear light a channel may fall and still clamp unseen. */
const GAMUT_SLACK = 0.0001

function toOklab(hex: string): Triple {
  const color = parseColor(hex) as Rgba
  const r = linearChannel(color.r / 255)
  const g = linearChannel(color.g / 255)
  const b = linearChannel(color.b / 255)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

/** The linear-light sRGB channels of an OKLab color; outside 0–1 when the screen cannot show it. */
function toLinear(L: number, a: number, b: number): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ]
}

const isShown = ([r, g, b]: Triple): boolean =>
  Math.min(r, g, b) >= -GAMUT_SLACK && Math.max(r, g, b) <= 1 + GAMUT_SLACK

/** One linear-light channel as two hex digits of its sRGB value. */
function hexChannel(linear: number): string {
  const v = Math.min(1, Math.max(0, linear))
  const srgb = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
  return Math.round(srgb * 255).toString(16).padStart(2, '0')
}

export function toLch(hex: string): Lch {
  const [L, a, b] = toOklab(hex)
  return { L, C: Math.hypot(a, b), H: Math.atan2(b, a) }
}

/** The `#rrggbb` at this lightness and hue, its chroma lowered only as far as sRGB needs. */
export function fromLch(color: Lch): string {
  const L = Math.min(1, Math.max(0, color.L))
  const cos = Math.cos(color.H)
  const sin = Math.sin(color.H)
  let rgb = toLinear(L, color.C * cos, color.C * sin)
  if (!isShown(rgb)) {
    let low = 0
    let high = color.C
    rgb = toLinear(L, 0, 0)
    for (let step = 0; step < GAMUT_STEPS; step++) {
      const C = (low + high) / 2
      const tried = toLinear(L, C * cos, C * sin)
      if (isShown(tried)) {
        low = C
        rgb = tried
      } else high = C
    }
  }
  return `#${rgb.map(hexChannel).join('')}`
}

/** The OKLab distance of two colors: about 0.02 is just noticeable, above 0.1 is clearly different. */
export function colorDistance(x: string, y: string): number {
  const p = toOklab(x)
  const q = toOklab(y)
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}
