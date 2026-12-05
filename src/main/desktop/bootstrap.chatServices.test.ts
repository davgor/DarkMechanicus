import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { AGENT_CHAT_CHANNELS as gui, type AgentChatSnapshot } from '../../shared/agents/agentChat'
import { BROWSER_CHANNELS } from '../../shared/browser/browserApi'
import { folderStoreId } from '../agentChat/folderStoreId'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import type { ChatRecord } from '../../shared/agents/chat'
import type { BoundThread, ConversationStateResult, SendConversationResult, StartOrchestratorResult } from '../../shared/agents/chatApi'
import { SIGNED_OUT_PAUSE_REASON } from '../../shared/domain/status'
import { openWorkspace } from '../../core/workspace'
import type { CommandResult } from '../../shared/desktop/api'
import type { KanbanCardView } from '../../shared/domain/kanban'
import { createChatStore } from '../agents/chatStore'
import type * as ProcessTreeModule from '../agents/processTree'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { bridgeFixture, cleanup, data, desktop, logged, track, type BridgeFixture, type TestMessagePort } from './__mocks__/desktopBridgeFixture'
import { installOfflineOmpGui, type OfflineOmpHost } from './__mocks__/offlineOmpGui'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const CUSTOM_AGENT = 'cu_0123456789abcdefghjkmnpqrs'
const RUN_ID = 'rn_01j0000000000000000000000e'

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

/** A signed-in OMP whose status probe is answered offline; any other process run (a model catalog) is refused. */
function offlineOmp(signedIn: () => boolean | Promise<boolean> = () => true): OfflineOmpHost {
  vi.doMock('./agentProbeNode', async (original) => ({
    ...await original<typeof AgentProbeNodeModule>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'usage --json') throw new Error('Unexpected OMP probe')
      const reports = await signedIn() ? [{ provider: 'fixture', accounts: 1 }] : []
      return { kind: 'exited', exitCode: 0, output: JSON.stringify({ reports, accountsWithoutUsage: [], disabledCredentials: [] }) }
    }) satisfies typeof AgentProbeNodeModule.runProcess
  }))
  const { host, restore } = installOfflineOmpGui()
  cleanup(() => { vi.doUnmock('./agentProbeNode'); restore() })
  desktop.keepAwake.mockReturnValue(41)
  return host
}

function connectAgents(userData: string): void {
  const db = openAppDatabase(userData)
  try {
    const registry = createAgentRegistry({ db })
    registry.upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' })
    registry.addCustom({ id: CUSTOM_AGENT, displayName: 'Offline custom', executablePath: process.execPath, args: [] })
  } finally { db.close() }
}

async function project(f: BridgeFixture, name: string): Promise<string> {
  const { path } = await track(f, name)
  await f.command(path, 'initializeRepository', { name })
  return path
}

it('reads transfers, bound threads and Skitarii catalogs through the folder workspace, logging an unexpected catalog failure', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectAgents })
  const invoke = renderer(f)
  const folder = await project(f, 'transfer-project')
  const epic = await f.command<{ id: string; title: string }>(folder, 'createEpic', { title: 'Move the backlog' })
  const request = { folder, epicId: epic.id }

  expect(await invoke<string>('chats:transferPrompt', request)).toContain(epic.id)
  expect(await invoke('chats:findTransferChat', request)).toBeNull()
  expect(await f.invoke('chats:startTransferChat', { ...request, agent: 'omp' })).toMatchObject({ ok: false, error: { code: 'unmet_prerequisite' } })
  expect(await invoke('chats:list', folder)).toEqual([])
  expect(await invoke('chats:boundThreads', { folder, runId: RUN_ID })).toEqual([])

  expect(await f.invoke(gui.models, { folder, chatId: 'unknown-chat' })).toMatchObject({ ok: false, error: { code: 'not_found' } })
  const chat = await invoke<ChatRecord>('chats:create', { folder, agent: 'omp', role: 'worker', title: 'Catalog chat' })
  expect(await f.invoke(gui.models, { folder, chatId: chat.id })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Agent chat request failed:', expect.objectContaining({ message: 'Unexpected OMP probe' })])
})

