import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { AGENT_CHAT_CHANNELS as gui } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CultInput, CultView } from '../../shared/cults/cult'
import type { CultJobExportView, CultPipelinePage, CultRunDetail } from '../../shared/cults/cultApi'
import type { CommandResult } from '../../shared/desktop/api'
import { ATTACHMENT_SCHEME } from '../../shared/desktop/attachmentUrl'
import type { PlanBundle } from '../../shared/domain/bundle'
import { gitIn, put } from '../../test/gitScratch'
import { cultControlPath } from '../cults/cultControl'
import { createCultDocuments } from '../cults/cultDocuments'
import { createCultStore } from '../cults/cultStore'
import { cultWakePath } from '../cults/cultWake'
import { RESUME_PDF_PARTITION } from '../cults/resumePdf'
import { bridgeFixture, cleanup, data, desktop, logged, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { installOfflineOmpGui, type OfflineOmpHost } from './__mocks__/offlineOmpGui'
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

/** The OMP probe lists one chat model, priced or not; the GUI chats run in process. No provider or network is involved. */
function offlineOmp(pricingStatus = 'fixed'): OfflineOmpHost {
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

async function ompBridge(pricingStatus?: string): Promise<{ f: BridgeFixture; host: OfflineOmpHost; path: string }> {
  const host = offlineOmp(pricingStatus)
  const f = await bridgeFixture()
  vi.stubEnv('PI_CODING_AGENT_DIR', join(f.root, 'omp-agent'))
  connectOmp(f.userData)
  desktop.keepAwake.mockReturnValue(31)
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

  blockFile(cultControlPath(f.userData, acolyteId))
  const dismissing = f.invoke<CommandResult<unknown>>('cults:dismissAcolyte', runId, acolyteId)
  await vi.waitFor(() => expect(logged.error).toContainEqual(['Cult member shutdown request failed:', expect.anything()]))
  acolyteProcess.exit()
  expect(await dismissing).toMatchObject({ ok: true, data: { chatId: acolyteId, state: 'dismissed' } })
  expect((await call<CultRunDetail[]>(f, 'cults:runs', cult.id))[0]).toMatchObject({
    run: { state: 'running' }, members: expect.arrayContaining([expect.objectContaining({ chatId: acolyteId, state: 'dismissed' })])
  })
  await call(f, 'cults:killNow', runId)
})

const RESUME = '# Ada Example\n\n- Catalogued 3,000 synthetic records.\n'
const PDF = Buffer.from('%PDF-1.4\n% offline resume fixture\n%%EOF\n')

/** The print window renderResumePdf opens, answering fixed PDF bytes; only its own partition is offered. */
function printWindow(): { loaded: string[] } {
  const loaded: string[] = []
  desktop.fromPartition.mockImplementation((partition) => {
    if (partition !== RESUME_PDF_PARTITION) throw new Error('Unexpected session partition')
    return { setPermissionRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() } }
  })
  desktop.createWindow.mockImplementation(() => ({
    webContents: {
      loadURL: async (url: string) => { loaded.push(url) },
      printToPDF: async () => PDF
    },
    destroy: vi.fn()
  }))
  return { loaded }
}

/** A Job hunt run left on disk with one ready job: its resume kept, its fact check verified. */
function seedReadyJob(userData: string, cultId: string, workDir: string): { runId: string; jobId: string } {
  const db = openAppDatabase(userData)
  try {
    const cults = createCultStore({ db, documents: createCultDocuments({ userData }) })
    const run = cults.startRun(cultId, { workDir })
    const chatId = 'ch_fixture-recruiter'
    cults.addMember(run.id, { chatId, role: 'acolyte', displayName: 'Acolyte Ledger' })
    const { jobId } = cults.recordJob(run.id, chatId, {
      company: 'Example Archive', title: 'Records Engineer', url: 'https://jobs.example.test/records', location: 'Remote',
      remote: 'remote', salaryText: '', source: 'Fixture board', matchRationale: 'Catalogue work.', evidence: 'Posting lists cataloguing.'
    })
    cults.recordVerdict(run.id, chatId, { jobId, verdict: 'keep', reason: 'A real fit.' })
    const { sha256 } = cults.recordResume(run.id, chatId, { jobId, bytes: Buffer.from(RESUME), changeSummary: 'Led with cataloguing.' })
    cults.recordFactCheck(run.id, chatId, { jobId, resumeSha256: sha256, verdict: 'verified', findings: 'Matches the founding resume.' })
    cults.transitionRun(run.id, { type: 'abort', reason: 'killed' })
    return { runId: run.id, jobId }
  } finally { db.close() }
}

