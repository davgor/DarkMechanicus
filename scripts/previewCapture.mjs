/**
 * What the preview page captures share (`capture-cult-page.mjs`, `capture-usage-settings.mjs`): reading a page's states
 * and the command line, building and serving the page, and running the repo's own Electron over the plan.
 */
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** The one Electron side of every preview capture; it records whichever rects it is asked for. */
const ELECTRON_ENTRY = join(REPO, 'scripts', 'capture-cult-page.electron.cjs')

/** Per capture, from loading its URL to `#root[data-ready]`. */
export const STATE_DEADLINE_MS = 20_000
/** A declared bound for building the preview once, before the captures' clock starts. */
export const BUILD_LIMIT_MS = 90_000

/** How long Electron may take to exit after its last capture; a busy Mac can keep it for minutes, with every image written. */
const EXIT_GRACE_MS = 5_000

/** Inherited variables that would change how Electron starts: `ELECTRON_RUN_AS_NODE=1` alone runs it as plain Node. */
const STRIPPED_ENV = /^(?:ELECTRON_.*|NODE_OPTIONS|DM_SESSION_TOKEN|DM_DESKTOP_PIPE|DM_BROWSER_PIPE)$/i

/**
 * The states a preview page knows, read from its source: `first` (its default) and every `state === '<name>'` it tests,
 * in source order, without duplicates.
 */
export function statesIn(source, first) {
  const names = [first, ...[...source.matchAll(/state === '([a-z0-9-]+)'/g)].map((match) => match[1])]
  return [...new Set(names)]
}

export function parseViewport(value, usage = '--viewports takes WIDTHxHEIGHT[,WIDTHxHEIGHT...]') {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(value ?? '')
  if (match === null) throw new Error(`${usage}, such as 1280x800; got ${value}`)
  return { width: Number(match[1]), height: Number(match[2]) }
}

export function parseViewports(value) {
  return (value ?? '').split(',').map((part) => parseViewport(part.trim()))
}

function parseStates(value, known) {
  const states = (value ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')
  if (states.length === 0) throw new Error('--states takes a comma-separated list of states')
  const unknown = states.filter((state) => !known.includes(state))
  if (unknown.length > 0) throw new Error(`Unknown state${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')} (known: ${known.join(', ')})`)
  return [...new Set(states)]
}

/** The flags' raw values by name (`--flag value` or `--flag=value`). */
function flagValues(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index++) {
    const match = /^--(out|states|viewports|window|deadline-ms)(?:=(.*))?$/.exec(argv[index])
    if (match === null) throw new Error(`Unknown argument: ${argv[index]}`)
    const value = match[2] ?? argv[++index]
    if (value === undefined) throw new Error(`${argv[index - 1]} takes a value`)
    values[match[1]] = value
  }
  return values
}

function parseDeadline(value) {
  if (value === undefined) return STATE_DEADLINE_MS
  const ms = Number(value)
  if (!(Number.isInteger(ms) && ms > 0)) throw new Error(`--deadline-ms takes a positive integer; got ${value}`)
  return ms
}

/**
 * `--out`, `--states`, `--viewports`, `--window` and `--deadline-ms` (each also as `--flag=value`); `known` is the page's
 * states, `defaults` its `out` and `viewports`. `--window` opens every window at that size instead of its viewport's, as
 * a desktop smaller than the viewport does.
 */
export function parseArgs(argv, known, defaults) {
  const values = flagValues(argv)
  return {
    out: resolve(values.out ?? defaults.out),
    states: values.states === undefined ? [...known] : parseStates(values.states, known),
    viewports: values.viewports === undefined ? defaults.viewports.map((v) => ({ ...v })) : parseViewports(values.viewports),
    window: values.window === undefined ? undefined : parseViewport(values.window, '--window takes WIDTHxHEIGHT'),
    deadlineMs: parseDeadline(values['deadline-ms'])
  }
}

/** One capture's file name: `<state>@<w>x<h>.png`. */
export const captureName = (state, { width, height }) => `${state}@${width}x${height}.png`

/** Every capture a run makes: each state at each viewport. */
export function capturePlan(states, viewports) {
  return states.flatMap((state) => viewports.map((viewport) => ({ state, viewport: { ...viewport }, file: captureName(state, viewport) })))
}

