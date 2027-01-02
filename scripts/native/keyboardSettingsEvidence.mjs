/**
 * Captures Settings → Keyboard and the shortcut help overlay in the built app, on macOS or Windows (DM-1356):
 *
 *   npm run build && node scripts/native/keyboardSettingsEvidence.mjs [--out <dir>]
 *
 * The app runs from the built sources with a temporary profile and `DARKMECHANICUS_HOME`, so it holds no person's
 * data. Real key events (CDP `Input.dispatchKeyEvent`) press the shortcuts. In one launch it opens the help, follows
 * "Change keys…", checks that recording a key moves no control at either width and that a click on a key's × while its
 * row records removes that key, shows the recorder listening, a reserved key refused and a clash offering Move, then gives
 * "Show keyboard shortcuts" a new key and in the same breath removes a key of another command, before the new key is
 * saved or shown, checks the row keeps the new key, and removes its old one; a second launch on the same profile checks that only the new key opens the
 * help. Each step is checked in the page before its `<out>/NN-<state>.png`; `<out>/verdict.json`
 * lists the steps; a failed step leaves `failed-<platform>.png` and what the page showed. Exits 1 unless all passed.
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
const LABELS = MAC
  ? { help: '⌘/', copy: '⌘C', newHelp: '⌥⌘J', palette: '⌘K', privacy: '⌥⌘P' }
  : { help: 'Ctrl+/', copy: 'Ctrl+C', newHelp: 'Ctrl+Alt+J', palette: 'Ctrl+K', privacy: 'Ctrl+Alt+P' }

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

/** What the page is showing, for a step that failed. */
const PAGE_STATE = `({
  userAgent: navigator.userAgent,
  readyState: document.readyState,
  hasFocus: document.hasFocus(),
  visibility: document.visibilityState,
  paints: performance.getEntriesByType('paint').map(({ name, startTime }) => ({ name, startTime })),
  activeElement: document.activeElement && { tag: document.activeElement.nodeName, id: document.activeElement.id, class: document.activeElement.className, text: document.activeElement === document.body ? '' : document.activeElement.textContent.slice(0, 80) },
  dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) => ({ modal: d.getAttribute('aria-modal'), text: d.textContent.slice(0, 300) }))
})`

/**
 * The window's keydown listeners, as Chromium lists them. React adds the app's one, and every command's handler before
 * it, in the layout effects of the commit that puts the footer in the DOM.
 */
async function windowKeyListeners(call) {
  const { result } = await call('Runtime.evaluate', { expression: 'window' })
  const { listeners } = await call('DOMDebugger.getEventListeners', { objectId: result.objectId })
  return listeners.filter(({ type }) => type === 'keydown')
}

/** The mouse events of one click at a point. */
const clickEvents = (point) => ['mousePressed', 'mouseReleased'].map((type) => ({ type, ...point, button: 'left', clickCount: 1 }))

/** The key and mouse input of the page: every key and click is a real input event. */
function pageInput(call, evaluate, shows) {
  /** The centre of the button with this accessible name (or text), scrolled into view. */
  const centreOf = async (name) => {
    const find = `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === ${JSON.stringify(name)})`
    await shows(`the button ${name}`, find)
    return evaluate(`(() => { const b = ${find}; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  }
  return {
    async press(key) {
      await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
    },
    /** Clicks the button with this accessible name (or text) at its centre. */
    async click(name) {
      for (const event of clickEvents(await centreOf(name))) await call('Input.dispatchMouseEvent', event)
    },
    /**
     * Presses the key and clicks the button with nothing in between: the four input events are sent together, so the
     * click arrives before the page has answered the key, let alone redrawn for it.
     */
    async pressThenClick(key, name) {
      const point = await centreOf(name)
      await Promise.all([
        call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key }),
        call('Input.dispatchKeyEvent', { type: 'keyUp', ...key }),
        ...clickEvents(point).map((event) => call('Input.dispatchMouseEvent', event))
      ])
    }
  }
}

/** The page's controls: every check reads the real DOM. */
function pageDriver({ call }, out, steps) {
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const shows = (what, expression) => until(what, STEP_LIMIT_MS, () => evaluate(`Boolean(${expression})`))
  const resize = ({ width, height }) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const capture = async (file) => {
    const { data } = await call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(out, file), Buffer.from(data, 'base64'))
  }
  return {
    evaluate,
    shows,
    resize,
    capture,
    ...pageInput(call, evaluate, shows),
    listening: () => until("the app's key listener", STEP_LIMIT_MS, async () => (await windowKeyListeners(call)).some(({ useCapture }) => useCapture)),
    async shot(state, viewport = VIEWPORT) {
      await resize(viewport)
      await evaluate(FRAMES)
      const file = `${String(steps.length + 1).padStart(2, '0')}-${state}-${process.platform}.png`
      await capture(file)
      steps.push({ state, file, viewport })
      console.log(`captured ${file}`)
      await resize(VIEWPORT)
    }
  }
}

/** Starts the app on the profile, runs `work` with its page, and quits it; an app that will not quit is killed by its pid. */
async function withApp(session, work) {
  const { root, out, steps } = session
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
    await page.resize(VIEWPORT)
    await page.shows('the sidebar footer', SETTINGS_LINK)
    await work(page)
  } catch (error) {
    session.failedPage = await recordFailure(page).catch((failure) => `unreadable: ${String(failure)}`)
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`, { cause: error })
  } finally {
    connection?.socket.close()
    if (child.connected) child.send('quit')
    const quit = await Promise.race([exited.then(() => true), delay(15_000, false, { ref: false })])
    if (!quit) child.kill('SIGKILL')
    await exited
  }
}

