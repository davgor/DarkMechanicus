import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { put } from '../../test/gitScratch'
import { expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { openWorkspace } from '../../core/workspace'
import { CHAT_EVENT_CHANNEL, CHAT_MAIL_EVENT_CHANNEL, type ChatMailConversation, type ChatMailPage, type ChatMailState, type ConversationStateResult, type SendConversationResult } from '../../shared/agents/chatApi'
import type { ChatRecord } from '../../shared/agents/chat'
import type { TerminalAttachWire, TerminalPortGrant } from '../../shared/agents/terminalApi'
import type { CommandResult } from '../../shared/desktop/api'
import type { KanbanCardView } from '../../shared/domain/kanban'
import type { CommentView } from '../../shared/domain/views'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { createChatStore } from '../agents/chatStore'
import type * as ProcessTreeModule from '../agents/processTree'
import { FakePtyHost, type FakePty } from '../terminals/__mocks__/fakePtyHost'
import { claudeProjectName } from '../terminals/claudeSession'
import type * as AgentProbeNode from './agentProbeNode'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture, type TestMessagePort } from './__mocks__/desktopBridgeFixture'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const LOCAL_AGENT = 'cu_0123456789abcdefghjkmnpqrs'
const MAIL_PROJECT = 'control-mail'
const SENDER = 'Local sender'
const RECIPIENT = 'Local recipient'

type Ref = { folder: string; chatId: string }

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

function installPty(): FakePtyHost {
  const host = new FakePtyHost()
  // A fake PTY has no OS process tree. Keep the real session stop and retirement around that boundary.
  vi.doMock('../agents/processTree', async (importOriginal) => ({
    ...await importOriginal<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop an unrelated process')
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => { vi.doUnmock('../agents/processTree') })
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(54)
  return host
}

function seedCustom(userData: string): void {
  const db = openAppDatabase(userData)
  try {
    createAgentRegistry({ db }).addCustom({ id: LOCAL_AGENT, displayName: 'Offline terminal', executablePath: process.execPath, args: [] })
  } finally { db.close() }
}

function seedMail(userData: string): void {
  vi.stubEnv('PI_CODING_AGENT_DIR', join(userData, 'offline-omp'))
  const fixture = fileURLToPath(new URL('../agentChat/__fixtures__/fakeAgentCli.mjs', import.meta.url))
  const executablePath = fakeAgentShim(join(userData, 'offline-agent'), fixture)
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
  // Existing terminal-surface OMP chats still have mailboxes. Do not switch surfaces or start a provider.
  const store = createChatStore({ root: join(userData, 'agents', 'chats') })
  const folder = join(dirname(userData), MAIL_PROJECT)
  for (const title of [SENDER, RECIPIENT]) {
    store.createChat({ folder, agent: 'omp', title, surface: 'terminal', role: 'worker', model: null, allowSave: false })
  }
}

async function initialize(f: BridgeFixture, name: string): Promise<string> {
  const { path } = await track(f, name)
  await f.command(path, 'initializeRepository', { name })
  return path
}

async function attach(f: BridgeFixture, ref: Ref): Promise<void> {
  const postMessage = vi.fn<(name: string, grant: TerminalPortGrant, ports: TestMessagePort[]) => void>()
  const senderFrame = { postMessage } as unknown as Electron.WebFrameMain
  const started = await data(f.invokeFrom<CommandResult<TerminalAttachWire>>({ senderFrame }, 'terminals:attach', ref))
  expect(started).toMatchObject({ state: 'running' })
  const port = postMessage.mock.lastCall?.[2][0]
  if (port === undefined) throw new Error('The running terminal did not post its port')
  cleanup(() => { port.close() })
}

function agentSession(f: BridgeFixture, pty: FakePty) {
  const grantToken = pty.spec.env['DM_SESSION_TOKEN']
  if (grantToken === undefined) throw new Error('No grant issued to the test terminal')
  const workspace = openWorkspace({ repoRoot: pty.spec.cwd, homeDir: join(f.root, 'state'), grantToken,
    role: 'reader', transport: 'cli', label: 'Offline caller', autoReconcile: false })
  cleanup(() => { workspace.close() })
  return workspace
}

async function saveTicket(f: BridgeFixture, folder: string) {
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Review local assets' })
  const draft = await f.command<{ draftRevision: number; refMap: Record<string, string> }>(folder, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'asset', sprint: '1', ticket: { title: 'Review staging icons' } }]
  })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  return { epicId, ticketId: draft.refMap['asset']! }
}

