/**
 * The `cults:*` IPC over the real pieces (`__mocks__/cultRig.ts`): each call goes through the registered channel, the
 * handlers validate it and drive the real supervisor, store and launcher, and every run change reaches the windows as a
 * `cults:event` snapshot. Magos commands go through the real control pipe, as a member's `dm` sends them.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import type { NamingOperation, NamingReply } from '../../shared/agents/chatNaming'
import { CULT_ARCHETYPES, STANDARD_WORKER_TYPES } from '../../shared/cults/archetypes'
import type { CultView } from '../../shared/cults/cult'
import { CULT_EVENT_CHANNEL, type CultJobBoardEntry, type CultJobExportInput, type CultPipelinePage, type CultPushEvent, type CultRunDetail } from '../../shared/cults/cultApi'
import type { CommandResult } from '../../shared/desktop/api'
import { createControlPipe, type ControlPipe } from '../naming/controlPipe'
import { eventually, FakeClock, settle } from '../terminals/__mocks__/terminalSessionsRig'
import { backstopMs } from '../../shared/cults/runState'
import { openAppDatabase } from '../desktop/appDatabase'
import { cultHarness, disposeCultHarness, hearingHost, folderCultInput, ptyOf, type CultHarness } from './__mocks__/cultRig'
import { createCultDocuments } from './cultDocuments'
import { createCultDispatcher, planTargetRevision } from './cultCommands'
import { cultControlPath, type CultControl } from './cultControl'
import { announcingDispatcher, createCultHandlers, forwardCultEvents, registerCultIpc } from './cultHandlers'
import { createCultLedger } from './cultLedger'
import { createCultPipeline } from './cultPipeline'
import { createCultShrines, type CultShrines } from './cultShrine'
import { createCultSupervisor, type CultSupervisor } from './cultSupervisor'
import { createCultStore } from './cultStore'
import { parseOmpModels } from './ompModels'

const ANTIGRAVITY_MODELS = [{ id: 'gemini-4-flash', provider: 'antigravity', label: 'Gemini 4 Flash', tier: 'low' as const }]
const MODELS = parseOmpModels(readFileSync(new URL('./__fixtures__/omp-models.json', import.meta.url), 'utf8'), ['anthropic'])!
const BASE = Date.parse('2026-11-26T09:00:00.000Z')
const CHANNELS = ['list', 'get', 'create', 'update', 'delete', 'models', 'archetypes', 'start', 'pause', 'resume', 'stop', 'killNow',
  'raiseCap', 'decidePetition', 'dismissAcolyte', 'runs', 'pipeline', 'jobs', 'pickDocuments', 'pickPortfolioFolder', 'exportJobs', 'exports']
/** Every job export the handlers passed on, as parsed. */
const exported: unknown[] = []

interface Fixture {
  h: CultHarness
  supervisor: CultSupervisor
  /** Run time: a graceful stop ends only once it has moved past the backstop. */
  clock: FakeClock
  pipe: ControlPipe
  channels: Map<string, (event: unknown, ...args: unknown[]) => unknown>
  /** Every `cults:event` the window received. */
  pushed: CultPushEvent[]
  stopForwarding: () => void
  /** Whether the supervisor hears member exits: off, a relaunch looks to it like the same member launching again. */
  hearing: { exits: boolean }
  /** The run Shrines on the real file watch, as `startCults` wires them, with their reconcile on the run's fake clock. */
  shrines: CultShrines
  /** The supervisor's control-file clears: each waits while `held` does, counted in `pending` until it is done. */
  clears: HeldClears
}

interface HeldClears {
  held: Promise<void>
  pending: number
  release: () => void
}

/** The members' control files as the supervisor sees them: a clear waits for `clears.held`, then clears the real file. */
function heldControl(control: CultControl, clears: HeldClears): CultControl {
  return {
    send: (chatId, request) => control.send(chatId, request),
    clear: async (chatId) => {
      clears.pending += 1
      try {
        await clears.held
        await control.clear(chatId)
      } finally {
        clears.pending -= 1
      }
    }
  }
}

let f: Fixture

function supervisorOver(h: CultHarness, clock: FakeClock, hearing: Fixture['hearing'], clears: HeldClears): CultSupervisor {
  return createCultSupervisor({
    cults: h.cults, launcher: h.launcher, control: heldControl(h.control, clears), ledger: createCultLedger({ userData: h.rig.userData }),
    host: hearingHost(h, () => hearing.exits),
    grants: h.grants, chatStore: h.rig.store,
    revokeGrantIn: async (folder, grantId) => {
      await h.pool.get(folder).revokeGrant({ grantId })
    },
    folders: { resolve: (path) => (h.rig.tracked.has(path) ? path : null) },
    leftovers: { commandLine: async () => null, killTree: async () => {} },
    userData: h.rig.userData,
    clock: { now: () => new Date(BASE + clock.now).toISOString(), after: (callback, ms) => clock.after(callback, ms) },
    onError: () => {}
  })
}

