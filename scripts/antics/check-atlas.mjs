/**
 * Checks Antics art against the contract in docs/antics/art-bible.md. Development-time only; the app never runs it.
 *
 *   node scripts/antics/check-atlas.mjs <dir> [--role <role>]     every atlas named by <dir>/atlas.json
 *   node scripts/antics/check-atlas.mjs <dir> --scene [--max-luminance]   every PNG in a scene folder (no atlas.json);
 *                                                                          `--max-luminance` alone implies `--scene`
 *
 * Atlas mode: the mascot's atlas.json schema; each sheet a 1536x1024 8-bit RGBA PNG with a C2PA manifest (`caBX`,
 * which ImageGen writes and no hand edit keeps); every cell's corners at alpha <= 2; each frame's alpha > 16 bounds at
 * least 4 px inside its 512 px cell; each frame's foot anchor within 2 px of the frame's lowest alpha > 128 row (the
 * mascot's drill sheet is the one recorded exemption); and, with `--role`, every action that role's row of the action
 * table requires.
 *
 * Scene mode: every PNG carries C2PA; a `backdrop*.png` may be opaque, every other PNG (a prop) needs transparent
 * corners; and no visible pixel may be brighter than the limit derived from `--glass-bg-pane-antics` (the Antics pane
 * tint) in src/renderer/src/styles.css. `--max-luminance` also prints each file's brightest pixel.
 *
 * Exits 0 when every check passes and 1 with one line per failure. PNGs are decoded with node:zlib.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng } from '../mascotFrames.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const STYLES = join(ROOT, 'src', 'renderer', 'src', 'styles.css')

const SHEET = { width: 1536, height: 1024 }
const CELL = 512
const COLUMNS = 3
const FRAMES = 6
/** Corner pixels may keep ImageGen's faint haze up to this alpha. */
const MAX_CORNER_ALPHA = 2
/** Alpha above which a pixel counts for a frame's bounds, and the transparent margin those bounds keep. */
const BOUNDS_ALPHA = 16
const MIN_MARGIN = 4
/** Alpha above which a pixel counts as the solid foot, and how far the anchor may sit from it. */
const FOOT_ALPHA = 128
const ANCHOR_TOLERANCE = 2

const MOTIONS = ['idle', 'walk', 'run', 'jump', 'climb', 'stumble']

/** The action table (docs/antics/art-bible.md): the atlases each role's folder must hold. Names are DM-1080's. */
export const ROLE_ACTIONS = {
  magos: [...MOTIONS, 'herd'],
  lexmechanic: [...MOTIONS, 'herd'],
  acolyte: [...MOTIONS, 'drill', 'type', 'salute', 'wave'],
  inquisitor: [...MOTIONS, 'type', 'inspect', 'wave'],
  servitor: [...MOTIONS, 'type', 'carry', 'wave'],
  techmarine: [...MOTIONS, 'repair', 'herd', 'salute']
}

/**
 * The one exemption from the 2 px anchor rule, by sha256 of the sheet: the mascot's `drill.png` (DM-487), whose
 * anchors sit 3-5 px below its lowest alpha > 128 row (on the drill's faint contact edge). It is held to the 5 px it
 * measures, so a changed drill sheet loses the exemption. docs/antics/art-bible.md records it.
 */
const ANCHOR_EXEMPTIONS = new Map([['08797cc0f5cc7085327e23343103c4be26c4212cc2d6d77acf5f8a9b00fdff16', 5]])

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isPoint = (p) => isObject(p) && Number.isFinite(p.x) && Number.isFinite(p.y)
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** IHDR facts and whether a C2PA manifest (`caBX` chunk) is present. */
export function pngInfo(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let c2pa = false
  for (let pos = 8; pos + 8 <= buf.length;) {
    const type = buf.toString('latin1', pos + 4, pos + 8)
    if (type === 'caBX') c2pa = true
    if (type === 'IEND') break
    pos += 12 + buf.readUInt32BE(pos)
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colorType: buf[25], c2pa }
}

/** The top-level rules of an atlas.json (the mascot's: src/renderer/src/assets/mascot/atlas.json), as [holds, error]. */
const ATLAS_RULES = [
  [(a) => a.schemaVersion === 1, 'atlas.json: schemaVersion must be 1'],
  [(a) => isObject(a.cell) && a.cell.width === CELL && a.cell.height === CELL, `atlas.json: cell must be ${CELL}x${CELL}`],
  [(a) => typeof a.frameOrder === 'string' && a.frameOrder.startsWith('row-major'), 'atlas.json: frameOrder must be row-major'],
  [(a) => isObject(a.actions) && Object.keys(a.actions).length > 0, 'atlas.json: actions must name at least one action']
]