function seedClaimedTerminal(userData: string): void {
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'claude', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

function offlineAuth(): void {
  vi.doMock('./agentProbeNode', async original => ({
    ...await original<typeof AgentProbeNode>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'auth status') throw new Error('Unexpected credential probe')
      return { kind: 'exited', exitCode: 0, output: '{"loggedIn":true}' }
    }) satisfies typeof AgentProbeNode.runProcess
  }))
  cleanup(() => { vi.doUnmock('./agentProbeNode') })
}

async function renderReceipt(f: BridgeFixture, chat: ChatRecord, pty: FakePty, message: { id: string; body: string }): Promise<void> {
  pty.emitData('\x1b[?2004hLocal terminal ready')
  // Product waits 1 s after the screen is ready, then sends Enter 500 ms after the paste.
  await vi.waitFor(() => expect(pty.written).toHaveLength(2), { timeout: 2_500 })
  const [paste, enter] = pty.written
  const start = '\x1b[200~'
  const end = '\x1b[201~'
  expect(enter).toBe('\r')
  expect(paste?.startsWith(start) && paste.endsWith(end)).toBe(true)
  const content = paste!.slice(start.length, -end.length).replaceAll('\r', '\n')
  expect(content.startsWith(`[DarkMechanicus board delivery ${message.id}]\n[Board message from the person]`)).toBe(true)
  expect(content.split('\n')[2]).toBe(message.body)
  const stored = (await renderer(f)<ChatRecord[]>('chats:list', chat.folder)).find(candidate => candidate.id === chat.id)
  const sessionId = stored?.sessionId
  if (!chat.folder || !sessionId) throw new Error('Expected a bound terminal session')
  // The fake process persists the bytes it actually received, as a native Claude session would.
  put(f.root, join('offline-claude', 'projects', claudeProjectName(chat.folder), `${sessionId}.jsonl`),
    JSON.stringify({ type: 'user', sessionId, uuid: 'fixture-receipt', message: { role: 'user', content } }) + '\n')
}

it('routes ticket messages to the session that claimed the ticket, not to a chat that merely exists', async () => {
  const host = installPty()
  offlineAuth()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const f = await bridgeFixture({ seed: seedClaimedTerminal })
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(f.root, 'offline-claude'))
  const invoke = renderer(f)
  const folder = await initialize(f, 'terminal-routing')
  const target = await saveTicket(f, folder)
  const chat = createChatStore({ root: join(f.userData, 'agents', 'chats') }).createChat({
    folder, agent: 'claude', role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Asset coordinator'
  })
  const state = (messageIds: string[] = []) => invoke<ConversationStateResult>('chats:conversationState', { folder, target, messageIds })
  expect(await state()).toEqual({ chat: null, deliveries: {} })
  await attach(f, { folder, chatId: chat.id })
  const pty = host.last()
  const agent = agentSession(f, host.last())
  const run = await agent.startRun({ epicId: target.epicId })
  expect(await invoke('chats:boundTerminal', { folder, runId: run.id })).toBe(chat.id)
  expect((await state()).chat).toEqual({ id: chat.id, title: chat.title, via: 'run' })
  const { attempt } = await agent.claimTicket({ runId: run.id, ticketId: target.ticketId, worker: { label: 'Icon worker' } })
  expect(await invoke('chats:boundTerminal', { folder, attemptId: attempt.id })).toBe(chat.id)

  const body = 'Use the 32-pixel staging icon.'
  expect(await f.invoke('chats:sendConversationMessage', { folder, target, body, author: 'Icon worker' })).toMatchObject({
    ok: false, error: { code: 'invalid_input' }
  })
  expect(await f.command(folder, 'listComments', target)).toEqual([])
  const sent = await invoke<SendConversationResult>('chats:sendConversationMessage', { folder, target, body })
  expect(sent).toMatchObject({ chatId: chat.id, state: 'pending', problem: null })
  expect(await f.command<CommentView[]>(folder, 'listComments', target)).toMatchObject([
    { id: sent.messageId, ticketId: target.ticketId, body, author: { role: 'desktop', label: 'Desktop' } }
  ])
  await renderReceipt(f, chat, pty, { id: sent.messageId, body })
  await vi.advanceTimersByTimeAsync(2_000)
  await vi.waitFor(async () => expect((await state([sent.messageId])).deliveries[sent.messageId]?.state).toBe('delivered'))

  const title = 'Staging asset coordinator'
  desktop.send.mockClear()
  await invoke('chats:rename', { folder, chatId: chat.id, title })
  expect(await state([sent.messageId])).toEqual({ chat: { id: chat.id, title, via: 'attempt' }, deliveries: {
    [sent.messageId]: { chatId: chat.id, chatExists: true, state: 'delivered', problem: null }
  } })
  expect(desktop.send).toHaveBeenCalledWith(CHAT_EVENT_CHANNEL, { type: 'chats_changed', folder, chatId: chat.id })
  expect(desktop.closedWindowSend).not.toHaveBeenCalled()
  expect(host.spawns).toHaveLength(1)
})

