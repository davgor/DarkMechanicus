import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatRecord } from '../../shared/agents/chat'
import type { SourceCheckouts } from '../desktop/sourceCheckout'
import type { NamingOperationContext } from '../naming/controlPipe'
import { restartMarkerHook } from '../agentChat/restartResume'
import { createChatStore, type ChatRef } from './chatStore'
import { MAX_REPAIR_RESUMES, resumeOpenRepairs } from './repairResume'
import { createToolingRecovery } from './toolingRecovery'
import { createRecoveryStore, type RecoveryIncident } from './toolingRecoveryStore'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const diagnostic = { command: 'get_ticket', code: 'internal_error', message: 'Fixture failure', reproduction: 'Read the ticket', expected: 'Return it' }
const TARGET = { kind: 'darkmechanicus_source' as const, projectId: 'pj_fixture', projectName: 'Dark Mechanicus fixture' }

/** One app's stores after a restart: incidents and chats on disk, no live process, no caller guard in memory. */
function stores() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm1112-resume-'))); roots.push(root)
  const source = join(root, 'source')
  const store = createChatStore({ root: join(root, 'chats') })
  const incidents = createRecoveryStore({ userData: root })
  const caller = store.createChat({ folder: root, agent: 'claude', model: null, role: 'orchestrator', allowSave: false, title: 'Epic Magos' })
  const cards = new Map<string, 'open' | 'done' | 'removed'>()
  const live = new Set<string>()
  const terminalLive = new Set<string>()
  const requireAvailable = vi.fn<SourceCheckouts['requireAvailable']>(() => ({ path: source, target: TARGET }))
  const deps = {
    source: { requireAvailable }, store, incidents, version: () => '0.98.0', transportProblem: () => null, repairSurface: () => 'gui' as const,
    createCard: vi.fn(async () => 'kc_new'), play: vi.fn(async () => {}),
    card: vi.fn(async (_folder: string, cardId: string) => cards.get(cardId) ?? 'removed'),
    notifyPeers: async () => {}, authorizeLaunch: vi.fn(), runEpic: async () => null,
    start: vi.fn(async (chat: ChatRecord) => { live.add(chat.id); return { state: 'running' as const } }),
    running: (chat: ChatRecord) => live.has(chat.id),
    delivery: { hasInput: () => true, queue: async () => {}, received: () => true, wake: async () => null }
  }
  return { root, source, store, incidents, caller, cards, live, terminalLive, requireAvailable, deps }
}

function fixture() {
  const { root, source, store, incidents, caller, cards, live, terminalLive, requireAvailable, deps } = stores()
  const broker = createToolingRecovery(deps)
  const recovery = {
    closeFinished: async () => { const failures = await broker.closeFinished(); if (failures.length > 0) throw failures[0] },
    openRepairs: () => broker.openStarted(),
    restartRepair: (id: string, resume: (repair: ChatRecord, text: string) => Promise<string | null>) => broker.restart(id, resume)
  }
  const sent: string[] = []
  const calls: string[] = []
  const sessions = {
    isLive: (ref: ChatRef) => live.has(ref.id),
    setSurface: vi.fn(async (ref: ChatRef, surface: 'gui' | 'terminal') => {
      calls.push(`setSurface ${ref.id}`)
      if (terminalLive.has(ref.id)) throw new Error('The terminal is running; stopping it needs explicit confirmation.')
      store.updateChat(ref, { surface })
      return undefined as never
    }),
    // The GUI manager's send: a lazy start under the launch guard, then one user turn.
    send: vi.fn(async (ref: ChatRef, input: { text: string }) => {
      calls.push(`send ${ref.id}`)
      await broker.assertLaunch(store.getChat(ref)!, undefined)
      live.add(ref.id); sent.push(`${ref.id} ${input.text}`)
    })
  }
  const terminals = { isLive: (ref: ChatRef) => terminalLive.has(ref.id) }
  const logs: string[] = []
  const log = { info: (message: string) => { logs.push(message) }, warn: (message: string) => { logs.push(message) } }
  /** An incident as an escalate leaves it: card filed and played, repair chat created with a stored session and started. */
  const seed = (key: string, fields: Partial<RecoveryIncident> = {}, surface: 'gui' | 'terminal' = 'gui') => {
    const id = `ti_${key}`
    const cardId = `kc_${key}`
    cards.set(cardId, 'open')
    const repair = store.createChat({ folder: source, agent: 'claude', model: null, role: 'orchestrator', allowSave: false, surface,
      title: `Techmarine: ${key}`, cardId, repairIncidentId: id, firstPrompt: 'Kickoff' })
    store.updateChat(repair, { sessionId: `session-${key}`, firstPromptDelivery: 'submitted', kickoffSent: true })
    incidents.put({ id, callerIncidentId: key, caller: { folder: caller.folder, id: caller.id }, version: '0.97.0', diagnostic,
      sourceFolder: source, sourceIdentity: JSON.stringify(TARGET), cardId, repairChatId: repair.id, startup: 'running', startAttempted: true,
      problem: null, messages: [], available: null, closed: null, ...fields })
    return { id, cardId, repair: store.getChat(repair)! }
  }
  const run = () => resumeOpenRepairs({ recovery, sessions, terminals, log })
  return { root, source, store, incidents, caller, cards, live, terminalLive, requireAvailable, deps, broker, sessions, sent, calls, logs, seed, run }
}