beforeEach(async () => {
  const clock = new FakeClock()
  const h = await cultHarness({ now: () => new Date(BASE + clock.now).toISOString() })
  const hearing = { exits: true }
  const clears: HeldClears = { held: Promise.resolve(), pending: 0, release: () => {} }
  const supervisor = supervisorOver(h, clock, hearing, clears)
  const shrines = createCultShrines({ cults: h.cults, supervisor, clock: { after: (callback, ms) => clock.after(callback, ms) } })
  const dispatch = announcingDispatcher(createCultDispatcher({
    supervisor, cults: h.cults, council: h.council, shrines, models: async () => MODELS,
    sendOrder: (order) => h.pool.get(order.folder).call('sendCultOrder', order),
    targetRevision: planTargetRevision(h.cults, (folder, epicId) => h.pool.get(folder).getEpic({ epicId }))
  }), supervisor)
  const pipe = await createControlPipe({ authorize: (token) => h.grants.authorizeNaming(token), dispatch })
  const pipeline = createCultPipeline({
    db: h.appDb, cults: h.cults,
    endpointOf: (run, chatId) => h.rig.store.getChat({ folder: run.workDir, id: chatId })?.endpointId ?? null,
    readInbox: (run, endpointId, window) => h.pool.get(run.workDir).call('cultMailRead', endpointId, window)
  })
  const services = {
    cults: h.cults, supervisor, launcher: h.launcher, pipeline, documents: h.documents,
    models: {
      omp: { list: async () => ({ options: MODELS, reason: null }), refresh: async () => ({ options: MODELS.slice(0, 1), reason: null }) },
      antigravity: { list: async () => ({ options: ANTIGRAVITY_MODELS, reason: null }), refresh: async () => ({ options: [], reason: 'refreshed' }) }
    },
    // The Folders registry alone: never a sanctum.
    folders: { resolve: (path: string) => (h.rig.tracked.has(path) ? path : null) },
    epicIn: (folder: string, epicId: string) => h.pool.get(folder).getEpic({ epicId }),
    jobExports: {
      exportJobs: async (input: CultJobExportInput) => {
        exported.push(input)
        return { id: 'cx_1', ...input, epicId: 'ep_1', createdAt: 't', savedAt: 't' }
      },
      exports: () => []
    }
  }
  const channels: Fixture['channels'] = new Map()
  registerCultIpc({ handle: (channel, listener) => void channels.set(channel, listener as never) }, createCultHandlers(services))
  const pushed: CultPushEvent[] = []
  const window = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (channel: string, event: unknown) => channel === CULT_EVENT_CHANNEL && pushed.push(event as CultPushEvent) }
  }
  f = { h, supervisor, clock, pipe, channels, pushed, hearing, shrines, clears, stopForwarding: forwardCultEvents(services, () => [window]) }
})

afterEach(async () => {
  f.clears.release()
  f.shrines.dispose()
  f.stopForwarding()
  await f.pipe.close()
  await f.supervisor.dispose()
  await settle()
  await disposeCultHarness(f.h)
})

/** One request through its registered `cults:*` channel, as the preload sends it. */
async function invoke<T>(method: string, ...args: unknown[]): Promise<CommandResult<T>> {
  const listener = f.channels.get(`cults:${method}`)
  if (listener === undefined) throw new Error(`cults:${method} is not registered.`)
  return (await listener({}, ...args)) as CommandResult<T>
}

async function data<T>(reply: Promise<CommandResult<T>>): Promise<T> {
  const settled = await reply
  if (!settled.ok) throw new Error(`Refused with ${settled.error.code}: ${settled.error.message}`)
  return settled.data
}

const refused = (code: string) => ({ ok: false, error: expect.objectContaining({ code }) })

/** A Magos command through the control pipe, with the member's own launch token. */
async function command<T = Record<string, unknown>>(member: { chatId: string }, op: string, args: object = {}): Promise<T> {
  const token = ptyOf(f.h, member).spec.env['DM_SESSION_TOKEN']!
  const reply: NamingReply = await createDesktopClient({ env: { DM_DESKTOP_PIPE: f.pipe.address, DM_SESSION_TOKEN: token } }).request({ op, args } as NamingOperation)
  if (!reply.ok) throw new Error(`Refused with ${reply.error.code}.`)
  return reply.data as T
}

function actionsOf(member: { chatId: string }): string[] {
  const path = cultControlPath(f.h.rig.userData, member.chatId)
  if (!existsSync(path)) return []
  return (JSON.parse(readFileSync(path, 'utf8')) as { actions: { action: string }[] }).actions.map((entry) => entry.action)
}

/** The launch epoch the member's control file is stamped with; null without one. */
function controlEpoch(member: { chatId: string }): string | null {
  const path = cultControlPath(f.h.rig.userData, member.chatId)
  if (!existsSync(path)) return null
  const file: { epoch: string | null } = JSON.parse(readFileSync(path, 'utf8'))
  return file.epoch
}

const definition = (overrides: object = {}) => ({ ...folderCultInput(f.h), ...overrides })
const createdCult = (overrides: object = {}) => data(invoke<CultView>('create', definition(overrides)))
const desk = () => f.h.pool.get(f.h.rig.repo)
const lastSnapshot = (runId: string): CultRunDetail | undefined => f.pushed.filter((event) => event.snapshot.run.id === runId).at(-1)?.snapshot

/** Moves run time past the run's shutdown backstop (members that never exit on their own are killed), then waits for its end. */
async function pastBackstop(runId: string): Promise<void> {
  await settle()
  const run = f.h.cults.getRun(runId)!
  f.clock.advance(backstopMs(run.acolyteGraceMs, run.magosWindowMs))
  await eventually(() => lastSnapshot(runId)?.run.state === 'ended', 'the stopped run to end')
}

async function startedRun(overrides: object = {}) {
  const cult = await createdCult(overrides)
  const detail = await data(invoke<CultRunDetail>('start', cult.id, {}))
  return { cult, detail, run: detail.run, magos: detail.members[0]! }
}

/** Holds every control-file clear of the supervisor until `f.clears.release()`. */
function holdClears(): void {
  f.clears.held = new Promise((resolve) => {
    f.clears.release = resolve
  })
}

/** Each `launcher.deleteCult` call, as the number of control-file clears not yet finished when it was made. */
function deletionsSeen(): number[] {
  const seen: number[] = []
  const deleteCult = f.h.launcher.deleteCult
  f.h.launcher.deleteCult = (cultId) => {
    seen.push(f.clears.pending)
    return deleteCult(cultId)
  }
  return seen
}

