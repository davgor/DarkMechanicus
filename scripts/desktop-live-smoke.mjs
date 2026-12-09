/**
 * The live desktop-control smoke (DM-1169, `dc-live-smoke`): the built app (run `npm run build` first) in an isolated
 * instance (`e2e-agent-chat.mjs`'s session: its own profile, `--user-data-dir`, TEMP and stores) drives the desktop
 * fixture window through a real, signed-in omp, once, within 5 minutes and $0.50 of model spend.
 *
 *   node scripts/desktop-live-smoke.mjs --out <dir> --rehearse   the same run on the fake OMP persona (no spend)
 *   node scripts/desktop-live-smoke.mjs --out <dir> --live       the one real run with the installed omp
 *
 * Before the run it lists every running Dark Mechanicus process with its pid, exe path and file version. One counts
 * as lock-aware only when its version is at least this checkout's `package.json` version and a live mutex-probe helper
 * (`DmMutexProbe`) runs under it; every other one is not lock-aware and cannot see this run's control. While any such
 * process runs, a long-lived foreground watcher (`scripts/spike/desktop/foreground.ps1 -LoopMs`) reports the
 * foreground window's pid every `GUARD_POLL_MS`. The guard arms only once control is `active` and the fixture is in
 * front (so the enable confirmation and the relaunch, which put the app's own windows in front, never trip it); armed,
 * the moment the foreground is not the fixture it ends control through the header's own off call (Stop's kill) with
 * the reason `foreground-left-fixture` and fails the run. It is disarmed before the smoke's own Stop and crash steps.
 * It caps exposure at about one action; it does not prevent it.
 *
 * The steps: the app starts with the omp agent connected through an npm-style shim (`dm-live-omp.cmd`, which the app
 * follows to its `.js` and runs with Node, as it runs every npm shim) that runs the real omp
 * (or, rehearsing, the fake persona) with OMP's own `--max-time 5m` and `--max-cost` caps on a cheap model; a
 * fixture-only folder chat answers one plain turn; control is turned on from its header through the native
 * confirmation; a fixed prompt naming only the fixture window has the agent press its button and type "hello"; the
 * header's Stop, clicked by the kill watch, ends control within D §6.2's bounds with no key after (DM-1168's
 * `desktop-stop`); control is turned on again and `taskkill /F` of this instance's DM main leaves no OMP pid, helper or
 * overlay window after 1 s (`desktop-crash`). At the end no `omp-computer-*.png` remains in the real `%TEMP%` or the
 * instance's TEMP, and the global `~/.omp/agent/config.yml` hash is unchanged. Each step runs once; nothing is retried.
 *
 * Writes `<out>/desktop-live-smoke.json` (the record; home paths masked) beside the harness's screenshots and logs,
 * and exits 1 unless every step and check passed.
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DESKTOP_BOUNDS, desktopEnd, desktopLiveHarness as harness, desktopRecords, fakeShotsIn, fixtureActivationPoint, isAlive, removeStaleRoots, runStep, verdict, waitFor } from './e2e-agent-chat.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FAKE_AGENT_CLI = join(REPO, 'src', 'main', 'agentChat', '__fixtures__', 'fakeAgentCli.mjs')
const FOREGROUND_PS1 = join(REPO, 'scripts', 'spike', 'desktop', 'foreground.ps1')
const RECORD_FILE = 'desktop-live-smoke.json'

/** The run's fixed bounds: wall clock and model spend. Never raised after a failure. */
export const SMOKE_BOUNDS = Object.freeze({ wallMs: 5 * 60_000, costUsd: 0.5 })
/**
 * OMP's own caps on each GUI launch the shim starts. A run makes three capped launches (the chat, the enable's relaunch
 * and Stop's relaunch), but only the two that receive the fixed prompts spend, so two caps stay inside $0.50.
 */
