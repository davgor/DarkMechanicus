/**
 * Captures the app's themes unattended, on macOS and Windows: `npm run build`, then
 * `node scripts/capture-themes.mjs --out <dir>`.
 *
 * It starts the built app with an isolated home (`DARKMECHANICUS_HOME` and every agent folder under one temporary root)
 * and made-up data: a Git folder with one epic, and the fake agent CLI, whose terminal prints a page of ANSI colors. It
 * then works the real window over DevTools. The same folder page, GUI chat (Antics backdrop, to-do card) and terminal chat
 * are captured in Mechanicus, Light and an own theme made through Make your own. The themes are walked with Next theme
 * while each screen stays open, so a capture also shows the switch is live; nothing is opened again between them.
 *
 * Before each capture the run checks the state it is about to show, and fails on a difference: the saved theme, the
 * page's `--bg` and `data-theme`, and what main gave the native side (`nativeTheme.themeSource` and the window's
 * background). `<out>/<platform>-manifest.json` records those values per capture. The app is then started again with
 * Light saved, and the colors the window showed from its creation to its first painted page (`restart`) must start at
 * the Light background and hold no Mechanicus surface, which is what a dark flash would show. Any page error, a
 * Content-Security-Policy refusal included, fails the run.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { isolatedEnv, SEED_SOURCE, seededAgents, sendToChild, waitFor, withNodeFirst, wrapperSource, writeShim } from './e2e-agent-chat.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MAIN = join(REPO, 'out', 'main', 'index.js')
const FAKE_CLI = join(REPO, 'src', 'main', 'agentChat', '__fixtures__', 'fakeAgentCli.mjs')
const FOLDER = 'forge-demo'
const EPIC = 'Retry banner'
const SIZE = { width: 1280, height: 800 }
/** Every wait is on a condition; this only bounds one that never comes. */
const STEP_LIMIT_MS = 30_000
const OWN = { name: 'Forge green', colors: { Background: '#0b1a0b', Text: '#33ff66', Accent: '#ffb000', Primary: '#2a8f3a' } }
/**
 * What each captured theme must show: the saved id, the page's `--bg` (`src/shared/desktop/baseTokens.ts` for the two
 * built in; an own theme keeps its background as picked), `data-theme`, and the native theme main sets for its base.
 */
const THEMES = {
  mechanicus: { id: 'mechanicus', background: '#151211', dataTheme: null, themeSource: 'dark' },
  light: { id: 'light', background: '#f4f0e8', dataTheme: 'light', themeSource: 'light' },
  own: { id: 'own-forge-green', background: OWN.colors.Background, dataTheme: null, themeSource: 'dark' }
}
/** Mechanicus's opaque surfaces (`--bg`, `--bg-canvas`, the panels, `--sidebar`, `--code-bg`): a window that shows one of them while it starts in Light has flashed dark. */
const MECHANICUS_SURFACES = ['#151211', '#181412', '#211b18', '#28211d', '#302823', '#1c1816', '#100d0c']
/** What a person could pick whose primary the floors darken a lot. */
const PALE = { name: 'Hazard', colors: { Background: '#14161c', Text: '#e8e8f0', Accent: '#ffe600', Primary: '#ffe600' } }

/** The page of colors the fake CLI prints before it waits for input: text in each ANSI color, and text on each. */
const ANSI_PAGE = `
const sgr = (codes, text) => '\\x1b[' + codes + 'm' + text + '\\x1b[0m'
const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const row = (label, cell) => label.padEnd(18) + names.map((name, index) => cell(index, name.padEnd(8))).join(' ') + '\\r\\n'
process.stdout.write('\\r\\n' + [
  row('text', (i, name) => sgr(30 + i, name)),
  row('bright text', (i, name) => sgr(90 + i, name)),
  row('white on color', (i, name) => sgr('37;' + (40 + i), name)),
  row('bright white on', (i, name) => sgr('97;' + (40 + i), name)),
  row('black on color', (i, name) => sgr('30;' + (40 + i), name)),
  'pale RGB text     ' + sgr('38;2;230;230;230', 'written for a dark terminal') + '\\r\\n\\r\\n'
].join(''))
`

