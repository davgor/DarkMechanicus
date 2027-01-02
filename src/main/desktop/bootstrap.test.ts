import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { FIXTURE_ROOT as BOARD_FIXTURE_ROOT } from '../../core/board/__mocks__/boardFixtures'
import { AGENT_CHAT_CHANNELS, type AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { SendConversationResult, StartOrchestratorResult } from '../../shared/agents/chatApi'
import type { TerminalAttachWire, TerminalPortGrant } from '../../shared/agents/terminalApi'
import type { AgentFindResult, CommandResult, McpConfigView } from '../../shared/desktop/api'
import { ATTACHMENT_SCHEME } from '../../shared/desktop/attachmentUrl'
import type { UsageSummary } from '../../shared/desktop/usage'
import type { UsageRecordInput } from '../../shared/usage/usage'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import type { ForgeSetupConversationStatus, ForgeSetupProjectView } from '../../shared/desktop/forgeSetup'
import type { BoardImportView, BoardRemovalView } from '../../shared/domain/views'
import { gitIn, put } from '../../test/gitScratch'
import { seedForgeFixture } from '../../test/forgeFixture'
import { pngBytes } from '../../test/images'
import type * as SessionsModule from '../agentChat/agentChatSessions'
import type { AgentChatSessions, AgentChatSessionsDeps } from '../agentChat/agentChatSessions'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { createChatStore } from '../agents/chatStore'
import type * as ProcessTreeModule from '../agents/processTree'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { windowsCommandLine } from '../terminals/windowsCommandLine'
import { bridgeFixture, cleanup, data, desktop, logged, postedNames, TestMessagePort, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'
import type * as RestartResumeModule from '../agentChat/restartResume'
import type * as RepairResumeModule from '../agents/repairResume'
import type * as ScreensModule from '../desktopControl/desktopScreens'

/** The startup order of the screenshot sweep and the two chat resumes (DM-1166: the sweep runs before any chat launches). */
const startOrder = vi.hoisted(() => [] as string[])
vi.mock('../desktopControl/desktopScreens', async (original) => {
  const real = await original<typeof ScreensModule>()
  return { ...real, sweepComputerFolders: (...args: Parameters<typeof real.sweepComputerFolders>) => { startOrder.push('sweep'); real.sweepComputerFolders(...args) } }
})
vi.mock('../agentChat/restartResume', async (original) => {
  const real = await original<typeof RestartResumeModule>()
  return { ...real, resumeAfterRestart: (...args: Parameters<typeof real.resumeAfterRestart>) => { startOrder.push('restart'); return real.resumeAfterRestart(...args) } }
})
vi.mock('../agents/repairResume', async (original) => {
  const real = await original<typeof RepairResumeModule>()
  return { ...real, resumeOpenRepairs: (...args: Parameters<typeof real.resumeOpenRepairs>) => { startOrder.push('repair'); return real.resumeOpenRepairs(...args) } }
})

it('admits a desktop owner only for project work, serves its image, and retires it before finishing shutdown', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const f = await bridgeFixture()
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await f.invoke('dm:pickFolder')).toEqual({ folder: null, added: false })
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Choose a repository folder' }))

  const active = await track(f, 'active')
  const focused = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(focused)
  const lazy = await track(f, 'lazy')
  expect(desktop.showOpenDialog).toHaveBeenLastCalledWith(focused, expect.anything())
  expect(f.owners).toHaveLength(0)
  await f.command(active.path, 'initializeRepository', { name: 'Active project' })
  expect(f.owners).toHaveLength(1)
  expect(desktop.fork).toHaveBeenLastCalledWith(
    expect.stringMatching(/workspaceOwner\.js$/),
    expect.arrayContaining(['1.0.0-test', 'unpackaged', join(f.root, 'app', 'resources', 'gamedev-skills')]),
    { serviceName: 'Dark Mechanicus project' }
  )
  expect(existsSync(join(lazy.path, '.darkmechanicus'))).toBe(false)

  const bytes = pngBytes(8, 6)
  const image = await f.command<{ id: string }>(active.path, 'uploadAttachment', { data: bytes.toString('base64') })
  const url = `${ATTACHMENT_SCHEME}://${active.attachmentKey}/${image.id}`
  const response = await f.requestProtocol(ATTACHMENT_SCHEME, new Request(url))
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
  expect(f.bridge.chats.busy()).toBe(false)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(f.owners).toHaveLength(1)
  expect(existsSync(join(lazy.path, '.darkmechanicus'))).toBe(false)

  await f.finish()
  expect(f.owners[0]?.killed).toBe(true)
  const posted = postedNames(f.owners[0]!)
  // The owner opens without reconciling; its open-time reconcile runs once on the sync lane, and the 15 s heartbeat skips its own.
  expect(posted.filter(name => !name.startsWith('sync:'))).toEqual(['initializeRepository', 'uploadAttachment', 'attachment', 'heartbeat', 'close'])
  expect(posted.filter(name => name.startsWith('sync:'))).toEqual(['sync:heartbeat'])
})

it('reads only the pack tag from the app resources without opening a project', async () => {
  const f = await bridgeFixture()
  const pack = join(f.root, 'app', 'resources', 'gamedev-skills')
  expect(await f.invoke('dm:getGamedevPackVersion')).toBeNull()
  mkdirSync(pack, { recursive: true })
  writeFileSync(join(pack, 'SOURCE.json'), JSON.stringify({
    repository: 'https://github.com/example/gamedev-skills', tag: 'v2.0.0',
    commit: 'a'.repeat(40), syncedAt: '2026-11-29T00:00:00Z'
  }))
  expect(await f.invoke('dm:getGamedevPackVersion', '/stray/path')).toBe('v2.0.0')
  expect(f.owners).toHaveLength(0)
})

it('uses the external pack and rejects the running packaged app as a source checkout without tracking it', async () => {
  const previousResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  cleanup(() => {
    if (previousResources === undefined) Reflect.deleteProperty(process, 'resourcesPath')
    else Object.defineProperty(process, 'resourcesPath', previousResources)
  })
  desktop.packaged.mockReturnValue(true)
  const f = await bridgeFixture({ seed: userData => {
    const resources = join(userData, 'Example.app', 'Contents', 'Resources')
    const manifest = { repository: 'https://example.test/gamedev', commit: 'a'.repeat(40), syncedAt: '2026-11-29T00:00:00Z' }
    put(resources, 'gamedev-skills/SOURCE.json', JSON.stringify({ ...manifest, tag: 'v2.0.0' }))
    put(join(userData, '..', 'app'), 'resources/gamedev-skills/SOURCE.json', JSON.stringify({ ...manifest, tag: 'wrong-copy' }))
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
  } })
  const archive = join(f.userData, 'Example.app', 'Contents', 'Resources')
  expect(await f.invoke('dm:getGamedevPackVersion')).toBe('v2.0.0')
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [archive] })
  expect(await f.invoke('sourceCheckout:pick')).toMatchObject({ outcome: 'refused', problem: 'installed_app' })
  expect(await f.invoke('dm:listFolders')).toEqual([])
  expect(f.owners).toHaveLength(0)
})

