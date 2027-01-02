import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { suspendAgentMailEndpoint } from '../../core/services/agentMail'
import { findEndpointByChat, readInbox } from '../../core/services/agentMailStore'
import { openWorkspace } from '../../core/workspace'
import type { CultInput, CultPetitionView, CultView } from '../../shared/cults/cult'
import { CULT_EVENT_CHANNEL, type CultModelsView, type CultPipelinePage, type CultRunDetail } from '../../shared/cults/cultApi'
import { SHRINE_HTML_CSP, SHRINE_SCHEME, shrineUrl } from '../../shared/cults/shrine'
import type { GrantView } from '../../shared/domain/views'
import type { CommandResult } from '../../shared/desktop/api'
import { seedForgeFixture } from '../../test/forgeFixture'
import { createChatStore } from '../agents/chatStore'
import { cultControlPath } from '../cults/cultControl'
import { createCultStore } from '../cults/cultStore'
import { gate } from '../terminals/__mocks__/terminalSessionsRig'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { fakeAgentFixture } from '../agentChat/__mocks__/agentChatRig'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { installOfflineOmpGui, type OfflineOmpHost } from './__mocks__/offlineOmpGui'
import type { ProcessRunner } from './agentProbe'
import type * as AgentProcessModule from '../agentChat/agentProcess'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const definition = (folderPath: string): CultInput => ({
  name: 'Archive Circle', charter: 'Catalogue the synthetic records.', scope: 'folder', folderPath,
  archetype: 'general', magosName: 'Magos Ferrum', magosModelId: null, defaultTimeLimitMs: null, defaultCap: 3
})
const refused = (code: string) => ({ ok: false, error: { code } })
const cultCall = <T>(f: BridgeFixture, method: string, ...args: unknown[]) =>
  data(f.invoke<CommandResult<T>>(`cults:${method}`, ...args))

it('validates a Plan Forge target in its own tracked workspace and persists the definition across desktop restarts', async () => {
  const f = await bridgeFixture()
  const home = await track(f, 'plans')
  const other = await track(f, 'other-plans')
  await f.command(home.path, 'initializeRepository', { name: 'Plans' })
  await f.command(other.path, 'initializeRepository', { name: 'Other plans' })
  const local = await f.command<{ id: string }>(home.path, 'createEpic', { title: 'Local plan' })
  const foreign = await f.command<{ id: string }>(other.path, 'createEpic', { title: 'Other workspace plan' })
  const plan = { ...definition(home.path), archetype: 'plan_forge', defaultCap: 6 }
  expect(await f.invoke('cults:create', { ...plan, targetEpicId: foreign.id })).toMatchObject(refused('invalid_input'))
  expect(await cultCall<CultView[]>(f, 'list')).toEqual([])
  const cult = await cultCall<CultView>(f, 'create', { ...plan, targetEpicId: local.id })
  expect(cult).toMatchObject({ folderPath: home.path, archetype: 'plan_forge', targetEpicId: local.id })
  const charter = 'Review only the local plan.'
  await cultCall(f, 'update', cult.id, { ...plan, targetEpicId: local.id, charter })
  expect(await cultCall<CultModelsView>(f, 'models', 'omp', true)).toEqual({
    options: [], reason: 'OMP is not connected, so no model can be offered.'
  })
  expect(await cultCall<CultModelsView>(f, 'models', 'antigravity', true)).toEqual({
    options: [], reason: 'Antigravity is not connected, so no model can be offered.'
  })
  await f.finish()

  const reopened = await bridgeFixture({ home: f.root })
  expect(await cultCall<CultView[]>(reopened, 'list')).toMatchObject([
    { id: cult.id, folderPath: home.path, charter, targetEpicId: local.id }
  ])
  await cultCall(reopened, 'delete', cult.id)
  expect(await reopened.invoke('cults:get', cult.id)).toMatchObject(refused('not_found'))
  expect(await reopened.command(home.path, 'getEpic', { epicId: local.id })).toMatchObject({ id: local.id })
})