export const LAUNCH_CAPS = Object.freeze({ model: 'anthropic/claude-haiku-4-5', thinking: 'minimal', maxTime: '5m', maxCost: '0.24' })
/** The foreground watcher's interval and the bound the record holds its gaps to. */
export const GUARD_POLL_MS = 50
export const GUARD_POLL_BOUND_MS = 100
export const GUARD_REASON = 'foreground-left-fixture'
export const GUARD_STATEMENT = 'The foreground guard caps exposure at about one action; it does not prevent it: input the agent already sent can land before the guard sees the foreground change.'

/** Each step's own fixed deadline (ms); the whole run is also held to SMOKE_BOUNDS.wallMs. */
const DEADLINES = { ready: 60_000, fixture: 20_000, chat: 90_000, enable: 60_000, drive: 150_000, stop: 30_000, crash: 60_000 }

/** `a` against `b` as dotted numeric versions (`0.109.0`, `0.109.0.0`): negative, 0 or positive; null when either is not one. */
export function compareVersions(a, b) {
  const parse = (version) => (typeof version === 'string' && /^\d+(?:\.\d+)*$/.test(version.trim()) ? version.trim().split('.').map(Number) : null)
  const left = parse(a)
  const right = parse(b)
  if (left === null || right === null) return null
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Each running Dark Mechanicus process (`{pid, name, exePath, version, mutexProbe}`) with its lock-awareness: only a
 * version at least `builtVersion` (this checkout's) with a live mutex-probe helper child is lock-aware.
 */
export function classifyDmProcesses(rows, builtVersion) {
  return rows.map((row) => {
    const order = compareVersions(row.version, builtVersion)
    const recent = order !== null && order >= 0
    const lockAware = recent && row.mutexProbe === true
    const reason = lockAware ? 'version at least the build and a live mutex probe'
      : !recent ? `version ${row.version ?? 'unknown'} is not at least ${builtVersion}` : 'no live mutex-probe helper (no dc-machine-owner)'
    return { pid: row.pid, name: row.name, exePath: row.exePath ?? null, version: row.version ?? null, mutexProbe: row.mutexProbe === true, lockAware, reason }
  })
}

/** The guard's state before any event: not armed, control not active, watching for `fixturePid` in front. */
export function guardStart(fixturePid) {
  return { fixturePid, controlActive: false, armed: false, armedAt: null, disarmed: false, tripped: null }
}

function guardSample(state, sample) {
  if (!state.armed) {
    const arms = state.controlActive && sample.pid === state.fixturePid
    return { state: arms ? { ...state, armed: true, armedAt: sample.at } : state, kill: null }
  }
  if (sample.pid === state.fixturePid) return { state, kill: null }
  const tripped = { reason: GUARD_REASON, at: sample.at, pid: sample.pid, hwnd: sample.hwnd ?? null }
  return { state: { ...state, armed: false, tripped }, kill: tripped }
}

/**
 * The foreground guard's one step: `{type: 'control', active}` (control's phase changed), `{type: 'sample', pid, at}`
 * (the watcher's foreground read) or `{type: 'disarm'}`. It arms on the first sample with the fixture in front once
 * control is active, never before; armed, a sample naming any other pid answers `kill` (`foreground-left-fixture`)
 * once. Disarmed or tripped, it does nothing more.
 */
export function guardStep(state, event) {
  if (state.disarmed || state.tripped !== null) return { state, kill: null }
  if (event.type === 'disarm') return { state: { ...state, armed: false, disarmed: true }, kill: null }
  if (event.type === 'control') return { state: { ...state, controlActive: event.active, armed: event.active && state.armed }, kill: null }
  return guardSample(state, event)
}

/** The watcher's samples' count and largest gap (ms) between consecutive reads. */
export function pollGaps(samples) {
  let maxGapMs = 0
  for (let index = 1; index < samples.length; index++) maxGapMs = Math.max(maxGapMs, samples[index].at - samples[index - 1].at)
  return { count: samples.length, maxGapMs }
}

/** The guard held its bound: not required, or its armed reads never more than GUARD_POLL_BOUND_MS apart. */
export function guardPollOk(guard) {
  return !guard.required || (typeof guard.armedSamples?.maxGapMs === 'number' && guard.armedSamples.maxGapMs <= GUARD_POLL_BOUND_MS)
}

/** One JSONL line's assistant spend (`message.usage.cost.total`), else 0. */
function lineCost(line) {
  let entry = null
  try { entry = JSON.parse(line) } catch { return 0 }
  const cost = entry?.message?.role === 'assistant' ? entry.message.usage?.cost?.total : undefined
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : 0
}

/** The spend in an omp session file (JSONL): the sum of every assistant message's `usage.cost.total`. */
export function sessionCost(text) {
  return text.split(/\r?\n/).filter((line) => line.trim()).reduce((total, line) => total + lineCost(line), 0)
}

/**
 * The flags the shim adds to a GUI launch (`--mode …`): the cheap model and thinking unless the app named them, and
 * OMP's own time and cost caps. Other invocations (`--version`, `usage --json`) get none. Serialized into the shim.
 */
export function shimExtraArgs(argv, caps) {
  if (argv[0] !== '--mode') return []
  return [
    ...(argv.includes('--model') ? [] : ['--model', caps.model]), ...(argv.includes('--thinking') ? [] : ['--thinking', caps.thinking]),
    '--max-time', caps.maxTime, '--max-cost', caps.maxCost
  ]
}

/** The run's two fixed prompts. Both name only the fixture window; the fake persona's drive keyword stands in for a rehearsal's. */
export function smokePrompts(title, rehearse) {
  const first = 'Dark Mechanicus live smoke (DM-1169). Reply with the single word ready. Do not call any tool.'
  if (rehearse) return { first, drive: `[computer title="${title}"]` }
  const drive = [
    `Dark Mechanicus live smoke (DM-1169). Act only on the test window titled exactly "${title}"; never touch any other window.`,
    'Run exactly one eval cell (JavaScript) with this code and nothing else, then reply with the word done:',
    `const win = await computer.window({ title: ${JSON.stringify(title)} }); const [btn] = await win.find({ role: "button", title: "Probe button" }); await btn.press(); const [field] = await win.find({ title: "Probe input" }); await field.type("hello");`
  ].join('\n')
  return { first, drive }
}

/** What the drive must leave in the fixture: at least one click and the text "hello". */
export function liveDriven(state) {
  return { ok: (state?.clicks ?? 0) >= 1 && state?.text === 'hello', clicks: state?.clicks ?? null, text: state?.text ?? null }
}

/** `value` with the home folder written `<HOME>` in every string, for the record. */
export function maskHome(value, home) {
  if (!home) return value
  return JSON.parse(JSON.stringify(value, (_key, entry) => (typeof entry === 'string' ? entry.split(home).join('<HOME>') : entry)))
}

/** The PowerShell that lists running Dark Mechanicus mains (not their Chromium children, not the `dm` CLI). */
const DM_PROCESSES_PS = String.raw`
$all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine)
$rows = @()
foreach ($p in $all) {
  $cl = [string]$p.CommandLine
  $dm = ($p.Name -ieq 'DarkMechanicus.exe') -or ($p.Name -ieq 'electron.exe' -and $cl -match 'app\.cjs|out[\\/]main[\\/]index\.js')
  if (-not $dm -or $cl -match '--type=' -or $cl -match 'out[\\/]main[\\/]cli\.js') { continue }
  $probe = $false
  foreach ($c in @($all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.Name -ieq 'powershell.exe' })) {
    if ([string]$c.CommandLine -match '-EncodedCommand\s+(\S+)') {
      try { if ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1])).Contains('DmMutexProbe')) { $probe = $true } } catch { }
    }
  }
  $version = $null
  if ($p.Name -ieq 'DarkMechanicus.exe' -and $p.ExecutablePath) { $version = (Get-Item -LiteralPath $p.ExecutablePath).VersionInfo.ProductVersion }
  $rows += @{ pid = [int]$p.ProcessId; name = $p.Name; exePath = $p.ExecutablePath; version = $version; mutexProbe = $probe }
}
ConvertTo-Json -Compress -Depth 3 -InputObject @($rows)
`

function powershell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`PowerShell failed: ${result.stderr || result.error}`)
  return JSON.parse(result.stdout.trim() || '[]')
}