/** The rules of one action, as [holds, error]. */
const CLIP_RULES = [
  [(c) => typeof c.image === 'string' && c.image.endsWith('.png'), 'image must name a .png'],
  [(c) => c.fps > 0, 'fps must be positive'],
  [(c) => typeof c.loop === 'boolean', 'loop must be a boolean'],
  [(c) => c.playback === (c.loop ? 'loop' : 'once'), 'playback must be "loop" for a loop, else "once"'],
  [(c) => typeof c.facing === 'string' && c.facing !== '', 'facing must be a string'],
  [(c) => c.renderScale === undefined || c.renderScale > 0, 'renderScale must be positive'],
  [(c) => isPoint(c.footAnchor), 'footAnchor must be {x, y}']
]

const broken = (rules, value) => rules.filter(([holds]) => !holds(value)).map(([, error]) => error)

function frameSchemaErrors(name, frame, i) {
  const at = `${name} frame ${i + 1}:`
  if (!isObject(frame)) return [`${at} not an object`]
  const want = { x: (i % COLUMNS) * CELL, y: Math.floor(i / COLUMNS) * CELL, width: CELL, height: CELL }
  const errors = Object.entries(want).filter(([key, value]) => frame[key] !== value)
    .map(([key, value]) => `${at} ${key} must be ${value} (row-major ${CELL} px cells)`)
  if (typeof frame.name !== 'string' || frame.name === '') errors.unshift(`${at} name must be a string`)
  if (frame.footAnchor !== undefined && !isPoint(frame.footAnchor)) errors.push(`${at} footAnchor must be {x, y}`)
  return errors
}

function clipSchemaErrors(name, clip) {
  if (!isObject(clip)) return [`${name}: not an object`]
  const errors = broken(CLIP_RULES, clip).map((error) => `${name}: ${error}`)
  if (!Array.isArray(clip.frames) || clip.frames.length !== FRAMES) return [...errors, `${name}: frames must list ${FRAMES} frames`]
  return [...errors, ...clip.frames.flatMap((frame, i) => frameSchemaErrors(name, frame, i))]
}

function schemaErrors(atlas) {
  if (!isObject(atlas)) return ['atlas.json is not an object']
  const errors = broken(ATLAS_RULES, atlas)
  if (!isObject(atlas.actions)) return errors
  return [...errors, ...Object.entries(atlas.actions).flatMap(([name, clip]) => clipSchemaErrors(name, clip))]
}

