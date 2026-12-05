import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import type { ChatRecord } from '../../shared/agents/chat'
import type { ChatPushEvent } from '../../shared/agents/chatApi'
import type { TrackedFolderView } from '../../shared/desktop/api'
import type { EpicSummaryView } from '../../shared/domain/views'
import { openAppDatabase } from '../desktop/appDatabase'
import type { ChatRef } from './chatStore'
import { createEpicChatCleanup, createEpicCleanupHandlers, createEpicPromptMarkers, epicChats, registerEpicCleanupIpc, type EpicPromptMarkers } from './epicChatCleanup'

const FOLDER = '/work/alpha'
const OTHER = '/work/beta'
const EPIC = 'ep_01m3txs8c4mvznc219cqssvd01'
const LATER = 'ep_01m3txs8c4mvznc219cqssvd02'
const OLD = 'ep_01m3txs8c4mvznc219cqssvd03'
const RUN = 'rn_01m3txs8c4mvznc219cqssvd01'
const OTHER_RUN = 'rn_01m3txs8c4mvznc219cqssvd02'
const BASELINE = '2026-12-01T00:00:00.000Z'

function chat(id: string, patch: Partial<ChatRecord> = {}): ChatRecord {
  return {
    id, folder: FOLDER, agent: 'omp', model: null, role: 'worker', allowSave: false, title: `Chat ${id}`,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', sessionId: null, ...patch
  }
}

function epic(id: string, patch: Partial<EpicSummaryView> = {}): EpicSummaryView {
  return {
    id, title: `Epic ${id.slice(-2)}`, status: 'completed', revision: 1, currentRevisionId: null, currentRevisionNumber: null, hasDraft: false,
    draftRevision: null, draftChanged: false, ticketCount: 1, sprintCount: 1, run: null, branch: null, pendingSave: false, conflict: null,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', completedAt: '2026-12-02T00:00:00.000Z', ...patch
  }
}

function folder(path: string, patch: Partial<TrackedFolderView> = {}): TrackedFolderView {
  return { path, name: path.split('/').pop() ?? path, available: true, initialized: true, ...patch } as TrackedFolderView
}

/** The chats c1 names: a planner, an orchestrator of one of the epic's runs, a board conversation and a transfer chat. */
const PLANNER = chat('planner', { role: 'planner', epicId: EPIC, title: 'Planner · Epic 01' })
const MAGOS = chat('magos', { role: 'orchestrator', runId: RUN, title: 'Run 1 orchestrator' })
const BOARD = chat('board', { role: 'orchestrator', conversation: { epicId: EPIC }, title: 'Board conversation' })
const TRANSFER = chat('transfer', { role: 'orchestrator', transferEpicId: EPIC, title: 'Transfer to Linear' })
/** Never listed: archived, a tooling repair, a cult member, a Kanban card's chats, another epic's run, nothing bound. */
const ARCHIVED = chat('archived', { epicId: EPIC, archived: true })
const REPAIR = chat('repair', { epicId: EPIC, repairIncidentId: 'ti_1', cardId: 'kc_1' })
const CULT = chat('cult', { epicId: EPIC, cultRunId: 'cr_1', cultRole: 'acolyte' })
/** A child a run's Magos summoned: bound to the epic and the run, and still never listed on its own. */
const CHILD = chat('child', { epicId: EPIC, runId: RUN, parentChatId: 'magos' })
const CARD = chat('card', { cardId: 'kc_01m3txs8c4mvznc219cqssvd01' })
const CARD_TALK = chat('cardTalk', { conversation: { cardId: 'kc_01m3txs8c4mvznc219cqssvd01' } })
const ELSEWHERE = chat('elsewhere', { runId: OTHER_RUN })
const LOOSE = chat('loose')

interface Rig {
  chats: ChatRecord[]
  epics: Record<string, EpicSummaryView[]>
  folders: TrackedFolderView[]
  deleted: string[]
  stopped: string[]
  suspended: string[]
  pushed: ChatPushEvent[]
  errors: unknown[]
  runLookups: string[]
  failDelete: Set<string>
  failArchive: Set<string>
  markers: EpicPromptMarkers
}

let dir: string
let db: Db

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dm-epic-cleanup-'))
  db = openAppDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function rig(chats: ChatRecord[], patch: Partial<Rig> = {}): Rig {
  return {
    chats, epics: { [FOLDER]: [epic(EPIC)] }, folders: [folder(FOLDER)], deleted: [], stopped: [], suspended: [], pushed: [], errors: [],
    runLookups: [], failDelete: new Set(), failArchive: new Set(), markers: createEpicPromptMarkers(db, () => BASELINE), ...patch
  }
}

