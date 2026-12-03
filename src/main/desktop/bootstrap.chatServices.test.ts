import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENT_CHAT_CHANNELS as gui } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CommandResult } from '../../shared/desktop/api'
import type { KanbanCardView } from '../../shared/domain/kanban'
import { createChatStore } from '../agents/chatStore'
import { bridgeFixture, cleanup, data, desktop, desktopLogger, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { installOfflineOmpGui } from './__mocks__/offlineOmpGui'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const CUSTOM_AGENT = 'cu_0123456789abcdefghjkmnpqrs'
const RUN_ID = 'rn_01j0000000000000000000000e'

function renderer(f: BridgeFixture) {
  return <T = null>(channel: string, ...args: unknown[]) => data(f.invoke<CommandResult<T>>(channel, ...args))
}

/** A signed-in OMP whose status probe is answered offline; any other process run (a model catalog) is refused. */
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
  desktop.keepAwake.mockReturnValue(41)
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
  expect(desktopLogger.error).toHaveBeenCalledWith('Agent chat request failed:', expect.objectContaining({ message: 'Unexpected OMP probe' }))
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
