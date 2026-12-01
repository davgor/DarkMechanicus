/** An sRGB colour, 0-255 channels, with its alpha (0-1) where it has one. */
export interface Rgb { r: number; g: number; b: number }
export interface Rgba extends Rgb { a: number }

/** The pane text sits on while Antics is on (styles.css): its tint, blur radius in CSS px and the two text colours. */
export interface PaneTheme { pane: Rgba; bg: Rgba; blurPx: number; ink: Rgba; muted: Rgba }

/** A decoded RGBA image (scripts/mascotFrames.mjs `decodePng`). */
export interface DecodedImage { width: number; height: number; data: Uint8Array }

/** One layer of the contrast set; `sigma` is the pane's blur in the image's own pixels at its largest display size. */
export interface ContrastLayer { name: string; img: DecodedImage; sigma: number; backdrop?: boolean }

export interface Worst { contrast: number; colour: Rgb | null; text: string | null }

export interface LayerResult {
  name: string
  brightest: Rgb & { luminance: number }
  worst: Worst
  passes: boolean
  lightestAlpha: number | null
}

export interface BlurredDisplayResult {
  ground: Rgb
  layers: LayerResult[]
  worst: Worst & { layer: string }
  passes: boolean
  lightestAlpha: number | null
}

export const PANE_TOKEN: '--glass-bg-pane-antics'
export const BLUR_TOKEN: '--glass-blur-antics'
export const MIN_CONTRAST: 4.5

export function relativeLuminance(colour: Rgb): number
export function paneTheme(css?: string): PaneTheme
export function blurredDisplay(
  layers: readonly ContrastLayer[],
  theme: PaneTheme,
  options?: { fills?: readonly { name: string; colour: Rgb }[]; a?: number; scrim?: number }
): BlurredDisplayResult