it('plays a Kanban card into a GUI chat, refuses a kick-back before review, and starts a planner over built-in and custom agents', async () => {
  const f = await bridgeFixture({ seed: connectAgents })
  const invoke = renderer(f)
  const folder = await project(f, 'kanban-project')
  const card = await f.command<KanbanCardView>(folder, 'createKanbanCard', { title: 'Arrange previews' })

  // Play runs as the person: the card is played even though the offline GUI start reports its problem in the result.
  expect(await invoke('chats:startKanbanCard', { folder, cardId: card.id, agent: 'omp' })).toMatchObject({ card: { id: card.id } })
  expect(await f.invoke('chats:kickBackKanbanCard', { folder, cardId: card.id, comment: 'Use the wide layout.' })).toMatchObject({
    ok: false, error: { message: expect.stringContaining('only a card in Ready for review') }
  })
  expect(await f.command<KanbanCardView>(folder, 'getKanbanCard', { cardId: card.id })).toMatchObject({ id: card.id })

  const epic = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Plan the release' })
  // Both connected agents are checked: the custom CLI has no sign-in check, and OMP's status is not signed in here.
  expect(await f.invoke('chats:startPlanner', { folder, epicId: epic.id })).toMatchObject({ ok: false, error: { code: 'no_agent' } })
  expect(await invoke<ChatRecord[]>('chats:list', folder)).not.toContainEqual(expect.objectContaining({ epicId: epic.id }))
})

it('leaves a run-bound orchestrator chat out of the Restart now marker when neither the GUI nor a terminal runs it', async () => {
  const f = await bridgeFixture({ version: '0.90.0', seed: userData => {
    connectAgents(userData)
    createChatStore({ root: join(userData, 'agents', 'chats') }).createChat({
      folder: join(dirname(userData), 'restart-project'), agent: 'omp', role: 'orchestrator', model: null, allowSave: false,
      surface: 'gui', title: 'Stopped Magos', runId: RUN_ID
    })
  } })
  const folder = await project(f, 'restart-project')
  expect(await renderer(f)<ChatRecord[]>('chats:list', folder)).toMatchObject([{ runId: RUN_ID, role: 'orchestrator' }])
  const hook = desktop.setBeforeInstall.mock.lastCall?.[0]
  if (hook === undefined) throw new Error('Expected the update install hook')
  hook()
  expect(JSON.parse(readFileSync(join(f.userData, 'agents', 'restart-resume.json'), 'utf8'))).toMatchObject({ fromVersion: '0.90.0', chats: [] })
})

it('answers an internal failure and logs it when a chat or mail request cannot reach its project utility', async () => {
  const f = await bridgeFixture({ seed: connectAgents })
  const { path: folder } = await track(f, 'unreachable-project')
  const failure = new Error('Project utility is unavailable')
  const store = createChatStore({ root: join(f.userData, 'agents', 'chats') })
  const mail = store.createChat({ folder, agent: 'omp', role: 'worker', model: null, allowSave: false, surface: 'terminal', title: 'Mailbox' })
  store.recordEndpoint(mail, 'ep_offline')

  desktop.fork.mockImplementationOnce(() => { throw failure })
  expect(await f.invoke('chats:transferPrompt', { folder, epicId: 'ep_01j0000000000000000000000e' })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Chat request failed:', failure])

  desktop.fork.mockImplementationOnce(() => { throw failure })
  expect(await f.invoke('chatMail:state', { folder, chatId: mail.id })).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(logged.error).toContainEqual(['Chat mail request failed:', failure])

})

it('logs a frame that cannot take the terminal port, and a chat and sign-in terminal whose process tree refuses to stop', async () => {
  const host = new FakePtyHost()
  const refusal = new Error('The process tree refused the kill')
  vi.doMock('../agents/processTree', async (importOriginal) => ({
    ...await importOriginal<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop an unrelated process')
      await Promise.resolve()
      if (!pty.exited) { pty.kill(); pty.exit() }
      throw refusal
    }
  }))
  cleanup(() => { vi.doUnmock('../agents/processTree') })
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(43)
  const f = await bridgeFixture({ seed: connectAgents })
  const folder = await project(f, 'terminal-project')
  const chat = await renderer(f)<ChatRecord>('chats:create', { folder, agent: CUSTOM_AGENT, role: 'worker', title: 'Offline terminal' })

  const gone = new Error('The frame was disposed')
  const closedFrame = { postMessage: () => { throw gone } } as unknown as Electron.WebFrameMain
  expect(await f.invokeFrom({ senderFrame: closedFrame }, 'terminals:attach', { folder, chatId: chat.id })).toMatchObject({ ok: true, data: { state: 'failed' } })
  expect(logged.error).toContainEqual(['Terminal request failed:', gone])
  expect(host.spawns).toHaveLength(1)

  const ports: TestMessagePort[] = []
  const signInFrame = { postMessage: (_channel: string, _grant: unknown, transferred: TestMessagePort[]) => { ports.push(...transferred) } } as unknown as Electron.WebFrameMain
  expect(await f.invokeFrom({ senderFrame: signInFrame }, 'agents:signIn', 'omp')).toMatchObject({ ok: true, data: { state: 'running' } })
  cleanup(() => { for (const port of ports) port.close() })
  expect(host.spawns).toHaveLength(2)
  host.spawns[1]?.exit()
  host.spawns[0]?.exit()
  await vi.waitFor(() => {
    expect(logged.error).toContainEqual(['Sign-in terminal failed:', refusal])
    expect(logged.error).toContainEqual(['Chat terminal failed:', refusal])
  })
})