it('recovers a run left active on disk without launching a replacement Magos', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'interrupted-archive')
  const cult = await cultCall<CultView>(f, 'create', definition(folder.path))
  await f.finish()

  let runId: string | undefined
  const reopened = await bridgeFixture({ home: f.root, seed: (userData) => {
    const db = openAppDatabase(userData)
    try {
      // State left by a crashed desktop, without a real PID or grant to reap.
      const store = createCultStore({ db })
      const run = store.startRun(cult.id, { workDir: folder.path })
      store.transitionRun(run.id, { type: 'started' })
      runId = run.id
    } finally {
      db.close()
    }
  } })
  if (runId === undefined) throw new Error('Failed to seed an interrupted run')
  await vi.waitFor(async () => {
    expect(await cultCall<CultRunDetail[]>(reopened, 'runs', cult.id)).toMatchObject([
      { run: { id: runId, state: 'ended', endReason: 'interrupted' } }
    ])
  })
  expect(desktop.startPty).not.toHaveBeenCalled()
  expect(reopened.bridge.chats.busy()).toBe(false)
})

const MODEL = 'anthropic/archive-test'

function offlineOmp(): OfflineOmpHost {
  // Replace only executable stdout and the GUI process transport; no provider, credential, or native consent is involved.
  const probe: ProcessRunner = async (launch) => {
    if (launch.file !== process.execPath) throw new Error('Unexpected probe executable')
    const [action] = launch.args
    if (action === 'usage') return { kind: 'exited', exitCode: 0, output: JSON.stringify({
      reports: [], accountsWithoutUsage: [{ provider: 'anthropic' }], disabledCredentials: [], capacity: {}
    }) }
    if (action === 'models') return { kind: 'exited', exitCode: 0, output: JSON.stringify({ models: [
      { provider: 'anthropic', kind: 'chat', selector: MODEL, name: 'Archive Test', cost: { output: 1 }, pricingStatus: 'fixed' }
    ] }) }
    throw new Error('Unexpected OMP probe')
  }
  vi.doMock('./agentProbeNode', async (original) => ({ ...await original<typeof AgentProbeNodeModule>(), runProcess: probe }))
  const { host, restore } = installOfflineOmpGui()
  cleanup(() => {
    vi.doUnmock('./agentProbeNode')
    restore()
  })
  return host
}

function connectOmp(userData: string): void {
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

async function cultArchive(): Promise<{ f: BridgeFixture; host: OfflineOmpHost; path: string }> {
  const host = offlineOmp()
  const f = await bridgeFixture()
  vi.stubEnv('PI_CODING_AGENT_DIR', join(f.root, 'omp-agent'))
  connectOmp(f.userData)
  desktop.keepAwake.mockReturnValue(12)
  const { path } = await track(f, 'archive')
  await f.command(path, 'initializeRepository', { name: 'Archive' })
  return { f, host, path }
}

it('binds Plan Forge to its actual workspace revision and refuses conclusion after an external edit', async () => {
  const { f, host, path } = await cultArchive()
  const { id: epicId } = await f.command<{ id: string }>(path, 'createEpic', { title: 'Catalogue plan' })
  const cult = await cultCall<CultView>(f, 'create', { ...definition(path), archetype: 'plan_forge', targetEpicId: epicId, defaultCap: 6 })
  const launched = await cultCall<CultRunDetail>(f, 'start', cult.id, {})
  expect(launched).toMatchObject({ run: { state: 'running' }, targetEpicId: epicId })
  const magos = createDesktopClient({ env: host.last().spec.env })
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject({
    ok: true, data: { planForge: { state: 'collecting', missingFixed: expect.arrayContaining(['security', 'quality']) } }
  })
  expect(await magos.request({ op: 'cult_summon_acolyte', args: { slotId: 'security', mission: 'Review the archive plan.' } }))
    .toMatchObject({ ok: true })
  const specialist = createDesktopClient({ env: host.last().spec.env })
  expect(await specialist.request({ op: 'cult_conclude_service', args: { report: 'The inventory is isolated.' } }))
    .toMatchObject({ ok: true, data: { reportStored: true } })
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject({
    ok: true, data: { planForge: { state: 'collecting', missingFixed: expect.not.arrayContaining(['security']) } }
  })
  const memberId = (await cultCall<CultRunDetail[]>(f, 'runs', cult.id))[0]?.members.find(member => member.role === 'acolyte')?.chatId
  if (memberId === undefined) throw new Error('Expected the reporting specialist')
  const control = cultControlPath(f.userData, memberId)
  await vi.waitFor(() => expect(JSON.parse(readFileSync(control, 'utf8'))).toMatchObject({
    actions: expect.arrayContaining([expect.objectContaining({ action: 'shutdown' })])
  }))
  host.last().exit()
  await f.command(path, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'amend', sprint: '1', ticket: { title: 'Audit the archive inventory' } }]
  })
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject({
    ok: true, data: { planForge: { state: 'stale' } }
  })
  expect(await magos.request({ op: 'cult_conclude_run', args: { chronicle: 'Resolved.' } })).toMatchObject(refused('target_stale'))
  const [run] = await cultCall<CultRunDetail[]>(f, 'runs', cult.id)
  expect(run?.run).toMatchObject({ state: 'running', chronicle: null })
  await cultCall(f, 'killNow', launched.run.id)
})

