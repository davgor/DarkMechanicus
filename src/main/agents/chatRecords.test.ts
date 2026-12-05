import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DomainError } from '../../core/errors'
import type { ChatItem, ChatRecord } from '../../shared/agents/chat'
import { AT, builtInAgent, connectedAgents, memoryChatFs, memoryChatStore, REPO, storeItems, type MemoryChatFs } from './__mocks__/chatFixtures'
import { ATTEMPT_A, ORCHESTRATOR_CHAT_ITEMS, RUN_ID } from './__mocks__/orchestratorChat'
import { createActivityBindings } from './activityBindings'
import { createChatRecords, type LocalChatRecords } from './chatRecords'
import type { ChatStore } from './chatStore'
import { hasMailbox, type ChatMailboxes } from './chatMailboxes'
import { removeOmpFolder } from '../terminals/ompSession'
import { removeAntigravityFolder } from '../terminals/terminalFiles'

const BINDINGS_FILE = resolve('/state/agents/activity-bindings.jsonl')

interface Rig {
  fs: MemoryChatFs
  store: ChatStore
  records: LocalChatRecords
}

/** The chat records over `fs`: a second rig over the same `fs` stands for the app started again. */
function rig(fs: MemoryChatFs = memoryChatFs()): Rig {
  const store = memoryChatStore(fs)
  const records = createChatRecords({ store, agentFor: connectedAgents(), activity: createActivityBindings({ file: BINDINGS_FILE, fs }) })
  return { fs, store, records }
}

function newChat(records: LocalChatRecords): ChatRecord {
  return records.createChat({ folder: REPO, agent: 'codex', role: 'orchestrator', title: 'Run the epic' })
}

function call(id: string, status: 'running' | 'completed' = 'running', threadId?: string): ChatItem {
  return { id, at: AT, kind: 'tool_call', name: 'Bash', input: { command: 'npm test' }, status, resultSummary: null, ...(threadId === undefined ? {} : { threadId }) }
}

function thread(id: string): ChatItem {
  return { id, at: AT, kind: 'thread', parentItemId: 'spawn', label: 'Worker DM-12', state: 'running' }
}

function request(requestId: string, threadId?: string): ChatItem {
  const base = { id: `item_${requestId}`, at: AT, kind: 'approval_request', requestId, category: 'command', tool: 'Bash', summary: 'Use Bash' } as const
  return threadId === undefined ? base : { ...base, threadId }
}

function everythingStored(fs: MemoryChatFs): string {
  return [...fs.files.entries()].map(([path, text]) => `${path}\n${text}`).join('\n--\n')
}

/** A chat an app from before terminals stored, which quit with a call, a worker thread and a request unfinished. */
function leftBehind(): { before: Rig; chat: ChatRecord } {
  const before = rig()
  const chat = newChat(before.records)
  storeItems(before.fs, chat, [call('c1'), thread('th1'), call('c2', 'running', 'th1'), request('q1', 'th1'), call('c3', 'completed')])
  return { before, chat }
}

