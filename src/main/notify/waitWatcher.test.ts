import { mkdirSync, mkdtempSync, rmSync, watch as watchFolder, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openHumanWait, removeHumanWait } from '../../../resources/skitarii/extension/humanWaitLease'
import { askHuman, publishChannel, questionStore } from '../../core/humanQuestions'
import { noticeStore } from '../../core/notices'
import type { ChatRecord } from '../../shared/agents/chat'
import { DEFAULT_NOTIFICATION_SETTINGS } from '../../shared/desktop/notificationSettings'
import type { ChatRef } from '../agents/chatStore'
import { startTelegram } from '../telegram'
import { createNotifier, type NotifierWindow } from './notifier'
import { startOsChannel } from './osChannel'
import { startWaitWatcher, type WaitWatcherDeps } from './waitWatcher'

const env = vi.hoisted(() => ({ dir: '' }))
// The system's own watch, observed so a test can deliver its event itself.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, watch: vi.fn(actual.watch) }
})
vi.mock('electron', () => ({
  clipboard: { readText: () => '' },
  app: { getPath: () => env.dir },
  safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test', encryptString: Buffer.from, decryptString: (data: Buffer) => data.toString() }
}))

const POLL = 5000
const REPO = join('repos', 'demo')
const CHAT = { folder: REPO, id: 'chat-a' }
/** This process's pid stands for the hosted chat's: a marker is only read while its process lives. */
const PID = process.pid
const ID = '0b0e6f5e-0000-4000-8000-000000000001'

let home: string
let stops: Array<() => void>

beforeEach(() => {
  // The polls are faked and driven by the tests: the system's folder events can be late or lost.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  home = env.dir = mkdtempSync(join(tmpdir(), 'wait-watcher-'))
  stops = []
})

afterEach(() => {
  for (const stop of stops.reverse()) stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  rmSync(home, { recursive: true, force: true })
})

function watch(overrides: Partial<WaitWatcherDeps> & { pid?: number; hosted?: ChatRef } = {}) {
  const { pid = PID, hosted = CHAT, ...deps } = overrides
  const stop = startWaitWatcher({
    home, processes: () => [{ chat: hosted, pid }], chat: () => ({ title: 'Docs worker' }) as ChatRecord,
    parents: async () => new Map(), ...deps
  })
  stops.push(stop)
  return stop
}

function marker(id: string, content = String(PID)): void {
  const directory = join(home, 'human-questions', 'active-waits')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, id), content)
}

function rows(): unknown[] {
  const db = noticeStore(home)
  try { return db.all('SELECT repo, category, key, title, body, chatId, telegram FROM notices ORDER BY rowid') } finally { db.close() }
}

const chatNotice = { repo: REPO, category: 'agent_question', key: `wait:${ID}`, title: 'Docs worker is waiting for you', body: '', chatId: 'chat-a', telegram: 'skipped' }
/** Runs periodic scans until the notice is there. */
const noticed = () => vi.waitFor(async () => {
  await vi.advanceTimersByTimeAsync(POLL)
  expect(rows()).toHaveLength(1)
}, { timeout: 5_000 })
/** Lets the folder watch report and every lookup finish, then runs one periodic scan. */
async function rescan(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 50))
  await vi.advanceTimersByTimeAsync(POLL)
}

describe('startWaitWatcher', () => {
  it("queues one notice on the chat of a marker's pid, once across rescans and restarts", async () => {
    const stop = watch()
    stops.push(openHumanWait(home, ID, () => {}))
    await noticed()
    await rescan()
    stop()
    watch()
    await rescan()
    expect(rows()).toEqual([chatNotice])
  })

  it("reads a marker on the folder watch's event, without waiting for a scan", async () => {
    watch()
    marker(ID)
    const onEvent = (vi.mocked(watchFolder).mock.calls.at(-1) as unknown[])[2] as () => void
    onEvent()
    await new Promise(resolve => setImmediate(resolve))
    expect(rows()).toEqual([chatNotice])
  })

  it('finds a marker already there when it starts, and one the pid is not written to yet on a later scan', async () => {
    marker(ID, '')
    watch()
    expect(rows()).toEqual([])
    marker(ID)
    await noticed()
    expect(rows()).toEqual([chatNotice])
  })

  it('names a chat without a folder by no folder', async () => {
    watch({ hosted: { folder: null, id: 'chat-a' } })
    marker(ID)
    await noticed()
    expect(rows()).toEqual([{ ...chatNotice, repo: '' }])
  })

})

