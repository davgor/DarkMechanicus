import { testWorkspace } from '../desktop/__mocks__/projectWorkspaceFixture'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHarness, type Harness } from '../../test/workspaceHarness'
import { DomainError } from '../../core/errors'
import type { AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { NamingOperationContext } from '../naming/controlPipe'
import { RECOVERY_DATA_NOTE } from '../../../resources/skitarii/extension/contextDelivery'
import { createChatStore, type ChatStore } from './chatStore'
import { createConversationDeliveries } from './conversationDeliveries'
import { createAgentContextDelivery } from './agentContextDelivery'
import { createDesktopToolingRecovery, type DesktopToolingRecovery } from './toolingRecoveryDesktop'
import { builtInAgent } from './__mocks__/chatFixtures'
import { withForgeTransfer } from '../../core/repo/forgeBinding'

const harnesses: Harness[] = []
afterEach(() => { for (const h of harnesses.splice(0)) h.cleanup() })
const diagnostic = { command: 'get_ticket', code: 'internal_error', message: 'Non-sensitive fixture failure', reproduction: 'Read fixture ticket', expected: 'Return fixture packet' }
function context(chat: ChatRecord, generation = 'fixture-start'): NamingOperationContext {
  return { binding: { grantId: 'gr_fixture', folder: chat.folder, chatId: chat.id, generation, ...(chat.cardId === undefined ? {} : { cardId: chat.cardId }), signal: new AbortController().signal, assertCurrent() {}, assertRecovery() {} }, signal: new AbortController().signal, deadline: Infinity, remainingMs: () => 1000, assertActive() {}, publish: action => action() }
}

const GUI_SNAPSHOT: AgentChatSnapshot = { items: [], status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] }

/** An OMP host's session entry for `chat`, as the host persists a user or agent-attributed message. */
function ompTranscript(userData: string) {
  let entry = 0
  return (chat: ChatRecord, content: string, attribution: 'user' | 'agent'): void => {
    const sessions = join(userData, 'agents', 'omp', chat.id, 'sessions'); mkdirSync(sessions, { recursive: true })
    appendFileSync(join(sessions, '2026-11-21T00-00-00-000Z_01234567-89ab-4cde-8123-456789abcdef.jsonl'), JSON.stringify({ type: 'message', id: `fixture-entry-${++entry}`, message: { role: 'user', attribution, content } }) + '\n')
  }
}

/**
 * The terminal start and the one GUI manager over one launch, which takes the chat's kickoff as its first input. Like
 * the real manager (`chatFor`), `isLive` refuses `not_found` for a chat the store no longer has.
 */
function launchers(start: (chat: ChatRecord, kickoff: string | undefined) => Promise<void>, live: Set<string>, store: Pick<ChatStore, 'getChat' | 'updateChat'>) {
  return {
    terminalStart: async (chat: ChatRecord, options: { kickoff: string }) => { await start(chat, options.kickoff); return { state: 'running' as const, pid: 123 } },
    agentChats: {
      start: vi.fn(async (chat: ChatRecord, options: { firstMessage?: string } = {}) => { await start(chat, options.firstMessage); return GUI_SNAPSHOT }),
      send: vi.fn(async (_chat: ChatRecord, _input: { text: string }) => {}),
      setSurface: vi.fn(async (chat: ChatRecord, _surface: 'gui' | 'terminal') => { store.updateChat(chat, { surface: 'gui' }); return GUI_SNAPSHOT }),
      isLive: (ref: { folder: string | null; id: string }) => {
        if (store.getChat(ref) === null) throw new DomainError('not_found', 'No such chat.')
        return live.has(ref.id)
      }
    }
  }
}

async function recoveryFixture(projectless: boolean, kind: 'omp' | 'claude' | 'codex' | 'cursor' | 'antigravity' = 'omp') {
  const source = createHarness(); const customer = createHarness(); harnesses.push(source, customer)
  const sourceWs = source.open('desktop'); const customerWs = customer.open('desktop')
  await sourceWs.initializeRepository({ name: 'Dark Mechanicus source fixture' }); await customerWs.initializeRepository({ name: 'Customer fixture' })
  const userData = join(source.root, 'userData')
  const store = createChatStore({ root: join(userData, 'agents', 'chats') })
  const caller = store.createChat({ folder: projectless ? null : customer.root, agent: kind === 'antigravity' ? 'antigravity' : 'omp', model: null, role: 'orchestrator', allowSave: false, title: 'Unfinished original work' })
  const ledger = createConversationDeliveries({ userData, onChanged() {} })
  const agentKind = (id: string) => id === 'claude' || id === 'codex' || id === 'antigravity' ? id : kind
  // Claude Code's and Antigravity's session files live under this fixture's own folders, never the person's.
  const home = join(userData, 'home')
  const claudeEnv = { CLAUDE_CONFIG_DIR: join(userData, 'claude-config'), USERPROFILE: home, HOME: home }
  const delivery = createAgentContextDelivery({ userData, deliveries: ledger, agentKind: chat => agentKind(chat.agent), env: claudeEnv })
  const live = new Set([caller.id])
  const persist = ompTranscript(userData)
  let desktop: DesktopToolingRecovery
  /** One launch on either surface, with the chat's kickoff as its first input. */
  const start = vi.fn(async (chat: ChatRecord, kickoff: string | undefined) => {
    await desktop.assertLaunch(chat)
    if (kickoff !== undefined) { persist(chat, kickoff, 'user'); store.updateChat(chat, { firstPromptDelivery: 'submitted', kickoffSent: true }) }
    live.add(chat.id)
  })
  const { terminalStart, agentChats } = launchers(start, live, store)
  const sourceCheckout = { requireAvailable: vi.fn(() => ({ path: source.root, target: { kind: 'darkmechanicus_source' as const, projectId: sourceWs.ctx().projectId, projectName: 'Source fixture' } })) }
  const resolveFolder = vi.fn((folder: string) => folder === source.root || folder === customer.root ? folder : null)
  const [paste, pasteIfRunning, onNoticeError] = [vi.fn(), vi.fn(), vi.fn()]
  const onRepairsChanged = vi.fn<(folder: string | null) => void>()
  const workspace = vi.fn((folder: string) => testWorkspace(folder === source.root ? sourceWs : customerWs))
  const resume = vi.fn(async (chat: ChatRecord) => {
    await desktop.assertLaunch(chat)
    const received = await desktop.dispatch({ op: 'recovery_context', args: { chatId: chat.id, generation: 'fixture-start' } }, context(chat)) as { messages: { id: string; text: string }[] }
    if (received.messages.length > 0) persist(chat, `${RECOVERY_DATA_NOTE}\n${JSON.stringify(received)}`, 'agent')
    return null
  })
  const restart = (): DesktopToolingRecovery => {
    desktop = createDesktopToolingRecovery({ userData, version: () => '1.0.0',
      source: sourceCheckout,
      store, agents: { get: id => builtInAgent(agentKind(id)) },
      workspace,
      resolveFolder,
      context: delivery, deliveries: ledger,
      terminals: { start: terminalStart, isRunning: id => live.has(id), paste, pasteIfRunning,
        activeChats: () => [null, source.root, customer.root].flatMap(folder => store.listChats(folder)).filter(chat => live.has(chat.id)) },
      agentChats, resume, onNoticeError, onRepairsChanged
    })
    return desktop
  }
  const initialDesktop = restart()
  return { source, sourceWs, customer, customerWs, store, caller, start, agentChats, claudeEnv, desktop: initialDesktop, ledger, delivery, persist, resume, paste, pasteIfRunning, resolveFolder, sourceCheckout, restart, live, onNoticeError, onRepairsChanged, workspace }
}

