import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { decodePng } from '../mascotFrames.mjs'
import {
  atlasFactors, atlasText, boxDownscale, bytesReport, downscaleAtlas, downscalePng, encodePng, formatReport,
  readManifest, sha256
} from './downscale.mjs'
import { readZip, writeZip } from './zip.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'antics', 'downscale.mjs')
const manifest = readManifest()

function image(width, height, paint) {
  const img = { width, height, data: Buffer.alloc(width * height * 4) }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) img.data.set(paint(x, y), (y * width + x) * 4)
  return img
}

describe('the downscale recipe', () => {
  it('gives byte-identical output twice for the same original and factor', () => {
    const original = encodePng(image(64, 32, (x, y) => [x * 4, y * 8, (x + y) * 2, (x * y) % 256]))
    const once = downscalePng(original, 4)
    expect(downscalePng(original, 4).equals(once)).toBe(true)
    expect(decodePng(once)).toMatchObject({ width: 16, height: 8 })
    expect(downscalePng(original, 1)).toBe(original)
  })

  it('writes only IHDR, IDAT and IEND', () => {
    const png = encodePng(image(4, 4, () => [1, 2, 3, 4]))
    const types = []
    for (let pos = 8; pos < png.length; pos += 12 + png.readUInt32BE(pos)) types.push(png.toString('latin1', pos + 4, pos + 8))
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND'])
  })

  it('averages over premultiplied alpha, so an alpha edge gets no dark or bright halo', () => {
    // A red opaque half next to a transparent half whose hidden colour is white (dark-edged sheets hide black or white).
    const edge = image(4, 2, (x) => (x < 1 ? [200, 20, 10, 255] : [255, 255, 255, 0]))
    const out = boxDownscale(edge, 2)
    expect([...out.data.subarray(0, 4)]).toEqual([200, 20, 10, 128])
    expect([...out.data.subarray(4, 8)]).toEqual([0, 0, 0, 0])
    const black = boxDownscale(image(2, 2, (x) => (x < 1 ? [200, 20, 10, 255] : [0, 0, 0, 0])), 2)
    expect([...black.data.subarray(0, 4)]).toEqual([200, 20, 10, 128])
  })

  it('refuses a factor that does not divide the image', () => {
    expect(() => boxDownscale(image(6, 6, () => [0, 0, 0, 0]), 4)).toThrow('factor 4 does not divide 6x6')
  })

  it('commits every manifest file with the manifest\'s sha256, bytes and display size (originals: check-atlas --originals)', () => {
    for (const file of manifest.files) {
      const committed = readFileSync(join(ROOT, file.path))
      expect(sha256(committed), file.path).toBe(file.committed.sha256)
      expect(committed.length, file.path).toBe(file.committed.bytes)
      expect(file.recipe, file.path).toBe('antics-box-premultiplied@1')
      expect(file.committed.width * file.factor, file.path).toBe(file.original.width)
      expect(file.committed.height * file.factor, file.path).toBe(file.original.height)
      if (file.factor === 1) expect(file.committed.sha256, file.path).toBe(file.original.sha256)
    }
  })
})

const clip = (image, scale = 1) => ({
  image, fps: 8, loop: true, playback: 'loop', facing: 'center', renderScale: scale,
  footAnchor: { x: 256, y: 465 },
  frames: Array.from({ length: 6 }, (_, i) => ({
    name: `f${i}`, x: (i % 3) * 512, y: Math.floor(i / 3) * 512, width: 512, height: 512, footAnchor: { x: 256, y: 463 + i }
  }))
})
const atlas = { schemaVersion: 1, cell: { width: 512, height: 512, origin: 'top-left' }, actions: { a: clip('a.png'), b: clip('b.png', 0.78) } }

describe('display-size atlases', () => {
  it('divides cell, frames and foot anchors exactly by F, keeping fractions and renderScale', () => {
    const out = downscaleAtlas(atlas, () => 4)
    expect(out.cell).toEqual({ width: 128, height: 128, origin: 'top-left' })
    expect(out.actions.b.renderScale).toBe(0.78)
    expect(out.actions.a.footAnchor).toEqual({ x: 64, y: 116.25 })
    out.actions.a.frames.forEach((frame, i) => {
      const before = atlas.actions.a.frames[i]
      for (const key of ['x', 'y', 'width', 'height']) expect(frame[key] * 4).toBe(before[key])
      expect(frame.footAnchor.y * 4).toBe(before.footAnchor.y)
    })
  })

  it('gives only the downscaled clips their own cell when an atlas mixes full-size and display-size sheets', () => {
    const out = downscaleAtlas(atlas, (image) => (image === 'b.png' ? 2 : undefined))
    expect(out.cell.width).toBe(512)
    expect(out.actions.a).toEqual(atlas.actions.a)
    expect(out.actions.b.cell).toEqual({ width: 256, height: 256 })
    expect(out.actions.b.frames[5]).toMatchObject({ x: 512, y: 256, width: 256, footAnchor: { x: 128, y: 234 } })
  })

  it('rewrites only the changed clips of a hand-formatted atlas', () => {
    const text = '{\n  "schemaVersion": 1,\n  "cell": { "width": 512, "height": 512 },\n  "actions": {\n' +
      `    "a": ${JSON.stringify(clip('a.png'))},\n    "b": ${JSON.stringify(clip('b.png'))}\n  }\n}\n`
    const parsed = JSON.parse(text)
    const out = atlasText(text, downscaleAtlas(parsed, (image) => (image === 'b.png' ? 2 : undefined)))
    expect(out).toContain(`    "a": ${JSON.stringify(clip('a.png'))},`)
    expect(JSON.parse(out).actions.b.cell).toEqual({ width: 256, height: 256 })
  })

})