function cleanupOf(state: Rig) {
  return createEpicChatCleanup(depsOf(state))
}

function depsOf(state: Rig): Parameters<typeof createEpicChatCleanup>[0] {
  const find = (ref: ChatRef): ChatRecord | null => state.chats.find(c => c.id === ref.id && c.folder === ref.folder) ?? null
  return {
    folders: { list: () => state.folders, resolve: path => (state.folders.some(f => f.path === path) ? path : null) },
    store: {
      listChats: path => state.chats.filter(c => c.folder === path),
      getChat: find,
      updateChat: (ref, patch) => {
        const found = find(ref)
        if (found === null) throw new DomainError('not_found', 'gone')
        const next = { ...found, ...patch }
        state.chats = state.chats.map(c => (c === found ? next : c))
        return next
      }
    },
    chats: {
      deleteChat: async ref => {
        if (state.failDelete.has(ref.id)) throw new Error(`disk full deleting ${ref.id}`)
        state.deleted.push(ref.id)
        state.chats = state.chats.filter(c => c.id !== ref.id)
      }
    },
    stop: async (ref, then) => {
      state.stopped.push(ref.id)
      await then()
    },
    suspendMail: async target => {
      if (state.failArchive.has(target.id)) throw new DomainError('conflict', `mailbox busy for ${target.id}`)
      state.suspended.push(target.id)
    },
    epics: async path => {
      const listed = state.epics[path]
      if (listed === undefined) throw new Error(`unreadable ${path}`)
      return listed
    },
    runEpic: async (_path, runId) => {
      state.runLookups.push(runId)
      if (runId === RUN) return EPIC
      if (runId === OTHER_RUN) return LATER
      return null
    },
    markers: state.markers,
    push: event => state.pushed.push(event),
    onUnexpectedError: error => state.errors.push(error)
  }
}

const ALL = [PLANNER, MAGOS, BOARD, TRANSFER, ARCHIVED, REPAIR, CULT, CARD, CARD_TALK, ELSEWHERE, LOOSE]

describe('epicChats (c1, c6)', () => {
  it('lists exactly the planner, run orchestrator, board conversation and transfer chats of the epic', async () => {
    const lookups: string[] = []
    const found = await epicChats(ALL, EPIC, async runId => { lookups.push(runId); return runId === RUN ? EPIC : LATER })
    expect(found.map(c => c.id)).toEqual(['planner', 'magos', 'board', 'transfer'])
    // Each run is asked about once, and only for chats no epic field decides.
    expect(lookups.sort()).toEqual([RUN, OTHER_RUN].sort())
  })

  it('never lists archived, repair, cult, summoned child, Kanban-card or unbound chats', async () => {
    const found = await epicChats([ARCHIVED, REPAIR, CULT, CHILD, CARD, CARD_TALK, LOOSE, ELSEWHERE], EPIC, async () => LATER)
    expect(found).toEqual([])
  })

  it('rejects when a run lookup fails, never treating the run as another epic’s', async () => {
    await expect(epicChats([MAGOS, chat('twin', { runId: RUN })], EPIC, async () => { throw new Error('locked') })).rejects.toThrow('locked')
  })
})

describe('pending prompts', () => {
  it('prompts for a completed epic with its associated chats, title and role (c1)', async () => {
    const state = rig(ALL)
    expect(await cleanupOf(state).pending()).toEqual([{
      folder: FOLDER, epicId: EPIC, epicTitle: 'Epic 01',
      chats: [
        { id: 'planner', title: 'Planner · Epic 01', role: 'planner' },
        { id: 'magos', title: 'Run 1 orchestrator', role: 'orchestrator' },
        { id: 'board', title: 'Board conversation', role: 'orchestrator' },
        { id: 'transfer', title: 'Transfer to Linear', role: 'orchestrator' }
      ]
    }])
  })

  it('never prompts, now or later, for an epic with no listable chats (c6)', async () => {
    const state = rig([ARCHIVED, REPAIR, CULT, CARD, CARD_TALK, LOOSE])
    const cleanup = cleanupOf(state)
    expect(await cleanup.pending()).toEqual([])
    expect(state.markers.prompted(EPIC)).toBe(true)
    // A chat bound later does not bring the prompt back.
    state.chats.push(PLANNER)
    expect(await cleanup.pending()).toEqual([])
  })

  it('skips epics not completed, completed before the baseline, or already prompted', async () => {
    const state = rig(ALL, {
      epics: { [FOLDER]: [
        epic(EPIC, { status: 'in_progress', completedAt: null }),
        epic(OLD, { completedAt: '2026-11-30T23:59:59.999Z' }),
        epic(LATER)
      ] }
    })
    state.chats.push(chat('old', { epicId: OLD }), chat('later', { epicId: LATER }))
    state.markers.markPrompted(LATER)
    expect(await cleanupOf(state).pending()).toEqual([])
  })

})

