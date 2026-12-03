import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { AGENT_CHAT_CHANNELS as gui, type AgentChatSnapshot, type AttentionItem } from '../../shared/agents/agentChat'
import type { ChatImageRef, ChatRecord } from '../../shared/agents/chat'
import type { ConversationStateResult, SendConversationResult } from '../../shared/agents/chatApi'
import { CHAT_IMAGE_SCHEME, chatImageUrl } from '../../shared/agents/chatImageUrl'
import { BROWSER_CHANNELS as browser, type BrowserState } from '../../shared/browser/browserApi'
import type { CommandResult } from '../../shared/desktop/api'
import type { CommentView, RunView } from '../../shared/domain/views'
import { pngBytes } from '../../test/images'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { fakeView, fakeWindow } from '../browser/__mocks__/browserViewFakes'
import { bridgeFixture, data, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

function connectOfflineOmp(f: BridgeFixture): void {
  const fixture = fileURLToPath(new URL('../agentChat/__fixtures__/fakeAgentCli.mjs', import.meta.url))
  const executablePath = fakeAgentShim(join(f.root, 'cli'), fixture)
  const db = openAppDatabase(f.userData)
  try {
    createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath, version: null, connectedVia: 'found' })
  } finally {
    db.close()
  }
  vi.stubEnv('FAKE_AGENT_SIGNED_OUT', '0')
  vi.stubEnv('FAKE_AGENT_LOG', undefined)
  desktop.keepAwake.mockReturnValue(47)
}

async function openProjectPreview(f: BridgeFixture) {
  const invoke = renderer(f)
  connectOfflineOmp(f)
  const project = await track(f, 'browser-project')
  const other = await track(f, 'other-project')
  await f.command(project.path, 'initializeRepository', { name: 'Browser project' })
  const chat = await invoke<ChatRecord>('chats:create', { folder: project.path, agent: 'omp', role: 'worker', title: 'Local preview' })
  const ref = { folder: project.path, chatId: chat.id }
  expect(await invoke<AgentChatSnapshot>(gui.snapshot, ref)).toMatchObject({ surface: 'gui', status: 'exited' })
  expect(await f.invoke(gui.snapshot, { ...ref, folder: other.path })).toMatchObject({ ok: false, error: { code: 'not_found' } })

  // The controlled window appears after startup. Only the stand-in WebContents can receive loadURL.
  const main = fakeWindow({ zoom: 1.5 })
  const gone = { isDestroyed: () => false, webContents: { isDestroyed: () => true, send: vi.fn() } }
  desktop.getAllWindows.mockReturnValue([{
    ...main.window, webContents: { ...main.window.webContents, isDestroyed: () => false, send: desktop.send }
  }, gone])
  const view = fakeView(new Map(), 'local-preview')
  desktop.createView.mockReturnValueOnce(view)
  const origin = 'http://127.0.0.1:41839'
  const url = `${origin}/preview`
  await invoke(browser.setView, { ...ref, bounds: { x: 20, y: 40, width: 300, height: 200 } })
  expect(await f.invoke(browser.navigate, { ...ref, folder: join(f.root, 'untracked'), url })).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await invoke<BrowserState>(browser.state, ref)).toMatchObject({ tab: null, pendingOrigin: null })
  await invoke(browser.navigate, { ...ref, url })
  expect(main.window.contentView.addChildView).toHaveBeenCalledWith(view)
  expect(view.setBounds).toHaveBeenLastCalledWith({ x: 30, y: 60, width: 450, height: 300 })
  expect(view.setVisible).toHaveBeenLastCalledWith(true)
  expect(view.webContents.loadURL).not.toHaveBeenCalled()
  return { ref, chat, project, other, view, origin, url, gone }
}

