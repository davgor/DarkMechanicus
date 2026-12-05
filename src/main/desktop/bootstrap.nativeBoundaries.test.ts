import type * as NetModule from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENT_CHAT_CHANNELS as gui, type AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CommandResult, YoloStatus } from '../../shared/desktop/api'
import { DEFAULT_NOTIFICATION_SETTINGS, SETTINGS_CHANNELS } from '../../shared/desktop/notificationSettings'
import { NOTIFICATION_CHANNELS } from '../../shared/desktop/notifications'
import { pdfBytes, pngBytes } from '../../test/images'
import { createChatStore } from '../agents/chatStore'
import { bridgeFixture, cleanup, data, desktop, logged, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { installOfflineOmpGui } from './__mocks__/offlineOmpGui'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

/** A signed-in OMP answered offline, with its GUI process played in this process. */
function offlineOmp(): void {
  vi.doMock('./agentProbeNode', async (original) => ({
    ...await original<typeof AgentProbeNodeModule>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'usage --json') throw new Error('Unexpected OMP probe')
      return { kind: 'exited', exitCode: 0, output: JSON.stringify({ reports: [{ provider: 'fixture', accounts: 1 }], accountsWithoutUsage: [], disabledCredentials: [] }) }
    }) satisfies typeof AgentProbeNodeModule.runProcess
  }))
  const { restore } = installOfflineOmpGui()
  cleanup(() => { vi.doUnmock('./agentProbeNode'); restore() })
  desktop.keepAwake.mockReturnValue(31)
}

function connectOmp(userData: string): void {
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

async function liveWorkerChat(f: BridgeFixture) {
  const invoke = renderer(f)
  const { path: folder } = await track(f, 'yolo-project')
  await f.command(folder, 'initializeRepository', { name: 'YOLO project' })
  const chat = await invoke<ChatRecord>('chats:create', { folder, agent: 'omp', role: 'orchestrator', title: 'Local planner' })
  const ref = { folder, chatId: chat.id }
  expect(await invoke<AgentChatSnapshot>(gui.start, ref)).toMatchObject({ surface: 'gui' })
  const saved = createChatStore({ root: join(f.userData, 'agents', 'chats') }).getChat({ folder, id: chat.id })
  const grantId = saved?.grantIds?.[0]
  if (grantId === undefined) throw new Error('The live chat holds no grant')
  return { folder, ref, grantId }
}

const results = (status: YoloStatus) => status.audit.map(entry => entry.result)

it('grants YOLO only after the native confirmation over a live focused window, and records each refusal', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectOmp })
  const { folder, ref, grantId } = await liveWorkerChat(f)
  const yolo = (action: string) => f.invoke<YoloStatus>('dm:yolo', folder, grantId, action)

  // No focused window, then a closed one: no dialog can be shown, so the consent is refused.
  expect(await yolo('enable')).toMatchObject({ live: true, expiresAt: null })
  desktop.getFocusedWindow.mockReturnValue({ isDestroyed: () => true })
  expect(await yolo('enable')).toMatchObject({ live: true, expiresAt: null })
  expect(desktop.showMessageBox).not.toHaveBeenCalled()

  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 0 })
  expect(await yolo('enable')).toMatchObject({ live: true, expiresAt: null })
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(window, expect.objectContaining({
    title: 'Enable YOLO for this agent?', buttons: ['Cancel', 'Enable YOLO'], cancelId: 0, detail: expect.stringContaining(grantId)
  }))

  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  const approved = await yolo('enable')
  expect(approved.expiresAt).toEqual(expect.any(String))
  expect(results(approved)).toEqual(['refused', 'refused', 'refused', 'approved'])

  const revoked = await yolo('revoke')
  expect(revoked).toMatchObject({ live: true, expiresAt: null })
  expect(results(revoked)).toEqual(['refused', 'refused', 'refused', 'approved', 'revoked'])

  await renderer(f)(gui.stop, ref)
  await expect(yolo('enable')).rejects.toMatchObject({ code: 'unauthorized' })
  expect(await yolo('inspect')).toMatchObject({ live: false, expiresAt: null })
  await expect(f.invoke('dm:yolo', join(f.root, 'untracked'), grantId, 'inspect')).rejects.toMatchObject({ code: 'unauthorized' })
})

