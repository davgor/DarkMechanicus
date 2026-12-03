import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { openWorkspace } from '../../core/workspace'
import { CHAT_MAIL_EVENT_CHANNEL, type ChatMailPage, type ChatMailState } from '../../shared/agents/chatApi'
import type { CultInput, CultView } from '../../shared/cults/cult'
import type { CultRunDetail } from '../../shared/cults/cultApi'
import type { CommandResult } from '../../shared/desktop/api'
import type { GrantView } from '../../shared/domain/views'
import type * as ProcessTreeModule from '../agents/processTree'
import { createCultControl, cultControlPath } from '../cults/cultControl'
import { createCultLedger } from '../cults/cultLedger'
import { createCultStore } from '../cults/cultStore'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { writePrivateFile } from '../terminals/privateFile'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import type { ProcessRunner } from './agentProbe'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const forbiddenProcess = vi.hoisted(() => vi.fn((): never => { throw new Error('Unexpected native subprocess') }))
vi.mock('node:child_process', () => {
  const boundary = {
    spawn: forbiddenProcess, spawnSync: forbiddenProcess, fork: forbiddenProcess,
    exec: forbiddenProcess, execSync: forbiddenProcess, execFile: forbiddenProcess, execFileSync: forbiddenProcess
  }
  return { ...boundary, default: boundary }
})

const MODEL = 'anthropic/scoped-fixture'
const OMP_FIXTURE = 'fixture-omp.exe'
const ACOLYTE = 'Acolyte Tin'
const REFUSED = { ok: false, error: { code: 'unauthorized' } }
const CULT = {
  name: 'Fixture index', charter: 'Index local synthetic records.', magosName: 'Magos Tin',
  archetype: 'general', magosModelId: null, defaultCap: 3, defaultTimeLimitMs: null
} satisfies Omit<CultInput, 'scope' | 'folderPath'>

