import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import { breakdownOf } from '../../core/space/hostUsage'
import type { ChatRecord } from '../../shared/agents/chat'
import type { UsageRecordInput } from '../../shared/usage/usage'
import { removeScratch } from '../../test/removeScratch'
import { openAppDatabase } from '../desktop/appDatabase'
import { ompFilePaths } from '../terminals/ompSession'
import { type ChatUsageDeps, startChatUsage } from './chatUsage'
import { readSessionSamples, type SessionRead, type SessionSample } from './sessionSamples'
import { createUsageLedger } from './usageLedger'

const NOW = Date.parse('2027-01-10T00:00:00.000Z')
const TRACKED = '/repos/tracked'
const SANCTUM = '/user-data/cults/sanctum'

const dirs: string[] = []
const dbs: Db[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) removeScratch(dir)
})

type ChatListener = (chat: ChatRecord) => void

function chatOf(id: string, folder: string | null, overrides: Partial<ChatRecord> = {}): ChatRecord {
  const at = new Date(NOW).toISOString()
  return { id, folder, agent: 'omp', role: 'worker', allowSave: false, model: null, title: 'Chat', sessionId: null, createdAt: at, updatedAt: at, ...overrides }
}

/** One finished request of the session in `file`. */
function sampleOf(file: string): SessionSample {
  return {
    host: 'omp', sessionId: 's1', thread: 'main', key: file, at: NOW, model: 'claude-opus-5-5', attemptId: null,
    breakdown: breakdownOf('omp', { input: 1, output: 1 })
  }
}

function rig(options: { chats?: ChatRecord[]; read?: (session: SessionRead) => Promise<SessionSample[]>; deps?: Partial<ChatUsageDeps> } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'dm-chat-usage-'))
  dirs.push(userData)
  const store = new Map((options.chats ?? []).map(chat => [chat.id, chat]))
  const terminalListeners = new Set<ChatListener>(), guiListeners = new Set<ChatListener>(), turnListeners = new Set<ChatListener>()
  const listenTo = (listeners: Set<ChatListener>) => (listener: ChatListener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const rows: UsageRecordInput[] = [], warnings: string[] = []
  const listChats = vi.fn((folder: string | null) => [...store.values()].filter(chat => chat.folder === folder))
  const read = vi.fn(options.read ?? (async ({ file }: SessionRead) => [sampleOf(file)]))
  const deps: ChatUsageDeps = {
    ledger: { record: row => { rows.push(row); return { recorded: true } } },
    userData,
    env: {},
    platform: process.platform,
    reader: { read, close: async () => undefined },
    folders: { list: () => [{ path: TRACKED, available: true }] },
    sanctums: { list: () => [SANCTUM] },
    agents: { get: id => (id === 'omp' ? { kind: 'omp' } : null) },
    store: { listChats, getChat: ref => store.get(ref.id) ?? null },
    terminals: { activeChats: () => [], onExit: listenTo(terminalListeners) },
    agentChats: { onTurnEnd: listenTo(turnListeners), onChatExit: listenTo(guiListeners) },
    ticketKeyOfAttempt: async () => null,
    now: () => NOW,
    log: { warn: line => { warnings.push(line) } },
    ...options.deps
  }
  /** Writes an OMP session file for the chat, so a collect has something to read. */
  const session = (chat: ChatRecord): void => {
    const { sessionDir } = ompFilePaths(userData, chat.id)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, 'first.jsonl'), '')
  }
  for (const chat of store.values()) session(chat)
  const fire = (listeners: Set<ChatListener>) => (chat: ChatRecord) => { for (const listener of listeners) listener(chat) }
  return {
    deps, store, rows, warnings, listChats, read, session,
    terminalExit: fire(terminalListeners), guiExit: fire(guiListeners),
    listening: () => terminalListeners.size + guiListeners.size + turnListeners.size,
    collected: () => rows.map(row => row.chatId)
  }
}

const idleQuit = () => ({ busy: () => false, dispose: vi.fn(async () => undefined) })
const turns = async (count = 20): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) await new Promise(resolve => { setImmediate(resolve) })
}