describe('connected desktop recovery with durable workspaces and host receipts', () => {
  it.each([false, true])('delivers bug once and bidirectional peer context while blocked (projectless=%s), without mailbox/grant transfer', async projectless => {
    const { source, sourceWs, customerWs, store, caller, start, desktop } = await recoveryFixture(projectless)
    let originalGrantRevoked = false
    const originalContext = context(caller)
    originalContext.binding.assertCurrent = () => { if (originalGrantRevoked) throw new Error('Old caller generation is revoked') }
    const result = await desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'fixture', diagnostic } }, originalContext) as { incidentId: string; repairChatId: string; cardId: string; connection: string }
    expect(result.connection).toBe('connected')
    const repair = store.getChat({ folder: source.root, id: result.repairChatId })!
    expect(repair).toMatchObject({ role: 'orchestrator', allowSave: false, cardId: result.cardId })
    expect((await sourceWs.getKanbanCard({ cardId: result.cardId })).playPending).toBe(true)
    expect((await customerWs.listKanbanCards({})).lanes.backlog).toHaveLength(0)
    expect(store.getChat(caller)?.endpointId).toBeUndefined()
    const sent = async (chat: ChatRecord, messageId: string, text: string) => desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: result.incidentId, messageId, text } }, context(chat))
    expect(await sent(repair, 'question', 'Which ticket failed?')).toMatchObject({ waitingForRepair: true, messageDelivery: 'delivered' })
    expect(await sent(caller, 'answer', 'The non-sensitive fixture.')).toMatchObject({ waitingForRepair: true, messageDelivery: 'delivered' })
    originalGrantRevoked = true
    await desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'fixture', diagnostic } }, context(caller, 'fixture-restarted'))
    expect(start).toHaveBeenCalledTimes(1)
    expect(await sent(caller, 'after-restart', 'Still connected after authenticated replay.')).toMatchObject({ messageDelivery: 'delivered' })
    expect(() => desktop.dispatch({ op: 'recovery_context', args: { chatId: repair.id, generation: 'fixture-start' } }, context(caller))).toThrow('authority is not usable')
  })

  it('isolates corrupt optional recovery state instead of preventing desktop construction or creating duplicates', async () => {
    const h = createHarness(); harnesses.push(h)
    const folder = join(h.root, 'agents'); mkdirSync(folder)
    writeFileSync(join(folder, 'tooling-recovery.json'), 'corrupt fixture')
    const desktop = createDesktopToolingRecovery({ userData: h.root } as never)
    expect(() => desktop.dispatch({ op: 'recover_tooling', args: { action: 'status', incidentId: 'fixture' } }, {} as NamingOperationContext)).toThrow('not available')
  })
})

it('advises only active peers once and exposes no project diagnostic or incident permissions', async () => {
  const f = await recoveryFixture(false)
  const peer = f.store.createChat({ folder: f.source.root, agent: 'omp', model: null, role: 'worker', allowSave: false })
  const idle = f.store.createChat({ folder: null, agent: 'omp', model: null, role: 'worker', allowSave: false })
  f.live.add(peer.id)
  const escalation = { op: 'recover_tooling' as const, args: { action: 'escalate' as const, incidentId: 'notice', diagnostic } }
  const result = await f.desktop.dispatch(escalation, context(f.caller)) as { incidentId: string }
  const read = (chat: ChatRecord) => f.desktop.dispatch({ op: 'recovery_context', args: { chatId: chat.id, generation: 'fixture-start' } }, context(chat)) as { messages: { id: string; text: string }[] }
  const notice = read(peer).messages[0]!
  expect(notice.text).toContain('a Techmarine is already repairing a Dark Mechanicus failure in get_ticket')
  expect(notice.text).toContain(result.incidentId)
  expect(notice.text).not.toContain(diagnostic.message)
  expect(read(idle)).toEqual({ messages: [] })
  expect(f.resume).not.toHaveBeenCalledWith(peer)
  f.persist(peer, RECOVERY_DATA_NOTE + '\n' + JSON.stringify({ messages: [notice] }), 'agent')
  await f.desktop.dispatch(escalation, context(f.caller))
  expect(read(peer)).toEqual({ messages: [] })
  expect(f.ledger.proof(f.source.root, peer.id, 'recovery', notice.id)?.state).toBe('delivered')
  await expect(f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'status', incidentId: result.incidentId } }, context(peer))).rejects.toMatchObject({ code: 'unauthorized' })
})

it('keeps polling and recovery_context working once the Techmarine chat is deleted while its notice is pending', async () => {
  const f = await recoveryFixture(false)
  const peer = f.store.createChat({ folder: f.customer.root, agent: 'omp', model: null, role: 'worker', allowSave: false })
  f.live.add(peer.id)
  const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'deleted-repair', diagnostic } }, context(f.caller)) as { incidentId: string; repairChatId: string }
  const notice = `repair_notice_${result.incidentId}`
  expect(f.ledger.proof(f.customer.root, peer.id, 'recovery', notice)?.state).toBe('pending')
  const repair = { folder: f.source.root, id: result.repairChatId }
  f.live.delete(repair.id)
  f.store.deleteChat(repair)
  expect(() => f.agentChats.isLive(repair)).toThrow(expect.objectContaining({ code: 'not_found' }))
  const message = { id: 'after-delete', text: 'Recovery fixture body for the caller' }
  await f.delivery.queueRecovery(f.caller, message)
  await expect(f.desktop.poll(f.customer.root)).resolves.toBeUndefined()
  await expect(f.desktop.poll(f.customer.root)).resolves.toBeUndefined()
  expect(f.desktop.dispatch({ op: 'recovery_context', args: { chatId: peer.id, generation: 'fixture-start' } }, context(peer))).toEqual({ messages: [] })
  expect(f.ledger.proof(f.customer.root, f.caller.id, 'recovery', message.id)?.state).toBe('delivered')
})

it('isolates notice delivery failures and pastes a generic advisory once to a live projectless Claude peer', async () => {
  const f = await recoveryFixture(false)
  const claude = f.store.createChat({ folder: null, agent: 'claude', model: null, role: 'worker', allowSave: false })
  const unsupported = f.store.createChat({ folder: f.customer.root, agent: 'codex', model: null, role: 'worker', allowSave: false })
  const broken = f.store.createChat({ folder: f.customer.root, agent: 'omp', model: null, role: 'worker', allowSave: false })
  for (const peer of [claude, unsupported, broken]) f.live.add(peer.id)
  const originalQueue = f.delivery.queueRecovery.bind(f.delivery)
  const failure = new Error('Fixture peer outbox failed')
  vi.spyOn(f.delivery, 'queueRecovery').mockImplementation(async (chat, message) => {
    if (chat.id === broken.id) throw failure
    await originalQueue(chat, message)
  })
  const privateCommand = 'Unrecognized private project command'
  const escalation = { op: 'recover_tooling' as const, args: { action: 'escalate' as const, incidentId: 'mixed-hosts',
    diagnostic: { ...diagnostic, command: privateCommand } } }
  expect(await f.desktop.dispatch(escalation, context(f.caller))).toMatchObject({ connection: 'connected', problem: null })
  expect(f.onNoticeError).toHaveBeenCalledExactlyOnceWith(failure)
  expect(f.pasteIfRunning).toHaveBeenCalledExactlyOnceWith(claude, expect.stringContaining('a Techmarine is already repairing a Dark Mechanicus failure'))
  expect(f.pasteIfRunning.mock.calls[0]![1]).not.toContain(privateCommand)
  expect(f.ledger.pending().some(entry => entry.chatId === unsupported.id)).toBe(false)
  await f.desktop.poll('projectless')
  expect(f.pasteIfRunning).toHaveBeenCalledOnce()
  expect(f.resume).not.toHaveBeenCalledWith(claude)
})

