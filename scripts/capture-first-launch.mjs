/**
 * Walks the first-launch wizard in the built app and captures each step, on macOS and Windows:
 * `npm run build && npm run capture:first-launch [-- --out <dir>]`. Each run uses a temporary profile, home and
 * `DARKMECHANICUS_HOME`, a PATH holding only stand-in agent CLIs, Git and the system folders, and a folder picker that
 * answers a temporary repository, so nothing of the person's (agents, GitHub login, folders) is read or shown. GitHub
 * sign-in is opened but never confirmed. The walk also checks the record: `done` after the first folder and no wizard after a
 * restart, `skipped` and the welcome view after Skip setup. Writes `<step>@<w>x<h>.png` and `result.json`; any failed
 * step exits 1. How each app start quit is reported in `quits` and does not fail the captures.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUILT_MAIN = join(REPO, 'out', 'main', 'index.js')
const WINDOWS = process.platform === 'win32'
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 1024, height: 700 }]
const STEP_LIMIT_MS = 30_000
const QUIT_LIMIT_MS = 20_000
/** The session variables of a chat this may run in, credentials, and the switches that change how Electron starts. */
const SCRUBBED_ENV = /^(?:OMP_.*|PI_.*|DM_.*|DARKMECHANICUS_.*|ELECTRON_.*|NODE_OPTIONS|CLAUDE.*|CODEX_.*|GH_.*|GITHUB_TOKEN|PATH)$/i

/** What each stand-in prints for its version and its sign-in status. Codex answers late, so the search is seen running. */
const STAND_INS = [
  { name: 'claude', version: '2.1.0 (Claude Code)', status: '{"loggedIn": true}', exit: 0, slow: false },
  { name: 'codex', version: 'codex-cli 0.46.0', status: 'Not logged in', exit: 1, slow: true }
]

function standInSource({ version, status, exit, slow }) {
  return WINDOWS
    ? ['@echo off', 'if "%~1"=="--version" goto version', `echo ${status}`, `exit /b ${exit}`, ':version',
        ...(slow ? ['ping -n 5 127.0.0.1 >nul'] : []), `echo ${version}`, 'exit /b 0', ''].join('\r\n')
    : ['#!/bin/sh', `if [ "$1" = "--version" ]; then ${slow ? 'sleep 4; ' : ''}echo '${version}'; exit 0; fi`, `echo '${status}'`, `exit ${exit}`, ''].join('\n')
}

/** Starts the built main with a folder picker that answers `folder`; `quit` over IPC quits it, as does losing this process. */
function wrapperSource(folder) {
  return `const { app, BrowserWindow, dialog } = require('electron')
app.setAppPath(${JSON.stringify(REPO)})
app.setVersion(${JSON.stringify(JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version)})
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] })
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive
process.on('disconnect', () => app.quit())
process.on('message', (message) => { if (message === 'quit') app.quit() })
require(${JSON.stringify(BUILT_MAIN)})
`
}

function searchPath(bin) {
  if (!WINDOWS) return [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter)
  const git = execFileSync('where.exe', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  return [bin, dirname(git), system].join(delimiter)
}

/** A new isolated profile under `root`, with the stand-ins on its PATH when `agents`. */
function createProfile(root, agents) {
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const folder = join(home, 'projects', 'new-service')
  const local = join(home, 'AppData', 'Local')
  for (const path of [bin, folder, local]) mkdirSync(path, { recursive: true })
  for (const standIn of agents ? STAND_INS : []) {
    writeFileSync(join(bin, WINDOWS ? `${standIn.name}.cmd` : standIn.name), standInSource(standIn), { mode: 0o755 })
  }
  execFileSync('git', ['init', '--quiet', folder])
  const wrapper = join(root, 'app.cjs')
  writeFileSync(wrapper, wrapperSource(folder))
  const kept = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SCRUBBED_ENV.test(key)))
  const env = { ...kept, PATH: searchPath(bin), HOME: home, USERPROFILE: home, LOCALAPPDATA: local,
    APPDATA: join(home, 'AppData', 'Roaming'), DARKMECHANICUS_HOME: join(root, 'dm-home') }
  return { wrapper, env, userData: join(root, 'user-data') }
}

async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

const running = (child) => child.exitCode === null && child.signalCode === null

async function until(app, what, condition) {
  const limit = Date.now() + STEP_LIMIT_MS
  for (;;) {
    if (!running(app.child)) throw new Error(`${what}: the app exited\n${app.stderr}`)
    const value = await condition()
    if (value) return value
    if (Date.now() > limit) throw new Error(`${what}: not within ${STEP_LIMIT_MS / 1000} s`)
    await delay(50)
  }
}

async function connect(app, port) {
  const target = await until(app, 'renderer', async () => {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json(), () => [])
    return list.find((entry) => entry.type === 'page' && entry.url.includes('/renderer/index.html'))
  })
  app.socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => {
    app.socket.onopen = done
    app.socket.onerror = () => fail(new Error('The DevTools socket did not open.'))
  })
  const pending = new Map()
  let next = 0
  app.socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const entry = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) entry?.fail(new Error(message.error.message))
    else entry?.done(message.result)
  }
  app.call = (method, params = {}) => new Promise((done, fail) => {
    pending.set(++next, { done, fail })
    app.socket.send(JSON.stringify({ id: next, method, params }))
  })
}

