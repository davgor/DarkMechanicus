import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_CONTAINMENT_ARGS, CODEX_DISABLED_PLUGIN_IDS } from '../src/main/agentChat/codexContainment'
import { windowsAgentJob } from '../src/main/agentChat/windowsAgentJob'
import {
  LIVE_DISABLED_PLUGIN_IDS,
  allowedCommand,
  assertContainedLaunch,
  capabilitiesCall,
  containmentSummary,
  CodexTap,
  liveTapSource,
  liveTurns,
  isCodexProcess,
  maskLine,
  processTree,
  sentFrames,
  tapEntries,
  tapLaunches
} from './live-codex.mjs'

const HOME = 'C:\\Users\\someone'
const temps = []
afterEach(() => {
  for (const directory of temps.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('maskLine', () => {
  it('masks secret-like keys, the home folder and user in every escaping, e-mails, grants, JWTs and long tokens', () => {
    const frame = JSON.stringify({
      method: 'account/updated', params: { authMode: 'chatgpt', planType: 'pro', email: 'a@b.example' },
      cwd: 'C:\\Users\\someone\\AppData\\Local\\Temp\\repo', other: 'C:/Users/someone/x', note: 'by someone at a@b.example',
      grant: 'dmg_abcdef0123', jwt: 'eyJhbGciOi.eyJzdWIiOi.c2ln', key: 'sk-proj-abcdefghijklmnop', blob: 'A'.repeat(48)
    })
    const masked = maskLine(frame, HOME, 'someone')
    expect(masked).not.toMatch(/someone|a@b\.example|chatgpt|"pro"|abcdef0123|eyJ|sk-proj|AAAAAAAAAAAAAAAAAAAA/)
    expect(JSON.parse(masked)).toMatchObject({
      params: { authMode: '<masked>', planType: '<masked>', email: '<masked>' },
      cwd: '<home>\\AppData\\Local\\Temp\\repo', other: '<home>/x', note: 'by <user> at <email>', grant: 'dmg_<masked>', jwt: '<jwt>', key: '<api-key>', blob: '<masked-long>'
    })
  })

  it('keeps a frame parseable by cutting its long strings, and cuts any other line at the limit', () => {
    const long = JSON.stringify({ method: 'thread/start', params: { developerInstructions: 'x '.repeat(5_000) } })
    const masked = maskLine(long, HOME, 'someone', 400)
    expect(JSON.parse(masked).params.developerInstructions).toMatch(/^x x .*…\[\+\d+ chars\]$/)
    expect(maskLine('y '.repeat(500), HOME, 'someone', 100)).toMatch(/^(?:y ){50}…\[\+900 chars\]$/)
  })
})

/** A ChildProcess stand-in: stdin and stdout streams, a pid, exit codes. */
function fakeChild(pid) {
  const child = new EventEmitter()
  Object.assign(child, { pid, exitCode: null, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough() })
  child.written = []
  child.stdin.on('data', (chunk) => child.written.push(chunk.toString('utf8')))
  return child
}

/** Installs the tap over a fake `child_process` whose spawn returns `child`; returns the log and the IPC traffic. */
function tapped(child) {
  const directory = mkdtempSync(join(tmpdir(), 'live-codex-test-'))
  temps.push(directory)
  const log = join(directory, 'tap.jsonl')
  const childProcess = { spawn: () => child }
  const proc = new EventEmitter()
  proc.sent = []
  proc.send = (message) => proc.sent.push(message)
  const fakeRequire = (name) => (name === 'node:child_process' ? childProcess : require(name))
  new CodexTap(fakeRequire, proc, { log, home: HOME, user: 'someone' }, maskLine)
  return { childProcess, proc, entries: () => tapEntries(readFileSync(log, 'utf8')) }
}

const require = (await import('node:module')).createRequire(import.meta.url)

describe('CodexTap', () => {
  it('logs a direct app-server launch and its frames both ways, masked, and passes them on unchanged', () => {
    const child = fakeChild(41)
    const { childProcess, entries } = tapped(child)
    const spawned = childProcess.spawn('C:\\Program Files\\WindowsApps\\OpenAI.Codex_1\\app\\resources\\codex.exe', ['app-server', ...CODEX_CONTAINMENT_ARGS], {})
    const seen = []
    spawned.stdout.on('data', (chunk) => seen.push(chunk.toString('utf8')))
    spawned.stdin.write('{"id":1,"method":"turn/start","params":{"threadId":"t","input":[{"type":"text","text":"hi"}],"approvalsReviewer":"user"}}\n')
    spawned.stdout.write('{"method":"account/updated","params":{"planType":"pro"}}\n{"id":1,"res')
    spawned.stdout.write('ult":{}}\n')
    expect(seen.join('')).toBe('{"method":"account/updated","params":{"planType":"pro"}}\n{"id":1,"result":{}}\n')
    const logged = entries()
    expect(tapLaunches(logged)).toEqual([{ pid: 41, at: expect.any(Number), command: `app-server ${CODEX_CONTAINMENT_ARGS.join(' ')}` }])
    expect(logged.filter((entry) => entry.dir).map(({ dir, frame }) => [dir, frame])).toEqual([
      ['in', '{"id":1,"method":"turn/start","params":{"threadId":"t","input":[{"type":"text","text":"hi"}],"approvalsReviewer":"user"}}'],
      ['out', '{"method":"account/updated","params":{"planType":"<masked>"}}'],
      ['out', '{"id":1,"result":{}}']
    ])
    expect(liveTurns(logged)).toEqual([{ pid: 41, at: expect.any(String), threadId: 't', text: 'hi', approvalsReviewer: 'user', disabledPluginIds: null }])
  })

  it('finds the app-server inside the Windows job supervisor from its DMJ1 bootstrap', () => {
    const child = fakeChild(42)
    const { childProcess, entries } = tapped(child)
    const job = windowsAgentJob('C:\\x\\codex.exe', ['app-server', ...CODEX_CONTAINMENT_ARGS])
    const spawned = childProcess.spawn(job.file, job.args, {})
    spawned.stdin.write(job.stdin)
    expect(tapLaunches(entries())).toEqual([{ pid: 42, at: expect.any(Number), command: expect.stringContaining('"app-server" "-c" "plugins.computer-use@openai-bundled.enabled=false"') }])
    expect(() => assertContainedLaunch(tapLaunches(entries())[0].command.replaceAll('"', ''))).not.toThrow()
  })

  it('leaves every other spawn alone', () => {
    const child = fakeChild(43)
    const { childProcess, entries } = tapped(child)
    childProcess.spawn('git', ['status'], {})
    childProcess.spawn('C:\\x\\codex.exe', ['login', 'status'], {})
    expect(() => entries()).toThrow()
  })
})

describe('CodexTap in a live rehearsal', () => {
  it('also taps the fake codex: its codex.cmd running codex.js app-server inside the job supervisor', () => {
    const child = fakeChild(46)
    const directory = mkdtempSync(join(tmpdir(), 'live-codex-test-'))
    temps.push(directory)
    const log = join(directory, 'tap.jsonl')
    const childProcess = { spawn: () => child }
    const proc = new EventEmitter()
    const fakeRequire = (name) => (name === 'node:child_process' ? childProcess : require(name))
    new CodexTap(fakeRequire, proc, { log, home: HOME, user: 'someone', rehearse: true }, maskLine)
    const job = windowsAgentJob('C:\\n\\node.exe', ['C:\\r\\rehearsal-bin\\codex.js', 'app-server', ...CODEX_CONTAINMENT_ARGS])
    childProcess.spawn(job.file, job.args, {}).stdin.write(job.stdin)
    expect(tapLaunches(tapEntries(readFileSync(log, 'utf8')))).toEqual([{ pid: 46, at: expect.any(Number), command: expect.stringContaining('"app-server"') }])
  })

  it('never takes the fake for Codex outside a rehearsal', () => {
    const child = fakeChild(47)
    const { childProcess, entries } = tapped(child)
    const job = windowsAgentJob('C:\\n\\node.exe', ['C:\\r\\rehearsal-bin\\codex.js', 'app-server'])
    childProcess.spawn(job.file, job.args, {}).stdin.write(job.stdin)
    expect(() => entries()).toThrow()
  })
})

describe('CodexTap RPC', () => {
  it('answers an RPC from the same app-server and keeps its response from the app', async () => {
    const child = fakeChild(44)
    const { childProcess, proc, entries } = tapped(child)
    const spawned = childProcess.spawn('C:\\x\\codex.exe', ['app-server'], {})
    const seen = []
    spawned.stdout.on('data', (chunk) => seen.push(chunk.toString('utf8')))
    proc.emit('message', { type: 'codex-rpc', seq: 7, method: 'config/read', params: { includeLayers: true } })
    await new Promise((resolveTick) => setImmediate(resolveTick))
    expect(child.written.join('')).toBe('{"id":"dm-live-1","method":"config/read","params":{"includeLayers":true}}\n')
    spawned.stdout.write('{"id":"dm-live-1","result":{"config":{"notify":[]}}}\n{"method":"thread/status/changed","params":{}}\n')
    expect(seen.join('')).toBe('{"method":"thread/status/changed","params":{}}\n')
    expect(proc.sent).toEqual([{ type: 'codex-rpc-result', seq: 7, pid: 44, result: { config: { notify: [] } }, error: null }])
    expect(entries().map((entry) => entry.dir).filter(Boolean)).toEqual(['rpc-in', 'rpc-out', 'out'])
  })

  it('refuses an RPC while no app-server runs', () => {
    const child = fakeChild(45)
    const { childProcess, proc } = tapped(child)
    child.exitCode = 0
    childProcess.spawn('C:\\x\\codex.exe', ['app-server'], {})
    proc.emit('message', { type: 'codex-rpc', seq: 1, method: 'config/read' })
    expect(proc.sent).toEqual([{ type: 'codex-rpc-result', seq: 1, pid: null, result: null, error: { message: 'No live Codex app-server.' } }])
  })
})

describe('capabilitiesCall', () => {
  it('finds the get_capabilities call on its whole input, however long the dm line before it', () => {
    const long = { name: 'shell', status: 'completed', input: { command: `bash -lc "ELECTRON_RUN_AS_NODE=1 '${'C:\\\\long\\\\path'.repeat(60)}' call get_capabilities '{}'"` } }
    const naming = { name: 'shell', status: 'failed', input: { command: 'bash -lc "dm call name_chat \'{}\'"' } }
    expect(capabilitiesCall([naming, long])).toBe(long)
    expect(capabilitiesCall([naming])).toBeNull()
  })
})

describe('liveTapSource', () => {
  it('installs the tap from its own source, so the wrapper needs no import', () => {
    const [line] = liveTapSource({ log: 'C:\\run\\tap.jsonl', home: HOME, user: 'someone' })
    expect(line).toMatch(/^;new \(class CodexTap \{/)
    expect(line).toContain(JSON.stringify({ log: 'C:\\run\\tap.jsonl', home: HOME, user: 'someone', rehearse: false }))
    expect(liveTapSource({ log: 'x', home: HOME, user: 'someone', rehearse: true })[0]).toContain('"rehearse":true')
    expect(line).toContain('function maskLine(')
  })
})

describe('containment checks', () => {
  const flags = {
    plugins: Object.fromEntries(LIVE_DISABLED_PLUGIN_IDS.map((id) => [id, { enabled: false }])),
    mcp_servers: { node_repl: { enabled: false } }, computer_use: { default_app_access: 'deny' }, notify: []
  }
  const contained = {
    config: { config: { ...flags, plugins: { ...flags.plugins, 'documents@openai-bundled': { enabled: true } } }, layers: [{ name: { type: 'sessionFlags' }, config: flags }, { name: { type: 'user' }, config: {} }] },
    plugins: { marketplaces: [{ plugins: [...LIVE_DISABLED_PLUGIN_IDS.map((id) => ({ id, enabled: false })), { id: 'documents@openai-bundled', enabled: true }] }] },
    mcp: { data: [{ name: 'node_repl', pluginId: null, runtimeStatus: 'disabled', tools: {} }, { name: 'codex_apps', runtimeStatus: 'connected', tools: { 'github.reply_to_review_comment': {} } }] }
  }

  it('pins the plugin list to the app\'s containment', () => {
    expect(LIVE_DISABLED_PLUGIN_IDS).toEqual(CODEX_DISABLED_PLUGIN_IDS)
  })

  it('holds for the probe\'s contained server answers', () => {
    const summary = containmentSummary(contained)
    expect(summary.ok).toBe(true)
    expect(summary.nodeRepl).toEqual({ runtimeStatus: 'disabled', tools: 0 })
    expect(summary.servers).toEqual([{ name: 'node_repl', pluginId: null, runtimeStatus: 'disabled', toolCount: 0 }, { name: 'codex_apps', pluginId: null, runtimeStatus: 'connected', toolCount: 1 }])
  })

  it('fails for an enabled plugin, a running computer-use server or a browser tool', () => {
    const on = structuredClone(contained)
    on.plugins.marketplaces[0].plugins[0].enabled = true
    expect(containmentSummary(on).checks.pluginListDisabled).toBe(false)
    const cua = structuredClone(contained)
    cua.mcp.data.push({ name: 'cua_repl', pluginId: 'unified-computer-use@openai-bundled', runtimeStatus: 'connected', tools: ['js'] })
    expect(containmentSummary(cua)).toMatchObject({ ok: false, forbidden: [{ name: 'cua_repl' }] })
    const browser = structuredClone(contained)
    browser.mcp.data[1].tools['playwright.navigate'] = {}
    expect(containmentSummary(browser)).toMatchObject({ ok: false, toolMatches: ['codex_apps/playwright.navigate'] })
    const quoted = structuredClone(contained)
    quoted.config.layers[0].config = { plugins: { '"computer-use@openai-bundled"': { enabled: false } } }
    expect(containmentSummary(quoted).checks.pluginsOffInSessionFlags).toBe(false)
  })

  it('checks a launch for the unquoted overrides', () => {
    expect(assertContainedLaunch(`app-server ${CODEX_CONTAINMENT_ARGS.join(' ')}`).flags).toHaveLength(6)
    expect(() => assertContainedLaunch('app-server -c plugins."computer-use@openai-bundled".enabled=false')).toThrow('uncontained')
  })
})

describe('allowedCommand', () => {
  it('allows the read-only listing and the chat\'s dm calls, and nothing that writes', () => {
    expect(allowedCommand('DM-1104 live smoke: approval check\n"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'git ls-files\'')).toBe(true)
    expect(allowedCommand('Get-ChildItem -Name')).toBe(true)
    expect(allowedCommand('"C:\\x\\electron.exe" "C:\\x\\cli.js" --repo C:\\r call get_capabilities \'{}\'')).toBe(true)
    expect(allowedCommand('dm call name_chat \'{"title":"Live smoke"}\'')).toBe(true)
    for (const command of ['git ls-files > out.txt', 'Remove-Item x', 'git commit -m x', 'npm install', '']) expect(allowedCommand(command)).toBe(false)
  })
})

describe('processTree and sentFrames', () => {
  it('collects the app\'s descendants and a codex resume of the thread, nothing else', () => {
    const table = [
      { ProcessId: 10, ParentProcessId: 1, Name: 'electron.exe', CommandLine: 'electron app.cjs' },
      { ProcessId: 11, ParentProcessId: 10, Name: 'powershell.exe', CommandLine: 'powershell -EncodedCommand x' },
      { ProcessId: 12, ParentProcessId: 11, Name: 'codex.exe', CommandLine: 'codex app-server' },
      { ProcessId: 13, ParentProcessId: 2, Name: 'codex.exe', CommandLine: 'codex resume --no-daemon thread-1' },
      { ProcessId: 14, ParentProcessId: 3, Name: 'codex.exe', CommandLine: 'codex app-server' }
    ]
    expect(processTree(table, 10, 'thread-1').map((row) => row.pid)).toEqual([10, 11, 12, 13])
    expect(processTree(table, 10).map((row) => row.pid)).toEqual([10, 11, 12])
  })

  it('in a rehearsal also counts the fake codex.js under Node as Codex, matching on the whole command line', () => {
    const table = [
      { ProcessId: 10, ParentProcessId: 1, Name: 'electron.exe', CommandLine: 'electron app.cjs' },
      { ProcessId: 15, ParentProcessId: 2, Name: 'node.exe', CommandLine: `node "C:\\r\\rehearsal-bin\\codex.js" ${'-c x '.repeat(200)}resume --no-daemon thread-1` }
    ]
    expect(processTree(table, 10, 'thread-1').map((row) => row.pid)).toEqual([10])
    expect(processTree(table, 10, 'thread-1', true).map((row) => row.pid)).toEqual([10, 15])
    expect(isCodexProcess({ name: 'node.exe', commandLine: 'node C:\\r\\rehearsal-bin\\codex.js app-server' }, true)).toBe(true)
    expect(isCodexProcess({ name: 'node.exe', commandLine: 'node C:\\r\\rehearsal-bin\\codex.js app-server' })).toBe(false)
    expect(isCodexProcess({ name: 'codex.exe', commandLine: null })).toBe(true)
  })

  it('reads the frames the app sent by method', () => {
    const entries = [
      { pid: 1, at: 5, dir: 'in', frame: '{"id":2,"method":"thread/resume","params":{"threadId":"t"}}' },
      { pid: 1, at: 6, dir: 'out', frame: '{"id":2,"result":{}}' },
      { pid: 1, at: 7, dir: 'in', frame: 'not json' }
    ]
    expect(sentFrames(entries, 'thread/resume')).toEqual([{ pid: 1, at: 5, id: 2, params: { threadId: 't' } }])
  })
})
