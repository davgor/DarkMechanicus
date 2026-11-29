import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/styles.css'
import './antics.css'

/**
 * The Antics scene layers (DM-1079, `src/renderer/src/assets/antics/scene/`) in a simple layered layout for
 * inspection: the backdrop under CSS `cover`, then every prop trimmed to its own alpha > 16 bounds and stood on the
 * floor, a platform or the wall. This is not the app's scene map (DM-1082 owns `scene.json`); it shows the art at
 * window size and the props as the surfaces they are drawn to be.
 *
 *   ?state=scene         the layers alone
 *   ?state=scene-glass   the same, under a transcript-sized pane of `.glass-strong` tinted `--glass-bg-pane-antics`,
 *                        to judge the scene and the signs through the real glass
 *   `-1024` / `-1440` suffixes are the capture script's sizes.
 *
 * Once every layer has decoded and been measured the page writes `#observations` (data-ready) for
 * `scripts/capture-agent-chat.mjs`.
 */
declare global {
  interface Window { __errors: string[] }
}

const FOLDER = '/src/renderer/src/assets/antics/scene/'
const layers = import.meta.glob<string>('/src/renderer/src/assets/antics/scene/*.png', { eager: true, import: 'default' })
const url = (name: string): string | undefined => layers[`${FOLDER}${name}.png`]

const params = new URLSearchParams(window.location.search)
const STATE = params.get('state') ?? 'scene'
const VIEW = STATE.replace(/-(1024|1440)$/, '')

/** The backdrop's painted floor line, in its own 1536x1024 pixels; `cover` anchors the image at the bottom. */
const BACKDROP = { width: 1536, height: 1024, floorY: 864 }
/** Prop sizes are given for a 900 px tall window and scale with the window's height. */
const DESIGN_HEIGHT = 900

type Ground = 'floor' | 'catwalk' | 'girder' | 'wall'
interface Placement {
  name: string
  /** The prop's centre, as a fraction of the window's width. */
  x: number
  on: Ground
  /** Height (or `width` for a platform) at DESIGN_HEIGHT, in px. */
  height?: number
  width?: number
  /** For `wall` props: the prop's top, in px above the floor at DESIGN_HEIGHT. */
  top?: number
  /** Drawn in front of the platforms when true (props standing on them). */
  front?: boolean
}

/** Where each platform's deck (its walkable top) sits, in px above the floor at DESIGN_HEIGHT, and its deck line. */
const PLATFORMS: Record<'catwalk' | 'girder', { name: string; x: number; width: number; deck: number; deckInset: number }> = {
  // deckInset: the deck's walkable top, as a fraction of the platform's trimmed height from its top (read off the art:
  // the catwalk's rail stands above its grating, the girder's chains above its beam).
  catwalk: { name: 'platform-catwalk', x: 0.5, width: 430, deck: 250, deckInset: 0.29 },
  girder: { name: 'platform-girder', x: 0.84, width: 360, deck: 440, deckInset: 0.6 }
}

const PROPS: Placement[] = [
  { name: 'joke-file-a-ticket', x: 0.13, on: 'wall', height: 300, top: 560 },
  { name: 'joke-tomb-tours', x: 0.5, on: 'wall', height: 150, top: 640 },
  { name: 'door', x: 0.05, on: 'floor', height: 300 },
  { name: 'joke-no-necrons', x: 0.125, on: 'floor', height: 170 },
  { name: 'cog-pile', x: 0.2, on: 'floor', height: 60 },
  { name: 'cogitator-a', x: 0.27, on: 'floor', height: 165 },
  { name: 'crate-stack', x: 0.38, on: 'floor', height: 150 },
  { name: 'ladder', x: 0.44, on: 'floor', height: 290 },
  { name: 'cogitator-b', x: 0.56, on: 'catwalk', height: 130, front: true },
  { name: 'joke-rite-7', x: 0.465, on: 'catwalk', height: 130, front: true },
  { name: 'joke-lost-and-found', x: 0.585, on: 'floor', height: 130 },
  { name: 'cargo-hopper', x: 0.67, on: 'floor', height: 135 },
  { name: 'ladder', x: 0.76, on: 'floor', height: 470 },
  { name: 'joke-do-not-wake', x: 0.88, on: 'girder', height: 120, front: true },
  { name: 'incense-burner', x: 0.8, on: 'girder', height: 95, front: true },
  { name: 'cogitator-c', x: 0.88, on: 'floor', height: 165 },
  { name: 'servo-skull', x: 0.33, on: 'wall', height: 80, top: 420 }
]

interface Bounds { x0: number; y0: number; x1: number; y1: number; width: number; height: number }

/** A layer's alpha > 16 bounds, read from a canvas once it has decoded. */
async function measure(src: string): Promise<Bounds | null> {
  const image = new Image()
  image.src = src
  try {
    await image.decode()
  } catch {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  let x0 = canvas.width, y0 = canvas.height, x1 = -1, y1 = -1
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (data[(y * canvas.width + x) * 4 + 3]! <= 16) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1, width: canvas.width, height: canvas.height }
}

