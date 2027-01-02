import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from './errors'
import { openDatabase, type Db } from './db/database'
import { askHuman, publishChannel, publishOsChannel, questionStore, telegramAvailable, upgradeNotices } from './humanQuestions'
import { enqueueNotice, noticeStore, notifyHuman } from './notices'

const REPO = '/repos/a'
const NOW = Date.UTC(2027, 0, 1, 12)
const DAY = 24 * 60 * 60 * 1000
const GRANT = `dmg_${'a1'.repeat(10)}`
const NO_CHANNEL = 'No notification channel is available. Leave the update in the conversation.'

let home: string

function setChannel(enabled: boolean): void {
  const db = questionStore(home)
  try { publishChannel(db, enabled) } finally { db.close() }
}

function stored(): Array<{ title: string; body: string; key: string | null; source: string; category: string }> {
  const db = noticeStore(home)
  try { return db.all('SELECT title, body, key, source, category FROM notices ORDER BY created, id') } finally { db.close() }
}

function refusal(run: () => unknown): { code: string; message: string } | undefined {
  try { run(); return undefined } catch (error) {
    if (error instanceof DomainError) return { code: error.code, message: error.message }
    throw error
  }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'notices-'))
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  setChannel(true)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

describe('notify_human masking', () => {
  // A token split by any of these must be rejoined before masking, so nothing readable is stored.
  it.each([
    ['a control character', '\u0007'],
    ['a CSI sequence', '\u001b[31m'],
    ['a C1 CSI sequence', '\u009b31m'],
    ['an OSC sequence ended by BEL', '\u001b]0;x\u0007'],
    ['an OSC sequence ended by ESC backslash', '\u001b]0;x\u001b\\'],
    ['a C1 OSC sequence ended by C1 ST', '\u009d0;x\u009c'],
    ['a DCS sequence', '\u001bPq\u001b\\'],
    ['a C1 DCS sequence', '\u0090q\u009c'],
    ['an SOS sequence', '\u001bXx\u001b\\'],
    ['a C1 SOS sequence', '\u0098x\u009c'],
    ['a PM sequence', '\u001b^x\u001b\\'],
    ['a C1 PM sequence', '\u009ex\u009c'],
    ['an APC sequence', '\u001b_x\u001b\\'],
    ['a C1 APC sequence', '\u009fx\u009c'],
    ['a two-character escape', '\u001bM'],
    ['a charset escape', '\u001b(B'],
    ['a bidi override', '\u202e'],
    ['a bidi isolate', '\u2066'],
    ['a zero-width space', '\u200b'],
    ['a soft hyphen', '\u00ad'],
    ['a left-to-right mark', '\u200e'],
    ['a byte order mark', '\ufeff'],
    ['a word joiner', '\u2060'],
    ['a combining grapheme joiner', '\u034f'],
    ['a variation selector', '\ufe0f'],
    ['several invisible characters in a row', '\u200b\u00ad\u{e0061}\u2060'],
    ['invisible characters around a control character', '\u200b\u0007\u00ad']
  ])('masks a token that %s splits', (_name, split) => {
    notifyHuman(home, REPO, { title: 'Key', body: `Key dmg_${'a1'.repeat(4)}${split}${'a1'.repeat(6)} rotated` })
    expect(stored()[0]?.body).toBe('Key [grant token masked] rotated')
  })
})