function sha256File(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null
}

function probeJson(script, args) {
  return new Promise((resolveProbe, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      try { resolveProbe(JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '')) } catch { reject(new Error(`${script}: ${error?.message ?? ''} ${stdout}${stderr}`.trim())) }
    })
  })
}

/** The desktop is drawn (`screen.ps1`): a capture succeeds with drawn pixels; the capture itself is deleted unread. */
async function desktopDrawn(out) {
  const png = join(out, 'preflight-screen.png')
  const shot = await probeJson(join(REPO, 'scripts', 'spike', 'desktop', 'screen.ps1'), ['-Out', png])
  rmSync(png, { force: true })
  if (shot.result !== 'ok' || !(shot.nonBlack > 0)) throw new Error(`The desktop is not drawn: ${JSON.stringify(shot)}`)
  return { result: shot.result, nonBlack: shot.nonBlack }
}

/** Every `omp-computer-*.png` under `dir`, recursively. */
function shotsUnder(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true }).map(String).filter((name) => /(^|[\\/])omp-computer-[^\\/]*\.png$/.test(name)).map((name) => join(dir, name))
}

/** The installed omp (`where omp`) and its version, for a live run. */
function installedOmp() {
  const where = spawnSync('where.exe', ['omp'], { encoding: 'utf8', windowsHide: true })
  const path = where.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => /\.exe$/i.test(line))
  if (!path) throw new Error('omp is not on PATH.')
  const version = spawnSync(path, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim().replace(/^omp\//, '')
  return { path, version }
}

/** The shim's source: restores the person's home for the real omp (its sign-in), adds `shimExtraArgs` and logs each launch. */
function shimSource(configPath) {
  return [
    `const { spawn } = require('node:child_process')`,
    `const { appendFileSync, readFileSync } = require('node:fs')`,
    `const cfg = JSON.parse(readFileSync(${JSON.stringify(configPath)}, 'utf8'))`,
    `const shimExtraArgs = ${shimExtraArgs.toString()}`,
    `const argv = process.argv.slice(2)`,
    `const env = { ...process.env }`,
    `for (const key of Object.keys(env)) if (cfg.unset.includes(key.toUpperCase()) || Object.keys(cfg.env).some((name) => name.toUpperCase() === key.toUpperCase())) delete env[key]`,
    `Object.assign(env, cfg.env)`,
    `const extra = shimExtraArgs(argv, cfg.caps)`,
    `const child = spawn(cfg.command, [...cfg.leading, ...argv, ...extra], { stdio: 'inherit', env, windowsHide: true })`,
    `appendFileSync(cfg.log, JSON.stringify({ shimPid: process.pid, pid: child.pid, argv, extra, at: Date.now() }) + '\\n')`,
    `child.on('error', (error) => { console.error(String(error)); process.exit(1) })`,
    `child.on('exit', (code) => process.exit(code ?? 1))`,
    ''
  ].join('\n')
}

/** Writes the omp shim into the isolated root: the real omp for a live run, the fake persona (through this Node) rehearsing. */
function writeOmpShim(session, { rehearse, omp }) {
  const dir = join(session.root, 'live-shim')
  mkdirSync(dir, { recursive: true })
  const real = { HOME: process.env.USERPROFILE || homedir(), USERPROFILE: process.env.USERPROFILE || homedir(), APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA }
  const config = {
    command: rehearse ? process.execPath : omp.path, leading: rehearse ? [FAKE_AGENT_CLI] : [], caps: LAUNCH_CAPS, log: join(session.root, 'live-launches.jsonl'),
    env: rehearse ? { FAKE_AGENT_PERSONA: 'omp' } : real, unset: rehearse ? [] : ['PI_CODING_AGENT_DIR']
  }
  const configPath = join(dir, 'dm-live-omp.json')
  writeFileSync(configPath, JSON.stringify(config))
  // npm's shim shape (`"%dp0%\<name>.js"`), which the app follows to the script and runs with Node, without cmd.exe.
  writeFileSync(join(dir, 'dm-live-omp.js'), shimSource(configPath))
  writeFileSync(join(dir, 'dm-live-omp.cmd'), '@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\dm-live-omp.js" %*\r\n')
  return { executablePath: join(dir, 'dm-live-omp.cmd'), log: config.log }
}

function shimLaunches(log) {
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line))
}

