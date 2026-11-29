import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAtlasDir, checkSceneDir, paneLimit, pngInfo, relativeLuminance, ROLE_ACTIONS } from './check-atlas.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const SCRIPT = join(HERE, 'check-atlas.mjs')
const MASCOT = join(ROOT, 'src', 'renderer', 'src', 'assets', 'mascot')
const MAGOS = join(ROOT, 'src', 'renderer', 'src', 'assets', 'magos')

function chunk(type, body) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), body])), 0)
  return Buffer.concat([head, body, crc])
}

/** An 8-bit RGBA PNG of `img` ({ width, height, data }), with a stand-in `caBX` chunk unless `c2pa` is false. */
function encodePng(img, { c2pa = true, colorType = 6 } = {}) {
  const channels = colorType === 6 ? 4 : 3
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(img.width, 0)
  ihdr.writeUInt32BE(img.height, 4)
  ihdr[8] = 8
  ihdr[9] = colorType
  const raw = Buffer.alloc((img.width * channels + 1) * img.height)
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const at = y * (img.width * channels + 1) + 1 + x * channels
      img.data.copy(raw, at, (y * img.width + x) * 4, (y * img.width + x) * 4 + channels)
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(c2pa ? [chunk('caBX', Buffer.from('jumb'))] : []),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function canvas(width, height) {
  return { width, height, data: Buffer.alloc(width * height * 4) }
}

/** Paints the inclusive rectangle [x0, y0, x1, y1] of `img` one RGBA colour. */
function fill(img, [x0, y0, x1, y1], [r, g, b, a] = [200, 40, 30, 255]) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) img.data.set([r, g, b, a], (y * img.width + x) * 4)
  }
}

/** A sheet with one 200x300 block per cell, feet on cell row 440, so every rule passes. */
function goodSheet() {
  const img = canvas(1536, 1024)
  for (let i = 0; i < 6; i++) {
    const cx = (i % 3) * 512
    const cy = Math.floor(i / 3) * 512
    fill(img, [cx + 156, cy + 140, cx + 355, cy + 440])
  }
  return img
}

function clip(image, anchorY = 440) {
  return {
    image, fps: 8, loop: true, playback: 'loop', facing: 'right; mirror horizontally for left-facing playback',
    footAnchor: { x: 256, y: anchorY },
    frames: Array.from({ length: 6 }, (_, i) => ({
      name: `f${i + 1}`, x: (i % 3) * 512, y: Math.floor(i / 3) * 512, width: 512, height: 512,
      footAnchor: { x: 256, y: anchorY }
    })),
    renderScale: 1
  }
}

const dirs = []
function folder(actions, sheets = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'check-atlas-'))
  dirs.push(dir)
  const atlas = {
    schemaVersion: 1,
    cell: { width: 512, height: 512, padding: 'transparent', origin: 'top-left' },
    frameOrder: 'row-major, left-to-right then top-to-bottom',
    actions: Object.fromEntries(actions.map((name) => [name, clip(`${name}.png`)]))
  }
  writeFileSync(join(dir, 'atlas.json'), JSON.stringify(atlas, null, 2))
  for (const name of actions) writeFileSync(join(dir, `${name}.png`), sheets[name] ?? encodePng(goodSheet()))
  return { dir, atlas }
}

function rewriteAtlas(dir, edit) {
  const file = join(dir, 'atlas.json')
  const atlas = JSON.parse(readFileSync(file, 'utf8'))
  edit(atlas)
  writeFileSync(file, JSON.stringify(atlas))
}