it('exports a ready job to the tracked folder with its resume printed to PDF', async () => {
  const first = await bridgeFixture()
  const { path } = await track(first, 'applications')
  await first.command(path, 'initializeRepository', { name: 'Applications' })
  const founding = join(first.root, 'resume.md')
  writeFileSync(founding, RESUME)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [founding] })
  const [staged] = await call<{ stagedId: string }[]>(first, 'cults:pickDocuments', 0)
  const cult = await call<CultView>(first, 'cults:create', {
    ...definition(path), archetype: 'job_hunt', documents: [staged!.stagedId], defaultCap: 4
  })
  await first.finish()
  const { runId, jobId } = seedReadyJob(first.userData, cult.id, path)

  const f = await bridgeFixture({ home: first.root })
  const { loaded } = printWindow()
  expect(await f.invoke('cults:exportJobs', { runId, folderPath: join(f.root, 'untracked'), jobIds: [jobId] }))
    .toMatchObject({ ok: false, error: { code: 'folder_not_tracked' } })
  const exported = await call<CultJobExportView>(f, 'cults:exportJobs', { runId, folderPath: path, jobIds: [jobId] })
  expect(exported).toMatchObject({ runId, folderPath: path, jobIds: [jobId], savedAt: expect.any(String) })
  expect(loaded).toHaveLength(1)
  expect(Buffer.from(loaded[0]!.split(',')[1]!, 'base64').toString('utf8')).toContain('Ada Example')

  const plan = await f.command<{ bundle: PlanBundle }>(path, 'getPlan', { epicId: exported.epicId, view: 'saved' })
  const ticket = plan.bundle.tickets.find(candidate => candidate.title === 'Apply: Records Engineer at Example Archive')
  const [pdf] = ticket?.attachments ?? []
  expect(pdf).toMatchObject({ mime: 'application/pdf', bytes: PDF.length })
  const folder = (await f.invoke<{ path: string; attachmentKey: string }[]>('dm:listFolders')).find(entry => entry.path === path)!
  const response = await f.requestProtocol(ATTACHMENT_SCHEME, new Request(`${ATTACHMENT_SCHEME}://${folder.attachmentKey}/${pdf!.id}`))
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PDF)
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
  const { f, host, path } = await ompBridge()
  const checkout = await associateSource(f)
  expect(await call(f, 'recovery:openRepairs', { folder: path })).toEqual([])
  const caller = await call<ChatRecord>(f, 'chats:create', { folder: path, agent: 'omp', role: 'orchestrator', title: 'Caller' })
  await call(f, gui.start, { folder: path, chatId: caller.id })
  const client = createDesktopClient({ env: host.last().spec.env })
  const escalated = await client.request({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'inc-records', diagnostic: {
    command: 'list_tickets', code: 'internal', message: 'The board read failed.', reproduction: 'Run list_tickets.', expected: 'The tickets.'
  } } })
  expect(escalated).toMatchObject({ ok: true, data: { cardId: expect.any(String), repairChatId: expect.any(String), sourceFolder: checkout } })
  expect(desktop.send).toHaveBeenCalledWith('recovery:event', { type: 'repairs_changed', folder: path })
  if (!escalated.ok || !('repairChatId' in escalated.data)) throw new Error('Expected an escalation report')
  const { repairChatId, incidentId } = escalated.data
  expect(host.spawns.map(spawn => spawn.spec.cwd)).toContain(checkout)
  expect(await call(f, 'recovery:openRepairs', { folder: path })).toMatchObject([
    { incidentId, callerChatId: caller.id, repair: { folder: checkout, chatId: repairChatId }, startup: 'running' }
  ])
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

it('opens the founding-document picker over the focused window, or unparented without one', async () => {
  const f = await bridgeFixture()
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await call<unknown[]>(f, 'cults:pickDocuments', 0)).toEqual([])
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Choose founding documents' }))

  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await call<string | null>(f, 'cults:pickPortfolioFolder', 0)).toBeNull()
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ title: 'Choose a portfolio folder' }))
})

it('fails closed on a corrupt tooling-recovery journal: open repairs are refused and the failure is logged', async () => {
  const f = await bridgeFixture({ seed: (userData) => {
    mkdirSync(join(userData, 'agents'), { recursive: true })
    writeFileSync(join(userData, 'agents', 'tooling-recovery.json'), '{ not json')
  } })
  const folder = await track(f, 'caller-project')
  expect(await f.invoke('recovery:openRepairs', { folder: join(f.root, 'untracked') })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await f.invoke('recovery:openRepairs', { folder: folder.path })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Open repairs failed:', expect.objectContaining({
    message: 'Tooling recovery state is unavailable; no repair chat is launched.'
  })])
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
