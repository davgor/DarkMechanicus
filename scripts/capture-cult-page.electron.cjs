/**
 * The Electron side of `capture-cult-page.mjs`: for each planned capture (a state at a viewport), a fresh hidden
 * offscreen window of that content size loads the preview URL, waits (up to the deadline) for `#root[data-ready]`,
 * reads the `.cult-room`, `.cc-viewscreen-window` and `.cult-petitions` client rects, then writes `capturePage()` to
 * `<out>/<state>@<w>x<h>.png`. Each record goes to the parent over IPC; the parent judges it. A parent that goes away
 * closes the IPC channel, and the app then quits, so it never outlives the run. With `emulated` in the config the page
 * has the viewport's size even where the desktop keeps its window smaller, and believes that its window has the focus,
 * which a hidden one never has, so `:focus` styles apply.
 *
 * The `shrine-*` states load their Shrine from `dm-shrine:`, which only main serves in the app; here the scheme is
 * registered as main registers it and answers with a fixture page or image, under the same CSP as the real handler.
 */
const { app, BrowserWindow, nativeImage, protocol } = require('electron')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')

const flag = process.argv.find((arg) => arg.startsWith('--capture-config='))
const config = JSON.parse(Buffer.from(flag.slice('--capture-config='.length), 'base64').toString('utf8'))

const send = (message) => process.send?.(message)
process.on('disconnect', () => app.exit(1))
// At scale 1 the page is exactly the requested size and the PNG the same on every host.
app.commandLine.appendSwitch('force-device-scale-factor', '1')

const SHRINE_SCHEME = 'dm-shrine'
/** As `src/shared/cults/shrine.ts` declares them. */
const SHRINE_HTML_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:"
const SHRINE_IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
protocol.registerSchemesAsPrivileged([{ scheme: SHRINE_SCHEME, privileges: { standard: true, secure: true } }])

const SHRINE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#15171b;color:#d69b4a;font:600 28px system-ui,sans-serif}
body{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px}
small{color:#8fa0b5;font-size:14px;font-weight:400}</style></head>
<body><div>Gerry's Shrine</div><small>A fixture page served by the capture harness</small></body></html>`

/** A 320×200 stand-in image: a dark field with a brass band. */
function shrineImage() {
  const width = 320
  const height = 200
  const bitmap = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) bitmap.set(y > 80 && y < 120 ? [74, 155, 214, 255] : [27, 23, 21, 255], (y * width + x) * 4)
  }
  return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG()
}

const READY = `document.querySelector('#root[data-ready]') !== null`
const OBSERVE = `(() => {
  const rect = (selector) => {
    const node = document.querySelector(selector)
    if (node === null) return null
    const { x, y, width, height } = node.getBoundingClientRect()
    return { x, y, width, height }
  }
  const selectors = ${JSON.stringify(config.selectors)}
  return JSON.stringify({
    rects: Object.fromEntries(Object.entries(selectors).map(([key, selector]) => [key, rect(selector)])),
    viewport: { width: window.innerWidth, height: window.innerHeight }
  })
})()`

function sleep(ms) {
  const { promise, resolve } = Promise.withResolvers()
  setTimeout(resolve, ms)
  return promise
}

function captureWindow({ width, height }) {
  return new BrowserWindow({
    show: false, width, height, paintWhenInitiallyHidden: true, useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  })
}

async function waitForReady(window) {
  const deadline = Date.now() + config.deadlineMs
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(READY, true).catch(() => false)) return true
    await sleep(100)
  }
  return false
}

/** Has every page the window then loads measure exactly `viewport` and believe it is focused. Without a page, the window never answers the commands. */
async function emulate({ webContents }, { width, height }) {
  await webContents.loadURL('about:blank')
  webContents.debugger.attach()
  await webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
}

/** The page as a PNG. `capturePage()` is as large as the window, so an emulated viewport is read through the debugger. */
async function pagePng({ webContents }) {
  if (!config.emulated) return (await webContents.capturePage()).toPNG()
  const { data } = await webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })
  return Buffer.from(data, 'base64')
}

/** The real size of a PNG, from its header; null for no image. */
const pngSize = (png) => (png.length < 24 ? null : { width: png.readUInt32BE(16), height: png.readUInt32BE(20) })

async function capture({ state, viewport, file }) {
  const startedAt = Date.now()
  const window = captureWindow(config.windowSize ?? viewport)
  const errors = []
  window.webContents.on('console-message', (event) => { if (event.level === 'error') errors.push(event.message) })
  window.webContents.on('render-process-gone', (_event, details) => errors.push(`renderer gone: ${details.reason}`))
  try {
    if (config.emulated) await emulate(window, viewport)
    const loaded = window.loadURL(`${config.base}?state=${encodeURIComponent(state)}`).then(() => null, (error) => error.message)
    if (!(await waitForReady(window))) {
      const failedLoad = await Promise.race([loaded, sleep(0)])
      return { state, viewport, file, ready: false, ms: Date.now() - startedAt, error: failedLoad ?? `not ready within ${config.deadlineMs} ms` }
    }
    const observed = JSON.parse(await window.webContents.executeJavaScript(OBSERVE, true))
    const png = await pagePng(window)
    const empty = png.length === 0
    if (!empty) writeFileSync(join(config.out, file), png)
    return {
      state, viewport, file, ready: true, ms: Date.now() - startedAt, empty, bytes: png.length, size: pngSize(png),
      rects: observed.rects, pageViewport: observed.viewport, errors
    }
  } finally {
    window.destroy()
  }
}

app.whenReady().then(async () => {
  protocol.handle(SHRINE_SCHEME, (request) => {
    const { pathname } = new URL(request.url)
    // The preview's html shrine is revision 7; any other revision is its image.
    if (pathname.endsWith('/7')) {
      return new Response(SHRINE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SHRINE_HTML_CSP } })
    }
    return new Response(shrineImage(), { headers: { 'content-type': 'image/png', 'content-security-policy': SHRINE_IMAGE_CSP } })
  })
  send({ type: 'started', electron: process.versions.electron })
  for (const entry of config.plan) send({ type: 'capture', record: await capture(entry) })
  send({ type: 'done' })
  app.exit(0)
}).catch((error) => {
  send({ type: 'fatal', error: error instanceof Error ? error.stack ?? error.message : String(error) })
  app.exit(1)
})

app.on('window-all-closed', () => { /* captures open one at a time; the run quits on its own when done. */ })
