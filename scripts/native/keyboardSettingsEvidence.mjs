/**
 * Captures Settings → Keyboard and the shortcut help overlay in the built app, on macOS or Windows (DM-1356):
 *
 *   npm run build && node scripts/native/keyboardSettingsEvidence.mjs [--out <dir>]
 *
 * The app runs from the built sources with a temporary profile and `DARKMECHANICUS_HOME`, so it holds no person's
 * data. Real key events (CDP `Input.dispatchKeyEvent`) press the shortcuts. In one launch it opens the help, follows
 * "Change keys…", shows the recorder listening, a reserved key refused and a clash offering Move, then gives
 * "Show keyboard shortcuts" a new key and removes the old one; a second launch on the same profile checks that only
 * the new key opens the help. Each step is checked in the page before its `<out>/NN-<state>.png`; `<out>/verdict.json`
 * lists the steps. Exits 1 unless all passed.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUILT_MAIN = join(REPO, 'out', 'main', 'index.js')
const MAC = process.platform === 'darwin'
const VIEWPORT = { width: 1280, height: 800 }
const NARROW = { width: 760, height: 700 }
const LAUNCH_LIMIT_MS = 60_000
const STEP_LIMIT_MS = 15_000
/** The shell's session variables and the switches that change how Electron starts. */
const SCRUBBED_ENV = /^(?:OMP_.*|PI_.*|DM_.*|DARKMECHANICUS_.*|ELECTRON_.*|NODE_OPTIONS)$/i

/** CDP modifier bits. */
const ALT = 1
const CTRL = 2
const COMMAND = MAC ? 4 : CTRL
const KEYS = {
  help: { key: '/', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: COMMAND },
  copy: { key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: COMMAND },
  settings: { key: ',', code: 'Comma', windowsVirtualKeyCode: 188, modifiers: COMMAND },
  newHelp: { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, modifiers: COMMAND | ALT },
  escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, modifiers: 0 }
}
const LABELS = MAC ? { help: '⌘/', copy: '⌘C', newHelp: '⌥⌘J' } : { help: 'Ctrl+/', copy: 'Ctrl+C', newHelp: 'Ctrl+Alt+J' }

function outDir(argv) {
  if (argv.length === 0) return join(REPO, 'out', 'keyboard-evidence')
  if (argv.length === 2 && argv[0] === '--out') return resolve(argv[1])
  throw new Error('Usage: node scripts/native/keyboardSettingsEvidence.mjs [--out <dir>]')
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

/** The Electron entry: the built main process, told to quit over IPC (or when this script goes away). */
function wrapperSource() {
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  return [
    `const { app } = require('electron')`,
    `app.setAppPath(${JSON.stringify(REPO)})`,
    `app.setVersion(${JSON.stringify(version)})`,
    `process.on('disconnect', () => app.quit())`,
    `process.on('message', (message) => { if (message === 'quit') app.quit() })`,
    `require(${JSON.stringify(BUILT_MAIN)})`,
    ''
  ].join('\n')
}

async function until(what, limitMs, condition) {
  const end = Date.now() + limitMs
  for (;;) {
    const value = await condition()
    if (value) return value
    if (Date.now() > end) throw new Error(`${what}: not within ${limitMs / 1000} s`)
    await delay(100)
  }
}

/** A CDP connection to the app's one page. */
async function connect(port) {
  const target = await until('the app window', LAUNCH_LIMIT_MS, async () => {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json(), () => [])
    return list.find((entry) => entry.type === 'page' && entry.url.includes('/renderer/index.html'))
  })
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  const pending = new Map()
  let next = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const settle = pending.get(message.id)
    pending.delete(message.id)
    settle?.(message)
  }
  const call = async (method, params = {}) => {
    const id = ++next
    const { error, result } = await new Promise((done) => {
      pending.set(id, done)
      socket.send(JSON.stringify({ id, method, params }))
    })
    if (error) throw new Error(`${method}: ${error.message}`)
    return result
  }
  return { socket, call }
}

/**
 * Records in the page, from as early as the connection allows: every keydown (with `defaultPrevented` once its dispatch
 * ended), each keydown listener added to the window, and when the sidebar footer was first in the DOM.
 */
