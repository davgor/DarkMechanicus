/**
 * Captures the Cult page's preview states unattended: `node scripts/capture-cult-page.mjs [--out <dir>] [--states a,b]
 * [--viewports 1280x800,1920x1080]` builds `preview/cults-page` once with the repo's Vite, serves the built page, opens
 * each `?state=` at each viewport in the repo's own Electron (hidden offscreen windows, one temporary profile), waits for
 * `#root[data-ready]`, and writes `<out>/<state>@<w>x<h>.png` plus `<out>/manifest.json` with each capture's `.cult-room`,
 * `.cc-viewscreen-window` and `.cult-petitions` client rects. A state that never becomes ready within the deadline (20 s),
 * a page error, an empty image or one of another size than its viewport fails the run naming the state. The states are read from the preview page's own
 * source, so a state added to `preview/cults-page/page.tsx` needs no change here.
 */
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as capture from './previewCapture.mjs'

export { BUILD_LIMIT_MS, STATE_DEADLINE_MS, captureName, capturePlan, electronEnv, parseViewport, parseViewports } from './previewCapture.mjs'

const PREVIEW = join(capture.REPO, 'preview', 'cults-page')

export const DEFAULT_OUT = 'out/cult-captures'
export const DEFAULT_VIEWPORTS = Object.freeze([Object.freeze({ width: 1280, height: 800 }), Object.freeze({ width: 1920, height: 1080 })])
/** The elements whose client rects each capture records, by manifest key. */
export const RECT_SELECTORS = Object.freeze({ room: '.cult-room', viewscreen: '.cc-viewscreen-window', petitions: '.cult-petitions' })
/** Every state shows the room and its viewscreen; only some have petitions. */
const REQUIRED = { room: RECT_SELECTORS.room, viewscreen: RECT_SELECTORS.viewscreen }
const DEFAULTS = { out: DEFAULT_OUT, viewports: DEFAULT_VIEWPORTS }

export const statesIn = (source) => capture.statesIn(source, 'idle')
export const parseArgs = (argv, known) => capture.parseArgs(argv, known, DEFAULTS)
export const captureFailures = (entry, record) => capture.captureFailures(entry, record, REQUIRED)
export const buildManifest = (plan, records, failures) => capture.buildManifest({ plan, records, failures, selectors: RECT_SELECTORS })
export const previewBuildConfig = (outDir) => capture.previewBuildConfig(PREVIEW, outDir)

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await capture.runCapture({ name: 'cult-page', preview: PREVIEW, firstState: 'idle', defaults: DEFAULTS, selectors: RECT_SELECTORS, required: REQUIRED })
}