it('leaves unreadable legacy agent data intact and permits a fresh connection in the recovered registry', async () => {
  const corrupted = '{ broken agents'
  const f = await bridgeFixture({ seed: userData => {
    writeFileSync(join(userData, 'agents.json'), corrupted)
  } })
  const file = join(f.userData, 'agents.json')
  expect(await f.invoke('agents:list')).toEqual([])
  expect(logged.warn).toContainEqual([expect.stringContaining('imported no agents')])

  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [process.execPath] })
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true })
  const connected = await f.invoke<AgentFindResult>('agents:addCustom', { name: 'Recovered agent', args: [] })
  expect(connected).toMatchObject({ outcome: 'connected', agent: { displayName: 'Recovered agent' } })
  await f.finish()

  const reopened = await bridgeFixture({ home: f.root })
  expect(await reopened.invoke('agents:list')).toMatchObject([{ displayName: 'Recovered agent' }])
  expect(readFileSync(file, 'utf8')).toBe(corrupted)
  expect(logged.warn).toHaveLength(1)
})

it('makes an untracked attachment key unusable without opening a replacement owner', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'project')
  await f.command(folder.path, 'initializeRepository', { name: 'Project' })
  const image = await f.command<{ id: string }>(folder.path, 'uploadAttachment', { data: pngBytes(5, 3).toString('base64') })
  const url = `${ATTACHMENT_SCHEME}://${folder.attachmentKey}/${image.id}`
  expect((await f.requestProtocol(ATTACHMENT_SCHEME, new Request(url))).status).toBe(200)
  expect(await f.invoke('dm:untrackFolder', folder.path)).toEqual([])
  expect(f.owners[0]?.killed).toBe(true)
  expect((await f.requestProtocol(ATTACHMENT_SCHEME, new Request(url))).status).toBe(404)
  expect(f.owners).toHaveLength(1)
  expect(await f.invoke('dm:command', folder.path, 'getProject')).toMatchObject({
    ok: false, error: { code: 'unauthorized' }
  })
})

it('provisions and retires an OMP mailbox in the same project utility as desktop commands', async () => {
  const f = await bridgeFixture()
  const { openAppDatabase } = await import('./appDatabase')
  const { createAgentRegistry } = await import('./agentRegistry')
  const db = openAppDatabase(desktop.userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
  const folder = await track(f, 'chat-project')
  await f.command(folder.path, 'initializeRepository', { name: 'Chats' })
  const chat = await data(f.invoke<CommandResult<ChatRecord>>('chats:create', { folder: folder.path, agent: 'omp', role: 'worker', title: 'Mailbox test' }))
  expect(chat.endpointId).toEqual(expect.any(String))
  const ref = { folder: folder.path, chatId: chat.id }
  await data(f.invoke<CommandResult<unknown>>('chatMail:state', ref))
  await data(f.invoke<CommandResult<null>>('chats:delete', ref))
  expect(await data(f.invoke<CommandResult<ChatRecord[]>>('chats:list', folder.path))).toEqual([])
  const lazy = await track(f, 'uninitialized')
  const global = await data(f.invoke<CommandResult<ChatRecord>>('chats:create', { folder: null, agent: 'omp', title: 'Project-less chat' }))
  await data(f.invoke<CommandResult<null>>('chats:delete', { folder: null, chatId: global.id }))
  expect(existsSync(join(lazy.path, '.darkmechanicus'))).toBe(false)
  expect(f.owners).toHaveLength(1)
  const operations = postedNames(f.owners[0]!)
  expect(operations).toEqual(expect.arrayContaining(['provisionMailboxes', 'mailState', 'deleteMailbox']))
  expect(operations).not.toContain('retireTooling')
})

function forgeMember(root: string) {
  const world = join(root, 'world')
  const member = join(world, 'Software')
  mkdirSync(join(member, '.darkmechanicus'), { recursive: true })
  gitIn(world, 'init', '-b', 'main')
  gitIn(world, 'remote', 'add', 'origin', 'https://github.com/example/tickets.git')
  seedForgeFixture(world, 'example', [{ folder: 'Software', repository: 'https://github.com/example/software.git' }])
  writeFileSync(join(member, '.darkmechanicus', 'project.json'), JSON.stringify({
    format: 'darkmechanicus.project',
    formatVersion: 1,
    projectId: 'pj_00000000000000000000000001',
    name: 'Software',
    keyPrefix: 'DM',
    createdAt: '2026-01-01T00:00:00.000Z'
  }))
  return { world, member }
}

function nextWindowEvent(): Promise<string> {
  return new Promise(resolve => desktop.send.mockImplementationOnce((channel: string) => resolve(channel)))
}

async function trackForgeFixture(f: BridgeFixture) {
  const paths = forgeMember(f.root)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [paths.world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true, folder: { path: paths.world } })
  return paths
}

it('broadcasts local Forge readiness only to live windows and removes the member when the world is untracked', async () => {
  const f = await bridgeFixture()
  const { world, member } = forgeMember(f.root)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true, folder: { path: world } })
  expect(f.owners).toHaveLength(0)

  const validated = nextWindowEvent()
  expect(await f.invoke('forge:memberStatus', world, member)).toMatchObject({ readiness: 'preparing' })
  expect(await validated).toBe('forge:foldersChanged')
  const prepared = nextWindowEvent()
  expect(await f.invoke('forge:memberStatus', world, member)).toMatchObject({ readiness: 'preparing' })
  expect(await prepared).toBe('forge:foldersChanged')
  expect(await f.invoke('forge:memberStatus', world, member)).toMatchObject({ readiness: 'ready', error: null })
  expect(f.owners).toHaveLength(1)
  // The readiness read runs on the owner before the member's import, which runs on the lane; it is also the open-time import.
  expect(postedNames(f.owners[0]!)).toEqual(['hasValidatedCache', 'sync:member'])
  expect(desktop.closedWindowSend).not.toHaveBeenCalled()

  expect(await f.invoke('dm:untrackFolder', world)).toEqual([])
  expect(await f.invoke('forge:memberStatus', world, member)).toEqual({ readiness: 'removed', syncing: false, error: null, warning: null })
  expect(f.owners[0]?.killed).toBe(true)
})

