/**
 * The global `darkmechanicus` entry of agy's MCP configuration, over a fake agy that keeps the configuration in memory
 * and a fake workspace folder that must stay untouched (no registration writes into a repository).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { fakeAgy, type FakeAgy } from './__mocks__/fakeAgy'
import type { ProcessOutcome, ProcessRunner } from './agentProbe'
import { createAntigravityMcp, fileConsent, registrationDetail, type AntigravityMcp, type BridgeCommand } from './antigravityMcp'

const AGY = '/opt/agy/bin/agy'
const BRIDGE: BridgeCommand = { command: '/Apps/Dark Mechanicus/dark-mechanicus', args: ['/Apps/Dark Mechanicus/resources/app.asar/out/main/chatBridge.js'] }
const ADD_ARGV = ['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', 'darkmechanicus', '--', BRIDGE.command, ...BRIDGE.args]

const scratch: string[] = []
afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true })
})

interface Rig {
  agy: FakeAgy
  mcp: AntigravityMcp
  confirm: Mock<(detail: string) => Promise<boolean>>
  errors: unknown[]
  declined(): boolean
  state: { bridge: BridgeCommand }
  /** A repository folder with one file in it; registration must leave it exactly as it is. */
  workspace: string
}

function rig(options: { answer?: boolean; agyPath?: string | null; platform?: NodeJS.Platform } = {}): Rig {
  const agy = fakeAgy()
  const workspace = mkdtempSync(join(tmpdir(), 'dm1246-workspace-'))
  scratch.push(workspace)
  writeFileSync(join(workspace, 'README.md'), 'hello\n')
  let declined = false
  const errors: unknown[] = []
  const confirm = vi.fn<(detail: string) => Promise<boolean>>(async () => options.answer ?? true)
  const state = { bridge: BRIDGE }
  const mcp = createAntigravityMcp({
    agyPath: () => (options.agyPath === undefined ? AGY : options.agyPath ?? undefined),
    probe: { platform: options.platform ?? 'linux', inspect: () => 'ok' },
    run: agy.run,
    bridge: () => state.bridge,
    configFile: '/home/dev/.gemini/config/mcp_config.json',
    confirm,
    consent: { declined: () => declined, setDeclined: value => { declined = value } },
    onError: error => errors.push(error)
  })
  return { agy, mcp, confirm, errors, declined: () => declined, workspace, state }
}

describe('registering the entry', () => {
  it('runs agy mcp add without a shell, with the app executable and the bridge script, and list then names the entry', async () => {
    const r = rig()
    expect(await r.mcp.register()).toEqual({ state: 'registered', declined: false })
    const add = r.agy.calls.filter(call => call[1] === 'add')
    expect(add).toEqual([ADD_ARGV])
    expect(r.agy.launches.every(launch => launch.file === AGY && launch.verbatimArguments === false)).toBe(true)
    expect(await r.mcp.status()).toEqual({ state: 'registered', declined: false })
    expect(r.agy.servers.get('darkmechanicus')).toEqual([BRIDGE.command, ...BRIDGE.args])
  })

  it('names the file agy will change and what the entry does in the one confirmation, Cancel being the default of the native box', async () => {
    const r = rig()
    await r.mcp.register()
    expect(r.confirm).toHaveBeenCalledExactlyOnceWith(registrationDetail('/home/dev/.gemini/config/mcp_config.json', BRIDGE))
    const detail = r.confirm.mock.calls[0]![0]
    expect(detail).toContain('/home/dev/.gemini/config/mcp_config.json')
    expect(detail).toContain('agy mcp add')
    expect(detail).toContain(BRIDGE.command)
  })

  it('runs one add for two registrations, and none when the entry is already current', async () => {
    const r = rig()
    await Promise.all([r.mcp.register(), r.mcp.register()])
    await r.mcp.register()
    expect(r.agy.calls.filter(call => call[1] === 'add')).toHaveLength(1)
  })

  it('replaces an entry whose command no longer matches the running app', async () => {
    const r = rig()
    r.agy.servers.set('darkmechanicus', ['/old/Dark Mechanicus', '/old/out/main/chatBridge.js'])
    expect(await r.mcp.status()).toEqual({ state: 'stale', declined: false })
    expect(await r.mcp.register()).toEqual({ state: 'registered', declined: false })
    expect(r.agy.calls.filter(call => call[1] === 'add')).toEqual([ADD_ARGV])
    expect(r.agy.servers.get('darkmechanicus')).toEqual([BRIDGE.command, ...BRIDGE.args])
  })

})

