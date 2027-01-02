import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../../core/db/database'
import { migrate } from '../../core/db/migrations'
import { noticeStore } from '../../core/notices'
import { bindForge, FORGE_POINTER } from '../../core/repo/forgeBinding'
import { resolveLayout } from '../../core/repo/layout'
import type { KanbanCardView } from '../../shared/domain/kanban'
import type { EpicDetailView, EventView } from '../../shared/domain/views'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { startAttentionFeed } from './attentionFeed'

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../logger', () => ({ logger: { warn } }))

const POLL = 5000

type Workspace = Pick<ProjectWorkspace, 'listEvents' | 'getEpic' | 'getKanbanCard'>

/** A tracked folder: its store's event log on disk, and a stub of its workspace that serves the same events. */
interface Folder {
  path: string
  events: EventView[]
  epicTitle: string
  /** Fails `listEvents`. */
  broken: boolean
  /** Reads of an epic title that fail before one succeeds. */
  titleFailures: number
  /** How many times the feed asked for this folder's workspace. */
  opened: number
  dbFile: string
  append(kind: string, payload?: Record<string, unknown>, ids?: { epicId?: string | null; runId?: string | null }): void
  /** Replaces the store's log with an empty one at `dbFile`. */
  createStore(dbFile?: string): void
  workspace: Workspace
}

let root: string
let home: string
let stop: (() => void) | undefined

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'attention-')))
  home = join(root, 'home')
  vi.useFakeTimers()
  warn.mockClear()
})