describe('cults IPC: channels and validation (c1)', () => {
  it('registers exactly one cults:* channel per CultsApi method', () => {
    expect([...f.channels.keys()].sort()).toEqual(CHANNELS.map((method) => `cults:${method}`).sort())
  })

  it.each<[string, string, unknown[]]>([
    ['a definition missing its name', 'create', [{ ...SHAPE, name: undefined }]],
    ['a definition with an unknown key', 'create', [{ ...SHAPE, workDir: '/elsewhere' }]],
    ['a definition that is not an object', 'create', ['cult']],
    ['a cult id with a path in it', 'get', ['../ct_1']],
    ['a cult id that is not a string', 'delete', [42]],
    ['run overrides naming a work folder', 'start', ['ct_1', { workDir: '/elsewhere' }]],
    ['a cap that is not a whole number', 'raiseCap', ['cr_1', 6.5]],
    ['a decision that is not a boolean', 'decidePetition', ['cp_1', 'yes']],
    ['a chat id with a separator', 'dismissAcolyte', ['cr_1', 'a/b']],
    ['a refresh that is not a boolean', 'models', ['omp', 'yes']],
    ['a host that is not a cult host', 'models', ['claude']],
    ['a pipeline page with no limit', 'pipeline', ['cr_1', {}]],
    ['a pipeline page over 200 entries', 'pipeline', ['cr_1', { limit: 201 }]],
    ['a pipeline page with an unknown key', 'pipeline', ['cr_1', { limit: 50, endpointId: 'me_1' }]],
    ['a document given as a path', 'create', [{ ...SHAPE, documents: ['/etc/passwd'] }]],
    ['a document with its bytes', 'create', [{ ...SHAPE, documentBytes: 'JVBERi0=' }]],
    ['21 portfolio folders', 'create', [{ ...SHAPE, portfolioFolders: Array.from({ length: 21 }, (_, index) => `/p/${index}`) }]],
    ['a held count that is not a number', 'pickDocuments', ['many']],
    ['an export with an unknown key', 'exportJobs', [{ runId: 'cr_1', folderPath: '/f', jobIds: ['cj_1'], epicId: 'ep_1' }]],
    ['an export naming no job', 'exportJobs', [{ runId: 'cr_1', folderPath: '/f', jobIds: [] }]],
    ['an export naming a job twice', 'exportJobs', [{ runId: 'cr_1', folderPath: '/f', jobIds: ['cj_1', 'cj_1'] }]],
    ['an export with a job id holding a path', 'exportJobs', [{ runId: 'cr_1', folderPath: '/f', jobIds: ['../cj_1'] }]],
    ['exports of a run id that is not a string', 'exports', [7]]
  ])('refuses %s with invalid_input', async (_label, method, args) => {
    expect(await invoke(method, ...args)).toMatchObject(refused('invalid_input'))
    expect(f.h.cults.listCults()).toEqual([])
    expect(exported).toEqual([])
  })

  it('passes a well-formed export on as parsed, and lists a run\'s exports', async () => {
    const input = { runId: 'cr_1', folderPath: '/f', jobIds: ['cj_1', 'cj_2'], title: '  Applications  ' }
    expect(await invoke('exportJobs', input)).toMatchObject({ ok: true, data: { epicId: 'ep_1', jobIds: ['cj_1', 'cj_2'] } })
    expect(exported.splice(0)).toEqual([{ ...input, title: 'Applications' }])
    expect(await invoke('exports', 'cr_1')).toEqual({ ok: true, data: [] })
  })
})

describe('cults IPC: folders, models, catalog and documents (c1)', () => {
  it('refuses a folder cult whose folder is not tracked, and a sanctum cult that names a folder (c2)', async () => {
    const outside = `${f.h.rig.root}/untracked`
    expect(await invoke('create', definition({ folderPath: outside }))).toMatchObject(refused('folder_not_tracked'))
    // A registered sanctum passes main's own gates, never the renderer's folder check.
    const sanctum = await f.h.sanctums.create('ct_01j0000000000000000000000a')
    expect(await invoke('create', definition({ folderPath: sanctum }))).toMatchObject(refused('folder_not_tracked'))
    expect(await invoke('create', definition({ scope: 'sanctum', folderPath: sanctum }))).toMatchObject(refused('invalid_input'))
    expect(f.h.cults.listCults()).toEqual([])
  })

  it('answers the model list, refreshed on request, the archetype catalog, and the run pipeline; an unknown run is not_found', async () => {
    expect(await data(invoke('models', 'omp'))).toEqual({ options: MODELS, reason: null })
    expect(await data(invoke('models', 'omp', true))).toEqual({ options: MODELS.slice(0, 1), reason: null })
    expect(await data(invoke('models', 'antigravity'))).toEqual({ options: ANTIGRAVITY_MODELS, reason: null })
    const catalog = await data(invoke<{ archetypes: { id: string; preset: unknown[] }[]; standardWorkerTypes: { id: string; origin: string }[] }>('archetypes'))
    expect(catalog.archetypes.map((archetype) => archetype.id)).toEqual([...CULT_ARCHETYPES])
    expect(catalog.archetypes.find((archetype) => archetype.id === 'plan_forge')?.preset).toHaveLength(6)
    expect(catalog.standardWorkerTypes.map((type) => [type.id, type.origin])).toEqual(STANDARD_WORKER_TYPES.map((type) => [type, 'standard']))
    const { run, magos } = await startedRun()
    const page = await data(invoke<CultPipelinePage>('pipeline', run.id, { limit: 50 }))
    expect(page.entries.map((entry) => [entry.kind, entry.eventKind, entry.sender?.displayName])).toEqual([['event', 'summoned', magos.displayName]])
    expect(await invoke('pipeline', 'cr_unknown', { limit: 50 })).toMatchObject(refused('not_found'))
  })
})