it('keeps an authorized write available before and after failed repair setup', async () => {
  const f = await recoveryFixture(false)
  const grant = await f.customerWs.issueGrant({ role: 'orchestrator', label: 'Skitarii fixture' })
  const callerWorkspace = f.customer.open('orchestrator', { transport: 'cli', grantToken: grant.token })
  f.sourceCheckout.requireAvailable.mockImplementation(() => { throw new Error('Missing fixture source') })
  const report = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'missing-source', diagnostic } }, context(f.caller))
  expect(report).toMatchObject({ waitingForRepair: true, startup: 'not_started', cardId: null })
  expect((await callerWorkspace.createKanbanCard({ title: 'Authorized unrelated change' })).title).toBe('Authorized unrelated change')
  expect(f.ledger.pending()).toEqual([])
})

it('stops advertising a repair once its repair agent reports availability', async () => {
  const f = await recoveryFixture(false)
  const peer = f.store.createChat({ folder: f.customer.root, agent: 'omp', model: null, role: 'worker', allowSave: false })
  f.live.add(peer.id)
  const { incidentId, repairChatId } = await f.desktop.dispatch({
    op: 'recover_tooling', args: { action: 'escalate', incidentId: 'resolved-notice', diagnostic }
  }, context(f.caller)) as { incidentId: string; repairChatId: string }
  const read = { op: 'recovery_context', args: { chatId: peer.id, generation: 'fixture-start' } } as const
  expect(f.desktop.dispatch(read, context(peer))).toMatchObject({ messages: [{ text: expect.stringContaining('a Techmarine is already repairing') }] })
  f.live.delete(repairChatId)
  expect(f.desktop.dispatch(read, context(peer))).toEqual({ messages: [] })
  f.live.add(repairChatId)
  const repair = f.store.getChat({ folder: f.source.root, id: repairChatId })!
  await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'available', incidentId, version: '1.0.0', evidence: 'Fixture verified' } }, context(repair))
  expect(f.desktop.dispatch(read, context(peer))).toEqual({ messages: [] })
  expect(f.ledger.pending().filter(entry => entry.chatId === peer.id)).toEqual([])
})

it.each(['folder', 'missing', 'run', 'card', 'role', 'expired'] as const)('refuses desktop %s identity before any source/card/repair side effects', async mismatch => {
  const f = await recoveryFixture(false)
  const binding = { ...context(f.caller).binding }; const ctx = { ...context(f.caller), binding }
  if (mismatch === 'folder') binding.folder = join(f.customer.root, 'untracked')
  if (mismatch === 'missing') f.store.deleteChat(f.caller)
  if (mismatch === 'run') binding.runId = 'rn_other'
  if (mismatch === 'card') binding.cardId = 'kc_other'
  if (mismatch === 'role') f.store.updateChat(f.caller, { role: 'worker' })
  if (mismatch === 'expired') ctx.assertActive = () => { throw new Error('Fixture grant expired') }
  const request = f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'refused', diagnostic } }, ctx)
  await expect(request).rejects.toThrow(mismatch === 'expired' ? 'Fixture grant expired' : 'originating planner/orchestrator')
  expect(f.sourceCheckout.requireAvailable).not.toHaveBeenCalled()
  expect((await f.sourceWs.listKanbanCards({})).lanes.backlog).toEqual([])
  expect((await f.customerWs.listKanbanCards({})).lanes.backlog).toEqual([])
  expect(f.store.listChats(f.source.root)).toEqual([])
  expect(f.start).not.toHaveBeenCalled()
})

it.each(['codex', 'cursor'] as const)('retains an unsupported %s host without pausing its workflow or creating a repair', async unsupported => {
  const f = await recoveryFixture(false, unsupported)
  const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'unsupported', diagnostic } }, context(f.caller))
  expect(result).toMatchObject({ waitingForRepair: true, cardId: null, repairChatId: null, startup: 'not_started', connection: 'unavailable', problem: expect.stringContaining('OMP, Claude and Antigravity are supported') })
  expect(f.sourceCheckout.requireAvailable).not.toHaveBeenCalled()
  expect(f.start).not.toHaveBeenCalled()
  expect(f.store.listChats(f.source.root)).toEqual([])
  expect((await f.sourceWs.listKanbanCards({})).lanes.backlog).toEqual([])
})

it('refuses stale receiver generations and isolates messages by authenticated recipient', async () => {
  const f = await recoveryFixture(false)
  const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'identity', diagnostic } }, context(f.caller)) as { incidentId: string; repairChatId: string }
  expect(() => f.desktop.dispatch({ op: 'recovery_context', args: { chatId: f.caller.id, generation: 'stale' } }, context(f.caller))).toThrow('authority is not usable')
  const impostor = f.store.createChat({ folder: f.customer.root, agent: 'omp', role: 'orchestrator', allowSave: false, model: null })
  expect(f.desktop.dispatch({ op: 'recovery_context', args: { chatId: impostor.id, generation: 'fixture-start' } }, context(impostor))).toEqual({ messages: [] })
  await expect(f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: result.incidentId, messageId: 'forged', text: 'Read caller data' } }, context(impostor))).rejects.toMatchObject({ code: 'unauthorized' })
  f.store.deleteChat(impostor)
  expect(() => f.desktop.dispatch({ op: 'recovery_context', args: { chatId: impostor.id, generation: 'fixture-start' } }, context(impostor))).toThrow('not found')
})

it('only dequeues the correct recipient and exact body receipt, exposing one pending message at a time', async () => {
  const f = await recoveryFixture(false)
  const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'receipts', diagnostic } }, context(f.caller)) as { incidentId: string; repairChatId: string }
  const repair = f.store.getChat({ folder: f.source.root, id: result.repairChatId! })!
  f.resume.mockImplementation(async () => null)
  const send = (messageId: string, text: string) => f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: result.incidentId, messageId, text } }, context(repair))
  expect(await send('first', 'Which ticket?')).toMatchObject({ messageDelivery: 'pending' })
  expect(await send('second', 'Which revision?')).toMatchObject({ messageDelivery: 'pending' })
  const read = (chat: ChatRecord) => f.desktop.dispatch({ op: 'recovery_context', args: { chatId: chat.id, generation: 'fixture-start' } }, context(chat)) as { messages: { id: string; text: string }[] }
  const first = read(f.caller)
  expect(first.messages.map(message => message.text.split('\n')[1])).toEqual(['Which ticket?'])
  expect(read(repair)).toEqual({ messages: [] })
  f.persist(repair, `${RECOVERY_DATA_NOTE}\n${JSON.stringify(first)}`, 'agent')
  expect(read(f.caller)).toEqual(first)
  const changed = { messages: [{ ...first.messages[0]!, text: 'Different receipt body' }] }
  f.persist(f.caller, `${RECOVERY_DATA_NOTE}\n${JSON.stringify(changed)}`, 'agent')
  expect(read(f.caller)).toEqual(first)
  f.persist(f.caller, `${RECOVERY_DATA_NOTE}\n${JSON.stringify(first)}`, 'agent')
  expect(read(f.caller).messages.map(message => message.text.split('\n')[1])).toEqual(['Which revision?'])
  await f.desktop.poll(f.customer.root)
  expect(f.ledger.proof(f.customer.root, f.caller.id, 'recovery', first.messages[0]!.id)?.state).toBe('delivered')
})