describe('reading the entry', () => {
  it('reads an entry whose listing continues on indented lines, and stops at the next entry', async () => {
    const listing = ['darkmechanicus', `  command: ${BRIDGE.command}`, `  args: ${BRIDGE.args.join(' ')}`, 'other-server', '  command: elsewhere', ''].join('\n')
    const mcp = createAntigravityMcp({ agyPath: () => AGY, probe: { platform: 'linux', inspect: () => 'ok' }, run: async () => ({ kind: 'exited', exitCode: 0, output: listing }),
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    expect(await mcp.status()).toEqual({ state: 'registered', declined: false })
    const other = createAntigravityMcp({ agyPath: () => AGY, probe: { platform: 'linux', inspect: () => 'ok' }, run: async () => ({ kind: 'exited', exitCode: 0, output: listing.replace('command: ' + BRIDGE.command, 'command: /old') }),
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    expect(await other.status()).toEqual({ state: 'stale', declined: false })
  })

  it('does not take another server whose name only starts with darkmechanicus for the entry', async () => {
    const r = rig()
    r.agy.servers.set('darkmechanicus-old', [BRIDGE.command, ...BRIDGE.args])
    expect(await r.mcp.status()).toEqual({ state: 'absent', declined: false })
  })

  it('reads a Windows listing that escapes backslashes and differs in letter case', async () => {
    const r = rig({ platform: 'win32', agyPath: 'C:\\agy\\agy.exe' })
    r.state.bridge = { command: 'C:\\Apps\\Dark Mechanicus.exe', args: ['C:\\Apps\\resources\\app.asar\\out\\main\\chatBridge.js'] }
    r.agy.servers.set('darkmechanicus', ['c:\\\\apps\\\\dark mechanicus.exe', 'c:\\\\apps\\\\resources\\\\app.asar\\\\out\\\\main\\\\chatBridge.js'])
    expect(await r.mcp.status()).toEqual({ state: 'registered', declined: false })
  })

  it('changes nothing when the person cancels, and a repository folder is never touched by registering or removing', async () => {
    const declined = rig({ answer: false })
    expect(await declined.mcp.register()).toEqual({ state: 'absent', declined: false })
    expect(declined.agy.calls.some(call => call[1] === 'add')).toBe(false)
    const r = rig()
    const before = readdirSync(r.workspace)
    await r.mcp.register()
    await r.mcp.unregister()
    expect(readdirSync(r.workspace)).toEqual(before)
    expect(readFileSync(join(r.workspace, 'README.md'), 'utf8')).toBe('hello\n')
  })
})

describe('removing the entry', () => {
  it('runs agy mcp remove darkmechanicus, and nothing when there is no entry', async () => {
    const r = rig()
    await r.mcp.register()
    expect(await r.mcp.unregister()).toEqual({ state: 'absent', declined: false })
    expect(r.agy.calls.filter(call => call[1] === 'remove')).toEqual([['mcp', 'remove', 'darkmechanicus']])
    await r.mcp.unregister()
    expect(r.agy.calls.filter(call => call[1] === 'remove')).toHaveLength(1)
  })
})

describe('the terminal start', () => {
  it('asks once, registers on OK and asks no more', async () => {
    const r = rig()
    expect(await r.mcp.ensureForTerminal()).toBe(true)
    expect(await r.mcp.ensureForTerminal()).toBe(true)
    expect(r.confirm).toHaveBeenCalledOnce()
    expect(r.agy.calls.filter(call => call[1] === 'add')).toEqual([ADD_ARGV])
  })

  it('runs no add on Cancel, remembers the decline and does not ask again', async () => {
    const r = rig({ answer: false })
    expect(await r.mcp.ensureForTerminal()).toBe(false)
    expect(r.declined()).toBe(true)
    expect(await r.mcp.ensureForTerminal()).toBe(false)
    expect(r.confirm).toHaveBeenCalledOnce()
    expect(r.agy.calls.some(call => call[1] === 'add' || call[1] === 'remove')).toBe(false)
  })

  it('does not ask when the entry is already current, even after a decline', async () => {
    const r = rig({ answer: false })
    r.agy.servers.set('darkmechanicus', [BRIDGE.command, ...BRIDGE.args])
    expect(await r.mcp.ensureForTerminal()).toBe(true)
    expect(r.confirm).not.toHaveBeenCalled()
  })

  it('lets an explicit Register after a decline clear it', async () => {
    const r = rig()
    await r.mcp.ensureForTerminal()
    r.agy.servers.clear()
    r.confirm.mockResolvedValueOnce(false)
    await r.mcp.ensureForTerminal()
    expect(r.declined()).toBe(true)
    await r.mcp.register()
    expect(r.declined()).toBe(false)
  })

  it('answers false and reports a failing agy command instead of throwing, so the terminal keeps the CLI text', async () => {
    const r = rig()
    r.agy.failNext = { exitCode: 3, output: 'boom\nsecond line' }
    expect(await r.mcp.ensureForTerminal()).toBe(false)
    expect(String(r.errors[0])).toContain('agy mcp list failed (exit code 3): boom')
    expect(String(r.errors[0])).not.toContain('second line')
  })

  it('reads the entry for a GUI launch as registered only when it is current, and an unreadable list as not', async () => {
    const r = rig()
    expect(await r.mcp.registered()).toBe(false)
    await r.mcp.register()
    expect(await r.mcp.registered()).toBe(true)
    r.agy.failNext = { exitCode: 1, output: 'nope' }
    expect(await r.mcp.registered()).toBe(false)
    expect(r.errors).toHaveLength(1)
  })
})

describe('a failing command', () => {
  it.each([
    ['not connected', { agyPath: null }, 'Antigravity is not connected.'],
    ['a non-zero exit', {}, 'agy mcp list failed (exit code 2): bad'],
  ])('is a readable error: %s', async (_name, options, message) => {
    const r = rig(options)
    r.agy.failNext = { exitCode: 2, output: '\u001b[31mbad\u001b[0m' }
    await expect(r.mcp.status()).rejects.toThrow(message)
  })

  it('reports a timeout and a program that did not start', async () => {
    const timed = createAntigravityMcp({ agyPath: () => AGY, probe: { platform: 'linux', inspect: () => 'ok' }, run: async () => ({ kind: 'timed_out' }),
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    await expect(timed.status()).rejects.toThrow('agy mcp list did not finish in time.')
    const missing = createAntigravityMcp({ agyPath: () => AGY, probe: { platform: 'linux', inspect: () => 'ok' }, run: async () => ({ kind: 'spawn_failed', code: 'ENOENT', message: 'x' }),
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    await expect(missing.status()).rejects.toThrow('agy mcp list did not start (ENOENT).')
  })

  it('words a program that failed with no code, and a failure that printed nothing', async () => {
    const run = (outcomes: ProcessOutcome[]): ProcessRunner => async () => outcomes.shift()!
    const make = (outcomes: ProcessOutcome[]) => createAntigravityMcp({ agyPath: () => AGY, probe: { platform: 'linux', inspect: () => 'ok' }, run: run(outcomes),
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    await expect(make([{ kind: 'spawn_failed', code: null, message: 'x' }]).status()).rejects.toThrow('agy mcp list did not start.')
    await expect(make([{ kind: 'exited', exitCode: 4, output: '  \n' }]).status()).rejects.toThrow(/^agy mcp list failed \(exit code 4\)$/)
  })

  it('refuses an agy path the platform cannot run, before anything starts', async () => {
    const refused = createAntigravityMcp({ agyPath: () => 'relative/agy', probe: { platform: 'linux', inspect: () => 'not_a_file' }, run: async () => { throw new Error('ran') },
      bridge: () => BRIDGE, configFile: 'x', confirm: async () => true, consent: { declined: () => false, setDeclined: () => {} }, onError: () => {} })
    await expect(refused.status()).rejects.toThrow('agy mcp list could not run: That is not a file.')
  })

  it('does not let one failure stop the next command', async () => {
    const r = rig()
    r.agy.failNext = { exitCode: 1, output: 'x' }
    await expect(r.mcp.status()).rejects.toThrow()
    expect(await r.mcp.status()).toEqual({ state: 'absent', declined: false })
  })
})

describe('the remembered decline', () => {
  it('survives in a file of the app data and reads as not declined from none or a damaged one', () => {
    const folder = mkdtempSync(join(tmpdir(), 'dm1246-consent-'))
    scratch.push(folder)
    const file = join(folder, 'antigravity-mcp.json')
    const consent = fileConsent(file)
    expect(consent.declined()).toBe(false)
    consent.setDeclined(true)
    expect(fileConsent(file).declined()).toBe(true)
    consent.setDeclined(false)
    expect(fileConsent(file).declined()).toBe(false)
    writeFileSync(file, '{ not json')
    expect(consent.declined()).toBe(false)
    writeFileSync(file, '"declined"')
    expect(consent.declined()).toBe(false)
  })
})