/** A copy of `env` without the variables that would redirect Electron or hand it the app's session. */
export function electronEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !STRIPPED_ENV.test(key)))
}

const isRect = (rect) => rect !== null && typeof rect === 'object' && ['x', 'y', 'width', 'height'].every((key) => typeof rect[key] === 'number')

const sizeText = ({ width, height }) => `${width}x${height}`

/** What is wrong with a capture's image: none at all, or one of another size than the planned viewport. */
function imageProblems({ empty, bytes, size }, viewport) {
  if (empty || !(bytes > 0)) return ['capturePage() returned an empty image']
  const actual = size ? sizeText(size) : 'of unknown size'
  return actual === sizeText(viewport) ? [] : [`the image is ${actual}, not ${sizeText(viewport)}`]
}

/** What a ready capture's record lacks: an image of its viewport's size, the rect of every `required` element (selectors by key), and a page free of errors. */
function recordProblems(record, viewport, required) {
  const rects = record.rects ?? {}
  return [
    ...imageProblems(record, viewport),
    ...Object.entries(required).filter(([key]) => !isRect(rects[key])).map(([, selector]) => `no ${selector} rect`),
    ...(record.errors ?? []).map((error) => `page error: ${error}`)
  ]
}

/** The reasons one capture's record fails, each naming its state and viewport; empty when it passes. */
export function captureFailures(entry, record, required) {
  const label = `${entry.state} @ ${sizeText(entry.viewport)}`
  if (record === undefined) return [`${label}: Electron reported nothing for this capture`]
  if (record.ready !== true) return [`${label}: #root[data-ready] never appeared${record.error ? ` (${record.error})` : ''}`]
  return recordProblems(record, entry.viewport, required).map((problem) => `${label}: ${problem}`)
}

/** One manifest entry: the capture's file, readiness, image size and rects, null where none was reported. */
function manifestEntry(entry, keys, record = {}) {
  const rects = record.rects ?? {}
  return {
    state: entry.state, viewport: entry.viewport, file: entry.file, ready: record.ready === true, ms: record.ms ?? null, size: record.size ?? null,
    rects: Object.fromEntries(keys.map((key) => [key, rects[key] ?? null]))
  }
}

/** The manifest: one entry per planned capture, with its file, readiness, image size and the rects of `selectors`, and the run's failures. */
export function buildManifest({ plan, records, failures, selectors }) {
  const keys = Object.keys(selectors)
  return { captures: plan.map((entry) => manifestEntry(entry, keys, records[entry.file])), failures }
}

function freePort() {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const server = createNetServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
  return promise
}

const isRunning = (child) => child?.pid !== undefined && child.exitCode === null && child.signalCode === null

function killTree(child) {
  if (!isRunning(child)) return
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

/**
 * Kills Electron if it still runs, and waits until it is gone, so that its profile can be removed. Its output is closed
 * here because a helper process that outlives it holds the other end, which would keep this process from exiting.
 */
async function stopElectron(child) {
  if (isRunning(child)) {
    const gone = once(child, 'exit')
    killTree(child)
    await gone
  }
  child?.stdout.destroy()
  child?.stderr.destroy()
}

/** The own Vite config of the preview in the folder `preview`, building its `page.html` into `outDir` outside the repo. */
export function previewBuildConfig(preview, outDir) {
  return {
    configFile: join(preview, 'vite.config.ts'), root: preview, logLevel: 'error', clearScreen: false,
    build: { outDir, emptyOutDir: true, rollupOptions: { input: join(preview, 'page.html') } }
  }
}

async function servePreview(folder, outDir) {
  const { preview } = await import('vite')
  const port = await freePort()
  const server = await preview({ ...previewBuildConfig(folder, outDir), preview: { host: '127.0.0.1', port, strictPort: true } })
  return { server, base: `http://127.0.0.1:${port}/page.html` }
}

/** Runs the Electron entry over the plan; resolves with its records (by file) once it exits 0, or has done every capture and is slow to exit. */
function runElectron({ base, out, userData, session, plan, deadlineMs, selectors, emulated, windowSize }) {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const config = Buffer.from(JSON.stringify({ base, out, plan, deadlineMs, selectors, emulated, windowSize })).toString('base64')
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(electron, [ELECTRON_ENTRY, `--user-data-dir=${userData}`, `--capture-config=${config}`],
    { cwd: REPO, env: electronEnv(process.env), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
  session.child = child
  const records = {}
  let started = false
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000) })
  child.stdout.resume()
  child.on('message', (message) => {
    if (message?.type === 'started') started = true
    if (message?.type === 'capture') {
      records[message.record.file] = message.record
      console.log(`${message.record.file}: ${message.record.ready ? `ready in ${message.record.ms} ms` : 'never ready'}`)
    }
    if (message?.type === 'done') setTimeout(() => done(records), EXIT_GRACE_MS).unref()
    if (message?.type === 'fatal') stderr = `${stderr}\n${message.error}`
  })
  child.once('error', (error) => reject(new Error(`Electron failed to start: ${error.message}`)))
  child.once('exit', (code, signal) => {
    if (!started) reject(new Error(`Electron failed to start (exit ${code ?? signal}): ${stderr.trim() || 'no output'}`))
    else if (code !== 0) reject(new Error(`Electron exited with ${code ?? signal}: ${stderr.trim() || 'no output'}`))
    else done(records)
  })
  return promise
}

