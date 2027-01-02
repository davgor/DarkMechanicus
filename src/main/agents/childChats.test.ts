/**
 * Cross-host subagents over the real GUI session manager and both fake CLIs: a Skitarii (OMP) parent summons an
 * Antigravity child and the reverse, each child a chat of its own whose reply `wait` returns, whose thread in the parent
 * follows it, and which ends with its parent on every path the parent's process ends by.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../../shared/desktop/api'
import { childThreadId, type ChatItem, type ChatRecord } from '../../shared/agents/chat'
import { agentChatRig, fakeAgentFixture } from '../agentChat/__mocks__/agentChatRig'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import { builtInAgent } from './__mocks__/chatFixtures'
import { hasMailbox } from './chatMailboxOperations'
import { createChatRecords } from './chatRecords'
import { createChildChats, MAX_LIVE_CHILDREN, type ChildChats, type SummonInput } from './childChats'
import type { GrantChat } from './chatGrants'
import type { ChatModelOption } from '../../shared/agents/models'
import type { PendingPrompt } from '../../shared/agents/agentChat'

type HostKind = 'omp' | 'antigravity'
type Rig = ReturnType<typeof agentChatRig>

const RUN = 'rn_01j0000000000000000000000r'
const CLAIM = 'at_01j0000000000000000000000a.fixtureSecretAAAAAAAAAAAAAAAAAAA'
const OTHER_CLAIM = 'at_01j0000000000000000000000b.fixtureSecretBBBBBBBBBBBBBBBBBBB'
const ATTEMPT = 'at_01j0000000000000000000000a'
/** The fake agy's `turn_text` reply and the fake OMP's text and approval replies. */
const AGY_REPLY = 'Seven is the fourth prime number and the smallest number of sides of a regular polygon that cannot be constructed with a compass and straightedge.'
const OMP_REPLY = 'Hello world'
/** The one Skitarii catalog model the tests' model checks know, with the efforts it takes. */
const FABLE: ChatModelOption = { provider: 'anthropic', id: 'claude-fable-5', name: 'Claude Fable 5', line: 'fable', revision: '5.0.0', efforts: ['low', 'high'],
  images: true, contextWindow: 1_000_000, reasoning: true, inputCost: null }

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** Real child stdout and exits cannot be advanced by a fake clock: the condition is polled, as the session tests do. */
async function eventually(check: () => boolean) {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected condition was not reached within 5 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

interface Issued { grant: { role: string; allowSave: boolean }; chat?: GrantChat; grantId: string }

/**
 * One session manager over both fake CLIs: the rig's own kind and the other host, each a connected agent with its own
 * shim, and Claude (which cannot host a child). `sessions` replaces the manager the service sees.
 */
function hosts(kind: HostKind, sessions?: (r: Rig) => ChildChatsSessions, overrides: Parameters<typeof agentChatRig>[1] = {}) {
  const agents = new Map<string, AgentView>()
  const r = agentChatRig(kind, { agentFor: id => agents.get(id) ?? null, ...overrides })
  const other: HostKind = kind === 'omp' ? 'antigravity' : 'omp'
  agents.set(kind, builtInAgent(kind, { executablePath: r.executable }))
  agents.set(other, builtInAgent(other, { executablePath: fakeAgentShim(join(r.root, 'other agent'), fakeAgentFixture, process.platform, other === 'antigravity' ? 'antigravity' : 'claude') }))
  agents.set('claude', builtInAgent('claude', { executablePath: r.executable }))
  const issued: Issued[] = [], exits: string[] = [], signedOut = new Set<string>()
  const issue = r.deps.issueChatCli
  r.deps.issueChatCli = async (folder, grant, chat) => {
    const result = await issue(folder, grant, chat)
    issued.push({ grant, chat, grantId: result.grantId })
    return result
  }
  r.sessions.onExit(chatId => { exits.push(chatId) })
  const children = createChildChats({
    store: r.store, sessions: sessions?.(r) ?? r.sessions, agents: { get: id => agents.get(id) ?? null },
    checkAuth: async (agentKind) => ({ state: signedOut.has(agentKind) ? 'signed_out' : 'signed_in', reason: 'Fake sign-in status.' }),
    models: { catalogModels: async () => [FABLE] }
  })
  cleanups.push(async () => { children.dispose(); await r.cleanup() })
  return { r, agents, children, issued, exits, signedOut }
}
type ChildChatsSessions = Parameters<typeof createChildChats>[0]['sessions']
type Hosts = ReturnType<typeof hosts>

/** A started chat on the rig's own host, idle: the summoning parent. */
async function liveParent(h: Hosts, fields: Partial<Parameters<Rig['store']['createChat']>[0]> = {}): Promise<ChatRecord> {
  const { r } = h
  const parent = r.store.createChat({ folder: r.repo, agent: h.agents.keys().next().value!, model: null, role: 'orchestrator', allowSave: true, surface: 'gui', ...fields })
  await r.sessions.start(parent)
  await eventually(() => r.sessions.snapshot(parent).status === 'idle')
  return parent
}

function threads(r: Rig, parent: ChatRecord): Extract<ChatItem, { kind: 'thread' }>[] {
  return r.store.readTranscript(parent)!.items.filter((item): item is Extract<ChatItem, { kind: 'thread' }> => item.kind === 'thread')
}

function summon(children: ChildChats, parent: ChatRecord, patch: Partial<SummonInput> = {}) {
  return children.summon({ parent, host: 'antigravity', label: 'Servitor scout', prompt: 'Think briefly about turn_text', ...patch })
}

function childGrants(h: Hosts, chatId: string): string[] {
  return h.issued.filter(entry => entry.chat?.id === chatId).map(entry => entry.grantId)
}

describe('child chats: summon, wait and message across hosts (c1)', () => {
  it('summons an Antigravity child from a Skitarii parent, and wait returns its reply', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent)
    const child = r.store.getChat({ folder: r.repo, id: view.chatId })!
    expect(child).toMatchObject({ agent: 'antigravity', role: 'worker', allowSave: false, surface: 'gui', parentChatId: parent.id, title: 'Servitor scout', folder: parent.folder })
    expect(view).toMatchObject({ chatId: child.id, threadId: childThreadId(child.id), host: 'antigravity', label: 'Servitor scout' })
    expect(await children.wait({ parent, child: child.id, timeoutSeconds: 10 })).toEqual({ state: 'idle', reply: AGY_REPLY })
    expect(children.list(parent)).toEqual([{ ...view, state: 'idle' }])
  })

  it('summons a Skitarii child from an Antigravity parent, and message continues the same session', async () => {
    const h = hosts('antigravity'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    const child = { folder: r.repo, id: view.chatId }
    expect(r.store.getChat(child)).toMatchObject({ agent: 'omp', role: 'worker', parentChatId: parent.id })
    expect(await children.wait({ parent, child: child.id, timeoutSeconds: 10 })).toEqual({ state: 'idle', reply: OMP_REPLY })
    const pid = r.sessions.pidOf(child.id)
    await children.message({ parent, child: child.id, text: 'Say hello again' })
    expect(await children.wait({ parent, child: child.id, timeoutSeconds: 10 })).toEqual({ state: 'idle', reply: OMP_REPLY })
    expect(r.sessions.pidOf(child.id)).toBe(pid)
    expect(r.store.readTranscript(child)!.items.flatMap(item => item.kind === 'user_message' ? [item.text] : [])).toEqual(['Say hello', 'Say hello again'])
  })

  it('answers running when the child is still working at the timeout', async () => {
    const h = hosts('omp'), { children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    // Only the wait's own deadline runs on the fake clock; the child's process keeps its real one.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const waiting = children.wait({ parent, child: view.chatId, timeoutSeconds: 150 })
    await vi.advanceTimersByTimeAsync(150_000)
    vi.useRealTimers()
    expect(await waiting).toEqual({ state: 'running' })
    expect(children.list(parent)).toEqual([expect.objectContaining({ chatId: view.chatId, state: 'running' })])
    // A message sent while the turn runs is queued: the child stays running and its thread with it.
    await children.message({ parent, child: view.chatId, text: 'And then?' })
    expect(children.list(parent)).toEqual([expect.objectContaining({ chatId: view.chatId, state: 'running' })])
  })
})

describe('child chats: stopping a child and naming it (c1)', () => {
  it('stops a child: its process ends, its grant is revoked and wait answers exited', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    await children.stop({ parent, child: view.chatId })
    expect(r.sessions.isRunning(view.chatId)).toBe(false)
    expect(h.exits).toContain(view.chatId)
    expect(r.revoked).toEqual(expect.arrayContaining(childGrants(h, view.chatId)))
    expect(await children.wait({ parent, child: view.chatId, timeoutSeconds: 1 })).toEqual({ state: 'exited', reply: null })
    expect(threads(r, parent)).toEqual([expect.objectContaining({ id: childThreadId(view.chatId), state: 'failed' })])
    expect(r.sessions.isRunning(parent.id)).toBe(true)
  })

  it('refuses another chat\'s child, an unknown id and an out-of-range wait', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h), other = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    await expect(children.wait({ parent: other, child: view.chatId, timeoutSeconds: 1 })).rejects.toMatchObject({ code: 'not_found' })
    await expect(children.message({ parent: other, child: view.chatId, text: 'hi' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(children.stop({ parent, child: '../escape' })).rejects.toMatchObject({ code: 'not_found' })
    for (const timeoutSeconds of [0, 151, 1.5]) {
      await expect(children.wait({ parent, child: view.chatId, timeoutSeconds })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(children.message({ parent, child: view.chatId, text: ' ' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(r.sessions.isRunning(view.chatId)).toBe(true)
  })
})

describe('child chats: authority and refusals (c2)', () => {
  it('launches the child with a worker grant, no Save and no mailbox, on the chosen model and effort, in the parent\'s epic', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h, { epicId: 'ep_1' })
    const view = await summon(children, parent, { host: 'omp', prompt: 'Say hello', model: 'anthropic/claude-fable-5', effort: 'high' })
    expect(r.store.getChat({ folder: r.repo, id: view.chatId })).toMatchObject({ model: 'anthropic/claude-fable-5', thinking: 'high', epicId: 'ep_1' })
    const [launch] = h.issued.filter(entry => entry.chat?.id === view.chatId)
    expect(launch.grant).toMatchObject({ role: 'worker', allowSave: false })
    expect(launch.chat).toMatchObject({ id: view.chatId, agent: 'omp', kind: 'omp', parentChatId: parent.id })
    expect(hasMailbox(launch.chat!, launch.chat!.kind)).toBe(false)
    // The parent's own OMP grant keeps its mailbox: only the child is without one.
    const [own] = h.issued.filter(entry => entry.chat?.id === parent.id)
    expect(hasMailbox(own.chat!, own.chat!.kind)).toBe(true)
  })

  it('refuses each invalid summon with its own message, creating no chat and starting no process', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const childChat = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', parentChatId: parent.id })
    const cult = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', cultRunId: 'cr_1', cultRole: 'acolyte' })
    const stopped = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'orchestrator', allowSave: true, surface: 'gui' })
    h.signedOut.add('antigravity')
    const cases: Array<[SummonInput, string, RegExp]> = [
      [{ parent: { folder: r.repo, id: 'chat_gone' }, host: 'omp', label: 'x', prompt: 'x' }, 'not_found', /summoning chat no longer exists/],
      [{ parent: childChat, host: 'omp', label: 'x', prompt: 'x' }, 'unsupported', /summoned agent cannot summon/],
      [{ parent: cult, host: 'omp', label: 'x', prompt: 'x' }, 'unsupported', /cult member cannot summon/],
      [{ parent: stopped, host: 'omp', label: 'x', prompt: 'x' }, 'invalid_state', /not running/],
      [{ parent, host: 'cu_01m65kwqqeyajbj5bnq81gngrb', label: 'x', prompt: 'x' }, 'not_found', /No connected agent/],
      [{ parent, host: 'antigravity', label: 'x', prompt: 'x' }, 'no_agent', /not signed in/],
      [{ parent, host: 'claude', label: 'x', prompt: 'x' }, 'unsupported_agent', /cannot host a summoned agent/],
      [{ parent, host: 'omp', model: 'fixture/none', label: 'x', prompt: 'x' }, 'invalid_input', /not in this agent's model catalog/],
      [{ parent, host: 'omp', label: 'x', prompt: ' \n ' }, 'invalid_input', /prompt must be 1 to 100,000/],
      [{ parent, host: 'omp', label: 'x', prompt: 'x'.repeat(100_001) }, 'invalid_input', /prompt must be 1 to 100,000/],
      [{ parent, host: 'omp', label: '', prompt: 'x' }, 'invalid_input', /label must be 1 to 120/],
      [{ parent, host: 'omp', label: 'x'.repeat(121), prompt: 'x' }, 'invalid_input', /label must be 1 to 120/]
    ]
    const chats = r.store.listChats(r.repo).length, spawns = r.steps.filter(step => step === 'spawn').length
    const messages = new Set<string>()
    for (const [input, code, message] of cases) {
      const error = await children.summon(input).then(() => null, (failure: unknown) => failure as { code: string; message: string })
      expect(error).toMatchObject({ code, message: expect.stringMatching(message) })
      messages.add(error!.message)
    }
    expect(messages.size).toBe(cases.length - 2)
    expect([r.store.listChats(r.repo).length, r.steps.filter(step => step === 'spawn').length]).toEqual([chats, spawns])
    expect(threads(r, parent)).toEqual([])
  })
})

describe('child chats: the limit and a parent that ended (c2)', () => {
  it('refuses a ninth live child with the limit message and creates no chat for it', async () => {
    const started = new Set<string>()
    const h = hosts('omp', r => ({ ...r.sessions,
      start: async ref => { started.add(ref.id); return r.sessions.snapshot(ref) },
      isLive: ref => started.has(ref.id) }))
    const { r, children } = h, parent = await liveParent(h)
    for (let index = 0; index < MAX_LIVE_CHILDREN; index++) await summon(children, parent, { label: `Servitor ${index}` })
    const chats = r.store.listChats(r.repo).length
    await expect(summon(children, parent, { label: 'Servitor ninth' })).rejects.toMatchObject({ code: 'capacity_exceeded', message: 'A chat can run at most 8 summoned agents at once; stop one first.' })
    expect(r.store.listChats(r.repo)).toHaveLength(chats)
    // A child that ended frees its slot.
    started.delete([...started][0])
    await expect(summon(children, parent, { label: 'Servitor ninth' })).resolves.toMatchObject({ label: 'Servitor ninth' })
  })

  it('never starts a child again once its parent has ended', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    await r.sessions.stop(parent)
    await eventually(() => !r.sessions.isRunning(view.chatId))
    const child = { folder: r.repo, id: view.chatId }
    await expect(r.sessions.start(child)).rejects.toMatchObject({ code: 'invalid_state', message: 'The chat that summoned this agent is no longer running.' })
    await expect(children.message({ parent, child: view.chatId, text: 'Again' })).rejects.toMatchObject({ code: 'invalid_state' })
  })
})

describe('child chats: the parent\'s thread (c3)', () => {
  it('holds one thread item per child whose state follows the child', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    const id = childThreadId(view.chatId)
    await children.wait({ parent, child: view.chatId, timeoutSeconds: 10 })
    expect(threads(r, parent)).toEqual([expect.objectContaining({ id, kind: 'thread', childChatId: view.chatId, childHost: 'omp', label: 'Servitor scout', parentItemId: null, state: 'done',
      callsign: expect.objectContaining({ role: 'Servitor', ordinal: 1 }) })])
    await children.message({ parent, child: view.chatId, text: '[hung]' })
    expect(threads(r, parent)).toEqual([expect.objectContaining({ id, state: 'running' })])
    await children.stop({ parent, child: view.chatId })
    expect(threads(r, parent)).toEqual([expect.objectContaining({ id, state: 'failed' })])
    const pushed = r.pushes.flatMap(event => event.type === 'item' && event.chatId === parent.id && event.item.id === id && event.item.kind === 'thread' ? [event.item.state] : [])
    expect(pushed).toEqual(['running', 'done', 'running', 'failed'])
  })

  it('binds a run parent\'s child to the attempt its prompt claims and stamps the Acolyte callsign', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h, { runId: RUN })
    r.claims.live.set(CLAIM, { attemptId: ATTEMPT, runId: RUN, ticketId: 'tk_worker' })
    r.claims.ticketKeys.set(ATTEMPT, 'DM-77')
    const view = await summon(children, parent, { prompt: `Think briefly about turn_text. Claim token: ${CLAIM}` })
    const id = childThreadId(view.chatId)
    await eventually(() => threads(r, parent)[0]?.callsign?.role === 'Acolyte')
    expect(r.deps.bindings.threadsOf(parent)).toEqual([expect.objectContaining({ chatId: parent.id, threadId: id, kind: 'attempt', attemptId: ATTEMPT, role: 'worker' })])
    expect(threads(r, parent)[0].callsign).toEqual({ role: 'Acolyte', ticketKey: 'DM-77', ordinal: null, purpose: null, ticketVerified: true })
    expect(r.store.getChat({ folder: r.repo, id: view.chatId })).toMatchObject({ runId: RUN })
    // The token reached the child's agent only: no stored item holds it.
    expect(JSON.stringify([r.store.readTranscript(parent), r.store.readTranscript({ folder: r.repo, id: view.chatId })])).not.toContain('fixtureSecret')
  })

  it('binds nothing for a prompt holding two claim tokens', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h, { runId: RUN })
    r.claims.live.set(CLAIM, { attemptId: ATTEMPT, runId: RUN, ticketId: 'tk_worker' })
    const view = await summon(children, parent, { prompt: `turn_text ${CLAIM} ${OTHER_CLAIM}` })
    await children.wait({ parent, child: view.chatId, timeoutSeconds: 10 })
    expect([r.claims.verified, r.deps.bindings.threadsOf(parent)]).toEqual([[], []])
    expect(threads(r, parent)[0].callsign).toMatchObject({ role: 'Servitor' })
  })
})