it('opens setup through the actual desktop bridge with offline descriptors and no connected agent', async () => {
  const f = await bridgeFixture()
  const { world, member } = await trackForgeFixture(f)
  expect(await f.invoke('forgeSetup:recipebook')).toMatchObject({ value: {
    recipes: expect.arrayContaining([expect.objectContaining({ id: 'boosterseat-react' }), expect.objectContaining({ id: 'boosterseat-electron' })])
  } })
  expect(await f.invoke('forgeSetup:recipebook', world)).toBeNull()
  expect(await f.invoke<ForgeSetupProjectView>('forgeSetup:project', member)).toMatchObject({
    member, state: 'missing', onboarding: null
  })
  expect(await f.invoke<ForgeSetupConversationStatus>('forgeSetup:prepare', member)).toMatchObject({
    state: 'needs-attention', chatId: null, message: expect.stringContaining('connected agent')
  })
  expect(await f.invoke<ForgeSetupProjectView>('forgeSetup:project', member)).toMatchObject({
    state: 'needs-discovery', value: { value: { detection: { status: 'unavailable', reason: 'source-unavailable' } } },
    onboarding: { state: 'needs-attention', chatId: null }
  })
  expect(f.owners).toHaveLength(0)
  expect(desktop.startPty).not.toHaveBeenCalled()
  await f.invoke('dm:untrackFolder', world)
  await expect(f.invoke('forgeSetup:project', member)).rejects.toThrow()
})

async function connectSetupAgents() {
  const { openAppDatabase } = await import('./appDatabase')
  const { createAgentRegistry } = await import('./agentRegistry')
  const db = openAppDatabase(desktop.userData)
  try {
    const registry = createAgentRegistry({ db })
    const cli = { executablePath: process.execPath }
    const world = registry.addCustom({ ...cli, id: 'cu_01m65kwqqeyajbj5bnq81gngrb', displayName: 'World test agent', args: ['--world-only'] })
    const member = registry.addCustom({ ...cli, id: 'cu_01m65kwqqeyajbj5bnq81gngrc', displayName: 'Member test agent', args: ['--member-workflow', '{folder}'] })
    return { world, member }
  } finally { db.close() }
}

it('dispatches the configured member host ahead of the world default from the bootstrap-managed directory', async () => {
  const f = await bridgeFixture()
  const paths = await trackForgeFixture(f)
  const agents = await connectSetupAgents()
  const host = new FakePtyHost()
  desktop.keepAwake.mockReturnValue(12)
  desktop.startPty.mockResolvedValue(host)
  try {
    expect(await f.invoke('agents:setFolderDefault', { folder: paths.world, agentId: agents.world.id })).toBe(agents.world.id)
    expect(await f.invoke('agents:setFolderDefault', { folder: paths.member, agentId: agents.member.id })).toBe(agents.member.id)
    const receipt = await f.invoke<ForgeSetupConversationStatus>('forgeSetup:prepare', paths.member)
    expect(receipt).toMatchObject({ state: 'preparing', chatId: expect.any(String) })
    expect(host.spawns).toHaveLength(1)
    const launch = host.last().spec
    expect(launch.cwd).toMatch(new RegExp('onboarding[\\\\/]'))
    const expectedArgs = ['--member-workflow', launch.cwd]
    expect(launch.args).toEqual(process.platform === 'win32' ? windowsCommandLine(expectedArgs) : expectedArgs)
    expect(Boolean(launch.env.DM_SESSION_TOKEN)).toBe(true)
    const chats = await data(f.invoke<CommandResult<ChatRecord[]>>('chats:list', paths.member))
    expect(chats).toEqual([expect.objectContaining({
      id: receipt.chatId, folder: paths.member, agent: agents.member.id, role: 'planner', allowSave: true,
      forgeSetup: expect.objectContaining({ mode: 'onboarding' }),
      firstPrompt: expect.stringContaining('Do not run installers or setup steps')
    })])
    expect(postedNames(f.owners[0]!)).toEqual(expect.arrayContaining(['getProject', 'issueChatGrant', 'bindYoloGrant']))
    expect(desktop.send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'chats_changed', chatId: receipt.chatId }))
  } finally {
    for (const session of host.spawns) if (!session.exited) session.exit()
  }
})

it('registers the Restart now hook, which writes the marker beside the chat store', async () => {
  await bridgeFixture({ version: '0.83.0' })
  const file = join(desktop.userData, 'agents', 'restart-resume.json')
  expect(existsSync(file)).toBe(false)
  const hook = desktop.setBeforeInstall.mock.calls.at(-1)?.[0]
  hook?.()
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ fromVersion: '0.83.0', writtenAt: expect.any(String), chats: [] })
})

it('a start after an update consumes the marker and skips a chat of an untracked folder without throwing', async () => {
  await bridgeFixture({ version: '0.84.0', seed: userData => {
    mkdirSync(join(userData, 'agents'))
    writeFileSync(join(userData, 'agents', 'restart-resume.json'), JSON.stringify({
      fromVersion: '0.83.0', writtenAt: new Date().toISOString(), chats: [{ folder: join(userData, 'gone'), chatId: 'magos-1' }]
    }))
  } })
  expect(existsSync(join(desktop.userData, 'agents', 'restart-resume.json'))).toBe(false)
  await vi.waitFor(() => expect(logged.warn).toContainEqual(['Restart resume skipped chat magos-1: its folder is no longer tracked.']))
})

it('a start after a crash removes every chat\'s leftover computer folder before any chat launches, keeping the chats\' other files (DM-1166)', async () => {
  const chats = ['chat_a', 'chat_b']
  startOrder.length = 0
  await bridgeFixture({ seed: userData => {
    for (const chatId of chats) {
      const computer = join(userData, 'agents', 'omp', chatId, 'computer')
      mkdirSync(computer, { recursive: true })
      writeFileSync(join(computer, 'omp-computer-1.png'), pngBytes(4, 4, 1))
      writeFileSync(join(computer, 'omp-computer-2.png'), pngBytes(4, 4, 2))
      writeFileSync(join(userData, 'agents', 'omp', chatId, 'config.yml'), 'computer:\n  enabled: true\n')
    }
  } })
  for (const chatId of chats) {
    expect(existsSync(join(desktop.userData, 'agents', 'omp', chatId, 'computer'))).toBe(false)
    expect(readFileSync(join(desktop.userData, 'agents', 'omp', chatId, 'config.yml'), 'utf8')).toBe('computer:\n  enabled: true\n')
  }
  // The sweep ran before the restart resume and the repair resume could launch any chat.
  expect(startOrder).toEqual(['sweep', 'restart', 'repair'])
})