/** Rejects with `message` once `ms` pass, killing Electron's process tree; replaces any earlier phase's limit. */
function phaseLimit(session, ms, message) {
  const { promise, reject } = Promise.withResolvers()
  clearTimeout(session.timer)
  session.timer = setTimeout(() => {
    killTree(session.child)
    reject(new Error(message))
  }, ms)
  return promise
}

/**
 * One unattended run from the command line: builds the page, captures each state at each viewport, then writes the
 * manifest. Exits 2 for a bad argument and 1 for any failed capture. `page` names the run (`name`, used for its temporary
 * folders), its `preview` folder, `firstState`, `defaults`, the `selectors` whose rects it records, the `required` ones,
 * and whether its viewports are `emulated`: the page then has the viewport's size and the focus, whatever its window has.
 */
export async function runCapture(page) {
  let args
  try {
    args = parseArgs(process.argv.slice(2), statesIn(readFileSync(join(page.preview, 'page.tsx'), 'utf8'), page.firstState), page.defaults)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
  const { out, states, viewports, window: windowSize, deadlineMs } = args
  const plan = capturePlan(states, viewports)
  mkdirSync(out, { recursive: true })
  const userData = mkdtempSync(join(tmpdir(), `dm-capture-${page.name}-`))
  const built = mkdtempSync(join(tmpdir(), `dm-capture-${page.name}-build-`))
  const session = { child: null, timer: null, server: null }
  let records = {}
  let failures
  try {
    const { build } = await import('vite')
    await Promise.race([build(previewBuildConfig(page.preview, built)),
      phaseLimit(session, BUILD_LIMIT_MS, `Building the preview exceeded its ${BUILD_LIMIT_MS / 1_000} s limit`)])
    const served = await servePreview(page.preview, built)
    session.server = served.server
    // Each capture may take its deadline plus a few seconds to open its window; 15 s more for Electron's start.
    const overall = plan.length * (deadlineMs + 5_000) + 15_000
    records = await Promise.race([runElectron({ base: served.base, out, userData, session, plan, deadlineMs, selectors: page.selectors, emulated: page.emulated, windowSize }),
      phaseLimit(session, overall, `The capture exceeded its ${overall / 1_000} s overall limit`)])
    failures = plan.flatMap((entry) => captureFailures(entry, records[entry.file], page.required))
  } catch (error) {
    failures = [error instanceof Error ? error.message : String(error)]
  } finally {
    clearTimeout(session.timer)
    await stopElectron(session.child)
    await session.server?.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(built, { recursive: true, force: true })
  }
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(buildManifest({ plan, records, failures, selectors: page.selectors }), null, 2)}\n`)
  if (failures.length > 0) {
    console.error(`Capture failed (${failures.length}):\n${failures.map((line) => `- ${line}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`Captured ${plan.length} images into ${out}`)
}
