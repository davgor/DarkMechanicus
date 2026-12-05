/**
 * Checks Antics art against the contract in docs/antics/art-bible.md. Development-time only; the app never runs it.
 *
 *   node scripts/antics/check-atlas.mjs <dir> [--role <role>] [--originals <dir|zip>]   every atlas of <dir>/atlas.json
 *   node scripts/antics/check-atlas.mjs <dir> --scene [--max-luminance] [--originals <dir|zip>]   a scene folder
 *   node scripts/antics/check-atlas.mjs --contrast-set     the blurred-display rule over the whole Antics contrast set
 *
 * Display-size art (DM-1174, docs/antics/art-originals.md): a PNG listed in src/renderer/src/assets/antics/downscale.json
 * is committed at display size by scripts/antics/downscale.mjs, and its ImageGen original is archived on the
 * `antics-art-originals-s6` release. Without `--originals` such a file is checked for its size, its atlas schema, its
 * manifest entry (committed sha256 and factor) and, for a scene layer, its largest display size at 150 % DPI; the run
 * says the originals were not checked. With `--originals` (a folder or ZIP laid out by repository path) each original
 * must exist, carry the C2PA `caBX` chunk ImageGen writes and no edit keeps, match the sha256 of the provenance docs and
 * the manifest, and reproduce the committed file through the recipe; an atlas's original atlas.json divided by the
 * factor must equal the committed one; and the geometric rules below run on the originals.
 *
 * Geometric rules (revision 19's fixed numbers, on a 1536x1024 sheet of 512 px cells): every cell's corners at alpha
 * <= 2; each frame's alpha > 16 bounds at least 4 px inside its cell; each foot anchor within 2 px of the frame's lowest
 * alpha > 128 row (the mascot's drill sheet is the one recorded exemption); with `--role`, the role's row of the action
 * table. A full-size sheet outside the manifest (the mascot's and the Cults atlases) is held to them directly, with C2PA.
 *
 * Scene mode adds: a `backdrop*.png` may be opaque, every other PNG (a prop) needs transparent corners, and the
 * blurred-display contrast rule (scripts/antics/contrast.mjs) under `--glass-bg-pane-antics` must pass for every layer.
 * `--max-luminance` also prints each layer's brightest blurred colour and the lightest pane alpha it allows.
 *
 * Exits 0 when every check passes and 1 with one line per failure. PNGs are decoded with node:zlib.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng } from '../mascotFrames.mjs'
import { blurredDisplay, paneTheme, PANE_TOKEN } from './contrast.mjs'
import { downscaleAtlas, downscalePng, MANIFEST, originalsReader } from './downscale.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const SHEET = { width: 1536, height: 1024 }
const CELL = 512
const COLUMNS = 3
const ROWS = 2
const FRAMES = 6
/** Corner pixels may keep ImageGen's faint haze up to this alpha. */
const MAX_CORNER_ALPHA = 2
/** Alpha above which a pixel counts for a frame's bounds, and the transparent margin those bounds keep. */
const BOUNDS_ALPHA = 16
const MIN_MARGIN = 4
/** Alpha above which a pixel counts as the solid foot, and how far the anchor may sit from it. */
const FOOT_ALPHA = 128
const ANCHOR_TOLERANCE = 2
/** The device scale every display size is checked at (150 % DPI). */
const DEVICE_SCALE = 1.5
/**
 * The fill of an Antics speech bubble in the contrast set: `--antics-bubble`, the `.antics-bubble` fill
 * (src/renderer/src/antics/anticsStage.css).
 */
const BUBBLE_FILL_TOKEN = '--antics-bubble'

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
const isCell = (c) => isObject(c) && c.width === c.height && Number.isInteger(c.width) && c.width > 0 && CELL % c.width === 0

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

/**
 * The display-size context of a check: the repository root (repository paths are relative to it), the downscale
 * manifest's entries by repository path, and the originals reader when `--originals` was given.
 */
function context({ root = ROOT, originals } = {}) {
  const file = join(root, ...MANIFEST.split('/'))
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { files: [], atlases: [], recipe: {} }
  return {
    root, manifest,
    entries: new Map(manifest.files.map((entry) => [entry.path, entry])),
    readOriginal: originals ? originalsReader(originals) : null
  }
}

