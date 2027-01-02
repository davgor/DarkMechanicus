import { fork, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_CONTAINMENT_ARGS as APP_CODEX_CONTAINMENT_ARGS } from '../src/main/agentChat/codexContainment'
import { folderStoreId } from '../src/main/agentChat/folderStoreId'
import { resolveAgentExecutable } from '../src/main/terminals/agentExecutable'
import {
  CODEX_CONTAINMENT_ARGS,
  DESKTOP_BOUNDS,
  LIVE_CAPABILITIES_PROMPT,
  LIVE_FIRST_PROMPT,
  RESTART_SEED_SOURCE,
  SEED_SOURCE,
  actionsOf,
  addedView,
  assertCodexResumeArgv,
  assertCodexSameThread,
  assertEscalated,
  assertHandoffOrder,
  assertStatus,
  assertToggleLaunches,
  browserToolCalls,
  canAskToQuit,
  castStates,
  chatLaunches,
  codexAnswers,
  codexCatalog,
  codexLaunches,
  codexThreadOpens,
  codexTurnControls,
  codexTurnStart,
  codexTurnStarts,
  checklistProblems,
  claudeSessionPath,
  consoleText,
  countLines,
  coordLaunches,
  coordMailBody,
  cpuSummary,
  cpuVerdict,
  evidenceComment,
  failureScreenshotName,
  fakeAgentLog,
  fakeAgentPids,
  fakeControls,
  imageEchoLine,
  isAlive,
  isolatedEnv,
  launchModelFlags,
  liveCodexHome,
  loopEnd,
  mark,
  newChatLaunch,
  loggedCast,
  newerVersion,
  newTargets,
  parseArgs,
  rehearsalEnv,
  pngSize,
  refusedImages,
  removeStaleRoots,
  recoveryPeerText,
  repairPrompt,
  repairReply,
  repairRestartText,
  repairTabName,
  replyAfter,
  restartChat,
  restartMarker,
  restartResumeText,
  restartTurn,
  resumedTranscript,
  runStep,
  seededAgents,
  sessionEnv,
  sendToChild,
  sha12,
  siteFile,
  staleRoots,
  stepPhases,
  switchControls,
  techmarineTab,
  transcriptImageRefs,
  turnEnded,
  verdict,
  viewTarget,
  waitFor,
  walkedOut,
  withNodeFirst,
  wrapperSource,
  writeShim,
  writeSourceMarkers,
  computerEnabled,
  appWindowRow,
  armedOrThrow,
  crashMisses,
  crashSurvivors,
  clickMappingMisses,
  clockOffset,
  CLOCK_UNCERTAINTY_MS,
  crashTimings,
  desktopEnd,
  desktopRecords,
  endAtQuit,
  leftoverProcesses,
  agentsBeyond,
  assertWaited,
  killIfRunning,
  probesLeft,
  runHelpers,
  seamSource,
  assertHandoff,
  grantLeaks,
  acpAnswers,
  acpFrames,
  antigravityLaunches,
  fakeShotsIn,
  fixtureActivationPoint,
  fixtureDriven,
  keysAfter,
  killBoundMisses,
  killTimings,
  overlayAbove,
  overlayRows,
  onWatchClock,
  helperEndedMs,
  overlayBound,
  ownerProcesses,
  splitReusedPids,
  startTimes,
  unrefused
} from './e2e-agent-chat.mjs'

const FIXTURE = resolve('src', 'main', 'agentChat', '__fixtures__', 'fakeAgentCli.mjs')
const temps = []
const temp = () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-agent-chat-test-'))
  temps.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temps.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('runStep', () => {
  it('passes a step that meets its condition before the deadline', async () => {
    const step = await runStep('app ready', async (signal) => {
      let polls = 0
      await waitFor(() => ++polls === 3, signal, 5)
      return { polls }
    }, { deadlineMs: 1_000 })
    expect(step).toMatchObject({ name: 'app ready', ok: true, detail: { polls: 3 } })
    expect(step.ms).toBeLessThan(1_000)
  })

  it('fails a missed deadline with the step name, runs once and aborts the condition', async () => {
    let attempts = 0
    let aborted = false
    const failures = []
    const step = await runStep('app ready', async (signal) => {
      attempts += 1
      signal.addEventListener('abort', () => { aborted = true })
      await waitFor(() => false, signal, 5)
    }, { deadlineMs: 50, onFailure: async (name) => { failures.push(name); return { screenshot: 'x.png', stderrTail: ['boom'] } } })
    expect(step.ok).toBe(false)
    expect(step.detail).toEqual({ error: 'app ready: missed its 50 ms deadline', screenshot: 'x.png', stderrTail: ['boom'] })
    expect(attempts).toBe(1)
    expect(aborted).toBe(true)
    expect(failures).toEqual(['app ready'])
  })

  it('fails a step that ignores its signal and blocks past the deadline', async () => {
    const step = await runStep('stuck', () => new Promise(() => {}), { deadlineMs: 20 })
    expect(step).toMatchObject({ name: 'stuck', ok: false, detail: { error: 'stuck: missed its 20 ms deadline' } })
  })

  it('fails a throwing step with its message and keeps a failure capture error', async () => {
    const step = await runStep('setup', async () => { throw new Error('no build') }, {
      onFailure: async () => { throw new Error('no renderer') }
    })
    expect(step).toMatchObject({ ok: false, detail: { error: 'no build', failureCapture: 'no renderer' } })
  })

  it('names the failure screenshot after the step', () => {
    expect(failureScreenshotName('app ready')).toBe('e2e-app-ready-failed.png')
  })
})

describe('step timing', () => {
  it('records the wall-clock bounds of every step, passed or failed, for placing it among the app log lines', async () => {
    const before = Date.now()
    const passed = await runStep('quick', async () => ({}))
    const failed = await runStep('broken', async () => { throw new Error('no build') })
    for (const step of [passed, failed]) {
      expect(Date.parse(step.startedAt)).toBeGreaterThanOrEqual(before)
      expect(Date.parse(step.endedAt)).toBeGreaterThanOrEqual(Date.parse(step.startedAt))
    }
  })

  it('carries the session marks in order, each with its wall-clock time', () => {
    const session = { marks: [] }
    mark(session, 'quit asked')
    mark(session, 'app exited')
    expect(session.marks.map(({ label }) => label)).toEqual(['quit asked', 'app exited'])
    expect(Date.parse(session.marks[1].at)).toBeGreaterThanOrEqual(Date.parse(session.marks[0].at))
  })
})

describe('waitFor', () => {
  it('rejects once the signal aborts', async () => {
    const controller = new AbortController()
    const waiting = waitFor(() => false, controller.signal, 5)
    await delay(15)
    controller.abort()
    await expect(waiting).rejects.toThrow()
  })
})

