/** One layer of the contrast set; `sigma` is the pane's blur in the image's own pixels at its largest display size. */
export interface ContrastLayer { name: string; img: { width: number; height: number; data: Uint8Array }; sigma: number; backdrop?: boolean }

/** `blurredDisplay`'s verdict over a contrast set (scripts/antics/contrast.mjs). */
export interface BlurredDisplayResult {
  ground: { r: number; g: number; b: number }
  layers: { name: string; passes: boolean; lightestAlpha: number | null; worst: { contrast: number; text: string | null } }[]
  worst: { contrast: number; text: string | null; layer: string }
  passes: boolean
  lightestAlpha: number | null
}

/** The Antics pane theme read from styles.css: its tint, blur radius in CSS px and the two text colours. */
export function paneTheme(css?: string): {
  pane: { r: number; g: number; b: number; a: number }
  bg: { r: number; g: number; b: number; a: number }
  blurPx: number
  ink: { r: number; g: number; b: number; a: number }
  muted: { r: number; g: number; b: number; a: number }
}
export function blurredDisplay(
  layers: readonly ContrastLayer[],
  theme: ReturnType<typeof paneTheme>,
  options?: { fills?: readonly { name: string; colour: { r: number; g: number; b: number } }[]; a?: number; scrim?: number }
): BlurredDisplayResult