describe('the committed atlases', () => {
  it('commits every listed atlas.json with whole 512 px original coordinates that divide exactly by each factor', () => {
    for (const entry of manifest.atlases) {
      const committed = JSON.parse(readFileSync(join(ROOT, entry.path), 'utf8'))
      const factorOf = atlasFactors(manifest, entry.path)
      const original = {
        ...committed, cell: { ...committed.cell, width: 512, height: 512 },
        actions: Object.fromEntries(Object.entries(committed.actions).map(([name, clip]) => {
          const f = factorOf(clip.image) ?? 1
          const { cell: _cell, ...rest } = clip
          const up = (p) => ({ ...p, x: p.x * f, y: p.y * f })
          return [name, { ...rest, footAnchor: up(clip.footAnchor), frames: clip.frames.map((frame) => ({
            ...frame, x: frame.x * f, y: frame.y * f, width: frame.width * f, height: frame.height * f,
            ...(frame.footAnchor ? { footAnchor: up(frame.footAnchor) } : {})
          })) }]
        }))
      }
      for (const clip of Object.values(original.actions)) {
        for (const frame of clip.frames) {
          expect(Number.isInteger(frame.x) && Number.isInteger(frame.footAnchor?.y ?? 0), entry.path).toBe(true)
          expect(frame.width, entry.path).toBe(512)
        }
      }
      expect(downscaleAtlas(original, factorOf), entry.path).toEqual(committed)
      // Byte for byte: the committed text is what `--apply` writes (a hand-formatted atlas changes only its downscaled clips).
      const text = readFileSync(join(ROOT, entry.path), 'utf8').replace(/\r\n/g, '\n')
      const originalText = atlasText(text, original)
      expect(atlasText(originalText, downscaleAtlas(original, factorOf)), entry.path).toBe(text)
    }
  })
})

describe('the originals archive', () => {
  it('round-trips through the stored ZIP writer and the reader, with the same bytes every time', () => {
    const files = [['a/b.png', Buffer.from('one')], ['a/atlas.json', Buffer.from('{}')]]
    const zip = writeZip(files)
    expect(writeZip(files).equals(zip)).toBe(true)
    expect([...readZip(zip)]).toEqual(files)
  })

  it('rejects a corrupted entry', () => {
    const zip = writeZip([['x.png', Buffer.from('payload')]])
    zip[30 + 'x.png'.length] ^= 1
    expect(() => readZip(zip)).toThrow('x.png: CRC mismatch in the ZIP archive')
  })
})

describe('downscale.mjs --report', () => {
  it('totals per file, per folder and the sprint, matching the files on disk', () => {
    const report = bytesReport()
    expect(report.files).toHaveLength(manifest.files.length)
    for (const file of report.files) expect(file.committed).toBe(readFileSync(join(ROOT, file.path)).length)
    const folderTotal = report.folders.reduce((sum, folder) => sum + folder.committed, 0)
    expect(folderTotal).toBe(report.total.committed)
    expect(report.total.committed).toBe(report.files.reduce((sum, file) => sum + file.committed, 0))
    expect(report.total.original).toBe(manifest.files.reduce((sum, file) => sum + file.original.bytes, 0))
    const text = formatReport(report)
    expect(text).toContain(`in-scope total: ${manifest.files.length} files, original ${report.total.original}`)
    expect(text).toMatch(/sprint art total committed: \d+ \([\d.]+ MB\), (over|within) the 20 MB check/)
  })

  it('prints the report from the command line', () => {
    const out = execFileSync(process.execPath, [SCRIPT, '--report'], { encoding: 'utf8' })
    expect(out).toContain('src/renderer/src/assets/antics/scene\t19\t')
    expect(out).toContain('identity masters (unchanged, out of scope)')
  })
})