const text = (id: string, cardId: string) => `[App restarted: continue Techmarine repair ${id} on card ${cardId}; read recover_tooling status first]`

it('resumes only open, started incidents, each on its same chat with the fixed restart text once', async () => {
  const f = fixture()
  const open = f.seed('open')
  f.seed('never-started', { startAttempted: false, startup: 'not_started' })
  f.seed('closed', { closed: { at: '2026-11-29T00:00:00.000Z', reason: 'caller_resumed' } })
  f.incidents.put({ ...f.incidents.get(f.seed('no-chat').id)!, repairChatId: null })
  await f.run()
  expect(f.sent).toEqual([`${open.repair.id} ${text(open.id, open.cardId)}`])
  expect(f.incidents.get(open.id)).toMatchObject({ startup: 'running', problem: null })
  expect(f.store.getChat(open.repair)).toMatchObject({ sessionId: 'session-open', surface: 'gui' })
})

it('never resumes an incident the caller closed after availability, and its launch stays refused', async () => {
  const f = fixture()
  const { id, repair } = f.seed('resumed')
  const context = { binding: { grantId: 'gr', folder: f.caller.folder, chatId: f.caller.id, generation: 'g', signal: new AbortController().signal, assertCurrent() {} },
    signal: new AbortController().signal, deadline: Infinity, remainingMs: () => 1000, assertActive() {}, publish: (fn: () => void) => fn() } as NamingOperationContext
  f.incidents.put({ ...f.incidents.get(id)!, available: { version: '0.98.0', evidence: 'Reviewed' } })
  expect(await f.broker({ action: 'resume', incidentId: id }, context)).toMatchObject({ closed: { reason: 'caller_resumed' } })
  await f.run()
  expect(f.sent).toEqual([])
  await expect(f.broker.assertLaunch(repair, undefined)).rejects.toThrow('is closed (caller_resumed)')
})

it('closes incidents whose card is done or gone, or whose repair chat was removed, before resuming any', async () => {
  const f = fixture()
  const done = f.seed('done'); f.cards.set(done.cardId, 'done')
  const gone = f.seed('gone'); f.cards.delete(gone.cardId)
  const removed = f.seed('removed'); f.store.deleteChat(removed.repair)
  const archived = f.seed('archived'); f.store.updateChat(archived.repair, { archived: true })
  await f.run()
  expect(f.sent).toEqual([])
  expect([done, gone, removed, archived].map(({ id }) => f.incidents.get(id)?.closed?.reason)).toEqual(['card_done', 'card_removed', 'repair_chat_removed', 'repair_chat_removed'])
})

it('switches a legacy terminal repair chat to the GUI first and leaves a live terminal alone', async () => {
  const f = fixture()
  const legacy = f.seed('legacy', {}, 'terminal')
  const running = f.seed('running', {}, 'terminal'); f.terminalLive.add(running.repair.id)
  await f.run()
  expect(f.calls).toEqual([`setSurface ${legacy.repair.id}`, `send ${legacy.repair.id}`])
  expect(f.store.getChat(legacy.repair)?.surface).toBe('gui')
  expect(f.store.getChat(running.repair)?.surface).toBe('terminal')
  expect(f.sent).toEqual([`${legacy.repair.id} ${text(legacy.id, legacy.cardId)}`])
  expect(f.incidents.get(running.id)).toMatchObject({ startup: 'running', problem: null })
})