/** A ZIP of stored (uncompressed) entries with the given names: local headers, central directory and end record. */
function storedZip(names: readonly string[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const name of names) {
    const nameBytes = Buffer.from(name, 'utf8')
    const body = Buffer.from('<x/>')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(body.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(body.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, body)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + body.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 8)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

describe('cults IPC: founding documents and portfolio folders (DM-1124)', () => {
  it('accepts staged documents and portfolio folders, keeps them through get, and refuses a folder inside user data (DM-1124)', async () => {
    const resume = join(f.h.rig.root, 'resume.txt')
    writeFileSync(resume, 'Ten years of brass polishing.')
    f.h.picks.next = { canceled: false, filePaths: [resume] }
    const [staged] = await data(invoke<{ stagedId: string; name: string; mime: string; bytes: number }[]>('pickDocuments', 0))
    expect(staged).toMatchObject({ name: 'resume.txt', mime: 'text/plain', bytes: 29 })
    expect(staged).not.toHaveProperty('path')
    const portfolio = mkdtempSync(join(tmpdir(), 'dm-portfolio-'))
    f.h.picks.next = { canceled: false, filePaths: [portfolio] }
    const folder = await data(invoke<string>('pickPortfolioFolder', 0))
    expect(folder).toBe(realpathSync.native(portfolio))
    const cult = await createdCult({ documents: [staged!.stagedId], portfolioFolders: [folder] })
    expect(cult).toMatchObject({ documents: [{ id: staged!.stagedId, name: 'resume.txt', mime: 'text/plain', bytes: 29 }], portfolioFolders: [folder] })
    expect(await data(invoke<CultView>('get', cult.id))).toEqual(cult)
    f.h.picks.next = { canceled: false, filePaths: [f.h.rig.userData] }
    expect(await invoke('pickPortfolioFolder', 0)).toMatchObject(refused('portfolio_refused'))
    f.h.picks.next = { canceled: true, filePaths: [] }
    expect(await data(invoke('pickDocuments'))).toEqual([])
    expect(await data(invoke('pickPortfolioFolder'))).toBeNull()
    rmSync(portfolio, { recursive: true, force: true })
  })

  it('founds a cult with a PDF, a DOCX, an MD and a portfolio folder that a fresh database and store read back, each file 0600 under cult-documents/<cultId> (DM-1119 c2)', async () => {
    const samples = { 'resume.pdf': Buffer.from('%PDF-1.7\n%resume\n'), 'resume.docx': storedZip(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']), 'resume.md': Buffer.from('# Résumé\n\n- polished brass\n') }
    const staged = await pickedDocuments(samples)
    expect(staged.map((document) => document.mime)).toEqual(['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/markdown'])
    const portfolio = mkdtempSync(join(tmpdir(), 'dm-portfolio-'))
    f.h.picks.next = { canceled: false, filePaths: [portfolio] }
    const folder = await data(invoke<string>('pickPortfolioFolder', 0))
    const cult = await createdCult({ documents: staged.map((document) => document.stagedId), portfolioFolders: [folder] })
    // Restart: a new connection to the same app database file and a new store over a new document intake.
    const reopened = openAppDatabase(dirname(f.h.appDb.path))
    try {
      const fresh = createCultStore({ db: reopened, documents: createCultDocuments({ userData: f.h.rig.userData }) })
      expect(fresh.getCult(cult.id)).toEqual(cult)
      expect(fresh.getCult(cult.id)?.portfolioFolders).toEqual([realpathSync.native(portfolio)])
    } finally {
      reopened.close()
    }
    expectPrivateCopies(cult.id, samples)
    rmSync(portfolio, { recursive: true, force: true })
  })
})

/** Writes each sample under the rig's root and stages them all through `cults:pickDocuments`. */
async function pickedDocuments(samples: Record<string, Buffer>): Promise<{ stagedId: string; mime: string }[]> {
  f.h.picks.next = { canceled: false, filePaths: Object.entries(samples).map(([name, bytes]) => {
    const path = join(f.h.rig.root, name)
    writeFileSync(path, bytes)
    return path
  }) }
  return data(invoke<{ stagedId: string; mime: string }[]>('pickDocuments', 0))
}

/** Each sample sits once as `cult-documents/<cultId>/<sha256>.<ext>` with its bytes, mode 0600 off Windows. */
function expectPrivateCopies(cultId: string, samples: Record<string, Buffer>): void {
  const dir = join(realpathSync.native(f.h.rig.userData), 'cult-documents', cultId)
  const stored = Object.entries(samples).map(([name, bytes]) => ({ file: `${createHash('sha256').update(bytes).digest('hex')}${name.slice(name.lastIndexOf('.'))}`, bytes }))
  expect(readdirSync(dir).sort()).toEqual(stored.map((entry) => entry.file).sort())
  for (const { file, bytes } of stored) {
    expect(readFileSync(join(dir, file))).toEqual(bytes)
    if (process.platform !== 'win32') expect(statSync(join(dir, file)).mode & 0o777, file).toBe(0o600)
  }
}

/** A definition's keys with a folder no test tracks: malformed variants are refused before the folder is looked at. */
const SHAPE = { name: 'Order of the Cog', charter: 'Polish the brass.', scope: 'folder', folderPath: '/repo', archetype: 'general', magosName: 'Magos Ferrum', magosModelId: null, defaultTimeLimitMs: null }

describe('cults IPC: archetypes, custom slots and Plan Forge targets (c7)', () => {
  it('founds, lists and reads back a cult of each archetype', async () => {
    const epic = await desk().createEpic({ title: 'Target plan' })
    const resume = join(f.h.rig.root, 'resume.txt')
    writeFileSync(resume, 'Ten years of brass polishing.')
    f.h.picks.next = { canceled: false, filePaths: [resume] }
    const [staged] = await data(invoke<{ stagedId: string }[]>('pickDocuments', 0))
    const extra: Record<string, object> = {
      plan_forge: { targetEpicId: epic.id, defaultCap: 6 },
      custom: { slots: [{ id: 'scribe', workerType: 'custom', label: 'Scribe', mission: 'Record every rite.', required: true }] },
      job_hunt: { documents: [staged!.stagedId] }
    }
    for (const archetype of CULT_ARCHETYPES) {
      const cult = await createdCult({ name: `Cult ${archetype}`, archetype, ...extra[archetype] })
      expect(await data(invoke<CultView>('get', cult.id))).toEqual(cult)
      expect(cult).toMatchObject({ archetype, folderPath: f.h.rig.repo })
    }
    expect((await data(invoke<CultView[]>('list'))).map((cult) => cult.archetype).sort()).toEqual([...CULT_ARCHETYPES].sort())
  })
})

describe('cults IPC: Custom slots and Plan Forge targets (c7)', () => {
  it('keeps a Custom cult\'s ordered slots with their stable ids, labels and missions, and edits them in order', async () => {
    const slots = [
      { id: 'herald', workerType: 'custom', label: 'Herald', mission: 'Announce each finding.', required: true },
      { id: 'warden', workerType: 'security', label: 'Warden', mission: 'Guard the gates.', required: true },
      { id: 'archivist', workerType: 'custom', label: 'Archivist', mission: 'Keep the scrolls.', required: false }
    ]
    const cult = await createdCult({ archetype: 'custom', slots })
    expect(cult.slots).toEqual(slots)
    const reordered = [slots[2]!, slots[0]!, slots[1]!]
    const updated = await data(invoke<CultView>('update', cult.id, definition({ archetype: 'custom', slots: reordered })))
    expect(updated.slots.map((slot) => slot.id)).toEqual(['archivist', 'herald', 'warden'])
    expect(await invoke('create', definition({ archetype: 'custom', slots: [{ ...slots[0], id: 'a b' }] }))).toMatchObject(refused('invalid_input'))
    expect(await invoke('create', definition({ archetype: 'custom', slots: [{ ...slots[0], label: ' ' }] }))).toMatchObject(refused('invalid_input'))
  })

  it('refuses a Plan Forge target outside its folder and a Plan Forge cap below six', async () => {
    const epic = await desk().createEpic({ title: 'Target plan' })
    const forge = (overrides: object) => invoke('create', definition({ archetype: 'plan_forge', targetEpicId: epic.id, ...overrides }))
    expect(await forge({ targetEpicId: 'ep_01j0000000000000000000000z' })).toMatchObject(refused('invalid_input'))
    expect(await forge({ targetEpicId: null })).toMatchObject(refused('invalid_input'))
    expect(await forge({ defaultCap: 5 })).toMatchObject(refused('invalid_input'))
    expect(f.h.cults.listCults()).toEqual([])
    const cult = await data(forge({ defaultCap: 6 }) as Promise<CommandResult<CultView>>)
    expect(await invoke('update', cult.id, definition({ archetype: 'plan_forge', targetEpicId: epic.id, defaultCap: 5 }))).toMatchObject(refused('invalid_input'))
  })

  it('shows a Plan Forge run\'s target and its live council coverage, every required specialist missing at first', async () => {
    const epic = await desk().createEpic({ title: 'Target plan' })
    const { detail } = await startedRun({ archetype: 'plan_forge', targetEpicId: epic.id, defaultCap: 6 })
    expect(detail.targetEpicId).toBe(epic.id)
    expect(detail.slots.map((slot) => [slot.slotId, slot.origin, slot.required, slot.reportCount])).toEqual(
      STANDARD_WORKER_TYPES.map((type) => [type, 'definition_slot', true, 0]))
    expect(detail.missing).toEqual({ slots: [...STANDARD_WORKER_TYPES], workerTypes: [] })
    expect(detail.synthesis).toBeNull()
    expect(detail.members).toEqual([expect.objectContaining({ role: 'magos', typeOrigin: null, reported: false })])
    expect(await invoke('dismissAcolyte', detail.run.id, 'nobody')).toMatchObject(refused('not_found'))
  })
})

describe('cults IPC: run controls and events (c3)', () => {
  it('maps pause, resume and Stop to the supervisor and pushes each change as a cults:event snapshot', async () => {
    const { run, magos } = await startedRun()
    expect(lastSnapshot(run.id)?.run.state).toBe('running')

    const paused = await data(invoke<CultRunDetail>('pause', run.id))
    expect(paused.run.state).toBe('paused')
    await eventually(() => actionsOf(magos).includes('interrupt'), 'the interrupt')
    expect(lastSnapshot(run.id)?.run.state).toBe('paused')

    expect((await data(invoke<CultRunDetail>('resume', run.id))).run.state).toBe('running')
    expect(lastSnapshot(run.id)?.run.state).toBe('running')

    expect((await data(invoke<CultRunDetail>('stop', run.id))).run.state).toBe('shutting_down')
    await pastBackstop(run.id)
    expect(lastSnapshot(run.id)?.run.endReason).toBe('stopped')
  })

  it('maps raising the cap, a petition decision and a dismissal to the supervisor, each pushed live', async () => {
    const { run } = await startedRun()
    expect((await data(invoke<CultRunDetail>('raiseCap', run.id, run.cap + 2))).run.cap).toBe(run.cap + 2)
    expect(lastSnapshot(run.id)?.run.cap).toBe(run.cap + 2)
    expect(await invoke('raiseCap', run.id, run.cap)).toMatchObject(refused('invalid_input'))

    const petition = f.supervisor.petition(run.id, { kind: 'acolytes', additional: 2, reason: 'More hands.' })
    expect(await data(invoke('decidePetition', petition.id, true, 1))).toMatchObject({ id: petition.id, state: 'approved', granted: 1 })
    expect(lastSnapshot(run.id)?.run.cap).toBe(run.cap + 3)

    const acolyte = await f.supervisor.addAcolyte(run.id, { mission: 'Sweep the nave.', name: 'Acolyte Brass' })
    // A graceful dismissal asks the acolyte to exit, and it does.
    const dismissing = invoke('dismissAcolyte', run.id, acolyte.chatId)
    await eventually(() => actionsOf(acolyte).includes('shutdown'), 'the shutdown request')
    ptyOf(f.h, acolyte).exit()
    expect(await data(dismissing)).toMatchObject({ chatId: acolyte.chatId, state: 'dismissed' })
    expect(lastSnapshot(run.id)?.members.find((member) => member.chatId === acolyte.chatId)?.state).toBe('dismissed')
  })
})

describe('cults IPC: Kill now, run history, unsubscribe and delete (c3)', () => {
  it('kills a run at once and lists the cult\'s runs, newest first, as details', async () => {
    const { cult, run } = await startedRun()
    expect((await data(invoke<CultRunDetail>('killNow', run.id))).run).toMatchObject({ state: 'ended', endReason: 'killed' })
    const second = await data(invoke<CultRunDetail>('start', cult.id, { cap: 3 }))
    expect(second.run.cap).toBe(3)
    expect((await data(invoke<CultRunDetail[]>('runs', cult.id))).map((detail) => detail.run.id)).toEqual([second.run.id, run.id])
  })

  it('stops forwarding once unsubscribed', async () => {
    const { run } = await startedRun()
    f.stopForwarding()
    const before = f.pushed.length
    await data(invoke('pause', run.id))
    expect(f.pushed).toHaveLength(before)
  })

  it('ends an active run gracefully before deleting its cult, which the store alone refuses', async () => {
    const { cult, run } = await startedRun()
    expect(() => f.h.cults.deleteCult(cult.id)).toThrow(expect.objectContaining({ code: 'active_run_exists' }))
    const deleting = invoke('delete', cult.id)
    await pastBackstop(run.id)
    expect(await data(deleting)).toBeNull()
    expect(f.pushed.some((event) => event.snapshot.run.id === run.id && event.snapshot.run.state === 'ended' && event.snapshot.run.endReason === 'stopped')).toBe(true)
    expect(f.h.cults.getCult(cult.id)).toBeNull()
    expect(await invoke('get', cult.id)).toMatchObject(refused('not_found'))
  })
})

describe('cults IPC: deleting a cult waits for its runs to settle', () => {
  it('deletes the cult only once its stopped run has settled, never while a member control file is still being cleared', async () => {
    const { cult, run } = await startedRun()
    const deletions = deletionsSeen()
    holdClears()
    const deleting = invoke('delete', cult.id)
    await pastBackstop(run.id)
    // The end is told, but the members' control files are still being cleared: their chat folders are not removed under them.
    expect(deletions).toEqual([])
    f.clears.release()
    expect(await data(deleting)).toBeNull()
    expect(deletions).toEqual([0])
    expect(f.h.cults.getCult(cult.id)).toBeNull()
  })

  it('waits for a run that has ended but is still settling (Kill now) before deleting the cult', async () => {
    const { cult, run } = await startedRun()
    const deletions = deletionsSeen()
    holdClears()
    const killing = invoke('killNow', run.id)
    await eventually(() => lastSnapshot(run.id)?.run.state === 'ended', 'the killed run to end')
    const deleting = invoke('delete', cult.id)
    await settle()
    expect(deletions).toEqual([])
    f.clears.release()
    await data(killing)
    expect(await data(deleting)).toBeNull()
    expect(deletions).toEqual([0])
    expect(f.h.cults.getCult(cult.id)).toBeNull()
  })
})

/** Starts the member's chat again on the host, as reopening it does: a new launch with what it first started with. */
async function relaunch(folder: string, chatId: string): Promise<void> {
  const chat = f.h.rig.store.getChat({ folder, id: chatId })!
  await f.h.host.start(chat, ptyOf(f.h, { chatId }).start)
  await eventually(() => f.h.host.generationOf(chatId) !== null, 'the relaunch')
}

describe('cults IPC: a member launching while its run is paused', () => {
  it('re-sends the paused state to a member\'s new launch, whose control file starts afresh', async () => {
    const { run } = await startedRun()
    const acolyte = await f.supervisor.addAcolyte(run.id, { mission: 'Sweep the nave.', name: 'Acolyte Brass' })
    await data(invoke('pause', run.id))
    await eventually(() => actionsOf(acolyte).includes('interrupt'), 'the first interrupt')
    const first = f.h.host.generationOf(acolyte.chatId)
    // Its process exits and relaunches (a person reopens its chat) while it is still a member of the paused run.
    f.hearing.exits = false
    ptyOf(f.h, acolyte).exit({ exitCode: 1, signal: null })
    await settle()
    await relaunch(run.workDir, acolyte.chatId)
    const second = f.h.host.generationOf(acolyte.chatId)
    expect(second).not.toBe(first)
    // The paused state was sent to the new launch: a file stamped with its epoch holding the interrupt alone.
    await eventually(() => controlEpoch(acolyte) === second, 'the control file of the new launch')
    expect(actionsOf(acolyte)).toEqual(['interrupt'])
    f.hearing.exits = true
  })

  it('sends nothing to a relaunched member of a running run', async () => {
    const { run } = await startedRun()
    const acolyte = await f.supervisor.addAcolyte(run.id, { mission: 'Sweep the nave.', name: 'Acolyte Brass' })
    f.hearing.exits = false
    ptyOf(f.h, acolyte).exit({ exitCode: 1, signal: null })
    await settle()
    await relaunch(run.workDir, acolyte.chatId)
    await settle()
    expect(actionsOf(acolyte)).toEqual([])
    f.hearing.exits = true
  })
})

describe('cults IPC: Magos-created types and reports (c8)', () => {
  const TYPE = { displayName: 'Archivist', description: 'Keeps the records.', mission: 'Catalogue every finding.', rationale: 'No record keeper.', requiredForConclusion: true }

  it('delivers a Magos-created type, its assignment and its report live, marked magos_created', async () => {
    const { run, magos } = await startedRun()
    await command(magos, 'cult_create_worker_type', TYPE)
    expect(lastSnapshot(run.id)?.workerTypes).toEqual([expect.objectContaining({
      id: 'dyn_1', ...TYPE, origin: 'magos_created', state: 'active', assignedChatIds: [], reportCount: 0, creatorMemberId: magos.chatId
    })])
    expect(lastSnapshot(run.id)?.missing.workerTypes).toEqual(['dyn_1'])

    await command(magos, 'cult_summon_acolyte', { name: 'Acolyte Keeper', mission: 'Keep it.', workerTypeId: 'dyn_1' })
    const keeper = lastSnapshot(run.id)!.members.find((member) => member.displayName === 'Acolyte Keeper')!
    expect(keeper).toMatchObject({ runWorkerTypeId: 'dyn_1', workerType: null, slotId: null, typeOrigin: 'magos_created', reported: false })
    expect(lastSnapshot(run.id)?.workerTypes[0]?.assignedChatIds).toEqual([keeper.chatId])

    await command(keeper, 'cult_conclude_service', { report: 'Every finding is catalogued.' })
    await eventually(() => lastSnapshot(run.id)?.workerTypes[0]?.reportCount === 1, 'the report to be pushed')
    expect(lastSnapshot(run.id)?.members.find((member) => member.chatId === keeper.chatId)?.reported).toBe(true)
    expect(lastSnapshot(run.id)?.missing.workerTypes).toEqual([])
  })

  it('refuses every renderer input that would create a run type or forge a member\'s resolved type', async () => {
    const { cult, run, magos } = await startedRun({ archetype: 'custom', slots: [{ id: 'scribe', workerType: 'custom', label: 'Scribe', mission: 'Write.', required: false }] })
    await command(magos, 'cult_create_worker_type', TYPE)
    const base = definition({ archetype: 'custom', slots: cult.slots })
    const forged: [string, unknown[]][] = [
      ['update', [cult.id, { ...base, workerTypes: [{ ...TYPE, id: 'dyn_9' }] }]],
      ['update', [cult.id, { ...base, slots: [{ ...cult.slots[0], runWorkerTypeId: 'dyn_1' }] }]],
      ['update', [cult.id, { ...base, slots: [{ ...cult.slots[0], workerType: 'dyn_1' }] }]],
      ['update', [cult.id, { ...base, slots: [{ ...cult.slots[0], origin: 'magos_created' }] }]],
      ['create', [{ ...base, members: [{ chatId: magos.chatId, workerType: 'security' }] }]],
      ['start', [cult.id, { workerTypes: [TYPE] }]],
      ['start', [cult.id, { runWorkerTypeId: 'dyn_1' }]]
    ]
    for (const [method, args] of forged) expect(await invoke(method, ...args), `${method} ${JSON.stringify(args[1])}`).toMatchObject(refused('invalid_input'))
    expect(f.h.cults.listWorkerTypes(run.id).map((type) => type.id)).toEqual(['dyn_1'])
    expect(f.h.cults.getCult(cult.id)?.slots).toEqual(cult.slots)
    expect(f.h.cults.listMembers(run.id).map((member) => [member.workerType, member.runWorkerTypeId])).toEqual([[null, null]])
  })
})

describe('cults IPC: the live Shrine (DM-632)', () => {
  /** A member command through the pipe that is refused, with its code. */
  async function refusedCode(member: { chatId: string }, op: string, args: object): Promise<string> {
    const token = ptyOf(f.h, member).spec.env['DM_SESSION_TOKEN']!
    const reply: NamingReply = await createDesktopClient({ env: { DM_DESKTOP_PIPE: f.pipe.address, DM_SESSION_TOKEN: token } }).request({ op, args } as NamingOperation)
    return reply.ok ? 'accepted' : reply.error.code
  }

  it('a Magos and an acolyte publish through cult_publish_shrine; each publish and each edit reaches cults:event with a new revision', async () => {
    const { run, magos } = await startedRun()
    const page = join(run.workDir, 'shrine.html')
    writeFileSync(page, '<h1>Gerry, day 1</h1>')
    expect(await command(magos, 'cult_publish_shrine', { path: 'shrine.html' })).toEqual({ shrinePath: page, kind: 'html', revision: '1' })
    expect(lastSnapshot(run.id)?.shrine).toMatchObject({ path: page, revision: '1', kind: 'html', publishedBy: 'Magos Ferrum' })

    writeFileSync(page, '<h1>Gerry, day 2: a new leaf</h1>')
    // The watch's reconcile runs on the run clock: the edit is told whether or not the OS delivered its event.
    f.clock.advance(0)
    await f.shrines.settled()
    expect(lastSnapshot(run.id)?.shrine?.revision).toBe('2')
    expect(lastSnapshot(run.id)?.shrine).toMatchObject({ path: page, publishedBy: 'Magos Ferrum' })

    await command(magos, 'cult_summon_acolyte', { mission: 'Paint Gerry.', name: 'Acolyte Brass' })
    const brass = (await data(invoke<CultRunDetail[]>('runs', run.cultId)))[0]!.members.find((member) => member.displayName === 'Acolyte Brass')!
    writeFileSync(join(run.workDir, 'gerry.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(await command(brass, 'cult_publish_shrine', { path: 'gerry.svg' })).toMatchObject({ kind: 'image', revision: '3' })
    expect(lastSnapshot(run.id)?.shrine).toMatchObject({ kind: 'image', revision: '3', publishedBy: 'Acolyte Brass' })
  })

  it('refuses an unsafe candidate over the pipe with shrine_refused, and records nothing', async () => {
    const { run, magos } = await startedRun()
    writeFileSync(join(run.workDir, 'notes.txt'), 'plain')
    expect(await refusedCode(magos, 'cult_publish_shrine', { path: 'notes.txt' })).toBe('shrine_refused')
    expect(await refusedCode(magos, 'cult_publish_shrine', { path: '../../outside.png' })).toBe('shrine_refused')
    expect(await refusedCode(magos, 'cult_publish_shrine', { path: 'a.png', runId: run.id })).toBe('invalid_request')
    expect(f.h.cults.getRun(run.id)?.shrinePath).toBeNull()
  })

  it('stops watching the Shrine when the run ends', async () => {
    const { run, magos } = await startedRun()
    writeFileSync(join(run.workDir, 'shrine.png'), 'png')
    await command(magos, 'cult_publish_shrine', { path: 'shrine.png' })
    expect(f.shrines.watching(run.id)).toBe(true)
    await data(invoke('killNow', run.id))
    expect(f.shrines.watching(run.id)).toBe(false)
  })
})

describe('cults IPC: folders, slot holders, retired types and the synthesis in run details', () => {
  const OPTIONAL = { displayName: 'Archivist', description: 'Keeps the records.', mission: 'Catalogue every finding.', rationale: 'No record keeper.', requiredForConclusion: false }

  it('refuses a folder cult with no folder, and founds a sanctum cult with none', async () => {
    expect(await invoke('create', definition({ folderPath: null }))).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'A folder cult needs a tracked folder.' } })
    expect(f.h.cults.listCults()).toEqual([])
    expect(await createdCult({ scope: 'sanctum', folderPath: null })).toMatchObject({ scope: 'sanctum', folderPath: null })
  })

  it('marks a roster slot holder definition_slot and a retired Magos-created type retired', async () => {
    const { cult, run, magos } = await startedRun({ archetype: 'custom', slots: [{ id: 'scribe', workerType: 'custom', label: 'Scribe', mission: 'Write.', required: false }] })
    await command(magos, 'cult_summon_acolyte', { name: 'Acolyte Scribe', mission: 'Write it down.', slotId: 'scribe' })
    await command(magos, 'cult_create_worker_type', OPTIONAL)
    await command(magos, 'cult_retire_worker_type', { workerTypeId: 'dyn_1', reason: 'The scribe keeps the records.' })
    const [detail] = await data(invoke<CultRunDetail[]>('runs', cult.id))
    expect(detail!.members.find((member) => member.displayName === 'Acolyte Scribe')).toMatchObject({ slotId: 'scribe', typeOrigin: 'definition_slot' })
    expect(detail!.workerTypes).toEqual([expect.objectContaining({ id: 'dyn_1', state: 'retired', assignedChatIds: [] })])
    expect(detail!.missing.workerTypes).toEqual([])
    expect(lastSnapshot(run.id)?.workerTypes[0]?.state).toBe('retired')
  })

  it('counts the accepted and rejected recommendations of a Plan Forge run\'s latest synthesis', async () => {
    const epic = await desk().createEpic({ title: 'Target plan' })
    const { cult, magos } = await startedRun({ archetype: 'plan_forge', targetEpicId: epic.id, defaultCap: 6 })
    const recommendation = (workerType: string, decision: string) => ({ workerType, recommendation: `Advice of ${workerType}.`, decision, reason: 'Weighed.' })
    await command(magos, 'cult_record_synthesis', { draftRevision: 2, recommendations: [recommendation('security', 'accepted'), recommendation('quality', 'rejected'), recommendation('ui_ux', 'rejected')] })
    const [detail] = await data(invoke<CultRunDetail[]>('runs', cult.id))
    expect(detail!.synthesis).toEqual({ draftRevision: 2, accepted: 1, rejected: 2, recordedAt: expect.any(String) })
  })

  it('announces no run change for a command from a chat that is no member, and still answers it', async () => {
    const changed: string[] = []
    const dispatch = announcingDispatcher(async () => ({ applied: true }), { memberOf: () => null, changed: (runId) => void changed.push(runId) })
    const context = { binding: { chatId: 'ch_outsider' } } as Parameters<typeof dispatch>[1]
    expect(await dispatch({ op: 'cult_status', args: {} } as NamingOperation, context)).toEqual({ applied: true })
    expect(changed).toEqual([])
  })
})

describe('cults IPC: a Shrine recorded without its publish event', () => {
  it('shows it with no publisher, last changed when the run started', async () => {
    const { cult, run } = await startedRun()
    f.h.appDb.run("UPDATE cult_runs SET shrine_path = ?, shrine_revision = '1' WHERE id = ?", join(run.workDir, 'shrine.png'), run.id)
    const [detail] = await data(invoke<CultRunDetail[]>('runs', cult.id))
    expect(detail!.shrine).toEqual({ path: join(run.workDir, 'shrine.png'), revision: '1', kind: 'image', publishedBy: null, updatedAt: run.startedAt })
  })
})

describe('cults IPC: the Job hunt board (DM-1135)', () => {
  /** A Job hunt run straight in the store: one job kept, one rejected, one withdrawn, and a resume revision on the kept one. */
  async function huntBoard(resumeBytes: string) {
    const resume = join(f.h.rig.root, 'resume.md')
    writeFileSync(resume, '# Me')
    const [staged] = await f.h.documents.stage([resume])
    const cult = f.h.cults.createCult(folderCultInput(f.h, { archetype: 'job_hunt', documents: [staged!.stagedId] }))
    const run = f.h.cults.startRun(cult.id, { workDir: f.h.rig.repo })
    f.h.cults.transitionRun(run.id, { type: 'started' })
    for (const slotId of ['job_hunter', 'disgruntled_recruiter', 'outsourcing_recruiter']) f.h.cults.addMember(run.id, { chatId: slotId, role: 'acolyte', slotId })
    const job = (n: number) => f.h.cults.recordJob(run.id, 'job_hunter', {
      company: `Acme ${n}`, title: 'Staff Engineer', url: `https://acme.example/jobs/${n}`, location: 'Remote', remote: 'remote', salaryText: '',
      source: 'Acme careers', matchRationale: 'Fits.', evidence: 'The posting.'
    }).jobId
    const [kept, rejected, withdrawn] = [job(1), job(2), job(3)]
    f.h.cults.recordVerdict(run.id, 'disgruntled_recruiter', { jobId: kept, verdict: 'keep', reason: 'Remote.' })
    f.h.cults.recordVerdict(run.id, 'disgruntled_recruiter', { jobId: rejected, verdict: 'reject', reason: 'Onsite only.' })
    f.h.cults.withdrawJob(run.id, 'job_hunter', { jobId: withdrawn, reason: 'Taken down.' })
    const stored = f.h.cults.recordResume(run.id, 'outsourcing_recruiter', { jobId: kept, bytes: new TextEncoder().encode(resumeBytes), changeSummary: 'Led with Go.' })
    return { run, kept, stored }
  }

  it('answers each job with its state, verdicts and resumes, and the latest resume read from main\'s stored copy', async () => {
    const { run, kept, stored } = await huntBoard('# Targeted <script>alert(1)</script>')
    const board = await data(invoke<CultJobBoardEntry[]>('jobs', run.id))
    expect(board.map((entry) => [entry.job.company, entry.state, entry.resumeText])).toEqual([
      ['Acme 1', 'fact_check_pending', '# Targeted <script>alert(1)</script>'], ['Acme 2', 'rejected', null], ['Acme 3', 'withdrawn', null]
    ])
    const [entry] = board
    expect(entry!.job.id).toBe(kept)
    expect(entry!.verdicts).toEqual([expect.objectContaining({ kind: 'recruiter', verdict: 'keep', reason: 'Remote.' })])
    expect(entry!.resumes).toEqual([expect.objectContaining({ revision: 1, sha256: stored.sha256, changeSummary: 'Led with Go.' })])
    expect(entry!.resumes[0]!.path).toContain(join('runs', run.id, 'resumes', `${stored.sha256}.md`))
  })

  it('answers null resume text when the stored copy is gone, an empty board for another run, and refuses bad or unknown run ids', async () => {
    const { run } = await huntBoard('# Targeted')
    const [entry] = await data(invoke<CultJobBoardEntry[]>('jobs', run.id))
    rmSync(entry!.resumes[0]!.path)
    expect((await data(invoke<CultJobBoardEntry[]>('jobs', run.id)))[0]!.resumeText).toBeNull()
    const other = await startedRun()
    expect(await data(invoke('jobs', other.run.id))).toEqual([])
    expect(await invoke('jobs', 'cr_unknown')).toMatchObject(refused('not_found'))
    expect(await invoke('jobs', '../cr_1')).toMatchObject(refused('invalid_input'))
    expect(await invoke('jobs', { runId: run.id })).toMatchObject(refused('invalid_input'))
  })
})