const PROBE = `(() => {
  if (window.__keyProbe) return
  const probe = window.__keyProbe = { installedAt: performance.now(), readyState: document.readyState, footerAt: null, keydowns: [], listeners: [] }
  const add = window.addEventListener
  add.call(window, 'keydown', (e) => {
    const seen = { at: performance.now(), code: e.code, key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, repeat: e.repeat, composing: e.isComposing, trusted: e.isTrusted, target: e.target?.nodeName ?? null }
    probe.keydowns.push(seen)
    setTimeout(() => { seen.defaultPrevented = e.defaultPrevented })
  }, true)
  window.addEventListener = function (type, ...rest) {
    if (type === 'keydown') probe.listeners.push({ at: performance.now(), capture: rest[1] === true })
    return add.call(this ?? window, type, ...rest)
  }
  new MutationObserver((_, observer) => {
    if (document.querySelector('.footer-link') === null) return
    probe.footerAt = performance.now()
    observer.disconnect()
  }).observe(document, { childList: true, subtree: true })
})()`

/** What the page is showing and what the probe saw, as of now. */
const PAGE_STATE = `({
  now: performance.now(),
  userAgent: navigator.userAgent,
  readyState: document.readyState,
  hasFocus: document.hasFocus(),
  visibility: document.visibilityState,
  paints: performance.getEntriesByType('paint').map(({ name, startTime }) => ({ name, startTime })),
  activeElement: document.activeElement && { tag: document.activeElement.nodeName, id: document.activeElement.id, class: document.activeElement.className, text: document.activeElement === document.body ? '' : document.activeElement.textContent.slice(0, 80) },
  dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) => ({ modal: d.getAttribute('aria-modal'), text: d.textContent.slice(0, 300) })),
  probe: window.__keyProbe
})`

/** This script's own capture listener (`PROBE`). */
const PROBE_LISTENERS = 1

/**
 * The window's keydown listeners, as Chromium lists them. React adds the app's one, and every command's handler before
 * it, in the effects that run after the commit that puts the footer in the DOM; a key pressed between the two is lost.
 */
async function windowKeyListeners(call) {
  const { result } = await call('Runtime.evaluate', { expression: 'window' })
  const { listeners } = await call('DOMDebugger.getEventListeners', { objectId: result.objectId })
  return listeners.filter(({ type }) => type === 'keydown')
}

/** The page's controls: every check reads the real DOM, every key and click is a real input event. */
function pageDriver({ call }, out, steps) {
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const shows = (what, expression) => until(what, STEP_LIMIT_MS, () => evaluate(`Boolean(${expression})`))
  const resize = ({ width, height }) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  /** The page's state and its window keydown listeners, as Chromium lists them. */
  const inspect = async () => {
    const listeners = await windowKeyListeners(call)
    return { ...await evaluate(PAGE_STATE), windowKeydownListeners: listeners.map(({ useCapture }) => ({ useCapture })) }
  }
  const capture = async (file) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(out, file), Buffer.from(data, 'base64'))
  }
  return {
    evaluate,
    shows,
    resize,
    inspect,
    capture,
    call,
    listening: () => until("the app's key listener", STEP_LIMIT_MS, async () => (await windowKeyListeners(call)).filter(({ useCapture }) => useCapture).length > PROBE_LISTENERS),
    async press(key) {
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    },
    /** Clicks the button with this accessible name (or text) at its centre. */
    async click(name) {
      const find = `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === ${JSON.stringify(name)})`
      await shows(`the button ${name}`, find)
      const point = await evaluate(`(() => { const b = ${find}; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
    },
    async shot(state, viewport = VIEWPORT) {
      await resize(viewport)
      await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
      const file = `${String(steps.length + 1).padStart(2, '0')}-${state}-${process.platform}.png`
      await capture(file)
      steps.push({ state, file, viewport })
      console.log(`captured ${file}`)
      await resize(VIEWPORT)
    }
  }
}

/** Starts the app on the profile, runs `work` with its page, and quits it; an app that will not quit is killed by its pid. */
async function withApp({ root, out, steps, diagnosis }, work) {
  const port = await freePort()
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !SCRUBBED_ENV.test(key))), DARKMECHANICUS_HOME: join(root, 'home') }
  const child = spawn(createRequire(import.meta.url)('electron'),
    [join(root, 'app.cjs'), `--remote-debugging-port=${port}`, `--user-data-dir=${join(root, 'user-data')}`],
    { cwd: REPO, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000) })
  const exited = once(child, 'exit')
  let connection
  let page
  try {
    connection = await connect(port)
    page = pageDriver(connection, out, steps)
    await page.evaluate(PROBE)
    await page.resize(VIEWPORT)
    if (work !== earlyPress) await page.shows('the sidebar footer', SETTINGS_LINK)
    await work(page, diagnosis)
  } catch (error) {
    await recordFailure(page, diagnosis).catch((failure) => { diagnosis.push({ when: 'failed step', unreadable: String(failure) }) })
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`, { cause: error })
  } finally {
    connection?.socket.close()
    if (child.connected) child.send('quit')
    const quit = await Promise.race([exited.then(() => true), delay(15_000, false, { ref: false })])
    if (!quit) child.kill('SIGKILL')
    await exited
  }
}

