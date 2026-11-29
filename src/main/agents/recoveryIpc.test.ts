/** DM-1113: the read-only `recovery:openRepairs` channel and its `recovery:event` push. */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RECOVERY_CHANNELS, type RecoveryEvent } from '../../shared/agents/toolingRecovery'
import type { ChatWindow } from './chatIpc'
import { createRecoveryIpcHandlers, createRecoveryPush, registerRecoveryIpc } from './recoveryIpc'
import { createRecoveryStore, openRepairsOf, type RecoveryIncident, type RecoveryStore } from './toolingRecoveryStore'

type Listener = (event: unknown, ...args: unknown[]) => unknown

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const diagnostic = { command: 'get_ticket', code: 'internal_error', message: 'Transcript-like failure text', reproduction: 'Read the ticket', expected: 'Return it' }

function incident(id: string, callerFolder: string | null, fields: Partial<RecoveryIncident> = {}): RecoveryIncident {
  return { id, callerIncidentId: id, caller: { folder: callerFolder, id: `chat_${id}` }, callerBinding: { role: 'orchestrator', runId: `rn_${id}`, epicId: 'ep_1' },
    version: '0.98.0', diagnostic, sourceFolder: '/source', sourceIdentity: '{}', cardId: `kc_${id}`, repairChatId: `repair_${id}`,
    startup: 'running', startAttempted: true, problem: 'Problem text stays in main', messages: [{ id: 'm1', text: 'Peer transcript text', recipient: 'caller' }],
    available: null, closed: null, ...fields }
}

/** One window that records every push, as `BrowserWindow` would receive it. */
function recordingWindow(): ChatWindow & { pushes: unknown[][] } {
  const pushes: unknown[][] = []
  return { pushes, isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (...args: unknown[]) => { pushes.push(args) } } }
}

function rig() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm1113-recovery-ipc-'))); roots.push(root)
  const window = recordingWindow()
  const push = createRecoveryPush(() => [window])
  const store = createRecoveryStore({ userData: root, onWrite: written => push({ type: 'repairs_changed', folder: written.caller.folder }) })
  // Every incident-store member the channel touches is recorded: it must only ever list.
  const touched: string[] = []
  const readOnly = new Proxy(store, { get: (target, key: keyof RecoveryStore) => { touched.push(String(key)); return target[key] } })
  const tracked: Record<string, string> = { '/repo': '/repo', '/Repo/': '/repo', '/other': '/other' }
  const resolve = vi.fn((folder: string) => Object.hasOwn(tracked, folder) ? tracked[folder]! : null)
  const channels = new Map<string, Listener>()
  registerRecoveryIpc({ handle: (channel, listener) => void channels.set(channel, listener as Listener) },
    createRecoveryIpcHandlers({ registry: { resolve }, repairs: { openRepairsOf: folder => openRepairsOf(readOnly.list(), folder) } }))
  const openRepairs = (request: unknown) => channels.get(RECOVERY_CHANNELS.openRepairs)!({ sender: 'renderer' }, request, 'ignored')
  return { store, window, channels, openRepairs, touched, resolve }
}

