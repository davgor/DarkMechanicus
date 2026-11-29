import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/styles.css'
import './antics.css'
import { layoutScene, loadSceneMap, STATION_GAP, type SceneLayout } from '../../src/renderer/src/antics/sceneMap'
import sceneJson from '../../src/renderer/src/assets/antics/scene/scene.json'

/**
 * The Antics scene (DM-1079 art, `src/renderer/src/assets/antics/scene/`) laid out by the scene map (DM-1082,
 * `scene.json` through `antics/sceneMap.ts`), for inspection.
 *
 *   ?state=scene                the layers alone, the whole window as the stage
 *   ?state=scene-glass          the same, under a transcript-sized pane of `.glass-strong` tinted `--glass-bg-pane-antics`,
 *                               to judge the scene and the signs through the real glass
 *   ?state=scene-overlay        the layers with the map's debug overlay: each prop's trimmed box, the engine's walk
 *                               surfaces, ladders, stations (with the 80 px spacing band), the door and the herd spot
 *   ?state=scene-overlay-stage  the same on the real stage: right of the app's 272 px sidebar
 *   `-1024` / `-1440` suffixes are the capture script's sizes.
 *
 * Once every layer has decoded the page writes `#observations` (data-ready) for `scripts/capture-agent-chat.mjs`.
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
const VIEWS = ['scene', 'scene-glass', 'scene-overlay', 'scene-overlay-stage']
/** The app's sidebar column (`styles.css` `.app` grid): the scene's stage is the window right of it. */
const SIDEBAR = 272
const SIDEBAR_WIDTH = VIEW === 'scene-overlay-stage' ? SIDEBAR : 0
const MAP = loadSceneMap(sceneJson)

