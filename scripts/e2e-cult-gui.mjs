/**
 * Built-app e2e of one cult run on GUI chats, with the real signed-in OMP (DM-1149). Run `npm run build` first.
 *
 *   node scripts/e2e-cult-gui.mjs [--out <dir>] [--model <omp model id>]
 *
 * The app starts from the built sources with an isolated app profile: a temp `--user-data-dir` (its own app database,
 * crash ledger, chat records and sanctums) and a temp `DARKMECHANICUS_HOME`. The person's HOME and OMP agent folder
 * stay real, so OMP's own sign-in works; the inherited OMP/PI/DM session variables of the shell are scrubbed. The
 * harness connects the OMP on PATH as the built-in `omp` agent, founds a General sanctum cult whose charter has the
 * Magos summon one acolyte that writes `hello.html` and publishes it as the Shrine, then conclude, and drives it:
 *
 * 1. start it from the command bar; the Magos's GUI chat streams in the comms pane;
 * 2. once the acolyte joins, Pause; open its watch-only GUI chat from the inspector; the countdown stands still and
 *    the run's pipeline records the pause; Resume, the countdown ticks again and the pipeline records the resume;
 * 3. the Shrine shows `hello.html` in the viewscreen; the run ends completed, or is stopped gracefully at 10 minutes;
 * 4. the app spawned no PTY at all (the wrapper counts every node-pty spawn), no OMP process outside `--mode rpc-ui`
 *    ran under the app, and the crash ledger holds no process and no grant.
 *
 * Every step is logged (`<out>/log.txt`) and screenshotted (`<out>/NN-<step>.png`); `<out>/verdict.json` sums it up,
 * with the model cost read from the members' OMP session files. Limits: 15 minutes and USD 2 for the whole run. The cult
 * is deleted (its sanctum with it), the app quit and the temp profile removed at the end. Exits 1 unless all passed.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUILT_MAIN = join(REPO, 'out', 'main', 'index.js')
const ROOT_PREFIX = 'dm-e2e-cult-gui-'
const DEFAULT_MODEL = 'anthropic/claude-haiku-5-5'
const WINDOW = { width: 1280, height: 800 }
const RUN_LIMIT_MS = 15 * 60_000
const STOP_AFTER_MS = 10 * 60_000
const COST_LIMIT_USD = 2
const POLL_MS = 250
const CULT_NAME = 'E2E hello shrine'
const MAGOS_NAME = 'Magos Testa'

/** The shell's session variables (an OMP session, its grant and pipes) and the switches that change how Electron starts. */
const SCRUBBED_ENV = /^(?:OMP_.*|PI_.*|DM_.*|DARKMECHANICUS_.*|ELECTRON_.*|NODE_OPTIONS)$/i

/** The app's environment: `base` without the scrubbed variables, with the Dark Mechanicus home under `root`. */
export function cultEnv(base, root) {
  const kept = Object.entries(base).filter(([key, value]) => value !== undefined && !SCRUBBED_ENV.test(key))
  return { ...Object.fromEntries(kept), DARKMECHANICUS_HOME: join(root, 'dm-home') }
}

