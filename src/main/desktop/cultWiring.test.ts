import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pdfBytes } from '../../test/images'
import type { CultInput } from '../../shared/cults/cult'
import type { CultHandlerDeps } from '../cults/cultHandlers'
import { createCultStore } from '../cults/cultStore'
import { openAppDatabase } from './appDatabase'
import { attachmentWiring, cultHandlers, cultPipeline, endingCults, overFocused } from './cultWiring'
import type { ProjectWorkspace } from './workspaceClient'

const logged = vi.hoisted(() => [] as unknown[][])
vi.mock('../logger', () => ({ logger: { error: (...args: unknown[]) => logged.push(args) } }))

const FOLDER_KEY = '0123456789abcdef0123456789abcdef'
const PDF_ID = 'im_00000000000000000000000002'
const EPIC_ID = 'ep_01j0000000000000000000000e'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  logged.length = 0
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dm-cult-wiring-'))
  dirs.push(dir)
  return dir
}

const asWorkspace = (methods: object): ProjectWorkspace => methods as ProjectWorkspace

describe('attachmentWiring', () => {
  it('reads through the keyed folder’s workspace and opens the stored document with openPath', async () => {
    const reads: unknown[][] = []
    const pool = { get: (path: string) => asWorkspace({ call: async (...args: unknown[]) => { reads.push([path, ...args]); return { bytes: pdfBytes(), mime: 'application/pdf' } } }) }
    const opened: string[] = []
    const { lookup, open } = attachmentWiring({ pathForKey: (key) => (key === FOLDER_KEY ? '/repo' : null) }, pool as never, async (path) => { opened.push(path); return '' })
    expect(await lookup('ffffffffffffffffffffffffffffffff', PDF_ID)).toBeNull()
    expect(await open.openExternal(FOLDER_KEY, PDF_ID)).toEqual({ ok: true, data: null })
    expect(reads).toEqual([['/repo', 'attachment', PDF_ID]])
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatch(/\.pdf$/)
  })
})

function handlerServices(overrides: Partial<CultHandlerDeps['cults']> = {}) {
  const created: CultInput[] = []
  const cults = { createCult: (input: CultInput) => { created.push(input); return input }, getRun: () => null, ...overrides }
  return { created, services: { cults, supervisor: {}, launcher: {}, models: {}, pipeline: {}, documents: {} } as never }
}

function wiring(dir: string, epics: string[]) {
  const appDb = openAppDatabase(dir)
  const gateWorkspace = (folder: string) => asWorkspace({ getEpic: async ({ epicId }: { epicId: string }) => { if (!epics.includes(`${folder}:${epicId}`)) throw new Error('no epic') } })
  const folderWorkspace = vi.fn(() => asWorkspace({}))
  return { appDb, gateWorkspace, folderWorkspace, registry: { resolve: (path: string) => (path === '/repo' ? '/repo' : null) }, renderPdf: async () => Buffer.from('') }
}

const forgeCult = { name: 'Forge', charter: 'Plan.', scope: 'folder', folderPath: '/repo', archetype: 'plan_forge', targetEpicId: EPIC_ID,
  magosName: 'Magos', magosModelId: null, defaultTimeLimitMs: null, defaultCap: 6 }