/** Runs in main before the app: answers what the native side wears, and samples what a new window shows while it starts. */
const PROBE = `
const { nativeTheme } = require('electron')
process.on('message', (message) => {
  if (message !== 'native') return
  const window = BrowserWindow.getAllWindows()[0]
  process.send({ native: { themeSource: nativeTheme.themeSource, background: window.getBackgroundColor() } })
})
app.on('browser-window-created', (_event, window) => {
  const shown = []
  const sample = async () => {
    if (window.isDestroyed() || shown.length > 400) return
    const image = await window.webContents.capturePage().catch(() => null)
    if (image !== null && !image.isEmpty()) {
      const { width, height } = image.getSize()
      const at = (Math.floor(height * 0.5) * width + Math.floor(width * 0.6)) * 4
      const [b, g, r] = image.toBitmap().subarray(at, at + 3)
      const color = '#' + [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')
      if (shown.at(-1) !== color) shown.push(color)
    }
    setTimeout(sample, 5)
  }
  void sample()
  process.on('message', (message) => { if (message === 'shown') process.send({ shown }) })
})
`

function outDirectory(argv) {
  const at = argv.indexOf('--out')
  if (at < 0 || argv[at + 1] === undefined || argv.length !== 2) throw new Error('Usage: node scripts/capture-themes.mjs --out <dir>')
  return resolve(argv[at + 1])
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options })
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed: ${result.stderr || result.error}`)
  return result.stdout
}

/** The isolated root: the fake CLI with its page of colors, a Git folder, the app's stores and the Electron entry. */
function prepare() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-capture-themes-')))
  const env = withNodeFirst(isolatedEnv(process.env, root))
  const session = { root, env, userData: join(root, 'user-data'), folder: join(root, FOLDER), wrapper: join(root, 'app.cjs'), errors: [] }
  for (const directory of [env.APPDATA, env.LOCALAPPDATA, env.CLAUDE_CONFIG_DIR, env.DARKMECHANICUS_HOME, session.userData, session.folder]) mkdirSync(directory, { recursive: true })
  const cli = join(root, 'demoCli.mjs')
  const interactive = `!process.argv.some((arg) => ['-p', '--version', 'auth', 'usage', 'models'].includes(arg))`
  writeFileSync(cli, `if (${interactive}) {${ANSI_PAGE}}\nawait import(${JSON.stringify(pathToFileURL(FAKE_CLI).href)})\n`)
  const shims = { claude: writeShim(join(root, 'shim'), cli) }
  writeFileSync(join(session.folder, 'README.md'), '# Forge demo\n')
  run('git', ['init', '-q', '-b', 'main'], { cwd: session.folder, env })
  run('git', ['add', 'README.md'], { cwd: session.folder, env })
  run('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Seed'], { cwd: session.folder, env })
  const bundle = join(root, 'seed.cjs')
  buildSync({ absWorkingDir: REPO, stdin: { resolveDir: REPO, contents: SEED_SOURCE, loader: 'ts' }, outfile: bundle, bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning' })
  const seed = {
    userData: session.userData, agents: seededAgents(shims, 'claude'), defaultAgent: 'claude', folders: join(session.userData, 'folders.json'),
    home: env.HOME, dmHome: env.DARKMECHANICUS_HOME, folder: session.folder, second: null, source: null, epicTitle: EPIC
  }
  session.epicId = JSON.parse(run(process.execPath, [bundle, JSON.stringify(seed)], { env })).epicId
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  writeFileSync(session.wrapper, wrapperSource({ repo: REPO, main: MAIN, home: env.HOME, version, prelude: [PROBE] }))
  return session
}

async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

const until = (condition) => waitFor(condition, AbortSignal.timeout(STEP_LIMIT_MS))

/** One DevTools connection to the page; its console errors and refused loads go to `errors`. */
async function connect(port, errors) {
  const target = await until(async () => {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json(), () => [])
    return targets.find((entry) => entry.type === 'page' && entry.url.includes('/renderer/index.html'))
  })
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((open, fail) => {
    socket.onopen = open
    socket.onerror = () => fail(new Error('The DevTools socket did not open.'))
  })
  const waiting = new Map()
  let id = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? 'page exception')
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text)
    const entry = waiting.get(message.id)
    if (entry === undefined) return
    waiting.delete(message.id)
    if (message.error) entry.fail(new Error(message.error.message))
    else entry.done(message.result)
  }
  const call = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++id, { done, fail })
    socket.send(JSON.stringify({ id, method, params }))
  })
  await call('Runtime.enable')
  await call('Log.enable')
  return { call, close: () => socket.close() }
}

async function launch(session) {
  const port = await freePort()
  session.child = spawn(createRequire(import.meta.url)('electron'), [session.wrapper, `--remote-debugging-port=${port}`, `--user-data-dir=${session.userData}`],
    { cwd: REPO, env: session.env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  session.stderr = ''
  session.child.stderr.on('data', (chunk) => { session.stderr = `${session.stderr}${chunk}`.slice(-4_000) })
  session.exited = new Promise((done) => session.child.once('exit', done))
  session.page = await connect(port, session.errors)
  await until(() => inPage(session, () => document.querySelector('.folder-main') !== null))
}

/** Asks the app to quit and waits; one that does not go is killed by its own process id. */
async function quit(session) {
  if (!session.child || session.child.exitCode !== null) return
  session.page?.close()
  await sendToChild(session.child, 'quit').catch(() => undefined)
  const late = setTimeout(() => {
    if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(session.child.pid), '/T', '/F'], { windowsHide: true })
    else session.child.kill('SIGKILL')
  }, STEP_LIMIT_MS)
  await session.exited
  clearTimeout(late)
}

/** Runs `fn(...args)` in the page and answers its value. */
async function inPage(session, fn, ...args) {
  const expression = `(${fn.toString()})(...${JSON.stringify(args)})`
  const { result, exceptionDetails } = await session.page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

/** What main answers to `question` over the wrapper's IPC. */
async function askMain(session, question) {
  const answer = new Promise((done) => session.child.once('message', done))
  await sendToChild(session.child, question)
  return answer
}

/** Clicks the first enabled match of `selector` whose text, title or label is `text` (any when null), once there is one. */
function click(session, selector, text = null) {
  return until(() => inPage(session, (wanted, label) => {
    const named = (node) => [node.textContent.trim(), node.title, node.getAttribute('aria-label'), node.querySelector('[title]')?.title].includes(label)
    const node = [...document.querySelectorAll(wanted)].find((entry) => !entry.disabled && (label === null || named(entry)))
    node?.click()
    return node !== undefined
  }, selector, text))
}

function type(session, selector, value) {
  return until(() => inPage(session, (wanted, text) => {
    const node = document.querySelector(wanted)
    if (node === null || node.disabled) return false
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, text)
    node.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, selector, value))
}

const shows = (session, selector) => until(() => inPage(session, (wanted) => document.querySelector(wanted) !== null, selector))

/** A new folder chat from the popup, once its first turn is over and it has its name. */
async function newChat(session, text) {
  await click(session, `button[aria-label="New chat in ${FOLDER}"]`)
  await type(session, '.dialog[role="dialog"] textarea', text)
  await click(session, '.dialog[role="dialog"] .dialog-actions button', 'Start')
  await until(() => inPage(session, () => document.querySelector('section.agent-chat .agent-chat-status')?.textContent === 'idle' &&
    document.querySelector('.chat-transcript :is(.chat-msg-assistant, .chat-work-toggle)') !== null))
  // The CLI names the chat beside its first turn; switching to Terminal before that would end the process that names it.
  await until(() => inPage(session, async () => {
    const chats = await window.dm.chats.list((await window.dm.listFolders())[0].path)
    return chats.data.every((chat) => chat.titleStatus !== 'pending')
  }))
}

/** Fills Make your own in Settings, which must be shown. */
async function fillTheme(session, { name, colors }) {
  await click(session, '.appearance-settings button', 'Make your own')
  await type(session, '.theme-form .theme-field input', name)
  for (const [index, color] of Object.values(colors).entries()) await type(session, `.theme-color:nth-child(${index + 1}) input`, color)
}

/** What the window wears now: the saved theme, the page's own tokens and what main gave the native side. */
async function wornState(session) {
  const page = await inPage(session, async () => {
    const saved = await window.dm.settings.getAppearance()
    const root = document.documentElement
    return { id: saved.data?.theme ?? null, background: getComputedStyle(root).getPropertyValue('--bg').trim(), dataTheme: root.dataset.theme ?? null }
  })
  const { native } = await askMain(session, 'native')
  return { ...page, themeSource: native.themeSource, windowBackground: native.background.toLowerCase() }
}

/** Fails unless the window wears `theme` in every part, so a capture of a wrong state is never written. */
async function assertWorn(session, theme, name) {
  const { id, background, dataTheme, themeSource } = THEMES[theme]
  const expected = { id, background, dataTheme, themeSource, windowBackground: background }
  const actual = await wornState(session)
  const wrong = Object.keys(expected).filter((key) => actual[key] !== expected[key])
  if (wrong.length > 0) {
    throw new Error(`${name}: the window does not wear ${theme}. ${wrong.map((key) => `${key} is ${JSON.stringify(actual[key])}, expected ${JSON.stringify(expected[key])}`).join('; ')}`)
  }
  return actual
}

/** How far a channel of a sampled pixel may sit from its token: the compositor's copy of the window rounds (#f4f0e8 reads back as #f3f0e9). */
const SAMPLE_TOLERANCE = 2
const channels = (color) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16))
const near = (sampled, token) => channels(sampled).every((channel, index) => Math.abs(channel - channels(token)[index]) <= SAMPLE_TOLERANCE)

/** Fails unless a window started with Light saved showed the Light background first and no Mechanicus surface after. */
function assertNoDarkFlash(shown) {
  const dark = shown.filter((color) => MECHANICUS_SURFACES.some((surface) => near(color, surface)))
  if (shown.length === 0 || !near(shown[0], THEMES.light.background) || dark.length > 0) {
    throw new Error(`The window restarted in Light showed ${JSON.stringify(shown)}: expected ${THEMES.light.background} first and no Mechanicus surface.`)
  }
}

const wornBackground = (session) => inPage(session, () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())

/** Presses Next theme (Ctrl+F8, which this profile binds) with no terminal focused, and waits for the page to wear it. */
async function nextTheme(session) {
  const before = await wornBackground(session)
  await inPage(session, () => document.activeElement?.blur())
  for (const kind of ['rawKeyDown', 'keyUp']) await session.page.call('Input.dispatchKeyEvent', { type: kind, key: 'F8', code: 'F8', windowsVirtualKeyCode: 119, modifiers: 2 })
  await until(async () => await wornBackground(session) !== before)
}

/** Writes the shown screen as `<platform>-<name>.png`, once it is checked to wear `theme`. */
async function capture(session, name, theme) {
  const worn = await assertWorn(session, theme, name)
  // Two frames, so the terminal's canvas has painted the look it was just given.
  await inPage(session, () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  const { data } = await session.page.call('Page.captureScreenshot', { format: 'png' })
  const file = `${process.platform}-${name}.png`
  writeFileSync(join(session.out, file), Buffer.from(data, 'base64'))
  session.captures.push({ file, viewport: `${SIZE.width}x${SIZE.height}`, theme, ...worn })
  console.log(file)
}

/** The shown screen in Mechanicus, Light and the own theme, walked with Next theme; ends on Mechanicus again. */
async function captureThemes(session, screen) {
  for (const theme of ['mechanicus', 'light', 'own']) {
    await capture(session, `${screen}-${theme}`, theme)
    await nextTheme(session)
  }
}

/** Lays the page out at SIZE at scale 1, whatever screen the host has (a hosted Windows runner's is 1024x768). */
async function fixViewport(session) {
  await session.page.call('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 1, mobile: false })
  await until(() => inPage(session, ({ width, height }) => innerWidth === width && innerHeight === height, SIZE))
}

/** Binds Next theme in this profile, which ships without a key. */
async function bindNextTheme(session) {
  const bound = await inPage(session, () => window.dm.settings.setKeymap({
    version: 1, commands: { 'theme.next': [{ key: 'F8', meta: false, ctrl: true, alt: false, shift: false }] }
  }))
  if (!bound.ok) throw new Error(bound.error.message)
  await session.page.call('Page.reload')
  await shows(session, '.folder-main')
}

/** Settings: the picker, the form with a pale primary and its notes, and the own theme made for real, then Mechanicus again. */
async function captureSettings(session) {
  await click(session, '.footer-link', 'Settings')
  await fillTheme(session, PALE)
  await shows(session, '.theme-moves')
  await inPage(session, () => document.querySelector('.theme-form').scrollIntoView({ block: 'start' }))
  await capture(session, 'make-your-own-form', 'mechanicus')
  await click(session, '.theme-form button', 'Cancel')
  await fillTheme(session, OWN)
  await click(session, '.theme-form button', 'Save theme')
  await until(async () => await wornBackground(session) === OWN.colors.Background)
  await nextTheme(session)
  await inPage(session, () => document.querySelector('.theme-tiles').scrollIntoView({ block: 'center' }))
  await captureThemes(session, 'settings')
}

async function captureScreens(session) {
  await click(session, '.folder-main')
  await until(() => inPage(session, () => document.body.textContent.includes('No local changes')))
  await captureThemes(session, 'folder-page')
  await newChat(session, 'Plan the retry banner [todo]')
  await shows(session, '.todo-card')
  await captureThemes(session, 'gui-chat-todo')
  await newChat(session, 'Check the build')
  await click(session, '.agent-chat-header button', 'Terminal')
  await shows(session, '.xterm canvas')
  // xterm draws on a canvas, so main's copy of the screen tells when the CLI has printed its page and its last line.
  await until(() => inPage(session, async () => {
    const { path } = (await window.dm.listFolders())[0]
    const chat = (await window.dm.chats.list(path)).data.find(({ surface }) => surface === 'terminal')
    if (chat === undefined) return false
    const attached = await window.dm.terminals.attach(path, chat.id)
    attached.data?.terminal?.close()
    return attached.data?.snapshot?.includes('fake-tui ready') === true
  }))
  await captureThemes(session, 'terminal-chat')
}

/** The epic's Agent tab with its chat in a terminal: the notes that stand straight on the Antics scene. */
async function captureEpic(session) {
  const planner = await inPage(session, async (epicId) => {
    const { path } = (await window.dm.listFolders())[0]
    const started = await window.dm.chats.startPlanner({ folder: path, epicId })
    return { path, chatId: started.data?.chat?.id, problem: started.error?.message ?? started.data.problem }
  }, session.epicId)
  if (planner.chatId === undefined) throw new Error(`The epic's planner did not start: ${planner.problem}`)
  await until(() => inPage(session, async ({ path, chatId }) => (await window.dm.agentChat.setSurface({ folder: path, chatId, surface: 'terminal' })).ok, planner))
  await click(session, 'button.epic-row', EPIC)
  await click(session, 'button.ew-toggle-agent')
  await shows(session, '.eap-terminal')
  await captureThemes(session, 'epic-terminal-note')
}

