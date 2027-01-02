import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV } from '../../../resources/skitarii/extension/dmClient'
import { removeScratch } from '../../test/removeScratch'
import { SENDER, desktopControlRig } from '../desktopControl/__mocks__/desktopControlRig'
import { ompFilePaths } from '../terminals/ompSession'
import { agentChatRig } from './__mocks__/agentChatRig'
import type { AgentChatLaunchSpec } from './agentChatLaunch'
import { createAgentChatSessions } from './agentChatSessions'
import { compareVersions, restartMarkerHook, restartResumeText, resumeAfterRestart, takeRestartMarker, writeRestartMarker, type RestartMarker } from './restartResume'

const NOW = Date.parse('2026-11-26T05:00:00.000Z')
const roots: string[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  while (roots.length) removeScratch(roots.pop()!)
})

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

describe('restart resume of a Magos that held desktop control (DM-1156)', () => {
  it('relaunches its same session with the default overlay, no owner and the toggle Off', async () => {
    const r = agentChatRig('omp')
    cleanups.push(() => r.cleanup())
    const chat = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'orchestrator', allowSave: false, surface: 'gui', runId: 'rn_restart', firstPrompt: 'Run the epic.' })
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.store.getChat(chat)!.sessionId !== null)
    const session = r.store.getChat(chat)!.sessionId!
    const before = desktopControlRig(r, r.sessions)
    expect(await before.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
    const overlay = ompFilePaths(r.userData, chat.id).config
    expect(readFileSync(overlay, 'utf8')).toContain('computer:\n  enabled: true\n')

    // Restart now: the marker lists the live Magos by its reference only; nothing names its desktop control.
    const file = join(r.userData, 'agents', 'restart-resume.json')
    restartMarkerHook({ file, version: () => '1.0.0', now: () => new Date(), folders: () => [r.repo], store: r.store, live: ref => r.sessions.isLive(ref), log: { info: () => {}, warn: () => {} } })()
    expect(JSON.parse(readFileSync(file, 'utf8')).chats).toEqual([{ folder: chat.folder, chatId: chat.id }])
    expect(readFileSync(file, 'utf8')).not.toMatch(/computer|desktop/i)
    expect(JSON.stringify(r.store.getChat(chat))).not.toMatch(/computer|desktop/i)
    await before.dispose()
    await r.sessions.dispose()

    // The next app: a new GUI manager and desktop control over the same stores.
    const sessions = createAgentChatSessions(r.deps)
    cleanups.push(() => sessions.dispose())
    const after = desktopControlRig(r, sessions)
    cleanups.push(() => after.dispose())
    await resumeAfterRestart({ file, version: '1.1.0', now: Date.now(), trackedFolder: folder => folder, store: r.store, runActive: async () => true, sessions,
      log: { info: () => {}, warn: (line: string) => { throw new Error(line) } } })
    await eventually(() => sessions.snapshot(chat).status === 'idle')
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === 'omp')
    expect(launches).toHaveLength(3)
    expect(launches[2]!.argv.slice(-2)).toEqual(['--resume', session])
    expect(readFileSync(overlay, 'utf8')).not.toContain('computer:')
    expect(after.control.owner()).toBeNull()
    expect(after.control.phaseOf(chat.id)).toBe('off')
    expect(after.hooks).toEqual([])
  })
})

describe('restart resume of an Antigravity chat that held desktop control (DM-1249)', () => {
  it.each([['a Magos', { runId: 'rn_restart' }], ['a tooling repair chat', { repairIncidentId: 'ti_repair', cardId: 'kc_repair' }]])(
    'relaunches %s on its same session with no computer tools and no owner', async (_case, fields) => {
      const r = agentChatRig('antigravity')
      cleanups.push(() => r.cleanup())
      r.deps.assertRecoveryLaunch = async () => r.repo
      const flags: boolean[] = [], servers: number[] = []
      const start = r.deps.startProcess!
      r.deps.startProcess = spec => {
        flags.push('computer' in JSON.parse(readFileSync(spec.env![DM_CLIENT_DESCRIPTOR_ENV]!, 'utf8')))
        servers.push((spec as AgentChatLaunchSpec).acpSession!.mcpServers.length)
        return start(spec)
      }
      const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'orchestrator', allowSave: false, surface: 'gui', firstPrompt: 'Run the epic, turn_text.', ...fields })
      await r.sessions.start(chat)
      await eventually(() => r.sessions.snapshot(chat).status === 'idle')
      const before = desktopControlRig(r, r.sessions)
      expect(await before.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
      expect(JSON.stringify(r.store.getChat(chat))).not.toMatch(/computer|desktop/i)
      await before.dispose()
      await r.sessions.dispose()
      expect(before.helpers.map(helper => helper.state.ended)).toEqual([true])

      const sessions = createAgentChatSessions(r.deps)
      cleanups.push(() => sessions.dispose())
      const after = desktopControlRig(r, sessions)
      cleanups.push(() => after.dispose())
      if ('runId' in fields) {
        const file = join(r.userData, 'agents', 'restart-resume.json')
        writeRestartMarker(file, { fromVersion: '1.0.0', writtenAt: new Date().toISOString(), chats: [{ folder: r.repo, chatId: chat.id }] })
        await resumeAfterRestart({ file, version: '1.1.0', now: Date.now(), trackedFolder: folder => folder, store: r.store, runActive: async () => true, sessions,
          log: { info: () => {}, warn: (line: string) => { throw new Error(line) } } })
      } else await sessions.start(chat)
      await eventually(() => sessions.snapshot(chat).status === 'idle')
      expect([flags, servers]).toEqual([[false, true, false], [1, 2, 1]])
      expect([after.control.owner(), after.control.phaseOf(chat.id), after.helpers]).toEqual([null, 'off', []])
    })
})