describe('chat records: central surface defaults', () => {
  it.each([
    ['claude', 'gui'], ['omp', 'gui'], ['codex', 'gui'], ['cursor', 'terminal'],
    ['autonomous', 'terminal']
  ] as const)('defaults %s by its connected kind, independent of signed-in Claude', (kind, surface) => {
    const store = memoryChatStore()
    const chosen = builtInAgent(kind, { id: 'cu_00000000000000000000000001' })
    const signedInClaude = { ...builtInAgent('claude'), auth: { state: 'signed_in', reason: 'Signed in.' } }
    const records = createChatRecords({ store, agentFor: connectedAgents([chosen, signedInClaude]) })
    for (const context of [{}, { runId: RUN_ID }, { transferEpicId: 'ep_transfer' },
      { cardId: 'kc_card' }, { epicId: 'ep_planner' }]) {
      const chat = records.createChat({ folder: REPO, agent: chosen.id, role: 'planner', ...context })
      expect(chat.surface).toBe(surface)
      expect(store.getChat(chat)?.surface).toBe(surface)
    }
    expect(records.createChat({ folder: null, agent: chosen.id, role: 'worker' }).surface).toBe(surface)
  })

  it('keeps disconnected and custom kinds terminal rather than guessing from their id', () => {
    const agent = { ...builtInAgent('claude'), kind: 'custom' as const }
    const records = createChatRecords({ store: memoryChatStore(), agentFor: connectedAgents([agent]) })
    expect(records.createChat({ folder: REPO, agent: agent.id, role: 'worker' }).surface).toBe('terminal')
    expect(records.createChat({ folder: REPO, agent: 'omp', role: 'worker' }).surface).toBe('terminal')
  })

  it.each(['claude', 'omp', 'codex'] as const)('keeps a %s Forge setup chat terminal so it stays on the guarded setup path', kind => {
    const store = memoryChatStore(), records = createChatRecords({ store, agentFor: connectedAgents([builtInAgent(kind)]) })
    const forgeSetup = { intentId: '6f1c1d2e-8a4b-4c3d-9e5f-0a1b2c3d4e5f', mode: 'onboarding', stepId: '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d' } as const
    const chat = records.createChat({ folder: REPO, agent: kind, role: 'worker', forgeSetup })
    expect([chat.surface, store.getChat(chat)?.surface, store.getChat(chat)?.forgeSetup]).toEqual(['terminal', 'terminal', forgeSetup])
  })
})

describe('chat records: creating, listing and renaming', () => {

  it('creates a chat with the defaults (allow save, the CLI model) and lists it', () => {
    const { records } = rig()

    const chat = records.createChat({ folder: REPO, agent: 'claude', role: 'planner' })

    expect(chat).toMatchObject({ folder: REPO, agent: 'claude', role: 'planner', model: null, allowSave: true, title: 'New chat' })
    expect(chat).not.toHaveProperty('runId')
    expect(chat).not.toHaveProperty('transferEpicId')
    expect(records.listChats(REPO)).toEqual([chat])
  })

  it('keeps the run an orchestrator chat was created for, its model and title, and binds nothing', () => {
    const state = rig()

    const chat = state.records.createChat({ folder: REPO, agent: 'claude', role: 'orchestrator', model: 'opus', allowSave: false, title: 'Orchestrator', runId: RUN_ID })

    expect(chat).toMatchObject({ runId: RUN_ID, model: 'opus', allowSave: false, title: 'Orchestrator' })
    expect(state.fs.files.has(BINDINGS_FILE)).toBe(false)
  })

  it('keeps the epic a transfer chat was created for across a restart, with no run', () => {
    const before = rig()

    const chat = before.records.createChat({ folder: REPO, agent: 'claude', role: 'orchestrator', allowSave: false, title: 'Linear transfer', transferEpicId: 'ep_1' })

    expect(chat).toMatchObject({ transferEpicId: 'ep_1', role: 'orchestrator', allowSave: false })
    expect(chat).not.toHaveProperty('runId')
    expect(rig(before.fs).records.listChats(REPO)).toEqual([chat])
  })

  it('keeps the Kanban card a chat was created for across a restart, and records none otherwise', () => {
    const before = rig()

    const chat = before.records.createChat({ folder: REPO, agent: 'claude', role: 'worker', title: 'Card', cardId: 'kc_1' })
    const plain = before.records.createChat({ folder: REPO, agent: 'claude', role: 'worker', title: 'No card' })

    expect(chat).toMatchObject({ cardId: 'kc_1' })
    expect(plain).not.toHaveProperty('cardId')
    expect(rig(before.fs).records.listChats(REPO).find((listed) => listed.id === chat.id)).toMatchObject({ cardId: 'kc_1' })
  })

  it('renames only the title, and refuses an unknown chat', () => {
    const { records } = rig()
    const chat = newChat(records)

    const renamed = records.renameChat(chat, 'Fix the build')

    expect(renamed).toMatchObject({ id: chat.id, title: 'Fix the build', role: chat.role, model: chat.model, agent: chat.agent })
    expect(records.listChats(REPO).map((listed) => listed.title)).toEqual(['Fix the build'])
    expect(() => records.renameChat({ folder: REPO, id: 'chat_nope' }, 'x')).toThrowError(expect.objectContaining({ code: 'not_found' }) as Error)
  })

})