describe('notify_human invisible characters outside ASCII', () => {
  it.each([
    ['a family emoji', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'],
    ['a keycap', '1\ufe0f\u20e3'],
    ['a Persian zero-width non-joiner', '\u0645\u06cc\u200c\u0631\u0648\u0645']
  ])('keeps %s as written', (_name, text) => {
    notifyHuman(home, REPO, { title: 'Done', body: `ok ${text} ok` })
    expect(stored()[0]?.body).toBe(`ok ${text} ok`)
  })
})

describe('notify_human', () => {
  it('queues a notice and stores the grant token masked', () => {
    const result = notifyHuman(home, REPO, { title: 'v1 released', body: `Installer ready, token ${GRANT}`, key: 'release:v1' })
    expect(result.state).toBe('queued')
    expect(stored()).toEqual([{ title: 'v1 released', body: 'Installer ready, token [grant token masked]', key: 'release:v1', source: 'agent', category: 'agent_notice' }])
  })

  it('strips bidi overrides and collapses whitespace in the title', () => {
    notifyHuman(home, REPO, { title: 'v1\u202e  released\u2069', body: 'Ready' })
    expect(stored()[0]?.title).toBe('v1 released')
  })

  it('bounds the stored title and body', () => {
    notifyHuman(home, REPO, { title: 'T'.repeat(200), body: 'B'.repeat(900) })
    expect(stored()[0]).toMatchObject({ title: 'T'.repeat(80), body: 'B'.repeat(500) })
  })

  it.each([
    ['a grant token', `dmg_${'a1'.repeat(32)}`],
    ['a claim token', `at_${'01j8z3k5m7n9p2q4r6s8t0v1w2'}.${'Zk9_aB3dEf7-Hj2LmN5pQr8'}`]
  ])('refuses a key holding %s without repeating it, and stores nothing', (_name, token) => {
    const refused = refusal(() => notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready', key: `release:${token}` }))
    expect(refused).toEqual({ code: 'invalid_input', message: 'A notice key cannot hold a claim or grant token.' })
    expect(stored()).toEqual([])
  })

  it.each(['release:v0.137.0', 'epic_complete:ep_01m3txs8c4mvznc219cqssvdvd'])('queues a notice under the key %s', (key) => {
    expect(notifyHuman(home, REPO, { title: 'Delivered', body: 'Ready', key }).state).toBe('queued')
    expect(stored()[0]?.key).toBe(key)
  })

  it('answers a repeated key with the first notice and stores no second row', () => {
    const first = notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready', key: 'release:v1' })
    const again = notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready', key: 'release:v1' })
    expect(again).toEqual({ noticeId: first.noticeId, state: 'duplicate' })
    expect(stored()).toHaveLength(1)
  })

  it('sends a repeated key again once 24 hours have passed', () => {
    notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready', key: 'release:v1' })
    vi.spyOn(Date, 'now').mockReturnValue(NOW + DAY + 1)
    setChannel(true)
    expect(notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready', key: 'release:v1' }).state).toBe('queued')
    expect(stored()).toHaveLength(2)
  })
})

describe('notify_human limits', () => {
  it('refuses the seventh agent notice within an hour and stores no row', () => {
    for (let index = 0; index < 6; index++) notifyHuman(home, REPO, { title: `Milestone ${index}`, body: 'Done' })
    expect(refusal(() => notifyHuman(home, REPO, { title: 'Milestone 6', body: 'Done' }))).toMatchObject({ code: 'capacity_exceeded' })
    expect(stored()).toHaveLength(6)
  })

  it('answers a duplicate key even when the hourly cap is reached', () => {
    const first = notifyHuman(home, REPO, { title: 'Release', body: 'Done', key: 'release:v1' })
    for (let index = 0; index < 5; index++) notifyHuman(home, REPO, { title: `Milestone ${index}`, body: 'Done' })
    expect(notifyHuman(home, REPO, { title: 'Release', body: 'Done', key: 'release:v1' })).toEqual({ noticeId: first.noticeId, state: 'duplicate' })
  })

  it('refuses a notice when no channel is available and stores nothing', () => {
    setChannel(false)
    expect(refusal(() => notifyHuman(home, REPO, { title: 'v1 released', body: 'Ready' }))).toEqual({ code: 'operation_unavailable', message: NO_CHANNEL })
    expect(stored()).toEqual([])
  })

  it('refuses a notice that is empty once control characters are removed', () => {
    expect(refusal(() => notifyHuman(home, REPO, { title: '\u0007', body: 'Ready' }))).toMatchObject({ code: 'invalid_input' })
    expect(stored()).toEqual([])
  })

  it('exempts workflow notices from the agent cap', () => {
    const db = noticeStore(home)
    try {
      for (let index = 0; index < 8; index++) enqueueNotice(db, { repo: REPO, source: 'workflow', category: 'epic_delivered', title: `Epic ${index}`, body: 'Done' })
    } finally { db.close() }
    expect(stored()).toHaveLength(8)
    expect(notifyHuman(home, REPO, { title: 'Release', body: 'Done' }).state).toBe('queued')
  })
})

function withStore<T>(run: (db: Db) => T): T {
  const db = questionStore(home)
  try { return run(db) } finally { db.close() }
}

const states = (): Array<{ telegram: string; os: string }> => withStore(db => db.all('SELECT telegram, os FROM notices ORDER BY created, rowid'))

describe('the os channel', () => {
  it('queues notify_human with Telegram unpaired and only the OS heartbeat, but takes no question', () => {
    setChannel(false)
    withStore(db => publishOsChannel(db, true))

    expect(notifyHuman(home, REPO, { title: 'Released', body: 'v1 is out' })).toMatchObject({ state: 'queued' })
    expect(telegramAvailable(home)).toBe(false)
    expect(refusal(() => askHuman(home, REPO, 'Which colour?'))?.code).toBe('operation_unavailable')
  })

  it.each([
    ['withdrawn', (db: Db) => publishOsChannel(db, false)],
    ['a minute old', () => { vi.mocked(Date.now).mockReturnValue(NOW + 60_000) }]
  ])('refuses notify_human once the OS heartbeat is %s', (_, stop) => {
    setChannel(false)
    withStore(db => publishOsChannel(db, true))
    withStore(stop)

    expect(refusal(() => notifyHuman(home, REPO, { title: 'Released', body: 'v1 is out' }))).toEqual({ code: 'operation_unavailable', message: NO_CHANNEL })
  })

  it('cancels only the Telegram side of a queued notice when Telegram is published disabled, so pairing later sends no backlog', () => {
    notifyHuman(home, REPO, { title: 'Released', body: 'v1 is out' })
    setChannel(false)
    setChannel(true)

    expect(states()).toEqual([{ telegram: 'cancelled', os: 'queued' }])
  })
})

/** The notices table exactly as v0.137.0 created it, with rows its app had not yet handled. */
function oldStore(): string {
  rmSync(home, { recursive: true, force: true })
  mkdirSync(join(home, 'human-questions'), { recursive: true })
  const path = join(home, 'human-questions', 'questions.sqlite')
  const db = openDatabase(path)
  db.exec(`CREATE TABLE notices (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('agent','workflow')),
      category TEXT NOT NULL, key TEXT, title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
      telegram TEXT NOT NULL DEFAULT 'queued', message INTEGER
    )`)
  oldInsert(db, 'first')
  oldInsert(db, 'second')
  db.close()
  return path
}

/** v0.137.0's own insert. */
function oldInsert(db: Db, id: string): void {
  db.run('INSERT INTO notices(id,repo,source,category,key,title,body,created) VALUES (?,?,?,?,?,?,?,?)',
    id, REPO, 'workflow', 'run_failed', null, 'Run failed', 'a', NOW)
}

describe('upgrading a v0.137.0 notices table', () => {
  it('keeps its queued rows for Telegram, never alerts them on the OS, and queues what an old process inserts later', () => {
    const path = oldStore()
    const old = openDatabase(path)
    withStore(() => undefined)
    oldInsert(old, 'third')
    old.close()

    expect(withStore(db => db.all('SELECT id, telegram, os, epicId, cardId, chatId FROM notices ORDER BY id'))).toEqual([
      { id: 'first', telegram: 'queued', os: 'skipped', epicId: null, cardId: null, chatId: null },
      { id: 'second', telegram: 'queued', os: 'skipped', epicId: null, cardId: null, chatId: null },
      { id: 'third', telegram: 'queued', os: 'queued', epicId: null, cardId: null, chatId: null }
    ])
  })

  it('changes nothing for an opener that lost the race, and keeps what was queued in between', () => {
    const path = oldStore()
    const waiting = openDatabase(path)
    const raced: Db = {
      path,
      get: waiting.get.bind(waiting),
      all: waiting.all.bind(waiting),
      run: waiting.run.bind(waiting),
      exec: waiting.exec.bind(waiting),
      inTransaction: waiting.inTransaction.bind(waiting),
      close: waiting.close.bind(waiting),
      tx: (fn, mode) => {
        // The other opener takes the write lock first, upgrades, and queues a notice.
        withStore(db => oldInsert(db, 'third'))
        return waiting.tx(fn, mode)
      }
    }

    upgradeNotices(raced)
    waiting.close()

    expect(states().map(row => row.os)).toEqual(['skipped', 'skipped', 'queued'])
  })
})