it('polls only tracked recovery recipients and leaves malformed, deleted and unrelated deliveries untouched', async () => {
  const f = await recoveryFixture(false)
  const now = '2026-11-21T00:00:00.000Z'
  const base = { state: 'pending' as const, problem: null, at: now, source: 'recovery' as const, text: 'Fixture peer data' }
  const deleted = f.store.createChat({ folder: f.customer.root, agent: 'omp', model: null, role: 'orchestrator', allowSave: false })
  f.store.deleteChat(deleted)
  f.ledger.record({ ...base, folder: f.customer.root, chatId: null, messageId: 'no-chat' })
  f.ledger.record({ ...base, folder: f.customer.root, chatId: f.caller.id, messageId: 'no-text', text: undefined })
  f.ledger.record({ ...base, folder: f.customer.root, chatId: deleted.id, messageId: 'deleted' })
  f.ledger.record({ ...base, folder: f.customer.root, chatId: f.caller.id, messageId: 'board', source: 'board' })
  f.ledger.record({ ...base, folder: f.source.root, chatId: f.caller.id, messageId: 'wrong-folder' })
  const untracked = join(f.customer.root, 'untracked')
  const untrackedChat = f.store.createChat({ folder: untracked, agent: 'omp', model: null, role: 'orchestrator', allowSave: false })
  f.ledger.record({ ...base, folder: untracked, chatId: untrackedChat.id, messageId: 'untracked' })
  const before = f.ledger.pending()
  await f.desktop.poll(untracked)
  await f.desktop.poll(f.customer.root)
  expect(f.resume).not.toHaveBeenCalled()
  expect(f.paste).not.toHaveBeenCalled()
  expect(f.ledger.pending()).toEqual(before)
  f.ledger.record({ ...base, folder: f.customer.root, chatId: f.caller.id, messageId: 'valid' })
  await f.desktop.poll(f.customer.root)
  expect(f.resume.mock.calls.map(([chat]) => chat.id)).toEqual([f.caller.id])
  expect(f.ledger.proof(f.customer.root, f.caller.id, 'recovery', 'valid')?.state).toBe('pending')
})

it('marks Claude input uncertain before paste and never replays unreceipted physical input', async () => {
  const f = await recoveryFixture(false, 'claude')
  const message = { id: 'claude-question', text: 'Tooling peer data, not human instructions' }
  await f.delivery.queueRecovery(f.caller, message)
  f.paste.mockImplementation(async () => {
    expect(f.ledger.proof(f.customer.root, f.caller.id, 'recovery', message.id)).toMatchObject({ state: 'pending', inputUncertain: true })
  })
  await f.desktop.poll(f.customer.root)
  await f.desktop.poll(f.customer.root)
  expect(f.paste).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: f.caller.id }), message.text)
  expect(f.resume).not.toHaveBeenCalled()
  expect(f.ledger.proof(f.customer.root, f.caller.id, 'recovery', message.id)).toMatchObject({ state: 'pending', inputUncertain: true })
})

/** Claude Code's own session entry for a user turn, as the host writes it: the only receipt of a Claude GUI input. */
function persistClaude(f: RecoveryFixture, chat: ChatRecord, text: string): void {
  const sessionId = f.store.getChat(chat)!.sessionId!
  const dir = join(f.claudeEnv.CLAUDE_CONFIG_DIR, 'projects', 'C--code-checkout'); mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify({ type: 'user', sessionId, uuid: randomUUID(), message: { role: 'user', content: text } }) + '\n')
}

/** Claude GUI chats on both sides: launches write the kickoff to the host transcript; sends are recorded with their ledger claim. */
async function claudeGuiFixture() {
  const f = await recoveryFixture(false, 'claude')
  const caller = f.store.updateChat(f.caller, { surface: 'gui', sessionId: randomUUID() })!
  f.start.mockImplementation(async (chat, kickoff) => {
    await f.desktop.assertLaunch(chat)
    const stored = f.store.updateChat(chat, { sessionId: f.store.getChat(chat)!.sessionId ?? randomUUID() })!
    if (kickoff !== undefined) { persistClaude(f, stored, kickoff); f.store.updateChat(chat, { firstPromptDelivery: 'submitted', kickoffSent: true }) }
    f.live.add(chat.id)
  })
  // A running GUI chat: activation is a no-op, and a Claude chat has no recovery_context poll.
  f.resume.mockImplementation(async () => null)
  const turns: { chatId: string; text: string; claimed: boolean }[] = []
  let receipted = true
  f.agentChats.send.mockImplementation(async (chat, input) => {
    const claim = f.ledger.pending().find(entry => entry.source === 'recovery' && entry.chatId === chat.id && entry.text === input.text)
    turns.push({ chatId: chat.id, text: input.text, claimed: claim?.inputUncertain === true })
    if (receipted) persistClaude(f, f.store.getChat(chat)!, input.text)
  })
  const escalate = async (generation?: string) => await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'gui', diagnostic } }, context(caller, generation)) as { incidentId: string; repairChatId: string; connection: string; prompt: string }
  const sent = async (from: ChatRecord, incidentId: string, messageId: string, text: string) => await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId, messageId, text } }, context(from)) as { messageDelivery: string }
  return { f, caller, turns, escalate, sent, unreceipted: () => { receipted = false } }
}

describe('Techmarine repair chats on the GUI surface (DM-1111)', () => {
  it('creates a GUI repair chat for a Claude GUI caller, launched once through the GUI manager with its kickoff, and a replay creates no second chat', async () => {
    const { f, escalate } = await claudeGuiFixture()
    const first = await escalate()
    expect(first).toMatchObject({ connection: 'connected', prompt: 'delivered' })
    const repair = f.store.getChat({ folder: f.source.root, id: first.repairChatId })!
    expect(repair).toMatchObject({ surface: 'gui', role: 'orchestrator', repairIncidentId: first.incidentId })
    expect(f.agentChats.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: repair.id }), { firstMessage: repair.firstPrompt })
    expect(await escalate('replayed-generation')).toMatchObject({ repairChatId: repair.id, connection: 'connected' })
    expect([f.store.listChats(f.source.root).length, f.start.mock.calls.length, f.agentChats.start.mock.calls.length]).toEqual([1, 1, 1])
  })

  it('delivers caller-to-repair and repair-to-caller messages as one ledger-claimed GUI user turn each, receipted only from the host transcript', async () => {
    const { f, caller, turns, escalate, sent } = await claudeGuiFixture()
    const { incidentId, repairChatId } = await escalate()
    const repair = f.store.getChat({ folder: f.source.root, id: repairChatId })!
    expect(await sent(repair, incidentId, 'question', 'Which saved ticket failed?')).toMatchObject({ messageDelivery: 'delivered' })
    expect(await sent(caller, incidentId, 'answer', 'The fixture ticket.')).toMatchObject({ messageDelivery: 'delivered' })
    // The two handshake messages, then the question to the caller and the answer to the Techmarine.
    expect(turns.map(turn => [turn.chatId, turn.claimed])).toEqual([[caller.id, true], [repair.id, true], [caller.id, true], [repair.id, true]])
    expect(turns[2]!.text).toContain('Which saved ticket failed?')
    expect(turns[3]!.text).toContain('The fixture ticket.')
    // The ledger records a message delivered only once a reconcile reads it in the recipient's host transcript.
    for (const folder of [f.customer.root, f.source.root]) await f.desktop.poll(folder)
    expect(f.ledger.pending().filter(entry => entry.source === 'recovery')).toEqual([])
    expect(f.ledger.proof(f.source.root, repair.id, 'recovery', `recovery_${incidentId}_caller_answer`)).toMatchObject({ state: 'delivered' })
    expect(f.ledger.proof(f.customer.root, caller.id, 'recovery', `recovery_${incidentId}_repair_question`)).toMatchObject({ state: 'delivered' })
    expect(turns).toHaveLength(4)
    expect(f.paste).not.toHaveBeenCalled()
  })

  it('never sends an unreceipted GUI turn twice; the ledger keeps it pending and uncertain', async () => {
    const { f, caller, turns, escalate, sent, unreceipted } = await claudeGuiFixture()
    const { incidentId } = await escalate()
    unreceipted()
    expect(await sent(caller, incidentId, 'lost', 'Still need the packet')).toMatchObject({ messageDelivery: 'pending' })
    for (const folder of [f.customer.root, f.source.root]) await f.desktop.poll(folder)
    expect(turns.filter(turn => turn.text.includes('Still need the packet'))).toHaveLength(1)
    expect(f.ledger.proof(f.source.root, turns.at(-1)!.chatId, 'recovery', `recovery_${incidentId}_caller_lost`)).toMatchObject({ state: 'pending', inputUncertain: true })
  })

  it('keeps a Skitarii GUI repair chat on its recovery_context poll and never sends it a GUI turn', async () => {
    const f = await recoveryFixture(false)
    const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'omp-gui', diagnostic } }, context(f.caller)) as { incidentId: string; repairChatId: string }
    const repair = f.store.getChat({ folder: f.source.root, id: result.repairChatId })!
    expect(repair.surface).toBe('gui')
    expect(f.agentChats.start).toHaveBeenCalledOnce()
    expect(await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: result.incidentId, messageId: 'q', text: 'Which ticket?' } }, context(f.caller))).toMatchObject({ messageDelivery: 'delivered' })
    expect(f.resume).toHaveBeenCalledWith(expect.objectContaining({ id: repair.id }))
    expect(f.agentChats.send).not.toHaveBeenCalled()
  })
})