/** The session hooks the harness's desktop steps read the controlling omp from (the shim's log, not the fake's). */
function agentLaunches(log) {
  return {
    owner(_session, chat) {
      const live = shimLaunches(log).filter((entry) => entry.argv[0] === '--mode' && entry.argv.some((arg) => arg.includes(chat.id)) && isAlive(entry.pid))
      if (live.length !== 1) throw new Error(`Expected one live GUI omp of the chat: ${JSON.stringify(live.map((entry) => entry.pid))}`)
      return { pid: live[0].pid, argv: live[0].argv }
    },
    pids: () => [...new Set(shimLaunches(log).filter((entry) => entry.argv[0] === '--mode').flatMap((entry) => [entry.pid, entry.shimPid]))]
  }
}

/** The spend of every session file in each `--session-dir` the shim's GUI launches named. */
function spentUsd(log) {
  const dirs = [...new Set(shimLaunches(log).filter((entry) => entry.argv.includes('--session-dir')).map((entry) => entry.argv[entry.argv.indexOf('--session-dir') + 1]))]
  const files = dirs.flatMap((dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith('.jsonl')).map((name) => join(dir, name)) : []))
  const sessions = files.map((file) => ({ file, costUsd: sessionCost(readFileSync(file, 'utf8')) }))
  return { sessions, totalUsd: sessions.reduce((sum, entry) => sum + entry.costUsd, 0) }
}

