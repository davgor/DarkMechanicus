import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBrowserClient } from '../../core/desktop/browserClient'
import { openWorkspace } from '../../core/workspace'
import { AGENT_CHAT_CHANNELS as gui } from '../../shared/agents/agentChat'
import type { ChatImageRef } from '../../shared/agents/chat'
import type { TerminalAttachWire, TerminalPortGrant } from '../../shared/agents/terminalApi'
import { BROWSER_CHANNELS as browser, type BrowserState } from '../../shared/browser/browserApi'
import type { CommandResult } from '../../shared/desktop/api'
import { ATTACHMENT_SCHEME, attachmentUrl } from '../../shared/desktop/attachmentUrl'
import type { CommentView } from '../../shared/domain/views'
import { pngBytes } from '../../test/images'
import { createActivityBindings } from '../agents/activityBindings'
import { createChatStore } from '../agents/chatStore'
import type * as ProcessTree from '../agents/processTree'
import { fakeView, fakeWindow, type FakeView } from '../browser/__mocks__/browserViewFakes'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture, type TestMessagePort } from './__mocks__/desktopBridgeFixture'
import type * as AgentProbe from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const origin = 'http://127.0.0.1:41839'
const url = `${origin}/offline-evidence`

interface ClaimedChat {
  ref: { folder: string; chatId: string }
  env: { DM_SESSION_TOKEN: string; DM_BROWSER_PIPE: string }
  target: { epicId: string; ticketId: string }
  as: string
  title: string
}

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

function installOfflineBoundaries() {
  const host = new FakePtyHost()
  const fetch = vi.fn(() => { throw new Error('Unexpected network operation') })
  vi.stubGlobal('fetch', fetch)
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(42)
  vi.doMock('./agentProbeNode', async original => ({
    ...await original<typeof AgentProbe>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'auth status') throw new Error('Unexpected agent process')
      return { kind: 'exited', exitCode: 0, output: '{"loggedIn":true}' }
    }) satisfies typeof AgentProbe.runProcess
  }))
  vi.doMock('../agents/processTree', async original => ({
    ...await original<typeof ProcessTree>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop a non-fixture process')
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => {
    vi.doUnmock('./agentProbeNode')
    vi.doUnmock('../agents/processTree')
  })
  return { host, fetch }
}

function seedTerminal(userData: string): void {
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'claude', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

async function saveTicket(f: BridgeFixture, folder: string) {
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Synthetic preview' })
  const draft = await f.command<{ draftRevision: number; refMap: Record<string, string> }>(folder, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'preview', sprint: '1', ticket: { title: 'Review synthetic preview' } }]
  })
  const ticketId = draft.refMap.preview!
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  return { epicId, ticketId }
}

async function terminalEnv(f: BridgeFixture, ref: { folder: string; chatId: string }, host: FakePtyHost) {
  const postMessage = vi.fn<(channel: string, grant: TerminalPortGrant, ports: TestMessagePort[]) => void>()
  const senderFrame = { postMessage } as unknown as Electron.WebFrameMain
  expect(await data(f.invokeFrom<CommandResult<TerminalAttachWire>>({ senderFrame }, 'terminals:attach', ref))).toMatchObject({ state: 'running' })
  const port = postMessage.mock.lastCall?.[2][0]
  if (port === undefined) throw new Error('Fixture terminal did not post its port')
  cleanup(() => { port.close() })
  expect(host.spawns).toHaveLength(1)
  expect(host.last().spec.cwd).toBe(ref.folder)
  const { DM_SESSION_TOKEN, DM_BROWSER_PIPE } = host.last().spec.env
  if (!DM_SESSION_TOKEN || !DM_BROWSER_PIPE) throw new Error('Fixture terminal did not get a browser grant')
  return { DM_SESSION_TOKEN, DM_BROWSER_PIPE }
}

async function claimedChat(f: BridgeFixture, host: FakePtyHost, folder: string) {
  const target = await saveTicket(f, folder)
  const chat = createChatStore({ root: join(f.userData, 'agents', 'chats') }).createChat({
    folder, agent: 'claude', role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Offline preview', epicId: target.epicId
  })
  const ref = { folder, chatId: chat.id }
  const env = await terminalEnv(f, ref, host)
  const shell = openWorkspace({ repoRoot: folder, homeDir: join(f.root, 'state'), grantToken: env.DM_SESSION_TOKEN,
    role: 'reader', transport: 'cli', label: 'Offline browser caller', autoReconcile: false })
  cleanup(() => { shell.close() })
  const run = await shell.startRun({ epicId: target.epicId })
  const { attempt } = await shell.claimTicket({ runId: run.id, ticketId: target.ticketId, worker: { label: 'Offline preview worker' } })
  // Load a pre-existing activity entry through the real desktop bindings file. Its IDs come from a verified local claim.
  createActivityBindings({ file: join(f.userData, 'agents', 'activity-bindings.jsonl') }).bind({
    ...ref, kind: 'attempt', role: 'worker', threadId: 'offline-thread', attemptId: attempt.id
  })
  const { ticket } = await shell.getTicket({ ...target, view: 'saved' })
  return { ref, env, target, as: `Acolyte:${ticket.key}`, title: chat.title }
}