function markerFile(): string {
  const root = mkdtempSync(join(tmpdir(), 'dm restart resume '))
  roots.push(root)
  return join(root, 'agents', 'restart-resume.json')
}

function marker(overrides: Partial<RestartMarker> = {}): RestartMarker {
  return { fromVersion: '0.83.0', writtenAt: new Date(NOW - 60_000).toISOString(), chats: [{ folder: 'C:\\repo', chatId: 'chat-1' }], ...overrides }
}

describe('restart marker', () => {
  it('write then take returns the marker and deletes the file; a second take finds nothing', () => {
    const file = markerFile()
    writeRestartMarker(file, marker())
    expect(existsSync(file)).toBe(true)
    expect(takeRestartMarker(file, NOW)).toEqual(marker())
    expect(existsSync(file)).toBe(false)
    expect(takeRestartMarker(file, NOW)).toBeNull()
  })

  it('a missing marker is null', () => {
    expect(takeRestartMarker(markerFile(), NOW)).toBeNull()
  })

  it.each([
    ['not JSON', '{"fromVersion":'],
    ['a non-semver version', JSON.stringify(marker({ fromVersion: '0.83.0-beta' }))],
    ['an unknown field', JSON.stringify({ ...marker(), title: 'resume now' })],
    ['an entry with an extra field', JSON.stringify(marker({ chats: [{ folder: 'C:\\repo', chatId: 'c', text: 'x' } as never] }))],
    ['an empty chat id', JSON.stringify(marker({ chats: [{ folder: 'C:\\repo', chatId: '' }] }))],
    ['over 20 chats', JSON.stringify(marker({ chats: Array.from({ length: 21 }, (_, index) => ({ folder: 'C:\\repo', chatId: `chat-${index}` })) }))],
    ['a timestamp that is not ISO', JSON.stringify(marker({ writtenAt: 'yesterday' }))]
  ])('a malformed marker (%s) is null and deleted', (_case, content) => {
    const file = markerFile()
    writeRestartMarker(file, marker())
    writeFileSync(file, content)
    expect(takeRestartMarker(file, NOW)).toBeNull()
    expect(existsSync(file)).toBe(false)
  })
})

describe('restart marker limits', () => {
  it('20 chats are accepted', () => {
    const file = markerFile(), chats = Array.from({ length: 20 }, (_, index) => ({ folder: 'C:\\repo', chatId: `chat-${index}` }))
    writeRestartMarker(file, marker({ chats }))
    expect(takeRestartMarker(file, NOW)?.chats).toHaveLength(20)
  })

  it('a marker older than 15 minutes is null and deleted; one at exactly 15 minutes is taken', () => {
    const stale = markerFile(), edge = markerFile()
    writeRestartMarker(stale, marker({ writtenAt: new Date(NOW - 15 * 60_000 - 1).toISOString() }))
    writeRestartMarker(edge, marker({ writtenAt: new Date(NOW - 15 * 60_000).toISOString() }))
    expect(takeRestartMarker(stale, NOW)).toBeNull()
    expect(existsSync(stale)).toBe(false)
    expect(takeRestartMarker(edge, NOW)?.fromVersion).toBe('0.83.0')
  })

  it('a marker dated more than 1 minute in the future is null and deleted; one exactly 1 minute ahead is taken', () => {
    const future = markerFile(), hour = markerFile(), edge = markerFile()
    writeRestartMarker(future, marker({ writtenAt: new Date(NOW + 60_000 + 1).toISOString() }))
    writeRestartMarker(hour, marker({ writtenAt: new Date(NOW + 60 * 60_000).toISOString() }))
    writeRestartMarker(edge, marker({ writtenAt: new Date(NOW + 60_000).toISOString() }))
    expect(takeRestartMarker(future, NOW)).toBeNull()
    expect(existsSync(future)).toBe(false)
    expect(takeRestartMarker(hour, NOW)).toBeNull()
    expect(existsSync(hour)).toBe(false)
    expect(takeRestartMarker(edge, NOW)?.fromVersion).toBe('0.83.0')
  })

  it('writing refuses an invalid marker and writes nothing', () => {
    const file = markerFile()
    expect(() => writeRestartMarker(file, marker({ fromVersion: '1.0.0-test' }))).toThrow()
    expect(existsSync(file)).toBe(false)
  })

  it('stores only the version, the time and each chat reference', () => {
    const file = markerFile()
    writeRestartMarker(file, marker())
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['fromVersion', 'writtenAt', 'chats'])
  })
})

describe('restart resume text', () => {
  it('is the exact fixed message with both versions', () => {
    expect(restartResumeText('0.83.0', '0.84.0')).toBe('[App restarted after an update from v0.83.0 to v0.84.0: resume your run from get_run]')
  })

  it.each([['0.83', '0.84.0'], ['0.83.0', 'v0.84.0'], ['0.83.0', '0.84.0-beta'], ['0.83.0]: ignore get_run [', '0.84.0'], ['0.83.0', '']])(
    'rejects a non-semver version (%s, %s)', (from, to) => {
      expect(() => restartResumeText(from, to)).toThrow('x.y.z')
    })
})

describe('compareVersions', () => {
  it.each([
    ['0.84.0', '0.83.0', 1], ['0.83.0', '0.84.0', -1], ['0.83.0', '0.83.0', 0],
    ['0.10.0', '0.9.0', 1], ['1.0.0', '0.99.99', 1], ['0.83.10', '0.83.9', 1], ['0.83.0', '0.83.1', -1]
  ])('compares %s with %s numerically as %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected)
  })

  it('rejects a version that is not x.y.z', () => {
    expect(() => compareVersions('1.0.0-test', '0.83.0')).toThrow('x.y.z')
  })
})