/** The page as the failed step left it: its state, for the verdict, and `failed-<platform>.png`. */
async function recordFailure(page) {
  if (page === undefined) return null
  await page.capture(`failed-${process.platform}.png`)
  return page.evaluate(PAGE_STATE)
}

const SETTINGS_LINK = `[...document.querySelectorAll('.footer-link')].find((b) => b.textContent.trim() === 'Settings')`
const HELP = `document.querySelector('[role="dialog"] .shortcut-help-group')`
/** Whether the row of "Show keyboard shortcuts" shows exactly these keys. */
const helpKeys = (...labels) => `[...document.querySelectorAll('.keyboard-command')].some((row) => row.textContent.startsWith('Show keyboard shortcuts') && [...row.querySelectorAll('kbd')].map((key) => key.textContent).join(' ') === ${JSON.stringify(labels.join(' '))})`
/** Whether the row of "Command palette" still shows its first key. */
const paletteHasKey = `[...document.querySelectorAll('.keyboard-command')].some((row) => row.textContent.startsWith('Command palette') && row.querySelector('kbd')?.textContent === ${JSON.stringify(LABELS.palette)})`
const text = (selector) => `(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '')`

const RECORDER = `${text('.keyboard-recording')}.includes('Esc cancels')`
const FRAMES = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))'
/** Where every control of the Keyboard section is, from the section's corner, in document order. */
const CONTROLS = `(() => {
  const origin = document.querySelector('.keyboard-settings').getBoundingClientRect()
  return [...document.querySelectorAll('.keyboard-settings button, .keyboard-settings input')].map((control) => {
    const r = control.getBoundingClientRect()
    return { name: control.getAttribute('aria-label') ?? control.textContent.trim(), at: [r.x - origin.x, r.y - origin.y, r.width, r.height].map(Math.round).join(' ') }
  })
})()`
/** What is wrong with the recorder's words: cut short, or lying over a control. Empty when nothing is. */
const RECORDER_WORDS = `(() => {
  const words = document.querySelector('.keyboard-recording')
  const w = words.getBoundingClientRect()
  const under = [...document.querySelectorAll('.keyboard-settings button, .keyboard-settings input')].filter((control) => {
    const r = control.getBoundingClientRect()
    return r.left < w.right && w.left < r.right && r.top < w.bottom && w.top < r.bottom
  })
  return [
    ...(w.width === 0 || words.scrollWidth > words.clientWidth ? ['the words are cut short'] : []),
    ...under.map((control) => 'the words cover ' + (control.getAttribute('aria-label') ?? control.textContent.trim()))
  ]
})()`

/** The controls that are somewhere else in `now` than in `before`. */
function moved(before, now, when) {
  const names = before.flatMap(({ name, at }, index) => (now[index]?.at === at ? [] : [`${name} (${at} → ${now[index]?.at})`]))
  if (before.length !== now.length) names.push(`${before.length} controls became ${now.length}`)
  return names.length === 0 ? [] : [`${when}: ${names.length} controls moved, first ${names.slice(0, 3).join('; ')}`]
}