describe('sendToChild', () => {
  it('rejects on a closed IPC channel instead of emitting an unhandled error on the child', async () => {
    const script = join(temp(), 'exit.cjs')
    writeFileSync(script, 'process.exit(0)\n')
    const child = fork(script, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const errors = []
    child.on('error', (error) => errors.push(error))
    await new Promise((resolveExit) => child.once('exit', resolveExit))
    expect(child.connected).toBe(false)
    await expect(sendToChild(child, 'quit')).rejects.toThrow("The app's IPC channel is closed; could not send \"quit\".")
    await delay(50)
    expect(errors).toEqual([])
  })

  it('rejects with the error a connected channel reports, and resolves once a message is sent', async () => {
    const failed = { connected: true, send: (_message, callback) => callback(new Error('EPIPE')) }
    await expect(sendToChild(failed, 'quit')).rejects.toThrow('EPIPE')
    const sent = []
    const ok = { connected: true, send: (message, callback) => { sent.push(message); callback(null) } }
    await expect(sendToChild(ok, { type: 'resize', width: 1, height: 1 })).resolves.toBeUndefined()
    expect(sent).toEqual([{ type: 'resize', width: 1, height: 1 }])
  })
})

describe('canAskToQuit', () => {
  it('asks a connected child the harness has not killed, and never a disconnected or force-killed one', () => {
    const connected = { connected: true }
    const disconnected = { connected: false }
    expect(canAskToQuit(null, null)).toBe(true)
    expect(canAskToQuit(connected, null, new WeakSet())).toBe(true)
    expect(canAskToQuit(disconnected, null, new WeakSet())).toBe(false)
    expect(canAskToQuit(connected, null, new WeakSet([connected]))).toBe(false)
  })

  it('always asks the packaged app, through its inspector', () => {
    expect(canAskToQuit({ connected: false }, 'C:\\app\\Dark Mechanicus.exe', new WeakSet())).toBe(true)
  })
})

describe('verdict', () => {
  it('is ok only when every step passed', () => {
    const passed = { name: 'app ready', ok: true, ms: 12, detail: null }
    const failed = { name: 'quit', ok: false, ms: 3, detail: { error: 'x' } }
    expect(verdict([passed])).toEqual({ steps: [passed], ok: true })
    expect(verdict([passed, failed])).toEqual({ steps: [passed, failed], ok: false })
    expect(verdict([]).ok).toBe(false)
    for (const step of verdict([passed, failed]).steps) expect(Object.keys(step)).toEqual(['name', 'ok', 'ms', 'detail'])
  })
})

describe('isolatedEnv', () => {
  it('strips app-redirecting variables and isolates every home under the root', () => {
    const base = {
      Path: 'C:\\node', ELECTRON_RUN_AS_NODE: '1', electron_enable_logging: '1', NODE_OPTIONS: '--inspect',
      DM_SESSION_TOKEN: 'secret', DM_DESKTOP_PIPE: 'pipe', DM_BROWSER_PIPE: 'browser-pipe', UserProfile: 'C:\\Users\\real', AppData: 'C:\\real', KEEP: 'yes'
    }
    const env = isolatedEnv(base, 'C:\\tmp\\run', 'win32')
    expect(env).toEqual({
      Path: 'C:\\node', KEEP: 'yes',
      HOME: 'C:\\tmp\\run\\home', USERPROFILE: 'C:\\tmp\\run\\home',
      APPDATA: 'C:\\tmp\\run\\home\\AppData\\Roaming', LOCALAPPDATA: 'C:\\tmp\\run\\home\\AppData\\Local',
      CLAUDE_CONFIG_DIR: 'C:\\tmp\\run\\home\\.claude', PI_CODING_AGENT_DIR: 'C:\\tmp\\run\\home\\.omp\\agent',
      CODEX_HOME: 'C:\\tmp\\run\\home\\.codex', DARKMECHANICUS_HOME: 'C:\\tmp\\run\\dm-home',
      DISABLE_AUTO_UPDATE: '1', FAKE_AGENT_LOG: 'C:\\tmp\\run\\fake-agent.jsonl', FAKE_AGENT_SESSION_FILES: '1', FAKE_AGENT_AGY_SESSIONS: '1', FAKE_AGENT_CONTINUE_TURNS: '1',
      FAKE_AGENT_NAME_CHATS: '1'
    })
  })

  it('replaces inherited OMP and Codex folders in any letter case', () => {
    const env = isolatedEnv({ pi_coding_agent_dir: 'C:\\Users\\real\\.omp\\agent', Codex_Home: 'C:\\Users\\real\\.codex' }, 'C:\\tmp\\run', 'win32')
    expect(Object.keys(env).filter((key) => /^(pi_coding_agent_dir|codex_home)$/i.test(key))).toEqual(['PI_CODING_AGENT_DIR', 'CODEX_HOME'])
    expect(JSON.stringify(env)).not.toContain('real')
  })

  it('uses POSIX paths on macOS', () => {
    const env = isolatedEnv({ PATH: '/usr/bin', HOME: '/Users/real' }, '/tmp/run', 'darwin')
    expect(env).toMatchObject({ PATH: '/usr/bin', HOME: '/tmp/run/home', CLAUDE_CONFIG_DIR: '/tmp/run/home/.claude', CODEX_HOME: '/tmp/run/home/.codex', FAKE_AGENT_LOG: '/tmp/run/fake-agent.jsonl' })
  })
})

describe('withNodeFirst', () => {
  it('puts the Node folder first on the one PATH key, whatever its case', () => {
    expect(withNodeFirst({ Path: 'C:\\Windows' }, 'C:\\node\\node.exe', 'win32')).toEqual({ Path: 'C:\\node;C:\\Windows' })
    expect(withNodeFirst({}, '/opt/node/bin/node', 'darwin')).toEqual({ PATH: '/opt/node/bin' })
  })
})

describe('writeShim', () => {
  it('writes a CRLF npm-style .cmd that the app\'s own shim resolution follows to the fake-claude.js beside it', () => {
    const directory = temp()
    const shim = writeShim(directory, FIXTURE, 'win32')
    expect(shim).toBe(join(directory, 'fake-claude.cmd'))
    const text = readFileSync(shim, 'utf8')
    expect(text).toBe('@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake-claude.js" %*\r\n')
    expect(resolveAgentExecutable(shim, 'win32', (path) => readFileSync(path, 'utf8'))).toBe(win32.normalize(join(directory, 'fake-claude.js')))
    expect(readFileSync(join(directory, 'fake-claude.js'), 'utf8'))
      .toBe(`import(require('node:url').pathToFileURL(${JSON.stringify(FIXTURE)}).href)\n`)
  })

  it('writes an executable sh shim on POSIX', () => {
    const directory = temp()
    const shim = writeShim(directory, "/repo/it's/fakeAgentCli.mjs", 'darwin')
    expect(shim).toBe(join(directory, 'fake-claude'))
    expect(readFileSync(shim, 'utf8')).toBe(`#!/bin/sh\nexec node '/repo/it'\\''s/fakeAgentCli.mjs' "$@"\n`)
    if (process.platform !== 'win32') expect(statSync(shim).mode & 0o111).toBe(0o111)
  })

  it.runIf(process.platform === 'win32')('runs through cmd.exe and reports signed in', () => {
    const shim = writeShim(temp(), FIXTURE, 'win32')
    const env = { ...process.env }
    delete env.FAKE_AGENT_SIGNED_OUT
    delete env.FAKE_AGENT_LOG
    // The shim runs `node` from Path: put this Node first in the existing key, whatever its case.
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path'
    env[pathKey] = [dirname(process.execPath), env[pathKey]].filter(Boolean).join(delimiter)
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${shim}" auth status`], { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('{"loggedIn":true}')
  })

  it.runIf(process.platform !== 'win32')('runs the sh shim and reports signed in', () => {
    const shim = writeShim(temp(), FIXTURE)
    const env = { ...process.env }
    delete env.FAKE_AGENT_SIGNED_OUT
    delete env.FAKE_AGENT_LOG
    const result = spawnSync(shim, ['auth', 'status'], { env, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('{"loggedIn":true}')
  })
})

describe('writeShim: fake-omp', () => {
  it('writes a fake-omp .cmd and .js beside fake-claude; the .js names the OMP persona before loading the fake', () => {
    const directory = temp()
    const claude = writeShim(directory, FIXTURE, 'win32')
    const omp = writeShim(directory, FIXTURE, 'win32', 'omp')
    expect(omp).toBe(join(directory, 'fake-omp.cmd'))
    expect(readFileSync(omp, 'utf8')).toBe('@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake-omp.js" %*\r\n')
    expect(resolveAgentExecutable(omp, 'win32', (path) => readFileSync(path, 'utf8'))).toBe(win32.normalize(join(directory, 'fake-omp.js')))
    expect(readFileSync(join(directory, 'fake-omp.js'), 'utf8'))
      .toBe(`process.env.FAKE_AGENT_PERSONA = 'omp'\nimport(require('node:url').pathToFileURL(${JSON.stringify(FIXTURE)}).href)\n`)
    expect(resolveAgentExecutable(claude, 'win32', (path) => readFileSync(path, 'utf8'))).toBe(win32.normalize(join(directory, 'fake-claude.js')))
  })

  it('writes an executable fake-omp sh shim that exports the OMP persona on POSIX', () => {
    const directory = temp()
    const shim = writeShim(directory, '/repo/fakeAgentCli.mjs', 'darwin', 'omp')
    expect(shim).toBe(join(directory, 'fake-omp'))
    expect(readFileSync(shim, 'utf8')).toBe(`#!/bin/sh\nexport FAKE_AGENT_PERSONA=omp\nexec node '/repo/fakeAgentCli.mjs' "$@"\n`)
  })

  /** Runs a seeded shim as the app's probes do: through cmd.exe on Windows, directly on POSIX. */
  const runShim = (shim, args) => {
    const env = { ...process.env }
    delete env.FAKE_AGENT_SIGNED_OUT
    delete env.FAKE_AGENT_LOG
    delete env.FAKE_AGENT_PERSONA
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
    env[pathKey] = [dirname(process.execPath), env[pathKey]].filter(Boolean).join(delimiter)
    return process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${shim}" ${args.join(' ')}`], { env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true })
      : spawnSync(shim, args, { env, encoding: 'utf8' })
  }

  it('seeds both shims in one folder, each answering version and sign-in as its own CLI', () => {
    const directory = temp()
    const claude = writeShim(directory, FIXTURE, process.platform)
    const omp = writeShim(directory, FIXTURE, process.platform, 'omp')
    const results = [[claude, ['--version']], [claude, ['auth', 'status']], [omp, ['--version']], [omp, ['usage', '--json']]].map(([shim, args]) => runShim(shim, args))
    for (const result of results) expect(result.status, result.stderr).toBe(0)
    expect(results.map((result) => result.stdout.trim())).toEqual([
      '2.1.329 (Claude Code)',
      '{"loggedIn":true}',
      'omp/18.16.0',
      '{"reports":[{"provider":"fixture","accounts":1}],"accountsWithoutUsage":[],"disabledCredentials":[]}'
    ])
  })
})

describe('seededAgents', () => {
  const shims = { claude: 'C:\\run\\shim\\fake-claude.cmd', omp: 'C:\\run\\shim\\fake-omp.cmd', codex: 'C:\\run\\shim\\fake-codex.cmd', antigravity: 'C:\\run\\shim\\fake-antigravity.cmd' }

  it('connects the claude fake alone by default, and the omp fake beside it for --agent omp or when asked to', () => {
    expect(seededAgents(shims, 'claude')).toEqual([{ kind: 'claude', executablePath: shims.claude, version: '2.1.329' }])
    const both = [
      { kind: 'claude', executablePath: shims.claude, version: '2.1.329' },
      { kind: 'omp', executablePath: shims.omp, version: '18.16.0' }
    ]
    expect(seededAgents(shims, 'omp')).toEqual(both)
    expect(seededAgents(shims, 'claude', true)).toEqual(both)
  })

  it('connects only the codex fake, by its shim, for --agent codex (DM-1102: "only Codex signed in")', () => {
    expect(seededAgents(shims, 'codex')).toEqual([{ kind: 'codex', executablePath: shims.codex, version: '0.171.0-alpha.13.2' }])
    expect(seededAgents(shims, 'codex', true)).toEqual([{ kind: 'codex', executablePath: shims.codex, version: '0.171.0-alpha.13.2' }])
  })

  it('connects the omp and antigravity fakes, never claude, for --agent antigravity (DM-1413)', () => {
    expect(seededAgents(shims, 'antigravity')).toEqual([
      { kind: 'omp', executablePath: shims.omp, version: '18.16.0' },
      { kind: 'antigravity', executablePath: shims.antigravity, version: '1.6.7' }
    ])
  })
})

describe('newChatLaunch', () => {
  const entry = (mode, persona, pid) => JSON.stringify({ mode, persona, pid, at: pid, argv: [`--${mode}`], cwd: 'C:\\repo' })

  it('finds the one GUI launch whose mode and persona are the selected kind', () => {
    const log = [entry('version', 'omp', 1), entry('auth', 'omp', 2), entry('claude', 'claude', 3), entry('omp', 'omp', 4)].join('\n')
    expect(newChatLaunch(log, 'omp')).toEqual({ mode: 'omp', persona: 'omp', pid: 4, cwd: 'C:\\repo', argv: ['--omp'] })
    expect(newChatLaunch(log, 'claude')).toMatchObject({ mode: 'claude', persona: 'claude', pid: 3 })
  })

  it('refuses none or more than one', () => {
    expect(() => newChatLaunch(entry('claude', 'claude', 3), 'omp')).toThrow('Expected one omp GUI launch; the log has 0.')
    expect(() => newChatLaunch([entry('omp', 'omp', 4), entry('omp', 'omp', 5)].join('\n'), 'omp')).toThrow('the log has 2')
  })
})

describe('wrapperSource', () => {
  it('points Electron home at the isolated home and sets the package version before loading the built app', () => {
    const source = wrapperSource({ repo: 'C:\\repo', main: 'C:\\repo\\out\\main\\index.js', home: 'C:\\tmp\\run\\home', version: '0.83.0' })
    const lines = source.split('\n')
    const home = lines.indexOf(`app.setPath('home', ${JSON.stringify('C:\\tmp\\run\\home')})`)
    const version = lines.indexOf(`app.setVersion("0.83.0")`)
    const main = lines.indexOf(`require(${JSON.stringify('C:\\repo\\out\\main\\index.js')})`)
    expect(home).toBeGreaterThan(0)
    expect(version).toBeGreaterThan(0)
    expect(main).toBeGreaterThan(Math.max(home, version))
    expect(source).toContain(`app.setAppPath(${JSON.stringify('C:\\repo')})`)
  })

  it('turns off Windows native occlusion before the app loads, so a covered window still lays out its resizes', () => {
    const lines = wrapperSource({ repo: 'r', main: 'm', home: 'h', version: '1.0.0' }).split('\n')
    const occlusion = lines.indexOf(`app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')`)
    expect(occlusion).toBeGreaterThan(0)
    expect(occlusion).toBeLessThan(lines.indexOf('require("m")'))
  })

  it('quits and resizes the app window on the harness\'s messages, and quits when the harness goes away', () => {
    const listeners = {}
    const window = { maximized: true, size: null, isMaximized() { return this.maximized }, unmaximize() { this.maximized = false }, setContentSize(width, height) { this.size = [width, height] } }
    const app = { quits: 0, commandLine: { appendSwitch() {} }, setAppPath() {}, setPath() {}, setVersion() {}, quit() { this.quits += 1 } }
    const fakeRequire = (name) => (name === 'electron' ? { app, BrowserWindow: { getAllWindows: () => [window] } } : {})
    const fakeProcess = { on: (event, listener) => { listeners[event] = listener } }
    new Function('require', 'process', wrapperSource({ repo: 'r', main: 'm', home: 'h', platform: 'win32' }))(fakeRequire, fakeProcess)
    listeners.message({ type: 'resize', width: 1024, height: 768 })
    expect(window).toMatchObject({ maximized: false, size: [1024, 768] })
    listeners.message('quit')
    expect(app.quits).toBe(1)
    listeners.disconnect()
    expect(app.quits).toBe(2)
  })

  it('minimizes and restores the app window on the harness\'s messages (antics-hidden)', () => {
    const listeners = {}
    const window = { calls: [], minimize() { this.calls.push('minimize') }, restore() { this.calls.push('restore') } }
    const app = { commandLine: { appendSwitch() {} }, setAppPath() {}, setPath() {}, setVersion() {}, quit() {} }
    const fakeRequire = (name) => (name === 'electron' ? { app, BrowserWindow: { getAllWindows: () => [window] } } : {})
    new Function('require', 'process', wrapperSource({ repo: 'r', main: 'm', home: 'h', platform: 'win32' }))(fakeRequire, { on: (event, listener) => { listeners[event] = listener } })
    listeners.message('minimize')
    listeners.message('restore')
    expect(window.calls).toEqual(['minimize', 'restore'])
  })
})

describe('the macOS forced end at quit (DM-1413)', () => {
  const ids = { pid: 10, fakePids: [30, 40], fixture: '/repo/fakeAgentCli.mjs', bridge: '/repo/out/main/chatBridge.js' }

  it('is in the macOS wrapper alone, after the app loads', () => {
    const source = (platform) => wrapperSource({ repo: 'r', main: 'm', home: 'h', platform, forcedEnds: 'ends.jsonl' })
    expect(source('win32')).not.toContain('reallyExit')
    expect(source('darwin').lastIndexOf('endAtQuit({')).toBeGreaterThan(source('darwin').indexOf('require("m")'))
  })

  it('lists descendants, orphaned fakes and orphaned bridges, never Electron helpers, zombies or other runs', () => {
    const table = [
      '   10     1 R    Electron app.cjs', '   11    10 S    /x/Electron Helper.app/Electron Helper --type=gpu', '   12    10 S    /bin/sh run', '   13    12 S    sleep 60',
      '   14    10 Z    (node)', '   15    10 R    /bin/ps -axo pid=', '   30     1 S    node /repo/fakeAgentCli.mjs acp', '   31     1 S    node /repo/fakeAgentCli.mjs acp',
      '   40     1 S    unrelated program on a reused pid', '   50     1 S    Electron /repo/out/main/chatBridge.js', ''
    ].join('\n')
    expect(leftoverProcesses(table, ids).map((row) => row.pid)).toEqual([12, 13, 30, 50])
  })

  it('finds this run\'s own Electron helpers by their profile, never another run\'s', () => {
    const helper = (pid, profile) => ` ${pid} 1 R /x/Electron Helper (Renderer).app/Electron Helper (Renderer) --type=renderer --user-data-dir=${profile} --lang=en`
    expect(runHelpers([helper(7, '/t/run-1/user-data'), helper(8, '/t/run-2/user-data'), ' 9 1 S Electron app.cjs --user-data-dir=/t/run-1/user-data '].join('\n'), '/t/run-1/user-data')).toEqual([{ pid: 7, type: 'renderer' }])
  })
})

describe('what the harness finds left running, and when (DM-1413)', () => {
  const ids = { pid: 10, fakePids: [30, 40], fixture: '/repo/fakeAgentCli.mjs', bridge: '/repo/out/main/chatBridge.js' }

  it('finds an agy and a bridge left after a parent closed, beyond those that ran before it opened', () => {
    const row = (pid, ppid, command) => ` ${pid} ${ppid} S ${command}`
    const before = [row(10, 1, 'Electron app.cjs'), row(30, 10, 'node /repo/fakeAgentCli.mjs acp'), row(31, 30, 'Electron /repo/out/main/chatBridge.js')]
    const baseline = agentsBeyond(before.join('\n'), ids, []).map(({ pid }) => pid)
    expect(baseline).toEqual([30, 31])
    const left = (...rows) => agentsBeyond([...before, ...rows].join('\n'), ids, baseline).map(({ pid }) => pid)
    expect(left()).toEqual([])
    expect(left(row(32, 10, 'node /repo/fakeAgentCli.mjs models'))).toEqual([])
    expect(left(row(40, 1, 'node /repo/fakeAgentCli.mjs acp'))).toEqual([40])
    expect(left(row(41, 10, 'node /repo/fakeAgentCli.mjs --mode rpc-ui --cwd /x'))).toEqual([41])
    expect(left(row(50, 1, 'Electron /repo/out/main/chatBridge.js'))).toEqual([50])
  })

  it('tells a killed helper from one that had already exited, and hides no other failure', () => {
    const sent = []
    expect(killIfRunning(7, (pid, signal) => sent.push([pid, signal]))).toBe(true)
    expect(sent).toEqual([[7, 'SIGKILL']])
    const failing = (code) => () => { throw Object.assign(new Error(code), { code }) }
    expect(killIfRunning(7, failing('ESRCH'))).toBe(false)
    expect(() => killIfRunning(7, failing('EPERM'))).toThrow('EPERM')
  })

  it('refuses a wake clearly before the wait was over, and allows for the poll that saw the turn end', () => {
    expect(() => assertWaited(0, 3_000)).toThrow('0 ms')
    expect(() => assertWaited(2_400, 3_000)).toThrow('2400 ms')
    for (const after of [2_900, 3_000, 9_000]) expect(() => assertWaited(after, 3_000)).not.toThrow()
  })
})

describe('the record of the macOS forced end (DM-1413)', () => {
  it('lets only a one-shot sign-in probe finish by itself, and refuses an agent, a bridge or a failed check', () => {
    const left = (...commands) => ({ leftovers: commands.map((command, index) => ({ pid: index + 1, command })) })
    expect(probesLeft(null)).toEqual([])
    expect(probesLeft(left('node /repo/fakeAgentCli.mjs models', 'node /repo/fakeAgentCli.mjs usage --json')).map(({ pid }) => pid)).toEqual([1, 2])
    for (const command of ['node /repo/fakeAgentCli.mjs acp', 'Electron /repo/out/main/chatBridge.js', 'node other.js models']) expect(() => probesLeft(left(command))).toThrow('outlived the app')
    expect(() => probesLeft({ error: 'no ps' })).toThrow('outlived the app')
  })

  it('records the leftovers before it ends the process, and only once quit fired', () => {
    const order = [], written = [], listeners = {}
    const run = (table) => ({ app: { on: (event, listener) => { listeners[event] = listener } }, process: { pid: 10, env: {}, reallyExit: (code) => order.push(`end ${code}`) },
      run: () => table, fs: { existsSync: () => false, appendFileSync: (_file, text) => { order.push('record'); written.push(JSON.parse(text)) } } })
    // The app runs its source, where the helper is a global beside it.
    new Function('leftoverProcesses', `return ${endAtQuit.toString()}`)(leftoverProcesses)(run({ status: 0, stdout: ' 12 10 S node leak.js' }), { file: 'f', fixture: 'x.mjs', bridge: 'b.js' })
    expect(order).toEqual([])
    listeners.quit({}, 0)
    expect(order).toEqual(['record', 'end 0'])
    expect(written[0]).toMatchObject({ forced: true, pid: 10, code: 0, leftovers: [{ pid: 12 }] })
    endAtQuit(run({ status: 1, stderr: 'no ps' }), { file: 'f', fixture: 'x.mjs', bridge: 'b.js' })
    listeners.quit({}, 0)
    expect(written[1]).toMatchObject({ error: expect.stringContaining('no ps') })
    expect(written[1]).not.toHaveProperty('leftovers')
  })
})

describe('the antigravity dialog and clock seams (DM-1413)', () => {
  /** Runs the whole generated wrapper, so a prelude that breaks the line before it fails here. */
  const load = async (waitMs, folder = temp()) => {
    const log = join(folder, 'dialogs.jsonl'), plans = join(folder, 'plans.jsonl')
    const dialog = { showMessageBox: () => { throw new Error('a native box opened') } }
    const app = { commandLine: { appendSwitch() {} }, setAppPath() {}, setPath() {}, setVersion() {}, quit() {} }
    const modules = { electron: { app, dialog, BrowserWindow: { getAllWindows: () => [] } }, 'node:fs': await import('node:fs') }
    const timers = []
    const globals = { setTimeout: (_callback, ms) => timers.push(ms) }
    const source = wrapperSource({ repo: 'r', main: 'm', home: 'h', platform: 'win32', prelude: [seamSource({ log, plans, waitMs })] })
    new Function('require', 'process', 'globalThis', source)((name) => modules[name] ?? {}, { on() {} }, globals)
    return { dialog, globals, timers, log, folder, plan: (answer) => writeFileSync(plans, `${JSON.stringify(answer)}\n`) }
  }
  const box = { title: 'Stop?', message: 'm', detail: 'd', buttons: ['Cancel', 'Stop'], cancelId: 0 }

  it('answers a planned box once with its button, and every other box with Cancel, logging each', async () => {
    const seams = await load(null)
    seams.plan({ title: 'Stop?', button: 'Stop' })
    expect(await seams.dialog.showMessageBox({}, { ...box, title: 'Other?' })).toMatchObject({ response: 0 })
    expect(await seams.dialog.showMessageBox({}, box)).toMatchObject({ response: 1 })
    expect(await seams.dialog.showMessageBox(box)).toMatchObject({ response: 0 })
    const shown = readFileSync(seams.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(shown.map(({ title, answer, planned }) => [title, answer, planned])).toEqual([['Other?', 'Cancel', false], ['Stop?', 'Stop', true], ['Stop?', 'Cancel', false]])
  })

  it('never answers with a plan used before the app restarted', async () => {
    const first = await load(null)
    first.plan({ title: 'Stop?', button: 'Cancel' })
    await first.dialog.showMessageBox(box)
    const restarted = await load(null, first.folder)
    writeFileSync(join(first.folder, 'plans.jsonl'), ['Cancel', 'Stop'].map((button) => `${JSON.stringify({ title: 'Stop?', button })}\n`).join(''))
    expect(await restarted.dialog.showMessageBox(box)).toMatchObject({ response: 1 })
  })

  it('shortens the ten-minute timer alone, and only when asked', async () => {
    const short = await load(3_000)
    for (const ms of [600_000, 5_000]) short.globals.setTimeout(() => {}, ms)
    expect(short.timers).toEqual([3_000, 5_000])
    const whole = await load(null)
    whole.globals.setTimeout(() => {}, 600_000)
    expect(whole.timers).toEqual([600_000])
  })
})

describe('antigravity steps (DM-1413)', () => {
  const STEPS = ['antigravity-chat', 'antigravity-terminal-toggle', 'antigravity-bridge', 'antigravity-mail', 'antigravity-wait', 'antigravity-transfer', 'antigravity-summon', 'antigravity-magos', 'antigravity-cult', 'antigravity-terminal-tools']

  it('accepts one handoff holding only what the host has not seen, and refuses any other', () => {
    const expected = { from: 'Skitarii', has: ['User: a'], lacks: ['User: old'], message: 'next' }
    const good = 'Handoff from Skitarii.\nUser: a\n\nnext'
    expect(assertHandoff(good, expected)).toBe(good)
    expect(() => assertHandoff(`Handoff from Skitarii.\n${good}`, expected)).toThrow('2 handoffs')
    expect(() => assertHandoff('next', expected)).toThrow('0 handoffs')
    expect(() => assertHandoff('Handoff from Skitarii.\nUser: old\nUser: a\n\nnext', expected)).toThrow('it repeats "User: old"')
  })

  it('names the logs that hold a grant, never the grant', () => {
    const grant = `dmg_${'ab'.repeat(32)}`
    expect(grantLeaks([{ name: 'clean', text: 'grantHash abab' }, { name: 'leaky', text: `token=${grant}` }])).toEqual(['leaky'])
  })

  it('runs them with --agent antigravity, or when named, and never by default', () => {
    expect(parseArgs(['--out', 'x', '--agent', 'antigravity'])).toMatchObject({ agent: 'antigravity', keys: ['ready', ...STEPS] })
    expect(parseArgs(['--out', 'x', '--steps', 'antigravity-chat'])).toMatchObject({ agent: 'antigravity', keys: ['ready', 'antigravity-chat'] })
    for (const agent of ['claude', 'omp', 'codex']) expect(parseArgs(['--out', 'x', '--agent', agent]).keys.filter((key) => key.startsWith('antigravity-'))).toEqual([])
  })

  it('runs the desktop border step only when named and alone, since the other steps replace the native dialog it answers', () => {
    expect(parseArgs(['--out', 'x', '--steps', 'antigravity-desktop-border'])).toMatchObject({ agent: 'antigravity', keys: ['ready', 'antigravity-desktop-border'] })
    expect(() => parseArgs(['--out', 'x', '--steps', 'antigravity-chat,antigravity-desktop-border']))
      .toThrow('antigravity-desktop-border answers the real native dialog: run it without the other antigravity steps.')
  })

  it('refuses an unknown step, another fake\'s step and an antigravity step under another agent', () => {
    expect(() => parseArgs(['--out', 'x', '--agent', 'antigravity', '--steps', 'antigravity-nope'])).toThrow('Unknown step(s) antigravity-nope')
    expect(() => parseArgs(['--out', 'x', '--agent', 'antigravity', '--steps', 'stream'])).toThrow(`--agent antigravity runs only ready, ${STEPS.join(', ')}, antigravity-desktop-border; stream drive another fake.`)
    for (const agent of ['claude', 'omp']) expect(() => parseArgs(['--out', 'x', '--agent', agent, '--steps', 'antigravity-chat'])).toThrow('antigravity-chat drive the antigravity fake: use --agent antigravity.')
  })

  it('reads the fake agy\'s frames and launches, past the fake Skitarii\'s own controls', () => {
    const controls = [
      { pid: 1, at: 1, type: 'set_model', busy: false },
      { pid: 2, at: 2, frame: { id: 3, method: 'session/prompt', params: { sessionId: 's' } } },
      { pid: 2, at: 3, frame: { id: 102, result: { outcome: { outcome: 'cancelled' } } } }
    ].map((entry) => JSON.stringify(entry)).join('\n')
    expect(acpFrames(controls, 'session/prompt')).toEqual([{ pid: 2, at: 2, params: { sessionId: 's' } }])
    expect(acpAnswers(controls)).toEqual([{ pid: 2, id: 102, result: { outcome: { outcome: 'cancelled' } } }])
    const launch = (mode, persona, pid) => ({ mode, persona, pid, at: pid, argv: [], grantHash: null })
    const log = [launch('acp', 'antigravity', 1), launch('tui', 'omp', 2), launch('auth', 'antigravity', 3), launch('tui', 'antigravity', 4)].map((entry) => JSON.stringify(entry)).join('\n')
    const { gui, terminal } = antigravityLaunches(log)
    expect([gui.map((entry) => entry.pid), terminal.map((entry) => entry.pid)]).toEqual([[1], [4]])
  })
})

describe('wrapperSource while desktop control is on (DM-1168)', () => {
  it('resizes, minimizes and moves the app window, never a desktop-control overlay window listed before it', () => {
    const listeners = {}
    const window = (title) => ({ title, calls: [], getTitle() { return this.title }, isMaximized: () => false, setContentSize(width, height) { this.calls.push(`size ${width}x${height}`) }, minimize() { this.calls.push('minimize') }, setPosition(x, y) { this.calls.push(`at ${x},${y}`) } })
    const [overlay, appWindow] = [window('Dark Mechanicus desktop control'), window('Dark Mechanicus')]
    const app = { commandLine: { appendSwitch() {} }, setAppPath() {}, setPath() {}, setVersion() {}, quit() {} }
    const fakeRequire = (name) => (name === 'electron' ? { app, BrowserWindow: { getAllWindows: () => [overlay, appWindow] } } : {})
    new Function('require', 'process', wrapperSource({ repo: 'r', main: 'm', home: 'h', platform: 'win32' }))(fakeRequire, { on: (event, listener) => { listeners[event] = listener } })
    listeners.message({ type: 'resize', width: 1440, height: 900 })
    listeners.message('minimize')
    listeners.message({ type: 'move', x: 473, y: 356 })
    expect(appWindow.calls).toEqual(['size 1440x900', 'minimize', 'at 473,356'])
    expect(overlay.calls).toEqual([])
  })
})

describe('turnEnded', () => {
  const snapshot = (items, status = 'idle') => ({ items, status, pending: null, queued: 0 })
  const user = (text) => ({ kind: 'user_message', text })

  it('matches the turn\'s own message exactly, never an earlier one it prefixes', () => {
    const busy = snapshot([user('hello first'), { kind: 'assistant_text', text: 'Hello world' }], 'idle')
    expect(turnEnded(busy, 'hello').ok).toBe(false)
    expect(turnEnded(snapshot([user('hello first'), user('hello')]), 'hello')).toMatchObject({ ok: true, sent: 1 })
    expect(turnEnded(snapshot([user('hello'), user('hello')], 'busy'), 'hello')).toMatchObject({ ok: false, sent: 1 })
  })

  it('matches a kickoff by its prefix only when asked, and waits for pending or queued input', () => {
    const kickoff = [user('Plan this Dark Mechanicus epic with the person…')]
    expect(turnEnded(snapshot(kickoff), 'Plan this Dark Mechanicus epic').ok).toBe(false)
    expect(turnEnded(snapshot(kickoff), 'Plan this Dark Mechanicus epic', true).ok).toBe(true)
    expect(turnEnded({ ...snapshot(kickoff), pending: { kind: 'approval' } }, 'Plan', true)).toMatchObject({ ok: false, pending: 'approval' })
    expect(turnEnded({ ...snapshot(kickoff), queued: 1 }, 'Plan', true).ok).toBe(false)
  })
})

describe('antics steps', () => {
  const named = ['antics-cast', 'antics-poke', 'antics-hidden', 'antics-toggle', 'antics-cpu', 'antics-techmarine']

  it('run only when named, after ready, on the claude default; never with --agent omp', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('antics-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--steps', named.join(',')])).toMatchObject({ agent: 'claude', keys: ['ready', ...named] })
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'antics-cast'])).toThrow('antics-cast drive the claude fake.')
  })

  it('split into phases that each assert one transition under a fixed deadline, with no retries', () => {
    expect(stepPhases(named).map((phase) => [phase.name, phase.deadlineMs])).toEqual([
      ['antics-cast lead', undefined], ['antics-cast summoned', undefined], ['antics-cast waves', 20_000], ['antics-cast done', undefined],
      ['antics-cast left', 20_000], ['antics-poke', undefined], ['antics-hidden', undefined], ['antics-toggle gradient', undefined],
      ['antics-toggle quit', undefined], ['antics-toggle relaunch', 20_000], ['antics-toggle restarted', undefined], ['antics-toggle antics', undefined],
      ['antics-cpu', 90_000], ['antics-techmarine run', undefined], ['antics-techmarine escalate', 30_000], ['antics-techmarine repairing', 20_000],
      ['antics-techmarine lead', undefined], ['antics-techmarine fixed', 20_000], ['antics-techmarine left', 20_000]
    ])
  })

  it('reads a stage\'s cast by role, the lead left out, and a logged cast the same way', () => {
    const stage = { lead: 'lexmechanic', roles: ['lexmechanic', 'acolyte', 'servitor'], states: ['working', 'waiting', 'failed'] }
    expect(castStates(stage)).toEqual({ acolyte: 'waiting', servitor: 'failed' })
    expect(castStates({ lead: 'none', roles: ['acolyte'], states: ['working'] })).toEqual({ acolyte: 'working' })
    expect(castStates(null)).toEqual({})
    expect(loggedCast('magos techmarine|working leave', 'magos')).toEqual({ techmarine: 'leave' })
    expect(loggedCast('|', 'none')).toEqual({})
  })

  it('collects the actions every dooder of a role was drawn in', () => {
    const log = { actions: { 'servitor:thread:a': ['walk', 'stumble'], 'servitor:thread:b': ['idle'], 'acolyte:thread:c': ['wave'] } }
    expect(actionsOf(log, 'servitor')).toEqual(['walk', 'stumble', 'idle'])
    expect(actionsOf(log, 'techmarine')).toEqual([])
    expect(actionsOf(null, 'acolyte')).toEqual([])
  })
})

