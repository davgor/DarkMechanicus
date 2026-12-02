/**
 * Display-size copies of the Antics art (DM-1174, docs/antics/art-originals.md). Development-time only.
 *
 *   node scripts/antics/downscale.mjs --pack <out.zip> [--rev <git rev>]   the originals archive, from the git blobs
 *   node scripts/antics/downscale.mjs --apply <originals dir|zip>          writes the committed files and the manifest
 *   node scripts/antics/downscale.mjs --report                             bytes per file, per folder and in total
 *
 * The manifest, src/renderer/src/assets/antics/downscale.json, lists every in-scope file with its factor and is both the
 * input and the record: `--apply` fills in each file's original and committed sha256 and bytes. The recipe is a pure
 * function of the original bytes and the factor: an integer box (area-average) filter over premultiplied alpha with fixed
 * rounding, then an 8-bit RGBA PNG with every row Paeth-filtered, one zlib stream at level 9 and no ancillary chunk. A
 * factor of 1 keeps the original bytes unchanged. Atlases are rewritten with every cell, frame and foot-anchor value
 * divided exactly by the factor (`renderScale` is unchanged), so the rendered CSS size and anchor do not move.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { decodePng } from '../mascotFrames.mjs'
import { readZip, writeZip } from './zip.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const MANIFEST = 'src/renderer/src/assets/antics/downscale.json'
export const RECIPE = { id: 'antics-box-premultiplied', version: 1 }
/** The identity masters stay as committed (out of the person's scope); `--report` lists their bytes. */
const MASTERS = 'build/antics'

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const recipeName = `${RECIPE.id}@${RECIPE.version}`

/** `round(num / den)` for non-negative integers, halves up: the recipe's one rounding rule. */
const divRound = (num, den) => Math.floor((2 * num + den) / (2 * den))

/** The box-filtered RGBA image: each output pixel averages an F×F block, colour weighted by alpha (premultiplied). */
export function boxDownscale(img, factor) {
  if (img.width % factor !== 0 || img.height % factor !== 0) {
    throw new Error(`factor ${factor} does not divide ${img.width}x${img.height}`)
  }
  const width = img.width / factor
  const height = img.height / factor
  const n = factor * factor
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [a, r, g, b] = blockSums(img, x * factor, y * factor, factor)
      const o = (y * width + x) * 4
      data[o + 3] = divRound(a, n)
      if (a > 0) {
        data[o] = divRound(r, a)
        data[o + 1] = divRound(g, a)
        data[o + 2] = divRound(b, a)
      }
    }
  }
  return { width, height, data }
}

/** The alpha sum and the alpha-weighted colour sums of the `factor`-square block at (x0, y0). */
function blockSums(img, x0, y0, factor) {
  let a = 0, r = 0, g = 0, b = 0
  for (let y = y0; y < y0 + factor; y++) {
    for (let i = (y * img.width + x0) * 4, end = i + factor * 4; i < end; i += 4) {
      const alpha = img.data[i + 3]
      a += alpha
      r += img.data[i] * alpha
      g += img.data[i + 1] * alpha
      b += img.data[i + 2] * alpha
    }
  }
  return [a, r, g, b]
}

function chunk(type, body) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), body])), 0)
  return Buffer.concat([head, body, crc])
}

