import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askHuman, noticesAvailable, publishChannel, questionStore } from '../../core/humanQuestions'
import { enqueueNotice, noticeStore } from '../../core/notices'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import { logger } from '../logger'
import { createNotifier, type NotifierWindow } from './notifier'
import { startOsChannel } from './osChannel'

const REPO = join('repos', 'demo')
const EPIC = 'ep_01j0000000000000000000000e'
const CARD = 'kc_01j0000000000000000000000c'
const POLL = 5000
const HOUR = 60 * 60 * 1000

let home: string
let stop: (() => void) | undefined
let shown: Array<{ title: string; body: string }>
/** Reports each handed-over notification as failed, in the order they were handed over. */
let failures: Array<() => void>
let supported: boolean
let focused: boolean
let settings: NotificationSettings

class FakeNotification {
  static isSupported(): boolean { return supported }
  constructor(readonly options: { title: string; body: string; silent: boolean }) {}
  on(event: string, listener: (event: unknown, error: string) => void): this {
    if (event === 'failed') failures.push(() => listener({}, 'refused'))
    return this
  }
  show(): void { shown.push({ title: this.options.title, body: this.options.body }) }
}

function start() {
  const window = { isDestroyed: () => false, isFocused: () => focused } as unknown as NotifierWindow
  const notifier = createNotifier({
    Notification: FakeNotification, windows: () => [window], settings: () => settings, push: vi.fn(),
    logger: { info: vi.fn() }, now: () => Date.now()
  })
  const notify = vi.spyOn(notifier, 'notify')
  stop = startOsChannel(home, notifier)
  return notify
}

function queue(category: string, ids: { epicId?: string; cardId?: string; key?: string } = {}): string {
  const db = noticeStore(home)
  try {
    return enqueueNotice(db, { repo: REPO, source: 'workflow', category, title: `A ${category}`, body: 'demo', ...ids })
  } finally { db.close() }
}

function rows(): string[] {
  const db = noticeStore(home)
  try { return db.all<{ os: string }>('SELECT os FROM notices ORDER BY created, rowid').map(row => row.os) } finally { db.close() }
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1) })
  home = mkdtempSync(join(tmpdir(), 'os-channel-'))
  shown = []
  failures = []
  supported = true
  focused = false
  settings = structuredClone(DEFAULT_NOTIFICATION_SETTINGS)
})