describe('startWaitWatcher: a pid a launcher shim started', () => {
  it('finds the chat through the parents of a pid a launcher shim started', async () => {
    const parents = vi.fn(async () => new Map([[PID, 70], [70, 4242]]))
    watch({ pid: 4242, parents })
    marker(ID)
    await noticed()
    await rescan()
    expect(rows()).toEqual([chatNotice])
    expect(parents).toHaveBeenCalledOnce()
  })

  it('reads the real process table for an unmatched pid', async () => {
    watch({ pid: process.ppid, parents: undefined })
    marker(ID)
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(POLL)
      expect(rows()).toEqual([chatNotice])
    }, { timeout: 20_000 })
  }, 30_000)

})

describe('startWaitWatcher: a wait of no hosted chat, and markers that go', () => {
  it("gives an unknown pid its question's folder and a generic title", async () => {
    const db = questionStore(home)
    try { db.run('INSERT INTO questions(id,repo,question,state,created) VALUES (?,?,?,?,?)', ID, REPO, 'Why?', 'wait_queued', Date.now()) } finally { db.close() }
    watch({ pid: 4242 })
    marker(ID)
    await noticed()
    await rescan()
    expect(rows()).toEqual([{ ...chatNotice, title: 'An agent is waiting for you', chatId: null }])
  })

  it('looks once more for an unknown pid with no question, then names no folder', async () => {
    marker(ID)
    watch({ pid: 4242 })
    await new Promise(resolve => setImmediate(resolve))
    expect(rows()).toEqual([])
    removeHumanWait(home, ID)
    await rescan()
    expect(rows()).toEqual([{ ...chatNotice, repo: '', title: 'An agent is waiting for you', chatId: null }])
  })

  it('keeps the notice of a marker removed right after it was read', async () => {
    watch({ pid: 4242, parents: async () => { removeHumanWait(home, ID); return new Map([[PID, 4242]]) } })
    marker(ID)
    await noticed()
    expect(rows()).toEqual([chatNotice])
  })

  it('ignores the marker of a process that has ended', async () => {
    watch()
    marker(ID, '999999999')
    await rescan()
    expect(rows()).toEqual([])
  })
})

/** A paired Telegram bot, the OS channel and the watcher over one home, as the app runs them. */
function desktop() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const sent: string[] = [], shown: string[] = []
  writeFileSync(join(home, 'telegram.enc'), JSON.stringify({ token: 'test-only', enabled: true, chat: 17, offset: 0, since: '' }))
  vi.stubGlobal('fetch', async (url: string, options: { body: string }) => {
    if (url.endsWith('sendMessage')) sent.push((JSON.parse(options.body) as { text: string }).text)
    return { ok: true, json: async () => ({ ok: true, result: url.endsWith('getUpdates') ? [] : { message_id: 1 } }) }
  })
  class Shown {
    static isSupported(): boolean { return true }
    constructor(readonly options: { title: string }) {}
    on(): this { return this }
    show(): void { shown.push(this.options.title) }
  }
  const notifier = createNotifier({
    Notification: Shown, windows: () => [] as NotifierWindow[], settings: () => DEFAULT_NOTIFICATION_SETTINGS,
    push: vi.fn(), logger: { info: vi.fn() }, now: () => Date.now()
  })
  stops.push(startTelegram({ handle: vi.fn() } as unknown as IpcMain, home), startOsChannel(home, notifier))
  return { sent, shown }
}

async function ticks(): Promise<void> {
  await rescan()
  await rescan()
}

describe('a terminal wait on both channels', () => {
  it.each(['the watcher reads the marker first', 'ask_human is first'])('alerts the OS once and Telegram once when %s', async order => {
    const { sent, shown } = desktop()
    const marked = order === 'the watcher reads the marker first'
    if (marked) watch()
    marker(ID)
    if (marked) await noticed()
    askHuman(home, REPO, 'Which branch?', ID)
    if (!marked) watch()
    await ticks()
    expect(shown).toEqual(['Docs worker is waiting for you'])
    expect(sent).toEqual(['demo\n\nWhich branch?'])
  })

  it('alerts the OS once and sends nothing on Telegram when ask_human is refused', async () => {
    const { sent, shown } = desktop()
    watch()
    marker(ID)
    await noticed()
    const db = questionStore(home)
    try { publishChannel(db, false) } finally { db.close() }
    expect(() => askHuman(home, REPO, 'Which branch?', ID)).toThrow('Telegram is unavailable')
    removeHumanWait(home, ID)
    await ticks()
    expect(shown).toEqual(['Docs worker is waiting for you'])
    expect(sent).toEqual([])
  })
})