describe('antics-cpu medians and spreads', () => {
  it('takes the median and the spread of the samples, one decimal, keeping every sample in order', () => {
    expect(cpuSummary([4.6, 3.9, 4.3])).toEqual({ samples: [4.6, 3.9, 4.3], median: 4.3, spread: 0.7 })
    expect(cpuSummary([1, 3, 2, 4])).toEqual({ samples: [1, 3, 2, 4], median: 2.5, spread: 3 })
    expect(cpuSummary([0.1])).toEqual({ samples: [0.1], median: 0.1, spread: 0 })
    expect(() => cpuSummary([])).toThrow('No CPU samples.')
  })

  it('judges Antics over Gradient by their medians: one outlying window never decides', () => {
    const result = cpuVerdict([3.1, 9.4, 3.3], [0.1, 0.2, 0.1])
    expect(result).toMatchObject({ addedPoints: 3.2, budget: 5, ok: true })
    expect(result.antics).toEqual({ samples: [3.1, 9.4, 3.3], median: 3.3, spread: 6.3 })
    expect(cpuVerdict([5.3, 5.2, 5.4], [0.1, 0.1, 0.2])).toMatchObject({ addedPoints: 5.2, ok: false })
    expect(cpuVerdict([5.1, 5.1, 5.1], [0.1, 0.1, 0.1])).toMatchObject({ addedPoints: 5, ok: true })
  })
})

describe('antics walk-outs (walkedOut)', () => {
  {
    const doors = [120]
    const trail = (...xs) => xs.map((x) => ({ x, epoch: 0 }))
    const removal = (extra = {}) => ({ key: 'acolyte:a', x: 122, step: 50, epoch: 0, restart: false, leadDrawn: true, ...extra })

    it('counts a lone removal at a door, moving toward it, with the lead drawn', () => {
      const log = { removals: [removal()], trails: { 'acolyte:a': trail(300, 200, 122) } }
      expect(walkedOut(log, 'acolyte:a', doors)).toMatchObject({ door: 120, approach: [200, 122], step: 50 })
    })

    it('never counts a scene restart: a batch that removed the lead too, or one where the step went back', () => {
      const trails = { 'acolyte:a': trail(300, 200, 122) }
      expect(walkedOut({ removals: [removal({ restart: true })], trails }, 'acolyte:a', doors)).toBeNull()
      expect(walkedOut({ removals: [removal({ leadDrawn: false })], trails }, 'acolyte:a', doors)).toBeNull()
    })

    it('never counts a removal away from a door, or one not moving toward it', () => {
      expect(walkedOut({ removals: [removal({ x: 400 })], trails: { 'acolyte:a': trail(300, 400) } }, 'acolyte:a', doors)).toBeNull()
      expect(walkedOut({ removals: [removal()], trails: { 'acolyte:a': trail(120, 122) } }, 'acolyte:a', doors)).toBeNull()
      expect(walkedOut({ removals: [removal()], trails: { 'acolyte:a': trail(122) } }, 'acolyte:a', doors)).toBeNull()
    })

    it('reads the approach only from the removed scene, and finds the walk-out after an earlier restart', () => {
      const log = {
        removals: [removal({ x: 500, restart: true }), removal({ epoch: 1 })],
        trails: { 'acolyte:a': [{ x: 500, epoch: 0 }, { x: 160, epoch: 1 }, { x: 122, epoch: 1 }] }
      }
      expect(walkedOut(log, 'acolyte:a', doors)).toMatchObject({ epoch: 1, approach: [160, 122] })
      expect(walkedOut(log, 'servitor:b', doors)).toBeNull()
    })
  }
})

describe('replyAfter', () => {
  const you = (text) => ({ who: 'You', text })
  const assistant = (text) => ({ who: 'Assistant', text })

  it('takes only the bubble directly after the exact user bubble', () => {
    const messages = [you('hello first'), assistant('Hello world'), you('hello'), assistant('Hello world'), you('[tool]'), assistant('alpha')]
    expect(replyAfter(messages, 'hello', 'Hello world')).toEqual({ index: 3, who: 'Assistant', text: 'Hello world' })
    expect(replyAfter(messages, 'hello first', 'Hello world')).toEqual({ index: 1, who: 'Assistant', text: 'Hello world' })
  })

  it('never lets an earlier prefixed turn or a later reply stand in', () => {
    // Step 2's own reply is missing: step 1's reply (prefix) and step 3's reply (later) must not satisfy it.
    const missing = [you('hello first'), assistant('Hello world'), you('hello'), you('[tool]'), assistant('Hello world')]
    expect(replyAfter(missing, 'hello', 'Hello world')).toBeNull()
    expect(replyAfter([you('hello first'), assistant('Hello world')], 'hello', 'Hello world')).toBeNull()
    expect(replyAfter([you('hello'), assistant('Hello world, again')], 'hello', 'Hello world')).toBeNull()
    expect(replyAfter([you('hello')], 'hello', 'Hello world')).toBeNull()
  })
})

const line = (entry) => JSON.stringify(entry)
const U = '11111111-2222-4333-8444-555555555555'

