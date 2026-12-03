import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { AGENT_CHAT_CHANNELS as gui } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CultInput, CultView } from '../../shared/cults/cult'
import type { CultPipelinePage, CultRunDetail } from '../../shared/cults/cultApi'
import type { CommandResult } from '../../shared/desktop/api'
import { gitIn, put } from '../../test/gitScratch'
import type * as ProcessTreeModule from '../agents/processTree'
import { cultControlPath } from '../cults/cultControl'
import { cultWakePath } from '../cults/cultWake'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { installOfflineOmpGui } from './__mocks__/offlineOmpGui'
import { bridgeFixture, cleanup, data, desktop, logged, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import type { ProcessRunner } from './agentProbe'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const MODEL = 'anthropic/recovery-test'
const call = <T>(f: BridgeFixture, channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
const definition = (folderPath: string): CultInput => ({
  name: 'Recovery Circle', charter: 'Index the synthetic records.', scope: 'folder', folderPath,
  archetype: 'general', magosName: 'Magos Plumb', magosModelId: null, defaultTimeLimitMs: null, defaultCap: 3
})

/** The OMP probe lists one chat model, priced or not; members run in fake PTYs. No provider or network is involved. */
function offlineOmp(pricingStatus = 'fixed'): FakePtyHost {
  const host = new FakePtyHost()
  const probe: ProcessRunner = async (launch) => {
    if (launch.file !== process.execPath) throw new Error('Unexpected probe executable')
    const [action] = launch.args
    if (action === 'usage') return { kind: 'exited', exitCode: 0, output: JSON.stringify({
      reports: [], accountsWithoutUsage: [{ provider: 'anthropic' }], disabledCredentials: [], capacity: {}
    }) }
    if (action === 'models') return { kind: 'exited', exitCode: 0, output: JSON.stringify({ models: [
      { provider: 'anthropic', kind: 'chat', selector: MODEL, name: 'Recovery Test', cost: { output: 1 }, pricingStatus }
    ] }) }
    throw new Error('Unexpected OMP probe')
  }
  vi.doMock('./agentProbeNode', async (original) => ({ ...await original<typeof AgentProbeNodeModule>(), runProcess: probe }))
  vi.doMock('../agents/processTree', async (original) => ({
    ...await original<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop an unrelated process')
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => {
    vi.doUnmock('./agentProbeNode')
    vi.doUnmock('../agents/processTree')
  })
  return host
}

function connectOmp(userData: string): void {
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

async function ompBridge(pricingStatus?: string): Promise<{ f: BridgeFixture; host: FakePtyHost; path: string }> {
  const host = offlineOmp(pricingStatus)
  const f = await bridgeFixture()
  vi.stubEnv('PI_CODING_AGENT_DIR', join(f.root, 'omp-agent'))
  connectOmp(f.userData)
  desktop.keepAwake.mockReturnValue(31)
  desktop.startPty.mockResolvedValue(host)
  const { path } = await track(f, 'records')
  await f.command(path, 'initializeRepository', { name: 'Records' })
  return { f, host, path }
}

/** A path the desktop writes as a private file, occupied by a directory so the write fails. */
function blockFile(path: string): void {
  rmSync(path, { force: true })
  mkdirSync(path, { recursive: true })
}

it('starts the Magos on no model when OMP lists only unpriced models', async () => {
  const { f, path } = await ompBridge('unknown')
  const cult = await call<CultView>(f, 'cults:create', definition(path))
  const started = await call<CultRunDetail>(f, 'cults:start', cult.id, {})
  expect(started.run.state).toBe('running')
  expect(started.members).toMatchObject([{ role: 'magos', model: null }])
  await call(f, 'cults:killNow', started.run.id)
})

it('logs failed member control and wake writes while the run carries on, and the dismissal still completes', async () => {
  const { f, host, path } = await ompBridge()
  const cult = await call<CultView>(f, 'cults:create', definition(path))
  const started = await call<CultRunDetail>(f, 'cults:start', cult.id, {})
  const runId = started.run.id
  const magosId = started.members[0]!.chatId
  const magos = createDesktopClient({ env: host.last().spec.env })
  expect(await magos.request({ op: 'cult_summon_acolyte', args: { name: 'Acolyte Lead', mission: 'Sort records.' } })).toMatchObject({ ok: true })
  const acolyteProcess = host.last()
  const [detail] = await call<CultRunDetail[]>(f, 'cults:runs', cult.id)
  const acolyteId = detail!.members.find(member => member.role === 'acolyte')!.chatId

  // Mail from the Magos arms the acolyte's wake; its wake file cannot be written.
  blockFile(cultWakePath(f.userData, acolyteId))
  expect(await magos.request({ op: 'cult_order_all', args: { body: 'Sort the drawer.' } })).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(logged.error).toContainEqual(['Cult wake failed:', expect.anything()]), { timeout: 8_000 })

  blockFile(cultControlPath(f.userData, magosId))
  expect(await call<CultRunDetail>(f, 'cults:pause', runId)).toMatchObject({ run: { state: 'paused' } })
  expect(logged.error).toContainEqual(['Cult supervision failed:', expect.anything()])
  await call(f, 'cults:resume', runId)

  const dismissing = f.invoke<CommandResult<unknown>>('cults:dismissAcolyte', runId, acolyteId)
  await vi.waitFor(() => expect(readFileSync(cultControlPath(f.userData, acolyteId), 'utf8')).toContain('shutdown'))
  acolyteProcess.exit()
  expect(await dismissing).toMatchObject({ ok: true, data: { chatId: acolyteId, state: 'dismissed' } })
  expect((await call<CultRunDetail[]>(f, 'cults:runs', cult.id))[0]).toMatchObject({
    run: { state: 'running' }, members: expect.arrayContaining([expect.objectContaining({ chatId: acolyteId, state: 'dismissed' })])
  })
  await call(f, 'cults:killNow', runId)
})

/** A Dark Mechanicus source checkout, associated only through the native picker. */
async function associateSource(f: BridgeFixture): Promise<string> {
  const checkout = join(f.root, 'source-code')
  mkdirSync(checkout)
  gitIn(checkout, 'init', '-q')
  for (const name of ['src/core/workspace.ts', 'src/main/index.ts', 'src/preload/index.ts', 'src/mcp/server.ts', 'electron.vite.config.ts']) {
    put(checkout, name, '')
  }
  put(checkout, 'package.json', JSON.stringify({ name: 'dark-mechanicus' }))
  put(checkout, '.darkmechanicus/project.json', JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: 'pj_00000000000000000000000001',
    name: 'Dark Mechanicus', keyPrefix: 'DM', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [checkout] })
  expect(await f.invoke('sourceCheckout:pick')).toMatchObject({ outcome: 'associated' })
  return checkout
}

it('escalates a live orchestrator’s tooling incident over the pipe and launches its Techmarine in the source checkout', async () => {
  const guiHost = installOfflineOmpGui()
  cleanup(guiHost.restore)
  const { f, host, path } = await ompBridge()
  const checkout = await associateSource(f)
  const caller = await call<ChatRecord>(f, 'chats:create', { folder: path, agent: 'omp', role: 'orchestrator', title: 'Caller' })
  await call(f, gui.start, { folder: path, chatId: caller.id })
  const client = createDesktopClient({ env: guiHost.host.last().spec.env })
  const escalated = await client.request({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'inc-records', diagnostic: {
    command: 'list_tickets', code: 'internal', message: 'The board read failed.', reproduction: 'Run list_tickets.', expected: 'The tickets.'
  } } })
  expect(escalated).toMatchObject({ ok: true, data: { cardId: expect.any(String), repairChatId: expect.any(String), sourceFolder: checkout } })
  expect([...host.spawns, ...guiHost.host.spawns].map(spawn => spawn.spec.cwd)).toContain(checkout)
  expect(existsSync(join(f.userData, 'agents', 'tooling-recovery.json'))).toBe(true)
})

it('reports a Plan Forge council collecting from its own Magos grants', async () => {
  const { f, host, path } = await ompBridge()
  const { id: epicId } = await f.command<{ id: string }>(path, 'createEpic', { title: 'Records plan' })
  const cult = await call<CultView>(f, 'cults:create', { ...definition(path), archetype: 'plan_forge', targetEpicId: epicId, defaultCap: 6 })
  const started = await call<CultRunDetail>(f, 'cults:start', cult.id, {})
  const magos = createDesktopClient({ env: host.last().spec.env })
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject({
    ok: true, data: { planForge: { state: 'collecting', missingFixed: expect.arrayContaining(['security']) } }
  })
  await call(f, 'cults:killNow', started.run.id)
})


it('keeps a Plan Forge council collecting when an earlier Magos of the run has no chat record left', async () => {
  const { f, host, path } = await ompBridge()
  const { id: epicId } = await f.command<{ id: string }>(path, 'createEpic', { title: 'Records plan' })
  const cult = await call<CultView>(f, 'cults:create', { ...definition(path), archetype: 'plan_forge', targetEpicId: epicId, defaultCap: 6 })
  const started = await call<CultRunDetail>(f, 'cults:start', cult.id, {})
  const magos = createDesktopClient({ env: host.last().spec.env })
  // A Magos that left this run earlier, whose chat was since removed: only its membership row remains.
  const db = openAppDatabase(f.userData)
  try {
    const at = new Date().toISOString()
    db.run(`INSERT INTO cult_members (run_id, chat_id, role, display_name, state, joined_at, left_at)
      VALUES (?, 'ch_fixture-gone-magos', 'magos', 'Magos Gone', 'left', ?, ?)`, started.run.id, at, at)
  } finally { db.close() }
  expect(await magos.request({ op: 'cult_status', args: {} })).toMatchObject({
    ok: true, data: { planForge: { state: 'collecting', missingFixed: expect.arrayContaining(['security']) } }
  })
  expect((await call<CultRunDetail[]>(f, 'cults:runs', cult.id))[0]).toMatchObject({
    run: { state: 'running' }, members: expect.arrayContaining([expect.objectContaining({ chatId: 'ch_fixture-gone-magos', state: 'left' })])
  })
  // The pipeline reads only members whose chat this run still owns; the gone Magos has no mailbox to read.
  expect(await call<CultPipelinePage>(f, 'cults:pipeline', started.run.id, { limit: 50 })).toMatchObject({ entries: expect.any(Array) })
  await call(f, 'cults:killNow', started.run.id)
})