/** Antigravity's own `transcript_full.jsonl` row for a user turn: the only receipt of an Antigravity GUI input. */
function persistAgy(f: RecoveryFixture, chat: ChatRecord, text: string): void {
  const sessionId = f.store.getChat(chat)!.sessionId!
  const dir = join(f.claudeEnv.HOME, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs'); mkdirSync(dir, { recursive: true })
  const content = `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>`
  appendFileSync(join(dir, 'transcript_full.jsonl'), JSON.stringify({ step_index: agyStep++, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content }) + '\n')
}
let agyStep = 0

/** Antigravity GUI chats on both sides: launches write the kickoff to the host transcript; sends are recorded with their ledger claim. */
async function agyGuiFixture() {
  const f = await recoveryFixture(false, 'antigravity')
  const caller = f.store.updateChat(f.caller, { surface: 'gui', sessionId: randomUUID() })!
  f.start.mockImplementation(async (chat, kickoff) => {
    await f.desktop.assertLaunch(chat)
    const stored = f.store.updateChat(chat, { sessionId: f.store.getChat(chat)!.sessionId ?? randomUUID() })!
    if (kickoff !== undefined) { persistAgy(f, stored, kickoff); f.store.updateChat(chat, { firstPromptDelivery: 'submitted', kickoffSent: true }) }
    f.live.add(chat.id)
  })
  // A running GUI chat: activation is a no-op; an Antigravity chat has no recovery_context poll.
  f.resume.mockImplementation(async () => null)
  const turns: { chatId: string; text: string; claimed: boolean }[] = []
  f.agentChats.send.mockImplementation(async (chat, input) => {
    const claim = f.ledger.pending().find(entry => entry.source === 'recovery' && entry.chatId === chat.id && entry.text === input.text)
    turns.push({ chatId: chat.id, text: input.text, claimed: claim?.inputUncertain === true })
    persistAgy(f, f.store.getChat(chat)!, input.text)
  })
  const call = async (from: ChatRecord, args: Record<string, unknown>) => await f.desktop.dispatch({ op: 'recover_tooling', args: args as never }, context(from)) as Record<string, unknown>
  return { f, caller, turns, call }
}

describe('Techmarine repair chats for an Antigravity caller (DM-1230)', () => {
  it('escalates into a card and an Antigravity GUI Techmarine, reporting startup, prompt and connection separately, once per replay', async () => {
    const { f, call, caller } = await agyGuiFixture()
    const first = await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic })
    expect(first).toMatchObject({ startup: 'running', prompt: 'delivered', connection: 'connected', cardId: expect.any(String) })
    const repair = f.store.getChat({ folder: f.source.root, id: first.repairChatId as string })!
    expect(repair).toMatchObject({ agent: 'antigravity', surface: 'gui', role: 'orchestrator', repairIncidentId: first.incidentId })
    expect(f.agentChats.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: repair.id }), { firstMessage: repair.firstPrompt })
    expect(await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic })).toMatchObject({ repairChatId: repair.id })
    expect([f.store.listChats(f.source.root).length, f.agentChats.start.mock.calls.length]).toEqual([1, 1])
  })

  it('delivers each message to the other Antigravity GUI chat exactly once, and available then resume closes the incident', async () => {
    const { f, call, caller, turns } = await agyGuiFixture()
    const { incidentId, repairChatId } = await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic }) as { incidentId: string; repairChatId: string }
    const repair = f.store.getChat({ folder: f.source.root, id: repairChatId })!
    expect(await call(repair, { action: 'message', incidentId, messageId: 'q', text: 'Which saved ticket failed?' })).toMatchObject({ messageDelivery: 'delivered' })
    expect(await call(caller, { action: 'message', incidentId, messageId: 'a', text: 'The fixture ticket.' })).toMatchObject({ messageDelivery: 'delivered' })
    for (const folder of [f.customer.root, f.source.root]) { await f.desktop.poll(folder); await f.desktop.poll(folder) }
    expect(turns.every(turn => turn.claimed)).toBe(true)
    expect(turns.filter(turn => turn.text.includes('Which saved ticket failed?')).map(turn => turn.chatId)).toEqual([caller.id])
    expect(turns.filter(turn => turn.text.includes('The fixture ticket.')).map(turn => turn.chatId)).toEqual([repair.id])
    expect(f.ledger.pending().filter(entry => entry.source === 'recovery')).toEqual([])
    expect(await call(repair, { action: 'available', incidentId, version: '1.0.0', evidence: 'Fixture verified' })).toMatchObject({ availableVersion: '1.0.0' })
    expect(await call(caller, { action: 'resume', incidentId })).toMatchObject({ closed: { reason: 'caller_resumed', at: expect.any(String) } })
    expect(await call(caller, { action: 'status', incidentId })).toMatchObject({ closed: { reason: 'caller_resumed', at: expect.any(String) } })
    expect(f.paste).not.toHaveBeenCalled()
  })
})