describe('pending prompts: queueing and failures', () => {
  it('queues several completed epics oldest first, across folders, one prompt each (c5)', async () => {
    const state = rig([PLANNER, chat('beta', { folder: OTHER, epicId: LATER })], {
      folders: [folder(FOLDER), folder(OTHER), folder('/work/world', { forgeWorld: { version: 1, owner: 'me', projects: [], syncMinutes: 5 } }), folder('/work/gone', { available: false })],
      epics: {
        [FOLDER]: [epic(EPIC, { completedAt: '2026-12-03T00:00:00.000Z' })],
        [OTHER]: [epic(LATER, { completedAt: '2026-12-02T00:00:00.000Z' })]
      }
    })
    expect((await cleanupOf(state).pending()).map(p => [p.folder, p.epicId])).toEqual([[OTHER, LATER], [FOLDER, EPIC]])
  })

  it('does not mark an epic with only run-bound chats asked when its run lookup fails, and asks once it succeeds', async () => {
    const state = rig([MAGOS])
    let failing = true
    const cleanup = createEpicChatCleanup({ ...depsOf(state), runEpic: async () => { if (failing) throw new Error('database is locked'); return EPIC } })
    expect(await cleanup.pending()).toEqual([])
    expect(state.markers.prompted(EPIC)).toBe(false)
    expect(state.errors).toHaveLength(1)
    failing = false
    expect((await cleanup.pending()).map(p => p.epicId)).toEqual([EPIC])
  })

  it('reports an unreadable folder and still prompts for the others', async () => {
    const state = rig([PLANNER], { folders: [folder('/work/broken'), folder(FOLDER)] })
    expect((await cleanupOf(state).pending()).map(p => p.epicId)).toEqual([EPIC])
    expect(state.errors).toHaveLength(1)
  })
})

const IDS = ['planner', 'magos', 'board', 'transfer']

describe('cleaning up: archive and delete', () => {
  const ids = IDS

  it('archives every listed chat: stopped, mailbox suspended, archived, pushed (c2)', async () => {
    const state = rig(ALL)
    const results = await cleanupOf(state).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'archive', chatIds: ids })
    expect(results).toEqual(ids.map(chatId => ({ chatId, ok: true })))
    expect(state.stopped).toEqual(ids)
    expect(state.suspended).toEqual(ids)
    expect(state.chats.filter(c => ids.includes(c.id)).every(c => c.archived === true)).toBe(true)
    expect(state.pushed.map(e => e.chatId)).toEqual(ids)
    expect(state.markers.prompted(EPIC)).toBe(true)
    expect(await cleanupOf(state).pending()).toEqual([])
  })

  it('deletes every chat it can and reports the one that failed (c3)', async () => {
    const state = rig(ALL, { failDelete: new Set(['magos']) })
    const results = await cleanupOf(state).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'delete', chatIds: ids })
    expect(results).toEqual([
      { chatId: 'planner', ok: true },
      { chatId: 'magos', ok: false, error: 'disk full deleting magos' },
      { chatId: 'board', ok: true },
      { chatId: 'transfer', ok: true }
    ])
    expect(state.deleted).toEqual(['planner', 'board', 'transfer'])
    expect(state.chats.some(c => c.id === 'magos')).toBe(true)
    // A non-domain failure is logged; the epic is still marked asked.
    expect(state.errors).toHaveLength(1)
    expect(state.markers.prompted(EPIC)).toBe(true)
  })

  it('reports a failed archive per chat without logging a domain error', async () => {
    const state = rig(ALL, { failArchive: new Set(['board']) })
    const results = await cleanupOf(state).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'archive', chatIds: ['board', 'planner'] })
    expect(results).toEqual([{ chatId: 'board', ok: false, error: 'mailbox busy for board' }, { chatId: 'planner', ok: true }])
    expect(state.errors).toEqual([])
  })
})