/**
 * The foreground guard: the long-lived watcher (`foreground.ps1 -LoopMs`) feeding `guardStep`. A kill ends control
 * through the header's off call (Stop's own kill) at once and resolves `tripped`.
 */
function startGuard(session, record) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', FOREGROUND_PS1, '-LoopMs', String(GUARD_POLL_MS)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  const guard = { child, state: guardStart(null), samples: [], armedSamples: [], onTrip: null, onArmed: null, kill: null }
  guard.tripped = new Promise((resolveTrip) => { guard.onTrip = resolveTrip })
  createInterface({ input: child.stdout }).on('line', (line) => {
    let sample = null
    try { sample = JSON.parse(line) } catch { return }
    guard.samples.push(sample)
    if (guard.state.armed) guard.armedSamples.push(sample)
    guardEvent(session, guard, { type: 'sample', ...sample })
  })
  record.guard.watcherPid = child.pid
  return guard
}

function guardEvent(session, guard, event) {
  const wasArmed = guard.state.armed
  const { state, kill } = guardStep(guard.state, event)
  guard.state = state
  if (!wasArmed && state.armed) guard.onArmed?.(state.armedAt)
  if (kill === null) return
  const chat = session.desktop.chat
  guard.kill = { ...kill, decidedAt: Date.now() }
  void harness.page(session, harness.requestDesktopControl, chat.folder, chat.id, false).then((answer) => { guard.kill.offRequestedAt = answer.requestedAt }, (error) => { guard.kill.offError = String(error) })
  guard.onTrip(guard.kill)
}

/** Arms the guard for the fixture once control is active, and waits (bounded) for its first fixture-in-front sample. */
async function armGuard(guard, fixturePid) {
  if (guard === null) return null
  guard.state = { ...guard.state, fixturePid }
  const armed = new Promise((resolveArmed) => { guard.onArmed = resolveArmed })
  guardEvent(null, guard, { type: 'control', active: true })
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(`The guard did not arm: ${JSON.stringify(guard.samples.slice(-3))}`)), 2_000).unref())
  return Promise.race([armed, timeout])
}

function disarmGuard(guard) {
  if (guard === null) return
  guardEvent(null, guard, { type: 'disarm' })
}