/** Leaves an open learning integration this machine owns in the project's database, as an interrupted approval does. */
function seedPendingLearningIntegration(folder: string): void {
  const local = join(folder, '.darkmechanicus', 'local')
  const machine: unknown = JSON.parse(readFileSync(join(local, 'machine.json'), 'utf8'))
  if (typeof machine !== 'object' || machine === null || !('machineId' in machine) || typeof machine.machineId !== 'string') throw new Error('No machine record')
  const db = new DatabaseSync(join(local, 'state.sqlite'), { enableForeignKeyConstraints: false })
  try {
    db.prepare(`INSERT INTO learning_integrations (id, card_id, attempt_id, state, manifest_json, manifest_hash, failure_json, revision, created_at, updated_at, owner_machine_id)
      VALUES ('li-pending', 'kc-missing', 'ka-missing', 'prepared', '{}', 'sha256:0', NULL, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`).run(machine.machineId)
  } finally {
    db.close()
  }
}

it('recovers learning approvals at startup only in the set-up folder with one pending, opening no other owner (DM-983)', async () => {
  const first = await bridgeFixture()
  const folders = []
  for (const name of ['idle-a', 'pending', 'idle-b']) {
    const folder = await track(first, name)
    await first.command(folder.path, 'initializeRepository', { name })
    folders.push(folder)
  }
  const lazy = await track(first, 'lazy')
  await first.finish()
  seedPendingLearningIntegration(folders[1]!.path)

  const restarted = await bridgeFixture({ home: first.root })
  await vi.waitFor(() => expect(restarted.owners.flatMap(postedNames)).toContain('pendingLearningApprovals'))
  expect(restarted.owners).toHaveLength(1)
  const paths = new Set(restarted.owners[0]!.requests.flatMap(request => request.type === 'close' ? [] : [request.path]))
  expect([...paths]).toEqual([realpathSync.native(folders[1]!.path)])
  // Like every owner it opens without reconciling and runs its open-time reconcile once on the sync lane; the only
  // project work startup recovery posts is the pending-approvals read.
  await vi.waitFor(() => expect(postedNames(restarted.owners[0]!).filter(name => name.startsWith('sync:'))).toEqual(['sync:heartbeat']))
  expect(postedNames(restarted.owners[0]!).filter(name => !name.startsWith('sync:'))).toEqual(['pendingLearningApprovals'])
  expect(existsSync(join(lazy.path, '.darkmechanicus'))).toBe(false)
  expect(restarted.bridge.chats.busy()).toBe(false)
})

it('untracking releases the GUI chats before forgetting the folder, and removing an agent ends its GUI chats', async () => {
  const calls: string[] = []
  // The real GUI manager, observed at the two calls the bridge must make into it.
  vi.doMock('../agentChat/agentChatSessions', async (importOriginal) => {
    const actual = await importOriginal<typeof SessionsModule>()
    return { ...actual, createAgentChatSessions: (deps: AgentChatSessionsDeps): AgentChatSessions => {
      const sessions = actual.createAgentChatSessions(deps)
      return { ...sessions,
        releaseFolder: (folder, forget, related) => {
          calls.push('release ' + folder)
          return sessions.releaseFolder(folder, () => { calls.push('forget'); return forget() }, related)
        },
        endAgent: (id) => { calls.push('endAgent ' + id); return sessions.endAgent(id) }
      }
    } }
  })
  cleanup(() => { vi.doUnmock('../agentChat/agentChatSessions') })
  const f = await bridgeFixture()
  const { openAppDatabase } = await import('./appDatabase')
  const { createAgentRegistry } = await import('./agentRegistry')
  const db = openAppDatabase(desktop.userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
  const folder = await track(f, 'released')
  const kept = await track(f, 'kept')

  expect(await f.invoke('dm:untrackFolder', folder.path)).toMatchObject([{ path: kept.path }])
  // The GUI release wraps `forget`: the folder is still tracked when its chats are stopped, and forgotten only after.
  expect(calls).toEqual(['release ' + folder.path, 'forget'])
  expect(await f.invoke('dm:listFolders')).toMatchObject([{ path: kept.path }])

  expect(await f.invoke('agents:remove', 'omp')).toEqual([])
  expect(calls).toEqual(['release ' + folder.path, 'forget', 'endAgent omp'])
})

it('reopens a tracked folder after it returns without opening an owner for refused requests', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'movable')
  const moved = join(f.root, 'temporarily-absent')
  const unrelated = join(f.root, 'untracked')
  mkdirSync(unrelated)
  desktop.openPath.mockResolvedValue('')

  expect(await f.invoke('dm:openTrackedFolder', unrelated)).toMatchObject({
    ok: false, error: { code: 'unauthorized' }
  })
  expect(await f.invoke('dm:openTrackedFolder', folder.path, unrelated)).toMatchObject({
    ok: false, error: { code: 'invalid_state', message: expect.stringContaining('Refresh') }
  })
  renameSync(folder.path, moved)
  expect(await f.invoke('dm:listFolders')).toMatchObject([{ path: folder.path, available: false }])
  expect(await f.invoke('dm:openTrackedFolder', folder.path)).toMatchObject({ ok: false })
  expect(desktop.openPath).not.toHaveBeenCalled()
  expect(f.owners).toHaveLength(0)

  writeFileSync(folder.path, 'Replaced folder')
  expect(await f.invoke('dm:openTrackedFolder', folder.path)).toMatchObject({
    ok: false, error: { code: 'not_found', message: expect.stringContaining('moved or was replaced') }
  })
  expect(desktop.openPath).not.toHaveBeenCalled()
  rmSync(folder.path)

  renameSync(moved, folder.path)
  desktop.openPath.mockResolvedValueOnce('File manager not available')
  expect(await f.invoke('dm:openTrackedFolder', folder.path)).toMatchObject({
    ok: false, error: { code: 'invalid_state', message: 'File manager not available' }
  })
  expect(await f.invoke('dm:openTrackedFolder', folder.path, folder.path)).toEqual({ ok: true, data: null })
  expect(desktop.openPath.mock.calls).toEqual([[folder.path], [folder.path]])
  expect(await f.invoke('dm:listFolders')).toMatchObject([{ path: folder.path, available: true }])
  expect(await f.invoke('dm:untrackFolder', unrelated)).toMatchObject([{ path: folder.path }])
  expect(f.owners).toHaveLength(0)
})

