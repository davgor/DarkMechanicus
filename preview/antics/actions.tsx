import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/agentRoles/agentRoles.css'
import { AgentRoleCardView } from '../../src/renderer/src/agentRoles/AgentRoleCard'
import { ArtisArt } from '../../src/renderer/src/agentRoles/ArtisArt'
import '../mascot/preview.css'
import './antics.css'
import mascotAtlas from '../../src/renderer/src/assets/mascot/atlas.json'
import { clipFacing, spritePlacement, spriteStyle, type SpriteClip, type SpriteSheet } from '../../src/renderer/src/mascot/sprite'

/**
 * Every Antics atlas for the art tickets (docs/antics/art-bible.md): each persona folder under
 * `assets/antics/<role>/` and the mascot folder as the Acolyte, animated through the sprite placement the app uses on
 * light, dark and backdrop tiles, plus a static six-frame grid per atlas. A role with no folder yet shows the mascot as
 * its stand-in, and an action the stand-in cannot show stays an empty "not drawn yet" tile.
 *
 *   ?role=<role>     only that role's atlases
 *   ?actions=a,b     only those actions of each shown role, in that order (e.g. `idle,type,wave` side by side)
 *   ?state=masters   the identity masters beside the mascot master, at full size and at 64 px
 *   ?state=actions   (default) the atlases; `-1024` / `-1440` suffixes are the capture script's sizes
 *
 * Once every image has decoded the page writes `#observations` (data-ready) for `scripts/capture-agent-chat.mjs`.
 */
declare global {
  interface Window { __errors: string[] }
}

interface Clip extends SpriteClip {
  image: string
  facing: string
  frames: Array<SpriteClip['frames'][number] & { name: string }>
}
interface Atlas { cell: { width: number; height: number }; actions: Record<string, Clip> }