it('records a refusal or launch failure as the incident problem once, never retrying, and goes on with the next', async () => {
  const f = fixture()
  const failing = f.seed('failing')
  const next = f.seed('next')
  f.sessions.send.mockImplementationOnce(async () => { throw new Error('The agent process did not start.') })
  await f.run()
  expect(f.incidents.get(failing.id)).toMatchObject({ startup: 'failed', problem: 'The agent process did not start.' })
  expect(f.sessions.send.mock.calls.map(([ref]) => ref.id)).toEqual([failing.repair.id, next.repair.id])
  expect(f.incidents.get(next.id)).toMatchObject({ startup: 'running', problem: null })
  expect(f.logs.some(line => line.includes(failing.id))).toBe(true)
})

it('refuses a changed source identity with its conflict text as the problem and launches nothing', async () => {
  const f = fixture()
  const { id } = f.seed('moved')
  f.requireAvailable.mockReturnValue({ path: f.source, target: { ...TARGET, projectId: 'pj_replaced' } })
  await f.run()
  expect(f.sessions.send).not.toHaveBeenCalled()
  expect(f.incidents.get(id)).toMatchObject({ startup: 'failed', problem: 'The associated source identity changed; this incident was not routed elsewhere.' })
})

it(`resumes at most ${MAX_REPAIR_RESUMES} incidents per start`, async () => {
  const f = fixture()
  for (let n = 0; n < MAX_REPAIR_RESUMES + 2; n++) f.seed(`many-${n}`)
  await f.run()
  expect(f.sent).toHaveLength(MAX_REPAIR_RESUMES)
  expect(f.logs).toContain(`Repair resume resumes only ${MAX_REPAIR_RESUMES} of ${MAX_REPAIR_RESUMES + 2} open repair incidents.`)
})

it('is serialized with a concurrent replayed escalate on the incident lane: one process, one restart message', async () => {
  const f = fixture()
  const { id, repair } = f.seed('raced')
  const context = { binding: { grantId: 'gr', folder: f.caller.folder, chatId: f.caller.id, generation: 'replayed', signal: new AbortController().signal, assertCurrent() {} },
    signal: new AbortController().signal, deadline: Infinity, remainingMs: () => 1000, assertActive() {}, publish: (fn: () => void) => fn() } as NamingOperationContext
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const send = f.sessions.send.getMockImplementation()!
  f.sessions.send.mockImplementationOnce(async (ref, input) => { await held; await send(ref, input) })
  const resuming = f.run()
  await vi.waitFor(() => expect(f.sessions.send).toHaveBeenCalledOnce())
  // The incident id the caller gave hashes to a different broker id here, so key the replay to the seeded incident.
  const replay = f.broker({ action: 'status', incidentId: id }, context)
  let replayed = false
  void replay.then(() => { replayed = true })
  // Every dependency here settles in microtasks: one macrotask turn lets an unserialized operation finish.
  await new Promise(resolve => setImmediate(resolve))
  expect(replayed).toBe(false)
  release()
  await resuming
  expect(await replay).toMatchObject({ startup: 'running' })
  expect(f.sent).toEqual([`${repair.id} ${text(id, 'kc_raced')}`])
  expect(f.deps.start).not.toHaveBeenCalled()
})

it('never lists a repair chat in the update-restart marker, so it is resumed once, by its incident', () => {
  const f = fixture()
  f.seed('marker')
  // Even a repair chat that somehow carries a run id is left to its incident.
  f.store.createChat({ folder: f.source, agent: 'claude', model: null, role: 'orchestrator', allowSave: false, runId: 'run-2', surface: 'gui', repairIncidentId: 'ti_marker' })
  const magos = f.store.createChat({ folder: f.source, agent: 'claude', model: null, role: 'orchestrator', allowSave: false, runId: 'run-1', surface: 'gui' })
  const file = join(f.root, 'restart-resume.json')
  restartMarkerHook({ file, version: () => '0.98.0', now: () => new Date(), folders: () => [f.source], store: f.store, live: () => true, log: { info() {}, warn() {} } })()
  expect(JSON.parse(readFileSync(file, 'utf8')).chats).toEqual([{ folder: f.source, chatId: magos.id }])
})