describe('child chats: a child\'s prompts in its parent (c3)', () => {
  it('lists a child\'s pending prompt on its parent\'s row and thread, and answers it from there', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[approval]' })
    await eventually(() => r.sessions.attention(r.repo).length > 0)
    const [item] = r.sessions.attention(r.repo)
    expect(r.sessions.attention(r.repo)).toEqual([expect.objectContaining({ chatId: parent.id, threadId: childThreadId(view.chatId), kind: 'approval', shown: true,
      callsign: expect.objectContaining({ role: 'Servitor' }) })])
    const attention = r.pushes.filter(event => event.type === 'attention')
    expect(attention.every(event => event.chatId !== view.chatId)).toBe(true)
    expect(attention.at(-1)).toMatchObject({ chatId: parent.id, items: [expect.objectContaining({ promptId: item.promptId })] })
    await r.sessions.answer(parent, { promptId: item.promptId, optionId: 'allow_once' })
    expect(await children.wait({ parent, child: view.chatId, timeoutSeconds: 10 })).toEqual({ state: 'idle', reply: 'hello' })
    expect(r.sessions.attention(r.repo)).toEqual([])
    expect(r.pushes.filter(event => event.type === 'attention').at(-1)).toMatchObject({ chatId: parent.id, items: [] })
  })

  it('notifies a child\'s prompt on its parent, on the child\'s thread', async () => {
    const refs: unknown[] = [], noticed: PendingPrompt[] = []
    const h = hosts('omp', undefined, { arbitrate: input => {
      refs.push(input.ref)
      return { state: 'off', reason: null, awaitingPerson: prompt => { noticed.push(prompt) } }
    } })
    const { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[approval]' })
    await eventually(() => noticed.length > 0)
    expect(refs).toEqual([{ folder: r.repo, id: parent.id }])
    expect(noticed).toEqual([expect.objectContaining({ threadId: childThreadId(view.chatId), callsign: expect.objectContaining({ role: 'Servitor' }) })])
  })

  it('writes no thread into a chat that has not run in this app session', () => {
    const h = hosts('omp'), { r } = h
    const idle = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'orchestrator', allowSave: true, surface: 'gui' })
    r.sessions.childThread(idle, { id: childThreadId('chat_x'), at: '2026-12-05T00:00:00.000Z', kind: 'thread', parentItemId: null, label: 'Scout', state: 'running', childChatId: 'chat_x' })
    expect(r.store.readTranscript(idle)?.items ?? []).toEqual([])
  })
})