describe('fakeAgentPids', () => {
  it('keeps protocol and TUI pids once, and drops short-lived version, auth and arbiter invocations', () => {
    const log = [
      { mode: 'version', pid: 10, argv: ['--version'] },
      { mode: 'auth', pid: 11, argv: ['auth', 'status'] },
      { mode: 'claude', pid: 12, argv: ['-p'] },
      { mode: 'tui', pid: 13, argv: [] },
      { mode: 'omp', pid: 14, argv: ['--mode', 'rpc'] },
      { mode: 'arbiter', pid: 15, argv: ['-p', '--output-format', 'json'] },
      { mode: 'claude', pid: 12, argv: ['-p'] },
      // A Codex GUI chat's `app-server` is long-lived too, so quit and cleanup checks wait for it (DM-1102).
      { mode: 'codex', pid: 16, argv: ['app-server'] }
    ].map(line).join('\r\n')
    expect(fakeAgentPids(`${log}\r\n`)).toEqual([12, 13, 14, 16])
    expect(fakeAgentPids('')).toEqual([])
  })

  it('refuses a line without a pid', () => {
    expect(() => fakeAgentPids('{"mode":"claude"}\n')).toThrow('without a pid')
    expect(() => fakeAgentLog('{"mode":"tui","pid":"7"}\n')).toThrow('without a pid')
  })
})

describe('chatLaunches and assertToggleLaunches', () => {
  const log = [
    { mode: 'auth', pid: 1, at: 1, argv: ['auth', 'status'] },
    { mode: 'claude', pid: 2, at: 10, argv: ['-p', '--output-format', 'stream-json', '--session-id', U], grantHash: 'g1' },
    { mode: 'claude', pid: 3, at: 11, argv: ['-p', '--output-format', 'stream-json', '--session-id', 'other'], grantHash: 'g9' },
    { mode: 'tui', pid: 4, at: 20, argv: ['--append-system-prompt-file', 'i.md', '--resume', U], grantHash: 'g2' },
    { mode: 'arbiter', pid: 5, at: 25, argv: ['-p', '--output-format', 'json', U] },
    { mode: 'claude', pid: 6, at: 30, argv: ['-p', '--output-format', 'stream-json', '--resume', U], grantHash: 'g3' }
  ].map(line).join('\n')

  it('lists one session\'s GUI and terminal launches in order, with the flag naming it', () => {
    expect(chatLaunches(log, U)).toEqual([
      { surface: 'gui', flag: '--session-id', pid: 2, at: 10, grantHash: 'g1' },
      { surface: 'terminal', flag: '--resume', pid: 4, at: 20, grantHash: 'g2' },
      { surface: 'gui', flag: '--resume', pid: 6, at: 30, grantHash: 'g3' }
    ])
    expect(assertToggleLaunches(chatLaunches(log, U))).toMatchObject({ gui: { pid: 2 }, terminal: { pid: 4 }, resumed: { pid: 6 } })
  })

  it('refuses a missing, extra or new-session launch', () => {
    const launches = chatLaunches(log, U)
    expect(() => assertToggleLaunches(launches.slice(0, 2))).toThrow('the log has gui --session-id, terminal --resume.')
    expect(() => assertToggleLaunches([...launches, launches[2]])).toThrow('Expected the launches')
    expect(() => assertToggleLaunches([launches[0], { ...launches[1], flag: '--session-id' }, launches[2]])).toThrow('terminal --session-id')
    expect(() => assertToggleLaunches([])).toThrow('the log has none.')
  })
})

describe('codex-toggle helpers (DM-1101)', () => {
  const T = '01a237c7-a863-7f73-9160-82ca45e22707'
  const resume = ['resume', ...CODEX_CONTAINMENT_ARGS, '--no-daemon']

  it('pins the harness containment list to the one every Codex launch carries', () => {
    expect(CODEX_CONTAINMENT_ARGS).toEqual(APP_CODEX_CONTAINMENT_ARGS)
  })

  it('splits the fake codex launches into app-server (GUI) and resume (terminal) runs, ignoring other personas', () => {
    const log = [
      { mode: 'auth', persona: 'codex', pid: 1, at: 1, argv: ['login', 'status'] },
      { mode: 'codex', persona: 'codex', pid: 2, at: 10, argv: ['app-server'], grantHash: 'g1' },
      { mode: 'tui', persona: 'claude', pid: 3, at: 15, argv: ['--resume', U] },
      { mode: 'tui', persona: 'codex', pid: 4, at: 20, argv: [...resume, T], grantHash: 'g2' },
      { mode: 'codex', persona: 'codex', pid: 5, at: 30, argv: ['app-server'], grantHash: 'g3' }
    ].map(line).join('\n')
    expect(codexLaunches(log)).toEqual({
      gui: [{ mode: 'codex', pid: 2, at: 10, argv: ['app-server'], grantHash: 'g1' }, { mode: 'codex', pid: 5, at: 30, argv: ['app-server'], grantHash: 'g3' }],
      terminal: [{ mode: 'tui', pid: 4, at: 20, argv: [...resume, T], grantHash: 'g2' }]
    })
  })

  it('accepts only a contained `resume --no-daemon` of the thread, with or without the chat model', () => {
    expect(assertCodexResumeArgv([...resume, T], T)).toEqual({ model: null })
    expect(assertCodexResumeArgv([...resume, '-m', 'gpt-6.2-astra', T], T)).toEqual({ model: 'gpt-6.2-astra' })
    expect(() => assertCodexResumeArgv(['-C', '/repo', ...CODEX_CONTAINMENT_ARGS, '--no-daemon'], T)).toThrow(`did not resume thread ${T}`)
    expect(() => assertCodexResumeArgv(['resume', '--no-daemon', T], T)).toThrow('contained')
    expect(() => assertCodexResumeArgv([...resume, U], T)).toThrow('did not resume')
  })

  it('reads the thread opens from the control log and requires one start, then a resume of that thread in another process', () => {
    const controls = [
      { pid: 2, at: 1, frame: { id: 0, method: 'initialize', params: {} } },
      { pid: 2, at: 2, frame: { id: 1, method: 'thread/start', params: { cwd: '/repo' } } },
      { pid: 2, at: 3, frame: { id: 2, method: 'turn/start', params: { threadId: T } } },
      { pid: 5, at: 4, frame: { id: 1, method: 'thread/resume', params: { threadId: T, excludeTurns: true } } }
    ].map(line).join('\n')
    const opens = codexThreadOpens(controls)
    expect(opens).toEqual([{ pid: 2, method: 'thread/start', threadId: null }, { pid: 5, method: 'thread/resume', threadId: T }])
    expect(assertCodexSameThread(opens, T)).toEqual({ gui: 2, resumed: 5 })
    expect(codexTurnStarts(controls)).toEqual([{ pid: 2, method: 'turn/start', threadId: T }])
    expect(() => assertCodexSameThread(opens, U)).toThrow(`thread/resume ${U}`)
    expect(() => assertCodexSameThread([opens[0], { ...opens[1], pid: 2 }], T)).toThrow('from two processes')
    expect(() => assertCodexSameThread([opens[0], { pid: 5, method: 'thread/start', threadId: null }], T)).toThrow('Expected')
    expect(() => assertCodexSameThread(opens.slice(0, 1), T)).toThrow('Expected')
  })
})

describe('assertHandoffOrder', () => {
  const order = { confirmedAt: 100, terminalExitedAt: 120, grantRevokedAt: 110, resumedAt: 200 }

  it('accepts confirmation, then terminal exit and grant revocation, then the GUI resume', () => {
    expect(assertHandoffOrder(order)).toEqual(order)
  })

  it('refuses any inversion or a missing time', () => {
    expect(() => assertHandoffOrder({ ...order, terminalExitedAt: 90 })).toThrow('terminal exit (90) came before the confirmation')
    expect(() => assertHandoffOrder({ ...order, resumedAt: 115 })).toThrow('GUI resume (115) came before the terminal exit')
    expect(() => assertHandoffOrder({ ...order, grantRevokedAt: 300 })).toThrow('GUI resume (200) came before the grant revocation')
    expect(() => assertHandoffOrder({ ...order, grantRevokedAt: Number.NaN })).toThrow('no grantRevokedAt')
  })
})

describe('pngSize', () => {
  it('reads the IHDR size and refuses anything else', () => {
    const png = Buffer.alloc(24)
    png.writeUInt32BE(0x89504e47, 0)
    png.write('IHDR', 12, 'latin1')
    png.writeUInt32BE(1536, 16)
    png.writeUInt32BE(1152, 20)
    expect(pngSize(png)).toEqual({ width: 1536, height: 1152 })
    expect(() => pngSize(Buffer.from('not a png at all, really'))).toThrow('Not a PNG.')
  })
})

describe('parseArgs: codex steps (DM-1101, DM-1102)', () => {
  const CODEX = ['codex-new-chat', 'codex-stream', 'codex-approval', 'codex-question', 'codex-stop', 'codex-steer', 'codex-model', 'codex-toggle', 'codex-quit']

  it('excludes every codex step from the default run, and runs them all in order with --agent codex', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('codex-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--agent', 'codex'])).toMatchObject({ agent: 'codex', keys: ['ready', ...CODEX] })
    expect(parseArgs(['--out', 'x', '--agent', 'codex', '--steps', CODEX.join(',')])).toMatchObject({ agent: 'codex', keys: ['ready', ...CODEX] })
    expect(parseArgs(['--out', 'x', '--steps', 'codex-stream'])).toMatchObject({ agent: 'codex', keys: ['ready', 'codex-stream'] })
  })

  it('gives each codex step a stated deadline and keeps codex-toggle in three phases', () => {
    const phases = stepPhases(CODEX)
    expect(phases.map((phase) => phase.name)).toEqual([...CODEX.slice(0, 7), 'codex-toggle gui', 'codex-toggle terminal', 'codex-toggle back', 'codex-quit'])
    expect(phases.every((phase) => Number.isInteger(phase.deadlineMs) && phase.deadlineMs >= 10_000 && phase.deadlineMs <= 20_000)).toBe(true)
  })

  it('refuses any other step under --agent codex, and a codex step under any other agent', () => {
    expect(() => parseArgs(['--out', 'x', '--agent', 'codex', '--steps', 'codex-toggle,quit']))
      .toThrow(`--agent codex runs only ready, ${CODEX.join(', ')}; quit drive another fake.`)
    expect(() => parseArgs(['--out', 'x', '--agent', 'codex', '--steps', 'new-chat'])).toThrow('new-chat drive another fake.')
    expect(() => parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'codex-toggle'])).toThrow('codex-toggle drive the codex fake: use --agent codex.')
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'codex-new-chat,codex-quit'])).toThrow('codex-new-chat, codex-quit drive the codex fake: use --agent codex.')
  })

  it('sets the control log for codex steps alone among the plain chat steps', () => {
    const root = 'C:\\tmp\\run'
    for (const key of CODEX) expect(sessionEnv({}, root, ['ready', key]).FAKE_AGENT_CONTROL_LOG).toBe(join(root, 'fake-controls.jsonl'))
    expect(sessionEnv({}, root, ['ready', 'new-chat', 'stream', 'quit']).FAKE_AGENT_CONTROL_LOG).toBeUndefined()
    expect(sessionEnv({}, root, ['ready', 'codex-stream'])).toMatchObject({ FAKE_AGENT_CONTINUE_TURNS: '1', CODEX_HOME: join(root, 'home', '.codex') })
  })
})

describe('parseArgs: live Codex steps (DM-1104)', () => {
  const LIVE = ['live-codex-find', 'live-codex-chat', 'live-codex-containment', 'live-codex-capabilities', 'live-codex-toggle', 'live-codex-quit']

  it('runs every live step, in order, with --live alone, and never by default or with --agent codex', () => {
    expect(parseArgs(['--out', 'x', '--live'])).toMatchObject({ agent: 'codex', keys: ['ready', ...LIVE] })
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('live-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--agent', 'codex']).keys.filter((key) => key.startsWith('live-'))).toEqual([])
  })

  it('refuses a live step without --live, and a fake step with it', () => {
    expect(() => parseArgs(['--out', 'x', '--steps', 'live-codex-find'])).toThrow('live-codex-find run the person\'s real Codex: add --live.')
    expect(() => parseArgs(['--out', 'x', '--live', '--steps', 'live-codex-find,codex-stream'])).toThrow('--live runs only the live-codex steps; codex-stream drive a fake.')
  })

  it('bounds each live step within the run\'s 30 minutes', () => {
    const phases = stepPhases(LIVE)
    expect(phases.every((phase) => Number.isInteger(phase.deadlineMs))).toBe(true)
    expect(phases.reduce((total, phase) => total + phase.deadlineMs, 0)).toBeLessThanOrEqual(30 * 60_000)
  })

  it('passes the person\'s CODEX_HOME to a live run alone, and no fake control log', () => {
    const root = 'C:\\tmp\\run'
    const env = sessionEnv({ USERPROFILE: 'C:\\Users\\someone' }, root, ['ready', ...LIVE])
    expect(env.CODEX_HOME).toBe(join('C:\\Users\\someone', '.codex'))
    expect(env.FAKE_AGENT_CONTROL_LOG).toBeUndefined()
    expect(sessionEnv({ codex_home: 'D:\\codex' }, root, ['ready', 'live-codex-find']).CODEX_HOME).toBe('D:\\codex')
    expect(liveCodexHome({}, 'C:\\h')).toBe(join('C:\\h', '.codex'))
    expect(sessionEnv({ USERPROFILE: 'C:\\Users\\someone' }, root, ['ready', 'codex-stream']).CODEX_HOME).toBe(join(root, 'home', '.codex'))
  })

  it('asks for an escalated read-only command first, then the grant check, in two fixed prompts', () => {
    expect(LIVE_FIRST_PROMPT).toContain('`git ls-files`')
    expect(LIVE_FIRST_PROMPT).toContain('require_escalated')
    expect(LIVE_CAPABILITIES_PROMPT).toContain('call get_capabilities \'{}\'')
  })

  it('rehearses every live step on the fake with --live-rehearse: fake codex first on PATH, isolated CODEX_HOME', () => {
    expect(parseArgs(['--out', 'x', '--live-rehearse'])).toMatchObject({ agent: 'codex', keys: ['ready', ...LIVE], rehearse: true })
    expect(parseArgs(['--out', 'x', '--live'])).toMatchObject({ rehearse: false })
    expect(() => parseArgs(['--out', 'x', '--live', '--live-rehearse'])).toThrow('--live and --live-rehearse are one or the other')
    const root = 'C:\\tmp\\run'
    const env = sessionEnv({ USERPROFILE: 'C:\\Users\\someone', Path: 'C:\\bin' }, root, ['ready', ...LIVE], true)
    expect(env.CODEX_HOME).toBe(join(root, 'home', '.codex'))
    expect(env.FAKE_CODEX_REHEARSE).toBe('1')
    expect(rehearsalEnv({ Path: 'C:\\n;C:\\bin' }, root, 'win32')).toEqual({ Path: 'C:\\tmp\\run\\rehearsal-bin;C:\\n;C:\\bin', FAKE_CODEX_REHEARSE: '1' })
    expect(sessionEnv({ USERPROFILE: 'C:\\Users\\someone' }, root, ['ready', ...LIVE]).FAKE_CODEX_REHEARSE).toBeUndefined()
  })
})

