/**
 * The Antics art as the renderer draws it: every role's atlas set as a `sprite.ts` sheet, and the scene layers by name.
 *
 * An `atlas.json` names each sheet by a path relative to its own folder (`walk.png`, or `../../magos/idle.png` for the
 * Magos clips that reuse the Cults sheets). Vite bundles none of those strings, so this module globs every PNG the
 * atlases can name (`assets/mascot`, `assets/magos`, `assets/antics/*`) and resolves each path against its folder to
 * the emitted asset's URL; a path that names no globbed PNG fails at load rather than as a 404 in the packaged app.
 * The Acolyte is the existing mascot folder; every other role is `assets/antics/<role>/`.
 */
import mascotAtlas from '../assets/mascot/atlas.json'
import type { SpriteSheet } from '../mascot/sprite'
import type { AnticsRole } from './engine/types'

type Atlas = SpriteSheet<string>['atlas'] & { actions: Record<string, { image: string }> }

const ASSETS = '../assets/'
const PNG_URLS = import.meta.glob<string>(['../assets/mascot/*.png', '../assets/magos/*.png', '../assets/antics/*/*.png'],
  { eager: true, import: 'default' })
const PERSONA_ATLASES = import.meta.glob<Atlas>('../assets/antics/*/atlas.json', { eager: true, import: 'default' })

/** Each PNG's URL by its path under `assets/`, such as `/antics/magos/walk.png`. */
const ART: ReadonlyMap<string, string> = new Map(Object.entries(PNG_URLS).map(([key, url]) => [`/${key.slice(ASSETS.length)}`, url]))

/** Each role's atlas folder under `assets/`. */
const ROLE_FOLDERS: Readonly<Record<AnticsRole, string>> = {
  acolyte: 'mascot', magos: 'antics/magos', lexmechanic: 'antics/lexmechanic', artis: 'antics/artis',
  inquisitor: 'antics/inquisitor', servitor: 'antics/servitor', techmarine: 'antics/techmarine'
}

/** CSS pixels one 512 px atlas cell spans at a stage unit of 1 px, as the mascot's (docs/antics/art-originals.md). */
const CELL_SIZE = 100

/** The URL of an atlas clip's sheet: `image` resolved against `folder` (a path under `assets/`). */
export function sheetUrl(folder: string, image: string, art: ReadonlyMap<string, string> = ART): string {
  const path = new URL(image, `http://assets/${folder}/`).pathname
  const url = art.get(path)
  if (url === undefined) throw new Error(`Antics atlas ${folder}/atlas.json names ${image}, which resolves to no bundled image (${path})`)
  return url
}

function roleSheet(folder: string, atlas: Atlas): SpriteSheet<string> {
  const images = Object.fromEntries(Object.entries(atlas.actions).map(([action, clip]) => [action, sheetUrl(folder, clip.image)]))
  return { atlas, images, cellSize: CELL_SIZE, facing: 'right' }
}

function atlasOf(folder: string): Atlas {
  if (folder === ROLE_FOLDERS.acolyte) return mascotAtlas as Atlas
  const atlas = PERSONA_ATLASES[`${ASSETS}${folder}/atlas.json`]
  if (atlas === undefined) throw new Error(`No Antics atlas in assets/${folder}/`)
  return atlas
}

/** Every role's sheet, each clip's image resolved to its bundled URL. */
export const ROLE_SHEETS: Readonly<Record<AnticsRole, SpriteSheet<string>>> = Object.fromEntries(
  Object.entries(ROLE_FOLDERS).map(([role, folder]) => [role, roleSheet(folder, atlasOf(folder))])
) as Record<AnticsRole, SpriteSheet<string>>

/**
 * The tallest any dooder stands above its feet at a stage unit of 1 px: the highest foot anchor over every role's
 * clips and frames, in CSS px (multiply by the stage's unit).
 */
export const DOODER_RISE = Math.max(...Object.values(ROLE_SHEETS).flatMap(({ atlas, cellSize }) =>
  Object.values(atlas.actions).flatMap((clip) => {
    const scale = cellSize / (clip.cell ?? atlas.cell).width * clip.renderScale
    return clip.frames.map((frame) => (frame.footAnchor ?? clip.footAnchor).y * scale)
  })))

/** A scene layer's URL by its `scene.json` image name (`backdrop`, `ladder`, ...). */
export function sceneArt(name: string): string | undefined {
  return ART.get(`/antics/scene/${name}.png`)
}
