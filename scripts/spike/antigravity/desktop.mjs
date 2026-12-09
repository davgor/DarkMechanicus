/**
 * DM-1247 throwaway probe: which desktop-control backend can an Antigravity chat use on Windows?
 *
 *   node scripts/spike/antigravity/desktop.mjs k1 --out <dir>   OMP as actuator: a model-less `omp --mode rpc-ui` with
 *        the computer overlay (temp root, GUI-chat argv shape), asked only zero-model requests: `/session info`, user
 *        `bash` (tool commands are mounted there?), `get_state`, `get_session_stats`. No free-text prompt is ever sent,
 *        so no model turn can start. Nothing touches the desktop.
 *   node scripts/spike/antigravity/desktop.mjs k2 --out <dir>   K2 + K5: compiles `desktopHelper.cs` with Windows' own
 *        csc.exe (as scripts/agentJobAssembly.mjs does), starts it through a PowerShell host that loads the assembly
 *        from a 'DMA1' stdin frame (as windowsAgentJob.ts does), and drives the Sprint 5 fixture window only: whole-desktop
 *        screenshot (kept only as numbers), UIA tree read, UIA Invoke of "Probe button", typed "hello", a SendInput
 *        click at the button's centre taken from the screenshot frame, and an Escape, while the Sprint 5 low-level
 *        keyboard hook (`esc-hook.ps1`) records each Escape's LLKHF_INJECTED flag. Then K5: kill timings of a looping
 *        helper (tagged keys the hook swallows) under a node stand-in tree (taskkill /T /F) and alone (TerminateProcess),
 *        and of an idle `agy acp` tree (initialize only, zero turns).
 *   node scripts/spike/antigravity/desktop.mjs closing           lists every process and window this probe could
 *        have left: probe roots, helper hosts, hooks, fixtures, omp/agy started from a dm1247 temp root.
 *
 * Every input command of the helper refuses unless the fixture is the foreground window, and a click also unless the
 * point lies inside the fixture. Whole-desktop PNGs are deleted as soon as their crop to the fixture is written.
 * Imported by no product code.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, win32 } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { cleanEnv, cropPng, killTree, launchFixture, waitFor } from '../desktop/fixture.mjs'
import { shouldKill } from '../desktop/escDecision.mjs'
import { msBetween, nowNs, pidAlive, startHook } from '../desktop/overlay/control.mjs'
import { AGY } from './acp.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODE = process.argv[2]
const flag = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at === -1 ? fallback : process.argv[at + 1] }
const OUT = resolve(flag('out', join(tmpdir(), 'dm1247-out')))
const OMP = join(homedir(), 'AppData', 'Local', 'omp', 'omp.exe')
const TITLE = 'DM-1247 fixture'
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const round = (value) => Math.round(value * 10) / 10
mkdirSync(OUT, { recursive: true })

// ---------------------------------------------------------------------------------------------------------------- K1

/** One model-less OMP session: sends `requests` one at a time after `ready`, then `get_session_stats`, then closes stdin. */
function ompSession(requests) {
  const root = mkdtempSync(join(tmpdir(), 'dm1247-omp-'))
  writeFileSync(join(root, 'config.yml'), 'setupVersion: 3\ncomputer:\n  enabled: true\n  display: all\n')
  writeFileSync(join(root, 'instructions.md'), 'DM-1247 K1: no prompt is sent.')
  const args = ['--mode', 'rpc-ui', '--cwd', root, '--append-system-prompt', join(root, 'instructions.md'), '--config', join(root, 'config.yml'),
    '--session-dir', join(root, 'sessions'), '--max-time', '2m', '--max-cost', '0.01']
  const child = spawn(OMP, args, { cwd: root, env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const frames = []
  let step = 0
  const send = (frame) => child.stdin.write(`${JSON.stringify(frame)}\n`)
  const next = () => (step < requests.length ? send({ ...requests[step], id: `r${step++}` }) : send({ type: 'get_session_stats', id: 'stats' }))
  const timer = setTimeout(() => killTree(child), 100_000)
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    const frame = JSON.parse(line)
    if (frame.type === 'message_update') return
    frames.push(frame)
    if (frame.type === 'ready') { send({ type: 'negotiate_protocol', protocolVersion: 2, id: 'neg' }); next() }
    if (frame.type === 'response' && /^r\d+$/u.test(frame.id ?? '')) next()
    if (frame.id === 'stats') child.stdin.end()
  })
  return new Promise((done) => child.on('exit', (code) => {
    clearTimeout(timer)
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    done({ exitCode: code, frames, root })
  }))
}