function useStage(): { width: number; height: number } {
  const read = (): { width: number; height: number } => ({ width: window.innerWidth - SIDEBAR_WIDTH, height: window.innerHeight })
  const [size, setSize] = useState(read)
  useEffect(() => {
    const onResize = (): void => setSize(read())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

const px = (n: number): string => n.toFixed(1)

/** The map's debug overlay: prop boxes, walk surfaces, ladders, stations with their spacing band, doors and the herd spot. */
function Overlay({ layout }: { layout: SceneLayout }): JSX.Element {
  const { scene } = layout
  const surface = (id: string): { y: number } => scene.surfaces.find((item) => item.id === id)!
  return <svg className="antics-scene-overlay" width={layout.width} height={layout.height}>
    {layout.props.map((prop) => <rect key={prop.id} className="antics-overlay-box" x={prop.box.x} y={prop.box.y}
      width={prop.box.width} height={prop.box.height} />)}
    {scene.surfaces.map((item) => <g key={item.id} className="antics-overlay-surface">
      <line x1={item.x} x2={item.x + item.width} y1={item.y} y2={item.y} />
      <text x={item.x + 6} y={item.y + 14}>{`${item.id} y=${px(item.y)} ${px(item.x)}–${px(item.x + item.width)}`}</text>
    </g>)}
    {scene.ladders.map((item) => <g key={item.id} className="antics-overlay-ladder">
      <line x1={item.x} x2={item.x} y1={item.top} y2={item.bottom} />
      <text x={item.x + 6} y={(item.top + item.bottom) / 2}>{item.id}</text>
    </g>)}
    {scene.stations.map((item, i) => {
      const y = surface(item.surfaceId).y
      // Neighbouring labels alternate between two rows so they never overprint.
      return <g key={item.id} className="antics-overlay-station">
        <rect className="antics-overlay-gap" x={item.x - STATION_GAP} y={y - 6} width={STATION_GAP * 2} height={12} />
        <circle cx={item.x} cy={y} r={6} />
        <text x={item.x} y={y - 12 - (i % 2) * 14}>{`${item.id}: ${item.allows.join(' ')}`}</text>
      </g>
    })}
    {scene.doors.map((item) => <g key={item.id} className="antics-overlay-door">
      <circle cx={item.x} cy={surface(item.surfaceId).y} r={9} />
      <text x={item.x} y={surface(item.surfaceId).y + 26}>{`door ${item.id}`}</text>
    </g>)}
    <g className="antics-overlay-herd">
      <circle cx={scene.herdSpot.x} cy={surface(scene.herdSpot.surfaceId).y} r={7} />
      <text x={scene.herdSpot.x} y={surface(scene.herdSpot.surfaceId).y + 26}>herd</text>
    </g>
    <text className="antics-overlay-legend" x={10} y={layout.height - 10}>
      {`stage ${layout.width}x${layout.height} · unit ${layout.unit.toFixed(3)} px · dropped: ${layout.dropped.join(', ') || 'none'}`}
    </text>
  </svg>
}

function Scene(): JSX.Element {
  const stage = useStage()
  const layout = layoutScene(MAP, stage)
  return <>
    {SIDEBAR_WIDTH > 0 && <aside className="antics-scene-sidebar" style={{ width: SIDEBAR_WIDTH }} />}
    <main className="antics-scene" data-stations={layout.scene.stations.length} data-surfaces={layout.scene.surfaces.length}
      style={{ left: SIDEBAR_WIDTH, backgroundImage: url('backdrop') ? `url("${url('backdrop')}")` : undefined }}>
      {layout.props.map((prop) => <div key={prop.id} className="antics-scene-layer" data-layer={prop.image} style={{
        left: prop.box.x, top: prop.box.y, width: prop.box.width, height: prop.box.height, backgroundImage: `url("${url(prop.image)}")`,
        backgroundSize: `${prop.imageRect.width}px ${prop.imageRect.height}px`,
        backgroundPosition: `${prop.imageRect.x - prop.box.x}px ${prop.imageRect.y - prop.box.y}px`
      }} />)}
      {VIEW.startsWith('scene-overlay') && <Overlay layout={layout} />}
      {VIEW === 'scene-glass' && <section className="antics-scene-pane glass-strong">
        <p>The Magos has dispatched three Acolytes to the cogitators. The Servitor is carrying crates again.</p>
        <p className="antics-scene-muted">Muted text: tool output, timestamps and hints sit at the quietest contrast the pane keeps.</p>
        <p>Reviewing DM-1079: the scene layers, the joke signs and the pane tint over them.</p>
        <p className="antics-scene-muted">12:04 · Inquisitor · inspecting the cogitator bank</p>
      </section>}
    </main>
  </>
}

/** Resolves once an image has decoded; false when it fails. */
async function decodes(src: string): Promise<boolean> {
  const image = new Image()
  image.src = src
  try {
    await image.decode()
    return true
  } catch {
    return false
  }
}

async function main(): Promise<void> {
  if (!VIEWS.includes(VIEW)) window.__errors.push(`Unknown state "${STATE}"`)
  const names = Object.keys(layers).map((key) => key.slice(FOLDER.length, -'.png'.length))
  const results = await Promise.all(names.map(async (name) => [name, await decodes(url(name)!)] as const))
  if (!url('backdrop')) window.__errors.push('Layer "backdrop" is missing')
  createRoot(document.getElementById('root')!).render(<Scene />)
  await new Promise((done) => setTimeout(done, 400))
  const main = document.querySelector<HTMLElement>('.antics-scene')
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = 'observations'
  script.textContent = JSON.stringify({
    state: STATE,
    layers: document.querySelectorAll('.antics-scene-layer').length,
    panes: document.querySelectorAll('.antics-scene-pane').length,
    overlays: document.querySelectorAll('.antics-scene-overlay').length,
    stations: Number(main?.dataset.stations ?? 0),
    surfaces: Number(main?.dataset.surfaces ?? 0),
    images: { total: names.length, failed: results.filter(([, ok]) => !ok).map(([name]) => url(name)) },
    errors: [...window.__errors]
  })
  script.dataset.ready = '1'
  document.body.append(script)
}

void main()