function isolateNativeBoundaries(): void {
  const fetch = vi.fn<typeof globalThis.fetch>(() => { throw new Error('Unexpected HTTP request') })
  vi.stubGlobal('fetch', fetch)
  desktop.fetch.mockImplementation(fetch)
  desktop.startPty.mockRejectedValue(new Error('A native PTY is not available in this fixture'))
  const signal = vi.spyOn(process, 'kill').mockImplementation(forbiddenProcess)
  cleanup(() => {
    signal.mockRestore()
    expect(forbiddenProcess).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
}

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

function seedOmp(userData: string): void {
  const executablePath = join(userData, OMP_FIXTURE)
  writeFileSync(executablePath, 'Synthetic executable; never run by this test.\n', { mode: 0o700 })
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

const probeOmp: ProcessRunner = async ({ file, args: [action] }) => {
  if (file !== join(desktop.userData, OMP_FIXTURE)) throw new Error('Unexpected probe executable')
  if (action === 'usage') return { kind: 'exited', exitCode: 0, output: JSON.stringify({
    reports: [], accountsWithoutUsage: [{ provider: 'anthropic' }], disabledCredentials: [], capacity: {}
  }) }
  if (action === 'models') return { kind: 'exited', exitCode: 0, output: JSON.stringify({ models: [{
    provider: 'anthropic', kind: 'chat', selector: MODEL, name: 'Fixture model', cost: { output: 1 }, pricingStatus: 'fixed'
  }] }) }
  throw new Error('Unexpected OMP probe')
}

function installOmpPty(): FakePtyHost {
  const host = new FakePtyHost()
  vi.doMock('./agentProbeNode', async (original) => ({ ...await original<typeof AgentProbeNodeModule>(), runProcess: probeOmp }))
  vi.doMock('../agents/processTree', async (original) => ({
    ...await original<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Refusing to stop a process not owned by the fixture')
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => { vi.doUnmock('./agentProbeNode'); vi.doUnmock('../agents/processTree') })
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(17)
  return host
}

async function sendSanctumOrder(f: BridgeFixture, host: FakePtyHost, body: string) {
  const invoke = renderer(f)
  const cult = await invoke<CultView>('cults:create', { ...CULT, scope: 'sanctum', folderPath: null })
  const started = await invoke<CultRunDetail>('cults:start', cult.id, {})
  expect(started.run.state).toBe('running')
  const magos = createDesktopClient({ env: host.last().spec.env })
  expect(await magos.request({ op: 'cult_summon_acolyte', args: { name: ACOLYTE, mission: 'List the local records.' } }))
    .toMatchObject({ ok: true, data: { summoned: ACOLYTE } })
  const [detail] = await invoke<CultRunDetail[]>('cults:runs', cult.id)
  const acolyte = detail?.members.find(member => member.role === 'acolyte')
  if (acolyte === undefined) throw new Error('Expected the fixture acolyte')
  expect(await magos.request({ op: 'cult_order_all', args: { body } })).toMatchObject({ ok: true, data: { recipients: [ACOLYTE] } })
  return { cultId: cult.id, runId: started.run.id, ref: { folder: started.run.workDir, chatId: acolyte.chatId } }
}

it('discovers hidden Sanctum mail, serves it to the renderer, and closes access when the cult is deleted', async () => {
  isolateNativeBoundaries()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = installOmpPty()
  const f = await bridgeFixture({ seed: seedOmp })
  const invoke = renderer(f)
  const body = 'Inventory the synthetic index cards.'
  const { cultId, runId, ref } = await sendSanctumOrder(f, host, body)
  expect(await f.invoke('dm:listFolders')).toEqual([])
  expect(await invoke('chats:list', ref.folder)).toEqual([])
  expect(await f.command(ref.folder, 'getProject')).toMatchObject({ name: CULT.name })

  // No mail IPC before discovery: the automatic sweep must include a workspace that is not in Folders.
  await vi.advanceTimersByTimeAsync(2_000)
  await vi.waitFor(() => expect(desktop.send).toHaveBeenCalledWith(CHAT_MAIL_EVENT_CHANNEL, expect.objectContaining({
    type: 'mail_state', state: expect.objectContaining({ ...ref, pendingCount: 1, unseenCount: 1 })
  })))
  const events = desktop.send.mock.calls.filter(([channel]) => channel === CHAT_MAIL_EVENT_CHANNEL)
  expect(JSON.stringify(events)).not.toContain(body)
  const page = await invoke<ChatMailPage>('chatMail:read', ref)
  expect(page.messages).toMatchObject([{ body, acknowledgedAt: null }])
  expect(await invoke<ChatMailState>('chatMail:markSeen', { ...ref, throughSeq: page.messages[0]!.seq }))
    .toMatchObject({ pendingCount: 1, unseenCount: 0 })

  await invoke('cults:killNow', runId)
  await invoke('cults:delete', cultId)
  expect(host.spawns.map(pty => pty.exited)).toEqual([true, true])
  expect(existsSync(ref.folder)).toBe(false)
  // Re-creating the directory cannot re-register the deleted Sanctum.
  mkdirSync(ref.folder)
  expect(await f.invoke('dm:command', ref.folder, 'getProject')).toMatchObject(REFUSED)
  expect(await f.invoke('chatMail:read', ref)).toMatchObject(REFUSED)
})

async function fixtureProject(f: BridgeFixture, name: string): Promise<string> {
  const { path } = await track(f, name)
  await f.command(path, 'initializeRepository', { name, mode: 'db' })
  return path
}

function seedInterruptedRun(userData: string, cult: CultView, workDir: string) {
  const chatId = 'ch_fixture-interrupted'
  const db = openAppDatabase(userData)
  try {
    const store = createCultStore({ db })
    const run = store.startRun(cult.id, { workDir })
    store.addMember(run.id, { chatId, role: 'magos', displayName: CULT.magosName })
    store.transitionRun(run.id, { type: 'started' })
    return { runId: run.id, chatId }
  } finally { db.close() }
}

async function readAsGrantee(f: BridgeFixture, folder: string, grantToken: string) {
  const workspace = openWorkspace({ repoRoot: folder, homeDir: join(f.root, 'state'), grantToken,
    role: 'reader', transport: 'cli', label: 'Fixture grant caller', autoReconcile: false })
  try { return await workspace.getProject() }
  finally { workspace.close() }
}

it('revokes only an interrupted cult’s cross-folder grant at startup and removes its stale token and control file', async () => {
  isolateNativeBoundaries()
  const f = await bridgeFixture()
  const workDir = await fixtureProject(f, 'Local index')
  const folder = await fixtureProject(f, 'Other fixture index')
  const cult = await renderer(f)<CultView>('cults:create', { ...CULT, scope: 'folder', folderPath: workDir })
  const stale = await f.command<{ grant: GrantView; token: string }>(folder, 'issueGrant', {
    role: 'orchestrator', allowSave: false, runSave: false, label: `${CULT.magosName} · Cult folder access`
  })
  const unrelated = await f.command<{ grant: GrantView; token: string }>(folder, 'issueGrant', { role: 'reader', label: 'Independent fixture reader' })
  expect(await readAsGrantee(f, folder, stale.token)).toMatchObject({ name: 'Other fixture index' })
  await f.finish()

  // Persist the state a crash would leave, after cleanly releasing the first app. No PID is ever recorded.
  const { runId, chatId } = seedInterruptedRun(f.userData, cult, workDir)
  const tokenFile = join(f.userData, 'cults', 'fixture-cross-folder.token')
  const control = createCultControl({ userData: f.userData, epochOf: () => 'fixture-old-launch' })
  const controlFile = cultControlPath(f.userData, chatId)
  await writePrivateFile(tokenFile, `${stale.token}\n`, 0o600)
  await control.send(chatId, { action: 'resume' })
  const ledger = createCultLedger({ userData: f.userData })
  await ledger.addGrant({ runId, chatId, kind: 'folder_access', folder, grantId: stale.grant.id, tokenFile })
  expect(ledger.processes()).toEqual([])
  expect(existsSync(tokenFile)).toBe(true)
  expect(existsSync(controlFile)).toBe(true)

  const restarted = await bridgeFixture({ home: f.root })
  await vi.waitFor(async () => {
    expect(await renderer(restarted)<CultRunDetail[]>('cults:runs', cult.id)).toMatchObject([{
      run: { id: runId, state: 'ended', endReason: 'interrupted' }, members: [{ chatId, state: 'left' }]
    }])
    expect(existsSync(controlFile)).toBe(false)
  })
  expect(await restarted.command<GrantView[]>(folder, 'listGrants')).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: stale.grant.id, active: false }), expect.objectContaining({ id: unrelated.grant.id, active: true })
  ]))
  expect(existsSync(tokenFile)).toBe(false)
  expect(createCultLedger({ userData: f.userData }).grants()).toEqual([])
  await expect(readAsGrantee(restarted, folder, stale.token)).rejects.toMatchObject({ code: 'unauthorized' })
  expect(await readAsGrantee(restarted, folder, unrelated.token)).toMatchObject({ name: 'Other fixture index' })
  expect(desktop.startPty).not.toHaveBeenCalled()
  expect(restarted.bridge.chats.busy()).toBe(false)
})