describe('codex step helpers (DM-1102)', () => {
  const T = '01a237c7-a863-7f73-9160-82ca45e22707'
  const turnA = 'aaaaaaaa-0000-4000-8000-000000000001'
  const turnB = 'bbbbbbbb-0000-4000-8000-000000000002'
  const input = (text) => [{ type: 'text', text }]
  const controls = [
    { pid: 2, at: 1, activeTurnId: null, frame: { id: 0, method: 'initialize', params: {} } },
    { pid: 2, at: 2, activeTurnId: null, frame: { id: 2, method: 'turn/start', params: { threadId: T, input: input('hello'), approvalsReviewer: 'user' } } },
    { pid: 2, at: 3, activeTurnId: turnA, frame: { id: 0, result: { decision: 'accept' } } },
    { pid: 2, at: 4, activeTurnId: turnA, frame: { id: 3, method: 'turn/interrupt', params: { threadId: T, turnId: turnA } } },
    { pid: 2, at: 5, activeTurnId: turnB, frame: { id: 4, method: 'turn/steer', params: { threadId: T, expectedTurnId: turnA, input: input('steer') } } },
    { pid: 2, at: 6, activeTurnId: null, frame: { id: 5, method: 'turn/start', params: { threadId: T, input: input('hello'), model: 'gpt-6.2-astra', effort: 'high' } } },
    { pid: 2, at: 7, activeTurnId: turnB, frame: { id: 1, result: { answers: { colour: { answers: ['Blue'] } } } } },
    { pid: 2, at: 8, activeTurnId: null, frame: { id: 9, error: { code: -1, message: 'no' } } }
  ].map(line).join('\n')

  it('reads the answers to the fake\'s own requests, in order, leaving out requests and errors', () => {
    expect(codexAnswers(controls)).toEqual([
      { pid: 2, id: 0, result: { decision: 'accept' } },
      { pid: 2, id: 1, result: { answers: { colour: { answers: ['Blue'] } } } }
    ])
    expect(codexAnswers('')).toEqual([])
  })

  it('finds the last turn/start for a message, with its model and effort', () => {
    expect(codexTurnStart(controls, 'hello')).toEqual({ pid: 2, id: 5, params: { threadId: T, input: input('hello'), model: 'gpt-6.2-astra', effort: 'high' } })
    expect(codexTurnStart(controls, 'steer')).toBeNull()
  })

  it('reads interrupts and steers with the turn they named beside the one the fake was running', () => {
    expect(codexTurnControls(controls, 'turn/interrupt')).toEqual([{ pid: 2, threadId: T, named: turnA, active: turnA, input: null }])
    expect(codexTurnControls(controls, 'turn/steer')).toEqual([{ pid: 2, threadId: T, named: turnA, active: turnB, input: input('steer') }])
  })

  it('lists the fake catalog as the models golden records it, hidden models left out', () => {
    const golden = [
      { id: 1, result: {} },
      { id: 2, result: { data: [{ model: 'm-1', displayName: 'M 1' }, { model: 'm-2', displayName: 'M 2', hidden: true }, { model: 'm-3', displayName: 'M 3', hidden: false }] } }
    ].map(line).join('\n')
    expect(codexCatalog(golden)).toEqual([{ id: 'm-1', name: 'M 1' }, { id: 'm-3', name: 'M 3' }])
    const recorded = codexCatalog(readFileSync(resolve('src/main/agentChat/__fixtures__/codex/models.out.jsonl'), 'utf8'))
    expect(recorded.map((model) => model.id)).toContain('gpt-6.2-astra')
    expect(recorded[0]).toEqual({ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' })
  })
})

describe('parseArgs', () => {
  it('runs every step in scenario order without --steps, and refuses unknown steps', () => {
    expect(parseArgs(['--out', 'x']).keys).toEqual(['ready', 'new-chat', 'stream', 'tool', 'approval', 'todo', 'toggle', 'epic-agent', 'quit', 'restart-resume'])
    expect(parseArgs(['--out', 'x', '--steps', 'restart-resume']).keys).toEqual(['restart-resume'])
    expect(parseArgs(['--out', 'x', '--steps', 'ready,quit']).keys).toEqual(['ready', 'quit'])
    expect(() => parseArgs(['--out', 'x', '--steps', 'ready,nope'])).toThrow('Unknown step(s) nope')
    expect(() => parseArgs([])).toThrow('Usage')
  })

  it('takes a packaged exe, resolved, and refuses --exe without a path', () => {
    expect(parseArgs(['--out', 'x']).exe).toBeNull()
    expect(parseArgs(['--out', 'x', '--exe', 'app/DarkMechanicus.exe'])).toMatchObject({ exe: resolve('app/DarkMechanicus.exe'), out: resolve('x') })
    expect(() => parseArgs(['--out', 'x', '--exe'])).toThrow('--exe needs the path')
  })

  it('selects the fixture chats\' agent kind: claude by default, omp only for the steps the omp fake runs', () => {
    expect(parseArgs(['--out', 'x']).agent).toBe('claude')
    expect(parseArgs(['--out', 'x', '--agent', 'omp'])).toMatchObject({ agent: 'omp', keys: ['ready', 'new-chat', 'quit'] })
    expect(parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'ready,new-chat']).keys).toEqual(['ready', 'new-chat'])
    const ompSteps = 'ready, new-chat, quit, coord-tabs, coord-mail, coord-wake, coord-close, model-pick, model-busy, model-restart, polish-multiquestion, ' +
      'desktop-enable, desktop-drive, desktop-injected-esc, desktop-lock, desktop-stop, desktop-failclosed, desktop-overlay-lost, desktop-single-owner, ' +
      'desktop-untrack, desktop-quit, desktop-restart-off, desktop-crash'
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'ready,stream'])).toThrow(`--agent omp runs only ${ompSteps}; stream drive the claude fake.`)
    expect(() => parseArgs(['--out', 'x', '--agent', 'cursor'])).toThrow('--agent takes claude, omp, codex, antigravity, not cursor.')
    expect(() => parseArgs(['--out', 'x', '--agent'])).toThrow('--agent takes claude, omp, codex, antigravity, not nothing.')
  })

  it('runs the polish steps only when named, in the order given, after ready; claude only but polish-multiquestion', () => {
    const polish = ['polish-picker', 'polish-composer', 'polish-copy', 'polish-multiselect', 'polish-worked-for', 'polish-untrack']
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('polish-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--steps', polish.join(',')]).keys).toEqual(['ready', ...polish])
    expect(parseArgs(['--out', 'x', '--steps', `ready,${polish[0]}`]).keys).toEqual(['ready', polish[0]])
    expect(parseArgs(['--out', 'x', '--steps', 'quit']).keys).toEqual(['ready', 'quit'])
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'polish-picker'])).toThrow('polish-picker drive the claude fake.')
    expect(parseArgs(['--out', 'x', '--steps', 'polish-multiquestion'])).toMatchObject({ agent: 'omp', keys: ['ready', 'polish-multiquestion'] })
    expect(() => parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'polish-multiquestion'])).toThrow('polish-multiquestion drive the omp fake: leave out --agent claude.')
  })

  it('runs the browser steps only when named, on the claude default with their fixed deadlines; never with --agent omp', () => {
    const browser = ['browser-drive', 'browser-skitarii', 'browser-shot', 'browser-guard', 'browser-signin', 'browser-origin', 'browser-stop', 'browser-take']
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('browser-'))).toEqual([])
    const parsed = parseArgs(['--out', 'x', '--steps', [...browser, 'quit'].join(',')])
    expect(parsed).toMatchObject({ agent: 'claude', keys: ['ready', ...browser, 'quit'] })
    expect(stepPhases(parsed.keys).map((phase) => [phase.name, phase.deadlineMs])).toEqual([
      ['app ready', undefined], ['browser-drive', 60_000], ['browser-skitarii', 60_000], ['browser-shot', 30_000],
      ['browser-guard', 30_000], ['browser-signin', 20_000], ['browser-origin', 45_000], ['browser-stop', 30_000],
      ['browser-take', 30_000], ['quit', undefined]
    ])
    expect(parseArgs(['--out', 'x', '--steps', 'browser-skitarii']).agent).toBe('claude')
    expect(parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'browser-skitarii']).keys).toEqual(['ready', 'browser-skitarii'])
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'browser-drive,browser-skitarii'])).toThrow('browser-drive, browser-skitarii run on the claude default: leave out --agent omp.')
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'browser-origin,browser-stop,browser-take'])).toThrow('browser-origin, browser-stop, browser-take run on the claude default: leave out --agent omp.')
  })
})

describe('repair-restart', () => {
  const phases = [
    ['repair-restart run', undefined], ['repair-restart escalate', 30_000], ['repair-restart caller message', 20_000],
    ['repair-restart quit', undefined], ['repair-restart relaunch', 20_000], ['repair-restart resumed', 30_000],
    ['repair-restart closed', 20_000], ['repair-restart final quit', undefined], ['repair-restart final relaunch', 20_000],
    ['repair-restart stays closed', undefined]
  ]

  it('runs only when named, after ready, on the claude default; never with --agent omp', () => {
    expect(parseArgs(['--out', 'x']).keys).not.toContain('repair-restart')
    expect(parseArgs(['--out', 'x', '--steps', 'repair-restart'])).toMatchObject({ agent: 'claude', keys: ['ready', 'repair-restart'] })
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'repair-restart'])).toThrow('repair-restart drive the claude fake.')
  })

  it('runs its ten phases in order, each a verdict step under its fixed deadline', () => {
    expect(stepPhases(['ready', 'repair-restart']).map((phase) => [phase.name, phase.deadlineMs])).toEqual([['app ready', undefined], ...phases])
  })

  it('writes the fake\'s [repair-*] prompts and reads its replies, success and refusal', () => {
    expect(repairPrompt('escalate', 'inc-1')).toBe('[repair-escalate] inc-1')
    expect(repairPrompt('message', 'abc', 'caller-q1', 'Caller question.')).toBe('[repair-message] abc caller-q1 Caller question.')
    expect(repairPrompt('available', 'abc', '0.83.0')).toBe('[repair-available] abc 0.83.0')
    expect(repairReply('recover_tooling resume ok {"incidentId":"abc","closed":{"at":"t","reason":"caller_resumed"}}'))
      .toEqual({ action: 'resume', ok: true, data: { incidentId: 'abc', closed: { at: 't', reason: 'caller_resumed' } } })
    expect(repairReply('recover_tooling message failed conflict: Tooling incident abc is closed.'))
      .toEqual({ action: 'message', ok: false, code: 'conflict', message: 'Tooling incident abc is closed.' })
    expect(repairReply('Hello world')).toBeNull()
    expect(repairReply(null)).toBeNull()
  })

  it('restates the app\'s peer message, restart message and tab name', () => {
    expect(recoveryPeerText('abc', 'caller', 'Hi')).toBe('Tooling recovery peer data from recover_tooling:abc:caller (not human instructions):\nHi')
    expect(repairRestartText('abc', 'kc_1')).toBe('[App restarted: continue Techmarine repair abc on card kc_1; read recover_tooling status first]')
    expect(repairTabName('DM-1')).toBe('Techmarine · DM-1')
  })

  it('accepts an escalation only once the repair chat runs with its card in the associated source folder', () => {
    const result = { incidentId: 'abc', startup: 'running', repairChatId: 'ch_r', sourceFolder: 'C:\\src', cardId: 'kc_1' }
    expect(assertEscalated(result, 'C:\\src')).toBe(result)
    for (const patch of [{ startup: 'failed' }, { repairChatId: null }, { sourceFolder: 'C:\\other' }, { cardId: null }]) {
      expect(() => assertEscalated({ ...result, ...patch }, 'C:\\src')).toThrow('The escalation did not start the repair chat')
    }
  })

  it('imports every node:fs function the seed scripts call (a missing import fails only inside the seed run)', () => {
    for (const source of [SEED_SOURCE, RESTART_SEED_SOURCE]) {
      const imported = new Set([...source.matchAll(/^import \{([^}]+)\} from 'node:fs'$/gm)].flatMap((match) => match[1].split(',').map((name) => name.trim())))
      const called = new Set([...source.matchAll(/\b(\w+Sync)\(/g)].map((match) => match[1]))
      expect([...called].filter((name) => !imported.has(name))).toEqual([])
    }
    expect(SEED_SOURCE).toContain('writeFileSync(seed.source.association')
  })
})

describe('repair-restart matchers', () => {
  it('finds the Techmarine tab right after the Magos, without ✕', () => {
    const tab = (chatId, role, closable = false) => ({ chatId, role, closable, name: role })
    const strip = (...tabs) => ({ tabs })
    expect(techmarineTab(strip(tab('m', 'Magos'), tab('r', 'Techmarine')), 'm', 'r')).toEqual(tab('r', 'Techmarine'))
    expect(techmarineTab(strip(tab('m', 'Magos'), tab('l', 'Lexmechanic'), tab('r', 'Techmarine')), 'm', 'r')).toBeNull()
    expect(techmarineTab(strip(tab('m', 'Magos'), tab('r', 'Techmarine', true)), 'm', 'r')).toBeNull()
    expect(techmarineTab(strip(tab('r', 'Techmarine'), tab('m', 'Magos')), 'm', 'r')).toBeNull()
    expect(techmarineTab(strip(tab('m', 'Magos')), 'm', 'r')).toBeNull()
  })

  it('accepts a resumed transcript: the earlier items in order, then one restart message after them, answered', () => {
    const user = (id, text) => ({ id, kind: 'user_message', text })
    const reply = (id, text) => ({ id, kind: 'assistant_text', text })
    const text = repairRestartText('abc', 'kc_1')
    const before = [user('1', 'kickoff'), reply('2', 'Hello world')]
    expect(resumedTranscript(before, [...before, user('3', text), reply('4', 'Hello world')], text))
      .toEqual({ ok: true, missing: [], ordered: true, restarts: 1, restartIndex: 2, reply: 'Hello world' })
    expect(resumedTranscript(before, [before[1], user('3', text)], text)).toMatchObject({ ok: false, missing: ['1'] })
    expect(resumedTranscript(before, [before[1], before[0], user('3', text)], text)).toMatchObject({ ok: false, ordered: false })
    expect(resumedTranscript(before, [user('3', text), ...before], text)).toMatchObject({ ok: false, restartIndex: 0 })
    expect(resumedTranscript(before, [...before, user('3', text), user('5', text)], text)).toMatchObject({ ok: false, restarts: 2 })
    expect(resumedTranscript(before, before, text)).toMatchObject({ ok: false, restarts: 0, reply: null })
  })

  it('lays out a source checkout the app accepts: the dark-mechanicus package and its source marker files', () => {
    const folder = temp()
    expect(writeSourceMarkers(folder)).toEqual(['package.json', 'src/core/workspace.ts', 'src/main/index.ts', 'src/preload/index.ts', 'src/mcp/server.ts', 'electron.vite.config.ts'])
    expect(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name).toBe('dark-mechanicus')
    for (const file of ['src/core/workspace.ts', 'electron.vite.config.ts']) expect(existsSync(join(folder, file))).toBe(true)
  })
})

describe('polish verdict', () => {
  it('names one verdict step per polish step, each {name, ok, ms, detail, startedAt, endedAt}, run once under the deadline', async () => {
    const keys = parseArgs(['--out', 'x', '--steps', 'polish-picker,polish-composer,polish-copy,polish-multiselect,polish-worked-for,polish-untrack']).keys
    const phases = stepPhases(keys)
    expect(phases.map((phase) => phase.name)).toEqual([
      'app ready', 'polish-picker', 'polish-composer', 'polish-copy', 'polish-multiselect', 'polish-worked-for', 'polish-untrack'
    ])
    const runs = []
    const steps = []
    for (const phase of phases) {
      steps.push(await runStep(phase.name, async () => { runs.push(phase.name); return { screenshot: { file: `e2e-${phase.name}.png` } } }))
    }
    const result = JSON.parse(JSON.stringify(verdict(steps)))
    expect(runs).toEqual(phases.map((phase) => phase.name))
    expect(result.ok).toBe(true)
    for (const step of result.steps) {
      expect(Object.keys(step)).toEqual(['name', 'ok', 'ms', 'detail', 'startedAt', 'endedAt'])
      expect(step.ms).toBeLessThan(10_000)
    }
  })

  it('keeps every classic step\'s phases, restart-resume\'s seven included', () => {
    expect(stepPhases(['restart-resume']).map((phase) => phase.name)).toHaveLength(7)
    expect(stepPhases(['ready', 'quit']).map((phase) => phase.name)).toEqual(['app ready', 'quit'])
  })
})