function run(...args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { code: result.status, out: result.stdout + result.stderr }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('check-atlas: canvas, alpha and clipping', () => {
  it('passes a folder that keeps every rule', () => {
    const { dir } = folder(['idle'])
    expect(checkAtlasDir(dir).errors).toEqual([])
  })

  it('rejects a wrong canvas', () => {
    const small = canvas(1024, 1024)
    fill(small, [100, 100, 300, 440])
    const { dir } = folder(['idle'], { idle: encodePng(small) })
    expect(checkAtlasDir(dir).errors).toContain('idle: canvas is 1024x1024, not 1536x1024')
  })

  it('rejects an RGB sheet and a sheet without a C2PA manifest', () => {
    const { dir } = folder(['idle', 'walk'], {
      idle: encodePng(goodSheet(), { colorType: 2 }),
      walk: encodePng(goodSheet(), { c2pa: false })
    })
    const { errors } = checkAtlasDir(dir)
    expect(errors).toContain('idle: not an 8-bit RGBA PNG')
    expect(errors).toContain('walk: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted')
  })

  it('rejects an opaque corner but accepts ImageGen haze up to alpha 2', () => {
    const hazy = goodSheet()
    fill(hazy, [0, 0, 0, 0], [0, 0, 0, 2])
    const opaque = goodSheet()
    fill(opaque, [1535, 1023, 1535, 1023], [0, 0, 0, 3])
    const { dir } = folder(['idle', 'walk'], { idle: encodePng(hazy), walk: encodePng(opaque) })
    expect(checkAtlasDir(dir).errors).toEqual([
      'walk frame 6 (f6): corner alpha 3 > 2 (background not transparent)'
    ])
  })

  it('names the frame and the side of a clipped frame', () => {
    const img = goodSheet()
    fill(img, [512 + 156, 140, 512 + 510, 440])
    const { dir } = folder(['run'], { run: encodePng(img) })
    expect(checkAtlasDir(dir).errors).toEqual(['run frame 2 (f2): clipped at the right (margin 1 px < 4)'])
  })

  it('counts only alpha above 16 toward the margin', () => {
    const img = goodSheet()
    fill(img, [0, 200, 2, 300], [0, 0, 0, 16])
    const { dir } = folder(['idle'], { idle: encodePng(img) })
    expect(checkAtlasDir(dir).errors).toEqual([])
  })
})

describe('check-atlas: foot anchors and schema', () => {
  it('rejects a foot anchor more than 2 px from the lowest solid row, and accepts one within 2 px', () => {
    const { dir } = folder(['jump'])
    rewriteAtlas(dir, (atlas) => {
      atlas.actions.jump.frames[3].footAnchor.y = 446
      atlas.actions.jump.frames[4].footAnchor.y = 438
    })
    expect(checkAtlasDir(dir).errors).toEqual([
      'jump frame 4 (f4): footAnchor y 446 is 6 px from the lowest solid row 440'
    ])
  })

  it('falls back to the action footAnchor when a frame has none', () => {
    const { dir } = folder(['idle'])
    rewriteAtlas(dir, (atlas) => {
      delete atlas.actions.idle.frames[0].footAnchor
      atlas.actions.idle.footAnchor.y = 430
    })
    expect(checkAtlasDir(dir).errors).toEqual(['idle frame 1 (f1): footAnchor y 430 is -10 px from the lowest solid row 440'])
  })

  it('rejects a schema that differs from the mascot atlas.json', () => {
    const { dir } = folder(['idle'])
    rewriteAtlas(dir, (atlas) => {
      atlas.actions.idle.playback = 'once'
      atlas.actions.idle.frames[1].x = 0
      atlas.actions.idle.frames.pop()
    })
    expect(checkAtlasDir(dir).errors).toEqual(['idle: playback must be "loop" for a loop, else "once"', 'idle: frames must list 6 frames'])
  })

  it('rejects a frame rectangle out of row-major order', () => {
    const { dir } = folder(['idle'])
    rewriteAtlas(dir, (atlas) => {
      atlas.actions.idle.frames[1].x = 0
    })
    expect(checkAtlasDir(dir).errors).toEqual(['idle frame 2: x must be 512 (row-major 512 px cells)'])
  })
})

describe('check-atlas: roles', () => {
  it('names a missing action for the role, and reports a missing sheet', () => {
    const { dir } = folder(ROLE_ACTIONS.techmarine.filter((a) => a !== 'repair'))
    expect(checkAtlasDir(dir, { role: 'techmarine' }).errors).toEqual(['techmarine: missing action "repair"'])
    rmSync(join(dir, 'idle.png'))
    expect(checkAtlasDir(dir).errors).toEqual(['idle: idle.png is missing'])
  })

  it('requires the nine Techmarine actions with --role techmarine', () => {
    expect(ROLE_ACTIONS.techmarine).toEqual(['idle', 'walk', 'run', 'jump', 'climb', 'stumble', 'repair', 'herd', 'salute'])
    const { dir } = folder(ROLE_ACTIONS.techmarine.filter((a) => a !== 'repair'))
    const cli = run(dir, '--role', 'techmarine')
    expect(cli.code).toBe(1)
    expect(cli.out).toContain('FAIL techmarine: missing action "repair"')
    const full = folder(ROLE_ACTIONS.techmarine)
    expect(run(full.dir, '--role', 'techmarine')).toMatchObject({ code: 0 })
  })

  it('refuses an unknown role', () => {
    const { dir } = folder(['idle'])
    expect(checkAtlasDir(dir, { role: 'necron' }).errors[0]).toMatch(/^unknown role "necron"/)
  })
})

describe('check-atlas on the shipped atlases', () => {
  it('accepts the mascot folder unchanged as the Acolyte folder', () => {
    const { errors, actions } = checkAtlasDir(MASCOT)
    expect(errors).toEqual([])
    expect(actions.sort()).toEqual(['climb', 'drill', 'idle', 'jump', 'run', 'salute', 'stumble', 'type', 'walk', 'wave'])
    const cli = run(MASCOT)
    expect(cli.code).toBe(0)
    expect(cli.out).toContain('PASS')
  })

  it('holds the mascot folder to the whole Acolyte row, including the wave DM-1076 drew', () => {
    expect(checkAtlasDir(MASCOT, { role: 'acolyte' }).errors).toEqual([])
    const cli = run(MASCOT, '--role', 'acolyte')
    expect(cli.code).toBe(0)
    expect(cli.out).toContain('PASS')
  })

  it('accepts the Cults Magos atlases the Antics Magos reuses', () => {
    expect(checkAtlasDir(MAGOS).errors).toEqual([])
  })

  it('holds only the unchanged mascot drill sheet to its measured 5 px anchor exemption', () => {
    const { dir } = folder(['drill'], { drill: readFileSync(join(MASCOT, 'drill.png')) })
    const atlas = JSON.parse(readFileSync(join(MASCOT, 'atlas.json'), 'utf8'))
    rewriteAtlas(dir, (a) => {
      a.actions.drill = atlas.actions.drill
    })
    expect(checkAtlasDir(dir).errors).toEqual([])
    const shifted = Buffer.from(encodePng(goodSheet()))
    writeFileSync(join(dir, 'drill.png'), shifted)
    expect(checkAtlasDir(dir).errors).toContain('drill frame 1 (raise-drill): footAnchor y 447 is 7 px from the lowest solid row 440')
  })
})

describe('check-atlas scene limit (paneLimit)', () => {
  const limit = paneLimit()

  it('derives the limit from --glass-bg-pane-antics, --bg and --muted so --muted keeps 4.5:1', () => {
    const muted = relativeLuminance({ r: 0x9c, g: 0x92, b: 0x84 })
    expect(limit.maxComposite).toBeCloseTo((muted + 0.05) / 4.5 - 0.05, 10)
    const styles = readFileSync(join(ROOT, 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    const alpha = Number(/--glass-bg-pane-antics:\s*rgba\(21, 18, 17, ([\d.]+)\);/.exec(styles)?.[1])
    expect(limit.pane).toEqual({ r: 21, g: 18, b: 17, a: alpha })
  })

  it('reads the Antics pane tint, not the plain pane tint, and refuses one that is not a --bg tint', () => {
    const css = (antics) => `--bg: #151211; --muted: #9c9284; --glass-bg-pane: rgba(21, 18, 17, 0.5); --glass-bg-pane-antics: ${antics};`
    const white = { r: 255, g: 255, b: 255 }
    expect(paneLimit(css('rgba(21, 18, 17, 0.9)')).pane.a).toBe(0.9)
    expect(paneLimit(css('rgba(21, 18, 17, 0.9)')).compositeLuminance(white))
      .toBeLessThan(paneLimit(css('rgba(21, 18, 17, 0.8)')).compositeLuminance(white))
    expect(() => paneLimit(css('rgba(33, 27, 24, 0.9)'))).toThrow('--glass-bg-pane-antics is no longer a --bg tint')
    expect(() => paneLimit('--bg: #151211; --muted: #9c9284;')).toThrow('styles.css has no --glass-bg-pane-antics')
  })
})

describe('check-atlas --scene', () => {
  const limit = paneLimit()

  function sceneDir(files) {
    const dir = mkdtempSync(join(tmpdir(), 'check-scene-'))
    dirs.push(dir)
    mkdirSync(dir, { recursive: true })
    for (const [name, buf] of Object.entries(files)) writeFileSync(join(dir, name), buf)
    return dir
  }

  it('allows an opaque dark backdrop and a dark prop with true alpha', () => {
    const backdrop = canvas(64, 32)
    fill(backdrop, [0, 0, 63, 31], [40, 30, 28, 255])
    const prop = canvas(64, 64)
    fill(prop, [10, 10, 50, 50], [60, 50, 40, 255])
    const dir = sceneDir({ 'backdrop.png': encodePng(backdrop, { colorType: 2 }), 'console.png': encodePng(prop) })
    expect(checkSceneDir(dir, limit).errors).toEqual([])
  })

  it('rejects an opaque prop, a missing C2PA manifest and a pixel too bright for the glass pane', () => {
    const halfPane = paneLimit('--bg: #151211; --muted: #9c9284; --glass-bg-pane-antics: rgba(21, 18, 17, 0.5);')
    const prop = canvas(64, 64)
    fill(prop, [0, 0, 63, 63], [40, 30, 28, 255])
    const bright = canvas(64, 64)
    fill(bright, [20, 20, 21, 20], [255, 255, 255, 255])
    const dir = sceneDir({ 'crate.png': encodePng(prop, { c2pa: false }), 'lamp.png': encodePng(bright) })
    const { errors, brightest } = checkSceneDir(dir, halfPane)
    expect(errors[0]).toBe('crate.png: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted')
    expect(errors[1]).toBe('crate.png: a prop needs true alpha (corner alpha 255 > 2)')
    expect(errors[2]).toMatch(/^lamp\.png: 2 px too bright under the glass pane \(brightest at 20,20/)
    const lamp = brightest.find((b) => b.file === 'lamp.png')
    expect(lamp).toMatchObject({ x: 20, y: 20 })
    expect(lamp?.luminance).toBeCloseTo(1, 6)
  })

  it('prints the brightest pixel with --max-luminance, which implies --scene', () => {
    const prop = canvas(32, 32)
    fill(prop, [8, 8, 9, 9], [30, 30, 30, 255])
    const dir = sceneDir({ 'gear.png': encodePng(prop) })
    for (const cli of [run(dir, '--scene', '--max-luminance'), run('--max-luminance', dir)]) {
      expect(cli.code).toBe(0)
      expect(cli.out).toMatch(/limit: composite luminance under --glass-bg-pane-antics <= 0\.0\d{3}/)
      expect(cli.out).toMatch(/gear\.png: brightest 8,8 luminance 0\.0130, composite 0\.0\d{3}/)
    }
    expect(run(dir, '--max-luminance', '--role', 'servitor').out).toContain('--role does not apply to --scene or --max-luminance')
  })
})

describe('pngInfo', () => {
  it('reads the IHDR and finds the C2PA chunk in the mascot master', () => {
    expect(pngInfo(readFileSync(join(ROOT, 'build', 'mechanicus-cute-master.png')))).toEqual({
      width: 1254, height: 1254, bitDepth: 8, colorType: 6, c2pa: true
    })
  })
})