describe('chat usage: the folders of the startup pass', () => {
  it('collects the chats of tracked folders, project-less chats and cult sanctums, one folder at a time and only after startup has returned', async () => {
    const r = rig({ chats: [chatOf('tracked', TRACKED), chatOf('projectless', null), chatOf('cult', SANCTUM), chatOf('elsewhere', '/repos/untracked')] })
    const list = r.listChats.getMockImplementation()
    const perTurn: number[] = []
    r.listChats.mockImplementation(folder => {
      perTurn[perTurn.length - 1] = (perTurn.at(-1) ?? 0) + 1
      return list?.(folder) ?? []
    })
    const chats = startChatUsage(r.deps, idleQuit())
    expect(r.listChats).not.toHaveBeenCalled()
    for (let turn = 0; turn < 20; turn += 1) {
      perTurn.push(0)
      await turns(1)
    }
    expect(Math.max(...perTurn)).toBe(1)
    await vi.waitFor(() => expect(r.collected().sort()).toEqual(['cult', 'projectless', 'tracked']))
    expect(r.warnings).toEqual([])
    await chats.dispose()
  })

  it('skips an unavailable folder and one whose chats cannot be listed, each with one log line without its path', async () => {
    const r = rig({
      chats: [chatOf('gone', '/repos/gone'), chatOf('tracked', TRACKED)],
      deps: { folders: { list: () => [{ path: '/repos/gone', available: false }, { path: '/repos/broken', available: true }, { path: TRACKED, available: true }] } }
    })
    const list = r.listChats.getMockImplementation()
    r.listChats.mockImplementation(folder => {
      if (folder === '/repos/broken') throw Object.assign(new Error('cannot read /repos/broken'), { code: 'EACCES' })
      return list?.(folder) ?? []
    })
    const chats = startChatUsage(r.deps, idleQuit())
    await vi.waitFor(() => expect(r.collected()).toEqual(['tracked']))
    expect(r.warnings).toEqual([
      'The startup usage pass skipped a folder (unavailable).',
      'The startup usage pass skipped a folder (EACCES).'
    ])
    await chats.dispose()
  })
})

describe('chat usage: the startup pass at quit', () => {
  it('lists nothing when the app quits before the pass begins, and no further folder when it quits during it', async () => {
    const early = rig({ chats: [chatOf('tracked', TRACKED)] })
    await startChatUsage(early.deps, idleQuit()).dispose()
    await turns()
    expect(early.listChats).not.toHaveBeenCalled()

    const r = rig({ chats: [chatOf('projectless', null), chatOf('tracked', TRACKED)] })
    const chats = startChatUsage(r.deps, idleQuit())
    let disposing: Promise<void> | undefined
    const list = r.listChats.getMockImplementation()
    r.listChats.mockImplementation(folder => {
      disposing ??= chats.dispose()
      return list?.(folder) ?? []
    })
    await turns()
    await disposing
    expect(r.listChats.mock.calls).toEqual([[null]])
    expect(r.rows).toEqual([])
  })
})

describe('chat usage: running terminals', () => {
  it('collects the chats whose terminal runs every five minutes, until the app quits', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const chat = chatOf('running', TRACKED, { updatedAt: new Date(NOW - 30 * 86_400_000).toISOString() })
    const r = rig({ chats: [chat] })
    r.deps.terminals.activeChats = () => [chat]
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    expect(r.collected()).toEqual([])
    vi.advanceTimersByTime(5 * 60_000)
    await turns()
    expect(r.collected()).toEqual(['running'])
    await chats.dispose()
    vi.advanceTimersByTime(5 * 60_000)
    await turns()
    expect(r.collected()).toEqual(['running'])
  })
})

describe('chat usage: exits', () => {
  it('collects a chat at its terminal exit and at its GUI exit, with the record the store holds then', async () => {
    const r = rig()
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    for (const [id, exit] of [['terminal', r.terminalExit], ['gui', r.guiExit]] as const) {
      const old = chatOf(id, TRACKED)
      r.store.set(id, { ...old, epicId: 'ep_saved' })
      r.session(old)
      exit(old)
    }
    await vi.waitFor(() => expect(r.rows).toHaveLength(2))
    expect(r.rows).toEqual([expect.objectContaining({ chatId: 'terminal', epicId: 'ep_saved' }), expect.objectContaining({ chatId: 'gui', epicId: 'ep_saved' })])
    await chats.dispose()
    expect(r.listening()).toBe(0)
  })

  it('reads nothing for a chat that was deleted, nor for one whose CLI is no longer registered', async () => {
    const r = rig()
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    const deleted = chatOf('deleted', TRACKED), orphan = chatOf('orphan', TRACKED, { agent: 'removed-cli' })
    r.session(deleted)
    r.session(orphan)
    r.store.set(orphan.id, orphan)
    r.terminalExit(deleted)
    r.guiExit(orphan)
    await turns()
    expect(r.read).not.toHaveBeenCalled()
    expect(r.warnings).toEqual([])
    await chats.dispose()
  })
})