const repoPath = (ctx, file) => relative(ctx.root, file).split(sep).join('/')

/** The top-level rules of an atlas.json (the mascot's: src/renderer/src/assets/mascot/atlas.json), as [holds, error]. */
const ATLAS_RULES = [
  [(a) => a.schemaVersion === 1, 'atlas.json: schemaVersion must be 1'],
  [(a) => isCell(a.cell), `atlas.json: cell must be square, ${CELL} px or ${CELL} px divided by a whole factor`],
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
  [(c) => isPoint(c.footAnchor), 'footAnchor must be {x, y}'],
  [(c) => c.cell === undefined || isCell(c.cell), `cell must be square, ${CELL} px divided by a whole factor`]
]

const broken = (rules, value) => rules.filter(([holds]) => !holds(value)).map(([, error]) => error)
const clipCell = (atlas, clip) => (isCell(clip.cell) ? clip.cell : atlas.cell).width

function frameSchemaErrors(name, frame, i, cell) {
  const at = `${name} frame ${i + 1}:`
  if (!isObject(frame)) return [`${at} not an object`]
  const want = { x: (i % COLUMNS) * cell, y: Math.floor(i / COLUMNS) * cell, width: cell, height: cell }
  const errors = Object.entries(want).filter(([key, value]) => frame[key] !== value)
    .map(([key, value]) => `${at} ${key} must be ${value} (row-major ${cell} px cells)`)
  if (typeof frame.name !== 'string' || frame.name === '') errors.unshift(`${at} name must be a string`)
  if (frame.footAnchor !== undefined && !isPoint(frame.footAnchor)) errors.push(`${at} footAnchor must be {x, y}`)
  return errors
}

function clipSchemaErrors(atlas, name, clip) {
  if (!isObject(clip)) return [`${name}: not an object`]
  const errors = broken(CLIP_RULES, clip).map((error) => `${name}: ${error}`)
  if (!Array.isArray(clip.frames) || clip.frames.length !== FRAMES) return [...errors, `${name}: frames must list ${FRAMES} frames`]
  if (errors.length > 0) return errors
  const cell = clipCell(atlas, clip)
  return clip.frames.flatMap((frame, i) => frameSchemaErrors(name, frame, i, cell))
}