async function launch(profile) {
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron')
  // The mock keychain keeps the person's own out of it.
  const args = [profile.wrapper, `--remote-debugging-port=${port}`, `--user-data-dir=${profile.userData}`, '--use-mock-keychain',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  const app = { child: spawn(electron, args, { cwd: REPO, env: profile.env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }), stderr: '' }
  app.exited = new Promise((done) => app.child.once('exit', done))
  app.child.stderr.on('data', (chunk) => { app.stderr = `${app.stderr}${chunk}`.slice(-4_000) })
  try {
    await connect(app, port)
  } catch (error) {
    await quit(app)
    throw error
  }
  return app
}

/** Asks the app to quit; past the limit it is ended by its PID. Answers how it ended, which the result reports apart from the walk. */
async function quit(app) {
  app.socket?.close()
  if (!running(app.child)) return 'already exited'
  const started = Date.now()
  app.child.send('quit')
  const late = Symbol('late')
  if (await Promise.race([app.exited, delay(QUIT_LIMIT_MS, late)]) !== late) return `quit in ${Date.now() - started} ms`
  if (WINDOWS) spawnSync('taskkill.exe', ['/PID', String(app.child.pid), '/T', '/F'], { windowsHide: true })
  else app.child.kill('SIGKILL')
  await app.exited
  return `did not quit within ${QUIT_LIMIT_MS / 1000} s; ended by PID`
}

async function evaluate(app, expression) {
  const result = await app.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

const shows = (app, text) => until(app, `"${text}"`, () => evaluate(app, `document.body?.innerText.includes(${JSON.stringify(text)})`))

/** Presses the enabled button with this accessible name or text, once it is there. */
function press(app, name) {
  return until(app, `button "${name}"`, () => evaluate(app, `(() => {
    const button = [...document.querySelectorAll('main button')].find((entry) => (entry.getAttribute('aria-label') ?? entry.textContent.trim()) === ${JSON.stringify(name)})
    if (!button || button.disabled) return false
    button.click()
    return true
  })()`))
}

async function capture(app, run, name) {
  for (const { width, height } of VIEWPORTS) {
    await app.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await evaluate(app, 'document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))')
    const { data } = await app.call('Page.captureScreenshot', { format: 'png' })
    const file = `${name}@${width}x${height}.png`
    writeFileSync(join(run.out, file), Buffer.from(data, 'base64'))
    run.files.push(file)
  }
  console.log(`captured ${name}`)
}

async function expectRecord(app, run, state) {
  const result = await evaluate(app, 'window.dm.firstLaunch.get()')
  if (!result.ok || result.data.state !== state) throw new Error(`The record is ${JSON.stringify(result)}, not ${state}.`)
  run.checks.push(`record ${state}`)
}

async function walkToFirstFolder(app, run) {
  await shows(app, 'Looking for agents on this computer')
  await capture(app, run, '01-agents-looking')
  await shows(app, 'Found · v2.1.0')
  await capture(app, run, '02-agents-found')
  await press(app, 'Connect Claude Code')
  await shows(app, 'Connected · v2.1.0')
  await shows(app, 'Signed in')
  await capture(app, run, '03-agents-connected')
  await press(app, 'Next')
  await shows(app, 'It is optional')
  await capture(app, run, '04-github')
  await press(app, 'Sign in to GitHub')
  await shows(app, 'Use my GitHub CLI login')
  await capture(app, run, '05-github-dialog')
  await evaluate(app, `[...document.querySelectorAll('[role="dialog"] button')].find((entry) => entry.textContent.trim() === 'Cancel').click()`)
  await press(app, 'Next')
  await shows(app, 'Or add a Forge World')
  await expectRecord(app, run, 'pending')
  await capture(app, run, '06-first-folder')
  await press(app, 'Choose folder')
  await shows(app, 'set up for Dark Mechanicus yet')
  await expectRecord(app, run, 'done')
  await capture(app, run, '07-folder-onboarding')
}

async function afterRestart(app, run) {
  await shows(app, 'set up for Dark Mechanicus yet')
  if (await evaluate(app, `document.querySelector('.first-launch') !== null`)) throw new Error('The wizard shows after a restart.')
  await expectRecord(app, run, 'done')
  await capture(app, run, '08-after-restart')
}

async function skipWithNothingFound(app, run) {
  await shows(app, 'No agents were found on this computer')
  await capture(app, run, '09-agents-none-found')
  await press(app, 'Skip setup')
  await shows(app, 'Track a folder to get started')
  await expectRecord(app, run, 'skipped')
  await capture(app, run, '10-skipped-welcome')
}

/** One start of the app; a failed walk leaves a `failed` capture. */
async function session(profile, run, walk) {
  const app = await launch(profile)
  try {
    await walk(app, run)
  } catch (error) {
    if (running(app.child)) await capture(app, run, 'failed').catch(() => undefined)
    throw error
  } finally {
    run.quits.push({ walk: walk.name, result: await quit(app) })
  }
}

function parseOut(argv) {
  if (argv.length === 0) return join(REPO, 'out', 'first-launch-captures')
  if (argv.length === 2 && argv[0] === '--out') return resolve(argv[1])
  throw new Error('Usage: capture-first-launch.mjs [--out <dir>]')
}

async function main() {
  const run = { out: parseOut(process.argv.slice(2)), files: [], checks: [], quits: [], error: null }
  if (!existsSync(BUILT_MAIN)) throw new Error('Build the app first: npm run build')
  mkdirSync(run.out, { recursive: true })
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-capture-first-launch-')))
  try {
    const walked = createProfile(join(root, 'walk'), true)
    await session(walked, run, walkToFirstFolder)
    await session(walked, run, afterRestart)
    await session(createProfile(join(root, 'skip'), false), run, skipWithNothingFound)
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error)
    console.error(run.error)
    process.exitCode = 1
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  const commit = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  writeFileSync(join(run.out, 'result.json'), `${JSON.stringify({ platform: process.platform, commit, ...run }, null, 2)}\n`)
}

await main()