it('logs the heartbeat of a project utility that stopped, a mailbox it could not record, and an untracked YOLO folder', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const f = await bridgeFixture({ seed: connectAgents })
  const folder = await project(f, 'stopped-owner')
  await expect(f.invoke('dm:yolo', join(f.root, 'untracked'), 'gr_offline', 'inspect')).rejects.toMatchObject({ code: 'unauthorized' })

  f.owners.at(-1)?.kill()
  await vi.advanceTimersByTimeAsync(15_000)
  await vi.waitFor(() => expect(logged.error).toContainEqual(['Workspace error for ' + folder, expect.objectContaining({ details: expect.objectContaining({ ownerStopped: true }) })]))

  desktop.fork.mockImplementationOnce(() => { throw new Error('Project utility is unavailable') })
  const chat = await renderer(f)<ChatRecord>('chats:create', { folder, agent: 'omp', role: 'worker', title: 'Unrecorded mailbox' })
  expect(chat.endpointId).toBeUndefined()
  expect(logged.warn).toContainEqual([expect.stringContaining('Project utility is unavailable')])
})

it('warns that a stopped GUI chat’s YOLO binding keeps its fixed expiry when its project utility stopped before the stop', async () => {
  offlineOmp()
  const f = await bridgeFixture({ seed: connectAgents })
  const invoke = renderer(f)
  const folder = await project(f, 'revoke-project')
  const chat = await invoke<ChatRecord>('chats:create', { folder, agent: 'omp', role: 'worker', title: 'Live worker' })
  const ref = { folder, chatId: chat.id }
  await invoke(gui.start, ref)
  const saved = createChatStore({ root: join(f.userData, 'agents', 'chats') }).getChat({ folder, id: chat.id })
  const grantId = saved?.grantIds?.[0]
  if (grantId === undefined) throw new Error('The live chat holds no grant')

  for (const owner of f.owners) owner.kill()
  await invoke(gui.stop, ref)
  await vi.waitFor(() => expect(logged.warn).toContainEqual([`Could not end YOLO binding for ${grantId}; its fixed expiry still applies.`]))
})

/** A saved one-ticket epic with its orchestrator GUI chat started, and that chat's agent session over its own grant. */
async function liveRun(f: BridgeFixture, host: OfflineOmpHost, name: string) {
  const folder = await project(f, name)
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Ship the icons' })
  const draft = await f.command<{ draftRevision: number; refMap: Record<string, string> }>(folder, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'icons', sprint: '1', ticket: { title: 'Draw the icons' } }]
  })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const started = await renderer(f)<StartOrchestratorResult>('chats:startOrchestrator', { folder, epicId, agent: 'omp' })
  expect(started).toMatchObject({ problem: null, chat: { surface: 'gui', role: 'orchestrator' } })
  const { env } = host.last().spec
  const grantToken = env?.['DM_SESSION_TOKEN']
  if (grantToken === undefined || started.chat === null) throw new Error('No live GUI orchestrator')
  const agent = openWorkspace({ repoRoot: folder, homeDir: join(f.root, 'state'), grantToken, role: 'reader', transport: 'cli', label: 'Offline Magos', autoReconcile: false })
  cleanup(() => { agent.close() })
  const run = await agent.startRun({ epicId })
  expect(run).toMatchObject({ id: started.run.id, state: 'running' })
  return { folder, epicId, ticketId: draft.refMap['icons']!, chat: started.chat, agent, run }
}