const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** The recipe's encoder: 8-bit RGBA, non-interlaced, every row Paeth-filtered, zlib level 9, IHDR + IDAT + IEND only. */
export function encodePng(img) {
  const stride = img.width * 4
  const raw = Buffer.alloc((stride + 1) * img.height)
  for (let y = 0; y < img.height; y++) {
    const out = y * (stride + 1)
    raw[out] = 4
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i
      const left = i >= 4 ? img.data[at - 4] : 0
      const up = y > 0 ? img.data[at - stride] : 0
      const upLeft = i >= 4 && y > 0 ? img.data[at - stride - 4] : 0
      raw[out + 1 + i] = (img.data[at] - paeth(left, up, upLeft)) & 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(img.width, 0)
  ihdr.writeUInt32BE(img.height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9, memLevel: 9, strategy: 0, windowBits: 15 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** The recipe: the committed bytes for an original PNG and its factor. Factor 1 keeps the original unchanged. */
export function downscalePng(original, factor) {
  if (factor === 1) return original
  return encodePng(boxDownscale(decodePng(original), factor))
}

const divide = (point, factor) => ({ ...point, x: point.x / factor, y: point.y / factor })

/**
 * The display-size atlas: each clip whose sheet has a factor (`factorOf(clip.image)`, undefined for a sheet that is not
 * downscaled) gets its frame rectangles and foot anchors divided by it. When every clip shares one factor the atlas
 * `cell` is divided; otherwise each downscaled clip names its own `cell`. Values are divided exactly, never rounded.
 */
export function downscaleAtlas(atlas, factorOf) {
  const factors = Object.values(atlas.actions).map((clip) => factorOf(clip.image) ?? 1)
  const shared = factors.every((f) => f === factors[0]) ? factors[0] : null
  const cell = (f) => ({ ...atlas.cell, width: atlas.cell.width / f, height: atlas.cell.height / f })
  const actions = Object.fromEntries(Object.entries(atlas.actions).map(([name, clip]) => {
    const f = factorOf(clip.image) ?? 1
    if (f === 1) return [name, clip]
    const frames = clip.frames.map((frame) => ({
      ...frame, x: frame.x / f, y: frame.y / f, width: frame.width / f, height: frame.height / f,
      ...(frame.footAnchor ? { footAnchor: divide(frame.footAnchor, f) } : {})
    }))
    const own = shared === null ? { cell: { width: atlas.cell.width / f, height: atlas.cell.height / f } } : {}
    return [name, { ...clip, ...own, footAnchor: divide(clip.footAnchor, f), frames }]
  }))
  return { ...atlas, ...(shared !== null && shared !== 1 ? { cell: cell(shared) } : {}), actions }
}

export function readManifest(root = ROOT) {
  return JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'))
}

/** The factor of each manifest PNG, by repository path. */
const factorMap = (manifest) => new Map(manifest.files.map((file) => [file.path, file.factor]))

/** The factor lookup for the clips of the atlas at `atlasPath`, whose `image` paths are relative to its folder. */
export function atlasFactors(manifest, atlasPath) {
  const factors = factorMap(manifest)
  return (image) => factors.get(posix.join(posix.dirname(atlasPath), image))
}

/** A reader of originals by repository path, from a folder laid out by repository path or from a ZIP archive. */
export function originalsReader(source) {
  if (statSync(source).isDirectory()) {
    return (path) => {
      const file = join(source, ...path.split('/'))
      return existsSync(file) ? readFileSync(file) : undefined
    }
  }
  const entries = readZip(readFileSync(source))
  return (path) => entries.get(path)
}

/** The archive entries: every manifest PNG and atlas.json as git holds them at `rev`, by repository path. */
export function archiveEntries(manifest, readBlob) {
  const paths = [...manifest.files.map((file) => file.path), ...manifest.atlases.map((atlas) => atlas.path)].sort()
  return paths.map((path) => [path, readBlob(path)])
}

const gitBlob = (root, rev) => (path) =>
  execFileSync('git', ['-C', root, 'show', `${rev}:${path}`], { maxBuffer: 64 * 1024 * 1024 })

const pngSize = (buf) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) })
const record = (buf) => ({ sha256: sha256(buf), bytes: buf.length })

/**
 * The display-size atlas.json text. An atlas written as `JSON.stringify(atlas, null, 2)` is rewritten whole; any other
 * layout (the mascot's hand-formatted atlas) keeps its text and only the changed clips are replaced in place, so a file
 * that is mostly out of scope does not change beyond those clips.
 */
export function atlasText(originalText, atlas) {
  const text = originalText.replace(/\r\n/g, '\n')
  const before = JSON.parse(text)
  if (`${JSON.stringify(before, null, 2)}\n` === text || JSON.stringify(before.cell) !== JSON.stringify(atlas.cell)) {
    return `${JSON.stringify(atlas, null, 2)}\n`
  }
  let out = text
  for (const [name, clip] of Object.entries(atlas.actions)) {
    if (JSON.stringify(before.actions[name]) === JSON.stringify(clip)) continue
    const key = `\n    ${JSON.stringify(name)}: {`
    const start = out.indexOf(key)
    if (start < 0) return `${JSON.stringify(atlas, null, 2)}\n`
    let depth = 0
    let end = start + key.length - 1
    for (; end < out.length; end++) {
      if (out[end] === '{') depth++
      else if (out[end] === '}' && --depth === 0) break
    }
    const body = JSON.stringify(clip, null, 2).replace(/\n/g, '\n    ')
    out = `${out.slice(0, start)}\n    ${JSON.stringify(name)}: ${body}${out.slice(end + 1)}`
  }
  return out
}