it('exposes approved folder access only to its live Magos and revokes it on stop', async () => {
  const { f, host, path } = await cultArchive()
  const { path: library } = await track(f, 'library')
  await f.command(library, 'initializeRepository', { name: 'Library' })
  const cult = await cultCall<CultView>(f, 'create', definition(path))
  const launched = await cultCall<CultRunDetail>(f, 'start', cult.id, {})
  const magos = createDesktopClient({ env: host.last().spec.env })
  const asked = await magos.request({ op: 'cult_petition', args: { kind: 'folder_access', folder: library, reason: 'Read the library plan.' } })
  if (!asked.ok || !('petitionId' in asked.data)) throw new Error('Expected the live Magos folder petition')
  expect(await cultCall<CultPetitionView>(f, 'decidePetition', asked.data.petitionId, true)).toMatchObject({ state: 'approved', folderPath: library })
  const granted = await magos.request({ op: 'cult_status', args: {} })
  if (!granted.ok || !('folderAccess' in granted.data)) throw new Error('Expected live granted folders')
  expect(granted.data.folderAccess).toMatchObject([{ folder: library, tokenFile: expect.any(String) }])
  const tokenFile = granted.data.folderAccess[0]!.tokenFile
  const grantToken = readFileSync(tokenFile, 'utf8').trim()
  expect(grantToken.length).toBeGreaterThan(0)
  const readLibrary = async () => {
    const workspace = openWorkspace({ repoRoot: library, homeDir: join(f.root, 'state'), grantToken,
      role: 'reader', transport: 'cli', label: 'Offline library caller', autoReconcile: false })
    try { return await workspace.getProject() } finally { workspace.close() }
  }
  expect(await readLibrary()).toMatchObject({ name: 'Library' })
  const grants = () => f.command<GrantView[]>(library, 'listGrants')
  const libraryGrant = (await grants()).find(grant => grant.active)
  expect(libraryGrant).toMatchObject({ role: 'orchestrator', allowSave: false, active: true })

  expect(await magos.request({ op: 'cult_summon_acolyte', args: { name: 'Acolyte Ivory', mission: 'Read the local archive.' } }))
    .toMatchObject({ ok: true })
  const acolyte = createDesktopClient({ env: host.last().spec.env })
  expect(await acolyte.request({ op: 'cult_status', args: {} })).toMatchObject({ ok: true, data: { folderAccess: [] } })
  await cultCall(f, 'killNow', launched.run.id)
  expect(await grants()).toContainEqual(expect.objectContaining({ id: libraryGrant?.id, active: false }))
  expect(existsSync(tokenFile)).toBe(false)
  await expect(readLibrary()).rejects.toMatchObject({ code: 'unauthorized' })
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject(refused('unauthorized'))
})