it('pauses the run of a live orchestrator GUI chat with signed_out once its agent exits signed out', async () => {
  let signedIn = true
  const host = offlineOmp(() => signedIn)
  const f = await bridgeFixture({ seed: connectAgents })
  const { folder, run } = await liveRun(f, host, 'signed-out-project')

  signedIn = false
  host.last().exit(1)
  await vi.waitFor(async () => expect(await f.command(folder, 'getRun', { runId: run.id })).toMatchObject({ state: 'paused', pauseReason: SIGNED_OUT_PAUSE_REASON }))
})

it('binds a GUI worker thread to its attempt only once the project verifies the claim token it was spawned with', async () => {
  const host = offlineOmp()
  const f = await bridgeFixture({ seed: connectAgents })
  const { folder, ticketId, chat, agent, run } = await liveRun(f, host, 'claim-project')
  const { attempt, packet } = await agent.claimTicket({ runId: run.id, ticketId, worker: { label: 'Icon worker' } })
  if (packet.claimToken === null) throw new Error('No claim token issued')
  const threads = () => renderer(f)<BoundThread[]>('chats:boundThreads', { folder, attemptId: attempt.id })
  const progress = (id: string, token: string) => host.last().send({ type: 'subagent_progress', payload: {
    agent: 'task', task: `Draw the icons. ${token}`, progress: { id, description: 'Acolyte: draw the icons', status: 'running' }
  } })

  progress('thread-forged', `${attempt.id}.forgedSecretAAAAAAAAAA`)
  progress('thread-claimed', packet.claimToken)
  await vi.waitFor(async () => expect(await threads()).toEqual([{ folder, chatId: chat.id, threadId: 'thread-claimed', role: 'worker' }]))
})

it('leaves the run untouched when a signed-out orchestrator’s folder is untracked before its run can be paused', async () => {
  let answer: ((signedIn: boolean) => void) | undefined
  let gated = false
  const host = offlineOmp(() => gated ? new Promise<boolean>(resolve => { answer = resolve }) : true)
  const f = await bridgeFixture({ seed: connectAgents })
  const { folder, run } = await liveRun(f, host, 'untracked-pause-project')

  gated = true
  host.last().exit(1)
  // The exit's sign-in probe is held open while the person untracks the folder.
  await vi.waitFor(() => expect(answer).toBeDefined())
  expect(await f.invoke('dm:untrackFolder', folder)).toEqual([])
  answer?.(false)
  // Untracking revoked the chat's grant; the project's own read-only session still reads the run.
  const reader = openWorkspace({ repoRoot: folder, homeDir: join(f.root, 'state'), role: 'reader', transport: 'cli', label: 'Offline reader', autoReconcile: false })
  cleanup(() => { reader.close() })
  // The probe's answer settles through promise jobs only; one macrotask turn lets the refused pause finish.
  await new Promise(resolve => setImmediate(resolve))
  expect(await reader.getRun({ runId: run.id })).toMatchObject({ state: 'running', pauseReason: null })
})

it('logs a chat deletion left unfinished in the mailbox ledger that cannot finish removing its transcript', async () => {
  const f = await bridgeFixture({ seed: connectAgents })
  const folder = await project(f, 'deleting-project')
  const agents = join(f.userData, 'agents')
  const chats = join(agents, 'chats')
  const chat = createChatStore({ root: chats }).createChat({
    folder, agent: 'omp', role: 'worker', model: null, allowSave: false, surface: 'gui', title: 'Half deleted'
  })
  // An earlier deletion recorded its intent, then stopped; a folder now stands where the chat's transcript file belongs,
  // which a file removal refuses on every platform.
  writeFileSync(join(agents, 'mailboxes.jsonl'), JSON.stringify({ folder, chatId: chat.id, owner: folder, deleted: true }) + '\n')
  const index = readdirSync(chats).map(key => join(chats, key, 'index.jsonl')).find(file => existsSync(file) && readFileSync(file, 'utf8').includes(chat.id))
  if (index === undefined) throw new Error('The chat has no index line')
  mkdirSync(join(dirname(index), chat.id + '.jsonl', 'kept'), { recursive: true })

  expect(await renderer(f)<ChatRecord[]>('chats:list', folder)).toEqual([])
  await vi.waitFor(() => expect(logged.error).toContainEqual(['Finishing a chat deletion failed:', expect.objectContaining({ code: 'ERR_FS_EISDIR' })]))
  expect(createChatStore({ root: chats }).getChat({ folder, id: chat.id })).toMatchObject({ id: chat.id })
})