const OMP_SESSION = '01a1e0dd-c6d6-7423-927a-00d64802c690'
const OMP_KEPT = { sessionId: OMP_SESSION, model: null, thinking: null }
/** One chat as the store holds it before a move, on Antigravity, and back on Skitarii. */
const ON_OMP = chatOf('moved', TRACKED)
const ON_ANTIGRAVITY: ChatRecord = { ...ON_OMP, agent: 'antigravity', sessionId: 'agy-1', hostSessions: { omp: OMP_KEPT } }
const BACK_ON_OMP: ChatRecord = { ...ON_OMP, sessionId: OMP_SESSION, hostSessions: { omp: OMP_KEPT, antigravity: { ...OMP_KEPT, sessionId: 'agy-1' } } }

/** The ledger's rows, as host and key, for the first `count` requests of `writeRequests`. */
const rowsOf = (count: number) => Array.from({ length: count }, (_, index) => ['omp', `omp:${OMP_SESSION}:main:m${index + 1}`])

/** Writes the moved chat's OMP session file with its first `count` finished requests. */
function writeRequests(userData: string, count: number): void {
  const { sessionDir } = ompFilePaths(userData, ON_OMP.id)
  mkdirSync(sessionDir, { recursive: true })
  const at = (minute: number): string => new Date(NOW + minute * 60_000).toISOString()
  const lines = [{ type: 'session', version: 3, id: OMP_SESSION, timestamp: at(0) }, ...Array.from({ length: count }, (_, index) => ({
    type: 'message', id: `m${index + 1}`, timestamp: at(index + 1),
    message: { role: 'assistant', model: 'claude-opus-5-5', usage: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { total: 0.5 } } }
  }))]
  writeFileSync(join(sessionDir, `2027-01-10T00-00-00-000Z_${OMP_SESSION}.jsonl`), lines.map(line => `${JSON.stringify(line)}\n`).join(''))
}

/** Collects over the real session reader and ledger; the first read has read its file but answers only once released. */
function movedRig() {
  let release = (): void => undefined
  const held = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  const r = rig({
    read: async session => {
      const samples = readSessionSamples(session)
      reads += 1
      if (reads === 1) await held
      return samples
    },
    deps: { agents: { get: id => (id === 'omp' || id === 'antigravity' ? { kind: id } : null) } }
  })
  const db = openAppDatabase(r.deps.userData)
  dbs.push(db)
  const ledger = createUsageLedger({ db, log: { error: () => undefined } })
  r.deps.ledger = ledger
  return {
    ...r, release, requests: (count: number) => { writeRequests(r.deps.userData, count) },
    recorded: () => ledger.rows({}).map(row => [row.host, row.dedupeKey])
  }
}

describe('chat usage: a chat moved between Skitarii and Antigravity', () => {
  it('records the OMP requests that finished during a slow read, though the chat is on Antigravity once its exit is collected', async () => {
    const r = movedRig()
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    r.store.set(ON_OMP.id, ON_OMP)
    r.requests(1)
    r.guiExit(ON_OMP)
    await vi.waitFor(() => expect(r.read).toHaveBeenCalledTimes(1))
    r.requests(3)
    r.guiExit(ON_OMP)
    r.store.set(ON_OMP.id, ON_ANTIGRAVITY)
    r.release()
    await vi.waitFor(() => expect(r.recorded()).toEqual(rowsOf(3)))
    expect(r.warnings).toEqual([])
    await chats.dispose()
  })

  it('records each OMP request once over a move to Antigravity and back, and nothing for the Antigravity turns', async () => {
    const r = movedRig()
    r.release()
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    r.requests(2)
    for (const [record, count] of [[ON_OMP, 2], [ON_ANTIGRAVITY, 2], [BACK_ON_OMP, 3], [ON_ANTIGRAVITY, 3]] as const) {
      const reads = r.read.mock.calls.length
      r.requests(count)
      r.store.set(ON_OMP.id, record)
      r.guiExit(record)
      await vi.waitFor(() => expect(r.read.mock.calls.length).toBe(reads + 1))
      await turns()
      expect(r.recorded()).toEqual(rowsOf(count))
    }
    await chats.dispose()
  })
})