/** Hold the first acolyte's folder refresh in one project while the next acolyte gets a mailbox in the other. */
async function overlapRosterRefresh(f: BridgeFixture, path: string) {
  // bridgeFixture resets the module registry before booting; intercept that instance, not a static import.
  const operations = await import('./workspaceOperations')
  const run = operations.runWorkspaceOperation
  const provisioned = gate<void>()
  let refresh: Promise<unknown> | undefined
  desktop.send.mockImplementation((channel, event) => {
    if (channel === CULT_EVENT_CHANNEL && event.snapshot.members.length === 2) {
      refresh ??= data(f.invoke<CommandResult<unknown>>('chats:list', path))
    }
  })
  const spy = vi.spyOn(operations, 'runWorkspaceOperation').mockImplementation(async (workspace, work, home) => {
    const result = await run(workspace, work, home)
    if (work.kind === 'native' && work.name === 'provisionMailboxes') {
      const chats = work.args[1]
      if (workspace.repoRoot === join(path, 'Index') && chats.length === 2) {
        await provisioned.promise
        await turn() // Let the other owner's reply reach the desktop's mailbox ledger.
      }
      if (refresh && workspace.repoRoot === join(path, 'Records') && chats.length === 1) provisioned.open()
    }
    return result
  })
  cleanup(() => { spy.mockRestore() })
  return () => refresh
}

async function worldCult() {
  const host = offlineOmp()
  const f = await bridgeFixture()
  connectOmp(f.userData)
  desktop.keepAwake.mockReturnValue(12)
  const { path } = await track(f, 'world')
  const projects = ['Records', 'Index']
  seedForgeFixture(path, 'example', projects.map(folder => ({ folder, repository: `example/${folder}` })))
  for (const name of projects) {
    mkdirSync(join(path, name))
    await f.command(join(path, name), 'initializeRepository', { name })
  }
  const seats = [
    { name: 'Acolyte Brass', slotId: 'slot_1', mission: 'Sort the records.' },
    { name: 'Acolyte Ivory', slotId: 'slot_2', mission: 'Check the index.' }
  ]
  const cult = await cultCall<CultView>(f, 'create', {
    ...definition(path), archetype: 'custom',
    slots: seats.map(({ name, slotId, mission }) => ({ id: slotId, label: name, mission, workerType: 'custom', required: true }))
  })
  const started = await cultCall<CultRunDetail>(f, 'start', cult.id, {})
  return { f, path, seats, started, ...memberControl(f, host, started, cult.id) }
}

it('starts both named acolytes when a Forge World Magos summons two required slots concurrently (DM-1275)', async () => {
  const { f, path, seats, started, request, runs } = await worldCult()
  const refresh = await overlapRosterRefresh(f, path)
  const replies = await Promise.all(seats.map(args => request({ op: 'cult_summon_acolyte', args })))
  expect(await refresh()).toEqual([])
  expect.soft(replies.map(reply => reply.ok ? reply.data : reply.error)).toMatchObject(
    seats.map(({ name, slotId }) => ({ summoned: name, slotId }))
  )
  const listed = await request({ op: 'cult_list_acolytes', args: {} })
  if (!listed.ok || !('acolytes' in listed.data)) throw new Error('Expected the Magos roster')
  expect(listed.data.acolytes).toHaveLength(2)
  for (const { name, slotId } of seats) {
    expect.soft(listed.data.acolytes).toContainEqual(expect.objectContaining({ name, slotId, state: 'active' }))
    expect.soft(listed.data.slots).toContainEqual(expect.objectContaining({ slotId, required: true, holder: name }))
  }
  const [run] = await runs()
  const stored = createChatStore({ root: join(f.userData, 'agents', 'chats') })
  for (const { name, slotId } of seats) {
    const member = run?.members.find(candidate => candidate.slotId === slotId)
    expect(member).toMatchObject({ displayName: name, state: 'active' })
    expect(stored.getChat({ folder: path, id: member!.chatId })).toMatchObject({
      title: name, cultRole: 'acolyte', firstPromptDelivery: 'submitted', grantIds: [expect.any(String), expect.any(String)]
    })
  }
  await cultCall(f, 'killNow', started.run.id)
})