afterEach(() => {
  stop?.()
  stop = undefined
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

function createFolder(name: string, options: { store?: boolean } = {}): Folder {
  const path = join(root, name)
  mkdirSync(path)
  const folder = {
    path,
    events: [] as EventView[],
    epicTitle: 'Notifications',
    broken: false,
    titleFailures: 0,
    opened: 0,
    dbFile: resolveLayout(path).dbFile,
    createStore(dbFile = folder.dbFile) {
      folder.dbFile = dbFile
      folder.events = []
      for (const suffix of ['', '-wal', '-shm']) rmSync(dbFile + suffix, { force: true })
      mkdirSync(dirname(dbFile), { recursive: true })
      const db = openDatabase(dbFile, { synchronous: 'off' })
      migrate(db)
      db.close()
    },
    append(kind: string, payload: Record<string, unknown> = {}, ids: { epicId?: string | null; runId?: string | null } = {}) {
      const db = openDatabase(folder.dbFile, { synchronous: 'off' })
      const at = '2027-01-01T00:00:00.000Z'
      const event = { kind, epicId: 'ep_1', runId: 'rn_1', ticketId: null, sessionId: null, payload, ...ids }
      const { lastInsertRowid } = db.run('INSERT INTO events (at, kind, epic_id, run_id, payload_json) VALUES (?, ?, ?, ?, ?)',
        at, kind, event.epicId, event.runId, JSON.stringify(payload))
      db.close()
      folder.events.push({ seq: lastInsertRowid, at, ...event })
    }
  } as Folder
  folder.workspace = {
    listEvents: async ({ sinceSeq = 0, limit = 200 }) => {
      if (folder.broken) throw new Error('store unavailable')
      const events = folder.events.filter(event => event.seq > sinceSeq).slice(0, limit)
      return { events, cursor: events.at(-1)?.seq ?? sinceSeq }
    },
    getEpic: async () => {
      if (folder.titleFailures > 0) {
        folder.titleFailures -= 1
        throw new Error('not found')
      }
      return { title: folder.epicTitle } as EpicDetailView
    },
    getKanbanCard: async ({ cardId }) => ({ id: cardId, key: 'DM-7', title: 'Fix the upload test' }) as KanbanCardView
  }
  if (options.store !== false) folder.createStore()
  return folder
}

/** Starts the feed over the folders and lets its first pass, the baseline, finish. */
async function start(...folders: Folder[]): Promise<void> {
  stop = startAttentionFeed({
    folders: () => folders.map(folder => folder.path),
    workspace: path => {
      const folder = folders.find(candidate => candidate.path === path)!
      folder.opened += 1
      return folder.workspace
    },
    home
  })
  await vi.advanceTimersByTimeAsync(0)
}

const nextPoll = (): Promise<unknown> => vi.advanceTimersByTimeAsync(POLL)

function notices(): Record<string, unknown>[] {
  const db = noticeStore(home)
  try {
    return db.all('SELECT repo, source, category, key, title, body FROM notices ORDER BY rowid')
  } finally { db.close() }
}

const keys = (): unknown[] => notices().map(row => row['key'])

describe('startAttentionFeed', () => {
  it('never replays the history it found on first sight', async () => {
    const alpha = createFolder('alpha')
    for (let revision = 1; revision <= 50; revision++) alpha.append('report.submitted', { sprintId: 'sp_1', reportRevision: revision })

    await start(alpha)
    await nextPoll()
    await nextPoll()

    expect(notices()).toEqual([])
    expect(alpha.opened).toBe(0)
  })

  it('queues one workflow notice for each of the four kinds, and none again on later polls', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('report.submitted', { sprintId: 'sp_1', reportRevision: 2 })
    alpha.append('run.failed', { reason: 'ticket_failed:DM-9' })
    alpha.append('run.paused', { reason: 'ticket_failed:DM-9' })
    alpha.append('kanban.submitted', { cardId: 'kc_1', key: 'DM-7', attemptId: 'ka_1' }, { epicId: null, runId: null })
    await nextPoll()
    await nextPoll()

    const common = { repo: alpha.path, source: 'workflow', body: 'alpha' }
    expect(notices()).toEqual([
      { ...common, category: 'checkpoint_ready', key: 'checkpoint:rn_1:sp_1:2', title: 'Checkpoint ready: Notifications' },
      { ...common, category: 'run_failed', key: 'run_failed:rn_1', title: 'Run failed: Notifications' },
      { ...common, category: 'retries_exhausted', key: 'exhausted:rn_1:DM-9', title: 'DM-9 used all its attempts: Notifications' },
      { ...common, category: 'card_review', key: 'card_review:ka_1', title: 'Ready for review: DM-7 Fix the upload test' }
    ])
    // What the OS alert's click lands on.
    const db = noticeStore(home)
    try {
      expect(db.all('SELECT category, epicId, cardId FROM notices ORDER BY rowid')).toEqual([
        { category: 'checkpoint_ready', epicId: 'ep_1', cardId: null },
        { category: 'run_failed', epicId: 'ep_1', cardId: null },
        { category: 'retries_exhausted', epicId: 'ep_1', cardId: null },
        { category: 'card_review', epicId: null, cardId: 'kc_1' }
      ])
    } finally { db.close() }
  })
})

describe('startAttentionFeed on a ticket out of attempts', () => {
  it('queues one notice for a run left running, and none again on later passes', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('ticket.retries_exhausted', { key: 'DM-9' })
    await nextPoll()
    await nextPoll()
    await nextPoll()

    expect(notices()).toEqual([
      { repo: alpha.path, source: 'workflow', body: 'alpha', category: 'retries_exhausted', key: 'exhausted:rn_1:DM-9', title: 'DM-9 used all its attempts: Notifications' }
    ])
  })

  it('queues exactly one notice for a run the ticket paused', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('run.paused', { reason: 'ticket_failed:DM-9' })
    await nextPoll()
    await nextPoll()

    expect(keys()).toEqual(['exhausted:rn_1:DM-9'])
  })
})

describe('startAttentionFeed on folders with nothing to tell', () => {
  it('never opens a workspace for a folder that is idle or only has events that call for nothing', async () => {
    const idle = createFolder('idle')
    const busy = createFolder('busy')
    await start(idle, busy)

    busy.append('run.paused', { reason: 'branch_changed' })
    busy.append('run.paused')
    await nextPoll()
    busy.append('run.canceled', { reason: 'ticket_failed:DM-9' })
    busy.append('attempt.progress')
    await nextPoll()
    await nextPoll()

    expect([idle.opened, busy.opened]).toEqual([0, 0])
    expect(notices()).toEqual([])

    busy.append('run.failed')
    await nextPoll()
    await nextPoll()
    expect(busy.opened).toBe(1)
    expect(idle.opened).toBe(0)
    expect(keys()).toEqual(['run_failed:rn_1'])
  })

  it('reads every page of a backlog in one pass', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('run.failed', {}, { runId: 'rn_first' })
    for (let index = 0; index < 200; index++) alpha.append('attempt.progress')
    alpha.append('run.failed', {}, { runId: 'rn_last' })
    await nextPoll()

    expect(keys()).toEqual(['run_failed:rn_first', 'run_failed:rn_last'])
  })
})