/** The page as the failed step left it: its state in the verdict and `failed-<platform>.png`. */
async function recordFailure(page, diagnosis) {
  if (page === undefined) return
  diagnosis.push({ when: 'failed step', ...await page.inspect() })
  await page.capture(`failed-${process.platform}.png`)
}

const SETTINGS_LINK = `[...document.querySelectorAll('.footer-link')].find((b) => b.textContent.trim() === 'Settings')`
const HELP = `document.querySelector('[role="dialog"] .shortcut-help-group')`
/** Whether the row of "Show keyboard shortcuts" shows exactly these keys. */
const helpKeys = (...labels) => `[...document.querySelectorAll('.keyboard-command')].some((row) => row.textContent.startsWith('Show keyboard shortcuts') && [...row.querySelectorAll('kbd')].map((key) => key.textContent).join(' ') === ${JSON.stringify(labels.join(' '))})`
const text = (selector) => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '')`

/** DIAGNOSIS: the key pressed the moment the footer enters the DOM, then again once the app listens for keys. */
async function earlyPress(page, diagnosis) {
  await page.evaluate(`new Promise((done) => { const look = () => ${SETTINGS_LINK} ? (observer.disconnect(), done()) : undefined; const observer = new MutationObserver(look); observer.observe(document, { childList: true, subtree: true }); look() })`)
  await page.press(KEYS.help)
  await delay(1_500)
  diagnosis.push({ when: 'pressed as the footer appeared', opened: await page.evaluate(`Boolean(${HELP})`), ...await page.inspect() })
  if (await page.evaluate(`Boolean(${HELP})`)) return
  await page.press(KEYS.help)
  await delay(500)
  diagnosis.push({ when: 'second press, nothing else changed', opened: await page.evaluate(`Boolean(${HELP})`), keydowns: await page.evaluate('window.__keyProbe.keydowns') })
}

/** DIAGNOSIS: a key added and the old one removed `wait` ms later, without waiting for the new key to show. */
async function quickRemove(page, diagnosis) {
  await page.listening()
  await page.press(KEYS.settings)
  const row = `[...document.querySelectorAll('.keyboard-command')].find((r) => r.textContent.startsWith('Show keyboard shortcuts'))`
  await page.shows('the help row', row)
  await page.evaluate(`(() => {
    const log = window.__rowLog = []
    const look = () => { const t = ${row}?.querySelector('.keyboard-keys, .keyboard-no-key')?.textContent; if (t !== log.at(-1)?.keys) log.push({ at: performance.now(), keys: t }) }
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true })
    addEventListener('click', (e) => log.push({ at: performance.now(), click: e.target.closest('button')?.getAttribute('aria-label') ?? e.target.nodeName, keys: log.findLast((entry) => 'keys' in entry)?.keys }), true)
    addEventListener('keydown', (e) => log.push({ at: performance.now(), keydown: e.code, keys: log.findLast((entry) => 'keys' in entry)?.keys }), true)
    look()
  })()`)
  for (let wait = 0; wait < 16; wait++) {
    await page.evaluate('void (window.__rowLog.length = 0)')
    await page.click('Add key to Show keyboard shortcuts')
    await page.shows('the recorder', `document.querySelector('.keyboard-recording')`)
    await page.press(KEYS.newHelp)
    await delay(wait)
    await page.click(`Remove ${LABELS.help} from Show keyboard shortcuts`)
    await delay(400)
    diagnosis.push({ when: 'quick remove', wait, left: await page.evaluate(`${row}.querySelector('.keyboard-keys, .keyboard-no-key').textContent`), log: await page.evaluate('window.__rowLog') })
    await page.click('Reset Show keyboard shortcuts')
    await page.shows('the row reset', `${row}.querySelector('.keyboard-keys')?.textContent === ${JSON.stringify(`${LABELS.help}×`)}`)
  }
}

async function firstLaunch(page) {
  await page.listening()
  await page.press(KEYS.help)
  await page.shows('the help overlay', HELP)
  await page.shows('the installed help key', `${text('[role="dialog"]')}.includes(${JSON.stringify(LABELS.help)})`)
  await page.shot('help-overlay')
  await page.click('Change keys…')
  await page.shows('Settings at Keyboard', `!${HELP} && document.activeElement?.id === 'settings-keyboard'`)
  await page.shows('the Keyboard heading in view', `(() => { const y = document.getElementById('settings-keyboard').getBoundingClientRect().y; return y >= 0 && y < innerHeight / 2 })()`)
  await page.shot('settings-keyboard')
  await page.click('Add key to Command palette')
  await page.shows('the recorder', `${text('.keyboard-recording')}.includes('Esc cancels')`)
  await page.shot('recording')
  await page.press(KEYS.copy)
  await page.shows('the refusal', `${text('.keyboard-notice [role="alert"]')} === ${JSON.stringify(`${LABELS.copy} is reserved for Copy.`)}`)
  await page.shot('refused-reserved')
  await page.shot('refused-reserved-narrow', NARROW)
  await page.click('Add key to New chat')
  await page.press(KEYS.help)
  await page.shows('Move for a clash', `!${HELP} && ${text('.keyboard-notice button')} === 'Move from Show keyboard shortcuts'`)
  await page.shot('clash-offers-move')
  await page.click('Add key to Show keyboard shortcuts')
  await page.press(KEYS.newHelp)
  // A removal is built from the keys the row shows, so the new key must show first, as a person would see it.
  await page.shows('both keys', helpKeys(LABELS.help, LABELS.newHelp))
  await page.click(`Remove ${LABELS.help} from Show keyboard shortcuts`)
  await page.shows('the rebound row', helpKeys(LABELS.newHelp))
  await page.shot('rebound')
}

/**
 * The same profile after a restart: only the new key opens the help. Until main answers with the saved keymap the
 * catalog keys are installed, so Settings (whose key did not change) must show the saved keys first.
 */
async function secondLaunch(page) {
  await page.listening()
  await page.press(KEYS.settings)
  await page.shows('the saved keys in Settings', helpKeys(LABELS.newHelp))
  await page.press(KEYS.help)
  await delay(500)
  if (await page.evaluate(`Boolean(${HELP})`)) throw new Error('The removed key still opens the help after a restart')
  await page.press(KEYS.newHelp)
  await page.shows('the help on the new key', `${HELP} && ${text('[role="dialog"]')}.includes(${JSON.stringify(LABELS.newHelp)})`)
  await page.shot('help-after-restart')
  await page.press(KEYS.escape)
  await page.shows('the help closed', `!${HELP}`)
  await page.click('Reset all keys')
  await page.shows('the confirmation', `${text('[role="dialog"]')}.includes('Reset all keys?')`)
  await page.shot('reset-all-confirmation')
}

async function main() {
  const out = outDir(process.argv.slice(2))
  if (!existsSync(BUILT_MAIN)) throw new Error('Build the app first: npm run build')
  mkdirSync(out, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'dm-keyboard-evidence-'))
  mkdirSync(join(root, 'home'))
  writeFileSync(join(root, 'app.cjs'), wrapperSource())
  const session = { root, out, steps: [], diagnosis: [] }
  let problem = null
  try {
    await withApp(session, firstLaunch)
    await withApp(session, secondLaunch)
    for (const [index, experiment] of [earlyPress, earlyPress, earlyPress, quickRemove].entries()) {
      const own = join(root, `experiment-${index}`)
      mkdirSync(join(own, 'home'), { recursive: true })
      writeFileSync(join(own, 'app.cjs'), wrapperSource())
      await withApp({ ...session, root: own }, experiment)
    }
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error)
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  writeFileSync(join(out, 'verdict.json'), `${JSON.stringify({ platform: process.platform, passed: problem === null, problem, steps: session.steps, diagnosis: session.diagnosis }, null, 2)}\n`)
  if (problem !== null) throw new Error(problem)
  console.log(`All ${session.steps.length} states passed; images in ${out}`)
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