export function parseArgs(argv) {
  const options = { out: join(REPO, 'out', 'e2e-cult-gui'), model: DEFAULT_MODEL }
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]]
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`)
    if (flag === '--out') options.out = resolve(value)
    else if (flag === '--model') options.model = value
    else throw new Error(`Unknown option ${flag} (known: --out, --model)`)
  }
  return options
}

/**
 * The charter: one acolyte writes and publishes `hello.html`, mails its Magos and concludes; the Magos concludes the
 * run once the acolyte has concluded (told by its mail, or seen with `cult_list_acolytes`).
 */
export function charterText(model) {
  return [
    'This is an automated end-to-end test run. Keep every step short and do nothing beyond these steps.',
    `1. Summon exactly one acolyte with cult_summon_acolyte, model ${model}, name "Scribe", and this mission:`,
    '   "Write the file hello.html in your current working folder: a small HTML page whose body is <h1>Hello from the cult</h1>.',
    '   Publish it with cult_shrine (path hello.html). Send your Magos a one-line Skitarii message saying it is published.',
    '   Then call cult_conclude_service with a one-line report, and stop."',
    '2. Do not summon anyone else. Until Scribe has concluded, call cult_list_acolytes, and when its state is not',
    '   concluded or left run the bash command `sleep 15` and check again. A message from Scribe also counts as done.',
    '3. Then call cult_conclude_run with a one-line chronicle, and stop.'
  ].join('\n')
}

/** The cult as `cults.create` takes it: a General sanctum cult, one acolyte, short shutdown windows. */
export function cultDefinition(model) {
  return {
    scope: 'sanctum', folderPath: null, name: CULT_NAME, charter: charterText(model), archetype: 'general',
    magosName: MAGOS_NAME, magosModelId: model, defaultTimeLimitMs: 12 * 60_000, defaultCap: 1,
    acolyteGraceMs: 30_000, magosWindowMs: 30_000
  }
}

/** The model to run: `wanted` when the app offers it, else the cheapest priced one; null when none is offered. */
export function pickModel(options, wanted) {
  return options.find((option) => option.id === wanted)?.id ?? options.find((option) => option.tier !== 'unpriced')?.id ?? null
}

/** Why the ledger is not empty, or null: a missing file is an empty ledger. */
export function ledgerProblem(text) {
  if (text === null) return null
  const ledger = JSON.parse(text)
  const processes = ledger.processes ?? []
  const grants = ledger.grants ?? []
  if (processes.length === 0 && grants.length === 0) return null
  return `the crash ledger still holds ${processes.length} process(es) and ${grants.length} grant(s): ${text}`
}

/** The descendants of `rootPid` in `ps -axo pid=,ppid=,command=` output. */
export function descendants(psText, rootPid) {
  const rows = psText.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }))
  const found = []
  const parents = new Set([rootPid])
  for (let grew = true; grew;) {
    grew = false
    for (const row of rows) {
      if (parents.has(row.ppid) && !parents.has(row.pid)) {
        parents.add(row.pid)
        found.push(row)
        grew = true
      }
    }
  }
  return found
}

/** OMP processes under the app that are not GUI chats: a member in a terminal would run omp without `--mode rpc-ui`. */
export function terminalMembers(processes) {
  return processes.filter((row) => /(^|\/)omp(\s|$)/.test(row.command) && !row.command.includes('--mode rpc-ui'))
}

/** The summed `usage.cost.total` of an OMP session file's assistant messages, in USD. */
export function sessionCost(jsonlText) {
  let total = 0
  for (const line of jsonlText.split('\n')) {
    if (!line.includes('"usage"')) continue
    try {
      const cost = JSON.parse(line).message?.usage?.cost?.total
      if (typeof cost === 'number' && Number.isFinite(cost)) total += cost
    } catch {
      // A torn last line (the session was still writing) holds no settled usage.
    }
  }
  return total
}

/** Whether the countdown stood still: the same text twice, and the frozen style. */
export function frozen(first, second) {
  return first.frozen && second.frozen && first.text === second.text && first.text !== ''
}

/** The run event kinds a pipeline holds, in order. */
export function eventKinds(entries) {
  return entries.filter((entry) => entry.kind === 'event').map((entry) => entry.eventKind)
}

/** Why the ended run does not count, or null: it must have ended completed or stopped. */
export function endProblem(run) {
  if (run.state !== 'ended') return `the run is ${run.state}, not ended`
  return run.endReason === 'completed' || run.endReason === 'stopped' ? null : `the run ended ${run.endReason}`
}

export function pngSize(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.toString('latin1', 12, 16) !== 'IHDR') throw new Error('Not a PNG.')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * The Electron entry: the package's version, a `quit` message quits, `resize` sets the content size, and `ptys` answers
 * every node-pty spawn so far. node-pty is loaded here first and its `spawn` wrapped in place, so main's own load of it
 * (the same cached module) counts every PTY the app starts.
 */
export function wrapperSource({ repo, main, version }) {
  return [
    `const { app, BrowserWindow } = require('electron')`,
    `app.setAppPath(${JSON.stringify(repo)})`,
    `app.setVersion(${JSON.stringify(version)})`,
    `const ptySpawns = []`,
    `try {`,
    `  const pty = require(require.resolve('node-pty', { paths: [${JSON.stringify(repo)}] }))`,
    `  const spawnPty = pty.spawn`,
    `  pty.spawn = (file, args, options) => { ptySpawns.push({ file: String(file), at: new Date().toISOString() }); return spawnPty(file, args, options) }`,
    `} catch (error) { ptySpawns.push({ loadError: String(error) }) }`,
    `process.on('disconnect', () => app.quit())`,
    `process.on('message', (message) => {`,
    `  if (message === 'quit') app.quit()`,
    `  if (message === 'ptys') process.send({ type: 'ptys', spawns: ptySpawns })`,
    `  if (message?.type === 'resize') {`,
    `    const [window] = BrowserWindow.getAllWindows()`,
    `    if (window?.isMaximized()) window.unmaximize()`,
    `    window?.setContentSize(message.width, message.height)`,
    `  }`,
    `})`,
    `require(${JSON.stringify(main)})`,
    ''
  ].join('\n')
}

const SEED_SOURCE = `
import { openAppDatabase } from './src/main/desktop/appDatabase'
import { createAgentRegistry } from './src/main/desktop/agentRegistry'
const seed = JSON.parse(process.argv[2])
const db = openAppDatabase(seed.userData)
try {
  createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: seed.omp, version: seed.version, connectedVia: 'found' })
} finally {
  db.close()
}
`

// ---------------------------------------------------------------------------------------------------------------- run

function log(session, line) {
  const text = `${new Date().toISOString()} ${line}`
  console.log(text)
  session.log.push(text)
}

function createSession(options) {
  mkdirSync(options.out, { recursive: true })
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), ROOT_PREFIX)))
  writeFileSync(join(root, 'harness.json'), JSON.stringify({ pid: process.pid }))
  return {
    ...options, root, userData: join(root, 'user-data'), env: cultEnv(process.env, root), wrapper: join(root, 'app.cjs'),
    started: Date.now(), log: [], steps: [], shots: [], child: null, page: null, port: null, cultId: null, runId: null,
    magos: null, acolyte: null, stdout: '', stderr: '', ptyReply: null, cost: null
  }
}

/** The OMP on PATH (the person's signed-in CLI) and its version. */
function findOmp(env) {
  const path = execFileSync('/usr/bin/which', ['omp'], { env, encoding: 'utf8' }).trim()
  const version = /(\d+\.\d+\.\d+)/.exec(execFileSync(path, ['--version'], { env, encoding: 'utf8' }))?.[1]
  if (!path || !version) throw new Error('No OMP on PATH: install and sign in to OMP first.')
  return { path, version }
}

function seed(session, omp) {
  mkdirSync(session.userData, { recursive: true })
  mkdirSync(session.env.DARKMECHANICUS_HOME, { recursive: true })
  const bundle = join(session.root, 'seed.cjs')
  buildSync({ absWorkingDir: REPO, stdin: { resolveDir: REPO, contents: SEED_SOURCE, loader: 'ts' }, outfile: bundle,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', logLevel: 'warning' })
  const result = spawnSync(process.execPath, [bundle, JSON.stringify({ userData: session.userData, omp: omp.path, version: omp.version })],
    { env: session.env, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Seeding the app database failed: ${result.stderr || result.error}`)
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  writeFileSync(session.wrapper, wrapperSource({ repo: REPO, main: BUILT_MAIN, version }))
}