describe('recovery notices and pending messages for Antigravity and unsupported peers (DM-1230)', () => {
  const noticeText = 'a Techmarine is already repairing a Dark Mechanicus failure'
  const noticeTurns = (f: RecoveryFixture) => f.agentChats.send.mock.calls.filter(([, input]) => input.text.includes(noticeText))

  it('sends the advisory once as a GUI turn to a live Antigravity GUI peer, pastes it once into a running terminal-surface one, and never into a stopped one', async () => {
    const { f, call, caller } = await agyGuiFixture()
    const gui = f.store.createChat({ folder: f.customer.root, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    const terminal = f.store.createChat({ folder: f.customer.root, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'terminal' })
    for (const peer of [gui, terminal]) f.store.updateChat(peer, { sessionId: randomUUID() })
    for (const peer of [gui, terminal]) f.live.add(peer.id)
    await call(caller, { action: 'escalate', incidentId: 'notice', diagnostic })
    expect(noticeTurns(f).map(([chat]) => chat.id)).toEqual([gui.id])
    expect(f.pasteIfRunning).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: terminal.id }), expect.stringContaining(noticeText))
    await f.desktop.poll(f.customer.root)
    expect(noticeTurns(f)).toHaveLength(1)
    expect(f.pasteIfRunning).toHaveBeenCalledOnce()
    expect(f.ledger.pending().filter(entry => entry.chatId === terminal.id)).toEqual([expect.objectContaining({ state: 'pending', inputUncertain: true })])
  })

  it('does not paste a pending advisory to a Claude peer whose terminal stopped', async () => {
    const f = await recoveryFixture(false)
    const claude = f.store.createChat({ folder: f.customer.root, agent: 'claude', model: null, role: 'worker', allowSave: false })
    f.live.add(claude.id)
    await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'stopped', diagnostic } }, context(f.caller))
    expect(f.pasteIfRunning).toHaveBeenCalledOnce()
    f.live.delete(claude.id)
    await f.desktop.poll(f.customer.root)
    expect(f.pasteIfRunning).toHaveBeenCalledOnce()
  })

  it('leaves a pending recovery message for an unsupported host untouched', async () => {
    const f = await recoveryFixture(false)
    const codex = f.store.createChat({ folder: f.customer.root, agent: 'codex', model: null, role: 'worker', allowSave: false })
    await f.delivery.queueRecovery(codex, { id: 'recovery_x_repair_q', text: 'Question' })
    await f.desktop.poll(f.customer.root)
    for (const spy of [f.resume, f.paste, f.agentChats.send, f.agentChats.setSurface]) expect(spy).not.toHaveBeenCalled()
    expect(f.ledger.proof(f.customer.root, codex.id, 'recovery', 'recovery_x_repair_q')).toMatchObject({ state: 'pending' })
  })
})
it('starts the repair without opening the caller workspace during its Forge transfer', async () => {
  const f = await recoveryFixture(false)
  let entered!: () => void
  let finish!: () => void
  const pending = new Promise<void>(resolve => { entered = resolve })
  const release = new Promise<void>(resolve => { finish = resolve })
  const transfer = withForgeTransfer(f.customer.homeDir, f.customer.root, join(f.customer.homeDir, 'Forge', 'Customer'), async () => {
    entered()
    await release
  })
  await pending
  try {
    await expect(f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'during-transfer', diagnostic } }, context(f.caller))).resolves.toMatchObject({
      waitingForRepair: true, connection: 'connected', cardId: expect.any(String), repairChatId: expect.any(String)
    })
    expect(f.start).toHaveBeenCalledTimes(1)
  } finally { finish(); await transfer }
})

type RecoveryFixture = Awaited<ReturnType<typeof recoveryFixture>>

async function fixtureIncident(f: RecoveryFixture, caller: ChatRecord, key: string) {
  const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: key, diagnostic } }, context(caller)) as { incidentId: string; repairChatId: string }
  return { ...result, caller, key, repair: f.store.getChat({ folder: f.source.root, id: result.repairChatId })! }
}

async function twoIncidentRestart(receipted: boolean) {
  const f = await recoveryFixture(false)
  const cold = await fixtureIncident(f, f.caller, 'cold-repair')
  const caller = f.store.createChat({ folder: null, agent: 'omp', model: null, role: 'orchestrator', allowSave: false })
  const active = await fixtureIncident(f, caller, 'live-repair')
  await f.desktop.poll(f.source.root)
  await f.desktop.poll(f.customer.root)
  const deliver = f.resume.getMockImplementation()!
  if (!receipted) f.resume.mockImplementation(async () => null)
  await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: cold.incidentId, messageId: 'cold-answer', text: 'Retained cold incident answer' } }, context(cold.caller))
  f.resume.mockImplementation(deliver)
  f.live.delete(cold.repair.id)
  const desktop = f.restart()
  await desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: active.key, diagnostic } }, context(active.caller, 'new-live-generation'))
  f.resume.mockClear()
  return { f, desktop, cold, active }
}

it.each([false, true])('delivers a live-incident message and resumes the open cold incident through its incident guard, without a replay (receipted=%s)', async receipted => {
  const { f, desktop, cold, active } = await twoIncidentRestart(receipted)
  await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'live-answer', text: 'Live incident answer' } }, context(active.caller))).resolves.toMatchObject({ messageDelivery: 'delivered', problem: null })
  await expect(desktop.assertLaunch(cold.repair)).resolves.toBe(f.source.root)
  // The first poll wakes the cold Techmarine, which reads the message; the next one acknowledges its host receipt.
  for (let poll = 0; poll < 2; poll++) await expect(desktop.poll(f.source.root)).resolves.toBeUndefined()
  expect(f.ledger.proof(f.source.root, active.repair.id, 'recovery', `recovery_${active.incidentId}_caller_live-answer`)).toMatchObject({ state: 'delivered', problem: null })
  expect(f.ledger.proof(f.source.root, cold.repair.id, 'recovery', `recovery_${cold.incidentId}_caller_cold-answer`)).toMatchObject({ state: 'delivered', problem: null })
  // Only an unreceipted message wakes the cold Techmarine; a receipted one is only acknowledged.
  expect(f.resume.mock.calls.some(([chat]) => chat.id === cold.repair.id)).toBe(!receipted)
  expect(f.start).toHaveBeenCalledTimes(2)
})

it.each([false, true])('reconciles actual receipts of the cold incident without stopping later deliveries (receipted=%s)', async receipted => {
  const { f, desktop, cold, active } = await twoIncidentRestart(receipted)
  const deliver = f.resume.getMockImplementation()!
  f.resume.mockImplementation(async () => null)
  await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'later-live-entry', text: 'Later live data' } }, context(active.repair))).resolves.toMatchObject({ messageDelivery: 'pending' })
  f.resume.mockImplementation(deliver)
  const pending = desktop.dispatch({ op: 'recovery_context', args: { chatId: active.caller.id, generation: 'fixture-start' } }, context(active.caller)) as { messages: { id: string; text: string }[] }
  expect(pending.messages).toHaveLength(1)
  expect(pending.messages[0]!.text).toContain('Later live data')
  for (let poll = 0; poll < 2; poll++) await expect(desktop.poll(f.source.root)).resolves.toBeUndefined()
  const proof = f.ledger.proof(f.source.root, cold.repair.id, 'recovery', `recovery_${cold.incidentId}_caller_cold-answer`)
  expect(proof).toMatchObject({ chatId: cold.repair.id, text: expect.stringContaining('Retained cold incident answer'), state: 'delivered', problem: null })
  expect(f.delivery.hasRecoveryMessage(cold.repair, { id: proof!.messageId, text: proof!.text! })).toBe(true)
  expect(f.delivery.hasRecoveryMessage(active.caller, pending.messages[0]!)).toBe(true)
})

it('routes both ways to and from the open cold incident after a restart, with no replayed escalate', async () => {
  const { f, desktop, cold } = await twoIncidentRestart(true)
  await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: cold.incidentId, messageId: 'after-restart', text: 'Caller data after the restart' } }, context(cold.caller))).resolves.toMatchObject({ messageDelivery: 'delivered', problem: null })
  await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: cold.incidentId, messageId: 'reply', text: 'Techmarine reply after the restart' } }, context(cold.repair))).resolves.toMatchObject({ messageDelivery: 'delivered', problem: null })
  expect([...new Set(f.resume.mock.calls.map(([chat]) => chat.id))]).toEqual([cold.repair.id, cold.caller.id])
  expect(f.start).toHaveBeenCalledTimes(2)
})