/** The ways a parent's process ends, each as main's path runs it. */
const PARENT_ENDS: Array<[string, (r: Rig, parent: ChatRecord) => Promise<unknown>]> = [
  ['stopped', (r, parent) => r.sessions.stop(parent)],
  ['deleted', (r, parent) => r.sessions.deleteChat(parent, async () => r.store.deleteChat(parent))],
  ['archived', async (r, parent) => { await r.sessions.stop(parent); r.store.updateChat(parent, { archived: true }) }],
  ['untracked', (r) => r.sessions.releaseFolder(r.repo, () => { r.state.tracked = false })],
  ['removed with its agent', (r) => r.sessions.endAgent('omp')],
  ['quit', (r) => r.sessions.dispose()]
]

describe('child chats: lifetime (c4)', () => {
  for (const [how, end] of PARENT_ENDS) {
    it(`leaves no child process and no live child grant once the parent is ${how}`, async () => {
      const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
      const first = await summon(children, parent, { prompt: 'Ask a question' })
      const second = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
      const ids = [first.chatId, second.chatId]
      expect(ids.map(id => r.sessions.isRunning(id))).toEqual([true, true])
      await end(r, parent)
      await eventually(() => ids.every(id => !(r.sessions as AgentChatSessions).isRunning(id) && h.exits.includes(id)))
      const grants = ids.flatMap(id => childGrants(h, id))
      expect(grants).toHaveLength(2)
      await eventually(() => grants.every(grant => r.revoked.includes(grant)))
    })
  }

  it('fails the threads of children its parent\'s end stopped', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    await r.sessions.stop(parent)
    await eventually(() => threads(r, parent)[0]?.state === 'failed')
    expect(children.list(parent)).toEqual([expect.objectContaining({ chatId: view.chatId, state: 'exited' })])
  })

  it('ends a child whose parent stopped while the child was starting', async () => {
    let parentRef: ChatRecord | undefined
    const h = hosts('omp', r => ({ ...r.sessions, start: async (ref, options) => {
      const starting = r.sessions.start(ref, options)
      if (parentRef !== undefined && ref.id !== parentRef.id) await r.sessions.stop(parentRef)
      return starting
    } }))
    const { r, children } = h, parent = await liveParent(h)
    parentRef = parent
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    await eventually(() => !r.sessions.isLive({ folder: r.repo, id: view.chatId }))
    expect(r.revoked).toEqual(expect.arrayContaining(childGrants(h, view.chatId)))
  })

  it('ends an Antigravity parent\'s Skitarii child when the Antigravity agent is removed', async () => {
    const h = hosts('antigravity'), { r, children } = h, parent = await liveParent(h)
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    await r.sessions.endAgent('antigravity')
    await eventually(() => !r.sessions.isRunning(view.chatId) && childGrants(h, view.chatId).every(grant => r.revoked.includes(grant)))
    expect(threads(r, parent)).toEqual([expect.objectContaining({ id: childThreadId(view.chatId), state: 'failed' })])
  })
})