it('keeps a manual title when the same live control grant finishes naming late, without naming a sibling chat', async () => {
  const host = installPty()
  const f = await bridgeFixture({ seed: seedCustom })
  const invoke = renderer(f)
  const folder = await initialize(f, 'control-title-owner')
  const input = { folder, agent: LOCAL_AGENT, role: 'worker', firstPrompt: 'Inspect the staging icons.' }
  const owned = await invoke<ChatRecord>('chats:create', input)
  const sibling = await invoke<ChatRecord>('chats:create', { ...input, firstPrompt: 'Inspect the preview labels.' })
  const ref = { folder, chatId: owned.id }
  await attach(f, ref)
  const control = createDesktopClient({ env: host.last().spec.env })
  const title = 'Chosen staging title'
  await invoke('chats:rename', { ...ref, title })

  desktop.send.mockClear()
  expect(await control.request({ op: 'name_chat', args: { title: 'Inspect staging assets' } })).toMatchObject({ ok: true, data: { applied: false } })
  const chats = await invoke<ChatRecord[]>('chats:list', folder)
  expect(chats).toContainEqual(expect.objectContaining({ id: owned.id, title, titleStatus: 'manual' }))
  expect(chats).toContainEqual(expect.objectContaining({ id: sibling.id, title: 'Naming chat…', titleStatus: 'pending' }))
  expect(desktop.send).not.toHaveBeenCalledWith(CHAT_EVENT_CHANNEL, expect.objectContaining({ type: 'chats_changed' }))
})

it('resumes the same card conversation after restart and reports unverified native input without claiming delivery', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = installPty()
  const f = await bridgeFixture({ seed: seedCustom })
  const folder = await initialize(f, 'card-conversation')
  const card = await f.command<KanbanCardView>(folder, 'createKanbanCard', { title: 'Arrange local previews' })
  const target = { cardId: card.id }
  const prior = 'Keep the existing preview labels.'
  expect(await renderer(f)<SendConversationResult>('chats:sendConversationMessage', { folder, target, body: prior })).toMatchObject({
    state: 'failed', problem: expect.stringContaining('No default agent')
  })
  expect(await f.invoke('agents:setFolderDefault', { folder, agentId: LOCAL_AGENT })).toBe(LOCAL_AGENT)
  const body = 'Show the wider layout first.'
  host.failNextSpawn(new Error('Local terminal could not open'))
  const sent = await renderer(f)<SendConversationResult>('chats:sendConversationMessage', { folder, target, body })
  expect(sent).toMatchObject({ chatId: expect.any(String), state: 'pending', problem: expect.stringContaining('Local terminal could not open') })
  expect(host.spawns).toHaveLength(0)
  await f.finish()

  const reopened = await bridgeFixture({ home: f.root })
  await vi.advanceTimersByTimeAsync(2_000)
  await vi.waitFor(() => expect(host.spawns).toHaveLength(1))
  const pty = host.last()
  expect(pty.spec.cwd).toBe(folder)
  expect(pty.written).toEqual([])
  pty.emitData('\x1b[?2004hLocal terminal ready')
  await vi.waitFor(() => expect(pty.written.at(-1)).toBe('\r'), { timeout: 2_500 })
  expect(pty.written).toHaveLength(2)
  expect(pty.written[0]).toContain(`[DarkMechanicus board delivery ${sent.messageId}]\r[Board message from the person] on card ${card.key}:\r${body}`)
  expect(pty.written[0]).toContain(`Reply on the record with add_kanban_message ${JSON.stringify(target)}`)
  expect(pty.written[0]).toContain(prior)
  expect(await renderer(reopened)<ConversationStateResult>('chats:conversationState', { folder, target, messageIds: [sent.messageId] })).toMatchObject({
    chat: { id: sent.chatId, title: `Conversation · ${card.key}`, via: 'conversation' },
    deliveries: { [sent.messageId]: { chatId: sent.chatId, chatExists: true, state: 'pending', problem: expect.stringContaining('input attempt is unverified') } }
  })
  expect(await reopened.command(folder, 'listKanbanMessages', target)).toMatchObject([
    { body: prior, authorRole: 'desktop', authorLabel: 'Desktop' },
    { id: sent.messageId, body, authorRole: 'desktop', authorLabel: 'Desktop' }
  ])
  expect(await renderer(reopened)<ChatRecord[]>('chats:list', folder)).toMatchObject([{ id: sent.chatId, conversation: target }])
})