function projectMail(path: string, members: CultRunDetail['members']) {
  const workspace = openWorkspace({ repoRoot: path, role: 'desktop', transport: 'desktop', label: 'Fixture mail', autoReconcile: false })
  cleanup(() => workspace.close())
  const ctx = workspace.ctx()
  const endpoints = members.map(({ chatId }) => findEndpointByChat(ctx, { machineId: ctx.machineId, chatId })!.id)
  return {
    endpoints,
    suspend: (index: number) => suspendAgentMailEndpoint(ctx, { endpointId: endpoints[index]! }),
    inboxes: () => endpoints.map(endpointId => readInbox(ctx, { endpointId }).messages)
  }
}

it('delivers each Forge World order once to both required slots on one shared project, or refuses the whole order (DM-1276)', async () => {
  const { f, path, seats, started, request, runs, pipeline } = await worldCult()
  for (const args of seats) expect(await request({ op: 'cult_summon_acolyte', args })).toMatchObject({ ok: true })
  const { members } = (await runs())[0]!
  expect(members).toMatchObject([{ role: 'magos' }, ...seats.map(({ slotId }) => ({ slotId, state: 'active' }))])
  const records = projectMail(join(path, 'Records'), members)
  const index = projectMail(join(path, 'Index'), members)
  const body = 'Conclude service and report your findings.'
  const order = (text: string) => request({ op: 'cult_order_all', args: { body: text } })
  const first = await order(body)
  expect(first.ok ? first.data : first.error).toMatchObject({ recipients: seats.map(seat => seat.name) })
  if (!first.ok || !('orderId' in first.data)) throw new Error('Expected an order receipt')
  const [sender, brass, ivory] = records.inboxes()
  expect(sender).toEqual([])
  for (const inbox of [brass, ivory]) expect(inbox).toMatchObject([{ body, from: { endpointId: records.endpoints[0] }, acknowledgedAt: null }])
  expect(index.inboxes()).toEqual([[], [], []])
  const orders = async () => (await pipeline({ limit: 50, full: true })).entries.filter(entry => entry.kind === 'order_all')
  expect(await orders()).toMatchObject([{
    orderId: first.data.orderId, text: body, messageIds: [brass![0]!.id, ivory![0]!.id],
    sender: { chatId: members[0]!.chatId }, recipients: members.slice(1).map(({ chatId }) => ({ chatId }))
  }])

  records.suspend(2)
  // A refresh reopens the endpoint but cannot restore the closed grant binding.
  await data(f.invoke<CommandResult<unknown>>('chats:list', path))
  const next = 'Also include the index.'
  expect(await order(next)).toMatchObject({ ok: true, data: { recipients: seats.map(seat => seat.name) } })
  const delivered = index.inboxes()
  const message = { body: next, from: { endpointId: index.endpoints[0] } }
  expect(delivered).toMatchObject([[], [message], [message]])
  index.suspend(1)
  await data(f.invoke<CommandResult<unknown>>('chats:list', path))
  expect(await order('This must not be sent.')).toMatchObject(refused('invalid_state'))
  expect(records.inboxes()).toEqual([sender, brass, ivory])
  expect(index.inboxes()).toEqual(delivered)
  expect(await orders()).toMatchObject([{ text: body }, { text: next }])
  await cultCall(f, 'killNow', started.run.id)
})

function memberControl(f: BridgeFixture, host: OfflineOmpHost, started: CultRunDetail, cultId: string) {
  const { id: runId } = started.run
  const [magos] = started.members
  const request = createDesktopClient({ env: host.last().spec.env }).request
  const runs = () => cultCall<CultRunDetail[]>(f, 'runs', cultId)
  const pipeline = (request: { afterSeq?: number; limit: number; full?: boolean }) =>
    cultCall<CultPipelinePage>(f, 'pipeline', runId, request)
  return { runId, magos, request, runs, pipeline }
}