function previewSurface() {
  const { window } = fakeWindow()
  desktop.getAllWindows.mockReturnValue([{
    ...window, webContents: { ...window.webContents, isDestroyed: () => false, send: desktop.send }
  }])
  const view = fakeView(new Map(), 'offline-evidence')
  desktop.createView.mockReturnValueOnce(view)
  return view
}

async function exerciseConsent(f: BridgeFixture, chat: ClaimedChat, view: FakeView) {
  const { ref, env, as } = chat
  const invoke = renderer(f)
  const state = () => invoke<BrowserState>(browser.state, ref)
  const request = { op: 'browser_navigate', args: { url, as } } as const
  const forged = createBrowserClient({ env: { ...env, DM_SESSION_TOKEN: 'invalid-fixture-grant' } })
  expect(await forged.request(request)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(desktop.createView).not.toHaveBeenCalled()
  await invoke(browser.setView, { ...ref, bounds: { x: 10, y: 10, width: 240, height: 180 } })
  const client = createBrowserClient({ env })
  const ask = async () => {
    expect(await client.request(request)).toMatchObject({ ok: false, error: { code: 'origin_blocked' } })
    const current = await state()
    expect(current).toMatchObject({ owner: 'agent', ownerLabel: as, pendingOrigin: { origin, requestedBy: 'agent' } })
    if (current.pendingOrigin === null) throw new Error('Expected an agent origin request')
    return current.pendingOrigin.id
  }
  const promptId = await ask()
  await invoke(browser.decideOrigin, { ...ref, promptId, decision: 'deny' })
  expect(await state()).toMatchObject({ pendingOrigin: null })
  expect(view.webContents.loadURL).not.toHaveBeenCalled()
  const retry = await ask()
  expect(retry).not.toBe(promptId)
  await invoke(browser.decideOrigin, { ...ref, promptId: retry, decision: 'once' })
  expect(view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith(url)
  expect(await state()).toMatchObject({ pendingOrigin: null })
  return async () => {
    await invoke(browser.stopAgent, ref)
    expect(view.webContents.stop).toHaveBeenCalledOnce()
    expect(await state()).toMatchObject({ owner: 'stopped' })
    expect(await client.request(request)).toMatchObject({ ok: false, error: { code: 'stopped' } })
    expect(view.webContents.loadURL).toHaveBeenCalledTimes(1)
  }
}

async function attachCapture(f: BridgeFixture, chat: ClaimedChat, context: { folderKey: string; otherKey: string; view: FakeView }) {
  const { ref, target, title } = chat
  const { folderKey, otherKey, view } = context
  const invoke = renderer(f)
  const png = pngBytes(8, 6)
  view.webContents.capturePage.mockResolvedValue({ isEmpty: () => false, toPNG: () => png })
  const { image } = await invoke<{ image: ChatImageRef }>(browser.capture, ref)
  expect(image).toMatchObject({ mime: 'image/png', width: 8, height: 6 })
  expect(view.webContents.capturePage).toHaveBeenCalledOnce()
  const request = { ...ref, ...target, imageId: image.id }
  const { commentId, attachmentId } = await invoke<{ commentId: string; attachmentId: string }>(gui.attachEvidence, request)
  const read = (key: string) => f.requestProtocol(ATTACHMENT_SCHEME, new Request(attachmentUrl(key, attachmentId)))
  const response = await read(folderKey)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
  expect((await read(otherKey)).status).toBe(404)
  const unrelated = await saveTicket(f, ref.folder)
  expect(await f.invoke(gui.attachEvidence, { ...ref, ...unrelated, imageId: image.id })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await f.command(ref.folder, 'listComments', unrelated)).toEqual([])
  expect(await f.command<CommentView[]>(ref.folder, 'listComments', target)).toEqual([expect.objectContaining({
    ...target, id: commentId, body: `Evidence from ${title} (chat image ${image.id})`, author: expect.objectContaining({ role: 'desktop' }),
    attachments: [expect.objectContaining({ id: attachmentId, mime: 'image/png', purpose: 'evidence', width: 8, height: 6 })]
  })])
}

it('fences a ticket-bound browser caller and saves only its captured PNG as evidence for the owning epic', async () => {
  const { host, fetch } = installOfflineBoundaries()
  const f = await bridgeFixture({ seed: seedTerminal })
  const project = await track(f, 'browser-evidence')
  const other = await track(f, 'unrelated-evidence')
  await f.command(project.path, 'initializeRepository', { name: 'Browser evidence' })
  await f.command(other.path, 'initializeRepository', { name: 'Unrelated evidence' })
  const chat = await claimedChat(f, host, project.path)
  const view = previewSurface()
  const stop = await exerciseConsent(f, chat, view)
  await attachCapture(f, chat, { folderKey: project.attachmentKey, otherKey: other.attachmentKey, view })
  await stop()
  expect(fetch).not.toHaveBeenCalled()
  expect(desktop.fetch).not.toHaveBeenCalled()
  expect(desktop.openExternal).not.toHaveBeenCalled()
})