describe('cultHandlers', () => {
  it('checks a Plan Forge target through the gate workspace of its folder', async () => {
    const dir = scratch()
    const deps = wiring(dir, [`/repo:${EPIC_ID}`])
    const { created, services } = handlerServices()
    const handlers = cultHandlers(deps, services)
    expect(await handlers.create(forgeCult)).toMatchObject({ ok: true })
    expect(await handlers.create({ ...forgeCult, targetEpicId: 'ep_01j0000000000000000000000z' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(created).toHaveLength(1)
    deps.appDb.close()
  })

  it('exports jobs only to a tracked folder, lists a run’s exports, and logs an unexpected failure', async () => {
    const dir = scratch()
    const deps = wiring(dir, [])
    const { services } = handlerServices({ listCults: () => { throw new Error('boom') } })
    const handlers = cultHandlers(deps, services)
    const job = { runId: 'cr_1', jobIds: ['job_1'] }
    expect(await handlers.exportJobs({ ...job, folderPath: '/elsewhere' })).toMatchObject({ ok: false, error: { code: 'folder_not_tracked' } })
    expect(await handlers.exportJobs({ ...job, folderPath: '/repo' })).toMatchObject({ ok: false, error: { code: 'not_found' } })
    expect(await handlers.exports('cr_1')).toEqual({ ok: true, data: [] })
    expect(deps.folderWorkspace).not.toHaveBeenCalled()
    expect(await handlers.list()).toMatchObject({ ok: false })
    expect(logged).toEqual([['Cult request failed:', expect.any(Error)]])
    deps.appDb.close()
  })
})

const SANCTUM: CultInput = { name: 'Gerry cult', charter: 'Build.', scope: 'sanctum', folderPath: null, archetype: 'general', magosName: 'Magos', magosModelId: null, defaultTimeLimitMs: null }

function pipelineRig() {
  const appDb = openAppDatabase(scratch())
  const cults = createCultStore({ db: appDb })
  const run = cults.transitionRun(cults.startRun(cults.createCult(SANCTUM).id, { workDir: '/tmp/sanctum' }).id, { type: 'started' })
  for (const chatId of ['chat_mine', 'chat_bare', 'chat_other', 'chat_failing']) cults.addMember(run.id, { chatId, role: 'acolyte', displayName: chatId })
  const chats: Record<string, object> = {
    chat_mine: { cultRunId: run.id, endpointId: 'ep_mine' }, chat_bare: { cultRunId: run.id },
    chat_other: { cultRunId: 'cr_other', endpointId: 'ep_other' }, chat_failing: { cultRunId: run.id, endpointId: 'ep_failing' }
  }
  const reads: unknown[][] = []
  const store = { getChat: ({ folder, id }: { folder: string | null; id: string }) => (folder === '/tmp/sanctum' ? (chats[id] ?? null) : null) }
  const gateWorkspace = (folder: string) => asWorkspace({
    call: async (...args: unknown[]) => {
      reads.push([folder, ...args.slice(0, 2)])
      if (args[1] === 'ep_failing') throw new Error('untracked')
      return { messages: [], hasMore: false, nextCursor: 0, snapshotHighWater: 0 }
    }
  })
  return { appDb, run, reads, pipeline: cultPipeline(appDb, cults, store as never, gateWorkspace) }
}

describe('cultPipeline', () => {
  it('reads only the run’s own member mailboxes through the work folder and logs one that fails', async () => {
    const rig = pipelineRig()
    await rig.pipeline.page(rig.run.id, { limit: 10 })
    expect(rig.reads).toEqual([['/tmp/sanctum', 'cultMailRead', 'ep_mine'], ['/tmp/sanctum', 'cultMailRead', 'ep_failing']])
    expect(logged).toEqual([['Cult pipeline read failed:', expect.any(Error)]])
    rig.appDb.close()
  })
})

describe('overFocused', () => {
  it('parents the dialog to the focused window, or shows it alone', () => {
    let focused: string | null = 'win'
    const show = overFocused(() => focused, { parented: (parent, options: string) => `${parent}:${options}`, alone: (options: string) => `alone:${options}` })
    expect(show('a')).toBe('win:a')
    focused = null
    expect(show('b')).toBe('alone:b')
  })
})

describe('endingCults', () => {
  it('is busy while either is, and ends the cults before the chats', async () => {
    const order: string[] = []
    const state = { chats: false, cults: false }
    const quit = endingCults(
      { busy: () => state.chats, dispose: async () => { order.push('chats') } },
      { busy: () => state.cults, dispose: async () => { order.push('cults') } }
    )
    expect(quit.busy()).toBe(false)
    state.cults = true
    expect(quit.busy()).toBe(true)
    state.cults = false
    state.chats = true
    expect(quit.busy()).toBe(true)
    await quit.dispose()
    expect(order).toEqual(['cults', 'chats'])
  })
})
