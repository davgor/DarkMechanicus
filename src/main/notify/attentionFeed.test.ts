import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noticeStore } from '../../core/notices'
import type { KanbanCardView } from '../../shared/domain/kanban'
import type { EpicDetailView, EventView } from '../../shared/domain/views'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { startAttentionFeed } from './attentionFeed'

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('../logger', () => ({ logger: { warn } }))

const ALPHA = join('/repos', 'alpha')
const BETA = join('/repos', 'beta')
const POLL = 5000

interface Stub {
  events: EventView[]
  epicTitle: string
  broken: boolean
  /** Reads of an epic title that fail before one succeeds. */
  titleFailures: number
  append(kind: string, payload?: Record<string, unknown>, ids?: { epicId?: string | null; runId?: string | null }): void
  workspace: Pick<ProjectWorkspace, 'getEventHead' | 'listEvents' | 'getEpic' | 'getKanbanCard'>
}

function stubWorkspace(): Stub {
  const stub = {
    events: [] as EventView[],
    epicTitle: 'Notifications',
    broken: false,
    titleFailures: 0,
    append(kind: string, payload: Record<string, unknown> = {}, ids: { epicId?: string | null; runId?: string | null } = {}) {
      const seq = stub.events.length + 1
      stub.events.push({ seq, at: '2027-01-01T00:00:00.000Z', kind, epicId: 'ep_1', runId: 'rn_1', ticketId: null, sessionId: null, payload, ...ids })
    }
  } as Stub
  stub.workspace = {
    getEventHead: async () => stub.events.length,
    listEvents: async ({ sinceSeq = 0, limit = 200 }) => {
      if (stub.broken) throw new Error('store unavailable')
      const events = stub.events.filter(event => event.seq > sinceSeq).slice(0, limit)
      return { events, cursor: events.at(-1)?.seq ?? stub.events.length }
    },
    getEpic: async () => {
      if (stub.titleFailures > 0) {
        stub.titleFailures -= 1
        throw new Error('not found')
      }
      return { title: stub.epicTitle } as EpicDetailView
    },
    getKanbanCard: async ({ cardId }) => ({ id: cardId, key: 'DM-7', title: 'Fix the upload test' }) as KanbanCardView
  }
  return stub
}

let home: string
let stop: (() => void) | undefined

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'attention-'))
  vi.useFakeTimers()
  warn.mockClear()
})

afterEach(() => {
  stop?.()
  stop = undefined
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

/** Starts the feed over the stubs and lets its first pass, the baseline, finish. */
async function start(folders: Record<string, Stub>): Promise<void> {
  stop = startAttentionFeed({ folders: () => Object.keys(folders), workspace: folder => folders[folder]!.workspace, home })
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
    const alpha = stubWorkspace()
    for (let revision = 1; revision <= 50; revision++) alpha.append('report.submitted', { sprintId: 'sp_1', reportRevision: revision })

    await start({ [ALPHA]: alpha })
    await nextPoll()
    await nextPoll()

    expect(notices()).toEqual([])
  })

  it('queues one workflow notice for each of the four kinds, and none again on later polls', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })

    alpha.append('report.submitted', { sprintId: 'sp_1', reportRevision: 2 })
    alpha.append('run.failed', { reason: 'ticket_failed:DM-9' })
    alpha.append('run.paused', { reason: 'ticket_failed:DM-9' })
    alpha.append('kanban.submitted', { cardId: 'kc_1', key: 'DM-7', attemptId: 'ka_1' }, { epicId: null, runId: null })
    await nextPoll()
    await nextPoll()

    const common = { repo: ALPHA, source: 'workflow', body: 'alpha' }
    expect(notices()).toEqual([
      { ...common, category: 'checkpoint_ready', key: 'checkpoint:rn_1:sp_1:2', title: 'Checkpoint ready: Notifications' },
      { ...common, category: 'run_failed', key: 'run_failed:rn_1', title: 'Run failed: Notifications' },
      { ...common, category: 'retries_exhausted', key: 'exhausted:rn_1:DM-9', title: 'DM-9 used all its attempts: Notifications' },
      { ...common, category: 'card_review', key: 'card_review:ka_1', title: 'Ready for review: DM-7 Fix the upload test' }
    ])
  })

  it('queues nothing for a pause for any other reason, a canceled run or another event', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })

    alpha.append('run.paused', { reason: 'branch_changed' })
    alpha.append('run.paused')
    alpha.append('run.canceled', { reason: 'ticket_failed:DM-9' })
    alpha.append('attempt.failed', { reason: 'ticket_failed:DM-9' })
    await nextPoll()

    expect(notices()).toEqual([])
  })

  it('reads every page of a backlog in one pass', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })

    for (let index = 0; index < 400; index++) alpha.append('attempt.progress')
    alpha.append('run.failed')
    await nextPoll()

    expect(keys()).toEqual(['run_failed:rn_1'])
  })

  it('still queues for a folder after another one fails, logging the failure once', async () => {
    const alpha = stubWorkspace()
    const beta = stubWorkspace()
    await start({ [ALPHA]: alpha, [BETA]: beta })

    alpha.broken = true
    beta.append('run.failed')
    await nextPoll()
    await nextPoll()

    expect(notices().map(row => [row['repo'], row['key']])).toEqual([[BETA, 'run_failed:rn_1']])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('retries from an unreadable title without queueing the earlier events twice', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })

    alpha.append('kanban.submitted', { cardId: 'kc_1', attemptId: 'ka_1' })
    alpha.append('run.failed')
    alpha.titleFailures = 1
    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1'])

    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1', 'run_failed:rn_1'])
  })

  it('skips an event whose title stays unreadable for a minute, and queues the ones behind it', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })

    alpha.append('run.failed')
    alpha.append('kanban.submitted', { cardId: 'kc_1', attemptId: 'ka_1' })
    alpha.titleFailures = Infinity
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notices()).toEqual([])

    await nextPoll()
    expect(keys()).toEqual(['card_review:ka_1'])
  })

  it('masks a secret planted in an epic title', async () => {
    const alpha = stubWorkspace()
    alpha.epicTitle = `Rotate dmg_${'a1'.repeat(10)}`
    await start({ [ALPHA]: alpha })

    alpha.append('run.failed')
    await nextPoll()

    expect(notices().map(row => row['title'])).toEqual(['Run failed: Rotate [grant token masked]'])
  })

  it('queues nothing once stopped, even by a poll already reading', async () => {
    const alpha = stubWorkspace()
    await start({ [ALPHA]: alpha })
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