const SWATCH = readFileSync(new URL('../agentChat/__fixtures__/images/swatch.png', import.meta.url))

describe('child chats: deleting or archiving the parent (c4)', () => {
  it('deletes its children\'s records, transcripts and images with a deleted parent, and keeps them with an archived one', async () => {
    const h = hosts('omp'), { r, children } = h
    const records = createChatRecords({ store: r.store, agentFor: id => h.agents.get(id) ?? null })
    const doomed = await liveParent(h), archived = await liveParent(h)
    const [gone, kept] = await Promise.all([doomed, archived].map(parent => summon(children, parent, { host: 'omp', prompt: 'Say hello' })))
    for (const [parent, view] of [[doomed, gone], [archived, kept]] as const) await children.wait({ parent, child: view.chatId, timeoutSeconds: 10 })
    const goneRef = { folder: r.repo, id: gone.chatId }, keptRef = { folder: r.repo, id: kept.chatId }
    const [goneImage, keptImage] = [await r.sessions.stageImage(goneRef, SWATCH), await r.sessions.stageImage(keptRef, SWATCH)]

    await r.sessions.deleteChat(doomed, () => records.deleteChat(doomed))
    await r.sessions.stop(archived)
    r.store.updateChat(archived, { archived: true })

    expect([r.store.getChat(doomed), r.store.getChat(goneRef), r.store.readTranscript(goneRef), await r.chatImages.read({ folder: r.repo, chatId: gone.chatId }, goneImage.id)])
      .toEqual([null, null, null, null])
    expect(r.sessions.isRunning(gone.chatId)).toBe(false)
    expect(r.revoked).toEqual(expect.arrayContaining(childGrants(h, gone.chatId)))
    expect(r.store.getChat(keptRef)).toMatchObject({ parentChatId: archived.id })
    expect(r.store.readTranscript(keptRef)!.items.length).toBeGreaterThan(0)
    expect(await r.chatImages.read({ folder: r.repo, chatId: kept.chatId }, keptImage.id)).not.toBeNull()
  })
})

