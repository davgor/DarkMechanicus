/** OKLCH for `#rrggbb` colors, so a theme can step or move a color's lightness and keep its hue. */
import { linearChannel, parseColor } from './contrast'

/** Lightness 0–1, chroma, and hue in radians (as `atan2` gives it). */
export interface Lch {
  L: number
  C: number
  H: number
}

type Triple = [number, number, number]

/** Halvings of the chroma when a color falls outside sRGB; 2^-16 is far below one 8-bit step. */
const GAMUT_STEPS = 16
const GAMUT_SLACK = 0.0005

function toOklab(hex: string): Triple {
  const color = parseColor(hex)
  if (color === undefined) throw new Error(`not a #rrggbb color: ${hex}`)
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

/** The sRGB channels, 0–1, of an OKLCH color; outside that range when the screen cannot show it. */
function toSrgb({ L, C, H }: Lch): Triple {
  const a = C * Math.cos(H)
  const b = C * Math.sin(H)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const gamma = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

export function toLch(hex: string): Lch {
  const [L, a, b] = toOklab(hex)
  return { L, C: Math.hypot(a, b), H: Math.atan2(b, a) }
}

/** The `#rrggbb` at this lightness and hue, its chroma lowered only as far as sRGB needs. */
export function fromLch(color: Lch): string {
  const L = Math.min(1, Math.max(0, color.L))
  const shown = (rgb: Triple): boolean => rgb.every((v) => v >= -GAMUT_SLACK && v <= 1 + GAMUT_SLACK)
  let rgb = toSrgb({ ...color, L })
  if (!shown(rgb)) {
    let low = 0
    let high = color.C
    rgb = toSrgb({ L, C: 0, H: color.H })
    for (let step = 0; step < GAMUT_STEPS; step++) {
      const C = (low + high) / 2
      const tried = toSrgb({ L, C, H: color.H })
      if (shown(tried)) {
        low = C
        rgb = tried
      } else high = C
    }
  }
  return `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`
}

/** The OKLab distance of two colors: about 0.02 is just noticeable, above 0.1 is clearly different. */
export function colorDistance(x: string, y: string): number {
  const p = toOklab(x)
  const q = toOklab(y)
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}