async function checkMemberOrders(f: BridgeFixture, host: OfflineOmpHost, context: ReturnType<typeof memberControl>): Promise<void> {
  const { runId, magos, request, runs, pipeline } = context

  expect(await request({ op: 'cult_summon_acolyte', args: { mission: 'Sort records.', model: 'anthropic/unlisted' } }))
    .toMatchObject({ ok: false, error: { code: 'model_unavailable', details: { available: [MODEL] } } })
  expect(host.spawns).toHaveLength(1)
  const petition = await request({ op: 'cult_petition', args: { kind: 'acolytes', additional: 1, reason: 'More shelf space.' } })
  if (!petition.ok || !('petitionId' in petition.data)) throw new Error('Expected a pending petition')
  const { petitionId } = petition.data
  expect(await runs()).toMatchObject([{ run: { cap: 3 }, petitions: [{ id: petitionId, state: 'pending' }] }])
  expect(await cultCall<CultPetitionView>(f, 'decidePetition', petitionId, false)).toMatchObject({ state: 'denied', granted: null })
  expect(await f.invoke('cults:decidePetition', petitionId, true, 1)).toMatchObject(refused('invalid_state'))
  expect(await runs()).toMatchObject([{ run: { cap: 3 }, petitions: [{ id: petitionId, state: 'denied' }] }])

  const before = await pipeline({ limit: 50 })
  expect(before.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ eventKind: 'summoned', sender: expect.objectContaining({ chatId: magos?.chatId }) }),
    expect.objectContaining({ eventKind: 'petition_denied' })
  ]))
  expect(await request({ op: 'cult_summon_acolyte', args: { name: 'Acolyte Brass', mission: 'Sort records.' } }))
    .toMatchObject({ ok: true, data: { summoned: 'Acolyte Brass', model: MODEL } })
  const member = (await runs())[0]?.members.find(candidate => candidate.role === 'acolyte')
  expect(member).toMatchObject({ displayName: 'Acolyte Brass' })
  const acolyte = createDesktopClient({ env: host.last().spec.env })
  expect(await acolyte.request({ op: 'cult_petition', args: { kind: 'allow_save', reason: 'Save the catalogue.' } }))
    .toMatchObject(refused('unauthorized'))
  const body = 'Catalogue the drawer. '.repeat(35).trimEnd()
  expect(await request({ op: 'cult_order_all', args: { body } })).toMatchObject({ ok: true, data: { recipients: ['Acolyte Brass'] } })
  const page = await pipeline({ afterSeq: before.nextAfterSeq, limit: 1 })
  expect(page).toMatchObject({ entries: [{ eventKind: 'summoned' }], hasMore: true })
  expect((await pipeline({ afterSeq: page.nextAfterSeq, limit: 50 })).entries).toMatchObject([
    { kind: 'order_all', text: body.slice(0, 600), truncated: true }
  ])
  const tail = await pipeline({ afterSeq: page.nextAfterSeq, limit: 50, full: true })
  // The event has only a generic summary. This body can only come from the member mailbox in its workspace.
  expect(tail.entries).toMatchObject([{
    kind: 'order_all', text: body, truncated: false, messageIds: [expect.any(String)],
    sender: { chatId: magos?.chatId }, recipients: [{ chatId: member?.chatId }]
  }])
  expect(await pipeline({ afterSeq: tail.nextAfterSeq, limit: 50 })).toMatchObject({ entries: [], hasMore: false })
  expect(await f.invoke('cults:pipeline', runId, { limit: 50, endpointId: 'me_unowned' })).toMatchObject(refused('invalid_input'))
}