/** The action table's rows, in the art bible's order; the checker holds the same table. */
const ROLE_ROWS: Array<[string, string[]]> = [
  ['magos', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'herd']],
  ['lexmechanic', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'herd']],
  ['artis', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'herd']],
  ['acolyte', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'drill', 'type', 'salute', 'wave']],
  ['inquisitor', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'type', 'inspect', 'wave']],
  ['servitor', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'type', 'carry', 'wave']],
  ['techmarine', ['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'repair', 'herd', 'salute']]
]

const MASCOT_FOLDER = '/src/renderer/src/assets/mascot'
const personaAtlases = import.meta.glob<Atlas>('/src/renderer/src/assets/antics/*/atlas.json', { eager: true, import: 'default' })
const sheetImages = import.meta.glob<string>('/src/renderer/src/assets/{mascot,magos,antics}/**/*.png', { eager: true, import: 'default' })
const masterImages = import.meta.glob<string>(['/build/antics/*-master.png', '/build/mechanicus-cute-master.png'],
  { eager: true, import: 'default' })

interface Folder { role: string; folder: string; atlas: Atlas; standIn: boolean }

const folders: Folder[] = ROLE_ROWS.map(([role]) => {
  if (role === 'acolyte') return { role, folder: MASCOT_FOLDER, atlas: mascotAtlas as Atlas, standIn: false }
  const key = `/src/renderer/src/assets/antics/${role}/atlas.json`
  const atlas = personaAtlases[key]
  return atlas ? { role, folder: key.slice(0, -'/atlas.json'.length), atlas, standIn: false }
    : { role, folder: MASCOT_FOLDER, atlas: mascotAtlas as Atlas, standIn: true }
})

/** The sheet URL of a clip: its `image` is relative to its folder (a reused Cults atlas may sit in a sibling folder). */
function sheetUrl(folder: string, image: string): string | undefined {
  return sheetImages[new URL(image, `http://preview${folder}/`).pathname]
}

const params = new URLSearchParams(window.location.search)
const STATE = params.get('state') ?? 'actions'
const VIEW = STATE.replace(/-(1024|1440)$/, '')
const ROLE = params.get('role')
const ACTION_FILTER = params.get('actions')?.split(',').filter(Boolean) ?? null

function useClock(): number {
  const [time, setTime] = useState(0)
  useEffect(() => {
    let id = 0
    let last = 0
    const tick = (now: number): void => {
      setTime((value) => value + (last === 0 ? 0 : Math.min(50, now - last)))
      last = now
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [])
  return time
}

const TILE = 140
const CELL_SIZE = 110

function Animated({ clip, cell, url, time, tone }: { clip: Clip; cell: Atlas['cell']; url: string; time: number; tone: string }): JSX.Element {
  const cycle = clip.frames.length * 1000 / clip.fps + (clip.loop ? 0 : 600)
  const elapsed = clip.loop ? time : time % cycle
  const sheet: SpriteSheet<'clip'> = {
    atlas: { cell, actions: { clip } }, images: { clip: url }, cellSize: CELL_SIZE,
    // The clip's own `facing` decides mirroring (sprite.ts `clipFacing`): centre-facing art is never mirrored.
    facing: 'right'
  }
  const pose = spritePlacement({ action: 'clip', elapsed, progress: (time % cycle) / cycle, facing: 'right',
    x: TILE / 2, y: TILE - 14 }, sheet)
  return <div className={`antics-tile antics-tile-${tone}`} data-frame={pose.index}>
    <div className="antics-sprite" style={spriteStyle(pose)} />
  </div>
}

/**
 * The whole sheet with each cell's outline, frame name and foot-anchor line, so every frame can be inspected. A
 * display-size sheet (docs/antics/art-originals.md) is shown at the same size as a full-size one.
 */
function FrameGrid({ clip, cell, url }: { clip: Clip; cell: Atlas['cell']; url: string }): JSX.Element {
  const scale = 128 / (clip.cell ?? cell).width
  return <div className="antics-grid" style={{ width: 384, height: 256, backgroundImage: `url("${url}")` }}>
    {clip.frames.map((frame) => {
      const anchor = frame.footAnchor ?? clip.footAnchor
      return <div key={frame.name} className="antics-cell"
        style={{ left: frame.x * scale, top: frame.y * scale, width: frame.width * scale, height: frame.height * scale }}>
        <span>{frame.name}</span>
        <i style={{ top: anchor.y * scale }} />
      </div>
    })}
  </div>
}

function ActionRow({ folder, action, time }: { folder: Folder; action: string; time: number }): JSX.Element {
  const clip = folder.atlas.actions[action]
  const url = clip && sheetUrl(folder.folder, clip.image)
  if (!clip || !url) {
    return <div className="antics-row antics-missing" data-role={folder.role} data-action={action}>
      <strong>{action}</strong><span>not drawn yet</span>
    </div>
  }
  return <div className="antics-row" data-role={folder.role} data-action={action}>
    <div className="antics-meta">
      <strong>{action}</strong>
      <span>{clip.loop ? 'loop' : 'once'} · {clip.fps} fps · art faces {clipFacing(clip, 'right')}</span>
      <span>{clip.image}</span>
    </div>
    {(['light', 'dark', 'backdrop'] as const).map((tone) => <Animated key={tone} clip={clip} cell={folder.atlas.cell} url={url} time={time} tone={tone} />)}
    <FrameGrid clip={clip} cell={folder.atlas.cell} url={url} />
  </div>
}

function ArtisCardPreview(): JSX.Element {
  return (
    <section className="antics-role-card-preview" aria-labelledby="artis-card-preview-title">
      <h2 id="artis-card-preview-title">Artis role card component preview</h2>
      <p>Component preview only. This is not a live picker and does not launch an Artis chat.</p>
      <div role="radiogroup" aria-label="Artis role card component preview">
        <AgentRoleCardView
          dataRole="artis-preview"
          name="Artis"
          roleLine="Modelling lead"
          facts={['Artis is the modelling-lead persona.', 'Component preview only.', 'No chat is launched here.']}
          illustration={<ArtisArt />}
          checked={false}
          focusable={false}
          disabledReason="This component preview is not a live picker and does not launch an Artis chat."
          motion={false}
          radioRef={() => undefined}
          onClick={() => undefined}
        />
      </div>
    </section>
  )
}

function Actions(): JSX.Element {
  const time = useClock()
  const shown = folders.filter((folder) => ROLE === null || folder.role === ROLE)
  return <main className="preview antics">
    <h1>Antics atlases</h1>
    <p>Each role&apos;s row of the action table (docs/antics/art-bible.md). Tiles: light, dark, backdrop; then the six frames
      with their foot-anchor lines. Filter with <code>?role=</code> and <code>?actions=</code>.</p>
    {ROLE === 'artis' ? <ArtisCardPreview /> : null}
    {shown.map((folder) => {
      const row = ROLE_ROWS.find(([role]) => role === folder.role)![1]
      const actions = ACTION_FILTER === null ? row : ACTION_FILTER.filter((action) => row.includes(action))
      return <section key={folder.role} className="antics-role" aria-label={folder.role}>
        <h2>{folder.role}{folder.standIn ? ' — stand-in: the mascot (no atlas folder yet)' : ` — ${folder.folder}`}</h2>
        {actions.map((action) => <ActionRow key={action} folder={folder} action={action} time={time} />)}
      </section>
    })}
  </main>
}

/** The masters in display order: the Acolyte's (the mascot master), then the five personas'. */
const MASTERS: Array<[string, string]> = [
  ['acolyte (mascot)', '/build/mechanicus-cute-master.png'],
  ['magos', 'canonical Cults atlas'],
  ['lexmechanic', '/build/antics/lexmechanic-master.png'],
  ['inquisitor', '/build/antics/inquisitor-master.png'],
  ['servitor', '/build/antics/servitor-master.png'],
  ['techmarine', '/build/antics/techmarine-master.png']
]

/** The Magos master is the canonical Cults `magos/idle.png`; its first frame stands for it. */
function MagosMaster({ size }: { size: number }): JSX.Element {
  const scale = size / 512
  const url = sheetImages['/src/renderer/src/assets/magos/idle.png']!
  return <div style={{ width: size, height: size, backgroundImage: `url("${url}")`,
    backgroundSize: `${1536 * scale}px ${1024 * scale}px`, backgroundPosition: '0 0' }} />
}

function Masters(): JSX.Element {
  return <main className="preview antics">
    <h1>Antics identity masters</h1>
    <p>The persona masters beside the mascot master, at 180 px and at the 64 px they must read apart at.</p>
    {(['dark', 'light'] as const).map((tone) => <section key={tone} className={`antics-masters antics-tile-${tone}`}>
      {MASTERS.map(([role, path]) => <figure key={role}>
        {role === 'magos' ? <MagosMaster size={180} /> : <img src={masterImages[path]} alt={role} width={180} height={180} />}
        {role === 'magos' ? <MagosMaster size={64} /> : <img src={masterImages[path]} alt="" width={64} height={64} />}
        <figcaption>{role}</figcaption>
      </figure>)}
    </section>)}
  </main>
}

/** Every image URL the page shows, decoded before the observations are written. */
function usedImages(): string[] {
  if (VIEW === 'masters') {
    return [...MASTERS.filter(([role]) => role !== 'magos').map(([, path]) => masterImages[path]!),
      sheetImages['/src/renderer/src/assets/magos/idle.png']!]
  }
  return folders.filter((folder) => ROLE === null || folder.role === ROLE).flatMap((folder) =>
    Object.values(folder.atlas.actions).map((clip) => sheetUrl(folder.folder, clip.image) ?? `missing:${clip.image}`))
}

async function decode(url: string): Promise<boolean> {
  const image = new Image()
  image.src = url
  return image.decode().then(() => true, () => false)
}

async function main(): Promise<void> {
  if (VIEW !== 'actions' && VIEW !== 'masters') window.__errors.push(`Unknown state "${STATE}"`)
  if (ROLE !== null && !ROLE_ROWS.some(([role]) => role === ROLE)) window.__errors.push(`Unknown role "${ROLE}"`)
  for (const action of ACTION_FILTER ?? []) {
    if (!ROLE_ROWS.some(([, row]) => row.includes(action))) window.__errors.push(`Unknown action "${action}"`)
  }
  createRoot(document.getElementById('root')!).render(VIEW === 'masters' ? <Masters /> : <Actions />)
  const urls = [...new Set(usedImages())]
  const loaded = await Promise.all(urls.map(decode))
  await new Promise((done) => setTimeout(done, 400))
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = 'observations'
  script.textContent = JSON.stringify({
    state: STATE,
    roles: folders.filter((f) => ROLE === null || f.role === ROLE).map((f) => ({ role: f.role, standIn: f.standIn })),
    rows: document.querySelectorAll('.antics-row:not(.antics-missing)').length,
    missingRows: document.querySelectorAll('.antics-missing').length,
    masters: document.querySelectorAll('.antics-masters figure').length,
    images: { total: urls.length, failed: urls.filter((_, i) => !loaded[i]) },
    errors: [...window.__errors]
  })
  script.dataset.ready = '1'
  document.body.append(script)
}

void main()