// Desktop control and its machine-wide owner exist on Windows only; elsewhere nothing is ever locked (D §5.6 rule 3).
it.runIf(process.platform === 'win32')('refuses YOLO without its dialog while another window holds desktop control, and asks again once it ended', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectOmp })
  const { folder, grantId } = await liveWorkerChat(f)
  const window = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(window)

  // A live focused window would show the dialog, and a dialog shown here would decline: only the lock answers no.
  desktop.machineHeld.mockReturnValue(true)
  desktop.showMessageBox.mockResolvedValue({ response: 0 })
  expect(results(await f.invoke<YoloStatus>('dm:yolo', folder, grantId, 'enable'))).toEqual(['refused'])
  expect(desktop.showMessageBox).not.toHaveBeenCalled()

  desktop.machineHeld.mockReturnValue(false)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  const approved = await f.invoke<YoloStatus>('dm:yolo', folder, grantId, 'enable')
  expect(approved.expiresAt).toEqual(expect.any(String))
  expect(results(approved)).toEqual(['refused', 'approved'])
  expect(desktop.showMessageBox).toHaveBeenCalledExactlyOnceWith(window, expect.objectContaining({ title: 'Enable YOLO for this agent?' }))
})

it('reports the signed-in state of a connected OMP from its own offline status probe', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectOmp })
  expect(await f.invoke('agents:status', 'omp')).toMatchObject({ state: 'signed_in' })
  await expect(f.invoke('agents:status', 'claude')).rejects.toMatchObject({ code: 'not_found' })
})

it('logs each local transport that cannot listen and records no control pipe address', async () => {
  offlineOmp()
  const refusal = Object.assign(new Error('listen EACCES: local sockets are refused'), { code: 'EACCES' })
  vi.doMock('node:net', async (original) => {
    const actual = await original<typeof NetModule>()
    const createServer = ((...args: Parameters<typeof actual.createServer>) => {
      const server = actual.createServer(...args)
      server.listen = (() => {
        process.nextTick(() => server.emit('error', refusal))
        return server
      }) as typeof server.listen
      return server
    }) as typeof actual.createServer
    return { ...actual, createServer, default: { ...actual, createServer } }
  })
  cleanup(() => { vi.doUnmock('node:net') })
  const f = await bridgeFixture({ seed: connectOmp })
  await vi.waitFor(() => {
    expect(logged.error).toContainEqual(['Chat naming transport failed:', refusal])
    expect(logged.error).toContainEqual(['YOLO desktop proof transport failed:', refusal])
    expect(logged.warn).toContainEqual([`Browser transport failed: ${refusal.message}`])
  })
  expect(existsSync(join(f.userData, 'agents', 'desktop-pipe', 'address'))).toBe(false)
})

it('starts a GUI chat in a Godot folder without game guidance, warning once that the gamedev pack is missing', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectOmp })
  const invoke = renderer(f)
  const { path: folder } = await track(f, 'godot-project')
  writeFileSync(join(folder, 'project.godot'), 'config_version=5\n[application]\nconfig/features=PackedStringArray("4.7")\n')
  await f.command(folder, 'initializeRepository', { name: 'Godot project' })
  const chat = await invoke<ChatRecord>('chats:create', { folder, agent: 'omp', role: 'worker', title: 'Game chat' })
  expect(await invoke<AgentChatSnapshot>(gui.start, { folder, chatId: chat.id })).toMatchObject({ surface: 'gui' })
  const pack = join(f.root, 'app', 'resources', 'gamedev-skills')
  expect(logged.warn).toContainEqual([`Gamedev skills pack unavailable at ${pack}; omitting chat gamedev guidance.`])
})