it('refuses an unavailable Forge checkout rather than opening its ticket directory', async () => {
  const f = await bridgeFixture()
  const { member } = await trackForgeFixture(f)
  expect(await f.invoke('dm:openTrackedFolder', member)).toMatchObject({
    ok: false, error: { code: 'not_found' }
  })
  expect(desktop.openPath).not.toHaveBeenCalled()
  expect(f.owners).toHaveLength(0)
})

it('puts renderer-safe text on the clipboard and never sends unsafe links to the OS', async () => {
  const f = await bridgeFixture()
  const note = 'The locally tracked project is ready.'
  await f.invoke('dm:copyText', note)
  await expect(f.invoke('dm:copyText', { text: note })).rejects.toThrow()
  expect(desktop.writeClipboard.mock.calls).toEqual([[note]])

  expect(await f.invoke('dm:openExternal', 'file:///etc/passwd')).toBe(false)
  expect(desktop.openExternal).not.toHaveBeenCalled()
  const link = 'https://example.test/release-notes'
  desktop.openExternal.mockRejectedValueOnce(new Error('No browser'))
  expect(await f.invoke('dm:openExternal', link)).toBe(false)
  desktop.openExternal.mockResolvedValueOnce(undefined)
  expect(await f.invoke('dm:openExternal', link)).toBe(true)
  expect(desktop.openExternal.mock.calls).toEqual([[link], [link]])
})

it('serves the usage ledger with the titles of the folder workspaces, and tells the windows of a new row until it closes', async () => {
  const f = await bridgeFixture()
  const { path: folder } = await track(f, 'usage-project')
  await f.command(folder, 'initializeRepository', { name: 'Usage project' })
  const epic = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Usage ledger' })
  const usageRow = (dedupeKey: string, where: { folder: string | null; epicId: string | null }): UsageRecordInput => ({
    at: new Date().toISOString(), ...where, chatId: null, runId: null, attemptId: null, ticketKey: null, cardId: null,
    host: 'claude', source: 'chat_stream', model: 'claude-opus', inputTokens: 10, cachedInputTokens: null, cacheWriteTokens: null,
    outputTokens: 5, reasoningTokens: null, totalTokens: null, costUsd: null, costSource: null, billing: 'unknown', dedupeKey
  })
  const pushes = () => desktop.send.mock.calls.filter(([channel]) => channel === 'usage_changed')

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  f.bridge.usage.record(usageRow('one', { folder, epicId: epic.id }))
  f.bridge.usage.record(usageRow('two', { folder: join(f.root, 'never-tracked'), epicId: epic.id }))
  vi.advanceTimersByTime(1_000)
  expect(pushes()).toEqual([['usage_changed']])
  f.bridge.usage.record(usageRow('three', { folder: null, epicId: null }))
  vi.useRealTimers()

  const summary = await data(f.invoke<CommandResult<UsageSummary>>('usage:summary', { period: '7d' }))
  expect(summary.total.records).toBe(3)
  expect(summary.byFolder.map(({ name, byEpic }) => [name, byEpic.map(({ title }) => title)])).toEqual([
    [join(f.root, 'never-tracked'), [epic.id]], ['usage-project', ['Usage ledger']], ['No folder', ['Chats and cards']]
  ])
  expect(await data(f.invoke<CommandResult<unknown>>('usage:allowances'))).toEqual([])

  // The fake timer of the last row never fired, so the one push above is the only one.
  await f.finish()
  expect(pushes()).toHaveLength(1)
  // The database is closed: the days not read before fail, and the failure is logged.
  expect(await f.invoke('usage:summary', { period: '30d' })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Usage request failed:', expect.any(Error)])
})

it('requires native consent to loosen approvals and persists only the confirmed settings across startup', async () => {
  const f = await bridgeFixture()
  const settings = { ...DEFAULT_NOTIFICATION_SETTINGS, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, enabled: false } }
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:setNotifications', settings))).toEqual(settings)
  expect(desktop.showMessageBox).not.toHaveBeenCalled()

  desktop.showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await f.invoke('settings:setNotifications', DEFAULT_NOTIFICATION_SETTINGS)).toMatchObject({ ok: false, error: { code: 'cancelled' } })
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:getNotifications'))).toEqual(settings)
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Loosen approval settings?', defaultId: 0 }))

  const window = { isDestroyed: () => false }
  const approved = { ...DEFAULT_NOTIFICATION_SETTINGS, sound: false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:setNotifications', approved))).toEqual(approved)
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({ title: 'Loosen approval settings?' }))
  await f.finish()

  const restarted = await bridgeFixture({ home: f.root })
  expect(await data(restarted.invoke<CommandResult<NotificationSettings>>('settings:getNotifications'))).toEqual(approved)
  expect(restarted.owners).toHaveLength(0)
})

// Desktop control and its machine-wide owner exist on Windows only; elsewhere nothing is ever locked.
it.runIf(process.platform === 'win32')('while another window holds desktop control, refuses every native confirmation without a dialog and every human-only command', async () => {
  const f = await bridgeFixture()
  const tighter = { ...DEFAULT_NOTIFICATION_SETTINGS, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, enabled: false } }
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:setNotifications', tighter))).toEqual(tighter)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [process.execPath] })
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true })
  const custom = await f.invoke<AgentFindResult>('agents:addCustom', { name: 'Local test agent', args: [] })
  if (custom.outcome !== 'connected') throw new Error('Expected a connected custom CLI')
  desktop.showMessageBox.mockClear()
  expect(f.bridge.locked()).toBe(false)

  desktop.machineHeld.mockReturnValue(true)
  expect(f.bridge.locked()).toBe(true)
  expect(await f.invoke('settings:setNotifications', DEFAULT_NOTIFICATION_SETTINGS)).toMatchObject({ ok: false, error: { code: 'cancelled' } })
  expect(desktop.showMessageBox).not.toHaveBeenCalled()
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:getNotifications'))).toEqual(tighter)
  // Refused before the folder is even looked up.
  expect(await f.invoke('dm:command', join(f.root, 'not-tracked'), 'approveAndAdvance', {})).toMatchObject({ ok: false, error: { code: 'desktop_control_active' } })
  // A live focused window would show each dialog, and a dialog shown here would decline: only the lock answers no.
  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showMessageBox.mockResolvedValue({ response: -1, checkboxChecked: false })
  desktop.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [process.execPath] })
  expect(await f.invoke('agents:addCustom', { name: 'Another agent', args: [] })).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('agents:updateCustom', { id: custom.agent.id, name: 'Renamed agent', args: ['--loose'], repick: false })).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('agents:download', 'claude')).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('agents:list')).toEqual([custom.agent])
  expect(desktop.showMessageBox).not.toHaveBeenCalled()

  // That window's owner process exited and released the mutex: the confirmation asks again.
  desktop.machineHeld.mockReturnValue(false)
  expect(f.bridge.locked()).toBe(false)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  expect(await data(f.invoke<CommandResult<NotificationSettings>>('settings:setNotifications', DEFAULT_NOTIFICATION_SETTINGS))).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({ title: 'Loosen approval settings?' }))
  expect(await f.invoke('agents:updateCustom', { id: custom.agent.id, name: 'Renamed agent', args: ['--loose'], repick: false })).toEqual({ outcome: 'cancelled' })
  expect(desktop.showMessageBox).toHaveBeenCalledTimes(2)
  expect(await f.invoke('dm:command', join(f.root, 'not-tracked'), 'approveAndAdvance', {})).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
})