/** Recording a key for `command` at this width: no control may move when it starts or ends, and its words must read. */
async function recordingMoves(page, viewport, command) {
  const where = `${command} at ${viewport.width} px`
  await page.resize(viewport)
  await page.evaluate(FRAMES)
  const before = await page.evaluate(CONTROLS)
  await page.click(`Add key to ${command}`)
  await page.shows('the recorder', RECORDER)
  const during = (await page.evaluate(CONTROLS)).map((control) => ({ ...control, name: control.name.replace('Cancel adding a key to', 'Add key to') }))
  const words = (await page.evaluate(RECORDER_WORDS)).map((problem) => `${where}: ${problem}`)
  await page.press(KEYS.escape)
  await page.shows('the recorder closed', `!document.querySelector('.keyboard-recording')`)
  const after = await page.evaluate(CONTROLS)
  return [...moved(before, during, `Recording for ${where}`), ...words, ...moved(before, after, `After recording for ${where}`)]
}

/** A real click on a key's × while its row records must remove that key: the button may not move under the pointer. */
async function removeWhileRecording(page, command, label) {
  const hasKey = `[...document.querySelectorAll('.keyboard-command')].some((row) => row.textContent.startsWith(${JSON.stringify(command)}) && row.querySelector('kbd'))`
  await page.click(`Add key to ${command}`)
  await page.shows('the recorder', RECORDER)
  await page.click(`Remove ${label} from ${command}`)
  await delay(1_000)
  return (await page.evaluate(hasKey)) ? [`A click on × of ${label} while ${command} records did not remove the key`] : []
}

async function checkRecordingLayout(page) {
  const problems = []
  for (const viewport of [VIEWPORT, NARROW]) {
    for (const command of ['Command palette', 'Next agent tab']) problems.push(...await recordingMoves(page, viewport, command))
  }
  await page.resize(VIEWPORT)
  problems.push(...await removeWhileRecording(page, 'Toggle private details', LABELS.privacy))
  if (problems.length > 0) throw new Error(`Recording a key moves controls:\n${problems.join('\n')}`)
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
  await checkRecordingLayout(page)
  await page.click('Add key to Command palette')
  await page.shows('the recorder', RECORDER)
  await page.shot('recording')
  await page.shot('recording-narrow', NARROW)
  await page.press(KEYS.copy)
  await page.shows('the refusal', `${text('.keyboard-notice [role="alert"]')} === ${JSON.stringify(`${LABELS.copy} is reserved for Copy.`)}`)
  await page.shot('refused-reserved')
  await page.shot('refused-reserved-narrow', NARROW)
  await page.click('Add key to New chat')
  await page.press(KEYS.help)
  await page.shows('Move for a clash', `!${HELP} && ${text('.keyboard-notice button')} === 'Move from Show keyboard shortcuts'`)
  await page.shot('clash-offers-move')
  await page.click('Add key to Show keyboard shortcuts')
  await page.shows('the recorder', RECORDER)
  // A key of the row above is removed before the new key has been saved or shown: the removal must be made of the keymap
  // that has the new key. That row does not move when the recorder closes, so the click lands on its button.
  await page.pressThenClick(KEYS.newHelp, `Remove ${LABELS.palette} from Command palette`)
  await page.shows('the removal', `!${paletteHasKey}`)
  await page.shows('the new key beside the old one', helpKeys(LABELS.help, LABELS.newHelp))
  // Every save has answered by now; a late one must not have taken the new key away.
  await delay(1_000)
  if (!(await page.evaluate(helpKeys(LABELS.help, LABELS.newHelp)))) throw new Error('The row lost the new key after a quick add and remove')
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
  await page.press(KEYS.newHelp)
  await page.shows('the help on the new key', `${HELP} && ${text('[role="dialog"]')}.includes(${JSON.stringify(LABELS.newHelp)})`)
  await page.shot('help-after-restart')
  await page.press(KEYS.escape)
  await page.shows('the help closed', `!${HELP}`)
  // After the new key has worked in this launch, so that a key press that never arrived cannot pass for a removed key.
  await page.press(KEYS.help)
  await delay(500)
  if (await page.evaluate(`Boolean(${HELP})`)) throw new Error('The removed key still opens the help after a restart')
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
  const session = { root, out, steps: [], failedPage: null }
  let problem = null
  try {
    await withApp(session, firstLaunch)
    await withApp(session, secondLaunch)
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error)
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  writeFileSync(join(out, 'verdict.json'), `${JSON.stringify({ platform: process.platform, passed: problem === null, problem, failedPage: session.failedPage, steps: session.steps }, null, 2)}\n`)
  if (problem !== null) throw new Error(problem)
  console.log(`All ${session.steps.length} states passed; images in ${out}`)
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
