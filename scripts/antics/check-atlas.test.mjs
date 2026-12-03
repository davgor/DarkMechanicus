import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAtlasDir, checkSceneDir, contrastSet, pngInfo, ROLE_ACTIONS } from './check-atlas.mjs'
import { blurredDisplay, paneTheme } from './contrast.mjs'
import { applyDownscale, MANIFEST, originalsReader } from './downscale.mjs'
import { writeZip } from './zip.mjs'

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

/**
 * A repository root with one display-size atlas folder `assets/role` (factor 2), its manifest, a provenance doc and
 * the originals laid out by repository path, written by downscale.mjs's own recipe.
 */
function displayRepo() {
  const root = mkdtempSync(join(tmpdir(), 'check-originals-'))
  dirs.push(root)
  const originals = join(root, 'originals')
  const write = (base, path, buf) => {
    mkdirSync(dirname(join(base, path)), { recursive: true })
    writeFileSync(join(base, path), buf)
  }
  const original = encodePng(goodSheet())
  const atlas = {
    schemaVersion: 1, cell: { width: 512, height: 512 }, frameOrder: 'row-major', actions: { idle: clip('idle.png') }
  }
  const atlasText = `${JSON.stringify(atlas, null, 2)}\n`
  write(originals, 'assets/role/idle.png', original)
  write(originals, 'assets/role/atlas.json', Buffer.from(atlasText))
  write(root, 'docs/sprites.md', Buffer.from(`| idle.png | \`${createHash('sha256').update(original).digest('hex')}\` |\n`))
  write(root, MANIFEST, Buffer.from(JSON.stringify({
    files: [{ path: 'assets/role/idle.png', provenance: 'docs/sprites.md', factor: 2, display: { cellCss: 120 } }],
    atlases: [{ path: 'assets/role/atlas.json' }]
  })))
  mkdirSync(join(root, 'assets', 'role'), { recursive: true })
  applyDownscale(root, originalsReader(originals))
  return { root, originals, dir: join(root, 'assets', 'role') }
}