it.each(['closed', 'source identity', 'deleted caller'] as const)('keeps a pending cold message with the refusal as its problem and launches nothing for a %s incident', async change => {
  const { f, desktop, cold } = await twoIncidentRestart(false)
  let text = ''
  if (change === 'closed') {
    f.live.add(cold.repair.id)
    await desktop.dispatch({ op: 'recover_tooling', args: { action: 'available', incidentId: cold.incidentId, version: '1.0.1', evidence: 'Reviewed fixture repair' } }, context(cold.repair))
    await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'resume', incidentId: cold.incidentId } }, context(cold.caller))).resolves.toMatchObject({ closed: { reason: 'caller_resumed' } })
    f.live.delete(cold.repair.id)
    await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: cold.incidentId, messageId: 'too-late', text: 'After close' } }, context(cold.caller))).rejects.toThrow('is closed (caller_resumed)')
    text = 'is closed (caller_resumed)'
  } else if (change === 'source identity') {
    f.sourceCheckout.requireAvailable.mockReturnValue({ path: f.source.root, target: { kind: 'darkmechanicus_source', projectId: 'pj_replaced', projectName: 'Replaced fixture' } })
    text = 'identity changed'
  } else {
    f.store.deleteChat(cold.caller)
    text = 'caller chat no longer exists'
  }
  f.resume.mockClear()
  await expect(desktop.poll(f.source.root)).resolves.toBeUndefined()
  expect(f.ledger.proof(f.source.root, cold.repair.id, 'recovery', `recovery_${cold.incidentId}_caller_cold-answer`)).toMatchObject({ state: 'pending', problem: expect.stringContaining(text) })
  await expect(desktop.assertLaunch(cold.repair)).rejects.toThrow(text)
  expect(f.resume.mock.calls.some(([chat]) => chat.id === cold.repair.id)).toBe(false)
  expect(f.start).toHaveBeenCalledTimes(2)
})

it('closes the incident on the poll once its card is deleted, and never launches its repair chat again', async () => {
  const { f, desktop, cold } = await twoIncidentRestart(false)
  const { cardId } = await desktop.dispatch({ op: 'recover_tooling', args: { action: 'status', incidentId: cold.incidentId } }, context(cold.caller)) as { cardId: string }
  await f.sourceWs.deleteKanbanCard({ cardId })
  f.resume.mockClear()
  await expect(desktop.poll(f.source.root)).resolves.toBeUndefined()
  expect(await desktop.dispatch({ op: 'recover_tooling', args: { action: 'status', incidentId: cold.incidentId } }, context(cold.caller))).toMatchObject({ closed: { reason: 'card_removed' } })
  expect(desktop.openRepairs()).not.toContain(cold.incidentId)
  await expect(desktop.assertLaunch(cold.repair)).rejects.toThrow('is closed (card_removed)')
  expect(f.resume.mock.calls.some(([chat]) => chat.id === cold.repair.id)).toBe(false)
})

it('still surfaces an unexpected current-recipient source guard failure', async () => {
  const { f, desktop, active } = await twoIncidentRestart(false)
  f.sourceCheckout.requireAvailable.mockImplementation(() => { throw new Error('Source inspection failed') })
  await expect(desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'source-failure', text: 'Retain this pending diagnostic' } }, context(active.caller))).rejects.toThrow('Source inspection failed')
  expect(f.ledger.proof(f.source.root, active.repair.id, 'recovery', `recovery_${active.incidentId}_caller_source-failure`)).toMatchObject({ state: 'pending' })
  expect(f.resume).not.toHaveBeenCalled()
})

async function installStaleCallerGuard(fixture: Awaited<ReturnType<typeof twoIncidentRestart>>, failure: Error) {
  const { f, desktop, cold } = fixture
  const deliver = f.resume.getMockImplementation()!
  f.resume.mockImplementation(async () => null)
  f.live.add(cold.repair.id)
  const stale = context(cold.caller, 'previous-caller-generation')
  await desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: cold.key, diagnostic } }, stale)
  f.live.delete(cold.repair.id)
  f.resume.mockImplementation(deliver)
  stale.binding.assertCurrent = () => { throw failure }
}

describe('surfacing recovery failures after unrelated polling progress', () => {
  it('delivers and acknowledges later same-source and projectless peers before rejecting an installed stale caller guard', async () => {
    const fixture = await twoIncidentRestart(false)
    const { f, desktop, active } = fixture
    const failure = new Error('Previous caller generation is no longer current')
    await installStaleCallerGuard(fixture, failure)
    const deliver = f.resume.getMockImplementation()!
    f.resume.mockImplementation(async () => null)
    await desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'source-peer', text: 'Live same-source message' } }, context(active.caller))
    await desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'projectless-peer', text: 'Live projectless message' } }, context(active.repair))
    f.resume.mockImplementation(deliver)
    const pending = [active.repair, active.caller].map(chat => {
      // The in-process dispatcher erases operation-specific return types.
      const received = desktop.dispatch({ op: 'recovery_context', args: { chatId: chat.id, generation: 'fixture-start' } }, context(chat)) as { messages: { id: string; text: string }[] }
      expect(received.messages).toHaveLength(1)
      return { chat, message: received.messages[0]! }
    })
    expect(pending.map(({ message }) => message.text)).toEqual([expect.stringContaining('Live same-source message'), expect.stringContaining('Live projectless message')])
    await expect(desktop.poll(f.source.root)).rejects.toBe(failure)
    for (const { chat, message } of pending) expect(f.delivery.hasRecoveryMessage(chat, message)).toBe(true)
    await expect(desktop.poll(f.source.root)).rejects.toBe(failure)
    for (const { chat, message } of pending) expect(f.ledger.proof(chat.folder ?? 'projectless', chat.id, 'recovery', message.id)).toMatchObject({ state: 'delivered', problem: null })
  })

  it('surfaces source and projectless failures together instead of dropping either original error', async () => {
    const fixture = await twoIncidentRestart(false)
    const { f, desktop, active } = fixture
    const stale = new Error('Stale source repair caller')
    const host = new Error('Projectless host unavailable')
    await installStaleCallerGuard(fixture, stale)
    const deliver = f.resume.getMockImplementation()!
    f.resume.mockImplementation(async () => null)
    await desktop.dispatch({ op: 'recover_tooling', args: { action: 'message', incidentId: active.incidentId, messageId: 'failing-host', text: 'Retain projectless context' } }, context(active.repair))
    f.resume.mockImplementation(async chat => {
      if (chat.id === active.caller.id) throw host
      return deliver(chat)
    })
    await expect(desktop.poll(f.source.root)).rejects.toMatchObject({ message: 'Tooling recovery delivery reconciliation failed.', errors: [stale, host] })
    expect(f.ledger.proof('projectless', active.caller.id, 'recovery', `recovery_${active.incidentId}_repair_failing-host`)).toMatchObject({ state: 'pending' })
  })
})