function schemaErrors(atlas) {
  if (!isObject(atlas)) return ['atlas.json is not an object']
  const errors = broken(ATLAS_RULES, atlas)
  if (!isObject(atlas.actions) || errors.length > 0) return errors
  return Object.entries(atlas.actions).flatMap(([name, clip]) => clipSchemaErrors(atlas, name, clip))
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

const tryInfo = (buf) => {
  try {
    return pngInfo(buf)
  } catch {
    return null
  }
}

/**
 * Header errors of a PNG of the expected `size` (`{ label, file, size, c2pa }`); with `c2pa`, the C2PA chunk is required
 * and `img` is the decoded sheet when it can be measured (right size, 8-bit RGBA).
 */
function headerErrors(buf, { label, file, size, c2pa }) {
  const info = tryInfo(buf)
  if (info === null) return { errors: [`${label}: ${file} is not a PNG`], img: null }
  const sized = info.width === size.width && info.height === size.height
  const rgba = info.colorType === 6 && info.bitDepth === 8
  const errors = [
    [sized, `${label}: canvas is ${info.width}x${info.height}, not ${size.width}x${size.height}`],
    [rgba, `${label}: not an 8-bit RGBA PNG`],
    [!c2pa || info.c2pa, `${label}: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted`]
  ].filter(([holds]) => !holds).map(([, error]) => error)
  return { errors, img: c2pa && sized && rgba ? decodePng(buf) : null }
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
  if (role === undefined) return []
  const required = ROLE_ACTIONS[role]
  if (!required) return [`unknown role "${role}" (one of ${Object.keys(ROLE_ACTIONS).join(', ')})`]
  return required.filter((action) => !actions.includes(action)).map((action) => `${role}: missing action "${action}"`)
}

/** A full-size sheet: 1536x1024 RGBA with C2PA and the geometric rules. */
function fullSheetErrors(buf, label, file, clip) {
  const { errors, img } = headerErrors(buf, { label, file, size: SHEET, c2pa: true })
  if (img === null) return errors
  return [...errors, ...frameErrors(img, label, clip, ANCHOR_EXEMPTIONS.get(sha256(buf)) ?? ANCHOR_TOLERANCE)]
}

/**
 * The checks of a manifest file against its original: present, C2PA, sha256 equal to the manifest's and listed in its
 * provenance doc, and the recipe reproducing the committed bytes. Returns `{ errors, original }`.
 */
function originalErrors(ctx, entry, committed) {
  const original = ctx.readOriginal(entry.path)
  if (!original) return { errors: [`${entry.path}: original missing from the originals archive`], original: null }
  const errors = []
  let info = null
  try {
    info = pngInfo(original)
  } catch {
    return { errors: [`${entry.path}: the original is not a PNG`], original: null }
  }
  if (!info.c2pa) errors.push(`${entry.path}: the original has no C2PA manifest (caBX chunk)`)
  const digest = sha256(original)
  if (digest !== entry.original?.sha256) errors.push(`${entry.path}: the original's sha256 ${digest} is not the manifest's`)
  const doc = join(ctx.root, ...entry.provenance.split('/'))
  if (!existsSync(doc) || !readFileSync(doc, 'utf8').includes(digest)) {
    errors.push(`${entry.path}: the original's sha256 ${digest} is not in its provenance doc ${entry.provenance}`)
  }
  let recipe = null
  try {
    recipe = downscalePng(original, entry.factor)
  } catch (error) {
    errors.push(`${entry.path}: the original cannot be decoded (${error.message})`)
    return { errors, original: null }
  }
  if (sha256(recipe) !== sha256(committed)) {
    errors.push(`${entry.path}: the committed file is not recipe(original) at factor ${entry.factor}`)
  }
  return { errors, original }
}

/** The committed file against its manifest entry: committed sha256 and size. */
function manifestErrors(entry, buf) {
  const digest = sha256(buf)
  return digest === entry.committed?.sha256 ? [] : [`${entry.path}: committed sha256 ${digest} is not the manifest's`]
}

/** The original atlas.json from the archive, divided by the factors, must equal the committed one. */
function originalAtlasErrors(ctx, dir, atlas) {
  const path = repoPath(ctx, join(dir, 'atlas.json'))
  const original = ctx.readOriginal(path)
  if (!original) return { errors: [`${path}: original missing from the originals archive`], atlas: null }
  const parsed = JSON.parse(original.toString('utf8'))
  const factors = (image) => ctx.entries.get(repoPath(ctx, resolve(dir, image)))?.factor
  const derived = downscaleAtlas(parsed, factors)
  const same = JSON.stringify(derived) === JSON.stringify(atlas)
  return { errors: same ? [] : [`${path}: the committed atlas.json is not the original's divided by its factors`], atlas: parsed }
}

/**
 * Checks the atlas folder `dir`. With `role`, also requires the role's actions; with `originals` (a folder or ZIP laid
 * out by repository path), also checks every display-size sheet against its original. `root` is the repository root
 * the manifest and the repository paths belong to. Returns `{ errors, actions, originalsChecked }`; `originalsChecked`
 * is false when display-size sheets were checked without their originals.
 */
export function checkAtlasDir(dir, { role, originals, root } = {}) {
  const ctx = context({ root, originals })
  const { atlas, error } = readAtlas(dir)
  if (error) return { errors: [error], actions: [], originalsChecked: true }
  const actions = isObject(atlas?.actions) ? Object.keys(atlas.actions) : []
  const errors = [...schemaErrors(atlas), ...roleErrors(role, actions)]
  if (errors.length > 0) return { errors, actions, originalsChecked: true }
  const display = actions.filter((name) => ctx.entries.has(repoPath(ctx, resolve(dir, atlas.actions[name].image))))
  const original = ctx.readOriginal && display.length > 0 ? originalAtlasErrors(ctx, dir, atlas) : { errors: [], atlas: null }
  errors.push(...original.errors)
  for (const [name, clip] of Object.entries(atlas.actions)) errors.push(...clipErrors(ctx, { dir, atlas, name, clip, original: original.atlas }))
  return { errors, actions, originalsChecked: display.length === 0 || ctx.readOriginal !== null }
}

/** One clip's sheet: a full-size sheet by the geometric rules, a display-size one by its manifest entry and original. */
function clipErrors(ctx, { dir, atlas, name, clip, original }) {
  const file = resolve(dir, clip.image)
  if (!existsSync(file)) return [`${name}: ${basename(file)} is missing`]
  const buf = readFileSync(file)
  const entry = ctx.entries.get(repoPath(ctx, file))
  const cell = clipCell(atlas, clip)
  if (!entry) {
    return cell === CELL ? fullSheetErrors(buf, name, basename(file), clip) : [`${name}: a ${cell} px cell needs an entry in ${MANIFEST}`]
  }
  const size = { width: COLUMNS * cell, height: ROWS * cell }
  const errors = [
    ...(cell === CELL / entry.factor ? [] : [`${name}: cell is ${cell} px, not ${CELL / entry.factor} (factor ${entry.factor})`]),
    ...headerErrors(buf, { label: name, file: basename(file), size, c2pa: false }).errors,
    ...manifestErrors(entry, buf)
  ]
  if (!ctx.readOriginal) return errors
  const checked = originalErrors(ctx, entry, buf)
  const originalClip = original?.actions?.[name]
  const geometry = checked.original && originalClip ? fullSheetErrors(checked.original, `${name} (original)`, entry.path, originalClip) : []
  return [...errors, ...checked.errors, ...geometry]
}

/** The blur radius in an image's own pixels when it is drawn `cssWidth` CSS px wide under a `blurPx` CSS px blur. */
const sigmaAt = (blurPx, imageWidth, cssWidth) => blurPx * imageWidth / cssWidth

function cornerAlpha(img) {
  const alpha = (x, y) => img.data[(y * img.width + x) * 4 + 3]
  const [w, h] = [img.width - 1, img.height - 1]
  return Math.max(alpha(0, 0), alpha(w, 0), alpha(0, h), alpha(w, h))
}

/**
 * A display-size scene layer: its manifest sha256, its largest display size at 150 % DPI (or the original's own size
 * when the layer is shown larger than its original), and with `--originals` its original.
 */
function displayLayerErrors(ctx, { file, entry, buf, info }) {
  const need = {
    width: Math.min(entry.original.width, Math.ceil(entry.display.cssWidth * DEVICE_SCALE)),
    height: Math.min(entry.original.height, Math.ceil(entry.display.cssHeight * DEVICE_SCALE))
  }
  const small = info.width < need.width || info.height < need.height
    ? [`${file}: ${info.width}x${info.height} is below its largest display size at 150 % DPI ` +
      `(${need.width}x${need.height}; ${entry.display.cssWidth}x${entry.display.cssHeight} CSS px)`]
    : []
  return [...manifestErrors(entry, buf), ...small, ...(ctx.readOriginal ? originalErrors(ctx, entry, buf).errors : [])]
}

/** A layer's largest display width in CSS px: its manifest entry's, or its own width for a layer outside the manifest. */
const displayWidth = (entry, img) => entry?.display?.cssWidth ?? img.width

/** One scene PNG: `{ errors, layer }`, `layer` the contrast layer at its display size; a `backdrop*.png` may be opaque. */
function checkSceneFile(ctx, dir, file, theme) {
  const buf = readFileSync(join(dir, file))
  const info = pngInfo(buf)
  const entry = ctx.entries.get(repoPath(ctx, join(dir, file)))
  const errors = entry ? displayLayerErrors(ctx, { file, entry, buf, info })
    : info.c2pa ? [] : [`${file}: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted`]
  if (info.bitDepth !== 8 || (info.colorType !== 6 && info.colorType !== 2)) {
    return { errors: [...errors, `${file}: not an 8-bit RGB or RGBA PNG`], layer: null }
  }
  let img
  try {
    img = decodePng(buf)
  } catch (error) {
    return { errors: [...errors, `${file}: cannot be decoded (${error.message})`], layer: null }
  }
  const backdrop = file.toLowerCase().startsWith('backdrop')
  const corner = cornerAlpha(img)
  if (!backdrop && corner > MAX_CORNER_ALPHA) errors.push(`${file}: a prop needs true alpha (corner alpha ${corner} > ${MAX_CORNER_ALPHA})`)
  return { errors, layer: { name: file, img, backdrop, sigma: sigmaAt(theme.blurPx, img.width, displayWidth(entry, img)) } }
}

const describe = (r) => `${r.name}: brightest blurred rgb(${r.brightest.r}, ${r.brightest.g}, ${r.brightest.b}), ` +
  `worst ${r.worst.text} ${r.worst.contrast.toFixed(2)}:1, lightest pane alpha ${r.lightestAlpha ?? 'none'}`

/**
 * Checks a scene folder: every layer's own rules, and the blurred-display contrast rule over the folder's layers.
 * Returns `{ errors, contrast, originalsChecked }`; `contrast` is `blurredDisplay`'s result.
 */
export function checkSceneDir(dir, { theme = paneTheme(), originals, root } = {}) {
  const ctx = context({ root, originals })
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')).sort()
  const results = files.map((file) => checkSceneFile(ctx, dir, file, theme))
  const contrast = blurredDisplay(results.flatMap((r) => r.layer ?? []), theme)
  const dark = contrast.layers.filter((r) => !r.passes).map((r) =>
    `${r.name}: too bright under the glass pane by the blurred-display rule (${describe(r)})`)
  const displayFiles = files.filter((file) => ctx.entries.has(repoPath(ctx, join(dir, file))))
  return {
    errors: [...(files.length === 0 ? [`${dir}: no PNG`] : []), ...results.flatMap((r) => r.errors), ...dark],
    contrast, originalsChecked: displayFiles.length === 0 || ctx.readOriginal !== null
  }
}

/** Every role's atlas folder under the renderer's assets (src/renderer/src/antics/anticsArt.ts ROLE_FOLDERS). */
const ROLE_ATLAS_FOLDERS = ['mascot', 'antics/magos', 'antics/lexmechanic', 'antics/inquisitor', 'antics/servitor', 'antics/techmarine']

/**
 * Every actor sheet a role's atlas.json names, as repository paths: the manifest's display-size sheets and the
 * full-size sheets the atlases reuse unchanged (the mascot's own clips, the Cults Magos's idle and speak).
 */
function actorSheets(root) {
  const assets = 'src/renderer/src/assets'
  return [...new Set(ROLE_ATLAS_FOLDERS.flatMap((folder) => {
    const atlas = JSON.parse(readFileSync(join(root, ...assets.split('/'), ...folder.split('/'), 'atlas.json'), 'utf8'))
    return Object.values(atlas.actions).map((clip) => posix.normalize(`${assets}/${folder}/${clip.image}`))
  }))]
}

/** Decoded contrast-set images by path, size and mtime, so one process judging several themes decodes (and blurs) each once. */
const decoded = new Map()
function decodedPng(file) {
  const { size, mtimeMs } = statSync(file)
  const key = `${file}|${size}|${mtimeMs}`
  let img = decoded.get(key)
  if (!img) decoded.set(key, img = decodePng(readFileSync(file)))
  return img
}

/**
 * The smallest scene unit the stage draws (sceneMap.ts `MIN_SCENE_UNIT`, which `sceneContrast.test.ts` holds to it):
 * a short chat's floor band shrinks the props and dooders down to it (DM-1106).
 */
export const MIN_SCENE_UNIT = 0.3

/**
 * The whole contrast set (DM-1087's): every scene layer in the manifest at its largest display size, every actor sheet
 * any role's atlas names (in the manifest or not) with 120 CSS px cells (the recipe's `actorCellCss`, the largest an
 * actor is drawn now that the scene unit stops at 1.2 px, sceneMap.ts `MAX_STAGE_HEIGHT`), and the bubble fill.
 * `scale` draws the props and actor sheets that much smaller (the backdrop keeps its size: it covers the stage at any
 * unit), as at a scene unit of 1.2 x `scale` px; `MIN_SCENE_UNIT / 1.2` is the smallest the stage draws them.
 */
export function contrastSet({ root = ROOT, theme = paneTheme(), scrim = 0, scale = 1 } = {}) {
  const ctx = context({ root })
  const layer = (path, cssWidth, backdrop) => {
    const img = decodedPng(join(root, ...path.split('/')))
    return { name: path, img, backdrop, sigma: sigmaAt(theme.blurPx, img.width, backdrop ? cssWidth : cssWidth * scale) }
  }
  const scene = ctx.manifest.files.filter((entry) => entry.path.includes('/scene/'))
    .map((entry) => layer(entry.path, entry.display.cssWidth, basename(entry.path).startsWith('backdrop')))
  const actors = actorSheets(root).map((path) => layer(path, ctx.manifest.recipe.actorCellCss * COLUMNS, false))
  const css = readFileSync(join(root, 'src', 'renderer', 'src', 'styles.css'), 'utf8')
  const fill = new RegExp(`(?<![\\w-])${BUBBLE_FILL_TOKEN}:\\s*#([0-9a-f]{6});`, 'i').exec(css)
  const n = parseInt(fill[1], 16)
  return blurredDisplay([...scene, ...actors], theme, { scrim, fills: [{ name: `bubble fill ${BUBBLE_FILL_TOKEN}`, colour: { r: n >> 16, g: (n >> 8) & 255, b: n & 255 } }] })
}

/** Flags without a value, and what each sets. */
const FLAGS = {
  '--scene': { scene: true }, '--max-luminance': { maxLuminance: true, scene: true }, '--contrast-set': { contrastSet: true }
}
/** Flags that take a value, and how it is read. */
const VALUE_FLAGS = { '--role': ['role', (v) => v], '--originals': ['originals', resolve], '--root': ['root', resolve] }

function parseArgs(argv) {
  const opts = { dir: null, role: undefined, scene: false, maxLuminance: false, originals: undefined, root: undefined, contrastSet: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (FLAGS[arg]) Object.assign(opts, FLAGS[arg])
    else if (VALUE_FLAGS[arg]) opts[VALUE_FLAGS[arg][0]] = VALUE_FLAGS[arg][1](argv[++i])
    else if (!arg.startsWith('--') && opts.dir === null) opts.dir = arg
    else throw new Error(`unknown argument ${arg}`)
  }
  if (opts.dir === null && !opts.contrastSet) {
    throw new Error('usage: check-atlas.mjs <dir> [--role <role>] [--originals <dir|zip>] | <dir> --scene [--max-luminance] ' +
      '[--originals <dir|zip>] | --contrast-set')
  }
  if (opts.scene && opts.role !== undefined) throw new Error('--role does not apply to --scene or --max-luminance')
  return opts
}

/**
 * `--contrast-set`: judges the whole set at the largest scene unit (1.2 px, the recipe's actor cell over 100) and at the
 * smallest one a short stage shrinks the scene to (`MIN_SCENE_UNIT`), printing every layer, and fails on either.
 */
function reportContrastSet(root) {
  const theme = paneTheme()
  const sizes = [['the largest scene unit', 1], [`the smallest scene unit (${MIN_SCENE_UNIT} px)`, MIN_SCENE_UNIT * 100 / context({ root }).manifest.recipe.actorCellCss]]
  const failures = []
  for (const [label, scale] of sizes) {
    const result = contrastSet({ theme, root, scale })
    for (const layer of result.layers) console.log(describe(layer))
    console.log(`${label}: ${PANE_TOKEN} alpha ${theme.pane.a}, blur ${theme.blurPx}px: worst ${result.worst.text} ` +
      `${result.worst.contrast.toFixed(2)}:1 (${result.worst.layer}); lightest passing alpha ${result.lightestAlpha}`)
    if (!result.passes) failures.push(`the contrast set fails at alpha ${theme.pane.a} at ${label}`)
  }
  report('the Antics contrast set', failures)
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.contrastSet) return reportContrastSet(opts.root ?? ROOT)
  if (opts.scene) {
    const { errors, contrast, originalsChecked } = checkSceneDir(opts.dir, { originals: opts.originals, root: opts.root })
    if (opts.maxLuminance) {
      console.log(`blurred-display rule under ${PANE_TOKEN}: --ink and --muted keep 4.5:1 (lightest passing alpha ` +
        `${contrast.lightestAlpha})`)
      for (const layer of contrast.layers) console.log(describe(layer))
    }
    if (!originalsChecked) console.log('originals not checked (pass --originals <dir|zip>)')
    return report(opts.dir, errors)
  }
  const { errors, actions, originalsChecked } = checkAtlasDir(opts.dir, opts)
  if (errors.length === 0) console.log(`${actions.length} atlases: ${actions.join(', ')}`)
  if (!originalsChecked) console.log('originals not checked (pass --originals <dir|zip>)')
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