describe('child chats: children this service did not summon', () => {
  it('reads their state from the session manager and waits on none of them', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const idle = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    await children.wait({ parent, child: idle.chatId, timeoutSeconds: 10 })
    const busy = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    const crashed = await summon(children, parent, { host: 'omp', prompt: '[crash]' })
    const stopped = await summon(children, parent, { host: 'omp', prompt: 'Say hello' })
    await children.stop({ parent, child: stopped.chatId })
    await eventually(() => r.sessions.snapshot({ folder: r.repo, id: crashed.chatId }).status === 'failed')
    // A second service over the same manager stands for one that never saw these children summoned.
    const other = createChildChats({ store: r.store, sessions: r.sessions, agents: { get: () => null }, checkAuth: async () => ({ state: 'signed_in', reason: '' }) })
    cleanups.push(async () => other.dispose())
    expect(Object.fromEntries(other.list(parent).map(view => [view.chatId, view.state])))
      .toEqual({ [idle.chatId]: 'idle', [busy.chatId]: 'running', [crashed.chatId]: 'failed', [stopped.chatId]: 'exited' })
    expect(await other.wait({ parent, child: idle.chatId, timeoutSeconds: 1 })).toEqual({ state: 'idle', reply: OMP_REPLY })
    expect(await other.wait({ parent, child: busy.chatId, timeoutSeconds: 1 })).toEqual({ state: 'running' })
    expect(() => other.list({ folder: r.repo, id: 'chat_gone' })).toThrow('The summoning chat no longer exists.')
  })

  it('keeps a child stop that fails after its parent ended to itself', async () => {
    let parentId = ''
    const h = hosts('omp', r => ({ ...r.sessions, stop: ref => ref.id === parentId ? r.sessions.stop(ref) : Promise.reject(new Error('The child is stuck.')) }))
    const { r, children } = h, parent = await liveParent(h)
    parentId = parent.id
    const view = await summon(children, parent, { host: 'omp', prompt: '[hung]' })
    await r.sessions.stop(parent)
    // The parent's end asked for the stop; its failure stays inside the service, and the manager still holds the child.
    expect(r.sessions.isRunning(view.chatId)).toBe(true)
  })
})