/** Writes the committed files and atlases from the originals and fills in the manifest. Returns the new manifest. */
export function applyDownscale(root, readOriginal) {
  const manifest = readManifest(root)
  const files = manifest.files.map((file) => {
    const original = readOriginal(file.path)
    if (!original) throw new Error(`${file.path}: original missing`)
    const committed = downscalePng(original, file.factor)
    writeFileSync(join(root, file.path), committed)
    return {
      ...file, recipe: recipeName,
      original: { ...record(original), ...pngSize(original) },
      committed: { ...record(committed), ...pngSize(committed) }
    }
  })
  const next = { ...manifest, recipe: { ...RECIPE, ...manifest.recipe, id: RECIPE.id, version: RECIPE.version }, files }
  const atlases = manifest.atlases.map((entry) => {
    const original = readOriginal(entry.path)
    if (!original) throw new Error(`${entry.path}: original missing`)
    const text = original.toString('utf8')
    const atlas = downscaleAtlas(JSON.parse(text), atlasFactors(next, entry.path))
    writeFileSync(join(root, entry.path), atlasText(text, atlas))
    return { ...entry, original: record(original) }
  })
  const result = { ...next, atlases }
  writeFileSync(join(root, MANIFEST), `${JSON.stringify(result, null, 2)}\n`)
  return result
}

const folderOf = (path) => posix.dirname(path)

/**
 * The bytes report: each manifest PNG (original vs committed, on disk), each folder, the in-scope total, and the
 * unchanged identity masters.
 */
export function bytesReport(root = ROOT, manifest = readManifest(root)) {
  const files = manifest.files.map((file) => ({
    path: file.path, factor: file.factor, original: file.original.bytes,
    committed: statSync(join(root, file.path)).size
  }))
  const folders = new Map()
  for (const file of files) {
    const folder = folders.get(folderOf(file.path)) ?? { folder: folderOf(file.path), files: 0, original: 0, committed: 0 }
    folder.files++
    folder.original += file.original
    folder.committed += file.committed
    folders.set(folder.folder, folder)
  }
  const sum = (key) => files.reduce((total, file) => total + file[key], 0)
  const mastersDir = join(root, MASTERS)
  const masters = existsSync(mastersDir)
    ? execFileSync('git', ['-C', root, 'ls-files', MASTERS], { encoding: 'utf8' }).split('\n').filter(Boolean)
      .map((path) => ({ path, bytes: statSync(join(root, path)).size }))
    : []
  const mastersBytes = masters.reduce((total, master) => total + master.bytes, 0)
  return {
    files, folders: [...folders.values()], total: { files: files.length, original: sum('original'), committed: sum('committed') },
    masters, mastersBytes
  }
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`

export function formatReport(report) {
  const lines = ['file\tfactor\toriginal bytes\tcommitted bytes']
  for (const file of report.files) lines.push(`${file.path}\t${file.factor}\t${file.original}\t${file.committed}`)
  lines.push('', 'folder\tfiles\toriginal bytes\tcommitted bytes')
  for (const folder of report.folders) lines.push(`${folder.folder}\t${folder.files}\t${folder.original}\t${folder.committed}`)
  const { total } = report
  lines.push('', `in-scope total: ${total.files} files, original ${total.original} (${mb(total.original)}), committed ` +
    `${total.committed} (${mb(total.committed)})`)
  for (const master of report.masters) lines.push(`unchanged master ${master.path}\t${master.bytes}`)
  const sprint = total.committed + report.mastersBytes
  lines.push(`identity masters (unchanged, out of scope): ${report.mastersBytes} (${mb(report.mastersBytes)})`,
    `sprint art total committed: ${sprint} (${mb(sprint)}), ${sprint > 20e6 ? 'over' : 'within'} the 20 MB check`)
  return lines.join('\n')
}

function parseArgs(argv) {
  const opts = { pack: null, rev: 'HEAD', apply: null, report: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--pack') opts.pack = argv[++i]
    else if (arg === '--rev') opts.rev = argv[++i]
    else if (arg === '--apply') opts.apply = argv[++i]
    else if (arg === '--report') opts.report = true
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!opts.pack && !opts.apply && !opts.report) {
    throw new Error('usage: downscale.mjs --pack <out.zip> [--rev <rev>] | --apply <originals dir|zip> | --report')
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.pack) {
    const zip = writeZip(archiveEntries(readManifest(), gitBlob(ROOT, opts.rev)))
    writeFileSync(opts.pack, zip)
    console.log(`${opts.pack}: ${zip.length} bytes, sha256 ${sha256(zip)}`)
  }
  if (opts.apply) {
    const manifest = applyDownscale(ROOT, originalsReader(resolve(opts.apply)))
    console.log(`wrote ${manifest.files.length} PNGs and ${manifest.atlases.length} atlases`)
  }
  if (opts.report) console.log(formatReport(bytesReport()))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