/** Replaces the temp root and the home folder so the record holds no `C:\Users` path. */
const scrub = (text, root) => text.replaceAll(root, '<probe-root>').replaceAll(JSON.stringify(root).slice(1, -1), '<probe-root>').replaceAll(homedir(), '<HOME>')
  .replaceAll(JSON.stringify(homedir()).slice(1, -1), '<HOME>')

const K1_REQUESTS = [
  { type: 'prompt', message: '/computer status' },
  { type: 'prompt', message: '/session info' },
  { type: 'bash', command: 'eval --help 2>&1 | head -2; computer --help 2>&1 | head -2; ast_edit --help 2>&1 | head -2; lsp --help 2>&1 | head -2', excludeFromContext: true },
  { type: 'get_state' }
]

/** What `get_state` shows: whether the computer prelude section is in the system prompt, and the top-level tools. */
function stateFacts(state = {}) {
  return {
    systemPromptHasComputerSection: JSON.stringify(state.systemPrompt ?? '').includes('The `computer` eval prelude is enabled.'),
    topLevelTools: (state.dumpTools ?? []).map((tool) => tool.name)
  }
}

function k1Record(frames, exitCode) {
  const data = (id) => frames.find((frame) => frame.id === id)?.data
  const commands = frames.find((frame) => frame.type === 'available_commands_update')?.commands ?? []
  return {
    omp: execFileSync(OMP, ['--version'], { encoding: 'utf8' }).trim(),
    exitCode,
    readyFrame: frames.find((frame) => frame.type === 'ready'),
    slashCommands: commands.map((command) => command.name).filter((name) => !name.startsWith('skill:')),
    computerStatus: frames.filter((frame) => frame.type === 'command_output').map((frame) => frame.text),
    promptResponses: [data('r0'), data('r1')],
    userBash: data('r2')?.output,
    ...stateFacts(data('r3')),
    sessionStats: data('stats')
  }
}

async function k1() {
  const { exitCode, frames, root } = await ompSession(K1_REQUESTS)
  const text = scrub(JSON.stringify(k1Record(frames, exitCode), null, 2), root)
  writeFileSync(join(OUT, 'k1-omp-zero-model.json'), text)
  process.stdout.write(`${text}\n`)
}

// ----------------------------------------------------------------------------------------------------------- helper

const FRAMEWORK = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')