it.runIf(process.platform === 'win32')('settles the desktop lock only once the mutex probe first reports, reading free after it and locked before it', async () => {
  let report!: () => void
  desktop.machineFirstReport.mockReturnValue(new Promise<void>((resolve) => { report = resolve }))
  desktop.machineHeld.mockReturnValue(true)
  const f = await bridgeFixture()
  let settled = false
  void f.bridge.lockSettled().then(() => { settled = true })
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve()
  expect([settled, f.bridge.locked()]).toEqual([false, true])

  desktop.machineHeld.mockReturnValue(false)
  report()
  await f.bridge.lockSettled()
  expect([settled, f.bridge.locked()]).toEqual([true, false])
})

it('selects the source checkout only via the native picker, then reports when the persisted location disappears', async () => {
  const f = await bridgeFixture()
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
  await expect(f.invoke('sourceCheckout:associate', checkout)).rejects.toMatchObject({ code: 'unauthorized' })
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] })
  expect(await f.invoke('sourceCheckout:pick', checkout)).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('dm:listFolders')).toEqual([])

  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [checkout] })
  expect(await f.invoke('sourceCheckout:pick')).toMatchObject({
    outcome: 'associated', added: true, checkout: { status: 'available', local: { path: checkout } }
  })
  expect(await f.invoke('dm:listFolders')).toMatchObject([{ path: checkout, initialized: true }])
  await f.finish()

  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('sourceCheckout:get')).toMatchObject({ status: 'available', local: { path: checkout } })
  renameSync(checkout, join(f.root, 'moved-source-code'))
  expect(await restarted.invoke('sourceCheckout:get')).toMatchObject({ status: 'unavailable', problem: 'missing' })
  expect(await restarted.invoke('sourceCheckout:clear')).toMatchObject({ status: 'none' })
  expect(await restarted.invoke('dm:listFolders')).toMatchObject([{ path: checkout, available: false }])
  expect([...f.owners, ...restarted.owners]).toHaveLength(0)
})

it('reopens the same project after a utility launch failure without retrying the failed renderer request', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'recoverable-owner')
  const forkFailure = new Error('Project utility is unavailable')
  desktop.fork.mockImplementationOnce(() => { throw forkFailure })
  expect(await f.invoke('dm:command', folder.path, 'initializeRepository', { name: 'Recovered' })).toMatchObject({
    ok: false, error: { code: 'internal' }
  })
  expect(desktop.fork).toHaveBeenCalledTimes(1)
  expect(existsSync(join(folder.path, '.darkmechanicus', 'project.json'))).toBe(false)
  expect(logged.error).toContainEqual(['Desktop command failed:', forkFailure])

  await f.command(folder.path, 'initializeRepository', { name: 'Recovered' })
  expect(await f.command(folder.path, 'getProject')).toMatchObject({ name: 'Recovered' })
  await f.finish()
  expect(f.owners).toHaveLength(1)
  expect(f.owners[0]?.killed).toBe(true)
})

it('checks the actual saved run after an update and does not reopen a cancelled run’s orchestrator', async () => {
  const first = await bridgeFixture({ version: '0.83.0' })
  const folder = await track(first, 'stopped-run')
  await first.command(folder.path, 'initializeRepository', { name: 'Restart recovery' })
  const epic = await first.command<{ id: string }>(folder.path, 'createEpic', { title: 'Finished work' })
  const draft = await first.command<{ draftRevision: number }>(folder.path, 'openDraft', { epicId: epic.id })
  await first.command(folder.path, 'savePlan', { epicId: epic.id, expectedDraftRevision: draft.draftRevision })
  const run = await first.command<{ id: string }>(folder.path, 'queueRun', { epicId: epic.id })
  await first.command(folder.path, 'cancelRun', { runId: run.id, reason: 'Do not resume' })
  await first.finish()

  const userData = join(first.root, 'user-data')
  const store = createChatStore({ root: join(userData, 'agents', 'chats') })
  const chat = store.createChat({ folder: folder.path, agent: 'omp', model: null, role: 'orchestrator', allowSave: true,
    surface: 'terminal', epicId: epic.id, runId: run.id, title: 'Stopped orchestrator' })
  const marker = join(userData, 'agents', 'restart-resume.json')
  writeFileSync(marker, JSON.stringify({
    fromVersion: '0.83.0', writtenAt: new Date().toISOString(), chats: [{ folder: folder.path, chatId: chat.id }]
  }))

  const restarted = await bridgeFixture({ home: first.root, version: '0.84.0' })
  await vi.waitFor(() => expect(logged.warn).toContainEqual([`Restart resume skipped chat ${chat.id}: its run is no longer active.`]))
  expect(existsSync(marker)).toBe(false)
  expect(restarted.owners.flatMap(postedNames)).toContain('getRun')
  expect(await data(restarted.invoke<CommandResult<ChatRecord[]>>('chats:list', folder.path))).toMatchObject([{ id: chat.id, surface: 'terminal' }])
  expect(desktop.startPty).not.toHaveBeenCalled()
})