describe('startAttentionFeed baselines', () => {
  it('baselines a store that appears later instead of replaying its history', async () => {
    const alpha = createFolder('alpha', { store: false })
    await start(alpha)
    await nextPoll()

    alpha.createStore()
    alpha.append('run.failed', {}, { runId: 'rn_old' })
    await nextPoll()
    expect(notices()).toEqual([])
    expect(warn).not.toHaveBeenCalled()

    alpha.append('run.failed', {}, { runId: 'rn_new' })
    await nextPoll()
    expect(keys()).toEqual(['run_failed:rn_new'])
  })

  it('baselines again when the folder resolves to another store', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    const moved = resolveLayout(alpha.path, { mode: 'db', homeDir: home })
    alpha.createStore(moved.dbFile)
    writeFileSync(moved.projectFile, '{}')
    for (const runId of ['rn_a', 'rn_b', 'rn_c']) alpha.append('run.failed', {}, { runId })
    await nextPoll()
    expect(notices()).toEqual([])

    alpha.append('run.failed', {}, { runId: 'rn_new' })
    await nextPoll()
    expect(keys()).toEqual(['run_failed:rn_new'])
  })

  it('baselines again when the store is replaced by a shorter log', async () => {
    const alpha = createFolder('alpha')
    for (let index = 0; index < 10; index++) alpha.append('attempt.progress')
    await start(alpha)

    alpha.createStore()
    alpha.append('run.failed', {}, { runId: 'rn_old' })
    await nextPoll()
    expect(notices()).toEqual([])

    alpha.append('run.failed', {}, { runId: 'rn_new' })
    await nextPoll()
    expect(keys()).toEqual(['run_failed:rn_new'])
  })
})

describe('startAttentionFeed across folders', () => {
  it('queues an event once for a Forge member and its source that are both tracked', async () => {
    const member = createFolder('member')
    const source = createFolder('source', { store: false })
    writeFileSync(join(source.path, FORGE_POINTER), 'world')
    bindForge(home, source.path, { member: member.path, note: 'world' })
    // As the real pool does, the source's workspace serves its member's store.
    source.workspace = member.workspace
    await start(source, member)

    member.append('run.failed')
    await nextPoll()
    await nextPoll()

    expect(notices().map(row => [row['repo'], row['key']])).toEqual([[source.path, 'run_failed:rn_1']])
  })

  it.each([
    ['its workspace cannot list events', (folder: Folder) => { folder.broken = true }],
    ['its store cannot be read', (folder: Folder) => { writeFileSync(folder.dbFile, 'not a database') }]
  ])('still queues for the next folder when %s, logging the failure once', async (_, damage) => {
    const alpha = createFolder('alpha')
    const beta = createFolder('beta')
    await start(alpha, beta)

    alpha.append('run.failed')
    damage(alpha)
    beta.append('run.failed')
    await nextPoll()
    await nextPoll()

    expect(notices().map(row => [row['repo'], row['key']])).toEqual([[beta.path, 'run_failed:rn_1']])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('startAttentionFeed titles and shutdown', () => {
  it('retries from an unreadable title without queueing the earlier events twice', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('kanban.submitted', { cardId: 'kc_1', attemptId: 'ka_1' })
    alpha.append('run.failed')
    alpha.titleFailures = 1
    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1'])

    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1', 'run_failed:rn_1'])
  })

  it('skips an event whose title stays unreadable for a minute, and queues the ones behind it', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)

    alpha.append('run.failed')
    alpha.append('kanban.submitted', { cardId: 'kc_1', attemptId: 'ka_1' })
    alpha.titleFailures = Infinity
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notices()).toEqual([])

    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1'])
  })

  it('masks a secret planted in an epic title', async () => {
    const alpha = createFolder('alpha')
    alpha.epicTitle = `Rotate dmg_${'a1'.repeat(10)}`
    await start(alpha)

    alpha.append('run.failed')
    await nextPoll()

    expect(notices().map(row => row['title'])).toEqual(['Run failed: Rotate [grant token masked]'])
  })

  it('queues nothing once stopped, even by a pass already reading', async () => {
    const alpha = createFolder('alpha')
    await start(alpha)
    let release = (): void => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const read = alpha.workspace.getEpic
    alpha.workspace.getEpic = async input => { await held; return read(input) }

    alpha.append('run.failed')
    await nextPoll()
    stop!()
    release()
    await vi.advanceTimersByTimeAsync(POLL * 2)

    expect(notices()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