/** `promise`, failed at once when the guard trips. */
function unlessTripped(guard, promise) {
  if (guard === null) return promise
  return Promise.race([promise, guard.tripped.then((kill) => { throw new Error(`The foreground left the fixture: control ended (${kill.reason}) ${JSON.stringify(kill)}`) })])
}

/** The fixture-only folder chat with its first plain turn answered; the harness's desktop steps then drive it. */
async function smokeChat(session, signal, prompts) {
  await harness.lockCheckFree(session, signal)
  const chat = await harness.openFolderChat(session, signal, prompts.first)
  if (chat.agent !== 'omp') throw new Error(`The smoke chat runs ${chat.agent}, not omp.`)
  session.desktop.chat = { id: chat.id, folder: session.folderPath, sessionId: chat.sessionId }
  return { chat: session.desktop.chat }
}

/** Fails as soon as main pushes the chat's end record (`phase: off`) at or after `since`, naming its reason. */
async function endedEarly(session, signal, since) {
  const end = await waitFor(() => desktopEnd(desktopRecords(session.console), session.desktop.chat.id, since), signal)
  throw new Error(`Control ended during the enable with ${end.reason}: ${JSON.stringify(end)}`)
}

/** Control turned on from the header; an end record before `active` (an unconfirmed status, a failed launch) fails at once. */
async function smokeEnable(session, signal) {
  const { chat } = session.desktop
  await harness.page(session, harness.installDesktopRecorder)
  await harness.until(session, signal, harness.desktopHeaderShows, chat.id, 'off')
  const since = await harness.page(session, () => Date.now())
  const watching = new AbortController()
  signal.addEventListener('abort', () => watching.abort(signal.reason), { once: true })
  const ended = endedEarly(session, watching.signal, since)
  ended.catch(() => {})
  const enabled = await Promise.race([harness.enableControl(session, signal, { chat, via: 'header' }), ended]).finally(() => watching.abort())
  await harness.until(session, signal, harness.desktopHeaderShows, chat.id, 'on')
  return enabled
}

/**
 * The drive: the fixture made the foreground window, the guard armed on it, the fixed prompt answered, the fixture
 * reading back at least one click and "hello", no screenshot in the real TEMP, and the overlay captured over the
 * fixture; then the guard is disarmed before Stop.
 */
async function smokeDrive(session, signal, { guard, prompts, record }) {
  const { chat } = session.desktop
  const { fixture } = session.desktop
  const activated = await session.dialogs.request({ op: 'activate', pid: fixture.pid, ...fixtureActivationPoint(fixture.read()) })
  if (activated.foregroundPid !== fixture.pid) throw new Error(`The fixture is not the foreground window after its activation: ${JSON.stringify(activated)}`)
  const armedAt = await armGuard(guard, fixture.pid)
  record.guard.armedAt = armedAt === null ? null : new Date(armedAt).toISOString()
  await harness.until(session, signal, harness.composeAndSend, chat.id, prompts.drive)
  await unlessTripped(guard, harness.until(session, signal, harness.turnDone, chat.folder, chat.id, { text: prompts.drive }))
  const driven = liveDriven(fixture.read())
  if (!driven.ok) throw new Error(`The fixture was not driven: ${JSON.stringify(driven)}`)
  const overlay = await unlessTripped(guard, harness.captureOverlay(session, signal, 'desktop-live-overlay.png'))
  if (guard?.state.tripped) throw new Error(`The foreground left the fixture: ${JSON.stringify(guard.kill)}`)
  disarmGuard(guard)
  const reached = fakeShotsIn(tmpdir(), record.clock.startMs)
  if (reached.length > 0) throw new Error(`Screenshots reached the real TEMP: ${reached.join(', ')}`)
  return { foregroundPid: activated.foregroundPid, prompt: prompts.drive, fixture: driven, keys: fixture.read().keys.map((key) => key.key), overlay }
}