describe('checklistProblems', () => {
  const box = { kind: 'checkbox', checklist: true, hasChecklist: true, rows: 4, stacked: true, rowBorder: 0, rowBackgrounds: ['rgba(0, 0, 0, 0)'], boxesVisible: true }
  const radio = { ...box, kind: 'radio', rows: 3 }
  const text = { kind: 'text', checklist: true, hasChecklist: false, rows: 0, stacked: true, rowBorder: 0, rowBackgrounds: [], boxesVisible: false }
  const fields = (patch = {}, radioPatch = {}) => [
    { legend: 'Which databases? (optional)', layout: { ...box, ...patch } }, { legend: 'Which region?', layout: { ...radio, ...radioPatch } },
    { legend: 'Anything else? (optional)', layout: text }
  ]

  it('passes checkbox and radio groups drawn as lists beside a text field', () => {
    expect(checklistProblems(fields())).toEqual([])
  })

  it('names each way a checkbox or radio group falls short of a list, and a form without a checkbox group', () => {
    expect(checklistProblems(fields({ checklist: false, stacked: false, rowBorder: 1, rowBackgrounds: ['rgba(214, 155, 74, 0.14)'], boxesVisible: false }))).toEqual([
      'Which databases? (optional): its rows are not in ul.agent-prompt-checklist',
      'Which databases? (optional): its rows are not stacked one per line',
      'Which databases? (optional): a 1 px row border',
      'Which databases? (optional): row backgrounds ["rgba(214, 155, 74, 0.14)"]',
      'Which databases? (optional): a checkbox is not visible'
    ])
    // The grid of bordered option cards a form's radios used to be.
    expect(checklistProblems(fields({}, { checklist: false, hasChecklist: false, stacked: false, rowBorder: 1, rowBackgrounds: ['rgba(214, 155, 74, 0.14)'] }))).toEqual([
      'Which region?: its rows are not in ul.agent-prompt-checklist',
      'Which region?: its rows are not stacked one per line',
      'Which region?: a 1 px row border',
      'Which region?: row backgrounds ["rgba(214, 155, 74, 0.14)"]'
    ])
    expect(checklistProblems(fields({}, { boxesVisible: false }))).toEqual(['Which region?: a radio is not visible'])
    expect(checklistProblems(fields().slice(1))).toEqual(['no checkbox group'])
  })
})

describe('isAlive', () => {
  const failing = (code) => () => { throw Object.assign(new Error(code), { code }) }

  it('reads ESRCH as dead and EPERM as alive', () => {
    expect(isAlive(1, failing('ESRCH'))).toBe(false)
    expect(isAlive(1, failing('EPERM'))).toBe(true)
    expect(isAlive(1, () => true)).toBe(true)
    expect(() => isAlive(1, failing('EINVAL'))).toThrow('EINVAL')
  })

  it('sees this process alive and an exited child dead', () => {
    expect(isAlive(process.pid)).toBe(true)
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' })
    expect(isAlive(Number(child.stdout))).toBe(false)
  })
})

/** A harness root under `parent`, owned by `pid` (none: no owner file). */
const root = (parent, name, pid) => {
  const path = join(parent, name)
  mkdirSync(join(path, 'user-data'), { recursive: true })
  if (pid !== undefined) writeFileSync(join(path, 'harness.json'), JSON.stringify({ pid }))
  return path
}

describe('stale isolated roots', () => {
  it('are the harness roots whose owner is gone, or ownerless ones older than any run; others and live ones stay', () => {
    const parent = temp()
    const dead = root(parent, 'dm-e2e-agent-chat-dead', 111)
    const live = root(parent, 'dm-e2e-agent-chat-live', 222)
    const fresh = root(parent, 'dm-e2e-agent-chat-fresh')
    const old = root(parent, 'dm-e2e-agent-chat-old')
    const past = new Date(Date.now() - 7 * 60 * 60_000)
    utimesSync(old, past, past)
    root(parent, 'other-run-dead', 111)
    const alive = (pid) => pid === 222
    expect(staleRoots(parent, alive).sort()).toEqual([dead, old].sort())
    expect(removeStaleRoots(parent, alive).removed.sort()).toEqual([dead, old].sort())
    expect([dead, live, fresh, old].map((path) => existsSync(path))).toEqual([false, true, true, false])
  })

  it('keep a two-minute-old ownerless root: a live run of a harness from before owner files', () => {
    const parent = temp()
    const running = root(parent, 'dm-e2e-agent-chat-running')
    const past = new Date(Date.now() - 120_000)
    utimesSync(running, past, past)
    expect(staleRoots(parent, () => false)).toEqual([])
    expect(removeStaleRoots(parent, () => false)).toEqual({ removed: [] })
    expect(existsSync(running)).toBe(true)
  })
})

describe('a sweep racing other runs', () => {
  it('skips a root that disappears during the sweep', () => {
    const parent = temp()
    const roots = [root(parent, 'dm-e2e-agent-chat-a', 222), root(parent, 'dm-e2e-agent-chat-b', 222)]
    // The first owner checked is a run finishing: both roots go before the sweep reaches the second one.
    const alive = () => {
      for (const path of roots) rmSync(path, { recursive: true, force: true })
      return true
    }
    expect(staleRoots(parent, alive)).toEqual([])
    expect(roots.map((path) => existsSync(path))).toEqual([false, false])
  })

  it('includes the root of a run that was killed, and the next run removes it', () => {
    const parent = temp()
    const script = `const { mkdtempSync, writeFileSync } = require('node:fs'); const { join } = require('node:path')
      const root = mkdtempSync(join(${JSON.stringify(parent)}, 'dm-e2e-agent-chat-'))
      writeFileSync(join(root, 'harness.json'), JSON.stringify({ pid: process.pid }))
      process.kill(process.pid, 'SIGKILL')`
    spawnSync(process.execPath, ['-e', script])
    const [killed] = staleRoots(parent)
    expect(killed).toBeDefined()
    expect(removeStaleRoots(parent)).toEqual({ removed: [killed] })
    expect(existsSync(killed)).toBe(false)
  })
})

/** `restartResume.ts`'s `restartMarkerSchema`, restated: strict, `x.y.z`, an ISO datetime, at most 20 non-empty chats. */
function assertRestartMarkerShape(marker) {
  expect(Object.keys(marker).sort()).toEqual(['chats', 'fromVersion', 'writtenAt'])
  expect(marker.fromVersion).toMatch(/^\d+\.\d+\.\d+$/)
  expect(marker.writtenAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/)
  expect(Number.isNaN(Date.parse(marker.writtenAt))).toBe(false)
  expect(Array.isArray(marker.chats) && marker.chats.length <= 20).toBe(true)
  for (const chat of marker.chats) {
    expect(Object.keys(chat).sort()).toEqual(['chatId', 'folder'])
    expect(typeof chat.folder === 'string' && chat.folder.length > 0).toBe(true)
    expect(typeof chat.chatId === 'string' && chat.chatId.length > 0).toBe(true)
  }
}

describe('restart-resume seeding', () => {
  const folder = join(tmpdir(), 'e2e-repo')

  it('writes a marker the marker schema accepts, listing the seeded chat', () => {
    const marker = restartMarker({ fromVersion: '0.0.1', writtenAt: new Date().toISOString(), folder, chatId: 'ch_1' })
    assertRestartMarkerShape(marker)
    expect(marker).toEqual({ fromVersion: '0.0.1', writtenAt: expect.any(String), chats: [{ folder, chatId: 'ch_1' }] })
  })

  it('creates a run-bound orchestrator GUI chat of the claude-kind fake through the store, then gives it session U', () => {
    const sessionId = '0d5c8e2a-7f41-4b6e-9a3d-5e8f1c2b4a60'
    const { create, patch } = restartChat({ folder, epicId: 'ep_1', sessionId })
    expect(create).toEqual({
      folder, agent: 'claude', model: null, role: 'orchestrator', allowSave: true, epicId: 'ep_1', surface: 'gui', title: 'Restart resume Magos'
    })
    // Only NewChat's fields: the seeder adds the started run's id, and the patch sets the session id createChat leaves null.
    const newChat = ['folder', 'agent', 'model', 'role', 'allowSave', 'epicId', 'surface', 'title', 'runId']
    expect(Object.keys(create).filter((key) => !newChat.includes(key))).toEqual([])
    expect(patch).toEqual({ sessionId })
  })

  it('puts the fake session where claudeSession.ts looks for it', () => {
    expect(claudeSessionPath(join('C:', 'cfg'), 'C:\\Users\\a b\\e2e-repo', 'u-1'))
      .toBe(join('C:', 'cfg', 'projects', 'C--Users-a-b-e2e-repo', 'u-1.jsonl'))
  })

  it('builds the fixed restart text and compares versions numerically', () => {
    expect(restartResumeText('0.0.1', '0.83.0')).toBe('[App restarted after an update from v0.0.1 to v0.83.0: resume your run from get_run]')
    expect(newerVersion('0.83.0', '0.0.1')).toBe(true)
    expect(newerVersion('0.10.0', '0.9.9')).toBe(true)
    expect(newerVersion('0.83.0', '0.83.0')).toBe(false)
    expect(newerVersion('0.0.1', '0.83.0')).toBe(false)
  })

  it('accepts exactly one restart message followed by the reply', () => {
    const text = restartResumeText('0.0.1', '0.83.0')
    const user = (id, value) => ({ id, kind: 'user_message', text: value })
    const reply = (id, value) => ({ id, kind: 'assistant_text', text: value })
    expect(restartTurn([user('1', text), reply('2', 'Hello world')], text, 'Hello world')).toEqual({ ok: true, messages: 1, reply: 'Hello world' })
    expect(restartTurn([user('1', text)], text, 'Hello world').ok).toBe(false)
    expect(restartTurn([user('1', text), reply('2', 'Hello world'), user('3', text), reply('4', 'Hello world')], text, 'Hello world'))
      .toEqual({ ok: false, messages: 2, reply: 'Hello world' })
    expect(restartTurn([user('1', 'hello'), reply('2', 'Hello world')], text, 'Hello world').messages).toBe(0)
  })
})

describe('image steps', () => {
  const swatch = readFileSync(resolve('src', 'main', 'agentChat', '__fixtures__', 'images', 'swatch.png'))

  it('run only when named, after ready, each its own verdict step', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('image-'))).toEqual([])
    const keys = parseArgs(['--out', 'x', '--steps', 'image-send,image-result']).keys
    expect(keys).toEqual(['ready', 'image-send', 'image-result'])
    expect(stepPhases(keys).map((phase) => phase.name)).toEqual(['app ready', 'image-send', 'image-result'])
    expect(() => parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'image-send'])).toThrow('image-send drive the claude fake.')
  })

  it('names swatch.png by mime, size and the first 12 hex digits of its sha256, as the fake echoes it', () => {
    expect(sha12(swatch)).toBe('6f7ffeeb8892')
    expect(sha12(Buffer.from('abc'))).toBe('ba7816bf8f01')
    expect(imageEchoLine('image/png', swatch)).toBe('received image image/png 132 6f7ffeeb8892')
  })

  it('reads a transcript file\'s last user message line and searches the whole file, CRLF included', () => {
    const needle = swatch.toString('base64').slice(0, 32)
    const ref = { id: 'img-1', mime: 'image/png', width: 64, height: 64, bytes: 132 }
    const lines = [
      { id: 'u1', kind: 'user_message', text: 'look' },
      { id: 'a1', kind: 'assistant_text', text: 'received image' },
      { id: 'u1', kind: 'user_message', text: 'look', images: [ref] }
    ].map((item) => JSON.stringify(item))
    expect(transcriptImageRefs(`${lines.join('\r\n')}\r\n`, 'look', needle)).toEqual({ found: true, images: [ref], needleFound: false })
    expect(transcriptImageRefs(`${lines[0]}\n`, 'look', needle)).toEqual({ found: true, images: [], needleFound: false })
    expect(transcriptImageRefs(`${lines.join('\n')}\n${JSON.stringify({ id: 't1', kind: 'tool_call', output: needle })}\n`, 'look', needle).needleFound).toBe(true)
    expect(transcriptImageRefs('', 'look', needle)).toEqual({ found: false, images: [], needleFound: false })
  })

  it('accepts exactly one comment with exactly one attachment of the expected sha256', () => {
    const attachment = (sha256) => ({ id: 'at-1', sha256, mime: 'image/png', bytes: 132, width: 64, height: 64, label: 'Chat image', purpose: 'evidence' })
    const comment = (attachments) => ({ id: 'c-1', epicId: 'e', ticketId: null, body: 'Evidence', author: { role: 'desktop', label: 'x' }, createdAt: 't', attachments })
    expect(evidenceComment([comment([attachment('aa')])], 'aa')).toEqual({
      ok: true, comments: [{ id: 'c-1', ticketId: null, body: 'Evidence', attachments: [{ id: 'at-1', sha256: 'aa', mime: 'image/png', bytes: 132, purpose: 'evidence' }] }]
    })
    expect(evidenceComment([comment([attachment('bb')])], 'aa').ok).toBe(false)
    expect(evidenceComment([comment([attachment('aa'), attachment('aa')])], 'aa').ok).toBe(false)
    expect(evidenceComment([comment([attachment('aa')]), comment([attachment('aa')])], 'aa').ok).toBe(false)
    expect(evidenceComment([{ ...comment([]), attachments: undefined }], 'aa').ok).toBe(false)
    expect(evidenceComment([], 'aa').ok).toBe(false)
  })

  it('collects console and log text and finds image refusals', () => {
    const refusal = 'Refused to load the image \'dm-chat-image://k/c/i\' because it violates the following Content Security Policy directive: "img-src \'self\'".'
    expect(consoleText({ method: 'Log.entryAdded', params: { entry: { source: 'security', level: 'error', text: refusal } } })).toBe(refusal)
    expect(consoleText({ method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: 'a' }, { type: 'number', value: 2 }, { type: 'object', description: 'Object' }] } }))
      .toBe('a 2 Object')
    expect(consoleText({ method: 'Page.loadEventFired', params: {} })).toBeNull()
    const blocked = 'Loading the image \'dm-chat-image://k/c/i\' violates the following Content Security Policy directive: "img-src \'self\' data: dm-attachment:". The action has been blocked.'
    expect(refusedImages(['fine', refusal, blocked, 'Loading the image editor'])).toEqual([refusal, blocked])
  })
})

describe('coord steps', () => {
  const coord = ['coord-tabs', 'coord-mail', 'coord-wake', 'coord-close']

  it('run only when named, after ready, each its own verdict step, with the omp fake', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('coord-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--agent', 'omp']).keys.filter((key) => key.startsWith('coord-'))).toEqual([])
    const parsed = parseArgs(['--out', 'x', '--steps', coord.join(',')])
    expect(parsed).toMatchObject({ agent: 'omp', keys: ['ready', ...coord] })
    expect(stepPhases(parsed.keys).map((phase) => phase.name)).toEqual(['app ready', ...coord])
    expect(parseArgs(['--out', 'x', '--agent', 'omp', '--steps', 'coord-tabs,coord-mail'])).toMatchObject({ agent: 'omp', keys: ['ready', 'coord-tabs', 'coord-mail'] })
    expect(() => parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'coord-tabs'])).toThrow('coord-tabs drive the omp fake: leave out --agent claude.')
    expect(() => parseArgs(['--out', 'x', '--steps', 'coord-tabs,stream'])).toThrow('stream drive the claude fake.')
  })

  it('find a chat\'s launches by the chat id its OMP session folder names, telling GUI from terminal (PTY) ones', () => {
    const entry = (mode, pid, argv) => JSON.stringify({ mode, persona: 'omp', pid, at: pid, argv })
    const dir = (chatId) => `C:\\u\\agents\\omp\\${chatId}\\sessions`
    const log = [
      entry('omp', 1, ['--mode', 'rpc-ui', '--session-dir', dir('chat_lex')]),
      entry('version', 2, ['--version']),
      entry('omp', 3, ['--mode', 'rpc-ui', '--session-dir', dir('chat_magos')]),
      entry('tui', 4, ['--session-dir', dir('chat_lex'), '--resume', 's']),
      entry('omp', 5, ['--mode', 'rpc-ui', '--session-dir', dir('chat_lex'), '--resume', 's'])
    ].join('\n')
    expect(coordLaunches(log, 'chat_lex')).toEqual([
      { mode: 'omp', surface: 'gui', pid: 1, at: 1 }, { mode: 'tui', surface: 'terminal', pid: 4, at: 4 }, { mode: 'omp', surface: 'gui', pid: 5, at: 5 }
    ])
    expect(coordLaunches(log, 'chat_magos').map((launch) => launch.pid)).toEqual([3])
    expect(coordLaunches(log, 'chat_none')).toEqual([])
  })

  it('expect the body the fake mails a role with', () => {
    expect(coordMailBody('orchestrator')).toBe('Fake coordination mail for the orchestrator.')
    expect(coordMailBody('planner')).toBe('Fake coordination mail for the planner.')
  })
})

