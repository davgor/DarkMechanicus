/**
 * Captures Settings → Usage unattended: `node scripts/capture-usage-settings.mjs [--out <dir>] [--states a,b]
 * [--viewports 1440x1500,1024x1500]` builds `preview/usage` (the real Settings screen over invented data) and captures each
 * of its states in the repo's own Electron, as `capture-cult-page.mjs` does for the Cult page: `<state>@<w>x<h>.png` plus
 * `manifest.json`, failing on a state that never becomes ready, a page error, an empty image or one of another size
 * than its viewport. The narrow width is the app window's minimum; both are taller than a usual window so that one image
 * holds the whole section, and taller than a CI runner's desktop, so the viewport is emulated: `--window 1024x720` opens
 * the windows as small as such a desktop does, and the images keep their size.
 */
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPO, runCapture } from './previewCapture.mjs'

const SELECTORS = { usage: '.usage-settings' }

/** What this run captures, for `runCapture`. */
export const USAGE_CAPTURE = Object.freeze({
  name: 'usage-settings',
  preview: join(REPO, 'preview', 'usage'),
  firstState: 'dollars',
  defaults: { out: 'out/usage-captures', viewports: [{ width: 1440, height: 1500 }, { width: 1024, height: 1500 }] },
  selectors: SELECTORS,
  required: SELECTORS,
  // A viewport taller than the desktop, and the reset the `meters` state shows, which needs a focused meter.
  emulated: true
})

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await runCapture(USAGE_CAPTURE)