/** Alpha > `threshold` bounds of one cell, in cell coordinates, or null when the cell is empty. */
function cellBounds(img, cx, cy, threshold) {
  let x0 = CELL, y0 = CELL, x1 = -1, y1 = -1
  for (let y = 0; y < CELL; y++) {
    const row = (cy + y) * img.width
    for (let x = 0; x < CELL; x++) {
      if (img.data[(row + cx + x) * 4 + 3] <= threshold) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 }
}

/** Header errors of one sheet; `img` is the decoded sheet when its frames can be measured (right size, 8-bit RGBA). */
function sheetErrors(file, label) {
  if (!existsSync(file)) return { errors: [`${label}: ${basename(file)} is missing`], img: null, buf: null }
  const buf = readFileSync(file)
  let info
  try {
    info = pngInfo(buf)
  } catch {
    return { errors: [`${label}: ${basename(file)} is not a PNG`], img: null, buf }
  }
  const errors = []
  const sized = info.width === SHEET.width && info.height === SHEET.height
  const rgba = info.colorType === 6 && info.bitDepth === 8
  if (!sized) errors.push(`${label}: canvas is ${info.width}x${info.height}, not ${SHEET.width}x${SHEET.height}`)
  if (!rgba) errors.push(`${label}: not an 8-bit RGBA PNG`)
  if (!info.c2pa) errors.push(`${label}: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted`)
  return { errors, img: sized && rgba ? decodePng(buf) : null, buf }
}

function frameErrors(img, name, clip, anchorTolerance) {
  const errors = []
  clip.frames.forEach((frame, i) => {
    const at = `${name} frame ${i + 1} (${frame.name})`
    const alpha = (x, y) => img.data[((frame.y + y) * img.width + frame.x + x) * 4 + 3]
    const corners = [alpha(0, 0), alpha(CELL - 1, 0), alpha(0, CELL - 1), alpha(CELL - 1, CELL - 1)]
    if (Math.max(...corners) > MAX_CORNER_ALPHA) {
      errors.push(`${at}: corner alpha ${Math.max(...corners)} > ${MAX_CORNER_ALPHA} (background not transparent)`)
    }
    const bounds = cellBounds(img, frame.x, frame.y, BOUNDS_ALPHA)
    if (bounds === null) return errors.push(`${at}: empty cell`)
    const margins = { left: bounds.x0, top: bounds.y0, right: CELL - 1 - bounds.x1, bottom: CELL - 1 - bounds.y1 }
    for (const [side, margin] of Object.entries(margins)) {
      if (margin < MIN_MARGIN) errors.push(`${at}: clipped at the ${side} (margin ${margin} px < ${MIN_MARGIN})`)
    }
    const anchor = frame.footAnchor ?? clip.footAnchor
    const foot = cellBounds(img, frame.x, frame.y, FOOT_ALPHA)
    if (foot === null) return errors.push(`${at}: no pixel above alpha ${FOOT_ALPHA} to stand on`)
    if (Math.abs(anchor.y - foot.y1) > anchorTolerance) {
      errors.push(`${at}: footAnchor y ${anchor.y} is ${anchor.y - foot.y1} px from the lowest solid row ${foot.y1}`)
    }
    if (anchor.x < 0 || anchor.x >= CELL) errors.push(`${at}: footAnchor x ${anchor.x} is outside the cell`)
  })
  return errors
}

function readAtlas(dir) {
  const file = join(dir, 'atlas.json')
  if (!existsSync(file)) return { error: `${dir}: no atlas.json` }
  try {
    return { atlas: JSON.parse(readFileSync(file, 'utf8')) }
  } catch (error) {
    return { error: `atlas.json: ${error.message}` }
  }
}

function roleErrors(role, actions) {
  const required = ROLE_ACTIONS[role]
  if (!required) return [`unknown role "${role}" (one of ${Object.keys(ROLE_ACTIONS).join(', ')})`]
  return required.filter((action) => !actions.includes(action)).map((action) => `${role}: missing action "${action}"`)
}

/**
 * Checks the atlas folder `dir`. With `role`, also requires the role's actions. Returns `{ errors, actions }`.
 */
export function checkAtlasDir(dir, { role } = {}) {
  const { atlas, error } = readAtlas(dir)
  if (error) return { errors: [error], actions: [] }
  const actions = isObject(atlas?.actions) ? Object.keys(atlas.actions) : []
  const errors = [...schemaErrors(atlas), ...(role === undefined ? [] : roleErrors(role, actions))]
  if (errors.length > 0) return { errors, actions }
  for (const [name, clip] of Object.entries(atlas.actions)) {
    const sheet = sheetErrors(resolve(dir, clip.image), name)
    errors.push(...sheet.errors)
    if (sheet.img !== null) {
      errors.push(...frameErrors(sheet.img, name, clip, ANCHOR_EXEMPTIONS.get(sha256(sheet.buf)) ?? ANCHOR_TOLERANCE))
    }
  }
  return { errors, actions }
}

const linear = (c) => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
/** WCAG relative luminance of an sRGB colour (0-255 channels). */
export const relativeLuminance = ({ r, g, b }) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

function cssColor(css, token) {
  const match = css.match(new RegExp(`(?<![\\w-])${token}:\\s*([^;]+);`))
  if (!match) throw new Error(`styles.css has no ${token}`)
  const value = match[1].trim()
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 }
  }
  const rgba = value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/)
  if (!rgba) throw new Error(`${token} is not a hex or rgba() colour: ${value}`)
  return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: rgba[4] === undefined ? 1 : +rgba[4] }
}

/** The transcript pane's tint while Antics is on (DM-1079); the scene's luminance limit is derived from it. */
const PANE_TOKEN = '--glass-bg-pane-antics'

/**
 * The glass-pane limit: a scene pixel seen through `--glass-bg-pane-antics` (source-over in sRGB, as browsers blend)
 * must keep `--muted` text at 4.5:1, so the composite's luminance may be at most (L(--muted) + 0.05) / 4.5 - 0.05.
 * `--bg` is the pane's own tint colour and the fallback ground; a pane whose tint is not --bg is refused.
 */
export function paneLimit(css = readFileSync(STYLES, 'utf8')) {
  const pane = cssColor(css, PANE_TOKEN)
  const bg = cssColor(css, '--bg')
  const muted = cssColor(css, '--muted')
  if (pane.r !== bg.r || pane.g !== bg.g || pane.b !== bg.b) throw new Error(`${PANE_TOKEN} is no longer a --bg tint`)
  const maxComposite = (relativeLuminance(muted) + 0.05) / 4.5 - 0.05
  const composite = (p) => ({
    r: pane.r * pane.a + p.r * (1 - pane.a),
    g: pane.g * pane.a + p.g * (1 - pane.a),
    b: pane.b * pane.a + p.b * (1 - pane.a)
  })
  return { pane, maxComposite, compositeLuminance: (p) => relativeLuminance(composite(p)) }
}

