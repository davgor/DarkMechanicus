import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { USAGE_CAPTURE } from './capture-usage-settings.mjs'
import { buildManifest, captureFailures, capturePlan, parseArgs, previewBuildConfig, statesIn } from './previewCapture.mjs'

const { preview, firstState, defaults, selectors, required } = USAGE_CAPTURE
const RECT = { x: 1, y: 2, width: 300, height: 200 }

describe('the Usage capture', () => {
  it('captures every state the preview page knows at a wide and a narrow width', () => {
    const known = statesIn(readFileSync(join(preview, 'page.tsx'), 'utf8'), firstState)
    expect([...known].sort()).toEqual(['days', 'dollars', 'empty', 'failed', 'folder', 'meters', 'no-reading', 'refresh-failed', 'tokens'])
    const { out, states, viewports } = parseArgs([], known, defaults)
    expect(out).toBe(resolve('out/usage-captures'))
    expect(capturePlan(states, viewports)).toHaveLength(18)
    expect(viewports).toEqual([{ width: 1440, height: 1600 }, { width: 1024, height: 1600 }])
  })

  it('fails a capture without the Usage section, and records its rect', () => {
    const [entry] = capturePlan(['dollars'], defaults.viewports)
    const record = { ready: true, ms: 5, bytes: 9, size: { width: 1440, height: 1600 }, rects: { usage: RECT } }
    expect(captureFailures(entry, record, required)).toEqual([])
    expect(captureFailures(entry, { ...record, rects: { usage: null } }, required)).toEqual(['dollars @ 1440x1600: no .usage-settings rect'])
    expect(buildManifest({ plan: [entry], records: { [entry.file]: record }, failures: [], selectors }).captures[0].rects).toEqual({ usage: RECT })
  })

  it('fails an image of another size than its viewport, naming both, whatever its file is called', () => {
    const [wide, narrow] = capturePlan(['dollars'], defaults.viewports)
    const record = { ready: true, ms: 5, bytes: 9, size: { width: 1024, height: 720 }, rects: { usage: RECT } }
    expect(captureFailures(wide, record, required)).toEqual(['dollars @ 1440x1600: the image is 1024x720, not 1440x1600'])
    expect(captureFailures(narrow, record, required)).toEqual(['dollars @ 1024x1600: the image is 1024x720, not 1024x1600'])
    expect(captureFailures(wide, { ...record, size: undefined }, required)).toEqual(['dollars @ 1440x1600: the image is of unknown size, not 1440x1600'])
    const manifest = buildManifest({ plan: [wide, narrow], records: { [wide.file]: record }, failures: [], selectors })
    expect(manifest.captures.map(({ size }) => size)).toEqual([{ width: 1024, height: 720 }, null])
  })

  it('opens its windows at another size on request, as a small desktop would', () => {
    expect(parseArgs(['--window', '1024x720'], ['dollars'], defaults)).toMatchObject({ window: { width: 1024, height: 720 }, viewports: defaults.viewports })
    expect(parseArgs([], ['dollars'], defaults).window).toBeUndefined()
    expect(() => parseArgs(['--window', 'small'], ['dollars'], defaults)).toThrow(/--window takes WIDTHxHEIGHT/)
  })

  it('builds its own preview page', () => {
    expect(previewBuildConfig(preview, '/tmp/o').build.rollupOptions.input).toBe(join(preview, 'page.html'))
  })
})