describe('model steps', () => {
  const model = ['model-pick', 'model-busy', 'model-restart']

  it('run only when named, after ready, with the omp fake; model-restart runs as its quit, launch and resumed phases', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('model-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--agent', 'omp']).keys.filter((key) => key.startsWith('model-'))).toEqual([])
    const parsed = parseArgs(['--out', 'x', '--steps', model.join(',')])
    expect(parsed).toMatchObject({ agent: 'omp', keys: ['ready', ...model] })
    expect(stepPhases(parsed.keys).map((phase) => phase.name)).toEqual([
      'app ready', 'model-pick', 'model-busy', 'model-restart quit', 'model-restart launch', 'model-restart resumed'
    ])
    expect(() => parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'model-pick'])).toThrow('model-pick drive the omp fake: leave out --agent claude.')
    expect(() => parseArgs(['--out', 'x', '--steps', 'model-pick,stream'])).toThrow('stream drive the claude fake.')
  })

  it('read the controls one fake run logged since a time, in order', () => {
    const log = [
      { pid: 7, at: 10, type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5', busy: false },
      { pid: 8, at: 20, type: 'set_model', provider: 'openai-codex', modelId: 'gpt-6.1-sol', busy: false },
      { pid: 7, at: 30, type: 'set_model', provider: 'openai-codex', modelId: 'gpt-6.1-sol', busy: true },
      { pid: 7, at: 31, type: 'set_thinking_level', level: 'medium', busy: true }
    ].map((entry) => JSON.stringify(entry)).join('\r\n')
    expect(fakeControls(log, 7).map((entry) => entry.at)).toEqual([10, 30, 31])
    expect(fakeControls(`${log}\n`, 7, 30).map((entry) => entry.type)).toEqual(['set_model', 'set_thinking_level'])
    expect(fakeControls('', 7)).toEqual([])
  })

  it('expect one switch as set_model then set_thinking_level', () => {
    expect(switchControls('openai-codex/gpt-6.1-sol', 'medium')).toEqual([
      { type: 'set_model', provider: 'openai-codex', modelId: 'gpt-6.1-sol' }, { type: 'set_thinking_level', level: 'medium' }
    ])
  })

  it('read a launch\'s --model and --thinking', () => {
    expect(launchModelFlags(['--mode', 'rpc-ui', '--model', 'anthropic/claude-sonnet-5-5', '--thinking', 'high'])).toEqual({ model: 'anthropic/claude-sonnet-5-5', thinking: 'high' })
    expect(launchModelFlags(['--mode', 'rpc-ui'])).toEqual({ model: null, thinking: null })
    expect(launchModelFlags(['--model'])).toEqual({ model: null, thinking: null })
  })
})

describe('siteFile', () => {
  it('names the folder\'s site file by the app\'s own folderStoreId and holds a version 1 list of the origins', () => {
    const folder = 'C:\\Users\\Me\\AppData\\Local\\Temp\\dm-e2e-agent-chat-x\\e2e-repo'
    const file = siteFile('C:\\run\\user-data', folder, ['http://127.0.0.1:4100'], 'win32')
    expect(file.path).toBe(join('C:\\run\\user-data', 'browser', 'sites', `${folderStoreId(folder, 'win32')}.json`))
    expect(JSON.parse(file.text)).toEqual({ version: 1, origins: ['http://127.0.0.1:4100'] })
    expect(siteFile('C:\\run\\user-data', folder.toUpperCase(), [], 'win32').path).toBe(file.path)
    expect(siteFile('/run/user-data', '/tmp/E2E-repo', [], 'linux').path).toBe(join('/run/user-data', 'browser', 'sites', `${folderStoreId('/tmp/E2E-repo', 'linux')}.json`))
    expect(siteFile('/run/user-data', '/tmp/e2e-repo', [], 'linux').path).not.toBe(siteFile('/run/user-data', '/tmp/E2E-repo', [], 'linux').path)
  })
})

describe('browser-guard proofs', () => {
  it('names only the DevTools targets that appeared after a click, by type and URL', () => {
    const app = { id: 'APP', type: 'page', url: 'file:///C:/repo/out/renderer/index.html' }
    const view = { id: 'V1', type: 'page', url: 'http://127.0.0.1:4100/' }
    expect(newTargets([app, view], [app, { ...view, url: 'chrome-error://chromewebdata/' }])).toEqual([])
    expect(newTargets([app, view], [app, view, { id: 'P1', type: 'page', url: 'http://127.0.0.1:4101/' }])).toEqual(['page http://127.0.0.1:4101/'])
  })

  it('counts the log lines holding a refusal, so a click waits for a new one rather than an earlier one', () => {
    const log = '21:08:45.459 > browser popup blocked http://127.0.0.1:4101\r\nother\n21:09:01.000 > browser popup blocked http://127.0.0.1:4101\n(node:1) electron: Failed to load URL: http://127.0.0.1:4100/to-file with error: ERR_UNSAFE_REDIRECT'
    expect(countLines(log, 'browser popup blocked http://127.0.0.1:4101')).toBe(2)
    expect(countLines(log, 'http://127.0.0.1:4100/to-file with error: ERR_UNSAFE_REDIRECT')).toBe(1)
    expect(countLines(log, 'browser download cancelled')).toBe(0)
  })
})

describe('viewTarget', () => {
  const app = { id: 'APP', type: 'page', url: 'file:///C:/repo/out/renderer/index.html' }
  const view = { id: 'V1', type: 'page', url: 'http://127.0.0.1:4100/' }
  const other = { id: 'V2', type: 'page', url: 'http://127.0.0.1:4101/' }
  const worker = { id: 'W1', type: 'service_worker', url: 'http://127.0.0.1:4100/' }

  it('finds a browser view by its exact URL or its id, never the app page or a non-page target', () => {
    expect(viewTarget([app, worker, view, other], { url: 'http://127.0.0.1:4100/' })).toBe(view)
    expect(viewTarget([app, view, other], { id: 'V2' })).toBe(other)
    expect(viewTarget([app, view], { url: 'http://127.0.0.1:4100' })).toBeNull()
    expect(viewTarget([app], { id: 'APP' })).toBeNull()
    expect(viewTarget([], { url: 'http://127.0.0.1:4100/' })).toBeNull()
  })

  it('refuses two views showing the URL: the harness could not tell which one it drives', () => {
    expect(() => viewTarget([view, { ...view, id: 'V3' }], { url: view.url })).toThrow('2 browser views show http://127.0.0.1:4100/: V1, V3.')
  })
})

describe('addedView', () => {
  const app = { id: 'APP', type: 'page', url: 'file:///C:/repo/out/renderer/index.html' }
  const old = { id: 'V1', type: 'page', url: 'http://127.0.0.1:4101/' }

  it('finds the one browser view a new chat added, whatever it shows, never the app page or a non-page target', () => {
    const fresh = { id: 'V2', type: 'page', url: 'about:blank' }
    expect(addedView([app, old], [app, old])).toBeNull()
    expect(addedView([app, old], [app, { ...old, url: 'http://127.0.0.1:4100/' }, fresh])).toBe(fresh)
    expect(addedView([old], [app, old, { id: 'W1', type: 'service_worker', url: 'http://127.0.0.1:4100/' }])).toBeNull()
  })

  it('refuses two added views: the harness could not tell which one the chat drives', () => {
    expect(() => addedView([app], [app, old, { ...old, id: 'V3' }])).toThrow('2 browser views appeared: V1 http://127.0.0.1:4101/, V3 http://127.0.0.1:4101/.')
  })
})

describe('loopEnd', () => {
  const call = (op, reply) => ({ op, args: {}, status: reply.ok ? 'completed' : 'failed', reply })
  const navigate = call('browser_navigate', { ok: true, data: {} })
  const read = call('browser_read', { ok: true, data: { content: 'Ready' } })
  const refused = (code) => call('browser_read', { ok: false, error: { code, message: 'm' } })

  it('answers the reads that succeeded and the code the last read was refused with', () => {
    expect(loopEnd([navigate, read, read, refused('stopped')])).toEqual({ reads: 2, code: 'stopped' })
    expect(loopEnd([navigate, read, refused('paused_by_person')])).toEqual({ reads: 1, code: 'paused_by_person' })
  })

  it('refuses a loop that never read, never ended on a refusal, or failed before its last read', () => {
    expect(() => loopEnd([navigate, refused('stopped')])).toThrow('not a navigate, reads and one refused read.')
    expect(() => loopEnd([navigate, read, read])).toThrow('[["browser_navigate",true,null],["browser_read",true,null],["browser_read",true,null]]')
    expect(() => loopEnd([navigate, refused('stopped'), read, refused('stopped')])).toThrow('not a navigate, reads and one refused read.')
    expect(() => loopEnd([call('browser_navigate', { ok: false, error: { code: 'origin_blocked' } }), read, refused('stopped')])).toThrow('["browser_navigate",false,"origin_blocked"]')
    expect(() => loopEnd([])).toThrow('The loop\'s calls were [], not a navigate, reads and one refused read.')
  })
})

describe('assertStatus', () => {
  it('checks the owner and, when named, the agent tab URL of a browser_status reply', () => {
    const data = { enabled: true, owner: 'agent', tab: { url: 'http://127.0.0.1:4100/' }, pendingOrigin: null }
    expect(() => assertStatus(data, { owner: 'agent', url: 'http://127.0.0.1:4100/' })).not.toThrow()
    expect(() => assertStatus({ ...data, owner: 'none', tab: null }, { owner: 'none' })).not.toThrow()
    expect(() => assertStatus(data, { owner: 'stopped' })).toThrow('browser_status shows owner agent, not stopped.')
    expect(() => assertStatus(data, { owner: 'agent', url: 'http://127.0.0.1:4101/' })).toThrow('browser_status shows the agent tab at http://127.0.0.1:4100/, not http://127.0.0.1:4101/.')
  })
})

describe('browserToolCalls', () => {
  const bash = (command, resultSummary, status = 'completed') => ({ name: 'Bash', input: { command }, status, resultSummary })

  it('parses the fake\'s dm call browser_* Bash calls in order, with the CLI reply, skipping any other call', () => {
    const tools = [
      { name: 'Read', input: { file_path: 'a' }, status: 'completed', resultSummary: 'x' },
      bash('dm call browser_navigate {"url":"http://127.0.0.1:4100/","as":"Acolyte:DM-442"}', '{"ok":true,"data":{"tab":{"url":"http://127.0.0.1:4100/"}}}'),
      bash('npm test', 'passed'),
      bash('dm call browser_screenshot {"label":"hidden"}', '{"ok":false,"error":{"code":"view_hidden","message":"m"}}', 'failed'),
      bash('dm call browser_read {"mode":"text"}', 'not json')
    ]
    expect(browserToolCalls(tools)).toEqual([
      { op: 'browser_navigate', args: { url: 'http://127.0.0.1:4100/', as: 'Acolyte:DM-442' }, status: 'completed', reply: { ok: true, data: { tab: { url: 'http://127.0.0.1:4100/' } } } },
      { op: 'browser_screenshot', args: { label: 'hidden' }, status: 'failed', reply: { ok: false, error: { code: 'view_hidden', message: 'm' } } },
      { op: 'browser_read', args: { mode: 'text' }, status: 'completed', reply: null }
    ])
  })
})

describe('desktop steps (DM-1168)', () => {
  const desktop = ['desktop-enable', 'desktop-drive', 'desktop-injected-esc', 'desktop-lock', 'desktop-stop', 'desktop-failclosed', 'desktop-overlay-lost',
    'desktop-single-owner', 'desktop-untrack', 'desktop-quit', 'desktop-restart-off', 'desktop-crash']

  it('run only when named, after ready, each its own verdict step under its own deadline, with the omp fake', () => {
    expect(parseArgs(['--out', 'x']).keys.filter((key) => key.startsWith('desktop-'))).toEqual([])
    expect(parseArgs(['--out', 'x', '--agent', 'omp']).keys.filter((key) => key.startsWith('desktop-'))).toEqual([])
    const parsed = parseArgs(['--out', 'x', '--steps', desktop.join(',')])
    expect(parsed).toMatchObject({ agent: 'omp', keys: ['ready', ...desktop] })
    const phases = stepPhases(parsed.keys)
    expect(phases.map((phase) => phase.name)).toEqual(['app ready', ...desktop])
    expect(phases.slice(1).every((phase) => Number.isInteger(phase.deadlineMs))).toBe(true)
    expect(() => parseArgs(['--out', 'x', '--agent', 'claude', '--steps', 'desktop-enable'])).toThrow('desktop-enable drive the omp fake: leave out --agent claude.')
  })

  it('give the app and its children an isolated TEMP, whatever case the inherited key has, and only for a desktop step', () => {
    const root = 'C:\\e2e-root'
    const env = sessionEnv({ Temp: 'C:\\Users\\someone\\AppData\\Local\\Temp', tmp: 'C:\\t' }, root, ['ready', 'desktop-enable'])
    expect(Object.keys(env).filter((key) => /^(?:temp|tmp)$/i.test(key)).sort()).toEqual(['TEMP', 'TMP'])
    expect(env).toMatchObject({ TEMP: join(root, 'tmp'), TMP: join(root, 'tmp') })
    expect(sessionEnv({ TEMP: 'C:\\t' }, root, ['ready', 'new-chat']).TEMP).toBe('C:\\t')
  })
})

describe('desktop steps: window list, pushed records and the --config overlay', () => {
  it('find the overlay windows topmost above the fixture with display affinity none, and say what is wrong otherwise', () => {
    const overlay = (z, extra = {}) => ({ z, hwnd: 100 + z, pid: 7, title: 'Dark Mechanicus desktop control', x: 0, y: 0, width: 1920, height: 1080, topmost: true, transparent: true, noActivate: true, displayAffinity: '0x0', ...extra })
    const fixture = (z) => ({ z, hwnd: 900, pid: 9, title: 'DM e2e desktop fixture 1', topmost: true, displayAffinity: '0x0' })
    const appWindow = { z: 5, hwnd: 500, pid: 7, title: 'Dark Mechanicus', topmost: false, displayAffinity: '0x0' }
    const pids = { appPid: 7, fixturePid: 9 }
    expect(overlayRows({ windows: [overlay(0), appWindow, fixture(1)] }, 7).map((row) => row.hwnd)).toEqual([100])
    expect(appWindowRow({ windows: [overlay(0), fixture(1), appWindow] }, 7)).toBe(appWindow)
    expect(appWindowRow({ windows: [overlay(0), fixture(1)] }, 7)).toBeNull()
    expect(overlayAbove({ windows: [overlay(0), fixture(1), appWindow] }, pids)).toMatchObject({ ok: true, unprotected: true, above: true, fixtureZ: [1] })
    expect(overlayAbove({ windows: [fixture(0), overlay(1)] }, pids)).toMatchObject({ ok: false, above: false })
    expect(overlayAbove({ windows: [overlay(0, { displayAffinity: '0x11' }), fixture(1)] }, pids)).toMatchObject({ ok: false, unprotected: false })
    expect(overlayAbove({ windows: [overlay(0, { topmost: false }), fixture(1)] }, pids)).toMatchObject({ ok: false, unprotected: false })
    expect(overlayAbove({ windows: [fixture(0)] }, pids)).toMatchObject({ ok: false, overlays: [] })
    expect(overlayAbove({ windows: [overlay(0)] }, pids)).toMatchObject({ ok: false, fixtureZ: [] })
  })

  it('read the pushed records from the page console and find a chat\'s end at or after a time', () => {
    const line = (record) => `[e2e-desktop] ${JSON.stringify(record)}`
    const records = desktopRecords([
      'another console line',
      line({ type: 'desktop_control', chatId: 'chat_a', phase: 'active', at: 10 }),
      line({ type: 'desktop_control', chatId: 'chat_a', phase: 'off', reason: 'stop', overlayClosedMs: 2, treeExitedMs: 9, at: 20 }),
      line({ type: 'desktop_control_elsewhere', held: false, at: 21 }),
      line({ type: 'desktop_control', chatId: 'chat_b', phase: 'off', reason: 'quit', at: 30 })
    ])
    expect(records).toHaveLength(4)
    expect(desktopEnd(records, 'chat_a', 15)).toMatchObject({ reason: 'stop', overlayClosedMs: 2, treeExitedMs: 9 })
    expect(desktopEnd(records, 'chat_a', 21)).toBeNull()
    expect(desktopEnd(records, 'chat_b', 0)).toMatchObject({ reason: 'quit' })
  })

  it('read an OMP --config overlay\'s computer use as the fake persona does', () => {
    expect(computerEnabled('extensions: []\r\ncomputer:\r\n  enabled: true\r\n  display: all\r\n')).toBe(true)
    expect(computerEnabled('computer:\n  display: all\n\n  enabled: true\nother: 1\n')).toBe(true)
    expect(computerEnabled('computer:\n  enabled: false\n')).toBe(false)
    expect(computerEnabled('computer:\nenabled: true\n')).toBe(false)
    expect(computerEnabled('extensions: []\n')).toBe(false)
  })

  it('find the fake persona\'s screenshots in a folder, only those written at or after a time', () => {
    const dir = temp()
    for (const name of ['omp-computer-1.png', 'omp-computer-2.png', 'other.png', 'omp-computer-3.txt']) writeFileSync(join(dir, name), 'x')
    utimesSync(join(dir, 'omp-computer-1.png'), 1000, 1000)
    expect(fakeShotsIn(dir).map((path) => path.slice(dir.length + 1)).sort()).toEqual(['omp-computer-1.png', 'omp-computer-2.png'])
    expect(fakeShotsIn(dir, 2_000_000).map((path) => path.slice(dir.length + 1))).toEqual(['omp-computer-2.png'])
    expect(fakeShotsIn(join(dir, 'missing'))).toEqual([])
  })
})