it('opens a stored document in the system viewer only from its own folder and reports a viewer failure', async () => {
  const f = await bridgeFixture()
  const project = await track(f, 'documents')
  const other = await track(f, 'other-documents')
  await f.command(project.path, 'initializeRepository', { name: 'Documents' })
  await f.command(other.path, 'initializeRepository', { name: 'Other documents' })
  const pdf = await f.command<{ id: string }>(project.path, 'uploadAttachment', { data: pdfBytes('fixture brief').toString('base64') })
  const image = await f.command<{ id: string }>(project.path, 'uploadAttachment', { data: pngBytes(4, 4).toString('base64') })
  const open = (key: string, id: string) => f.invoke<CommandResult<null>>('attachments:openExternal', key, id)

  desktop.openPath.mockResolvedValueOnce('')
  expect(await open(project.attachmentKey, pdf.id)).toEqual({ ok: true, data: null })
  const opened = desktop.openPath.mock.lastCall?.[0]
  if (opened === undefined) throw new Error('The document was not handed to the system viewer')
  expect(readFileSync(opened, 'latin1')).toContain('fixture brief')

  desktop.openPath.mockResolvedValueOnce('No application is associated with PDF files')
  expect(await open(project.attachmentKey, pdf.id)).toMatchObject({
    ok: false, error: { code: 'invalid_state', message: 'No application is associated with PDF files' }
  })
  expect(await open(project.attachmentKey, image.id)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  expect(await open(other.attachmentKey, pdf.id)).toMatchObject({ ok: false, error: { code: 'not_found' } })
  expect(desktop.openPath).toHaveBeenCalledTimes(2)
})

it('answers an internal failure for a settings or notification request that cannot be served, and keeps the saved settings', async () => {
  const f = await bridgeFixture()
  const folder = await track(f, 'notify-project')
  const failure = new Error('Project utility is unavailable')
  desktop.fork.mockImplementationOnce(() => { throw failure })
  const request = { folder: folder.path, kind: 'run_failed', epicId: 'ep_01j0000000000000000000000e', runId: 'rn_01j0000000000000000000000e' }
  expect(await f.invoke(NOTIFICATION_CHANNELS.raise, request)).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Notification request failed:', failure])
  expect(desktop.showNotification).not.toHaveBeenCalled()

  const loosened = { ...DEFAULT_NOTIFICATION_SETTINGS, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, autoHandleNotes: 'Routine formatting fixes.' } }
  const dialogFailure = new Error('The native dialog is unavailable')
  desktop.showMessageBox.mockRejectedValueOnce(dialogFailure)
  expect(await f.invoke(SETTINGS_CHANNELS.setNotifications, loosened)).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Settings request failed:', dialogFailure])
  expect(await data(f.invoke<CommandResult<unknown>>(SETTINGS_CHANNELS.getNotifications))).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
})

it.each([['linux', ['Resources', 'dark-mechanicus']], ['darwin', ['Example.app', 'Contents', 'Resources']]] as const)(
  'refuses the %s installed app folder as the source checkout without tracking it', async (platform, resourcesParts) => {
    const previousResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    const previousPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    if (previousPlatform === undefined) throw new Error('Missing process.platform')
    cleanup(() => {
      if (previousResources === undefined) Reflect.deleteProperty(process, 'resourcesPath')
      else Object.defineProperty(process, 'resourcesPath', previousResources)
    })
    desktop.packaged.mockReturnValue(true)
    const f = await bridgeFixture({ seed: userData => {
      const resources = join(userData, 'install', ...resourcesParts)
      mkdirSync(resources, { recursive: true })
      Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
    } })
    // The installed bundle: the folder above `resources` (Linux and Windows), or the `.app` (macOS).
    const installed = platform === 'darwin' ? join(f.userData, 'install', 'Example.app') : join(f.userData, 'install', 'Resources')
    desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [installed] })
    try {
      Object.defineProperty(process, 'platform', { value: platform })
      expect(await f.invoke('sourceCheckout:pick')).toMatchObject({ outcome: 'refused', problem: 'installed_app' })
    } finally {
      Object.defineProperty(process, 'platform', previousPlatform)
    }
    expect(await f.invoke('dm:listFolders')).toEqual([])
    expect(existsSync(join(f.userData, 'source-checkout.json'))).toBe(false)
    expect(f.owners).toHaveLength(0)
  })
