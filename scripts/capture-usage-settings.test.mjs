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
    expect([...known].sort()).toEqual(['dollars', 'empty', 'failed', 'folder', 'meters', 'no-reading', 'tokens'])
    const { out, states, viewports } = parseArgs([], known, defaults)
    expect(out).toBe(resolve('out/usage-captures'))
    expect(capturePlan(states, viewports)).toHaveLength(14)
    expect(viewports.map(({ width }) => width)).toEqual([1440, 1024])
  })

  it('fails a capture without the Usage section, and records its rect', () => {
    const [entry] = capturePlan(['dollars'], defaults.viewports)
    const record = { ready: true, ms: 5, bytes: 9, rects: { usage: RECT } }
    expect(captureFailures(entry, record, required)).toEqual([])
    expect(captureFailures(entry, { ...record, rects: { usage: null } }, required)).toEqual(['dollars @ 1440x1500: no .usage-settings rect'])
    expect(buildManifest({ plan: [entry], records: { [entry.file]: record }, failures: [], selectors }).captures[0].rects).toEqual({ usage: RECT })
  })

  it('builds its own preview page', () => {
    expect(previewBuildConfig(preview, '/tmp/o').build.rollupOptions.input).toBe(join(preview, 'page.html'))
  })
})