it('supervises real member control, pages owner-backed orders, and preserves the published Shrine and ended run on quit', async () => {
  const { f, host, path } = await cultArchive()
  const cult = await cultCall<CultView>(f, 'create', definition(path))
  const started = await cultCall<CultRunDetail>(f, 'start', cult.id, {})
  expect(started.run).toMatchObject({ state: 'running', workDir: path, cap: 3 })
  expect(started.members[0]).toMatchObject({ role: 'magos', model: MODEL })
  expect(f.bridge.chats.busy()).toBe(true)
  const context = memberControl(f, host, started, cult.id)
  await checkMemberOrders(f, host, context)
  const { request, runId } = context

  const html = '<h1>Archive inventory</h1>'
  const shrinePath = join(path, 'inventory.html')
  writeFileSync(shrinePath, html)
  writeFileSync(join(f.root, 'outside.html'), '<h1>Not this run</h1>')
  const shrine = (bridge: BridgeFixture, id: string) => bridge.requestProtocol(SHRINE_SCHEME, new Request(shrineUrl(id, '1')))
  expect((await shrine(f, runId)).status).toBe(404)
  expect(await request({ op: 'cult_publish_shrine', args: { path: '../outside.html' } })).toMatchObject(refused('shrine_refused'))
  expect(await request({ op: 'cult_publish_shrine', args: { path: 'inventory.html' } })).toMatchObject({ ok: true, data: { revision: '1' } })
  expect(desktop.send).toHaveBeenCalledWith(CULT_EVENT_CHANNEL, expect.objectContaining({
    type: 'run_changed', snapshot: expect.objectContaining({ run: expect.objectContaining({ id: runId }),
      shrine: expect.objectContaining({ path: shrinePath, publishedBy: 'Magos Ferrum', revision: '1' }) })
  }))
  expect(desktop.closedWindowSend).not.toHaveBeenCalled()
  const response = await shrine(f, runId)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-security-policy')).toBe(SHRINE_HTML_CSP)
  expect(await response.text()).toBe(html)
  expect((await shrine(f, 'cr_unknown')).status).toBe(404)

  await f.finish()
  expect(host.spawns.map(pty => pty.exited)).toEqual([true, true])
  expect(f.owners[0]?.killed).toBe(true)
  const reopened = await bridgeFixture({ home: f.root })
  expect(reopened.bridge.chats.busy()).toBe(false)
  expect(await cultCall<CultRunDetail[]>(reopened, 'runs', cult.id)).toMatchObject([
    { run: { id: runId, state: 'ended', endReason: 'interrupted' }, shrine: { revision: '1' } }
  ])
  expect(await (await shrine(reopened, runId)).text()).toBe(html)
  await cultCall(reopened, 'delete', cult.id)
  expect((await shrine(reopened, runId)).status).toBe(404)
  expect(await reopened.invoke('cults:pipeline', runId, { limit: 50 })).toMatchObject(refused('not_found'))
  expect(existsSync(shrinePath)).toBe(true)
})