/** The visible pixel of most composite luminance, and how many visible pixels break the limit. */
function brightness(img, limit) {
  let best = { luminance: -1, composite: -1, x: 0, y: 0 }
  let over = 0
  for (let i = 0; i < img.width * img.height; i++) {
    if (img.data[i * 4 + 3] <= BOUNDS_ALPHA) continue
    const p = { r: img.data[i * 4], g: img.data[i * 4 + 1], b: img.data[i * 4 + 2] }
    const composite = limit.compositeLuminance(p)
    if (composite > limit.maxComposite) over++
    if (composite > best.composite) best = { luminance: relativeLuminance(p), composite, x: i % img.width, y: Math.floor(i / img.width) }
  }
  return { best, over }
}

function cornerAlpha(img) {
  const alpha = (x, y) => img.data[(y * img.width + x) * 4 + 3]
  const [w, h] = [img.width - 1, img.height - 1]
  return Math.max(alpha(0, 0), alpha(w, 0), alpha(0, h), alpha(w, h))
}

/** One scene PNG: `{ errors, brightest }`; a `backdrop*.png` may be opaque, any other PNG is a prop. */
function checkSceneFile(dir, file, limit) {
  const buf = readFileSync(join(dir, file))
  const info = pngInfo(buf)
  const errors = info.c2pa ? [] : [`${file}: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted`]
  if (info.bitDepth !== 8 || (info.colorType !== 6 && info.colorType !== 2)) {
    return { errors: [...errors, `${file}: not an 8-bit RGB or RGBA PNG`], brightest: null }
  }
  const img = decodePng(buf)
  const corner = cornerAlpha(img)
  if (!file.toLowerCase().startsWith('backdrop') && corner > MAX_CORNER_ALPHA) {
    errors.push(`${file}: a prop needs true alpha (corner alpha ${corner} > ${MAX_CORNER_ALPHA})`)
  }
  const { best, over } = brightness(img, limit)
  if (over > 0) {
    errors.push(`${file}: ${over} px too bright under the glass pane (brightest at ${best.x},${best.y}: composite ` +
      `luminance ${best.composite.toFixed(4)} > ${limit.maxComposite.toFixed(4)})`)
  }
  return { errors, brightest: { file, ...best } }
}

/** Checks a scene folder. Returns `{ errors, brightest }`, `brightest` per file: the visible pixel of most luminance. */
export function checkSceneDir(dir, limit = paneLimit()) {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')).sort()
  const results = files.map((file) => checkSceneFile(dir, file, limit))
  return {
    errors: [...(files.length === 0 ? [`${dir}: no PNG`] : []), ...results.flatMap((result) => result.errors)],
    brightest: results.flatMap((result) => result.brightest ?? [])
  }
}

function parseArgs(argv) {
  const opts = { dir: null, role: undefined, scene: false, maxLuminance: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--role') opts.role = argv[++i]
    else if (arg === '--scene') opts.scene = true
    else if (arg === '--max-luminance') opts.maxLuminance = opts.scene = true
    else if (!arg.startsWith('--') && opts.dir === null) opts.dir = arg
    else throw new Error(`unknown argument ${arg}`)
  }
  if (opts.dir === null) {
    throw new Error('usage: check-atlas.mjs <dir> [--role <role>] | <dir> --scene [--max-luminance]')
  }
  if (opts.scene && opts.role !== undefined) throw new Error('--role does not apply to --scene or --max-luminance')
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.scene) {
    const limit = paneLimit()
    const { errors, brightest } = checkSceneDir(opts.dir, limit)
    if (opts.maxLuminance) {
      console.log(`limit: composite luminance under ${PANE_TOKEN} <= ${limit.maxComposite.toFixed(4)}`)
      for (const b of brightest) {
        console.log(`${b.file}: brightest ${b.x},${b.y} luminance ${b.luminance.toFixed(4)}, composite ${b.composite.toFixed(4)}`)
      }
    }
    return report(opts.dir, errors)
  }
  const { errors, actions } = checkAtlasDir(opts.dir, { role: opts.role })
  if (errors.length === 0) console.log(`${actions.length} atlases: ${actions.join(', ')}`)
  report(opts.dir, errors)
}

function report(dir, errors) {
  for (const error of errors) console.error(`FAIL ${error}`)
  console.log(errors.length === 0 ? `PASS ${dir}` : `FAIL ${dir}: ${errors.length} problem(s)`)
  process.exitCode = errors.length === 0 ? 0 : 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