describe('chat records: first popup prompt', () => {
  it('persists the full first prompt and pending inference without changing explicit or system titles', () => {
    const before = rig()
    const firstPrompt = '  Could you investigate why signing in keeps failing after the session expires and fix the refresh flow?\nKeep approvals.  '
    const chat = before.records.createChat({ folder: REPO, agent: 'codex', role: 'orchestrator', firstPrompt })
    expect(chat).toMatchObject({ firstPrompt, title: 'Naming chat…', titleStatus: 'pending' })
    expect(rig(before.fs).store.getChat(chat)).toMatchObject({ firstPrompt, titleStatus: 'pending' })
    const explicit = before.records.createChat({ folder: REPO, agent: 'codex', role: 'orchestrator', firstPrompt, title: 'My deliberate name' })
    expect(explicit).toMatchObject({ firstPrompt, title: 'My deliberate name' })
    expect(explicit.titleStatus).not.toBe('pending')
    const renamed = before.records.renameChat(chat, 'My deliberate name')
    expect(renamed).toMatchObject({ firstPrompt, title: 'My deliberate name', titleStatus: 'manual' })
  })
})

describe('chat records: deleting a chat', () => {
  it('removes the chat, its transcript and its old bindings, and leaves its sibling alone', async () => {
    const fs = memoryChatFs()
    const before = rig(fs)
    const doomed = newChat(before.records)
    const kept = newChat(before.records)
    storeItems(fs, doomed, [call('c1')])
    const binding = { chatId: doomed.id, threadId: null, folder: REPO, role: 'orchestrator', kind: 'attempt', attemptId: ATTEMPT_A }
    fs.files.set(BINDINGS_FILE, `${JSON.stringify(binding)}\n`)
    const { records, store } = rig(fs)

    await records.deleteChat(doomed)

    expect(records.listChats(REPO).map((listed) => listed.id)).toEqual([kept.id])
    expect([store.getChat(doomed), store.readTranscript(doomed)]).toEqual([null, null])
    expect(createActivityBindings({ file: BINDINGS_FILE, fs }).byAttempt(ATTEMPT_A)).toEqual([])
    expect(() => records.readChat(doomed)).toThrowError(expect.objectContaining({ code: 'not_found' }) as Error)
  })

  it('hands an OMP chat its id for removing its folder, and no other chat', async () => {
    const fs = memoryChatFs()
    const store = memoryChatStore(fs)
    const removed: string[] = []
    const records = createChatRecords({ store, agentFor: connectedAgents(), removeOmpFolder: async (id) => void removed.push(id) })
    const omp = records.createChat({ folder: REPO, agent: 'omp', role: 'planner' })
    const codex = records.createChat({ folder: REPO, agent: 'codex', role: 'planner' })

    await records.deleteChat(omp)
    await records.deleteChat(codex)

    expect(removed).toEqual([omp.id])
  })

  it('deletes a chat\'s summoned children with it, and only its own', async () => {
    const fs = memoryChatFs()
    const { records, store } = rig(fs)
    const parent = newChat(records), other = newChat(records)
    const child = store.createChat({ folder: REPO, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', parentChatId: parent.id })
    const stranger = store.createChat({ folder: REPO, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', parentChatId: other.id })
    storeItems(fs, child, [call('c1')])

    await records.deleteChat(parent)

    expect([store.getChat(parent), store.getChat(child), store.readTranscript(child)]).toEqual([null, null, null])
    expect(store.listChats(REPO).map((listed) => listed.id).sort()).toEqual([other.id, stranger.id].sort())
  })

  it('refuses an unknown chat', async () => {
    const { records } = rig()

    await expect(records.deleteChat({ folder: REPO, id: 'chat_nope' })).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('chat records: deleting a chat that ran on more than one host', () => {
  it('removes the own folder of every host a chat ran on: its agent\'s and each host its hostSessions keeps', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'dm chat records '))
    try {
      const store = memoryChatStore(memoryChatFs())
      const records = createChatRecords({ store, agentFor: connectedAgents([builtInAgent('omp'), builtInAgent('antigravity'), builtInAgent('codex')]),
        removeOmpFolder: id => removeOmpFolder(userData, id), removeAntigravityFolder: id => removeAntigravityFolder(userData, id) })
      const folders = (id: string) => [join(userData, 'agents', 'omp', id), join(userData, 'agents', 'antigravity', id)]
      const chats = [
        records.createChat({ folder: REPO, agent: 'omp', role: 'worker' }),
        records.createChat({ folder: REPO, agent: 'antigravity', role: 'worker' }),
        records.createChat({ folder: REPO, agent: 'omp', role: 'worker' }),
        records.createChat({ folder: REPO, agent: 'codex', role: 'worker' })
      ]
      // The first chat moved from Antigravity to Skitarii and keeps its Antigravity session; the others never moved.
      const moved = store.updateChat(chats[0], { hostSessions: { antigravity: { sessionId: 'session-0001' } } })
      for (const chat of chats) for (const folder of folders(chat.id)) mkdirSync(join(folder, 'dm-client'), { recursive: true })

      for (const chat of [moved, ...chats.slice(1)]) await records.deleteChat(chat)

      expect(chats.map(chat => folders(chat.id).map(existsSync))).toEqual([[false, false], [false, false], [false, true], [true, true]])
    } finally {
      rmSync(userData, { recursive: true, force: true })
    }
  })
})

/** Mailboxes that write down each call and play a deletion that storage refuses, or a mailbox already deleting. */
function recordingMailboxes(steps: string[], options: { refuseDelete?: () => boolean; deleting?: Set<string> } = {}): ChatMailboxes {
  const split = (chats: readonly ChatRecord[]): { chats: ChatRecord[]; deleting: ChatRecord[] } => ({
    chats: chats.filter((chat) => options.deleting?.has(chat.id) !== true),
    deleting: chats.filter((chat) => options.deleting?.has(chat.id) === true)
  })
  return {
    routes: () => [],
    recordRoute: () => {},
    suspendChat: () => {},
    reconcile: (_folder, chats) => {
      steps.push(`reconcile ${chats.map((chat) => chat.id).join()}`)
      return split(chats)
    },
    recover: (_folder, chats) => split(chats),
    rename: (chat) => void steps.push(`rename ${chat.id} ${chat.title}`),
    delete: (chat) => {
      if (options.refuseDelete?.() === true) throw new DomainError('internal', 'database is locked')
      steps.push(`mailbox ${chat.id}`)
    },
    suspendFolder: () => {}
  }
}

describe('chat records: mailboxes', () => {
  it('gives a new Codex GUI chat no Skitarii mailbox, which only OMP chats have', () => {
    const records = createChatRecords({ store: memoryChatStore(), agentFor: connectedAgents([builtInAgent('codex'), builtInAgent('omp')]) })
    const codex = records.createChat({ folder: REPO, agent: 'codex', role: 'orchestrator' })
    const omp = records.createChat({ folder: REPO, agent: 'omp', role: 'orchestrator' })
    expect([codex.surface, hasMailbox(codex), hasMailbox(codex, 'codex')]).toEqual(['gui', false, false])
    expect([omp.surface, hasMailbox(omp, 'omp')]).toEqual(['gui', true])
  })

  it('deletes the mailbox first, then the bindings, OMP’s folder and the record', async () => {
    const steps: string[] = []
    const fs = memoryChatFs()
    const store = memoryChatStore(fs)
    const activity = { forgetChat: (chat: ChatRecord) => void steps.push(`forget ${chat.id}`) }
    const records = createChatRecords({ store, agentFor: connectedAgents(), activity, mailboxes: recordingMailboxes(steps), removeOmpFolder: async (id) => void steps.push(`omp ${id}`) })
    const chat = await records.createChat({ folder: REPO, agent: 'omp', role: 'worker', title: 'Skitarius' })
    steps.length = 0

    await records.deleteChat(chat)

    expect(steps).toEqual([`mailbox ${chat.id}`, `forget ${chat.id}`, `omp ${chat.id}`])
    expect(store.getChat(chat)).toBeNull()
  })

  it('keeps the chat, listed and deletable again, when storage cannot record its mailbox deletion', async () => {
    let refusing = true
    const steps: string[] = []
    const store = memoryChatStore(memoryChatFs())
    const records = createChatRecords({ store, agentFor: connectedAgents(), mailboxes: recordingMailboxes(steps, { refuseDelete: () => refusing }) })
    const chat = await records.createChat({ folder: REPO, agent: 'omp', role: 'worker', title: 'Stays' })

    await expect(records.deleteChat(chat)).rejects.toThrow('database is locked')
    expect((await records.listChats(REPO)).map((listed) => listed.id)).toEqual([chat.id])

    refusing = false
    await records.deleteChat(chat)
    expect(await records.listChats(REPO)).toEqual([])
  })

  it('renames the mailbox with the chat, and leaves out and finishes a chat whose mailbox is already deleting', async () => {
    const steps: string[] = []
    const deleting = new Set<string>()
    const store = memoryChatStore(memoryChatFs())
    const records = createChatRecords({ store, agentFor: connectedAgents(), mailboxes: recordingMailboxes(steps, { deleting }) })
    const kept = await records.createChat({ folder: REPO, agent: 'omp', role: 'worker', title: 'Kept' })
    const halfDeleted = await records.createChat({ folder: REPO, agent: 'omp', role: 'worker', title: 'Half deleted' })
    await records.renameChat(kept, 'Kept, renamed')
    deleting.add(halfDeleted.id)

    expect((await records.listChats(REPO)).map((chat) => chat.id)).toEqual([kept.id])
    await records.recoverFolder(REPO)

    expect(steps).toContain(`rename ${kept.id} Kept, renamed`)
    expect(steps.filter((step) => step === `mailbox ${halfDeleted.id}`)).toEqual([`mailbox ${halfDeleted.id}`])
    expect(store.getChat(halfDeleted)).toBeNull()
    expect(store.getChat(kept)?.title).toBe('Kept, renamed')
  })

})

it('keeps Forge and recovery metadata and retries failed hold retirement before deleting an archived identity', async () => {
  const fs = memoryChatFs()
  const store = memoryChatStore(fs)
  const chat = store.createChat({ folder: REPO, agent: 'omp', model: null, role: 'orchestrator', allowSave: false, repairIncidentId: 'repair_forge' })
  store.updateChat(chat, { archived: true, forgeResolver: '/forge' })
  const restarted = memoryChatStore(fs)
  expect(restarted.getChat(chat)).toMatchObject({ archived: true, forgeResolver: '/forge', repairIncidentId: 'repair_forge' })
  const steps: string[] = []
  let available = false
  const records = createChatRecords({ store: restarted, agentFor: connectedAgents(),
    mailboxes: recordingMailboxes(steps),
    beforeDelete: ref => {
      expect(restarted.getChat(ref)).not.toBeNull()
      if (!available) throw new Error('Hold database unavailable')
      steps.push('retired')
    },
    removeOmpFolder: async () => { steps.push('removed runtime') }
  })
  expect(await records.listChats(REPO)).toEqual([])
  await expect(records.deleteChat(chat)).rejects.toThrow('Hold database unavailable')
  expect(steps).not.toContain('removed runtime')
  available = true
  await records.deleteChat(chat)
  expect(steps.slice(-2)).toEqual(['retired', 'removed runtime'])
  expect(restarted.getChat(chat)).toBeNull()
})

describe('chat records: reading an old transcript', () => {
  it('writes nothing and binds nothing, even for a transcript of an orchestrator that acted on runs and attempts', () => {
    const before = rig()
    const chat = before.records.createChat({ folder: REPO, agent: 'claude', role: 'orchestrator', runId: RUN_ID })
    storeItems(before.fs, chat, ORCHESTRATOR_CHAT_ITEMS)
    const after = rig(before.fs)
    const stored = everythingStored(after.fs)

    const read = after.records.readChat(chat)

    expect(read.items.length).toBeGreaterThan(10)
    expect(everythingStored(after.fs)).toBe(stored)
    expect(after.fs.files.has(BINDINGS_FILE)).toBe(false)
  })

  it('shows what no agent can finish as ended (calls cancelled, threads failed, the request cancelled) without storing it', () => {
    const { before, chat } = leftBehind()
    const after = rig(before.fs)

    const read = after.records.readChat(chat)

    const byId = new Map(read.items.map((item) => [item.id, item]))
    expect(byId.get('c1')).toMatchObject({ status: 'cancelled' })
    expect(byId.get('c2')).toMatchObject({ status: 'cancelled', threadId: 'th1' })
    expect(byId.get('c3')).toMatchObject({ status: 'completed' })
    expect(byId.get('th1')).toMatchObject({ state: 'failed' })
    expect(read.items.map((item) => item.id)).toEqual(['c1', 'th1', 'c2', 'item_q1', 'item_q1:cancelled', 'c3'])
    expect(byId.get('item_q1:cancelled')).toEqual({ id: 'item_q1:cancelled', at: AT, kind: 'approval_decision', requestId: 'q1', decision: 'cancelled' })
    const storedItems = after.store.readTranscript(chat)?.items ?? []
    expect(storedItems.map((item) => item.kind)).toEqual(['tool_call', 'thread', 'tool_call', 'approval_request', 'tool_call'])
    expect(storedItems.find((item) => item.id === 'c1')).toMatchObject({ status: 'running' })
    expect(read.chat.id).toBe(chat.id)
  })

  it('leaves a request that was already decided as it is', () => {
    const state = rig()
    const chat = newChat(state.records)
    storeItems(state.fs, chat, [request('q1'), { id: 'd1', at: AT, kind: 'approval_decision', requestId: 'q1', decision: 'allow_once' }])

    expect(state.records.readChat(chat).items.map((item) => item.id)).toEqual(['item_q1', 'd1'])
  })

  it('reads a chat with no transcript as empty, and a chat that is gone as not found', () => {
    const state = rig()
    const chat = newChat(state.records)

    expect(state.records.readChat(chat)).toEqual({ chat, items: [] })
    expect(() => state.records.readChat({ folder: REPO, id: 'chat_gone' })).toThrowError(expect.objectContaining({ code: 'not_found' }) as Error)
  })
})

describe('chat records: reading a live transcript', () => {
  it('preserves running calls, threads and pending approvals without changing storage', () => {
    const state = rig()
    const chat = newChat(state.records)
    const items = [call('c1'), thread('th1'), call('c2', 'running', 'th1'), request('q1', 'th1'), call('c3', 'completed')]
    state.store.appendItems(chat, items)
    const stored = everythingStored(state.fs)

    expect(state.records.readChat(chat, { live: true })).toEqual({ chat, items })
    const settled = state.records.readChat(chat)
    expect(settled.items.find(item => item.id === 'c1')).toMatchObject({ status: 'cancelled' })
    expect(settled.items.find(item => item.id === 'th1')).toMatchObject({ state: 'failed' })
    expect(settled.items.find(item => item.id === 'item_q1:cancelled')).toMatchObject({ decision: 'cancelled' })
    expect(state.records.readChat(chat, { live: false })).toEqual(settled)
    expect(state.records.readChat(chat, { live: true })).toEqual({ chat, items })
    expect(everythingStored(state.fs)).toBe(stored)
  })

  it('keeps live empty and missing-chat semantics', () => {
    const state = rig()
    const chat = newChat(state.records)
    expect(state.records.readChat(chat, { live: true })).toEqual({ chat, items: [] })
    expect(() => state.records.readChat({ ...chat, id: 'chat_gone' }, { live: true }))
      .toThrowError(expect.objectContaining({ code: 'not_found' }) as Error)
  })
})

describe('chat records: agent names', () => {
  it("names a connected agent by its row, a built-in kind that is not connected by the kind, and anything else generically", () => {
    const records = createChatRecords({ store: memoryChatStore(), agentFor: connectedAgents([builtInAgent('claude', { displayName: 'My Claude' })]) })

    expect([records.agentName('claude'), records.agentName('codex'), records.agentName('cu_01k8zq3v7c2m5n9p4r6t8w0xyb')]).toEqual([
      'My Claude',
      'Codex',
      'This agent'
    ])
  })
})