function useViewport(): { width: number; height: number } {
  const read = (): { width: number; height: number } => ({ width: window.innerWidth, height: window.innerHeight })
  const [size, setSize] = useState(read)
  useEffect(() => {
    const onResize = (): void => setSize(read())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

/** One trimmed layer: `box` is its alpha bounds' size on screen, placed by its bottom centre. */
function Layer({ name, bounds, left, bottom, scale }: { name: string; bounds: Bounds; left: number; bottom: number; scale: number }): JSX.Element {
  const width = (bounds.x1 - bounds.x0 + 1) * scale
  const height = (bounds.y1 - bounds.y0 + 1) * scale
  return <div className="antics-scene-layer" data-layer={name} style={{
    left: left - width / 2, top: bottom - height, width, height, backgroundImage: `url("${url(name)}")`,
    backgroundSize: `${bounds.width * scale}px ${bounds.height * scale}px`,
    backgroundPosition: `${-bounds.x0 * scale}px ${-bounds.y0 * scale}px`
  }} />
}

function Scene({ measured }: { measured: Record<string, Bounds> }): JSX.Element {
  const { width, height } = useViewport()
  const cover = Math.max(width / BACKDROP.width, height / BACKDROP.height)
  const floor = height - (BACKDROP.height - BACKDROP.floorY) * cover
  const u = height / DESIGN_HEIGHT
  const trimmed = (b: Bounds): { w: number; h: number } => ({ w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 })
  const platforms = Object.entries(PLATFORMS).flatMap(([ground, p]) => {
    const bounds = measured[p.name]
    if (!bounds) return []
    const scale = p.width * u / trimmed(bounds).w
    const deck = floor - p.deck * u
    const top = deck - p.deckInset * trimmed(bounds).h * scale
    return [{ ground, ...p, bounds, scale, deck, bottom: top + trimmed(bounds).h * scale }]
  })
  const groundY = (on: Ground, top: number | undefined, h: number): number => {
    if (on === 'floor') return floor
    if (on === 'wall') return floor - (top ?? 0) * u + h
    return platforms.find((p) => p.ground === on)?.deck ?? floor
  }
  const place = (p: Placement, i: number): JSX.Element | null => {
    const bounds = measured[p.name]
    if (!bounds) return null
    const scale = (p.height ?? 100) * u / trimmed(bounds).h
    const h = trimmed(bounds).h * scale
    return <Layer key={`${p.name}-${i}`} name={p.name} bounds={bounds} left={p.x * width} bottom={groundY(p.on, p.top, h)} scale={scale} />
  }
  return <main className="antics-scene" style={{ backgroundImage: url('backdrop') ? `url("${url('backdrop')}")` : undefined }}>
    {PROPS.filter((p) => !p.front).map(place)}
    {platforms.map((p) => <Layer key={p.name} name={p.name} bounds={p.bounds} left={p.x * width} bottom={p.bottom} scale={p.scale} />)}
    {PROPS.filter((p) => p.front).map(place)}
    {VIEW === 'scene-glass' && <section className="antics-scene-pane glass-strong">
      <p>The Magos has dispatched three Acolytes to the cogitators. The Servitor is carrying crates again.</p>
      <p className="antics-scene-muted">Muted text: tool output, timestamps and hints sit at the quietest contrast the pane keeps.</p>
      <p>Reviewing DM-1079: the scene layers, the joke signs and the pane tint over them.</p>
      <p className="antics-scene-muted">12:04 · Inquisitor · inspecting the cogitator bank</p>
    </section>}
  </main>
}

async function main(): Promise<void> {
  if (VIEW !== 'scene' && VIEW !== 'scene-glass') window.__errors.push(`Unknown state "${STATE}"`)
  const names = Object.keys(layers).map((key) => key.slice(FOLDER.length, -'.png'.length))
  const results = await Promise.all(names.map(async (name) => [name, await measure(url(name)!)] as const))
  const measured = Object.fromEntries(results.filter((entry): entry is readonly [string, Bounds] => entry[1] !== null))
  for (const p of PROPS) if (!(p.name in measured)) window.__errors.push(`Layer "${p.name}" is missing`)
  if (!url('backdrop')) window.__errors.push('Layer "backdrop" is missing')
  createRoot(document.getElementById('root')!).render(<Scene measured={measured} />)
  await new Promise((done) => setTimeout(done, 400))
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = 'observations'
  script.textContent = JSON.stringify({
    state: STATE,
    layers: document.querySelectorAll('.antics-scene-layer').length,
    panes: document.querySelectorAll('.antics-scene-pane').length,
    images: { total: names.length, failed: results.filter(([, bounds]) => bounds === null).map(([name]) => url(name)) },
    errors: [...window.__errors]
  })
  script.dataset.ready = '1'
  document.body.append(script)
}

void main()