it('serves each host its own model catalog once its agent is connected, found by kind', async () => {
  offlineOmp()
  // The catalog session is the fake agy of the chat tests, started without the Windows job supervisor; this replaces the
  // offline GUI transport for it, which only plays OMP.
  vi.doMock('../agentChat/agentProcess', async (original) => {
    const real = await original<typeof AgentProcessModule>()
    return { ...real, startAgentProcess: (spec: Parameters<typeof real.startAgentProcess>[0]) => real.startAgentProcess(spec, undefined, false) }
  })
  const f = await bridgeFixture()
  vi.stubEnv('PI_CODING_AGENT_DIR', join(f.root, 'omp-agent'))
  connectOmp(f.userData)
  const db = openAppDatabase(f.userData)
  const executablePath = fakeAgentShim(join(f.root, 'fake-agy'), fakeAgentFixture, process.platform, 'antigravity')
  try { createAgentRegistry({ db }).upsert({ kind: 'antigravity', executablePath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
  expect(await cultCall<CultModelsView>(f, 'models', 'omp', true)).toEqual({
    options: [{ id: MODEL, provider: 'anthropic', label: 'Archive Test', tier: 'low' }], reason: null
  })
  const antigravity = await cultCall<CultModelsView>(f, 'models', 'antigravity', true)
  expect(antigravity.reason).toBeNull()
  expect(antigravity.options.map((option) => [option.id, option.tier])).toContainEqual(['gemini-pro-orchestrator', 'high'])
  expect(antigravity.options.map((option) => option.tier)).not.toContain('low')
})

/** The text of every prompt turn the desktop wrote to a GUI process. */
const prompts = (child: OfflineOmpHost['spawns'][number]) =>
  child.frames.filter(frame => frame['type'] === 'prompt').map(frame => frame['message'])
const startChat = (f: BridgeFixture, folder: string, chatId: string) =>
  data(f.invoke<CommandResult<unknown>>('agentChat:start', { folder, chatId }))

it('delivers a cult Magos its charter once from its supervisor, and never again from a later start of its chat (DM-1412)', async () => {
  const { f, host, path } = await cultArchive()
  const cult = await cultCall<CultView>(f, 'create', definition(path))
  const { charter } = cult
  const started = await cultCall<CultRunDetail>(f, 'start', cult.id, {})
  const magosChat = started.members[0]!.chatId
  expect(prompts(host.last())).toEqual([charter])
  await cultCall(f, 'killNow', started.run.id)
  // The Cult page's Magos tab starts the ended run's exited Magos (`agentChat:start`): no second briefing.
  await startChat(f, path, magosChat)
  expect(host.spawns).toHaveLength(2)
  expect(prompts(host.last())).toEqual([])
  await f.finish()

  // A run the app stopped before its Magos was briefed (DM-1412): the charter is still pending on the chat.
  let interrupted: { runId: string; chatId: string } | undefined
  const reopened = await bridgeFixture({ home: f.root, seed: (userData) => {
    const db = openAppDatabase(userData)
    try {
      const store = createCultStore({ db })
      const run = store.startRun(cult.id, { workDir: path })
      store.transitionRun(run.id, { type: 'started' })
      const chat = createChatStore({ root: join(userData, 'agents', 'chats') }).createChat({
        folder: path, agent: 'omp', model: MODEL, role: 'orchestrator', allowSave: false, surface: 'gui', title: 'Magos Ferrum',
        firstPrompt: charter, firstPromptDelivery: 'pending', cultRunId: run.id, cultRole: 'magos'
      })
      store.addMember(run.id, { chatId: chat.id, role: 'magos', displayName: 'Magos Ferrum', model: MODEL })
      interrupted = { runId: run.id, chatId: chat.id }
    } finally {
      db.close()
    }
    mkdirSync(join(userData, 'agents', 'omp', interrupted.chatId), { recursive: true })
    writeFileSync(join(userData, 'agents', 'omp', interrupted.chatId, 'cult-rules.md'), 'Magos rules of the stopped run.')
  } })
  if (interrupted === undefined) throw new Error('Failed to seed an interrupted run')
  const { runId, chatId } = interrupted
  await vi.waitFor(async () => {
    expect(await cultCall<CultRunDetail[]>(reopened, 'runs', cult.id)).toContainEqual(
      expect.objectContaining({ run: expect.objectContaining({ id: runId, state: 'ended', endReason: 'interrupted' }) })
    )
  })
  await startChat(reopened, path, chatId)
  expect(host.spawns).toHaveLength(3)
  expect(prompts(host.last())).toEqual([])
  const stored = createChatStore({ root: join(reopened.userData, 'agents', 'chats') }).getChat({ folder: path, id: chatId })
  expect(stored).toMatchObject({ firstPromptDelivery: 'pending' })
  expect(stored).not.toHaveProperty('kickoffSent')
  // Its run is over, so its cult tools stay refused (docs/design/cults.md, the end of a run).
  expect(await createDesktopClient({ env: host.last().spec.env }).request({ op: 'cult_status', args: {} })).toMatchObject(refused('unauthorized'))
})