afterEach(() => {
  stop?.()
  stop = undefined
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

describe('startOsChannel: what it hands over', () => {
  it.each([
    ['checkpoint_ready', { epicId: EPIC }, { kind: 'checkpoint', folder: REPO, epicId: EPIC }],
    ['run_failed', { epicId: EPIC }, { kind: 'epic', folder: REPO, epicId: EPIC }],
    ['retries_exhausted', { epicId: EPIC }, { kind: 'epic', folder: REPO, epicId: EPIC }],
    ['card_review', { cardId: CARD }, { kind: 'card', folder: REPO, cardId: CARD }],
    ['agent_notice', {}, { kind: 'folder', folder: REPO }],
    // Rows an older process inserted carry no ids.
    ['checkpoint_ready', {}, { kind: 'folder', folder: REPO }],
    ['run_failed', {}, { kind: 'folder', folder: REPO }],
    ['card_review', {}, { kind: 'folder', folder: REPO }]
  ])('hands a %s notice with %o to the notifier once, landing on %o', (category, ids, target) => {
    const id = queue(category, ids)
    const notify = start()
    vi.advanceTimersByTime(POLL * 3)

    expect(notify.mock.calls).toEqual([[{ kind: category, key: `notice:${id}`, title: `A ${category}`, body: 'demo', target, onFailed: expect.any(Function) }]])
    expect(shown).toEqual([{ title: `A ${category}`, body: 'demo' }])
    expect(rows()).toEqual(['sent'])
  })

})

describe('startOsChannel: the switches and targets of waiting agents', () => {
  it.each([
    ['approval_needed', 'approval_needed'], ['question', 'question'], ['agent_question', 'question']
  ] as const)('shows a %s notice under the %s switch', (category, event) => {
    settings.events[event] = false
    queue(category)
    start()
    vi.advanceTimersByTime(POLL)
    expect(rows()).toEqual(['skipped'])

    settings.events[event] = true
    queue(category)
    vi.advanceTimersByTime(POLL)
    expect(shown).toHaveLength(1)
  })

  it.each([
    [{ repo: REPO, chatId: 'chat-a', threadId: 't-1', promptId: 'p-1' }, { kind: 'chat', folder: REPO, chatId: 'chat-a', threadId: 't-1', promptId: 'p-1' }],
    [{ repo: '', chatId: 'chat-a' }, { kind: 'chat', folder: null, chatId: 'chat-a' }],
    [{ repo: '' }, undefined]
  ])('lands a notice stored with %o on %o', (ids, target) => {
    const db = noticeStore(home)
    try { enqueueNotice(db, { source: 'workflow', category: 'agent_question', title: 'Waiting', body: '', ...ids }) } finally { db.close() }
    const notify = start()
    expect(notify.mock.calls[0]![0].target).toStrictEqual(target)
  })
})

describe('startOsChannel: later ticks', () => {
  it('shows one alert for an ask_human question, however many ticks follow', () => {
    const db = questionStore(home)
    try { publishChannel(db, true) } finally { db.close() }
    askHuman(home, REPO, 'Which branch?')
    const notify = start()
    vi.advanceTimersByTime(POLL * 3)

    expect(shown).toEqual([{ title: 'An agent needs your answer', body: 'demo' }])
    expect(notify.mock.calls[0]![0].target).toEqual({ kind: 'folder', folder: REPO })
  })

  it('takes a notice queued after it started on a later tick', () => {
    const notify = start()
    queue('agent_notice')
    vi.advanceTimersByTime(POLL * 2)

    expect(notify).toHaveBeenCalledTimes(1)
    expect(rows()).toEqual(['sent'])
  })

  // A ticket out of attempts again after a granted retry queues its key again.
  it('shows two notices with the same key queued within 10 minutes', () => {
    start()
    queue('retries_exhausted', { epicId: EPIC, key: 'exhausted:rn_1:DM-9' })
    vi.advanceTimersByTime(POLL)
    queue('retries_exhausted', { epicId: EPIC, key: 'exhausted:rn_1:DM-9' })
    vi.advanceTimersByTime(POLL)

    expect(rows()).toEqual(['sent', 'sent'])
    expect(shown).toHaveLength(2)
  })

})

describe('startOsChannel: what is not shown again or at all', () => {
  it('never shows a notice an earlier run claimed and did not finish', () => {
    queue('agent_notice')
    const db = noticeStore(home)
    try { db.run("UPDATE notices SET os='sending'") } finally { db.close() }
    const notify = start()
    vi.advanceTimersByTime(POLL * 2)

    expect(notify).not.toHaveBeenCalled()
    expect(rows()).toEqual(['delivery_unknown'])
  })

})

describe('startOsChannel: failures, focus and settings', () => {
  it('marks a notice the OS later reports as failed, and never hands it over again', () => {
    queue('agent_notice')
    queue('agent_notice')
    const notify = start()
    failures[0]!()
    vi.advanceTimersByTime(POLL * 2)

    expect(rows()).toEqual(['failed', 'sent'])
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('ignores a failure reported after it stopped', () => {
    queue('agent_notice')
    start()
    stop!()
    stop = undefined

    expect(() => failures[0]!()).not.toThrow()
    expect(rows()).toEqual(['sent'])
  })

  it.each([
    ['the window is focused', () => { focused = true }],
    ['its event is turned off', () => { settings.events.run_failed = false }]
  ])('marks a run_failed notice skipped and shows nothing when %s', (_, arrange) => {
    arrange()
    queue('run_failed', { epicId: EPIC })
    start()

    expect(rows()).toEqual(['skipped'])
    expect(shown).toEqual([])
  })

  it('marks a category without a switch skipped and goes on', () => {
    queue('from_a_newer_version')
    queue('agent_notice')
    start()

    expect(rows()).toEqual(['skipped', 'sent'])
    expect(shown).toHaveLength(1)
  })

  it('expires a notice older than an hour and shows a younger one', () => {
    queue('agent_notice')
    vi.setSystemTime(Date.now() + 1)
    queue('agent_notice')
    vi.setSystemTime(Date.now() + HOUR)
    start()

    expect(rows()).toEqual(['expired', 'sent'])
    expect(shown).toHaveLength(1)
  })

})

describe('startOsChannel: the channel heartbeat', () => {
  it('publishes the channel while it runs and withdraws it when stopped', () => {
    start()
    vi.advanceTimersByTime(5 * 60_000)
    expect(noticesAvailable(home)).toBe(true)

    stop!()
    stop = undefined
    expect(noticesAvailable(home)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('publishes no channel and marks notices unsupported on a system without notifications', () => {
    supported = false
    queue('agent_notice')
    start()

    expect(noticesAvailable(home)).toBe(false)
    expect(rows()).toEqual(['unsupported'])
  })

  it('keeps ticking after a notification that cannot be shown, without showing it again', () => {
    const notify = start()
    notify.mockImplementationOnce(() => { throw new Error('no notification server') })
    queue('agent_notice')
    queue('agent_notice')
    vi.advanceTimersByTime(POLL * 2)

    expect(notify).toHaveBeenCalledTimes(2)
    expect(rows()).toEqual(['sending', 'sent'])
  })

  it('logs a lasting failure once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const notify = start()
    notify.mockImplementation(() => { throw new Error('no notification server') })
    queue('agent_notice')
    queue('agent_notice')
    vi.advanceTimersByTime(POLL * 2)

    expect(notify).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