describe('recovery:openRepairs', () => {
  it('registers exactly the one read channel', () => {
    expect([...rig().channels.keys()]).toEqual(['recovery:openRepairs'])
  })

  it('answers only the open incidents whose caller is in the tracked folder, with ids and states but no text', async () => {
    const r = rig()
    r.store.put(incident('open', '/repo'))
    r.store.put(incident('available', '/repo', { available: { version: '0.98.1', evidence: 'Evidence text stays in main' } }))
    r.store.put(incident('closed', '/repo', { closed: { at: '2026-11-29T00:00:00.000Z', reason: 'caller_resumed' } }))
    r.store.put(incident('elsewhere', '/other'))
    r.store.put(incident('projectless', null))
    r.store.put(incident('pending', '/repo', { cardId: null, repairChatId: null, sourceFolder: null, startup: 'not_started', callerBinding: undefined }))
    const answer = await r.openRepairs({ folder: '/Repo/' })
    expect(r.resolve).toHaveBeenCalledWith('/Repo/')
    expect(answer).toEqual({ ok: true, data: [
      { incidentId: 'open', callerChatId: 'chat_open', callerBinding: { role: 'orchestrator', runId: 'rn_open', epicId: 'ep_1' }, cardId: 'kc_open',
        cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket', repair: { folder: '/source', chatId: 'repair_open' }, startup: 'running', available: null },
      { incidentId: 'available', callerChatId: 'chat_available', callerBinding: { role: 'orchestrator', runId: 'rn_available', epicId: 'ep_1' }, cardId: 'kc_available',
        cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket', repair: { folder: '/source', chatId: 'repair_available' }, startup: 'running', available: { version: '0.98.1' } },
      { incidentId: 'pending', callerChatId: 'chat_pending', callerBinding: null, cardId: null,
        cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket', repair: null, startup: 'not_started', available: null }
    ] })
    const text = JSON.stringify(answer)
    for (const hidden of ['Transcript-like failure text', 'Peer transcript text', 'Evidence text stays in main', 'Problem text stays in main']) expect(text).not.toContain(hidden)
  })

  it.each([
    ['no payload', undefined], ['a bare string', '/repo'], ['an empty folder', { folder: '' }], ['a non-string folder', { folder: 7 }],
    ['an extra key', { folder: '/repo', epicId: 'ep_1' }], ['an over-long folder', { folder: 'x'.repeat(32_768) }]
  ])('refuses %s with the schema before reading anything', async (_name, request) => {
    const r = rig()
    expect(await r.openRepairs(request)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(r.resolve).not.toHaveBeenCalled()
    expect(r.touched).toEqual([])
  })

  it('refuses an untracked folder before reading the incident store', async () => {
    const r = rig()
    r.store.put(incident('open', '/untracked'))
    expect(await r.openRepairs({ folder: '/untracked' })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(r.touched).toEqual([])
  })

  it('only reads the incident store: it lists, never writes, and mints, widens or launches nothing', async () => {
    const r = rig()
    r.store.put(incident('open', '/repo'))
    const pushesBefore = r.window.pushes.length
    await r.openRepairs({ folder: '/repo' })
    await r.openRepairs({ folder: '/other' })
    expect(r.touched).toEqual(['list', 'list'])
    expect(r.window.pushes).toHaveLength(pushesBefore)
  })
})

describe('recovery:event', () => {
  it('pushes repairs_changed for the caller folder on every write, close included, and the closed incident is no longer listed', async () => {
    const r = rig()
    const open = incident('lifecycle', '/repo', { startup: 'not_started', repairChatId: null })
    r.store.put(open)
    r.store.put({ ...open, repairChatId: 'repair_lifecycle', startup: 'running' })
    r.store.put({ ...open, repairChatId: 'repair_lifecycle', startup: 'running', available: { version: '0.98.1', evidence: 'Reviewed' } })
    expect((await r.openRepairs({ folder: '/repo' })) ).toMatchObject({ ok: true, data: [{ incidentId: 'lifecycle', available: { version: '0.98.1' } }] })
    r.store.put({ ...open, repairChatId: 'repair_lifecycle', startup: 'running', available: { version: '0.98.1', evidence: 'Reviewed' }, closed: { at: '2026-11-29T00:00:00.000Z', reason: 'caller_resumed' } })
    r.store.put(incident('projectless', null))
    const event = (folder: string | null): unknown[] => [RECOVERY_CHANNELS.event, { type: 'repairs_changed', folder }]
    expect(r.window.pushes).toEqual([event('/repo'), event('/repo'), event('/repo'), event('/repo'), event(null)])
    expect(await r.openRepairs({ folder: '/repo' })).toEqual({ ok: true, data: [] })
  })

  it('drops a push that is not a valid event', () => {
    const window = recordingWindow()
    const push = createRecoveryPush(() => [window])
    push({ type: 'repairs_changed', folder: '/repo', transcript: 'text' } as unknown as RecoveryEvent)
    push({ type: 'other', folder: '/repo' } as unknown as RecoveryEvent)
    push({ type: 'repairs_changed', folder: '/repo' })
    expect(window.pushes).toEqual([[RECOVERY_CHANNELS.event, { type: 'repairs_changed', folder: '/repo' }]])
  })
})