it('shows a local site consent card in the browser panel and GUI attention, and captures only the visible tab', async () => {
  const f = await bridgeFixture()
  const invoke = renderer(f)
  const { ref, chat, project, other, view, origin, url, gone } = await openProjectPreview(f)

  const { pendingOrigin } = await invoke<BrowserState>(browser.state, ref)
  expect(pendingOrigin).toMatchObject({ origin, requestedBy: 'person' })
  if (pendingOrigin === null) throw new Error('Expected a browser origin card')
  expect(desktop.send).toHaveBeenCalledWith(browser.event, expect.objectContaining({ ...ref, pendingOrigin }))
  const attention = [{ chatId: chat.id, promptId: pendingOrigin.id, kind: 'site', threadId: null, callsign: null, arbitration: 'off', title: origin, shown: true }]
  expect(await invoke<AttentionItem[]>(gui.attention, { folder: project.path })).toEqual(attention)
  expect(await invoke<AttentionItem[]>(gui.attention, { folder: other.path })).toEqual([])
  expect(desktop.send).toHaveBeenCalledWith(gui.event, { ...ref, type: 'attention', items: attention })

  const decision = { ...ref, promptId: pendingOrigin.id, decision: 'always' }
  await invoke(browser.decideOrigin, decision)
  expect(view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith(url)
  expect(await invoke<string[]>(browser.sites, { folder: project.path })).toEqual([origin])
  expect(await invoke<string[]>(browser.sites, { folder: other.path })).toEqual([])
  expect(await invoke<AttentionItem[]>(gui.attention, { folder: project.path })).toEqual([])
  expect(desktop.send).toHaveBeenCalledWith(gui.event, { ...ref, type: 'attention', items: [] })
  expect(desktop.send).toHaveBeenCalledWith(browser.event, expect.objectContaining({ ...ref, pendingOrigin: null }))
  expect(await f.invoke(browser.decideOrigin, decision)).toMatchObject({ ok: false, error: { code: 'stale_prompt' } })

  const png = pngBytes(8, 6)
  view.webContents.capturePage.mockResolvedValue({ isEmpty: () => false, toPNG: () => png })
  const { image } = await invoke<{ image: ChatImageRef }>(browser.capture, ref)
  expect(image).toMatchObject({ mime: 'image/png', width: 8, height: 6 })
  const readCapture = (folderKey: string) => f.requestProtocol(CHAT_IMAGE_SCHEME, new Request(chatImageUrl(folderKey, chat.id, image.id)))
  const response = await readCapture(project.attachmentKey)
  expect(response.status).toBe(200)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
  expect((await readCapture(other.attachmentKey)).status).toBe(404)
  await invoke(browser.setView, { ...ref, bounds: null })
  expect(await f.invoke(browser.capture, ref)).toMatchObject({ ok: false, error: { code: 'view_hidden' } })
  expect(view.webContents.capturePage).toHaveBeenCalledOnce()

  await invoke(browser.stopAgent, ref)
  expect(view.webContents.stop).toHaveBeenCalledOnce()
  expect(desktop.send).toHaveBeenCalledWith(browser.event, expect.objectContaining({ ...ref, owner: 'stopped' }))
  expect(gone.webContents.send).not.toHaveBeenCalled()
  await invoke('chats:delete', ref)
  expect(view.webContents.close).toHaveBeenCalledOnce()
  expect(await invoke<BrowserState>(browser.state, ref)).toMatchObject({ tab: null, owner: 'none' })
})

async function queuePreviewRun(f: BridgeFixture) {
  connectOfflineOmp(f)
  const { path: folder } = await track(f, 'board-project')
  await f.command(folder, 'initializeRepository', { name: 'Board project' })
  expect(await f.invoke('agents:setFolderDefault', { folder, agentId: 'omp' })).toBe('omp')
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Local previews' })
  const draft = await f.command<{ draftRevision: number; refMap: Record<string, string> }>(folder, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'preview', sprint: '1', ticket: { title: 'Review the preview' } }]
  })
  const ticketId = draft.refMap.preview!
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const run = await f.command<RunView>(folder, 'queueRun', { epicId })
  expect(run.state).toBe('queued')
  const target = { epicId, ticketId }
  return { folder, target, run }
}

it('routes saved ticket messages to a GUI conversation and uses actual run state in the kickoff', async () => {
  const f = await bridgeFixture()
  const { folder, target, run } = await queuePreviewRun(f)
  const { epicId, ticketId } = target
  const invoke = renderer(f)
  const snapshot = (chatId: string) => invoke<AgentChatSnapshot>(gui.snapshot, { folder, chatId })
  const warning = 'A run of this epic is active under another session.'

  const send = async (body: string) => {
    const wireBody = `[echo] ${body}`
    const sent = await invoke<SendConversationResult>('chats:sendConversationMessage', { folder, target, body: wireBody })
    expect(sent).toMatchObject({ chatId: expect.any(String), state: 'delivered', problem: null })
    if (sent.chatId === null) throw new Error('Expected a board conversation chat')
    const { chatId, messageId } = sent
    expect(await invoke<ConversationStateResult>('chats:conversationState', { folder, target, messageIds: [messageId] })).toMatchObject({
      chat: { id: chatId, via: 'conversation' },
      deliveries: { [messageId]: { chatId, state: 'delivered', chatExists: true } }
    })
    const comments = await f.command<CommentView[]>(folder, 'listComments', { epicId })
    expect(comments).toContainEqual(expect.objectContaining({ id: messageId, ticketId, body: wireBody, author: expect.objectContaining({ role: 'desktop' }) }))
    // Wait for the offline CLI to finish the actual turn, not just for IPC to accept it.
    const state = await vi.waitFor(async () => {
      const current = await snapshot(chatId)
      expect(current).toMatchObject({ status: 'idle', surface: 'gui' })
      expect(current.items).toContainEqual(expect.objectContaining({ kind: 'assistant_text', text: expect.stringContaining(body) }))
      return current
    }, { timeout: 3_000 })
    const reply = state.items.find(item => item.kind === 'assistant_text')
    return { chatId, kickoff: reply?.text }
  }

  const first = await send('What should the preview show?')
  expect(first.kickoff).toContain(warning)
  expect(desktop.releaseAwake).not.toHaveBeenCalled()
  await invoke(gui.stop, { folder, chatId: first.chatId })
  expect(await snapshot(first.chatId)).toMatchObject({ surface: 'gui', status: 'exited', pending: null })
  expect(desktop.releaseAwake).toHaveBeenCalledExactlyOnceWith(47)
  expect(f.bridge.chats.busy()).toBe(false)
  await invoke('chats:delete', { folder, chatId: first.chatId })

  await f.command(folder, 'cancelRun', { runId: run.id, reason: 'Preview complete' })
  const second = await send('What changed after closing the run?')
  expect(second.chatId).not.toBe(first.chatId)
  expect(second.kickoff).toContain('What should the preview show?')
  expect(second.kickoff).not.toContain(warning)
  expect(desktop.startPty).not.toHaveBeenCalled()
})