it('keeps a board message pending, saved on the record, for a conversation chat whose agent is no longer connected', async () => {
  const f = await bridgeFixture({ seed: connectAgents })
  const folder = await project(f, 'removed-agent-project')
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Review the icons' })
  const removed = 'cu_zzzzzzzzzzzzzzzzzzzzzzzzzz'
  const chat = createChatStore({ root: join(f.userData, 'agents', 'chats') }).createChat({
    folder, agent: removed, role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Old conversation',
    conversation: { epicId }, epicId
  })
  const target = { epicId }
  const body = 'Use the 32-pixel icon.'
  const sent = await renderer(f)<SendConversationResult>('chats:sendConversationMessage', { folder, target, body })
  expect(sent).toMatchObject({ chatId: chat.id, state: 'pending', problem: expect.any(String) })
  expect(await f.command(folder, 'listComments', target)).toMatchObject([{ id: sent.messageId, body }])
  expect(await renderer(f)<ConversationStateResult>('chats:conversationState', { folder, target, messageIds: [sent.messageId] })).toMatchObject({
    chat: { id: chat.id, via: 'conversation' }, deliveries: { [sent.messageId]: { chatId: chat.id, state: 'pending', chatExists: true } }
  })
})

it('treats an unreadable browser site list as empty and warns once with its file', async () => {
  const f = await bridgeFixture()
  const folder = await project(f, 'browser-sites-project')
  const sites = join(f.userData, 'browser', 'sites')
  mkdirSync(sites, { recursive: true })
  const file = join(sites, `${folderStoreId(folder)}.json`)
  writeFileSync(file, '{ not a site list')

  expect(await renderer(f)<string[]>(BROWSER_CHANNELS.sites, { folder })).toEqual([])
  expect(logged.warn).toContainEqual([`Browser site list ${file} is unreadable or not a version 1 site list; treating it as empty.`])
  expect(readFileSync(file, 'utf8')).toBe('{ not a site list')
})

/** A connected Claude played offline by the fake CLI shim (`fakeAgentCli.mjs`); never a real CLI or provider. */
function connectFakeClaude(userData: string): void {
  vi.stubEnv('FAKE_AGENT_SIGNED_OUT', '0')
  vi.stubEnv('FAKE_AGENT_LOG', undefined)
  vi.stubEnv('FAKE_ARBITER_VERDICT', undefined)
  const executablePath = fakeAgentShim(join(userData, 'offline-agent'), fileURLToPath(new URL('../agentChat/__fixtures__/fakeAgentCli.mjs', import.meta.url)))
  const db = openAppDatabase(userData)
  try { createAgentRegistry({ db }).upsert({ kind: 'claude', executablePath, version: null, connectedVia: 'found' }) }
  finally { db.close() }
}

it('has the Magos arbiter judge a Claude GUI orchestrator’s tool approval, escalating it to the person', async () => {
  desktop.keepAwake.mockReturnValue(44)
  const f = await bridgeFixture({ seed: connectFakeClaude })
  const folder = await project(f, 'arbiter-project')
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Judge the approvals' })
  const draft = await f.command<{ draftRevision: number }>(folder, 'openDraft', { epicId })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const started = await renderer(f)<StartOrchestratorResult>('chats:startOrchestrator', { folder, epicId, agent: 'claude' })
  expect(started).toMatchObject({ problem: null, chat: { surface: 'gui', role: 'orchestrator' } })
  const ref = { folder, chatId: started.chat!.id }
  await renderer(f)(gui.send, { ...ref, text: 'Run it [approval]' })
  await vi.waitFor(async () => {
    const snapshot = await renderer(f)<AgentChatSnapshot>(gui.snapshot, ref)
    expect(JSON.stringify(snapshot)).toContain('"escalated"')
  }, { timeout: 5_000 })
})