describe('chat usage: a chat that only ever ran on Antigravity', () => {
  it('reads and records nothing', async () => {
    const r = movedRig()
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    const antigravity = chatOf('agy', TRACKED, { agent: 'antigravity', sessionId: 'agy-1' })
    r.store.set(antigravity.id, antigravity)
    r.guiExit(antigravity)
    await turns()
    expect(r.read).not.toHaveBeenCalled()
    expect(r.recorded()).toEqual([])
    expect(r.warnings).toEqual([])
    await chats.dispose()
  })
})

/** A reader whose reads wait until it is closed, as the real lane's do, and whose close the test settles. */
function heldReader() {
  const waiting: ((error: Error) => void)[] = []
  let finish = (): void => undefined
  const closed = new Promise<void>(resolve => { finish = resolve })
  const close = vi.fn(async () => {
    for (const reject of waiting.splice(0)) reject(new Error('The session reader stopped.'))
    await closed
  })
  const read = vi.fn(() => new Promise<SessionSample[]>((_resolve, reject) => { waiting.push(reject) }))
  return { reader: { read, close }, finish: () => { finish() } }
}

describe('chat usage: quit during a collect', () => {
  it('closes the reader and disposes the chats at once during a slow read, and resolves when all have settled', async () => {
    const held = heldReader(), chat = chatOf('gui', TRACKED)
    const r = rig({ deps: { reader: held.reader } })
    const quit = idleQuit()
    const chats = startChatUsage(r.deps, quit)
    await turns()
    r.store.set(chat.id, chat)
    r.session(chat)
    r.guiExit(chat)
    await vi.waitFor(() => expect(held.reader.read).toHaveBeenCalledTimes(1))

    let resolved = false
    const disposing = chats.dispose().then(() => { resolved = true })
    expect(r.listening()).toBe(0)
    expect(held.reader.close).toHaveBeenCalledTimes(1)
    expect(quit.dispose).toHaveBeenCalledTimes(1)
    await turns()
    expect(resolved).toBe(false)
    held.finish()
    await disposing
    expect(r.warnings).toEqual([expect.stringContaining('Usage of chat gui could not be read')])
    expect(r.rows).toEqual([])
  })

  it('records nothing more once quit has begun, even for samples already read', async () => {
    let answer = (_samples: SessionSample[]): void => undefined
    const chat = chatOf('gui', TRACKED)
    const r = rig({ read: () => new Promise(resolve => { answer = resolve }) })
    const chats = startChatUsage(r.deps, idleQuit())
    await turns()
    r.store.set(chat.id, chat)
    r.session(chat)
    r.guiExit(chat)
    await vi.waitFor(() => expect(r.read).toHaveBeenCalledTimes(1))
    const disposing = chats.dispose()
    answer([sampleOf('first')])
    await disposing
    await turns()
    expect(r.rows).toEqual([])
  })
})

describe('chat usage: cleanup failures at quit', () => {
  it('logs a usage cleanup that fails, without its text, and still ends the chats', async () => {
    const close = async (): Promise<void> => { throw Object.assign(new Error('private /Users/x'), { code: 'ERR_WORKER' }) }
    const r = rig({ deps: { reader: { read: async () => [], close } } })
    const quit = idleQuit()
    await expect(startChatUsage(r.deps, quit).dispose()).resolves.toBeUndefined()
    expect(quit.dispose).toHaveBeenCalledTimes(1)
    expect(r.warnings).toEqual(['Chat usage did not stop cleanly (ERR_WORKER).'])
  })

  it('passes on a failure to end the chats, after the usage cleanup has settled, and keeps their busy answer', async () => {
    const held = heldReader()
    const r = rig({ deps: { reader: held.reader } })
    const chats = startChatUsage(r.deps, { busy: () => true, dispose: async () => { throw new Error('chats did not end') } })
    expect(chats.busy()).toBe(true)
    let settled = false
    const disposing = chats.dispose().finally(() => { settled = true })
    const failed = expect(disposing).rejects.toThrow('chats did not end')
    await turns()
    expect(settled).toBe(false)
    held.finish()
    await failed
  })
})