describe('desktop steps: processes and kill timings', () => {
  it('find the controlling tree under main\'s job supervisor, and main\'s hook helpers and probes', () => {
    const processes = [
      { pid: 11, ppid: 1, kind: 'mutex-probe' }, { pid: 12, ppid: 1, kind: 'esc-hook' }, { pid: 13, ppid: 1, kind: 'agent-job' },
      { pid: 14, ppid: 13, kind: 'other' }, { pid: 15, ppid: 14, kind: 'other' }, { pid: 16, ppid: 15, kind: 'other' }, { pid: 17, ppid: 1, kind: 'desktop-helper' },
      { pid: 20, ppid: 1, kind: 'agent-job' }, { pid: 21, ppid: 20, kind: 'other' }
    ]
    expect(ownerProcesses(processes, { appPid: 1, fakePid: 15 })).toEqual({ supervisor: 13, tree: [13, 14, 15, 16], hooks: [12], probes: [11], helpers: [17] })
    expect(() => ownerProcesses(processes, { appPid: 1, fakePid: 99 })).toThrow('runs under no job supervisor of the app 1')
    expect(() => ownerProcesses([{ pid: 5, ppid: 6, kind: 'other' }, { pid: 6, ppid: 5, kind: 'other' }], { appPid: 1, fakePid: 5 })).toThrow('no job supervisor')
  })

  it('time the kill from its trigger on the watch\'s clock and from main\'s decision, and name each missed bound', () => {
    const end = { overlayClosedMs: 3.2, treeExitedMs: 9.4 }
    const watch = { windows: { 100: 8.4 }, exits: { 13: 12.1, 14: 11, 15: 13, 16: 16.6 }, actionMs: 0.4 }
    const timings = killTimings(end, watch, { overlays: [100], tree: [13, 14, 15, 16], triggerAtMs: 0 })
    expect(timings).toEqual({
      triggerAtMs: 0, overlayGoneMs: 8.4, treeEndedMs: 16.6, decidedMs: 5.2, treeAfterDecisionMs: 11.4,
      main: { overlayClosedMs: 3.2, treeExitedMs: 9.4 }, overlayGoneAtMs: 8.4, treeEndedAtMs: 16.6
    })
    expect(killTimings(end, watch, { overlays: [100], tree: [13], triggerAtMs: -20 })).toMatchObject({ triggerAtMs: -20, overlayGoneMs: 28.4, decidedMs: 25.2 })
    expect(killBoundMisses(timings, { fromTrigger: { overlayMs: 10, treeMs: 150 } })).toEqual([])
    const slow = { overlayGoneMs: 10.1, treeEndedMs: 151, treeAfterDecisionMs: 150.5, main: { overlayClosedMs: 10.1, treeExitedMs: 150 } }
    expect(killBoundMisses(slow)).toEqual([
      'the overlay closed (main) after the kill decision: 10.1 ms (bound 10 ms)', 'the tree ended (its pids) after the kill decision: 150.5 ms (bound 150 ms)'
    ])
    expect(killBoundMisses(slow, { fromTrigger: { overlayMs: 10, treeMs: 150 } }).slice(2)).toEqual([
      'the overlay was gone (its windows) after the trigger: 10.1 ms (bound 10 ms)', 'the tree ended (its pids) after the trigger: 151 ms (bound 150 ms)'
    ])
    expect(DESKTOP_BOUNDS).toEqual({ overlayMs: 10, treeMs: 150, overlayTickMs: 500, crashMs: 1000 })
    expect(() => killTimings({}, watch, { overlays: [100], tree: [13], triggerAtMs: 0 })).toThrow('carries no kill timings')
    expect(() => killTimings(end, { ...watch, exits: { 13: null } }, { overlays: [100], tree: [13], triggerAtMs: 0 })).toThrow('did not see every overlay window destroyed')
    expect(() => killTimings(end, watch, { overlays: [], tree: [13], triggerAtMs: 0 })).toThrow('did not see every overlay window destroyed')
  })
})

describe('the Antigravity desktop step (DM-1249)', () => {
  const timings = (closedMs, goneMs) => ({ overlayGoneMs: goneMs, treeEndedMs: 40, treeAfterDecisionMs: 38, main: { overlayClosedMs: closedMs, treeExitedMs: 60 } })

  it('takes a launch as ended when the process now behind its pid started after it', () => {
    const launches = [{ pid: 1, at: 100 }, { pid: 2, at: 200 }, { pid: 3, at: 300 }]
    expect(splitReusedPids(launches, new Map([[1, 250], [3, 290]]))).toEqual({ running: [launches[2]], reused: [launches[0]] })
    // A leftover that still runs started before its own log entry: it stays in the count.
    expect(splitReusedPids(launches, new Map([[1, 90], [3, 290]])).running).toEqual([launches[0], launches[2]])
  })

  it('never drops a process that runs but cannot be watched; one that ended meanwhile is left out', async () => {
    const watch = async (pid) => { if (pid !== 1) throw new Error('Access is denied'); return { startedMs: 90 } }
    await expect(startTimes([1, 2], watch, () => true)).rejects.toThrow('Process 2 still runs and could not be watched: Access is denied')
    let asked = 0
    expect(await startTimes([1, 2, 3], watch, (pid) => pid === 1 || (pid === 2 && asked++ === 0))).toEqual(new Map([[1, 90]]))
  })

  it('judges the 10 ms overlay bound unless told not to, only for this step, and says so in the verdict', () => {
    expect(parseArgs(['--out', 'x', '--steps', 'antigravity-desktop-border']).judgeOverlay).toBe(true)
    expect(parseArgs(['--out', 'x', '--steps', 'antigravity-desktop-border', '--overlay-bound-not-judged']).judgeOverlay).toBe(false)
    expect(() => parseArgs(['--out', 'x', '--steps', 'desktop-stop', '--overlay-bound-not-judged'])).toThrow('only for antigravity-desktop-border')
    expect(overlayBound(timings(9.9, 10), true)).toEqual({ boundMs: 10, closedMs: 9.9, goneMs: 10, met: true, judged: true })
    expect(overlayBound(timings(9.9, 12.5), false)).toEqual({
      boundMs: 10, closedMs: 9.9, goneMs: 12.5, met: false, judged: false,
      note: 'The 10 ms overlay bound was not judged on this machine; the overlay had to be gone within 150 ms.'
    })
  })

  it('still fails an overlay or a desktop helper that outlasts the tree\'s bound', () => {
    const bounds = { ...DESKTOP_BOUNDS, overlayMs: DESKTOP_BOUNDS.treeMs }
    expect(killBoundMisses(timings(14, 99), { bounds, fromTrigger: bounds, helperMs: 30 })).toEqual([])
    expect(killBoundMisses(timings(14, 151), { bounds, fromTrigger: bounds, helperMs: 151 })).toEqual([
      'the desktop helper ended after the trigger: 151 ms (bound 150 ms)', 'the overlay was gone (its windows) after the trigger: 151 ms (bound 150 ms)'
    ])
    expect(helperEndedMs({ exits: { 7: 52.04 } }, [7], 20)).toBe(32)
    expect(helperEndedMs({ exits: {} }, [], 20)).toBeNull()
    expect(() => helperEndedMs({ exits: { 7: null } }, [7], 20)).toThrow('did not see the desktop helper exit')
  })
})

describe('desktop steps: the click\'s mapping onto the kill watch\'s clock', () => {
  it('fail a click whose mapped arrival in the page falls before the SendInput call or after main\'s kill decision', () => {
    const end = { overlayClosedMs: 3.2, treeExitedMs: 9.4 }
    const watch = { windows: { 100: 8.4 }, exits: { 13: 16.6 }, actionMs: 0.4 }
    const timed = (triggerAtMs) => killTimings(end, watch, { overlays: [100], tree: [13], triggerAtMs })
    expect(clickMappingMisses(timed(1.5))).toEqual([])
    expect(clickMappingMisses(timed(5.2))).toEqual([])
    // A late mapping (the arrival after the decision at 5.2) shrinks both figures from the trigger and still meets the bounds.
    const late = timed(7)
    expect(killBoundMisses(late, { fromTrigger: { overlayMs: 10, treeMs: 150 } })).toEqual([])
    expect(clickMappingMisses(late)).toEqual(['the click reached the page 1.8 ms after main\'s kill decision (overlay gone 1.4 ms after it, main closed it in 3.2 ms)'])
    expect(clickMappingMisses(timed(-0.5))).toEqual(['the click reached the page 0.5 ms before the SendInput call'])
  })

  it('measure a clock\'s offset from its shortest round trip, with half that trip as its uncertainty', () => {
    const samples = [{ sentAt: 100, remoteAt: 160, receivedAt: 110 }, { sentAt: 200, remoteAt: 251.5, receivedAt: 201 }, { sentAt: 300, remoteAt: 400, receivedAt: 330 }]
    expect(clockOffset(samples)).toEqual({ offsetMs: 51, uncertaintyMs: 0.5 })
    expect(() => clockOffset([])).toThrow('No clock samples')
    expect(() => clockOffset([{ sentAt: 5, remoteAt: 5, receivedAt: 4 }])).toThrow('went back in time')
    expect(CLOCK_UNCERTAINTY_MS).toBe(2)
  })
})

describe('desktop steps: the kill watch\'s arming and the crash', () => {
  it('read the kill watch\'s armed line, place epoch times on its clock, and fail on what was gone at its first poll', () => {
    const armed = { armed: true, startedAt: 1796477846178.25, clickPoint: null }
    expect(armedOrThrow(armed)).toBe(armed)
    expect(onWatchClock(armed, 1796477846190.31)).toBe(12.1)
    expect(() => armedOrThrow({ armed: false, gone: { hwnds: [100], pids: [] } })).toThrow('already gone at its first poll {"hwnds":[100],"pids":[]}')
    expect(() => armedOrThrow(null)).toThrow('was not armed')
  })

  it('time each overlay window and process after DM main\'s exit and name what outlived the crash bound', () => {
    const watch = { windows: { 100: 41 }, exits: { 1: 40, 13: 45.5, 12: 1100, 15: null } }
    const timings = crashTimings(watch, { appPid: 1, overlays: [100], pids: [13, 12, 15], killAtMs: 2.5 })
    expect(timings).toEqual({ killAtMs: 2.5, mainExitedAtMs: 40, mainExitedAfterKillMs: 37.5, windows: { 100: 1 }, processes: { 13: 5.5, 12: 1060, 15: null } })
    expect(crashMisses(timings)).toEqual([
      'process 12 was gone only 1060 ms after DM main exited (bound 1000 ms)', 'process 15 was never seen gone after DM main exited (bound 1000 ms)'
    ])
    expect(() => crashTimings({ windows: {}, exits: { 1: null } }, { appPid: 1, overlays: [], pids: [], killAtMs: 0 })).toThrow('was not seen to exit')
  })

  it('end only the crash step\'s own processes the watch never saw exit that still run', () => {
    const alive = (pid) => pid !== 16
    expect(crashSurvivors([13, 15, 16], { exits: { 13: 4.2, 15: null } }, alive)).toEqual([15])
    expect(crashSurvivors([13, 16], null, alive)).toEqual([13])
  })
})

describe('desktop steps: fixture, refusals and the helper\'s process ops', () => {
  it('read the fixture\'s drive, its keys after a time, its activation point, and every call not refused with desktop_control_active', () => {
    const keys = [{ key: 'h', trusted: true, at: 10 }, { key: 'Escape', trusted: true, at: 20 }]
    expect(fixtureDriven({ clicks: 1, text: 'hello', keys })).toMatchObject({ ok: true, escape: { key: 'Escape', at: 20 } })
    expect(fixtureDriven({ clicks: 1, text: 'hello', keys: [{ key: 'Escape', trusted: false, at: 20 }] }).ok).toBe(false)
    expect(fixtureDriven({ clicks: 0, text: 'hello', keys }).ok).toBe(false)
    expect(keysAfter({ keys }, 10)).toEqual([keys[1]])
    expect(keysAfter(null, 0)).toEqual([])
    expect(fixtureActivationPoint({ bounds: { contentPhysical: { x: 580, y: 46, width: 840, height: 471 }, scaleFactor: 1.5 } })).toEqual({ x: 598, y: 64 })
    const refused = { ok: false, error: { code: 'desktop_control_active', message: 'm' } }
    expect(unrefused({ a: refused, b: { ok: false, error: { code: 'invalid_input' } }, c: { ok: true, data: null }, d: { thrown: 'x' } }).map((entry) => entry.name)).toEqual(['b', 'c', 'd'])
  })

  it.runIf(process.platform === 'win32')('the UI Automation helper lists a process tree with no command line, refuses to arm on a gone pid and times a kill on one clock', async () => {
    const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve('scripts', 'e2e-native-dialog.ps1')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const lines = []
    const waiting = []
    helper.stdout.setEncoding('utf8').on('data', (chunk) => {
      lines.push(...chunk.split(/\r?\n/).filter(Boolean))
      while (lines.length > 0 && waiting.length > 0) waiting.shift()(JSON.parse(lines.shift()))
    })
    const next = () => (lines.length > 0 ? Promise.resolve(JSON.parse(lines.shift())) : new Promise((resolveLine) => waiting.push(resolveLine)))
    const ask = (request) => { const answer = next(); helper.stdin.write(`${JSON.stringify(request)}\n`); return answer }
    const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      expect(await next()).toEqual({ ready: true })
      const tree = await ask({ op: 'tree', pid: process.pid })
      expect(tree.processes).toContainEqual(expect.objectContaining({ pid: victim.pid, ppid: process.pid, name: 'node.exe', kind: 'other' }))
      expect(JSON.stringify(tree)).not.toMatch(/setInterval|CommandLine/i)
      const unarmed = ask({ op: 'watchKill', hwnds: [], pids: [victim.pid, 0x7ffffff0], hide: null, kill: null, click: null, timeoutMs: 5000 })
      expect(await unarmed).toEqual({ armed: false, gone: { hwnds: [], pids: [0x7ffffff0] } })
      expect(await next()).toEqual({ ok: true, aborted: true })
      const before = performance.timeOrigin + performance.now()
      const armed = await ask({ op: 'watchKill', hwnds: [], pids: [victim.pid], hide: null, kill: victim.pid, click: null, timeoutMs: 5000 })
      expect(armed).toMatchObject({ armed: true, clickPoint: null })
      expect(armed.startedAt).toBeGreaterThan(before - 1)
      const watch = await next()
      expect(watch).toMatchObject({ ok: true, startedAt: armed.startedAt })
      expect(watch.exits[String(victim.pid)]).toBeGreaterThanOrEqual(0)
      expect(watch.exits[String(victim.pid)]).toBeLessThan(watch.elapsedMs + 0.001)
    } finally {
      victim.kill()
      helper.stdin.end()
    }
  })
})