/** Starts the app again with Light saved, and answers the colors its window showed up to the painted page. */
async function restartInLight(session) {
  await nextTheme(session)
  await quit(session)
  await launch(session)
  const { shown } = await askMain(session, 'shown')
  assertNoDarkFlash(shown)
  await fixViewport(session)
  // The epic comes back on its Graph view.
  await click(session, 'button.ew-toggle-agent')
  await shows(session, '.eap-terminal')
  await capture(session, 'restarted-in-light', 'light')
  return shown
}

async function main() {
  const out = outDirectory(process.argv.slice(2))
  if (!existsSync(MAIN)) throw new Error('out/main/index.js is missing: run `npm run build` first.')
  mkdirSync(out, { recursive: true })
  const session = Object.assign(prepare(), { out, captures: [] })
  try {
    await launch(session)
    await fixViewport(session)
    await bindNextTheme(session)
    await captureSettings(session)
    await captureScreens(session)
    await captureEpic(session)
    const shown = await restartInLight(session)
    writeFileSync(join(out, `${process.platform}-manifest.json`), `${JSON.stringify({ captures: session.captures, restart: shown, errors: session.errors }, null, 2)}\n`)
    if (session.errors.length > 0) throw new Error(`The page reported errors:\n${session.errors.join('\n')}`)
  } catch (error) {
    if (session.stderr) console.error(session.stderr)
    const failed = await session.page?.call('Page.captureScreenshot', { format: 'png' }).catch(() => null)
    if (failed) writeFileSync(join(out, `${process.platform}-failed.png`), Buffer.from(failed.data, 'base64'))
    throw error
  } finally {
    await quit(session)
    rmSync(session.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

await main()