function preflight(out, rehearse) {
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  const processes = classifyDmProcesses(powershell(DM_PROCESSES_PS), version)
  const configPath = join(process.env.USERPROFILE || homedir(), '.omp', 'agent', 'config.yml')
  const head = spawnSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).stdout.trim()
  return {
    commit: head, builtVersion: version, mode: rehearse ? 'rehearse' : 'live', omp: rehearse ? { path: FAKE_AGENT_CLI, version: 'fake persona' } : installedOmp(),
    dmProcesses: processes, config: { path: configPath, before: sha256File(configPath) }, realTempShotsBefore: fakeShotsIn(tmpdir()).length, out
  }
}

function lockStatement(processes) {
  const unaware = processes.filter((row) => !row.lockAware)
  const person = processes.filter((row) => row.name.toLowerCase() === 'darkmechanicus.exe')
  return {
    anyNotLockAware: unaware.length > 0, personDm: person.map(({ pid, version, lockAware }) => ({ pid, version, lockAware })),
    statement: person.length === 0 ? 'No installed Dark Mechanicus was running during the smoke.'
      : person.every((row) => row.lockAware) ? 'The person\'s Dark Mechanicus was lock-aware during the smoke.'
        : `The person's Dark Mechanicus (${person.map((row) => `pid ${row.pid}, ${row.version}`).join('; ')}) was NOT lock-aware during the smoke: it could not see this run's control. ${GUARD_STATEMENT}`
  }
}

function newRecord(pre) {
  return {
    ticket: 'DM-1169', ...pre, lockAwareness: lockStatement(pre.dmProcesses), bounds: { ...SMOKE_BOUNDS, kill: DESKTOP_BOUNDS, launchCaps: LAUNCH_CAPS },
    guard: { required: false, pollMs: GUARD_POLL_MS, pollBoundMs: GUARD_POLL_BOUND_MS, armedAt: null, watcherPid: null, statement: GUARD_STATEMENT },
    clock: { startMs: Date.now(), startedAt: new Date().toISOString() }, steps: [], checks: {}
  }
}

/** Runs `run` as one verdict step under its deadline, never past the run's wall bound. */
async function step(context, name, run, deadlineMs) {
  const { record, session } = context
  const left = record.clock.startMs + SMOKE_BOUNDS.wallMs - Date.now()
  const result = await runStep(name, (signal) => run(session, signal), { deadlineMs: Math.max(1, Math.min(deadlineMs, left)), onFailure: failureDetail(session) })
  record.steps.push(result)
  return result.ok
}

/** A failed step's view: the last page probe, the latest desktop-control pushes and the app's stderr tail. */
function failureDetail(session) {
  return async () => ({ lastProbe: session.lastProbe, desktopRecords: desktopRecords(session.console).slice(-5), stderrTail: session.stderr.trimEnd().split(/\r?\n/).slice(-20) })
}

async function runSmoke(context) {
  const { session, prompts, guard, record } = context
  const steps = [
    ['setup', async () => harness.setup(session), DEADLINES.ready],
    ['app ready', (_s, signal) => harness.appReady(session, signal), DEADLINES.ready],
    ['fixture', async (_s, signal) => { const fixture = await harness.desktopFixture(session, signal); return { pid: fixture.pid, title: fixture.title } }, DEADLINES.fixture],
    ['chat', (_s, signal) => smokeChat(session, signal, prompts), DEADLINES.chat],
    ['enable', (_s, signal) => smokeEnable(session, signal), DEADLINES.enable],
    ['drive', (_s, signal) => smokeDrive(session, signal, { guard, prompts: { ...prompts, drive: smokePrompts(session.desktop.fixture.title, context.rehearse).drive }, record }), DEADLINES.drive],
    ['stop', (_s, signal) => harness.desktopStop(session, signal), DEADLINES.stop],
    ['crash', (_s, signal) => harness.desktopCrash(session, signal), DEADLINES.crash]
  ]
  for (const [name, run, deadline] of steps) if (!await step(context, name, run, deadline)) break
}