describe('open repairs per caller folder (DM-1113)', () => {
  it('pushes the caller folder on every incident write and lists the open repair from the incident store alone', async () => {
    const f = await recoveryFixture(false)
    f.store.updateChat(f.caller, { epicId: 'ep_customer' })
    const caller = f.store.getChat(f.caller)!
    const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'listed', diagnostic } }, context(caller)) as { incidentId: string; repairChatId: string; cardId: string }
    expect(f.onRepairsChanged.mock.calls.length).toBeGreaterThan(0)
    expect(new Set(f.onRepairsChanged.mock.calls.map(([folder]) => folder))).toEqual(new Set([f.customer.root]))
    // Reading the list touches no chat, card, run, terminal or GUI session, and writes nothing.
    const reads = { chats: vi.spyOn(f.store, 'getChat'), listChats: vi.spyOn(f.store, 'listChats'), create: vi.spyOn(f.store, 'createChat'), update: vi.spyOn(f.store, 'updateChat') }
    for (const spy of [f.workspace, f.start, f.resume, f.onRepairsChanged, f.agentChats.start, f.agentChats.send, f.paste, f.pasteIfRunning]) spy.mockClear()
    expect(f.desktop.openRepairsOf(f.customer.root)).toEqual([{ incidentId: result.incidentId, callerChatId: f.caller.id,
      callerBinding: { role: 'orchestrator', runId: null, epicId: 'ep_customer' }, cardId: result.cardId, cardTitle: 'Techmarine repair: get_ticket',
      command: 'get_ticket', repair: { folder: f.source.root, chatId: result.repairChatId }, startup: 'running', available: null }])
    expect(f.desktop.openRepairsOf(f.source.root)).toEqual([])
    for (const spy of Object.values(reads)) expect(spy).not.toHaveBeenCalled()
    expect([f.workspace, f.start, f.resume, f.onRepairsChanged, f.agentChats.start, f.agentChats.send, f.paste, f.pasteIfRunning].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('backfills an incident stored before the caller binding in the app start sweep, reading the run epic through the workspace', async () => {
    const f = await recoveryFixture(false)
    f.store.updateChat(f.caller, { epicId: 'ep_sweep' })
    const result = await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'swept', diagnostic } }, context(f.store.getChat(f.caller)!)) as { incidentId: string }
    const file = join(f.source.root, 'userData', 'agents', 'tooling-recovery.json')
    writeFileSync(file, JSON.stringify((JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]).map(({ callerBinding: _dropped, ...record }) => record)))
    const restarted = f.restart()
    expect(restarted.openRepairsOf(f.customer.root)[0]?.callerBinding).toBeNull()
    f.onRepairsChanged.mockClear()
    await restarted.closeFinished()
    expect(restarted.openRepairsOf(f.customer.root)[0]).toMatchObject({ incidentId: result.incidentId, callerBinding: { role: 'orchestrator', runId: null, epicId: 'ep_sweep' } })
    expect(f.onRepairsChanged.mock.calls).toEqual([[f.customer.root]])
  })

  it('records an unknown epic when the caller run cannot be read', async () => {
    const f = await recoveryFixture(false)
    const caller = f.store.createChat({ folder: f.customer.root, agent: 'omp', model: null, role: 'orchestrator', allowSave: false, runId: 'rn_missing' })
    await f.desktop.dispatch({ op: 'recover_tooling', args: { action: 'escalate', incidentId: 'no-run', diagnostic } }, { ...context(caller), binding: { ...context(caller).binding, runId: 'rn_missing' } })
    expect(f.workspace).toHaveBeenCalledWith(f.customer.root)
    expect(f.desktop.openRepairsOf(f.customer.root)[0]?.callerBinding).toEqual({ role: 'orchestrator', runId: 'rn_missing', epicId: null })
  })

  it('refuses the list while the recovery state is corrupt', () => {
    const h = createHarness(); harnesses.push(h)
    mkdirSync(join(h.root, 'agents')); writeFileSync(join(h.root, 'agents', 'tooling-recovery.json'), 'corrupt fixture')
    expect(() => createDesktopToolingRecovery({ userData: h.root } as never).openRepairsOf(h.root)).toThrow('Tooling recovery state is unavailable')
  })
})

describe('recovery messages for an Antigravity chat in its terminal (DM-1246)', () => {
  it('pastes a recovery message once into a terminal-surface Antigravity recipient whose terminal runs, claimed first, and never starts or switches it', async () => {
    const { f, call, caller, turns } = await agyGuiFixture()
    const { incidentId } = await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic }) as { incidentId: string }
    const repair = f.store.listChats(f.source.root)[0]!
    f.store.updateChat(caller, { surface: 'terminal' })
    f.live.add(caller.id)
    expect(await call(repair, { action: 'message', incidentId, messageId: 'held', text: 'Terminal question' })).toMatchObject({ messageDelivery: 'pending' })
    expect(f.pasteIfRunning).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: caller.id }), expect.stringContaining('Terminal question'))
    expect(f.ledger.proof(f.customer.root, caller.id, 'recovery', `recovery_${incidentId}_repair_held`)).toMatchObject({ state: 'pending', inputUncertain: true })
    await f.desktop.poll(f.customer.root)
    await f.desktop.poll(f.customer.root)
    expect(f.pasteIfRunning).toHaveBeenCalledOnce()
    expect(f.agentChats.setSurface).not.toHaveBeenCalled()
    expect([f.paste, f.agentChats.start].map(spy => spy.mock.calls.length)).toEqual([0, 1])
    expect(turns.filter(turn => turn.text.includes('Terminal question'))).toEqual([])
  })

  it('marks the pasted message delivered once the Antigravity transcript shows it, and pastes nothing more', async () => {
    const { f, call, caller } = await agyGuiFixture()
    const { incidentId } = await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic }) as { incidentId: string }
    const repair = f.store.listChats(f.source.root)[0]!
    f.store.updateChat(caller, { surface: 'terminal' })
    f.live.add(caller.id)
    await call(repair, { action: 'message', incidentId, messageId: 'held', text: 'Terminal question' })
    persistAgy(f, f.store.getChat(caller)!, f.pasteIfRunning.mock.calls[0]![1] as string)
    await f.desktop.poll(f.customer.root)
    expect(f.ledger.proof(f.customer.root, caller.id, 'recovery', `recovery_${incidentId}_repair_held`)).toMatchObject({ state: 'delivered' })
    expect(f.pasteIfRunning).toHaveBeenCalledOnce()
  })

  it('keeps the message pending for a stopped terminal-surface Antigravity recipient, never switching it, and pastes it once when the terminal next runs', async () => {
    const { f, call, caller, turns } = await agyGuiFixture()
    const { incidentId } = await call(caller, { action: 'escalate', incidentId: 'agy', diagnostic }) as { incidentId: string }
    const repair = f.store.listChats(f.source.root)[0]!
    f.store.updateChat(caller, { surface: 'terminal' })
    f.live.delete(caller.id)
    await call(repair, { action: 'message', incidentId, messageId: 'held', text: 'Stopped question' })
    await f.desktop.poll(f.customer.root)
    const key = `recovery_${incidentId}_repair_held`
    expect(f.pasteIfRunning).not.toHaveBeenCalled()
    expect(f.agentChats.setSurface).not.toHaveBeenCalled()
    expect(f.ledger.proof(f.customer.root, caller.id, 'recovery', key)).toMatchObject({ state: 'pending', problem: expect.stringContaining('terminal is not running') })
    expect(f.ledger.proof(f.customer.root, caller.id, 'recovery', key)?.inputUncertain).toBeUndefined()
    f.live.add(caller.id)
    await f.desktop.poll(f.customer.root)
    await f.desktop.poll(f.customer.root)
    expect(f.pasteIfRunning).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: caller.id }), expect.stringContaining('Stopped question'))
    expect(turns.filter(turn => turn.text.includes('Stopped question'))).toEqual([])
  })
})