async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return port
}

async function launch(session) {
  session.port = await freePort()
  const args = [session.wrapper, `--remote-debugging-port=${session.port}`, `--user-data-dir=${session.userData}`]
  session.child = spawn(require('electron'), args, { cwd: REPO, env: session.env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  session.child.stdout.on('data', (chunk) => { session.stdout += chunk })
  session.child.stderr.on('data', (chunk) => { session.stderr += chunk })
  session.child.on('message', (message) => { if (message?.type === 'ptys') session.ptyReply = message.spawns })
  session.exited = new Promise((done) => session.child.once('exit', (code, signal) => done({ code, signal })))
  log(session, `launched the built app, pid ${session.child.pid}, CDP port ${session.port}, profile ${session.userData}`)
}

const running = (child) => child !== null && child.exitCode === null && child.signalCode === null

async function waitFor(session, what, condition, timeoutMs) {
  const until = Date.now() + timeoutMs
  for (;;) {
    if (!running(session.child)) throw new Error(`${what}: the app exited`)
    const value = await condition()
    if (value) return value
    if (Date.now() > until) throw new Error(`${what}: not within ${Math.round(timeoutMs / 1000)} s (last: ${JSON.stringify(session.last ?? null)})`)
    await delay(POLL_MS)
  }
}

async function connect(session) {
  const target = await waitFor(session, 'renderer target', async () => {
    const list = await fetch(`http://127.0.0.1:${session.port}/json/list`).then((response) => response.json(), () => [])
    return list.find((entry) => entry.type === 'page' && entry.url.includes('/renderer/index.html'))
  }, 30_000)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('CDP socket did not open')) })
  const pending = new Map()
  let next = 0
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    const entry = pending.get(message.id)
    if (entry === undefined) return
    pending.delete(message.id)
    if (message.error) entry.fail(new Error(`CDP ${message.error.message}`))
    else entry.done(message.result)
  }
  session.page = {
    socket,
    call: (method, params = {}) => new Promise((done, fail) => {
      const id = ++next
      pending.set(id, { done, fail })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
}

async function evaluate(session, expression) {
  const result = await session.page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

/** Runs `fn` in the page with JSON arguments. */
function inPage(session, fn, ...args) {
  return evaluate(session, `(${fn.toString()})(...${JSON.stringify(args)})`)
}

/** Polls `fn` in the page until it answers `{ok: true}`. */
function untilPage(session, what, timeoutMs, fn, ...args) {
  return waitFor(session, what, async () => {
    session.last = await inPage(session, fn, ...args)
    return session.last?.ok ? session.last : null
  }, timeoutMs)
}

async function screenshot(session, name, selector = null) {
  const clip = selector === null ? null : await inPage(session, (css) => {
    const box = document.querySelector(css)?.getBoundingClientRect()
    return box ? { x: box.left, y: box.top, width: box.width, height: box.height, scale: 1 } : null
  }, selector)
  const { data } = await session.page.call('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })
  const bytes = Buffer.from(data, 'base64')
  const size = pngSize(bytes)
  if (size.width < 50 || size.height < 50) throw new Error(`${name}: the capture is only ${size.width}x${size.height}`)
  const file = `${String(session.shots.length + 1).padStart(2, '0')}-${name}.png`
  writeFileSync(join(session.out, file), bytes)
  session.shots.push(file)
  log(session, `screenshot ${file} (${size.width}x${size.height})`)
  return file
}

/** Runs one step once; a failure is logged, screenshotted when the page is up, and ends the run. */
async function step(session, name, run) {
  const started = Date.now()
  log(session, `[step] ${name}`)
  try {
    const detail = await run()
    session.steps.push({ name, ok: true, ms: Date.now() - started, detail: detail ?? null })
    log(session, `[ok] ${name} (${Date.now() - started} ms) ${detail === undefined ? '' : JSON.stringify(detail)}`)
    return detail
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    session.steps.push({ name, ok: false, ms: Date.now() - started, detail: { error: message } })
    log(session, `[FAIL] ${name}: ${message}`)
    if (session.page !== null) await screenshot(session, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-failed`).catch(() => {})
    throw error
  }
}

// ------------------------------------------------------------------------------------------------------- page probes

function readyProbe() {
  return (async () => {
    if (typeof window.dm !== 'object' || !document.getElementById('root')?.firstElementChild) return { ok: false, reason: 'renderer not mounted' }
    const agent = (await window.dm.listAgents()).find((entry) => entry.id === 'omp')
    if (agent === undefined) return { ok: false, reason: 'omp not listed' }
    const auth = await window.dm.agentStatus('omp')
    return { ok: auth.state === 'signed_in', reason: `omp ${auth.state}`, version: agent.version, path: agent.executablePath }
  })()
}

function installRecorder() {
  window.__cultE2e = { deltas: {} }
  window.dm.agentChat.onEvent((event) => {
    if (event.type === 'delta') window.__cultE2e.deltas[event.chatId] = (window.__cultE2e.deltas[event.chatId] ?? 0) + 1
  })
  return { ok: true }
}

function models() {
  return window.dm.cults.models(true)
}

function createCult(input) {
  return window.dm.cults.create(input)
}

function openCult(name) {
  const row = [...document.querySelectorAll('button.cult-row')].find((button) => button.textContent.includes(name))
  if (!row) return { ok: false, reason: 'cult not in the sidebar' }
  row.click()
  return { ok: !!document.querySelector('.cult-command-bar') }
}

function clickIn(scope, label) {
  const button = [...(document.querySelector(scope)?.querySelectorAll('button') ?? [])].find((entry) => entry.textContent.trim() === label)
  if (!button || button.disabled) return { ok: false, scope, label, found: !!button }
  button.click()
  return { ok: true }
}

async function runOf(cultId) {
  const result = await window.dm.cults.runs(cultId)
  if (!result.ok) return { ok: false, error: result.error.message }
  const detail = result.data[0]
  if (!detail) return { ok: false, reason: 'no run yet' }
  const { run, members, shrine } = detail
  return {
    ok: true, run: { id: run.id, state: run.state, endReason: run.endReason, workDir: run.workDir },
    members: members.map((member) => ({ chatId: member.chatId, role: member.role, displayName: member.displayName, leftAt: member.leftAt, model: member.model })),
    shrine: shrine === null ? null : { path: shrine.path, kind: shrine.kind, publishedBy: shrine.publishedBy }
  }
}

function magosStreams(chatId) {
  const section = document.querySelector('.cult-comms section.agent-chat')
  const deltas = window.__cultE2e.deltas[chatId] ?? 0
  const bubbles = section ? section.querySelectorAll('.chat-transcript li.chat-msg').length : 0
  return {
    ok: !!section && section.getAttribute('data-watch-only') !== 'true' && deltas > 0 && bubbles > 0,
    deltas, bubbles, label: section?.getAttribute('aria-label') ?? null, composer: !!document.getElementById(`agent-message-${chatId}`)
  }
}

function selectChip(name) {
  const chip = [...document.querySelectorAll('.cult-roster-strip button.cult-chip')].find((button) => button.textContent.includes(name))
  if (!chip) return { ok: false, reason: 'no roster chip' }
  if (chip.getAttribute('aria-pressed') !== 'true') chip.click()
  return { ok: !!document.querySelector('.cult-inspector') }
}

/** What the comms pane shows for a watched member: its tab, and its chat section's attributes and content. */
function watchedView(name) {
  const tab = [...document.querySelectorAll('.cult-comms-tab [role="tab"]')].find((entry) => entry.textContent.includes(name)) ?? null
  const section = document.querySelector('.cult-comms section.agent-chat')
  if (tab === null || section === null) return { tab: tab?.textContent ?? null, section: section !== null }
  return {
    tab: tab.textContent, selected: tab.getAttribute('aria-selected') === 'true', watchOnly: section.getAttribute('data-watch-only'),
    label: section.getAttribute('aria-label'), composer: section.querySelector('textarea') !== null,
    refused: section.textContent.includes('is not tracked by Dark Mechanicus'), rows: section.querySelectorAll('.chat-transcript li').length
  }
}

/** Whether a watched member's view is its watch-only GUI chat, rendering its transcript rather than a refusal. */
export function watchVerdict(seen, name) {
  return seen.selected === true && (seen.tab ?? '').includes('watch only') && seen.watchOnly === 'true' && seen.label === `${name} chat` &&
    seen.refused === false && seen.rows > 0
}

function watchShown(session, name) {
  return waitFor(session, 'acolyte watch-only GUI chat', async () => {
    session.last = await inPage(session, watchedView, name)
    return watchVerdict(session.last, name) ? session.last : null
  }, 30_000)
}

function countdown() {
  const element = document.querySelector('.cult-countdown')
  const state = document.querySelector('.cult-run-state')?.textContent ?? null
  return { ok: !!element, text: element?.textContent ?? '', frozen: element?.classList.contains('is-frozen') ?? false, state }
}

async function pipelineKinds(runId) {
  const entries = []
  for (let after = 0; ;) {
    const page = await window.dm.cults.pipeline(runId, { afterSeq: after, limit: 200 })
    if (!page.ok) throw new Error(page.error.message)
    entries.push(...page.data.entries)
    if (!page.data.hasMore) return entries.map(({ kind, eventKind, text }) => ({ kind, eventKind, text }))
    after = page.data.nextAfterSeq
  }
}

function pageText(phrase) {
  return { ok: true, found: document.body.innerText.includes(phrase) }
}

function shrineShown() {
  const frame = document.querySelector('.cc-viewscreen-window iframe.shrine-frame, .shrine-panel[data-compact="true"] iframe.shrine-frame')
  return { ok: !!frame, title: frame?.title ?? null }
}

function deleteCult(cultId) {
  return window.dm.cults.delete(cultId)
}

// ------------------------------------------------------------------------------------------------------------ steps

async function startApp(session) {
  const omp = findOmp(session.env)
  seed(session, omp)
  await launch(session)
  await connect(session)
  await session.page.call('Runtime.enable')
  const ready = await untilPage(session, 'OMP connected and signed in', 60_000, readyProbe)
  await inPage(session, installRecorder)
  await session.child.send({ type: 'resize', ...WINDOW })
  await waitFor(session, 'window size', async () => {
    session.last = await evaluate(session, '({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, screen: [screen.availWidth, screen.availHeight] })')
    return session.last.width === WINDOW.width && session.last.height === WINDOW.height
  }, 10_000)
  return { omp: omp.path, ompVersion: omp.version, agentVersion: ready.version }
}

async function foundCult(session) {
  const listed = await inPage(session, models)
  if (!listed.ok) throw new Error(`cults.models: ${listed.error.message}`)
  const model = pickModel(listed.data.options, session.model)
  if (model === null) throw new Error(`no model offered: ${listed.data.reason}`)
  session.model = model
  const created = await inPage(session, createCult, cultDefinition(model))
  if (!created.ok) throw new Error(`cults.create: ${created.error.message}`)
  session.cultId = created.data.id
  // The sidebar's list loads on mount and hears run pushes only; a cult founded over the bridge shows after a reload.
  await evaluate(session, 'location.reload(), true')
  await delay(500)
  await untilPage(session, 'OMP connected and signed in after reload', 60_000, readyProbe)
  await inPage(session, installRecorder)
  await untilPage(session, 'cult page open', 15_000, openCult, CULT_NAME)
  await screenshot(session, 'founded')
  return { cultId: session.cultId, model, archetype: created.data.archetype, scope: created.data.folderPath === null ? 'sanctum' : 'folder' }
}

async function startRun(session) {
  await untilPage(session, 'Start', 10_000, clickIn, '.cult-command-bar', 'Start')
  const state = await untilPage(session, 'run running', 90_000, async (cultId) => {
    const result = await window.dm.cults.runs(cultId)
    const run = result.ok ? result.data[0]?.run : null
    return { ok: run?.state === 'running', state: run?.state ?? null, runId: run?.id ?? null }
  }, session.cultId)
  session.runId = state.runId
  log(session, `run ${state.runId} started: ${state.state}`)
  const run = await untilPage(session, 'Magos joined', 30_000, runOf, session.cultId)
  session.magos = run.members.find((member) => member.role === 'magos')
  const streamed = await untilPage(session, 'Magos GUI chat streams', 120_000, magosStreams, session.magos.chatId)
  await screenshot(session, 'magos-chat')
  return { runId: session.runId, workDir: run.run.workDir, magos: session.magos, streamed }
}

/** The page's roster strip with an acolyte chip: main lists a summoned member before its push reaches the page. */
function acolyteChip() {
  const chip = [...document.querySelectorAll('.cult-roster-strip button.cult-chip:not(.is-magos)')][0]
  return { ok: !!chip, chips: document.querySelectorAll('.cult-roster-strip button.cult-chip').length }
}

async function pauseAndWatch(session) {
  await untilPage(session, 'acolyte on the roster', 4 * 60_000, acolyteChip)
  await untilPage(session, 'Pause', 10_000, clickIn, '.cult-command-bar', 'Pause')
  await untilPage(session, 'run paused', 15_000, (state) => {
    const badge = document.querySelector('.cult-run-state')?.textContent
    return { ok: badge === state, badge }
  }, 'Paused')
  const detail = await inPage(session, runOf, session.cultId)
  session.acolyte = detail.members.find((member) => member.role === 'acolyte')
  log(session, `paused (acolyte ${session.acolyte.displayName} joined)`)
  await untilPage(session, 'acolyte chip', 30_000, selectChip, session.acolyte.displayName)
  await untilPage(session, 'Watch chat', 10_000, clickIn, '.cult-inspector', 'Watch chat')
  const watch = await watchShown(session, session.acolyte.displayName)
  await screenshot(session, 'acolyte-watch')
  return { acolyte: session.acolyte, watch }
}

async function frozenCountdown(session) {
  const first = await untilPage(session, 'countdown', 5_000, countdown)
  await delay(3_000)
  const second = await inPage(session, countdown)
  if (!frozen(first, second)) throw new Error(`the countdown did not stand still while paused: ${JSON.stringify({ first, second })}`)
  const kinds = eventKinds(await inPage(session, pipelineKinds, session.runId))
  if (!kinds.includes('paused')) throw new Error(`the pipeline has no paused notice: ${kinds.join(', ')}`)
  const aside = await inPage(session, pageText, 'paused this cult')
  await screenshot(session, 'paused')
  return { first, second, pipeline: kinds, pausedAsideInWatchedChat: aside.found }
}

async function resumeRun(session) {
  await untilPage(session, 'Resume', 10_000, clickIn, '.cult-command-bar', 'Resume')
  const before = await untilPage(session, 'run running again', 15_000, () => {
    const element = document.querySelector('.cult-countdown')
    const badge = document.querySelector('.cult-run-state')?.textContent
    return { ok: badge === 'Running' && !element?.classList.contains('is-frozen'), text: element?.textContent ?? '' }
  })
  const ticking = await untilPage(session, 'countdown ticks again', 5_000, (text) => {
    const now = document.querySelector('.cult-countdown')?.textContent ?? ''
    return { ok: now !== text, text: now }
  }, before.text)
  const kinds = eventKinds(await inPage(session, pipelineKinds, session.runId))
  if (!kinds.includes('resumed')) throw new Error(`the pipeline has no resumed notice: ${kinds.join(', ')}`)
  await screenshot(session, 'resumed')
  return { before: before.text, after: ticking.text, pipeline: kinds }
}

/** Cost so far, from every member chat's OMP session files in the temp profile. */
function measureCost(session) {
  const root = join(session.userData, 'agents', 'omp')
  if (!existsSync(root)) return 0
  let total = 0
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.jsonl') && statSync(path).size > 0) total += sessionCost(readFileSync(path, 'utf8'))
    }
  }
  walk(root)
  return total
}

async function captureShrine(session, detail) {
  if (session.shrineShot || detail.shrine === null || detail.run.state === 'ended') return
  session.shrineShot = 'pending'
  try {
    await untilPage(session, 'Shrine in the viewscreen', 15_000, shrineShown)
    await delay(1_500)
    await screenshot(session, 'viewscreen-shrine')
    await screenshot(session, 'viewscreen-shrine-closeup', '.cult-room')
    session.shrineShot = detail.shrine
    log(session, `Shrine published: ${JSON.stringify(detail.shrine)}`)
  } catch (error) {
    session.shrineShot = null
    log(session, `Shrine capture failed: ${error.message}`)
  }
}

async function pressStop(session, why) {
  log(session, `pressing Stop: ${why}`)
  await untilPage(session, 'Stop', 10_000, clickIn, '.cult-command-bar', 'Stop')
  await untilPage(session, 'Stop gracefully', 10_000, clickIn, '[role="dialog"]', 'Stop gracefully')
  session.stopped = why
}

async function awaitEnd(session) {
  for (;;) {
    const detail = await inPage(session, runOf, session.cultId)
    await captureShrine(session, detail)
    if (detail.run.state === 'ended') return detail
    const cost = measureCost(session)
    if (!session.stopped && Date.now() - session.runStarted > STOP_AFTER_MS) await pressStop(session, 'not concluded within 10 minutes')
    if (!session.stopped && cost > COST_LIMIT_USD * 0.8) await pressStop(session, `cost USD ${cost.toFixed(4)} near the limit`)
    if (Date.now() - session.started > RUN_LIMIT_MS) throw new Error(`the run did not end within 15 minutes (state ${detail.run.state})`)
    if (!running(session.child)) throw new Error('the app exited')
    await delay(1_000)
  }
}

async function runEnds(session) {
  const detail = await awaitEnd(session)
  const problem = endProblem(detail.run)
  if (problem !== null) throw new Error(problem)
  if (!session.shrineShot || session.shrineShot === 'pending') throw new Error('the Shrine was never shown in the viewscreen while the run was live')
  await delay(1_000)
  await screenshot(session, 'ended')
  return { state: detail.run.state, endReason: detail.run.endReason, stoppedBecause: session.stopped ?? null, shrine: session.shrineShot }
}

async function ptySpawns(session) {
  session.ptyReply = null
  session.child.send('ptys')
  return waitFor(session, 'pty spawn report', async () => session.ptyReply, 5_000)
}

async function noTerminalsAndEmptyLedger(session) {
  const ledgerFile = join(session.userData, 'cults', 'ledger.json')
  const memberGone = async () => {
    const tree = descendants(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }), session.child.pid)
    session.last = { omp: tree.filter((row) => /(^|\/)omp(\s|$)/.test(row.command)).map((row) => row.command.slice(0, 160)) }
    return session.last.omp.length === 0 && ledgerProblem(existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8') : null) === null
  }
  await waitFor(session, 'member processes gone and ledger empty', memberGone, 30_000)
  const spawns = await ptySpawns(session)
  if (spawns.length > 0) throw new Error(`the app spawned PTYs: ${JSON.stringify(spawns)}`)
  const ledger = existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8') : null
  return { ptySpawns: spawns.length, ledger: ledger === null ? 'no ledger file (empty)' : JSON.parse(ledger), seenTerminalMembers: session.terminalMembers ?? [] }
}

/** Samples the app's process tree while the run is live: an omp outside rpc-ui would be a terminal member. */
function watchProcesses(session) {
  session.terminalMembers = []
  const timer = setInterval(() => {
    if (!running(session.child)) return
    try {
      const tree = descendants(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }), session.child.pid)
      for (const row of terminalMembers(tree)) session.terminalMembers.push(row.command.slice(0, 200))
      session.rpcMembersSeen = Math.max(session.rpcMembersSeen ?? 0, tree.filter((row) => row.command.includes('--mode rpc-ui')).length)
    } catch {
      // ps raced an exit; the next sample covers it.
    }
  }, 2_000)
  return () => clearInterval(timer)
}

/** Deletes the cult through the app (its member chats, grants and sanctum); null when it was never founded. */
async function removeCult(session) {
  if (session.cultId === null) return null
  const sanctum = join(session.userData, 'cults', session.cultId)
  if (session.page !== null && running(session.child)) {
    const deleted = await inPage(session, deleteCult, session.cultId)
    if (!deleted.ok) throw new Error(`cults.delete: ${deleted.error.message}`)
  }
  if (existsSync(sanctum)) throw new Error(`the sanctum ${sanctum} was not removed by deleting the cult`)
  return sanctum
}

/** Asks the app to quit; kills only the app it started, by pid, when it has not exited 20 s later. */
async function quitApp(session) {
  session.page?.socket.close()
  if (!running(session.child)) return
  session.child.send('quit')
  const exit = await Promise.race([session.exited, delay(20_000).then(() => null)])
  if (exit === null && running(session.child)) process.kill(session.child.pid, 'SIGKILL')
}

async function cleanup(session) {
  let removed
  try {
    removed = await removeCult(session)
  } finally {
    await quitApp(session)
    writeFileSync(join(session.out, 'main-output.txt'), `${session.stdout}\n--- stderr ---\n${session.stderr}`)
    rmSync(session.root, { recursive: true, force: true, maxRetries: 3 })
  }
  if (existsSync(session.root)) throw new Error(`the temp profile ${session.root} could not be removed`)
  return { cultDeleted: removed !== null, sanctumRemoved: removed, profileRemoved: true }
}

async function scenario(session) {
  await step(session, 'app ready', () => startApp(session))
  await step(session, 'cult founded', () => foundCult(session))
  session.runStarted = Date.now()
  const stopWatching = watchProcesses(session)
  try {
    await step(session, 'started: Magos GUI chat streams', () => startRun(session))
    await step(session, 'paused: acolyte watch-only GUI chat', () => pauseAndWatch(session))
    await step(session, 'paused: countdown frozen and notice', () => frozenCountdown(session))
    await step(session, 'resumed', () => resumeRun(session))
    await step(session, 'ended', () => runEnds(session))
  } finally {
    stopWatching()
  }
  await step(session, 'no member PTY and empty ledger', async () => {
    const result = await noTerminalsAndEmptyLedger(session)
    if (session.terminalMembers.length > 0) throw new Error(`omp ran outside rpc-ui: ${session.terminalMembers.join(' | ')}`)
    return { ...result, rpcUiMembersSeenAtOnce: session.rpcMembersSeen ?? 0 }
  })
}

async function main(argv) {
  if (!existsSync(BUILT_MAIN)) throw new Error('out/main/index.js is missing: run `npm run build` first.')
  const session = createSession(parseArgs(argv))
  log(session, `e2e-cult-gui: out ${session.out}, temp root ${session.root}`)
  try {
    await scenario(session)
  } catch {
    // The failed step is recorded; cleanup still runs.
  }
  session.cost = measureCost(session)
  log(session, `model cost USD ${session.cost.toFixed(4)} (from the members' OMP session files), elapsed ${Math.round((Date.now() - session.started) / 1000)} s`)
  await step(session, 'cleanup: cult, sanctum and temp profile removed', () => cleanup(session)).catch(() => {})
  const elapsedMs = Date.now() - session.started
  const withinLimits = elapsedMs <= RUN_LIMIT_MS && session.cost <= COST_LIMIT_USD
  const ok = withinLimits && session.steps.length > 0 && session.steps.every((entry) => entry.ok)
  const verdict = { ok, elapsedMs, costUsd: Number(session.cost.toFixed(4)), model: session.model, limits: { ms: RUN_LIMIT_MS, usd: COST_LIMIT_USD }, steps: session.steps, screenshots: session.shots }
  log(session, `verdict: ${ok ? 'PASS' : 'FAIL'}`)
  writeFileSync(join(session.out, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`)
  writeFileSync(join(session.out, 'log.txt'), `${session.log.join('\n')}\n`)
  process.exitCode = ok ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