/** The helper assembly, compiled once per probe run exactly as agentJobAssembly.mjs compiles the supervisor. */
export function compileHelper() {
  const dir = mkdtempSync(join(tmpdir(), 'dm1247-helper-'))
  const output = join(dir, 'desktopHelper.dll')
  const started = Date.now()
  try {
    execFileSync(join(FRAMEWORK, 'csc.exe'), ['/nologo', '/noconfig', '/target:library', '/optimize+', '/reference:System.dll', '/reference:System.Drawing.dll',
      `/reference:${win32.join(FRAMEWORK, 'WPF', 'UIAutomationClient.dll')}`, `/reference:${win32.join(FRAMEWORK, 'WPF', 'UIAutomationTypes.dll')}`,
      `/reference:${win32.join(FRAMEWORK, 'WPF', 'WindowsBase.dll')}`, `/out:${output}`, join(HERE, 'desktopHelper.cs')], { stdio: 'pipe', windowsHide: true })
    const bytes = readFileSync(output)
    return { bytes, compileMs: Date.now() - started, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const HOST_SCRIPT = `# DM-1247 desktop helper host
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
$stdin = [Console]::OpenStandardInput()
function Read-Exact([int]$length) {
  $bytes = New-Object byte[] $length
  $offset = 0
  while ($offset -lt $length) {
    $read = $stdin.Read($bytes, $offset, $length - $offset)
    if ($read -le 0) { throw 'Truncated helper assembly frame' }
    $offset += $read
  }
  ,$bytes
}
$header = Read-Exact 8
$length = [BitConverter]::ToUInt32($header, 4)
if ([Text.Encoding]::ASCII.GetString($header, 0, 4) -cne 'DMA1' -or $length -gt 1048576) { throw 'Invalid helper assembly frame header' }
[void][Reflection.Assembly]::LoadWithPartialName('UIAutomationClient')
[void][Reflection.Assembly]::LoadWithPartialName('UIAutomationTypes')
[void][Reflection.Assembly]::Load((Read-Exact $length))
exit [DmDesktopHelper]::Run()
} catch { [Console]::Error.WriteLine('helper setup failed: ' + $_.Exception.Message); exit 1 }
`

/** argv and stdin frame of the helper host: the same shape windowsAgentJob() returns for the supervisor. */
export function helperLaunch(assembly) {
  const header = Buffer.alloc(8)
  header.write('DMA1')
  header.writeUInt32LE(assembly.length, 4)
  return {
    file: win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(HOST_SCRIPT, 'utf16le').toString('base64')],
    frame: Buffer.concat([header, assembly])
  }
}

/** Starts the helper and returns a sequential request function: one command line in, one JSON line out. */
export async function startHelper(assembly) {
  const launch = helperLaunch(assembly)
  const startedNs = nowNs()
  const child = spawn(launch.file, launch.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdin.write(launch.frame)
  const lines = []
  const waiters = []
  readline.createInterface({ input: child.stdout }).on('line', (text) => {
    let value
    try { value = JSON.parse(text) } catch { return }
    const waiter = waiters.shift()
    if (waiter) waiter(value)
    else lines.push(value)
  })
  const read = (limitMs = 20_000) => new Promise((done, fail) => {
    if (lines.length > 0) return done(lines.shift())
    const timer = setTimeout(() => fail(new Error(`helper: no reply within ${limitMs} ms; stderr ${stderr}`)), limitMs)
    waiters.push((value) => { clearTimeout(timer); done(value) })
  })
  const exited = new Promise((done) => child.on('exit', (code) => done({ code, ns: nowNs() })))
  const ready = await read(30_000)
  const request = async (command) => {
    const at = nowNs()
    child.stdin.write(`${JSON.stringify(command)}\n`)
    const reply = await read()
    return { ...reply, roundTripMs: round(msBetween(at, nowNs())) }
  }
  return { child, ready, startMs: round(msBetween(startedNs, nowNs())), request, exited, stderr: () => stderr }
}

// -------------------------------------------------------------------------------------------------------- K2 + K5

/** Whole-desktop capture through the helper; the PNG is cropped to the fixture's visible frame or deleted at once. */
async function screenshot(helper, fixture, keep) {
  const path = join(OUT, 'k2-desktop-full.png')
  const shot = await helper.request({ cmd: 'screenshot', path })
  if (keep) shot.crop = cropPng(path, join(OUT, keep), fixture.read().bounds.physical, { x: shot.x, y: shot.y })
  rmSync(path, { force: true })
  delete shot.path
  return shot
}

async function driveFixture(helper, fixture, hook, record) {
  const hwnd = fixture.read().hwnd
  const steps = record.steps = {}
  steps.screenshot = await screenshot(helper, fixture)
  steps.uia = await helper.request({ cmd: 'uia', hwnd, names: ['Probe button', 'Probe input'] })
  steps.invokeButton = await helper.request({ cmd: 'invoke', hwnd, name: 'Probe button' })
  steps.afterInvoke = (await waitFor(fixture, (s) => s.clicks >= 1, 3000)).clicks
  steps.focusInput = await helper.request({ cmd: 'focus', hwnd, name: 'Probe input' })
  steps.type = await helper.request({ cmd: 'type', hwnd, text: 'hello' })
  steps.afterType = (await waitFor(fixture, (s) => s.text === 'hello', 3000)).text
  // The pixel click: the button's centre in the frame of a fresh whole-desktop screenshot, then back to screen pixels.
  const frame = await screenshot(helper, fixture)
  const button = steps.uia.found.find((element) => element.name === 'Probe button')
  const point = { x: Math.round(button.x + button.width / 2 - frame.x), y: Math.round(button.y + button.height / 2 - frame.y) }
  const window = fixture.read().bounds.physical
  const screen = { x: point.x + frame.x, y: point.y + frame.y }
  record.coordinates = {
    frame: { width: frame.width, height: frame.height, originX: frame.x, originY: frame.y },
    pointInFrame: point,
    insideFrame: point.x >= 0 && point.y >= 0 && point.x < frame.width && point.y < frame.height,
    screenPoint: screen,
    fixturePhysicalBounds: window,
    insideFixture: screen.x >= window.x && screen.y >= window.y && screen.x < window.x + window.width && screen.y < window.y + window.height
  }
  steps.clickScreenshot = frame
  if (!record.coordinates.insideFrame || !record.coordinates.insideFixture) throw new Error('click point is not inside the fixture: refused')
  steps.click = await helper.request({ cmd: 'click', hwnd, ...screen })
  steps.afterClick = (await waitFor(fixture, (s) => s.clicks >= 2, 3000)).clicks
  const escapesBefore = hook.lines.filter((line) => line.type === 'key' && line.vk === 0x1b).length
  steps.escape = await helper.request({ cmd: 'key', hwnd, vk: 27 })
  await waitFor(fixture, (s) => s.keys.some((key) => key.key === 'Escape'), 3000)
  await sleep(300)
  const escapes = hook.lines.filter((line) => line.type === 'key' && line.vk === 0x1b).slice(escapesBefore)
  record.escapeAsHookSawIt = escapes.map((line) => ({ down: line.down, injected: line.injected, lowerIl: line.lowerIl, own: line.own, lagMs: line.lagMs, wouldKill: shouldKill(line) }))
  record.escapeSendToHookMs = escapes.length > 0 ? round(msBetween(steps.escape.qpcNs, escapes[0].qpcNs)) : null
  const after = fixture.read()
  record.fixtureAfter = { clicks: after.clicks, text: after.text, keys: after.keys.map((key) => ({ key: key.key, trusted: key.trusted })) }
  steps.evidence = await screenshot(helper, fixture, 'k2-fixture-after.png')
}

/** Tagged loop keys (kind 3, VK 0xE8) the hook saw: before and after the end of the process that sent them. */
function loopKeys(hook, startNs, ended) {
  const keys = hook.lines.filter((line) => line.type === 'key' && line.own && line.kind === 3 && line.down)
  const before = keys.filter((line) => BigInt(line.qpcNs) <= ended)
  return {
    keysSent: keys.length,
    keysAfterEnd: keys.length - before.length,
    keysBetweenDecisionAndEnd: before.filter((line) => BigInt(line.qpcNs) > startNs).length,
    lastKeyBeforeEndMs: before.length > 0 ? round(msBetween(before.at(-1).qpcNs, ended)) : null
  }
}

function taskkill(pid) {
  return new Promise((done) => spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('exit', (code) => done({ code, ns: nowNs() })))
}

/** K5a: node stand-in (where agy's MCP bridge child would sit) → helper host looping tagged keys; taskkill /T /F of the root. */
async function killTreeTiming(assembly, hook) {
  const launch = helperLaunch(assembly)
  const script = `const { spawn } = require('node:child_process');
const c = spawn(${JSON.stringify(launch.file)}, ${JSON.stringify(launch.args)}, { stdio: ['pipe', 'inherit', 'ignore'], windowsHide: true });
c.stdin.write(Buffer.from(${JSON.stringify(launch.frame.toString('base64'))}, 'base64'));
c.stdin.write(JSON.stringify({ cmd: 'loop', tag: ${hook.ready.pid}, intervalMs: 10 }) + '\\n');
setInterval(() => {}, 1000)`
  const root = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  const looping = await new Promise((done) => readline.createInterface({ input: root.stdout }).on('line', (line) => { if (line.includes('"looping":true')) done(JSON.parse(line)) }))
  await sleep(500)
  const startNs = nowNs()
  const rootExit = new Promise((done) => root.on('exit', () => done(nowNs())))
  const killed = await taskkill(root.pid)
  const rootEndedNs = await rootExit
  const helperGoneAfter = !pidAlive(looping.pid)
  await sleep(1000)
  return { route: 'taskkill /T /F of the node root', taskkillExit: killed.code, decisionToTaskkillDoneMs: round(msBetween(startNs, killed.ns)),
    decisionToRootExitMs: round(msBetween(startNs, rootEndedNs)), helperGoneAfter, ...loopKeys(hook, startNs, killed.ns) }
}

/** K5b: the helper owned by main directly: TerminateProcess of its host. */
async function killHelperTiming(assembly, hook) {
  const helper = await startHelper(assembly)
  const looping = await helper.request({ cmd: 'loop', tag: hook.ready.pid, intervalMs: 10 })
  await sleep(500)
  const startNs = nowNs()
  helper.child.kill()
  const ended = await helper.exited
  await sleep(1000)
  return { route: 'TerminateProcess of the helper host', looping: looping.looping, decisionToExitMs: round(msBetween(startNs, ended.ns)), ...loopKeys(hook, startNs, ended.ns) }
}

/** Processes whose parent chain reaches `rootPid`, from one CIM snapshot. */
function descendants(rootPid) {
  const raw = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'],
    { encoding: 'utf8', windowsHide: true }).stdout
  const all = JSON.parse(raw)
  const found = []
  const walk = (pid) => { for (const p of all.filter((entry) => entry.ParentProcessId === pid)) { found.push({ pid: p.ProcessId, name: p.Name }); walk(p.ProcessId) } }
  walk(rootPid)
  return found
}

/** K5c: an idle `agy acp` (initialize only: zero turns) and its tree, ended by taskkill /T /F. */
async function killAgyTiming() {
  const appData = mkdtempSync(join(tmpdir(), 'dm1247-agy-'))
  const child = spawn(AGY, ['acp', '--app-data-dir', appData], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const reply = new Promise((done) => readline.createInterface({ input: child.stdout }).on('line', (line) => { if (line.includes('"id":1')) done(JSON.parse(line)) }))
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`)
  const init = await Promise.race([reply, sleep(20_000).then(() => null)])
  const tree = descendants(child.pid)
  const startNs = nowNs()
  const rootExit = new Promise((done) => child.on('exit', () => done(nowNs())))
  const killed = await taskkill(child.pid)
  const rootEndedNs = await rootExit
  await sleep(300)
  const survivors = tree.filter((entry) => pidAlive(entry.pid))
  rmSync(appData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  return { route: 'taskkill /T /F of agy acp (initialize only)', initialized: init?.result?.agentInfo?.version ?? null, treeSize: tree.length + 1,
    treeNames: tree.map((entry) => entry.name), decisionToTaskkillDoneMs: round(msBetween(startNs, killed.ns)), decisionToRootExitMs: round(msBetween(startNs, rootEndedNs)),
    survivors: survivors.length }
}

/** Ends everything k2 started, by pid: the helper host, the fixture (and its profile folder) and the hook. */
async function endK2({ helper, fixture, hook }, record) {
  if (helper && pidAlive(helper.child.pid)) killTree(helper.child)
  try { fixture?.close() } catch (error) { record.fixtureCloseError = String(error) }
  hook.send('quit')
  await Promise.race([hook.exited, sleep(3000)])
  if (pidAlive(hook.child.pid)) hook.child.kill()
  record.endedAt = new Date().toISOString()
}

async function runK2(compiled, started, record) {
  started.fixture = await launchFixture(TITLE)
  const fixture = started.fixture
  record.fixtureBefore = { bounds: fixture.read().bounds, clicks: fixture.read().clicks, text: fixture.read().text }
  started.helper = await startHelper(compiled.bytes)
  const helper = started.helper
  record.helper.startMs = helper.startMs
  await driveFixture(helper, fixture, started.hook, record)
  helper.child.stdin.write('{"cmd":"quit"}\n')
  record.helper.exit = (await Promise.race([helper.exited, sleep(5000).then(() => null)]))?.code ?? 'timeout'
  record.k5 = { helperTree: await killTreeTiming(compiled.bytes, started.hook), helperAlone: await killHelperTiming(compiled.bytes, started.hook), agyTree: await killAgyTiming() }
}

async function k2() {
  const record = { startedAt: new Date().toISOString(), title: TITLE }
  const compiled = compileHelper()
  record.helper = { compileMs: compiled.compileMs, size: compiled.size, sha256: compiled.sha256 }
  const started = { hook: await startHook(), fixture: null, helper: null }
  try {
    await runK2(compiled, started, record)
  } catch (error) {
    record.error = String(error?.stack ?? error)
  } finally {
    await endK2(started, record)
  }
  const text = JSON.stringify(record, null, 2).replaceAll(JSON.stringify(homedir()).slice(1, -1), '<HOME>')
  writeFileSync(join(OUT, 'k2-helper-probe.json'), text)
  process.stdout.write(`${text}\n`)
}

// ---------------------------------------------------------------------------------------------------------- closing

function closing() {
  const hostMark = helperLaunch(Buffer.alloc(0)).args.at(-1).slice(0, 48)
  const script = `$p = Get-CimInstance Win32_Process | Where-Object { ($_.CommandLine -match 'dm1247|DM-1247|desktop\\.mjs|esc-hook\\.ps1|fixture\\.electron' -or $_.CommandLine -like '*${hostMark}*') -and $_.ProcessId -ne $PID }
$w = Get-Process | Where-Object { $_.MainWindowTitle -match 'DM-1247|DM-1041 fixture' }
@{ processes = @($p | ForEach-Object { @{ pid = $_.ProcessId; name = $_.Name } }); windows = @($w | ForEach-Object { @{ pid = $_.Id; title = $_.MainWindowTitle } }) } | ConvertTo-Json -Compress -Depth 3`
  const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout.trim()
  const record = { at: new Date().toISOString(), ...JSON.parse(out) }
  // The query's own powershell and this node process are excluded by pid; anything else listed is a leftover.
  record.processes = record.processes.filter((entry) => entry.pid !== process.pid)
  writeFileSync(join(OUT, 'closing-check.json'), JSON.stringify(record, null, 2))
  process.stdout.write(`${JSON.stringify(record)}\n`)
}

/** No input: compiles and starts the helper, takes one desktop capture (deleted at once, kept as numbers), quits. */
async function smoke() {
  const compiled = compileHelper()
  const helper = await startHelper(compiled.bytes)
  const path = join(OUT, 'smoke-full.png')
  const shot = await helper.request({ cmd: 'screenshot', path })
  rmSync(path, { force: true })
  helper.child.stdin.write('{"cmd":"quit"}\n')
  const exit = await Promise.race([helper.exited, sleep(5000).then(() => null)])
  process.stdout.write(`${JSON.stringify({ size: compiled.size, startMs: helper.startMs, ready: helper.ready, shot, exit: exit?.code ?? 'timeout', stderr: helper.stderr() })}\n`)
}

// desktopLive.mjs (K3/K4, attempt 2) imports the helper functions above, so the modes run only when this file is main.
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  if (MODE === 'k1') await k1()
  else if (MODE === 'k2') await k2()
  else if (MODE === 'smoke') await smoke()
  else if (MODE === 'closing') closing()
  else throw new Error('usage: desktop.mjs k1|k2|smoke|closing --out <dir>')
}