it('writes a live Magos restart marker and resumes its run into the GUI exactly once after an update', async () => {
  const host = bridgePty()
  const first = await bridgeFixture({ version: '0.83.0', seed: userData => {
    const program = fileURLToPath(new URL('../agentChat/__fixtures__/fakeAgentCli.mjs', import.meta.url))
    const executablePath = fakeAgentShim(join(userData, 'offline-agent'), program)
    const db = openAppDatabase(userData)
    try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath, version: null, connectedVia: 'found' }) }
    finally { db.close() }
  } })
  vi.stubEnv('FAKE_AGENT_SIGNED_OUT', '0')
  vi.stubEnv('FAKE_AGENT_LOG', undefined)
  vi.stubEnv('FAKE_AGENT_SESSION_FILES', '1')
  const folder = await track(first, 'active-update')
  await first.command(folder.path, 'initializeRepository', { name: 'Update handoff' })
  const epic = await first.command<{ id: string }>(folder.path, 'createEpic', { title: 'Continue after updating' })
  const draft = await first.command<{ draftRevision: number }>(folder.path, 'openDraft', { epicId: epic.id })
  await first.command(folder.path, 'savePlan', { epicId: epic.id, expectedDraftRevision: draft.draftRevision })
  const started = await data(first.invoke<CommandResult<StartOrchestratorResult>>('chats:startOrchestrator', {
    folder: folder.path, epicId: epic.id, agent: 'omp'
  }))
  expect(started).toMatchObject({ problem: null, run: { state: 'queued' }, chat: { surface: 'gui', role: 'orchestrator' } })
  const chat = started.chat
  if (chat === null) throw new Error('Expected a live orchestrator')
  expect(first.bridge.chats.busy()).toBe(true)
  const before = await expectUpdateSnapshot(first, folder.path, chat.id, 1)
  const [initialReply] = before.items.filter(item => item.kind === 'assistant_text')
  const sessionId = await storedSessionId(first, folder.path, chat.id)
  expect(sessionId).toEqual(expect.any(String))

  const marker = join(first.userData, 'agents', 'restart-resume.json')
  const hook = desktop.setBeforeInstall.mock.lastCall?.[0]
  if (hook === undefined) throw new Error('Expected the update install hook')
  hook()
  expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({
    fromVersion: '0.83.0', chats: [{ folder: folder.path, chatId: chat.id }]
  })
  await first.finish()

  const updated = await bridgeFixture({ home: first.root, version: '0.84.0' })
  expect(existsSync(marker)).toBe(false)
  const after = await expectUpdateSnapshot(updated, folder.path, chat.id, 2)
  const message = '[App restarted after an update from v0.83.0 to v0.84.0: resume your run from get_run]'
  expect(after.items.filter(item => item.kind === 'user_message' && item.text === message)).toHaveLength(1)
  expect(after.items.filter(item => item.kind === 'assistant_text' && item.id !== initialReply?.id)).toHaveLength(1)
  expect(await storedSessionId(updated, folder.path, chat.id)).toBe(sessionId)
  expect(host.spawns).toHaveLength(0)
  expect(updated.owners.flatMap(postedNames)).toContain('getRun')
})

async function storedSessionId(f: BridgeFixture, folder: string, chatId: string): Promise<string | null | undefined> {
  const chats = await data(f.invoke<CommandResult<ChatRecord[]>>('chats:list', folder))
  return chats.find(chat => chat.id === chatId)?.sessionId
}

async function expectUpdateSnapshot(f: BridgeFixture, folder: string, chatId: string, replies: number): Promise<AgentChatSnapshot> {
  return vi.waitFor(async () => {
    const snapshot = await data(f.invoke<CommandResult<AgentChatSnapshot>>(AGENT_CHAT_CHANNELS.snapshot, { folder, chatId }))
    expect(snapshot).toMatchObject({ status: 'idle', surface: 'gui' })
    expect(snapshot.items.filter(item => item.kind === 'assistant_text')).toHaveLength(replies)
    return snapshot
  }, { timeout: 3_000 })
}

it('keeps a legacy board intact until its single open epic has been imported', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'legacy-board')
  await f.command(folder.path, 'initializeRepository', { name: 'Board migration' })
  cpSync(join(BOARD_FIXTURE_ROOT, 'board'), join(folder.path, 'board'), { recursive: true })
  const filename = 'board/in-progress/014-cross-host-release.md'
  const preview = await f.invoke<BoardRemovalView>('dm:previewBoardRemoval', folder.path)
  expect(preview.remove).toContain(filename)
  await expect(f.invoke('dm:removeBoardFiles', folder.path, [filename])).rejects.toMatchObject({
    code: 'conflict', message: 'Import the board first: 1 open epic on it has not been imported yet.'
  })
  expect(existsSync(join(folder.path, filename))).toBe(true)

  const imported = await f.command<BoardImportView>(folder.path, 'importBoard', {})
  expect(imported.open).toMatchObject([{ boardId: '014', state: 'created', epicId: expect.any(String) }])
  expect(await f.invoke('dm:removeBoardFiles', folder.path, [filename])).toMatchObject({ removed: [filename] })
  expect(existsSync(join(folder.path, filename))).toBe(false)
})

it('refreshes the stale desktop-managed Claude Code entry after restart without rewriting another server', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'claude-config')
  const config = await f.invoke<McpConfigView>('dm:getMcpConfig', folder.path)
  expect(config.args).toEqual([join(f.appPath, 'out', 'main', 'mcp.js'), '--repo', folder.path])
  const file = join(folder.path, '.mcp.json')
  const mine = { command: 'node', args: ['my-own-server.js'] }
  writeFileSync(file, JSON.stringify({ mcpServers: { mine } }))
  expect(await f.invoke('dm:connectClaudeCode', folder.path, { role: 'planner', allowSave: false, replace: false })).toMatchObject({
    outcome: 'added'
  })
  const previous = JSON.parse(readFileSync(file, 'utf8'))
  const stale = join(f.root, 'old-app', 'out', 'main', 'mcp.js')
  const entry = previous.mcpServers.darkmechanicus
  const args = entry.args.slice(1)
  entry.args = [stale, ...args]
  entry.env = { ...entry.env, KEEP_ME: 'custom' }
  writeFileSync(file, JSON.stringify(previous))
  put(f.appPath, 'out/main/mcp.js', '')
  await f.finish()

  const restarted = await bridgeFixture({ home: f.root })
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: {
    mine, darkmechanicus: { ...entry, args: [config.args[0], ...args] }
  } })
  expect(restarted.owners).toHaveLength(0)
})