describe('cleaning up: refusals and Keep', () => {

  it('refuses a chat that does not belong to the epic, and touches nothing of it', async () => {
    const state = rig(ALL)
    const results = await cleanupOf(state).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'delete', chatIds: ['loose', 'repair', 'archived'] })
    expect(results.every(r => !r.ok)).toBe(true)
    expect(state.deleted).toEqual([])
  })

  it('Keep changes no chat and marks the epic asked (c4)', async () => {
    const state = rig(ALL)
    expect(await cleanupOf(state).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'keep', chatIds: [] })).toEqual([])
    expect(state.deleted).toEqual([])
    expect(state.stopped).toEqual([])
    expect(await cleanupOf(state).pending()).toEqual([])
  })

  it('refuses an untracked folder and malformed requests', async () => {
    const cleanup = cleanupOf(rig(ALL))
    await expect(cleanup.cleanUp({ folder: OTHER, epicId: EPIC, action: 'keep', chatIds: [] })).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(cleanup.cleanUp({ folder: FOLDER, epicId: EPIC, action: 'burn', chatIds: [] })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(cleanup.cleanUp({ folder: FOLDER, epicId: 'tk_1', action: 'keep', chatIds: [] })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('refuses a tracked folder swapped for a symlink to another directory, as every chat channel does', async () => {
    const real = join(dir, 'real')
    const swapped = join(dir, 'swapped')
    mkdirSync(real)
    symlinkSync(real, swapped)
    const state = rig(ALL, { folders: [folder(swapped)] })
    await expect(cleanupOf(state).cleanUp({ folder: swapped, epicId: EPIC, action: 'keep', chatIds: [] })).rejects.toMatchObject({ code: 'not_found' })
    expect(state.markers.prompted(EPIC)).toBe(false)
  })
})

describe('prompt markers in the desktop-local app database (c4, c5)', () => {
  it('records the baseline once and keeps markers across a restart', () => {
    let clock = BASELINE
    const first = createEpicPromptMarkers(db, () => clock)
    expect(first.since()).toBe(BASELINE)
    first.markPrompted(EPIC)
    first.markPrompted(EPIC)
    db.close()
    db = openAppDatabase(dir)
    clock = '2027-01-01T00:00:00.000Z'
    const restarted = createEpicPromptMarkers(db, () => clock)
    expect(restarted.since()).toBe(BASELINE)
    expect(restarted.prompted(EPIC)).toBe(true)
    expect(restarted.prompted(LATER)).toBe(false)
  })

  it('prompts once on the next launch for an epic completed while the app was closed (c5)', async () => {
    // First launch after the upgrade: the baseline is set, the epic is not completed yet.
    const first = rig([PLANNER], { epics: { [FOLDER]: [epic(EPIC, { status: 'in_progress', completedAt: null })] } })
    expect(await cleanupOf(first).pending()).toEqual([])
    db.close()
    // It completed while the app was closed; the next launch asks once, and once handled never again.
    db = openAppDatabase(dir)
    const next = rig([PLANNER], { markers: createEpicPromptMarkers(db, () => '2027-01-01T00:00:00.000Z'), epics: { [FOLDER]: [epic(EPIC, { completedAt: '2026-12-05T00:00:00.000Z' })] } })
    expect((await cleanupOf(next).pending()).map(p => p.epicId)).toEqual([EPIC])
    await cleanupOf(next).cleanUp({ folder: FOLDER, epicId: EPIC, action: 'keep', chatIds: [] })
    db.close()
    db = openAppDatabase(dir)
    const after = rig([PLANNER], { markers: createEpicPromptMarkers(db), epics: next.epics })
    expect(await cleanupOf(after).pending()).toEqual([])
  })

  it('does not prompt for epics completed before the feature first ran', async () => {
    const state = rig([PLANNER], { epics: { [FOLDER]: [epic(EPIC, { completedAt: '2025-06-01T00:00:00.000Z' })] } })
    expect(await cleanupOf(state).pending()).toEqual([])
  })
})

describe('IPC', () => {
  it('registers the two channels and answers CommandResults', async () => {
    const state = rig(ALL)
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerEpicCleanupIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }, createEpicCleanupHandlers(cleanupOf(state), {}))
    expect([...handlers.keys()]).toEqual(['chats:epicCleanups', 'chats:cleanUpEpic'])
    expect(await handlers.get('chats:epicCleanups')?.({})).toMatchObject({ ok: true, data: [{ epicId: EPIC }] })
    expect(await handlers.get('chats:cleanUpEpic')?.({}, { folder: FOLDER })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(await handlers.get('chats:cleanUpEpic')?.({}, { folder: FOLDER, epicId: EPIC, action: 'keep', chatIds: [] })).toEqual({ ok: true, data: [] })
  })
})