async function provisionMail(f: BridgeFixture, folder: string) {
  const chats = await renderer(f)<ChatRecord[]>('chats:list', folder)
  const sender = chats.find(chat => chat.title === SENDER)
  const recipient = chats.find(chat => chat.title === RECIPIENT)
  if (sender?.endpointId === undefined || recipient?.endpointId === undefined) throw new Error('Expected two project mailboxes')
  return { from: { folder, chatId: sender.id }, to: { folder, chatId: recipient.id }, endpointId: recipient.endpointId }
}

it('wakes the recipient of durable peer mail and keeps renderer visibility separate from agent acknowledgement', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.stubEnv('FAKE_AGENT_SIGNED_OUT', '0')
  vi.stubEnv('FAKE_AGENT_LOG', undefined)
  const host = installPty()
  const f = await bridgeFixture({ seed: seedMail })
  const folder = await initialize(f, MAIL_PROJECT)
  const other = await initialize(f, 'different-mail-project')
  const { from, to, endpointId } = await provisionMail(f, folder)
  const invoke = renderer(f)
  await attach(f, from)
  const sender = agentSession(f, host.last())
  const body = 'Staging icons are ready for local review.'
  const sent = await sender.sendAgentMessage({ to: endpointId, body, clientMessageId: 'offline-review' })
  const seen = { ...to, throughSeq: 1 }
  expect(await f.invoke('chatMail:read', { ...to, folder: other })).toMatchObject({ ok: false, error: { code: 'not_found' } })
  expect(await f.invoke('chatMail:markSeen', seen)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  expect(await invoke<ChatMailState>('chatMail:state', to)).toMatchObject({ humanSeenSeq: 0, pendingCount: 1, unseenCount: 1 })
  expect(await invoke<ChatMailConversation>('chatMail:conversation', to)).toMatchObject({ entries: [{
    id: sent.messageId, direction: 'received', seq: seen.throughSeq, body,
    from: { kind: 'name', label: SENDER }, to: { kind: 'name', label: RECIPIENT }
  }] })
  expect(await f.invoke('chatMail:markSeen', { ...seen, chatId: from.chatId })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  expect(await invoke<ChatMailState>('chatMail:markSeen', seen)).toMatchObject({ humanSeenSeq: seen.throughSeq, pendingCount: 1, unseenCount: 0 })

  expect(host.spawns).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(2_000)
  await vi.waitFor(() => expect(desktop.send).toHaveBeenCalledWith(CHAT_MAIL_EVENT_CHANNEL, expect.objectContaining({
    type: 'mail_state', state: expect.objectContaining({ ...to, pendingCount: 1, unseenCount: 0,
      delivery: { pendingCount: 1, deliveredCount: 0, problem: null } })
  })), { timeout: 2_000 })
  expect(host.spawns).toHaveLength(2)
  const receiver = agentSession(f, host.last())
  expect(await receiver.getAgentIdentity({})).toMatchObject({ endpointId })
  expect(await invoke<ChatMailPage>('chatMail:read', to)).toMatchObject({ messages: [{ id: sent.messageId, body, acknowledgedAt: null }] })
  expect((await receiver.readAgentInbox({ unacknowledgedOnly: true })).messages).toMatchObject([{ id: sent.messageId, body }])
  await receiver.acknowledgeAgentMessages({ messageIds: [sent.messageId] })
  expect((await receiver.readAgentInbox({ unacknowledgedOnly: true })).messages).toEqual([])
  expect(await invoke<ChatMailState>('chatMail:state', to)).toMatchObject({ pendingCount: 0, unseenCount: 0 })
  expect(JSON.stringify(desktop.send.mock.calls.filter(([channel]) => channel === CHAT_MAIL_EVENT_CHANNEL))).not.toContain(body)
  expect(desktop.closedWindowSend).not.toHaveBeenCalled()
})