describe('child chats: the parent chat\'s session manifest for dm usage (DM-1241)', () => {
  const manifestOf = (r: Rig, chat: ChatRecord, kind: HostKind) => {
    try {
      return JSON.parse(readFileSync(join(r.userData, 'agents', kind, chat.id, 'host-sessions.json'), 'utf8')) as { self: { host: string; sessionFile: string } | null; children: { chatId: string; host: string; sessionFile: string | null; label: string }[] }
    } catch {
      return null
    }
  }
  const slashed = (path: string | undefined): string => (path ?? '').replaceAll('\\', '/')

  it('names the Antigravity chat\'s transcript by agy\'s path rule once its session id is known, and each child after summon', async () => {
    const h = hosts('antigravity'), { r, children } = h, parent = await liveParent(h)
    const sessionId = r.store.getChat({ folder: r.repo, id: parent.id })!.sessionId!
    await eventually(() => manifestOf(r, parent, 'antigravity')?.self !== null && manifestOf(r, parent, 'antigravity') !== null)
    expect(manifestOf(r, parent, 'antigravity')).toMatchObject({ version: 1, self: { host: 'antigravity' }, children: [] })
    expect(slashed(manifestOf(r, parent, 'antigravity')!.self!.sessionFile)).toMatch(new RegExp(`/\\.gemini/antigravity-cli/brain/${sessionId}/\\.system_generated/logs/transcript\\.jsonl$`))
    const omp = await summon(children, parent, { host: 'omp', label: 'Skitarii child', prompt: `Say hello ${CLAIM}` })
    await eventually(() => manifestOf(r, parent, 'antigravity')?.children.find(child => child.chatId === omp.chatId)?.sessionFile != null)
    const listed = manifestOf(r, parent, 'antigravity')!.children.find(child => child.chatId === omp.chatId)!
    expect(listed).toMatchObject({ host: 'omp', label: 'Skitarii child' })
    expect(slashed(listed.sessionFile!)).toMatch(new RegExp(`/agents/omp/${omp.chatId}/sessions/.+_[0-9a-f-]{36}\\.jsonl$`))
    // Paths, hosts, chat ids and labels only: neither the claim token in the child's prompt nor any prompt text.
    const text = readFileSync(join(r.userData, 'agents', 'antigravity', parent.id, 'host-sessions.json'), 'utf8')
    expect(text).not.toContain('fixtureSecret')
    expect(text).not.toContain('Say hello')
  })

  it('lists an Antigravity child with its own transcript path once its session id is known', async () => {
    const h = hosts('omp'), { r, children } = h, parent = await liveParent(h)
    const agy = await summon(children, parent, { host: 'antigravity', label: 'Antigravity child' })
    await children.wait({ parent, child: agy.chatId, timeoutSeconds: 10 })
    const sessionId = r.store.getChat({ folder: r.repo, id: agy.chatId })!.sessionId!
    await eventually(() => manifestOf(r, parent, 'omp')?.children.some(child => child.sessionFile !== null) === true)
    const listed = manifestOf(r, parent, 'omp')!.children
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ chatId: agy.chatId, host: 'antigravity', label: 'Antigravity child' })
    expect(slashed(listed[0]!.sessionFile!).endsWith(`/brain/${sessionId}/.system_generated/logs/transcript.jsonl`)).toBe(true)
  })
})