it('binds the live terminal grant to its own folder and releases its port, grant and owner on untrack', async () => {
  const host = bridgePty()
  const f = await bridgeFixture()
  const agent = (await connectSetupAgents()).member
  const project = await track(f, 'terminal-owner')
  const other = await track(f, 'another-folder')
  await f.command(project.path, 'initializeRepository', { name: 'Terminal owner' })
  const chat = await data(f.invoke<CommandResult<ChatRecord>>('chats:create', {
    folder: project.path, agent: agent.id, role: 'worker', allowSave: false, firstPrompt: 'Check this repository for stale files.'
  }))
  const ref = { folder: project.path, chatId: chat.id }
  const postMessage = vi.fn<(channel: string, grant: TerminalPortGrant, ports: TestMessagePort[]) => void>()
  const senderFrame = { postMessage } as unknown as Electron.WebFrameMain
  expect(await f.invokeFrom({ senderFrame }, 'terminals:attach', { ...ref, folder: other.path })).toMatchObject({
    ok: false, error: { code: 'not_found' }
  })
  expect(postMessage).not.toHaveBeenCalled()
  expect(host.spawns).toHaveLength(0)

  const attachment = await data(f.invokeFrom<CommandResult<TerminalAttachWire>>({ senderFrame }, 'terminals:attach', ref))
  expect(attachment).toMatchObject({ state: 'running', port: expect.any(String) })
  expect(postMessage).toHaveBeenCalledWith('terminals:port', { port: attachment.port }, [expect.any(TestMessagePort)])
  const port = postMessage.mock.calls[0]![2][0]!
  cleanup(() => port.close())
  const pty = host.last()
  expect(pty.spec.cwd).toBe(project.path)
  expect(f.bridge.chats.busy()).toBe(true)
  const received = vi.fn()
  port.on('message', received)
  pty.emitData('Project terminal ready')
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith({ data: { type: 'output', data: 'Project terminal ready' } }))

  const live = createDesktopClient({ env: pty.spec.env })
  expect(await live.request({ op: 'name_chat', args: { title: 'Review the project' } })).toMatchObject({
    ok: true, data: { applied: true }
  })
  expect(await data(f.invoke<CommandResult<ChatRecord[]>>('chats:list', project.path))).toMatchObject([{ id: chat.id, title: 'Review the project' }])
  expect(await live.request({ op: 'list_agents', args: {} })).toMatchObject({ ok: true, data: { agents: [] } })

  const released = vi.fn()
  port.once('close', released)
  expect(await f.invoke('dm:untrackFolder', project.path)).toMatchObject([{ path: other.path }])
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce())
  expect(received).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'exit', exitCode: 0 }) })
  expect(pty.kills).toBe(1)
  expect(f.owners[0]?.killed).toBe(true)
  expect(f.bridge.chats.busy()).toBe(false)
  expect(await live.request({ op: 'name_chat', args: { title: 'No longer authorized' } })).toMatchObject({
    ok: false, error: { code: 'unauthorized' }
  })
})

function bridgePty(): FakePtyHost {
  const host = new FakePtyHost()
  // Only the OS kill is replaced: the fake PTY has no real PID, and session teardown waits for its exit.
  vi.doMock('../agents/processTree', async (importOriginal) => ({
    ...await importOriginal<typeof ProcessTreeModule>(),
    killPtyTree: async (tree: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === tree.pid)
      if (!pty) throw new Error('Cannot stop an unrelated process')
      // node-pty reports exit after the kill call returns; do not re-enter the live session's kill synchronously.
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => { vi.doUnmock('../agents/processTree') })
  desktop.keepAwake.mockReturnValue(12)
  desktop.startPty.mockResolvedValue(host)
  return host
}

it('starts the selected orchestrator on its saved run, and uses persisted run state for conversation routing', async () => {
  const host = bridgePty()
  const f = await bridgeFixture()
  const agent = (await connectSetupAgents()).member
  const folder = await track(f, 'run-conversation')
  await f.command(folder.path, 'initializeRepository', { name: 'Run routing' })
  const epic = await f.command<{ id: string }>(folder.path, 'createEpic', { title: 'Coordinate the release' })
  const draft = await f.command<{ draftRevision: number }>(folder.path, 'openDraft', { epicId: epic.id })
  await f.command(folder.path, 'savePlan', { epicId: epic.id, expectedDraftRevision: draft.draftRevision })

  const preview = await f.invoke('chats:startPlanner', { folder: folder.path, epicId: epic.id })
  expect(preview).toMatchObject({ ok: false, error: { code: 'no_agent' } })
  expect(host.spawns).toHaveLength(0)
  const request = { folder: folder.path, target: { epicId: epic.id } }
  expect(await data(f.invoke<CommandResult<unknown>>('chats:conversationState', { ...request, messageIds: [] }))).toEqual({
    chat: null, deliveries: {}
  })

  const started = await data(f.invoke<CommandResult<StartOrchestratorResult>>('chats:startOrchestrator', {
    folder: folder.path, epicId: epic.id, agent: agent.id
  }))
  expect(started).toMatchObject({ problem: null, run: { state: 'queued' }, chat: { role: 'orchestrator', epicId: epic.id, runId: started.run.id } })
  expect(host.spawns).toHaveLength(1)
  expect(host.last().spec.cwd).toBe(folder.path)

  const receipt = await data(f.invoke<CommandResult<SendConversationResult>>('chats:sendConversationMessage', {
    ...request, body: 'Record this decision before doing the release.'
  }))
  expect(receipt).toMatchObject({ messageId: expect.any(String), chatId: null, state: 'failed', problem: expect.stringContaining('No default agent') })
  expect(await f.command(folder.path, 'listComments', { epicId: epic.id })).toMatchObject([{ id: receipt.messageId, body: 'Record this decision before doing the release.' }])
  expect(f.owners.flatMap(postedNames)).toEqual(expect.arrayContaining(['getRun', 'getRunTimeline']))
  await f.command(folder.path, 'cancelRun', { runId: started.run.id, reason: 'Not releasing yet' })
  expect(await data(f.invoke<CommandResult<unknown>>('chats:conversationState', { ...request, messageIds: [receipt.messageId] }))).toEqual({
    chat: null, deliveries: { [receipt.messageId]: { chatId: null, chatExists: false, state: 'failed', problem: receipt.problem } }
  })
  await f.finish()
  expect(host.last().kills).toBe(1)
  expect(f.owners[0]?.killed).toBe(true)
})

it('uses the selected executable and a checked native confirmation before connecting a custom CLI', async () => {
  const f = await bridgeFixture()
  const original = { name: 'Local test agent', args: ['--version'] }
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [process.execPath] })
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  expect(await f.invoke('agents:addCustom', original)).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('agents:list')).toEqual([])
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
    checkboxChecked: false, detail: expect.stringContaining(process.execPath)
  }))

  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [process.execPath] })
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true })
  const result = await f.invoke<AgentFindResult>('agents:addCustom', original)
  expect(result).toMatchObject({ outcome: 'connected', agent: {
    displayName: original.name, args: original.args, executablePath: process.execPath, kind: 'custom'
  } })
  if (result.outcome !== 'connected') throw new Error('Expected a connected custom CLI')
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({ checkboxChecked: false }))
  await f.finish()

  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('agents:list')).toEqual([result.agent])
  expect(desktop.startPty).not.toHaveBeenCalled()
})