describe('check-atlas --originals (display-size art, DM-1174)', () => {
  it('passes recipe(original) with C2PA on the original, and says when the originals were not checked', () => {
    const { root, originals, dir } = displayRepo()
    expect(readFileSync(join(dir, 'idle.png')).readUInt32BE(16)).toBe(768)
    expect(pngInfo(readFileSync(join(dir, 'idle.png'))).c2pa).toBe(false)
    expect(checkAtlasDir(dir, { root, originals })).toMatchObject({ errors: [], originalsChecked: true })
    expect(checkAtlasDir(dir, { root })).toMatchObject({ errors: [], originalsChecked: false })
  })

  it('reads the originals from a ZIP archive too', () => {
    const { root, originals, dir } = displayRepo()
    const zip = join(root, 'originals.zip')
    writeFileSync(zip, writeZip(['assets/role/atlas.json', 'assets/role/idle.png'].map((p) => [p, readFileSync(join(originals, p))])))
    expect(checkAtlasDir(dir, { root, originals: zip }).errors).toEqual([])
  })

  it('refuses a committed file with one byte changed, naming the file', () => {
    const { root, originals, dir } = displayRepo()
    const committed = readFileSync(join(dir, 'idle.png'))
    committed[committed.length - 20] ^= 1
    writeFileSync(join(dir, 'idle.png'), committed)
    const { errors } = checkAtlasDir(dir, { root, originals })
    expect(errors).toContain('assets/role/idle.png: the committed file is not recipe(original) at factor 2')
    expect(errors.some((e) => e.startsWith('assets/role/idle.png: committed sha256'))).toBe(true)
  })

  it('refuses a missing original, naming the file', () => {
    const { root, originals, dir } = displayRepo()
    rmSync(join(originals, 'assets', 'role', 'idle.png'))
    expect(checkAtlasDir(dir, { root, originals }).errors)
      .toContain('assets/role/idle.png: original missing from the originals archive')
  })

  it('refuses an original without its C2PA manifest, or whose sha256 is not the provenance doc\'s', () => {
    const { root, originals, dir } = displayRepo()
    writeFileSync(join(originals, 'assets', 'role', 'idle.png'), encodePng(goodSheet(), { c2pa: false }))
    const { errors } = checkAtlasDir(dir, { root, originals })
    expect(errors).toContain('assets/role/idle.png: the original has no C2PA manifest (caBX chunk)')
    expect(errors.some((e) => /the original's sha256 [0-9a-f]{64} is not in its provenance doc docs\/sprites\.md/.test(e))).toBe(true)
  })

})

describe('check-atlas --originals on atlases and original geometry', () => {
  it('refuses a committed atlas.json that is not the original divided by its factor', () => {
    const { root, originals, dir } = displayRepo()
    rewriteAtlas(dir, (atlas) => {
      atlas.actions.idle.footAnchor.y = 219
    })
    expect(checkAtlasDir(dir, { root, originals }).errors)
      .toContain('assets/role/atlas.json: the committed atlas.json is not the original\'s divided by its factors')
  })

  it('runs the geometric rules on the original sheet', () => {
    const { root, originals, dir } = displayRepo()
    const clipped = goodSheet()
    fill(clipped, [156, 140, 511, 440])
    writeFileSync(join(originals, 'assets', 'role', 'idle.png'), encodePng(clipped))
    expect(checkAtlasDir(dir, { root, originals }).errors).toContain('idle (original) frame 1 (f1): clipped at the right (margin 0 px < 4)')
  })

})

describe('check-atlas on display-size folders and scene layers', () => {
  it('refuses a small-cell sheet with no manifest entry', () => {
    const { dir } = folder(['idle'])
    rewriteAtlas(dir, (atlas) => {
      atlas.cell = { width: 256, height: 256 }
      atlas.actions.idle.frames = atlas.actions.idle.frames.map((f) => ({ ...f, x: f.x / 2, y: f.y / 2, width: 256, height: 256 }))
    })
    expect(checkAtlasDir(dir).errors).toEqual([`idle: a 256 px cell needs an entry in ${MANIFEST}`])
  })

  it('checks every committed display-size folder against its manifest entries', () => {
    for (const role of ['magos', 'lexmechanic', 'inquisitor', 'servitor', 'techmarine']) {
      expect(checkAtlasDir(join(ROOT, 'src', 'renderer', 'src', 'assets', 'antics', role), { role }).errors).toEqual([])
    }
  })

})

describe('check-atlas on corrupted PNGs', () => {
  it('reports a corrupted committed scene layer by name without throwing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'check-scene-corrupt-'))
    dirs.push(dir)
    const prop = canvas(32, 32)
    fill(prop, [8, 8, 20, 20], [40, 30, 28, 255])
    const png = encodePng(prop)
    const idat = png.indexOf('IDAT', 0, 'latin1')
    png.fill(0xff, idat + 6, idat + 20)
    writeFileSync(join(dir, 'crate.png'), png)
    const { errors } = checkSceneDir(dir, { theme: paneTheme() })
    expect(errors.some((e) => e.startsWith('crate.png: cannot be decoded ('))).toBe(true)
  })

  it('reports a corrupted original by name without throwing', () => {
    const { root, originals, dir } = displayRepo()
    const file = join(originals, 'assets', 'role', 'idle.png')
    const png = readFileSync(file)
    const idat = png.indexOf('IDAT', 0, 'latin1')
    png.fill(0xff, idat + 6, idat + 40)
    writeFileSync(file, png)
    const { errors } = checkAtlasDir(dir, { root, originals })
    expect(errors.some((e) => e.startsWith('assets/role/idle.png: the original cannot be decoded ('))).toBe(true)
  })
})

describe('check-atlas scene display sizes', () => {
  it('refuses a scene layer committed below its largest display size at 150 % DPI', () => {
    const root = mkdtempSync(join(tmpdir(), 'check-scene-size-'))
    dirs.push(root)
    mkdirSync(join(root, 'scene'), { recursive: true })
    const prop = canvas(40, 40)
    fill(prop, [10, 10, 30, 30], [40, 30, 28, 255])
    const buf = encodePng(prop, { c2pa: false })
    writeFileSync(join(root, 'scene', 'crate.png'), buf)
    const entry = (cssWidth) => ({
      path: 'scene/crate.png', provenance: 'docs/x.md', factor: 2, display: { cssWidth, cssHeight: cssWidth },
      original: { width: 80, height: 80 }, committed: { sha256: createHash('sha256').update(buf).digest('hex') }
    })
    mkdirSync(dirname(join(root, MANIFEST)), { recursive: true })
    writeFileSync(join(root, MANIFEST), JSON.stringify({ files: [entry(26)], atlases: [] }))
    expect(checkSceneDir(join(root, 'scene'), { root }).errors).toEqual([])
    writeFileSync(join(root, MANIFEST), JSON.stringify({ files: [entry(30)], atlases: [] }))
    expect(checkSceneDir(join(root, 'scene'), { root }).errors)
      .toEqual(['crate.png: 40x40 is below its largest display size at 150 % DPI (45x45; 30x30 CSS px)'])
  })
})

describe('the blurred-display contrast rule (contrast.mjs)', () => {
  const theme = paneTheme()
  const dark = [40, 30, 28, 255]

  /** A dark 64x64 prop layer with `paint` applied, drawn at its own size under the pane's 4 px blur. */
  function layer(paint) {
    const img = canvas(64, 64)
    fill(img, [0, 0, 63, 63], dark)
    paint(img)
    return { name: 'layer', img, sigma: theme.blurPx }
  }

  it('reads the Antics pane tint and blur, and refuses a tint that is not a --bg tint', () => {
    const css = (antics, blur = '4px') =>
      `--bg: #151211; --ink: #ece6da; --muted: #9c9284; --glass-bg-pane-antics: ${antics}; --glass-blur-antics: ${blur};`
    expect(paneTheme(css('rgba(21, 18, 17, 0.9)'))).toMatchObject({ pane: { a: 0.9 }, blurPx: 4 })
    expect(() => paneTheme(css('rgba(33, 27, 24, 0.9)'))).toThrow('--glass-bg-pane-antics is no longer a --bg tint')
    expect(() => paneTheme(css('rgba(21, 18, 17, 0.9)', '1em'))).toThrow('--glass-blur-antics is not a px length')
    expect(() => paneTheme('--bg: #151211;')).toThrow('styles.css has no --glass-bg-pane-antics')
    const styles = readFileSync(join(ROOT, 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    const alpha = Number(/--glass-bg-pane-antics:\s*rgba\(21, 18, 17, ([\d.]+)\);/.exec(styles)?.[1])
    expect(theme.pane).toEqual({ r: 21, g: 18, b: 17, a: alpha })
    expect(theme.blurPx).toBeLessThanOrEqual(4)
  })

  it('passes a lone 1 px white dot at a lighter tint: the blur spreads it below the limit', () => {
    const dot = layer((img) => fill(img, [32, 32, 32, 32], [255, 255, 255, 255]))
    const result = blurredDisplay([dot], theme, { a: 0.7 })
    expect(result.passes).toBe(true)
    expect(result.lightestAlpha).toBeLessThan(0.7)
    // Without the blur the same dot needs the old dark tint.
    expect(blurredDisplay([{ ...dot, sigma: 0 }], theme, { a: 0.7 }).passes).toBe(false)
  })

  it('fails a solid white 20 px block at the lighter tint: only the dark limit passes', () => {
    const block = layer((img) => fill(img, [20, 20, 39, 39], [255, 255, 255, 255]))
    expect(blurredDisplay([block], theme, { a: 0.7 }).passes).toBe(false)
    const { lightestAlpha } = blurredDisplay([block], theme)
    expect(lightestAlpha).toBeGreaterThanOrEqual(0.88)
    expect(blurredDisplay([block], theme, { a: lightestAlpha }).passes).toBe(true)
    expect(blurredDisplay([block], theme, { a: lightestAlpha - 0.01 }).passes).toBe(false)
  })

})

describe('the blurred-display contrast set', () => {
  const theme = paneTheme()

  it('composites a prop over the blurred backdrop\'s brightest colour, and counts the scrim and flat fills', () => {
    const backdrop = canvas(32, 32)
    fill(backdrop, [0, 0, 31, 31], [120, 90, 60, 255])
    const clear = canvas(32, 32)
    const result = blurredDisplay([{ name: 'backdrop', img: backdrop, sigma: 4, backdrop: true }, { name: 'clear', img: clear, sigma: 4 }], theme)
    expect(result.ground).toEqual({ r: 120, g: 90, b: 60 })
    expect(result.layers[1].brightest).toMatchObject({ r: 120, g: 90, b: 60 })
    const white = [{ name: 'fill', colour: { r: 255, g: 255, b: 255 } }]
    expect(blurredDisplay([], theme, { fills: white, a: 0.7 }).passes).toBe(false)
    expect(blurredDisplay([], theme, { fills: white, a: 0.7, scrim: 0.8 }).passes).toBe(true)
  })

  it('holds the committed contrast set (scene, actors, bubble fill) to --glass-bg-pane-antics, the lightest tint that passes', () => {
    const result = contrastSet({ theme })
    expect(result.passes).toBe(true)
    expect(result.lightestAlpha).toBe(theme.pane.a)
    expect(result.layers.map((l) => l.name)).toContain('bubble fill --antics-bubble')
  }, 60_000)
})

describe('check-atlas --scene', () => {
  const theme = paneTheme()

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
    expect(checkSceneDir(dir, { theme }).errors).toEqual([])
  })

  it('rejects an opaque prop, a missing C2PA manifest and a layer too bright for the glass pane', () => {
    const halfPane = { ...theme, pane: { ...theme.pane, a: 0.5 } }
    const prop = canvas(64, 64)
    fill(prop, [0, 0, 63, 63], [40, 30, 28, 255])
    const bright = canvas(64, 64)
    fill(bright, [20, 20, 43, 43], [255, 255, 255, 255])
    const dir = sceneDir({ 'crate.png': encodePng(prop, { c2pa: false }), 'lamp.png': encodePng(bright) })
    const { errors } = checkSceneDir(dir, { theme: halfPane })
    expect(errors[0]).toBe('crate.png: no C2PA manifest (caBX chunk); only unedited ImageGen output is accepted')
    expect(errors[1]).toBe('crate.png: a prop needs true alpha (corner alpha 255 > 2)')
    expect(errors[2]).toMatch(/^lamp\.png: too bright under the glass pane by the blurred-display rule \(lamp\.png: brightest blurred rgb\(255, 255, 255\)/)
  })

  it('prints each layer\'s brightest blurred colour with --max-luminance, which implies --scene', () => {
    const prop = canvas(32, 32)
    fill(prop, [8, 8, 9, 9], [30, 30, 30, 255])
    const dir = sceneDir({ 'gear.png': encodePng(prop) })
    for (const cli of [run(dir, '--scene', '--max-luminance'), run('--max-luminance', dir)]) {
      expect(cli.code).toBe(0)
      expect(cli.out).toMatch(/blurred-display rule under --glass-bg-pane-antics/)
      expect(cli.out).toMatch(/gear\.png: brightest blurred rgb\(\d+, \d+, \d+\), worst --muted \d+\.\d\d:1, lightest pane alpha 0/)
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
