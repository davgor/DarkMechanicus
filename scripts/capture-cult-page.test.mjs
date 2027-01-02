import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OUT,
  DEFAULT_VIEWPORTS,
  RECT_SELECTORS,
  STATE_DEADLINE_MS,
  buildManifest,
  captureFailures,
  captureName,
  capturePlan,
  electronEnv,
  parseArgs,
  parseViewport,
  parseViewports,
  previewBuildConfig,
  statesIn
} from './capture-cult-page.mjs'

const KNOWN = ['idle', 'shrine-html', 'petitions', 'dark']
const RECT = { x: 1, y: 2, width: 300, height: 200 }
const entry = { state: 'idle', viewport: { width: 1280, height: 800 }, file: 'idle@1280x800.png' }

describe('statesIn', () => {
  it('reads idle and every tested state from the source, in order, once each', () => {
    expect(statesIn("if (state === 'shrine-html' || state === 'petitions') x; state === 'shrine-html'; state.startsWith('order-all')"))
      .toEqual(['idle', 'shrine-html', 'petitions'])
  })

  it('finds the preview page’s real states, so a new state needs no script change', () => {
    const states = statesIn(readFileSync(resolve('preview/cults-page/page.tsx'), 'utf8'))
    expect(states).toEqual(expect.arrayContaining(['idle', 'dark', 'paused', 'petitions', 'inspector', 'watch', 'shrine-html', 'live']))
  })
})

describe('parseViewport(s)', () => {
  it('parses WIDTHxHEIGHT lists', () => {
    expect(parseViewport('1280x800')).toEqual({ width: 1280, height: 800 })
    expect(parseViewports('1280x800, 1920x1080')).toEqual([{ width: 1280, height: 800 }, { width: 1920, height: 1080 }])
  })

  it.each(['', '1280', '12x8', '1280x800x2', 'axb', undefined])('rejects %s', (value) => {
    expect(() => parseViewport(value)).toThrow(/WIDTHxHEIGHT/)
  })
})

describe('parseArgs', () => {
  it('defaults to every known state at 1280x800 and 1920x1080 into out/cult-captures with a 20 s deadline', () => {
    expect(parseArgs([], KNOWN)).toEqual({ out: resolve(DEFAULT_OUT), states: KNOWN, viewports: [...DEFAULT_VIEWPORTS], deadlineMs: 20_000 })
    expect(STATE_DEADLINE_MS).toBe(20_000)
  })

  it('takes --out, --states, --viewports and --deadline-ms, spaced or with =', () => {
    expect(parseArgs(['--out', 'x', '--states', 'idle,petitions,idle', '--viewports=1024x768', '--deadline-ms=500'], KNOWN)).toEqual({
      out: resolve('x'), states: ['idle', 'petitions'], viewports: [{ width: 1024, height: 768 }], deadlineMs: 500
    })
  })

  it('names an unknown state', () => {
    expect(() => parseArgs(['--states', 'idle,nope'], KNOWN)).toThrow(/Unknown state: nope/)
    expect(() => parseArgs(['--states', 'a,b'], KNOWN)).toThrow(/Unknown states: a, b/)
  })

  it.each([
    [['--states', ' , '], /comma-separated/],
    [['--bogus'], /Unknown argument: --bogus/],
    [['--out'], /--out takes a value/],
    [['--deadline-ms', '0'], /positive integer/],
    [['--viewports', '1280'], /WIDTHxHEIGHT/]
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv, KNOWN)).toThrow(message)
  })
})

describe('capturePlan', () => {
  it('captures each state at each viewport as <state>@<w>x<h>.png', () => {
    expect(captureName('idle', { width: 1280, height: 800 })).toBe('idle@1280x800.png')
    expect(capturePlan(['idle', 'petitions'], DEFAULT_VIEWPORTS).map((item) => item.file))
      .toEqual(['idle@1280x800.png', 'idle@1920x1080.png', 'petitions@1280x800.png', 'petitions@1920x1080.png'])
  })
})

describe('captureFailures', () => {
  const good = { ready: true, bytes: 100, empty: false, size: { width: 1280, height: 800 }, rects: { room: RECT, viewscreen: RECT, petitions: null }, errors: [] }

  it('passes a ready capture with room and viewscreen rects', () => {
    expect(captureFailures(entry, good)).toEqual([])
  })

  it('names the state of a capture that never became ready', () => {
    expect(captureFailures(entry, { ready: false, error: 'not ready within 20000 ms' }))
      .toEqual(['idle @ 1280x800: #root[data-ready] never appeared (not ready within 20000 ms)'])
    expect(captureFailures(entry, { ready: false })).toEqual(['idle @ 1280x800: #root[data-ready] never appeared'])
    expect(captureFailures(entry, undefined)).toEqual(['idle @ 1280x800: Electron reported nothing for this capture'])
  })

  it('fails an image of another size than the viewport', () => {
    expect(captureFailures(entry, { ...good, size: { width: 1024, height: 720 } })).toEqual(['idle @ 1280x800: the image is 1024x720, not 1280x800'])
  })

  it('fails an empty image, a missing rect and a page error', () => {
    expect(captureFailures(entry, { ...good, empty: true, rects: { room: null, viewscreen: { x: 1 } }, errors: ['boom'] })).toEqual([
      'idle @ 1280x800: capturePage() returned an empty image', 'idle @ 1280x800: no .cult-room rect',
      'idle @ 1280x800: no .cc-viewscreen-window rect', 'idle @ 1280x800: page error: boom'
    ])
  })
})

describe('buildManifest', () => {
  it('lists every planned capture with its rects, null where none was reported', () => {
    const plan = capturePlan(['idle'], [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }])
    const records = { 'idle@1280x800.png': { ready: true, ms: 5, size: { width: 1280, height: 800 }, rects: { room: RECT, viewscreen: RECT, petitions: RECT } } }
    expect(buildManifest(plan, records, ['x'])).toEqual({
      captures: [
        { state: 'idle', viewport: { width: 1280, height: 800 }, file: 'idle@1280x800.png', ready: true, ms: 5, size: { width: 1280, height: 800 }, rects: { room: RECT, viewscreen: RECT, petitions: RECT } },
        { state: 'idle', viewport: { width: 1920, height: 1080 }, file: 'idle@1920x1080.png', ready: false, ms: null, size: null, rects: { room: null, viewscreen: null, petitions: null } }
      ],
      failures: ['x']
    })
  })

  it('observes the room, viewscreen window and petitions', () => {
    expect(RECT_SELECTORS).toEqual({ room: '.cult-room', viewscreen: '.cc-viewscreen-window', petitions: '.cult-petitions' })
  })
})

describe('environment and build', () => {
  it('strips variables that would redirect Electron', () => {
    expect(electronEnv({ ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '-r x', DM_SESSION_TOKEN: 't', PATH: '/bin' })).toEqual({ PATH: '/bin' })
  })

  it('builds the cults-page preview from its own config', () => {
    const config = previewBuildConfig('/tmp/o')
    expect(config.root).toMatch(/preview[\\/]cults-page$/)
    expect(config.build.rollupOptions.input).toBe(join(config.root, 'page.html'))
    expect(config.build.outDir).toBe('/tmp/o')
  })
})