it('pastes a board message left pending by a failed terminal into the chat once it is a live Claude GUI chat', async () => {
  desktop.keepAwake.mockReturnValue(45)
  desktop.startPty.mockRejectedValue(new Error('No terminal host offline'))
  const f = await bridgeFixture({ seed: connectFakeClaude })
  const folder = await project(f, 'board-paste-project')
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Review the icons' })
  const store = createChatStore({ root: join(f.userData, 'agents', 'chats') })
  const chat = store.createChat({
    folder, agent: 'claude', role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Icon conversation',
    conversation: { epicId }, epicId
  })
  const target = { epicId }
  const body = 'Use the 32-pixel icon.'
  const sent = await renderer(f)<SendConversationResult>('chats:sendConversationMessage', { folder, target, body })
  expect(sent).toMatchObject({ chatId: chat.id, state: 'pending' })

  // The chat moves to the GUI surface; the folder's mail monitor reconciles the pending board message into it.
  expect(await f.invokeFrom({ sender: {} as Electron.WebContents }, gui.setSurface, { folder, chatId: chat.id, surface: 'gui' })).toMatchObject({ ok: true, data: { surface: 'gui' } })
  await renderer(f)('chatMail:snapshot', folder)
  const state = () => renderer(f)<ConversationStateResult>('chats:conversationState', { folder, target, messageIds: [sent.messageId] })
  await vi.waitFor(async () => expect((await state()).deliveries[sent.messageId]).toMatchObject({ problem: expect.stringContaining('unverified') }), { timeout: 10_000 })
  const snapshot = await renderer(f)<AgentChatSnapshot>(gui.snapshot, { folder, chatId: chat.id })
  expect(JSON.stringify(snapshot)).toContain(body)
})

it('escalates a Claude GUI Magos edit outside the folder and its registered worktrees to the person', async () => {
  desktop.keepAwake.mockReturnValue(46)
  const f = await bridgeFixture({ seed: connectFakeClaude })
  const folder = await project(f, 'outside-edit-project')
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Judge an outside edit' })
  const draft = await f.command<{ draftRevision: number }>(folder, 'openDraft', { epicId })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const started = await renderer(f)<StartOrchestratorResult>('chats:startOrchestrator', { folder, epicId, agent: 'claude' })
  expect(started).toMatchObject({ problem: null, chat: { surface: 'gui', role: 'orchestrator' } })
  const ref = { folder, chatId: started.chat!.id }
  await renderer(f)(gui.send, { ...ref, text: 'Edit the notes [outside_edit]' })
  await vi.waitFor(async () => {
    const snapshot = await renderer(f)<AgentChatSnapshot>(gui.snapshot, ref)
    expect(JSON.stringify(snapshot)).toContain('This request may reach outside the project folder; decide this yourself.')
  }, { timeout: 5_000 })
})

it('serves the epic chat cleanup over the real chat store, terminals, mailboxes and app database (DM-1187)', async () => {
  const f = await bridgeFixture({ seed: connectAgents })
  const invoke = renderer(f)
  const folder = await project(f, 'cleanup-project')
  const epic = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Tidy chats' })
  const draft = await f.command<{ draftRevision: number }>(folder, 'updatePlanDraft', {
    epicId: epic.id, ops: [{ op: 'add_ticket', ref: 'one', sprint: '1', ticket: { title: 'One ticket' } }]
  })
  await f.command(folder, 'savePlan', { epicId: epic.id, expectedDraftRevision: draft.draftRevision })
  const run = await f.command<{ id: string }>(folder, 'queueRun', { epicId: epic.id })
  const store = createChatStore({ root: join(f.userData, 'agents', 'chats') })
  const planner = store.createChat({ folder, agent: 'omp', role: 'planner', model: null, allowSave: true, surface: 'terminal', title: 'Planner', epicId: epic.id })
  const magos = store.createChat({ folder, agent: 'omp', role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Magos', runId: run.id })
  store.createChat({ folder, agent: 'omp', role: 'orchestrator', model: null, allowSave: true, surface: 'terminal', title: 'Other run', runId: RUN_ID })

  // Not completed yet: nothing to ask about, and the baseline is recorded in the app database.
  expect(await invoke('chats:epicCleanups')).toEqual([])
  // The run's chat belongs to the epic through `getRun`; a run the project does not know never does.
  expect(await invoke('chats:cleanUpEpic', { folder, epicId: epic.id, action: 'archive', chatIds: [planner.id, magos.id] }))
    .toEqual([{ chatId: planner.id, ok: true }, { chatId: magos.id, ok: true }])
  expect((await invoke<ChatRecord[]>('chats:list', folder)).map(chat => chat.title)).toEqual(['Other run'])
  expect(createChatStore({ root: join(f.userData, 'agents', 'chats') }).getChat({ folder, id: planner.id })?.archived).toBe(true)
  const db = openAppDatabase(f.userData)
  try {
    expect(db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'epicChatCleanup.prompted:' + epic.id)).toBeDefined()
    expect(db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'epicChatCleanup.since')).toBeDefined()
  } finally { db.close() }
})