async function cleanup(context) {
  const { session, guard, record, shim } = context
  if (guard !== null) {
    disarmGuard(guard)
    guard.child.kill()
    record.guard = { ...record.guard, tripped: guard.kill, samples: pollGaps(guard.samples), armedSamples: pollGaps(guard.armedSamples) }
  }
  harness.forceKill(session.child)
  if (session.child !== null && harness.isRunning(session.child)) await session.exited
  await harness.closeDesktopFixture(session)
  harness.closeSocket(session)
  harness.stopDialogHelper(session)
  harness.preserveLogs(session)
  const mainLog = join(session.userData, 'logs', 'main.log')
  if (existsSync(mainLog)) copyFileSync(mainLog, join(session.out, 'main.log'))
  record.cost = { ...spentUsd(shim.log), boundUsd: SMOKE_BOUNDS.costUsd }
  record.launches = shimLaunches(shim.log).map(({ pid, shimPid, extra, at }) => ({ pid, shimPid, extra, at }))
}

function finalChecks(context) {
  const { session, record } = context
  const realShots = fakeShotsIn(tmpdir(), record.clock.startMs)
  const isolatedShots = shotsUnder(session.env.TEMP)
  record.temp = { realTempShots: realShots, isolatedTempShots: isolatedShots, clean: realShots.length === 0 && isolatedShots.length === 0 }
  record.config.after = sha256File(record.config.path)
  record.config.unchanged = record.config.before !== null && record.config.before === record.config.after
  record.clock.endedAt = new Date().toISOString()
  record.clock.elapsedMs = Date.now() - record.clock.startMs
  record.clock.withinBound = record.clock.elapsedMs <= SMOKE_BOUNDS.wallMs
  record.cost.withinBound = record.cost.totalUsd <= SMOKE_BOUNDS.costUsd
  record.checks = {
    steps: record.steps.every((entry) => entry.ok), tempClean: record.temp.clean, configUnchanged: record.config.unchanged, clock: record.clock.withinBound,
    cost: record.cost.withinBound, guardNotTripped: !record.guard.tripped, guardPoll: guardPollOk(record.guard)
  }
}

export function parseSmokeArgs(argv) {
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : undefined
  const rehearse = argv.includes('--rehearse')
  const live = argv.includes('--live')
  if (!out || rehearse === live) throw new Error('Usage: node scripts/desktop-live-smoke.mjs --out <dir> (--rehearse | --live)')
  return { out: resolve(out), rehearse }
}

function newContext(pre, rehearse) {
  const record = newRecord(pre)
  const session = harness.createSession(pre.out, null, 'omp', { keys: ['desktop-enable'] })
  const shim = writeOmpShim(session, { rehearse, omp: pre.omp })
  session.agentOverrides = { omp: { kind: 'omp', executablePath: shim.executablePath, version: rehearse ? '18.16.0' : pre.omp.version } }
  session.agentLaunches = agentLaunches(shim.log)
  record.guard.required = record.lockAwareness.anyNotLockAware
  const guard = record.guard.required ? startGuard(session, record) : null
  return { record, session, shim, guard, rehearse, prompts: smokePrompts('', rehearse) }
}

async function main(argv) {
  if (process.platform !== 'win32') throw new Error('The live desktop smoke runs on Windows only.')
  const { out, rehearse } = parseSmokeArgs(argv)
  mkdirSync(out, { recursive: true })
  removeStaleRoots()
  const drawn = await desktopDrawn(out)
  const context = newContext({ ...preflight(out, rehearse), desktop: drawn }, rehearse)
  const { record, session } = context
  try {
    await runSmoke(context)
  } finally {
    await cleanup(context)
  }
  finalChecks(context)
  record.steps.push(await runStep('isolated state removed', async () => harness.removeIsolatedState(session)))
  const result = verdict(record.steps)
  record.ok = result.ok && Object.values(record.checks).every(Boolean)
  const masked = maskHome(record, process.env.USERPROFILE || homedir())
  writeFileSync(join(out, RECORD_FILE), `${JSON.stringify(masked, null, 2)}\n`)
  console.log(JSON.stringify({ ok: record.ok, checks: record.checks, elapsedMs: record.clock.elapsedMs, costUsd: record.cost.totalUsd, steps: record.steps.map(({ name, ok, ms }) => ({ name, ok, ms })) }, null, 2))
  process.exitCode = record.ok ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
